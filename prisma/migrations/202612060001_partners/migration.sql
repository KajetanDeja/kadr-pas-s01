ALTER TABLE "Reservation" ADD COLUMN "partnerId" TEXT,
  ADD COLUMN "paymentAccessId" UUID,
  ADD CONSTRAINT "Reservation_partner_payment_check" CHECK ("paymentAccessId" IS NULL OR "partnerId" IS NOT NULL);
CREATE UNIQUE INDEX "Reservation_paymentAccessId_key" ON "Reservation"("paymentAccessId");

CREATE TABLE "PartnerIdempotency" (
  "partnerId" TEXT NOT NULL, "key" TEXT NOT NULL, "fingerprint" TEXT NOT NULL,
  "reservationId" UUID NOT NULL, "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  PRIMARY KEY ("partnerId", "key")
);
CREATE INDEX "PartnerIdempotency_expiresAt_idx" ON "PartnerIdempotency"("expiresAt");

CREATE TABLE "PartnerWebhook" (
  "id" UUID PRIMARY KEY, "partnerId" TEXT NOT NULL, "url" TEXT NOT NULL,
  "secret" TEXT NOT NULL, "disabledAt" TIMESTAMPTZ(3)
);
CREATE INDEX "PartnerWebhook_partnerId_disabledAt_idx" ON "PartnerWebhook"("partnerId", "disabledAt");

CREATE TABLE "PartnerEvent" (
  "id" UUID PRIMARY KEY, "reservationId" UUID NOT NULL,
  "type" TEXT NOT NULL CHECK ("type" IN ('ticket.purchased', 'reservation.expired')),
  "createdAt" TIMESTAMPTZ(3) NOT NULL, "data" JSONB NOT NULL
);
CREATE UNIQUE INDEX "PartnerEvent_reservationId_type_key" ON "PartnerEvent"("reservationId", "type");

CREATE TABLE "PartnerWebhookDelivery" (
  "id" UUID PRIMARY KEY,
  "eventId" UUID NOT NULL REFERENCES "PartnerEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "webhookId" UUID NOT NULL REFERENCES "PartnerWebhook"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PartnerWebhookDelivery_eventId_webhookId_key" ON "PartnerWebhookDelivery"("eventId", "webhookId");

ALTER TABLE "WorkItem" DROP CONSTRAINT "WorkItem_kind_check";
ALTER TABLE "WorkItem" ADD CONSTRAINT "WorkItem_kind_check"
  CHECK ("kind" IN ('fulfill', 'expire', 'offer', 'partner-expiry', 'partner-webhook'));
