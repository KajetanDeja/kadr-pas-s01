import { z } from "zod";
import { ApiError } from "./errors";
import { handle, readRawBody } from "./http";
import { authenticatePartner } from "./partner-auth";

export function withPartner(request: Request, action: (partnerId: string) => Promise<Response>) {
  return handle(async () => action(await authenticatePartner(request)));
}

export async function readWebhookUrl(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new ApiError(415, "JSON_REQUIRED", "Wyślij dane jako application/json.");
  }
  const raw = await readRawBody(request, 4096);
  let body: unknown;
  try { body = JSON.parse(raw); }
  catch { throw new ApiError(400, "INVALID_JSON", "Niepoprawny JSON."); }
  const parsed = z.object({ url: z.string().max(2048) }).strict().safeParse(body);
  if (!parsed.success) throw new ApiError(400, "INVALID_INPUT", "Podaj adres URL webhooka.");
  return parsed.data.url;
}
