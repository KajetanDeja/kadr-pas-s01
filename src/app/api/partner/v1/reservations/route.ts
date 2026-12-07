import { reserve } from "@/server/booking";
import { json, readReservationInput } from "@/server/http";
import { idempotencyKey } from "@/server/partner-booking";
import { withPartner } from "@/server/partner-http";

export function POST(request: Request) {
  return withPartner(request, async (id) => {
    const input = await readReservationInput(request);
    const result = await reserve(input, { id, payment: "partner", idempotencyKey: idempotencyKey(request) });
    return json({ reservationId: result.reservationId, expiresAt: result.expiresAt }, 201);
  });
}
