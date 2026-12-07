import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { base, completed, db, input, request, reset, second, success, waitUntil, webhook } from "./helpers";

const keyA = process.env.PARTNER_A_API_KEY!;
const keyB = process.env.PARTNER_B_API_KEY!;
const root = "/api/partner/v1";
const reservations = `${root}/reservations`;
const hooks = `${root}/webhooks`;
const fake = "http://127.0.0.1:3104";

beforeEach(reset);
after(() => db.$disconnect());

async function send(path: string, key = keyA, options: { body?: unknown; method?: string; idempotency?: string; origin?: string } = {}) {
  const response = await fetch((options.origin ?? base) + path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      Authorization: `Bearer ${key}`, "Content-Type": "application/json",
      ...(options.idempotency ? { "Idempotency-Key": options.idempotency } : {})
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  return { status: response.status, response, data: response.status === 204 ? undefined : await response.json() };
}

async function register(path: string, key = keyA, hostname = "partner-hooks.example.net") {
  const result = await send(hooks, key, { body: { url: `https://${hostname}/${path}` } });
  assert.equal(result.status, 201);
  return result.data as { webhookId: string; secret: string };
}

type Capture = { path: string; raw: string; signature: string; timestamp: string };

async function drainUntil(predicate: (captures: Capture[]) => boolean) {
  for (let i = 0; i < 30; i++) {
    const response = await fetch(base + "/api/internal/jobs", { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } });
    assert.equal(response.status, 200);
    const { partnerHooks } = await (await fetch(fake + "/__state")).json() as { partnerHooks: Capture[] };
    if (predicate(partnerHooks)) return partnerHooks;
    await sleep(50);
  }
  assert.fail("Oczekiwane powiadomienie nie dotarło.");
}

async function connectMcp(key = keyA) {
  const client = new Client({ name: "pas-tests", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(base + "/api/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } }
  });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { text: string }[];
  return { result, data: JSON.parse(content[0].text) };
}

test("A: zgodny repertuar, idempotencja w dwóch instancjach i izolacja sprzedaży", async () => {
  assert.equal((await send(root + "/events", "wrong-token")).status, 401);
  assert.deepEqual((await send(root + "/events")).data, (await request("/api/events")).data);
  assert.deepEqual((await send(root + "/events/orbita")).data, (await request("/api/events/orbita")).data);
  const idempotency = randomUUID();
  const [a, replay] = await Promise.all([send(reservations, keyA, { body: input(), idempotency }), send(reservations, keyA, { body: input(), idempotency, origin: second })]);
  assert.equal(a.status, 201);
  assert.deepEqual(replay.data, a.data);
  assert.deepEqual(Object.keys(a.data).sort(), ["expiresAt", "reservationId"]);
  assert.equal((await send(reservations, keyA, { body: input("F8"), idempotency })).data.error.code, "IDEMPOTENCY_CONFLICT");
  assert.equal((await send(reservations, keyB, { body: input(), idempotency })).status, 409);
  assert.equal((await request("/api/reservations", input())).status, 409);
  assert.equal((await send(reservations, keyB, { body: input("F8"), idempotency })).status, 201);
  const path = `${reservations}/${a.data.reservationId}`;
  assert.deepEqual((await send(path)).data, { status: "held", expiresAt: a.data.expiresAt });
  assert.equal((await send(path, keyB)).status, 404);
  assert.equal((await send(path + "/confirm", keyB, { method: "POST" })).status, 404);
  assert.equal((await request(`/api/reservations/${a.data.reservationId}/checkout`, {})).status, 404);
  const confirmations = await Promise.all([base, second].map(origin => send(path + "/confirm", keyA, { method: "POST", origin })));
  assert.equal(confirmations[0].status, 200);
  assert.match(confirmations[0].data.code, /^KADR-/);
  assert.deepEqual(confirmations[1].data, confirmations[0].data);
  assert.equal((await send(path)).data.status, "paid");
  assert.equal(await db.paymentAttempt.count(), 0);
  assert.equal(await db.ticket.count(), 1);
});

test("B: podpis, ponowienie zdarzenia, wygaśnięcie i wyłączenie adresu", async () => {
  const a = await register("a");
  const disabled = await register("disabled");
  const privateAddress = await register("private", keyA, "private-hooks.example.net");
  await register("b", keyB);
  assert.equal((await send(hooks, keyA, { body: { url: "https://127.0.0.1/" } })).status, 400);
  assert.equal((await send(`${hooks}/${disabled.webhookId}`, keyB, { method: "DELETE" })).status, 404);
  assert.equal((await send(`${hooks}/${disabled.webhookId}`, keyA, { method: "DELETE" })).status, 204);
  assert.equal((await send(`${hooks}/${disabled.webhookId}`, keyA, { method: "DELETE" })).status, 204);
  await fetch(fake + "/__control", { method: "POST", body: JSON.stringify({ failPartner: true }) });
  const sold = await send(reservations, keyA, { body: input() }); success(sold);
  const expiring = await send(reservations, keyA, { body: input("F8"), idempotency: "expiry-replay" }); success(expiring);
  success(await send(`${reservations}/${sold.data.reservationId}/confirm`, keyA, { method: "POST" }));
  const first = await drainUntil(items => items.length === 1);
  const saleJob = await db.workItem.findFirstOrThrow({ where: { kind: "partner-webhook", state: "pending", lastError: "WEBHOOK_REJECTED" } });
  await fetch(fake + "/__control", { method: "POST", body: JSON.stringify({ failPartner: false }) });
  await db.workItem.update({ where: { id: saleJob.id }, data: { availableAt: new Date(0) } });
  await waitUntil(expiring.data.expiresAt);
  assert.equal((await send(`${reservations}/${expiring.data.reservationId}/confirm`, keyA, { method: "POST" })).status, 410);
  assert.equal((await send(`${reservations}/${expiring.data.reservationId}`)).data.status, "expired");
  assert.deepEqual((await send(reservations, keyA, { body: input("F8"), idempotency: "expiry-replay" })).data, expiring.data);
  const deliveries = await drainUntil(items => items.length >= 3);
  assert.deepEqual(deliveries.map(item => item.path), ["/partner/a", "/partner/a", "/partner/a"]);
  for (const delivery of deliveries) {
    assert.equal(createHmac("sha256", a.secret).update(`${delivery.timestamp}.${delivery.raw}`).digest("hex"), delivery.signature);
  }
  assert.equal(deliveries[0].raw, deliveries[1].raw);
  assert.equal(JSON.parse(first[0].raw).type, "ticket.purchased");
  const expired = JSON.parse(deliveries[2].raw);
  assert.equal(expired.type, "reservation.expired");
  assert.deepEqual(expired.data, { reservationId: expiring.data.reservationId, eventId: "orbita", seatId: "F8", expiresAt: expiring.data.expiresAt });
  const privateDeliveries = await db.partnerWebhookDelivery.findMany({ where: { webhookId: privateAddress.webhookId } });
  assert.ok(await db.workItem.count({ where: { targetId: { in: privateDeliveries.map(item => item.id) }, lastError: "WEBHOOK_ADDRESS_UNAVAILABLE" } }));
});

test("C: cztery narzędzia MCP, płatność klienta i zdarzenie po Stripe", async () => {
  const hook = await register("mcp");
  const client = await connectMcp();
  const other = await connectMcp(keyB);
  try {
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), ["get_reservation", "get_seats", "reserve_seat", "search_events"]);
    assert.equal((await call(client, "search_events", { query: "OrBiTa" })).data.events[0].id, "orbita");
    assert.ok((await call(client, "get_seats", { eventId: "orbita" })).data.availableSeats.includes("F7"));
    const { data: r } = await call(client, "reserve_seat", input());
    assert.match(r.paymentUrl, /^http:\/\/127\.0\.0\.1:3101\/platnosc\//);
    assert.equal(await db.paymentAttempt.count(), 0);
    assert.equal((await call(other, "get_reservation", { reservationId: r.reservationId })).data.error.code, "RESERVATION_NOT_FOUND");
    const confirm = await send(`${reservations}/${r.reservationId}/confirm`, keyA, { method: "POST" });
    assert.equal(confirm.status, 409);
    assert.equal((await request(`/api/reservations/${r.reservationId}`)).status, 404);
    const publicId = new URL(r.paymentUrl).pathname.split("/").at(-1);
    assert.notEqual(publicId, r.reservationId);
    success(await request(`/api/reservations/${publicId}/checkout`, {}));
    const { sessions } = await (await fetch("http://127.0.0.1:3103/__state")).json();
    assert.equal(sessions[0].success_url, r.paymentUrl + "/sukces");
    success(await webhook(completed(sessions[0])));
    const view = await call(client, "get_reservation", { reservationId: r.reservationId });
    assert.equal(view.data.status, "paid");
    const deliveries = await drainUntil(items => items.length === 1);
    assert.equal(deliveries[0].signature, createHmac("sha256", hook.secret).update(`${deliveries[0].timestamp}.${deliveries[0].raw}`).digest("hex"));
    const event = JSON.parse(deliveries[0].raw);
    assert.equal(event.type, "ticket.purchased");
    assert.equal(event.data.code, view.data.code);
    assert.equal(event.data.reservationId, r.reservationId);
  } finally { await Promise.all([client.close(), other.close()]); }
});

test("A i C: limit 60 wspólny dla obu transportów, niezależny dla obu kluczy", async () => {
  for (let i = 0; i < 60; i++) assert.equal((await send(root + "/events", keyA, { origin: i % 2 ? base : second })).status, 200);
  const mcp = await send("/api/mcp", keyA, { body: { id: 1, method: "tools/list", jsonrpc: "2.0" } });
  assert.equal(mcp.status, 429);
  assert.equal(mcp.data.error.code, "RATE_LIMITED");
  assert.ok(Number(mcp.response.headers.get("Retry-After")) > 0);
  assert.equal((await send(root + "/events")).status, 429);
  const other = await connectMcp(keyB);
  try { assert.equal((await other.listTools()).tools.length, 4); }
  finally { await other.close(); }
});
