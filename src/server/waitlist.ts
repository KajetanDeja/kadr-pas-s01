import { randomUUID } from "node:crypto";
import { db } from "./db";
import { config } from "./config";
import { ApiError } from "./errors";
import { databaseNow, lockEvent, lockSeat, transactionOptions, type Tx } from "./booking-locks";
import { enqueue } from "./queue";
import { fingerprint, type WaitlistInput } from "./validation";

async function closeOffer(tx: Tx, id: string, status: "missed" | "left") {
  const entry = await tx.waitlistEntry.findUniqueOrThrow({ where: { id }, include: { reservation: true } });
  if (entry.status !== "offered" || !entry.reservation) return;
  await lockSeat(tx, entry.reservation.eventId, entry.reservation.seatId);
  const r = await tx.reservation.findUniqueOrThrow({ where: { id: entry.reservation.id }, include: { ticket: true, payments: true } });
  if (r.ticket) {
    await tx.waitlistEntry.update({ where: { id }, data: { status: "done" } });
    return;
  }
  // Ownership and expiry are revoked in the same transaction as the queue state.
  // A late Stripe webhook will refund the payment using the existing stage II path.
  await tx.eventSeat.updateMany({ where: { eventId: r.eventId, seatId: r.seatId, currentReservationId: r.id }, data: { currentReservationId: null } });
  const now = await databaseNow(tx);
  await tx.reservation.update({ where: { id: r.id }, data: { expiresAt: new Date(Math.max(r.createdAt.getTime() + 1, Math.min(r.expiresAt.getTime(), now.getTime()))) } });
  await tx.waitlistEntry.update({ where: { id }, data: { status } });
  for (const payment of r.payments) {
    await enqueue("expire", payment.id, now, tx);
    await tx.workItem.updateMany({ where: { id: `expire:${payment.id}`, state: "pending" }, data: { availableAt: now } });
  }
}

// Caller holds the event row lock. No network requests while holding this lock.
export async function advanceLocked(tx: Tx, eventId: string) {
  const now = await databaseNow(tx);
  const offers = await tx.waitlistEntry.findMany({ where: { eventId, status: "offered" }, include: { reservation: { include: { ticket: true } } }, orderBy: { sequence: "asc" } });
  for (const entry of offers) {
    if (entry.reservation?.ticket) await tx.waitlistEntry.update({ where: { id: entry.id }, data: { status: "done" } });
    else if (!entry.reservation || entry.reservation.expiresAt <= now) await closeOffer(tx, entry.id, "missed");
  }
  if (!await tx.waitlistEntry.count({ where: { eventId, status: "waiting" } })) return;
  const event = await tx.event.findUniqueOrThrow({ where: { id: eventId } });
  const seats = await tx.eventSeat.findMany({ where: { eventId }, orderBy: { seatId: "asc" } });
  for (const seat of seats) {
    const locked = await lockSeat(tx, eventId, seat.seatId);
    const clock = await databaseNow(tx);
    if (locked.currentReservationId) {
      const owner = await tx.reservation.findUniqueOrThrow({ where: { id: locked.currentReservationId }, include: { ticket: true } });
      if (owner.ticket || owner.expiresAt > clock) continue;
    }
    const next = await tx.waitlistEntry.findFirst({ where: { eventId, status: "waiting" }, orderBy: { sequence: "asc" } });
    if (!next) break;
    const input = { eventId, seatId: seat.seatId, email: next.email, customerName: next.customerName };
    const r = await tx.reservation.create({ data: { ...input, id: randomUUID(), fingerprint: fingerprint(input), amount: event.price, createdAt: clock, expiresAt: new Date(clock.getTime() + config().RESERVATION_TTL_SECONDS * 1000) } });
    await tx.eventSeat.update({ where: { eventId_seatId: { eventId, seatId: seat.seatId } }, data: { currentReservationId: r.id } });
    await tx.waitlistEntry.update({ where: { id: next.id }, data: { status: "offered", reservationId: r.id } });
    await tx.offerDelivery.create({ data: { waitlistId: next.id } });
    await enqueue("offer", next.id, clock, tx);
  }
}

export async function advanceEvent(eventId: string) {
  await db().$transaction(async tx => { await lockEvent(tx, eventId); await advanceLocked(tx, eventId); }, transactionOptions);
}

// Runs from the persistent worker, independently of visitors or browser polling.
export async function sweepWaitlists(limit = 10) {
  const events = await db().$queryRaw<{ eventId: string }[]>`
    SELECT w."eventId" FROM "WaitlistEntry" w
    LEFT JOIN "Reservation" r ON r.id = w."reservationId"
    LEFT JOIN "Ticket" t ON t."reservationId" = r.id
    WHERE (w.status = 'offered' AND (r."expiresAt" <= clock_timestamp() OR t.id IS NOT NULL))
       OR (w.status = 'waiting' AND EXISTS (
         SELECT 1 FROM "EventSeat" s LEFT JOIN "Reservation" owner ON owner.id = s."currentReservationId"
         LEFT JOIN "Ticket" ticket ON ticket."reservationId" = owner.id
         WHERE s."eventId" = w."eventId" AND ticket.id IS NULL AND (owner.id IS NULL OR owner."expiresAt" <= clock_timestamp())))
    GROUP BY w."eventId" ORDER BY min(w.sequence) LIMIT ${limit}`;
  for (const event of events) await advanceEvent(event.eventId);
}

async function position(tx: Tx, entry: { eventId: string; sequence: bigint; status: string }) {
  if (entry.status === "offered") return 1;
  if (entry.status !== "waiting") return 0;
  return 1 + await tx.waitlistEntry.count({ where: { eventId: entry.eventId, status: "waiting", sequence: { lt: entry.sequence } } });
}

export async function joinWaitlist(eventId: string, input: WaitlistInput) {
  return db().$transaction(async tx => {
    await lockEvent(tx, eventId);
    await advanceLocked(tx, eventId);
    const existing = await tx.waitlistEntry.findFirst({ where: { eventId, email: input.email, status: { in: ["waiting", "offered"] } } });
    if (existing) return { waitlistId: existing.id, position: await position(tx, existing) };
    const [count] = await tx.$queryRaw<{ free: number }[]>`
      SELECT count(*)::int AS free FROM "EventSeat" s
      LEFT JOIN "Reservation" r ON r.id = s."currentReservationId"
      LEFT JOIN "Ticket" t ON t."reservationId" = r.id
      WHERE s."eventId" = ${eventId} AND t.id IS NULL AND (r.id IS NULL OR r."expiresAt" <= clock_timestamp())`;
    if (count.free > 0) throw new ApiError(409, "EVENT_NOT_SOLD_OUT", "Są jeszcze wolne miejsca. Wybierz fotel i zarezerwuj bilet.");
    if (await tx.waitlistEntry.count({ where: { eventId, status: { in: ["waiting", "offered"] } } }) >= 500) throw new ApiError(409, "WAITLIST_FULL", "Lista oczekujących jest pełna.");
    const entry = await tx.waitlistEntry.create({ data: { id: randomUUID(), eventId, ...input } });
    return { waitlistId: entry.id, position: await position(tx, entry) };
  }, transactionOptions);
}

export async function getWaitlist(id: string) {
  const original = await db().waitlistEntry.findUnique({ where: { id } });
  if (!original) throw new ApiError(404, "WAITLIST_NOT_FOUND", "Nie znaleziono wpisu na liście oczekujących.");
  return db().$transaction(async tx => {
    await lockEvent(tx, original.eventId);
    await advanceLocked(tx, original.eventId);
    const entry = await tx.waitlistEntry.findUniqueOrThrow({ where: { id }, include: { reservation: true } });
    return { status: entry.status, position: await position(tx, entry), ...(entry.status === "offered" && entry.reservation ? { reservationId: entry.reservation.id, offerExpiresAt: entry.reservation.expiresAt.toISOString() } : {}), ...(entry.status === "done" ? { reservationId: entry.reservationId } : {}) };
  }, transactionOptions);
}

export async function leaveWaitlist(id: string) {
  const original = await db().waitlistEntry.findUnique({ where: { id } });
  if (!original) throw new ApiError(404, "WAITLIST_NOT_FOUND", "Nie znaleziono wpisu na liście oczekujących.");
  await db().$transaction(async tx => {
    await lockEvent(tx, original.eventId);
    const entry = await tx.waitlistEntry.findUniqueOrThrow({ where: { id } });
    if (entry.status === "offered") await closeOffer(tx, id, "left");
    else if (entry.status === "waiting") await tx.waitlistEntry.update({ where: { id }, data: { status: "left" } });
    await advanceLocked(tx, original.eventId);
  }, transactionOptions);
  return getWaitlist(id);
}

export async function rejectOffer(id: string) {
  const original = await db().waitlistEntry.findUnique({ where: { id } });
  if (!original) return;
  await db().$transaction(async tx => {
    await lockEvent(tx, original.eventId);
    await closeOffer(tx, id, "missed");
    await advanceLocked(tx, original.eventId);
  }, transactionOptions);
}
