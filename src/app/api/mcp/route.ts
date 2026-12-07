import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { config } from "@/server/config";
import { ApiError } from "@/server/errors";
import { readRawBody } from "@/server/http";
import { idempotencyKey } from "@/server/partner-booking";
import { withPartner } from "@/server/partner-http";
import { createPartnerMcp } from "@/server/partner-mcp";

export function POST(request: Request) {
  return withPartner(request, async (partnerId) => {
    const origin = request.headers.get("origin");
    if (origin && origin !== config().APP_URL?.replace(/\/$/, "")) {
      throw new ApiError(403, "INVALID_ORIGIN", "Niedozwolone źródło żądania MCP.");
    }
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      throw new ApiError(415, "JSON_REQUIRED", "Wyślij dane jako application/json.");
    }
    const raw = await readRawBody(request, 4096);
    let message: unknown;
    try { message = JSON.parse(raw); }
    catch { throw new ApiError(400, "INVALID_JSON", "Niepoprawny JSON."); }
    if (Array.isArray(message)) throw new ApiError(400, "BATCH_UNSUPPORTED", "Wyślij jedną wiadomość MCP na żądanie.");

    const server = createPartnerMcp(partnerId, idempotencyKey(request));
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    try {
      await server.connect(transport);
      return await transport.handleRequest(request, { parsedBody: message });
    } finally { await server.close(); }
  });
}

function unsupported(request: Request) {
  return withPartner(request, async () => {
    throw new ApiError(405, "METHOD_NOT_ALLOWED", "Serwer MCP obsługuje żądania POST.", { Allow: "POST" });
  });
}

export const GET = unsupported;
export const DELETE = unsupported;
