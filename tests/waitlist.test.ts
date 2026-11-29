import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { base, second, db, headers, request, reserve, input, reset, success, webhook, completed } from "./helpers";

beforeEach(reset);
after(() => db.$disconnect());
const path = "/api/events/waitlist-test/waitlist";
const join = (email = "delivered+first@resend.dev", server = base) => request(path, { email, customerName: "Anna" }, undefined, server);
const view = (id: string, server = base) => request(`/api/waitlist/${id}`, undefined, undefined, server);
async function leave(id: string, server = base) {
  const response = await fetch(`${server}/api/waitlist/${id}`, { method: "DELETE" });
  return { status: response.status, data: await response.json(), response };
}
async function expire(id: string) {
  await db.$executeRaw`UPDATE "Reservation" SET "createdAt" = clock_timestamp() - interval '1 hour', "expiresAt" = clock_timestamp() - interval '1 millisecond' WHERE id = ${id}::uuid`;
}
async function fill() {
  const a = await reserve(input("A1", "holder1@example.com", "waitlist-test")); success(a);
  const b = await reserve(input("A2", "holder2@example.com", "waitlist-test")); success(b);
  await db.reservation.updateMany({ where: { id: { in: [a.data.reservationId, b.data.reservationId] } }, data: { expiresAt: new Date(Date.now() + 60000) } });
  return [a.data.reservationId, b.data.reservationId];
}
async function jobs() {
  const response = await fetch(`${base}/api/internal/jobs`, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
  assert.equal(response.status, 200); return response.json();
}
async function until<T>(read: () => Promise<T>, accepts: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 80; i++) { const value = await read(); if (accepts(value)) return value; await sleep(25); }
  throw new Error("Expected state did not arrive");
}
async function mailEvent(providerId: string, type: string, options: { id?: string; bad?: boolean; timestamp?: string; when?: string } = {}) {
  const raw = JSON.stringify({ type, created_at: options.when ?? new Date().toISOString(), data: { email_id: providerId } });
  const id = options.id ?? `msg_${randomUUID()}`, timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", Buffer.from(process.env.RESEND_WEBHOOK_SECRET!.slice(6), "base64")).update(`${id}.${timestamp}.${raw}`).digest("base64");
  const response = await fetch(`${base}/api/webhooks/resend`, { method: "POST", headers: { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${options.bad ? "invalid" : signature}` }, body: raw });
  return { status: response.status, data: await response.json() };
}
async function offered() {
  const holders = await fill(); const a = await join(); success(a);
  const b = await join("delivered+second@resend.dev"); success(b);
  await expire(holders[0]);
  const first = await view(a.data.waitlistId); success(first); assert.equal(first.data.status, "offered");
  return { a: a.data.waitlistId as string, b: b.data.waitlistId as string, r: first.data.reservationId as string, holders };
}

test("IV A: test event has exactly two seats; soldOut includes reservations and tickets", async () => {
  const list = await request("/api/events"); success(list);
  assert.equal(list.data.filter((e: { id: string }) => e.id === "waitlist-test").length, 1);
  const empty = await request("/api/events/waitlist-test"); success(empty);
  assert.deepEqual(empty.data.seats, ["A1", "A2"]); assert.equal(empty.data.soldOut, false);
  const holders = await fill();
  assert.equal((await request("/api/events/waitlist-test")).data.soldOut, true);
  await expire(holders[0]);
  assert.equal((await request("/api/events/waitlist-test")).data.soldOut, false);
  assert.equal((await reserve(input("A3", "x@example.com", "waitlist-test"))).status, 404);
});
test("IV A: join only sold-out events; input, size, content type and opaque IDs validated", async () => {
  assert.equal((await join()).status, 409);
  assert.equal((await request("/api/events/missing/waitlist", { email: "a@example.com", customerName: "Anna" })).status, 404);
  for (const value of [{ email: "bad", customerName: "Anna" }, { email: "a@example.com", customerName: " " }, { email: "a@example.com", customerName: "x".repeat(161) }, { email: "a@example.com", customerName: "Anna", status: "offered" }, null, []]) assert.equal((await request(path, value)).status, 400);
  const bad = await fetch(base + path, { method: "POST", headers: headers(), body: "{" }); assert.equal(bad.status, 400);
  const big = await fetch(base + path, { method: "POST", headers: headers(), body: "x".repeat(5000) }); assert.equal(big.status, 413);
  const plain = await fetch(base + path, { method: "POST", headers: { ...headers(), "Content-Type": "text/plain" }, body: "x" }); assert.equal(plain.status, 415);
  assert.equal((await view("abc")).status, 400); assert.equal((await leave("abc")).status, 400);
  assert.equal((await view(randomUUID())).status, 404); assert.equal((await leave(randomUUID())).status, 404);
  assert.equal(await db.waitlistEntry.count(), 0);
});
test("IV A: normalized email, concurrent retries across instances create a single active entry", async () => {
  await fill();
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => join(i % 2 ? " DELIVERED+FIRST@resend.dev " : "delivered+first@resend.dev", i % 2 ? base : second)));
  for (const result of results) { success(result); assert.deepEqual(result.data, results[0].data); }
  assert.equal(await db.waitlistEntry.count(), 1); assert.equal(results[0].data.position, 1);
  const result = await view(results[0].data.waitlistId); success(result);
  assert.deepEqual(result.data, { status: "waiting", position: 1 });
  assert.match(result.response.headers.get("cache-control")!, /no-store/);
  assert.equal("email" in result.data, false); assert.equal("customerName" in result.data, false);
});
test("IV A: FIFO order survives concurrent joins, leaving updates position and is idempotent", async () => {
  await fill();
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => join(`delivered+queue${i}@resend.dev`, i % 2 ? base : second)));
  results.forEach(success); assert.deepEqual(results.map(r => r.data.position).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
  const ordered = await db.waitlistEntry.findMany({ orderBy: { sequence: "asc" } });
  assert.equal((await leave(ordered[0].id)).data.status, "left");
  assert.equal((await leave(ordered[0].id, second)).data.status, "left");
  assert.equal((await view(ordered[1].id)).data.position, 1);
  const again = await join(ordered[0].email); success(again); assert.equal(again.data.position, 8); assert.notEqual(again.data.waitlistId, ordered[0].id);
});
test("IV B/C: worker alone makes offer, stores normal reservation and sends event/seat/deadline/payment link", async () => {
  const holders = await fill(); const a = await join(); success(a);
  await expire(holders[0]); await jobs();
  const entry = await db.waitlistEntry.findUniqueOrThrow({ where: { id: a.data.waitlistId }, include: { reservation: true } });
  assert.equal(entry.status, "offered"); assert.equal(entry.reservation!.seatId, "A1");
  assert.equal(entry.reservation!.amount, 3200);
  assert.equal(entry.reservation!.expiresAt.getTime() - entry.reservation!.createdAt.getTime(), Number(process.env.RESERVATION_TTL_SECONDS) * 1000);
  const state = await (await fetch("http://127.0.0.1:3104/__state")).json();
  assert.equal(state.emails.length, 1);
  for (const text of ["Lista oczekujących", "A1", "Europe/Warsaw", `/platnosc/${entry.reservationId}`, `/lista/${entry.id}`]) assert.ok(state.emails[0].body.text.includes(text), text);
  const page = await fetch(`${base}/platnosc/${entry.reservationId}`); assert.equal(page.status, 200);
});
test("IV B: manual booking cannot overtake queue, multiple workers offer each free seat once", async () => {
  const holders = await fill(); const a = await join(); const b = await join("delivered+second@resend.dev"); success(a); success(b);
  await expire(holders[0]); await expire(holders[1]);
  const results = await Promise.all([reserve(input("A1", "intruder@example.com", "waitlist-test")), jobs(), jobs(), view(a.data.waitlistId, second)]);
  assert.equal(results[0].status, 409);
  const entries = await db.waitlistEntry.findMany({ where: { status: "offered" } });
  assert.equal(entries.length, 2); assert.notEqual(entries[0].reservationId, entries[1].reservationId);
  assert.equal(await db.reservation.count(), 4);
});
test("IV B: expiry marks missed and offers the same seat to next, without an open browser", async () => {
  const p = await offered(); await expire(p.r); await jobs();
  assert.equal((await db.waitlistEntry.findUniqueOrThrow({ where: { id: p.a } })).status, "missed");
  const next = await db.waitlistEntry.findUniqueOrThrow({ where: { id: p.b }, include: { reservation: true } });
  assert.equal(next.status, "offered"); assert.equal(next.reservation!.seatId, "A1"); assert.notEqual(next.reservationId, p.r);
  assert.equal((await request(`/api/reservations/${p.r}`)).data.status, "expired");
});
test("IV B: leaving an active offer revokes it immediately and advances queue", async () => {
  const p = await offered(); success(await leave(p.a));
  assert.equal((await view(p.a)).data.status, "left"); assert.equal((await view(p.b)).data.status, "offered");
  assert.equal((await request(`/api/reservations/${p.r}/checkout`, {})).status, 410);
});
test("IV B: offered seat uses existing point checkout, completion is done, bounce cannot revoke purchased ticket", async () => {
  const p = await offered();
  success(await request(`/api/reservations/${p.r}/checkout`, { points: 1000 }));
  const stripe = await (await fetch("http://127.0.0.1:3103/__state")).json();
  const session = stripe.sessions.find((s: { client_reference_id: string }) => s.client_reference_id === p.r);
  assert.equal(session.amount_total, 2200);
  success(await webhook(completed(session)));
  assert.equal((await view(p.a)).data.status, "done");
  assert.equal((await view(p.b)).data.status, "waiting");
  success(await leave(p.a)); assert.equal((await view(p.a)).data.status, "done");
  const delivery = await db.offerDelivery.findUniqueOrThrow({ where: { waitlistId: p.a } });
  if (delivery.providerId) success(await mailEvent(delivery.providerId, "email.bounced"));
  const ticket = (await request(`/api/reservations/${p.r}`)).data;
  assert.equal(ticket.status, "paid"); assert.equal(ticket.pointsUsed, 1000); assert.equal(ticket.cardAmount, 2200);
  assert.equal(await db.ticket.count(), 1);
});
test("IV C: signed bounce advances FIFO, duplicate/out-of-order delivery cannot revive offer", async () => {
  const p = await offered();
  const delivery = await until(() => db.offerDelivery.findUniqueOrThrow({ where: { waitlistId: p.a } }), d => !!d.providerId);
  const options = { id: `msg_${randomUUID()}` };
  success(await mailEvent(delivery.providerId!, "email.bounced", options));
  success(await mailEvent(delivery.providerId!, "email.bounced", options));
  success(await mailEvent(delivery.providerId!, "email.delivered", { when: new Date(Date.now() + 1000).toISOString() }));
  assert.equal((await view(p.a)).data.status, "missed"); assert.equal((await view(p.b)).data.status, "offered");
  assert.equal((await db.offerDelivery.findUniqueOrThrow({ where: { waitlistId: p.a } })).state, "bounced");
  assert.equal(await db.reservation.count(), 4);
});
test("IV C: invalid or stale signatures cannot release the offered seat", async () => {
  const p = await offered();
  const delivery = await until(() => db.offerDelivery.findUniqueOrThrow({ where: { waitlistId: p.a } }), d => !!d.providerId);
  assert.equal((await mailEvent(delivery.providerId!, "email.bounced", { bad: true })).status, 400);
  assert.equal((await mailEvent(delivery.providerId!, "email.bounced", { timestamp: "1000" })).status, 400);
  assert.equal((await view(p.a)).data.status, "offered"); assert.equal((await view(p.b)).data.status, "waiting");
});
test("IV C: lost send response reuses idempotency key and early bounce is reconciled", async () => {
  const holders = await fill(); const a = await join(); const b = await join("delivered+next@resend.dev"); success(a); success(b);
  await fetch("http://127.0.0.1:3104/__control", { method: "POST", body: JSON.stringify({ dropMail: true }) });
  await expire(holders[0]); await jobs();
  const state = await (await fetch("http://127.0.0.1:3104/__state")).json(); assert.equal(state.emails.length, 1);
  const emailId = state.emails[0].id;
  success(await mailEvent(emailId, "email.bounced"));
  await db.workItem.updateMany({ where: { kind: "offer", state: "pending" }, data: { availableAt: new Date(0) } });
  await jobs();
  assert.equal((await view(a.data.waitlistId)).data.status, "missed"); assert.equal((await view(b.data.waitlistId)).data.status, "offered");
  const all = await (await fetch("http://127.0.0.1:3104/__state")).json();
  assert.equal(all.emails.filter((m: { id: string }) => m.id === emailId).length, 1);
});
test("IV B/C: provider outage does not extend TTL, worker skips expired offer", async () => {
  await fetch("http://127.0.0.1:3104/__control", { method: "POST", body: JSON.stringify({ failMail: true }) });
  const p = await offered(); await jobs(); await expire(p.r); await jobs();
  assert.equal((await view(p.a)).data.status, "missed"); assert.equal((await view(p.b)).data.status, "offered");
});
test("IV B: cancelled discounted offer returns points and late payment is refunded", async () => {
  const p = await offered(); success(await request(`/api/reservations/${p.r}/checkout`, { points: 1000 }));
  const stripe = await (await fetch("http://127.0.0.1:3103/__state")).json();
  const session = stripe.sessions.find((s: { client_reference_id: string }) => s.client_reference_id === p.r);
  success(await leave(p.a)); success(await webhook(completed(session)));
  for (let i = 0; i < 5; i++) await jobs();
  const r = (await request(`/api/reservations/${p.r}`)).data;
  assert.equal(r.status, "expired"); assert.equal(r.refundStatus, "refunded");
  const attempt = await db.paymentAttempt.findFirstOrThrow({ where: { reservationId: p.r } }); assert.equal(attempt.pointsState, "released");
  assert.equal(await db.ticket.count(), 0);
});

test("IV C: definitive recipient rejection skips the offer immediately", async () => {
  const holders = await fill(); const a = await join(); const b = await join("delivered+recovery@resend.dev"); success(a); success(b);
  await fetch("http://127.0.0.1:3104/__control", { method: "POST", body: JSON.stringify({ mailStatus: 422 }) });
  await expire(holders[0]); await jobs();
  assert.equal((await db.waitlistEntry.findUniqueOrThrow({ where: { id: a.data.waitlistId } })).status, "missed");
  assert.equal((await db.waitlistEntry.findUniqueOrThrow({ where: { id: b.data.waitlistId } })).status, "offered");
});
test("IV B: payment racing withdrawal either retains one purchased ticket or refunds", async () => {
  const p = await offered(); success(await request(`/api/reservations/${p.r}/checkout`, { points: 0 }));
  const stripe = await (await fetch("http://127.0.0.1:3103/__state")).json();
  const session = stripe.sessions.find((s: { client_reference_id: string }) => s.client_reference_id === p.r);
  const results = await Promise.all([leave(p.a), webhook(completed(session), second)]); results.forEach(success);
  const state = (await view(p.a)).data.status;
  assert.ok(["left", "done"].includes(state));
  const r = (await request(`/api/reservations/${p.r}`)).data;
  if (state === "done") { assert.equal(r.status, "paid"); assert.equal(await db.ticket.count(), 1); }
  else { assert.equal(r.status, "expired"); assert.equal(r.refundStatus, "refunded"); assert.equal(await db.ticket.count(), 0); }
});
