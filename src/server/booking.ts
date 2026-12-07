import { randomUUID } from "node:crypto";
import { config } from "./config";
import { db } from "./db";
import { ApiError } from "./errors";
import { fingerprint, type ReservationInput } from "./validation";

export { databaseNow, lockSeat, transactionOptions } from "./booking-locks";
import { databaseNow, lockEvent, lockSeat, transactionOptions, type Tx } from "./booking-locks";
import { advanceEvent, advanceLocked } from "./waitlist";
import { enqueue } from "./queue";
import { publicReservationWhere, reservationNotFound } from "./public-reservation";

type PartnerBooking = { id: string; payment: "partner" | "stripe"; idempotencyKey?: string };

export async function reserve(input: ReservationInput, partner?: PartnerBooking) {
  const identity = fingerprint(input);
  const requestFingerprint = `${partner?.payment}:${identity}`;
  const idempotency = partner?.idempotencyKey ? { partnerId: partner.id, key: partner.idempotencyKey } : undefined;
  const replay = async (tx: Tx) => {
    if (!idempotency) return;
    const record = await tx.partnerIdempotency.findUnique({ where: { partnerId_key: idempotency } });
    if (!record) return;
    const now = await databaseNow(tx);
    if (record.expiresAt <= now) return;
    if (record.fingerprint !== requestFingerprint) throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Ten klucz idempotencji jest już przypisany do innych danych.");
    const r = await tx.reservation.findUniqueOrThrow({ where: { id: record.reservationId } });
    return reservationResult(r, now);
  };
  if (idempotency) await db().$executeRaw`DELETE FROM "PartnerIdempotency" WHERE "expiresAt" <= clock_timestamp()`;
  if (!partner) await advanceEvent(input.eventId);
  const ttl = config().RESERVATION_TTL_SECONDS;
  const result = await db().$transaction(async (tx) => {
    if (idempotency) {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${JSON.stringify(idempotency)}, 0))`;
      const cached = await replay(tx);
      if (cached) return cached;
    }
    async function recordResult(r: Parameters<typeof reservationResult>[0], now: Date) {
      if (idempotency) {
        const data = { fingerprint: requestFingerprint, reservationId: r.id, expiresAt: new Date(now.getTime() + 86400000) };
        await tx.partnerIdempotency.upsert({ where: { partnerId_key: idempotency }, create: { ...idempotency, ...data }, update: data });
      }
      return reservationResult(r, now);
    }
    await lockEvent(tx, input.eventId);
    if (partner) await advanceLocked(tx, input.eventId);
    const seat = await lockSeat(tx, input.eventId, input.seatId);
    // clock_timestamp(), nie transaction_timestamp(): czas liczony PO oczekiwaniu na blokadę.
    const now = await databaseNow(tx);
    if (seat.currentReservationId) {
      const current = await tx.reservation.findUniqueOrThrow({ where: { id: seat.currentReservationId }, include: { ticket: true } });
      if (current.ticket || current.expiresAt > now) {
        const sameOwner = current.partnerId === (partner?.id ?? null);
        const samePayment = Boolean(current.paymentAccessId) === (partner?.payment === "stripe");
        if (sameOwner && samePayment && current.fingerprint === identity) return recordResult(current, now);
        return new ApiError(409, "SEAT_TAKEN", "Ktoś właśnie zajął ten fotel. Wybierz inne miejsce.");
      }
    }
    if (await tx.waitlistEntry.count({ where: { eventId: input.eventId, status: "waiting" } })) {
      return new ApiError(409, "WAITLIST_PRIORITY", "Zwolnione miejsca czekają na osoby z listy oczekujących.");
    }
    const event = await tx.event.findUniqueOrThrow({ where: { id: input.eventId } });
    const reservation = await tx.reservation.create({ data: {
      ...input, id: randomUUID(), fingerprint: identity, amount: event.price, createdAt: now, expiresAt: new Date(now.getTime() + ttl * 1000),
      partnerId: partner?.id, paymentAccessId: partner?.payment === "stripe" ? randomUUID() : null
    } });
    await tx.eventSeat.update({ where: { eventId_seatId: { eventId: input.eventId, seatId: input.seatId } }, data: { currentReservationId: reservation.id } });
    if (partner) await enqueue("partner-expiry", reservation.id, reservation.expiresAt, tx);
    return recordResult(reservation, now);
  }, transactionOptions);
  if (result instanceof ApiError) throw result;
  return result;
}

function reservationResult(r: { id: string; expiresAt: Date; amount: number; paymentAccessId: string | null }, now: Date) {
  return { reservationId: r.id, expiresAt: r.expiresAt.toISOString(), amount: r.amount, paymentAccessId: r.paymentAccessId, serverNow: now };
}

export function listEvents() {
  return db().event.findMany({ orderBy: [{ startsAt: "asc" }, { id: "asc" }] });
}

export async function purchase(id: string) {
  return db().$transaction(async (tx) => {
    const original = await tx.reservation.findUnique({ where: { id } });
    if (!original) throw new ApiError(404, "RESERVATION_NOT_FOUND", "Nie znaleziono rezerwacji.");
    const seat = await lockSeat(tx, original.eventId, original.seatId);
    const now = await databaseNow(tx);
    const existing = await tx.ticket.findUnique({ where: { reservationId: id } });
    // Zakupione bilety pozostają idempotentne bez względu na pierwotny expiresAt.
    if (existing) return { code: existing.code, serverNow: now };
    if (seat.currentReservationId !== id || original.expiresAt <= now) throw new ApiError(410, "RESERVATION_EXPIRED", "Rezerwacja wygasła, fotel wrócił do puli");
    throw new ApiError(402, "PAYMENT_REQUIRED", "Opłać rezerwację kartą przez Stripe.");
  }, transactionOptions);
}

export async function getEvent(id: string) {
  await advanceEvent(id);
  const event = await db().event.findUnique({ where: { id } });
  if (!event) throw new ApiError(404, "EVENT_NOT_FOUND", "Nie znaleziono seansu.");
  const seats = await db().$queryRaw<{ seatId: string }[]>`
    SELECT s."seatId" FROM "EventSeat" s
    JOIN "Reservation" r ON r.id = s."currentReservationId"
    LEFT JOIN "Ticket" t ON t."reservationId" = r.id
    WHERE s."eventId" = ${id} AND (t.id IS NOT NULL OR r."expiresAt" > clock_timestamp())
    ORDER BY s."seatId"
  `;
  const allSeats = await db().eventSeat.findMany({ where: { eventId: id }, select: { seatId: true }, orderBy: { seatId: "asc" } });
  return { event, takenSeats: seats.map((s) => s.seatId), seats: allSeats.map(s => s.seatId), soldOut: allSeats.length > 0 && seats.length === allSeats.length };
}

export async function getReservation(id: string) {
  const r = await db().reservation.findFirst({ where: publicReservationWhere(id), include: { event: true, ticket: true, ownedSeat: true, payments: { orderBy: { generation: "desc" } } } });
  if (!r) throw reservationNotFound();
  const now = await databaseNow();
  const delivery = r.ticket ? await db().delivery.findUnique({ where: { reservationId: r.id } }) : null;
  const refund = r.payments.find(p => p.refundStatus);
  return {
    reservationId: r.paymentAccessId ?? r.id, event: r.event, seatId: r.seatId, expiresAt: r.expiresAt.toISOString(),
    amount: r.amount,
    pointsUsed: r.pointsUsed, ...(r.ticket ? { pointsEarned: r.pointsEarned } : {}),
    cardAmount: r.amount - r.pointsUsed, loyaltyStatus: r.loyaltyStatus,
    checkoutLocked: r.payments.some(p => ["creating", "open"].includes(p.state)),
    emailStatus: delivery?.state ?? "none",
    status: r.ticket ? "paid" : r.ownedSeat && r.expiresAt > now ? "held" : "expired",
    ...(r.ticket ? { code: r.ticket.code } : {}),
    ...(refund ? { refundStatus: refund.refundStatus } : {}), serverNow: now.toISOString()
  };
}
