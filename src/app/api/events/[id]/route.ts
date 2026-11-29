import { after } from "next/server";
import { runJobs } from "@/server/jobs";
import { getEvent } from "@/server/booking";
import { handle, json } from "@/server/http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(_: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => { const view = await getEvent((await ctx.params).id); after(async () => { await runJobs(3); }); return json(view); });
}
