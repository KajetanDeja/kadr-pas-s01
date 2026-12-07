import { listEvents } from "@/server/booking";
import { handle, json } from "@/server/http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET() {
  return handle(async () => json(await listEvents()));
}
