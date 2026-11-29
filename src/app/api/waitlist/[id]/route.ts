import { after } from "next/server";
import { runJobs } from "@/server/jobs";
import { getWaitlist, leaveWaitlist } from "@/server/waitlist";
import { reservationId } from "@/server/validation";
import { ApiError } from "@/server/errors";
import { handle, json } from "@/server/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function id(ctx: { params: Promise<{ id: string }> }) {
  const result = reservationId.safeParse((await ctx.params).id);
  if (!result.success) throw new ApiError(400, "INVALID_ID", "Niepoprawny identyfikator wpisu.");
  return result.data;
}
export async function GET(_: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => { const view = await getWaitlist(await id(ctx)); after(async () => { await runJobs(3); }); return json(view); });
}
export async function DELETE(_: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => { const view = await leaveWaitlist(await id(ctx)); after(async () => { await runJobs(3); }); return json(view); });
}
