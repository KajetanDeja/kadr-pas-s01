import { getEvent } from "@/server/booking";
import { json } from "@/server/http";
import { withPartner } from "@/server/partner-http";

export function GET(request: Request, context: RouteContext<"/api/partner/v1/events/[id]">) {
  return withPartner(request, async () => json(await getEvent((await context.params).id)));
}
