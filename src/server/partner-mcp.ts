import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { getEvent, listEvents, reserve } from "./booking";
import { ApiError } from "./errors";
import { getPartnerReservation } from "./partner-booking";
import { paymentConfig } from "./stripe";
import { reservationId, reservationInput } from "./validation";

async function tool(action: () => Promise<object>): Promise<CallToolResult> {
  try {
    const result = await action();
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch (error) {
    if (!(error instanceof ApiError)) {
      console.error("KADR: błąd narzędzia MCP", error instanceof Error ? error.name : "UnknownError");
    }
    const detail = error instanceof ApiError
      ? { code: error.code, message: error.message }
      : { code: "INTERNAL_ERROR", message: "Nie udało się wykonać operacji." };
    return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: detail }) }] };
  }
}

const localDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" });
const readOnly = { readOnlyHint: true };

export function createPartnerMcp(partnerId: string, idempotencyKey: string | undefined) {
  const server = new McpServer({ name: "KADR PAS", version: "1.0.0" });
  server.registerTool("search_events", {
    description: "Znajdź seanse po tytule, gatunku lub dacie w polskiej strefie czasowej.",
    inputSchema: { query: z.string().trim().max(100).optional(), date: z.iso.date().optional() },
    annotations: readOnly
  }, ({ query, date }) => tool(async () => {
    const term = query?.toLocaleLowerCase("pl");
    const events = await listEvents();
    return { events: events.filter(event =>
      (!term || `${event.title} ${event.genre}`.toLocaleLowerCase("pl").includes(term)) &&
      (!date || localDate.format(event.startsAt) === date)
    ) };
  }));
  server.registerTool("get_seats", {
    description: "Sprawdź, które fotele są wolne na danym seansie.",
    inputSchema: { eventId: reservationInput.shape.eventId },
    annotations: readOnly
  }, ({ eventId }) => tool(async () => {
    const view = await getEvent(eventId);
    const taken = new Set(view.takenSeats);
    return { ...view, availableSeats: view.seats.filter(seat => !taken.has(seat)) };
  }));
  server.registerTool("reserve_seat", {
    description: "Zarezerwuj wybrany fotel, używając imienia i e-maila klienta. Przekaż klientowi paymentUrl, aby sam opłacił bilet.",
    inputSchema: reservationInput,
    annotations: { destructiveHint: false }
  }, (input) => tool(async () => {
    const { origin } = paymentConfig();
    const result = await reserve(input, { id: partnerId, payment: "stripe", idempotencyKey });
    return {
      reservationId: result.reservationId, expiresAt: result.expiresAt,
      paymentUrl: `${origin}/platnosc/${result.paymentAccessId}`
    };
  }));
  server.registerTool("get_reservation", {
    description: "Sprawdź stan rezerwacji i kod biletu, jeśli bilet jest już opłacony.",
    inputSchema: { reservationId },
    annotations: readOnly
  }, ({ reservationId: id }) => tool(() => getPartnerReservation(partnerId, id)));
  return server;
}
