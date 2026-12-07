import { checkout } from "@/server/payments";
import { ApiError } from "@/server/errors";
import { handle, json, readCheckoutInput } from "@/server/http";
import { limitReservation } from "@/server/rate-limit";
import { reservationId } from "@/server/validation";
import { resolvePublicReservation } from "@/server/public-reservation";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    await limitReservation(request.headers, "checkout");
    const id = reservationId.safeParse((await ctx.params).id);
    if (!id.success) throw new ApiError(400, "INVALID_ID", "Niepoprawny identyfikator rezerwacji.");
    const input = await readCheckoutInput(request);
    const reservation = await resolvePublicReservation(id.data);
    return json(await checkout(reservation.id, input.points));
  });
}
