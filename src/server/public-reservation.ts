import { db } from "./db";
import { ApiError } from "./errors";

export const reservationNotFound = () => new ApiError(404, "RESERVATION_NOT_FOUND", "Nie znaleziono rezerwacji.");

export function publicReservationWhere(id: string) {
  return { OR: [{ id, partnerId: null }, { paymentAccessId: id }] };
}

export async function resolvePublicReservation(id: string) {
  const reservation = await db().reservation.findFirst({ where: publicReservationWhere(id), select: { id: true, email: true } });
  if (!reservation) throw reservationNotFound();
  return reservation;
}
