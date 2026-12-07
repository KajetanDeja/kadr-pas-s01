import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { databaseNow, lockSeat, transactionOptions, type Tx } from "./booking-locks";
import { db } from "./db";
import { ApiError } from "./errors";
import { enqueue } from "./queue";

type PartnerReservation = { id: string; partnerId: string | null; eventId: string; seatId: string; expiresAt: Date };
const blocked = new BlockList();
for (const [network, mask] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3]
] as const) blocked.addSubnet(network, mask, "ipv4");

function webhookUrl(value: string) {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) || isIP(url.hostname) ||
    /\.(?:localhost|local|internal|test|invalid|example|home\.arpa)$/i.test(url.hostname)) {
    throw new ApiError(400, "INVALID_WEBHOOK_URL", "Podaj publiczny adres HTTPS webhooka.");
  }
  return url;
}

export async function registerWebhook(partnerId: string, value: string) {
  const url = webhookUrl(value).href;
  const result = await db().partnerWebhook.create({ data: {
    id: randomUUID(), partnerId, url, secret: randomBytes(32).toString("hex")
  } });
  return { webhookId: result.id, secret: result.secret };
}

export async function disableWebhook(partnerId: string, id: string) {
  const result = await db().partnerWebhook.updateMany({ where: { id, partnerId }, data: { disabledAt: new Date() } });
  if (!result.count) throw new ApiError(404, "WEBHOOK_NOT_FOUND", "Nie znaleziono webhooka.");
}

export async function emitPartnerEvent(tx: Tx, r: PartnerReservation, createdAt: Date, code?: string) {
  if (!r.partnerId) return;
  const id = randomUUID();
  const inserted = await tx.partnerEvent.createMany({ skipDuplicates: true, data: {
    id, reservationId: r.id, type: code ? "ticket.purchased" : "reservation.expired", createdAt,
    data: { reservationId: r.id, eventId: r.eventId, seatId: r.seatId, expiresAt: r.expiresAt.toISOString(), ...(code ? { code } : {}) }
  } });
  if (!inserted.count) return;
  const webhooks = await tx.partnerWebhook.findMany({
    where: { partnerId: r.partnerId, disabledAt: null }, select: { id: true }
  });
  for (const webhook of webhooks) {
    const deliveryId = randomUUID();
    await tx.partnerWebhookDelivery.create({ data: { id: deliveryId, eventId: id, webhookId: webhook.id } });
    await enqueue("partner-webhook", deliveryId, createdAt, tx);
  }
}

export async function expirePartnerReservation(id: string) {
  await db().$transaction(async (tx) => {
    const r = await tx.reservation.findUniqueOrThrow({ where: { id } });
    await lockSeat(tx, r.eventId, r.seatId);
    if (await tx.ticket.findUnique({ where: { reservationId: id }, select: { id: true } })) return;
    await emitPartnerEvent(tx, r, r.expiresAt);
  }, transactionOptions);
}

export async function deliverPartnerEvent(id: string) {
  const { event, webhook } = await db().partnerWebhookDelivery.findUniqueOrThrow({
    where: { id }, include: { event: true, webhook: true }
  });
  if (webhook.disabledAt) return;
  const url = webhookUrl(webhook.url);
  const addresses = await new Resolver({ timeout: 1500, tries: 2 }).resolve4(url.hostname);
  if (!addresses.length || addresses.some((address) => blocked.check(address, "ipv4"))) {
    throw new ApiError(503, "WEBHOOK_ADDRESS_UNAVAILABLE", "Adres webhooka nie ma publicznego IPv4.");
  }
  if (await db().partnerWebhook.count({ where: { id: webhook.id, disabledAt: null } }) === 0) return;
  const body = JSON.stringify({ id: event.id, type: event.type, createdAt: event.createdAt.toISOString(), data: event.data });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", webhook.secret).update(`${timestamp}.${body}`).digest("hex");
  await new Promise<void>((resolve, reject) => {
    const req = request(url, {
      method: "POST", agent: false, family: 4,
      lookup: (_name, _options, callback) => callback(null, addresses[0], 4),
      signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "X-Timestamp": timestamp, "X-Signature": signature }
    }, (response) => {
      const status = response.statusCode ?? 0;
      response.destroy();
      if (status >= 200 && status < 300) resolve();
      else reject(new ApiError(503, "WEBHOOK_REJECTED", "Odbiorca webhooka nie zwrócił 2xx."));
    });
    req.once("error", reject);
    req.end(body);
  });
}
