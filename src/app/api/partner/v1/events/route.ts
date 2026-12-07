import { listEvents } from "@/server/booking";
import { json } from "@/server/http";
import { withPartner } from "@/server/partner-http";

export function GET(request: Request) {
  return withPartner(request, async () => json(await listEvents()));
}
