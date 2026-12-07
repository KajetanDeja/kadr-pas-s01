import { randomUUID } from "node:crypto";
import { databaseNow, lockSeat, transactionOptions } from "./booking-locks";
import { db } from "./db";
import { ApiError } from "./errors";
import { emitPartnerEvent } from "./partner-webhooks";
import { reservationNotFound } from "./public-reservation";
import { reservationId } from "./validation";

export function partnerResourceId(value: string) {
  const id = reservationId.safeParse(value);
  if (!id.success) throw new ApiError(400, "INVALID_ID", "Niepoprawny identyfikator.");
  return id.data;
}

export function idempotencyKey(request: Request) {
  const key = request.headers.get("idempotency-key");
  if (key === null) return;
  if (!/^[\x21-\x7e]{1,255}$/.test(key)) throw new ApiError(400, "INVALID_IDEMPOTENCY_KEY", "Podaj klucz idempotencji o długości do 255 znaków ASCII, bez spacji.");
  return key;
}

export async function getPartnerReservation(partnerId: string, id: string) {
  const r = await db().reservation.findUnique({ where: { id, partnerId }, include: { ticket: true, ownedSeat: true } });
  if (!r) throw reservationNotFound();
  const now = await databaseNow();
  return {
    status: r.ticket ? "paid" : r.ownedSeat && r.expiresAt > now ? "held" : "expired",
    expiresAt: r.expiresAt.toISOString(),
    ...(r.ticket ? { code: r.ticket.code } : {})
  };
}

export async function confirmPartnerReservation(partnerId: string, id: string) {
  return db().$transaction(async (tx) => {
    const r = await tx.reservation.findUnique({ where: { id, partnerId } });
    if (!r) throw reservationNotFound();
    if (r.paymentAccessId) throw new ApiError(409, "PAYMENT_REQUIRED", "Rezerwację MCP opłaca klient przez link do płatności.");
    const seat = await lockSeat(tx, r.eventId, r.seatId);
    const now = await databaseNow(tx);
    const existing = await tx.ticket.findUnique({ where: { reservationId: id } });
    if (existing) return { code: existing.code };
    if (seat.currentReservationId !== id || r.expiresAt <= now) throw new ApiError(410, "RESERVATION_EXPIRED", "Rezerwacja wygasła.");
    const code = `KADR-${randomUUID().replaceAll("-", "").toUpperCase()}`;
    await tx.ticket.create({ data: { id: randomUUID(), reservationId: id, eventId: r.eventId, seatId: r.seatId, code, purchasedAt: now } });
    await emitPartnerEvent(tx, r, now, code);
    return { code };
  }, transactionOptions);
}
