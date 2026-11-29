import type { Prisma } from "../generated/prisma/client";
import { db } from "./db";
import { ApiError } from "./errors";
export type Tx = Prisma.TransactionClient;
export async function databaseNow(tx: Tx = db()) {
  const [row] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  return row.now;
}
export async function lockEvent(tx: Tx, eventId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Event" WHERE id = ${eventId} FOR UPDATE`;
  if (!rows.length) throw new ApiError(404, "EVENT_NOT_FOUND", "Nie znaleziono seansu.");
}
export async function lockSeat(tx: Tx, eventId: string, seatId: string) {
  const seats = await tx.$queryRaw<{ currentReservationId: string | null }[]>`
    SELECT "currentReservationId" FROM "EventSeat"
    WHERE "eventId" = ${eventId} AND "seatId" = ${seatId} FOR UPDATE`;
  if (!seats[0]) throw new ApiError(404, "SEAT_NOT_FOUND", "Nie znaleziono seansu lub fotela.");
  return seats[0];
}
export const transactionOptions = { maxWait: 10000, timeout: 15000 };
