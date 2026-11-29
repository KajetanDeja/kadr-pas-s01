CREATE TABLE "WaitlistEntry" (
  "id" UUID PRIMARY KEY, "sequence" BIGSERIAL NOT NULL UNIQUE,
  "eventId" TEXT NOT NULL REFERENCES "Event"("id") ON DELETE RESTRICT,
  "email" TEXT NOT NULL, "customerName" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'waiting' CHECK ("status" IN ('waiting','offered','done','missed','left')),
  "reservationId" UUID UNIQUE REFERENCES "Reservation"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (length(btrim("email")) > 0 AND length(btrim("customerName")) > 0),
  CHECK ("status" NOT IN ('offered','done') OR "reservationId" IS NOT NULL)
);
CREATE INDEX "WaitlistEntry_eventId_status_sequence_idx" ON "WaitlistEntry"("eventId","status","sequence");
CREATE UNIQUE INDEX "WaitlistEntry_active_email" ON "WaitlistEntry"("eventId","email") WHERE "status" IN ('waiting','offered');
CREATE TABLE "OfferDelivery" (
  "waitlistId" UUID PRIMARY KEY REFERENCES "WaitlistEntry"("id") ON DELETE RESTRICT,
  "providerId" TEXT UNIQUE,
  "state" TEXT NOT NULL DEFAULT 'pending' CHECK ("state" IN ('pending','sending','accepted','delivered','bounced','failed','review')),
  "request" JSONB, "firstSentAt" TIMESTAMPTZ(3), "lastEventAt" TIMESTAMPTZ(3)
);
ALTER TABLE "WorkItem" DROP CONSTRAINT "WorkItem_kind_check";
ALTER TABLE "WorkItem" ADD CONSTRAINT "WorkItem_kind_check" CHECK ("kind" IN ('fulfill','expire','offer'));
