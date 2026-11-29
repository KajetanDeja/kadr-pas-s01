import { joinWaitlist } from "@/server/waitlist";
import { handle, json, readWaitlistInput } from "@/server/http";
import { limitReservation } from "@/server/rate-limit";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    await limitReservation(request.headers, "waitlist");
    return json(await joinWaitlist((await ctx.params).id, await readWaitlistInput(request)), 201);
  });
}
