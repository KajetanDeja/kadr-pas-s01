import { after } from "next/server";
import { json } from "@/server/http";
import { runJobs } from "@/server/jobs";
import { confirmPartnerReservation, partnerResourceId } from "@/server/partner-booking";
import { withPartner } from "@/server/partner-http";

export function POST(request: Request, context: RouteContext<"/api/partner/v1/reservations/[id]/confirm">) {
  return withPartner(request, async (partnerId) => {
    const result = await confirmPartnerReservation(partnerId, partnerResourceId((await context.params).id));
    after(async () => { await runJobs(3); });
    return json(result);
  });
}
