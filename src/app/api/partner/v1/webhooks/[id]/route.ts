import { partnerResourceId } from "@/server/partner-booking";
import { withPartner } from "@/server/partner-http";
import { disableWebhook } from "@/server/partner-webhooks";

export function DELETE(request: Request, context: RouteContext<"/api/partner/v1/webhooks/[id]">) {
  return withPartner(request, async (partnerId) => {
    await disableWebhook(partnerId, partnerResourceId((await context.params).id));
    return new Response(null, { status: 204 });
  });
}
