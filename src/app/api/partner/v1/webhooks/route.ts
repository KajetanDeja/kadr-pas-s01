import { json } from "@/server/http";
import { readWebhookUrl, withPartner } from "@/server/partner-http";
import { registerWebhook } from "@/server/partner-webhooks";

export function POST(request: Request) {
  return withPartner(request, async (partnerId) => {
    return json(await registerWebhook(partnerId, await readWebhookUrl(request)), 201);
  });
}
