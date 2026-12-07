import { json } from "@/server/http";
import { getPartnerReservation, partnerResourceId } from "@/server/partner-booking";
import { withPartner } from "@/server/partner-http";

export function GET(request: Request, context: RouteContext<"/api/partner/v1/reservations/[id]">) {
  return withPartner(request, async (partnerId) => {
    return json(await getPartnerReservation(partnerId, partnerResourceId((await context.params).id)));
  });
}
