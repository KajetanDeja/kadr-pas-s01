import { createHash, timingSafeEqual } from "node:crypto";
import { ApiError } from "./errors";
import { limitRequests } from "./rate-limit";

const digest = (value: string) => createHash("sha256").update(value).digest();

export async function authenticatePartner(request: Request) {
  const token = /^Bearer ([!-~]{1,255})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (token) {
    const provided = digest(token);
    const keys = [
      { id: "partner-a", secret: process.env.PARTNER_A_API_KEY },
      { id: "partner-b", secret: process.env.PARTNER_B_API_KEY }
    ];
    const matches = keys.filter(({ secret }) => secret && timingSafeEqual(provided, digest(secret)));
    if (matches.length === 1) {
      await limitRequests(`partner:${matches[0].id}`, 60, 60);
      return matches[0].id;
    }
  }
  throw new ApiError(401, "INVALID_API_KEY", "Podaj poprawny klucz partnera.", { "WWW-Authenticate": "Bearer" });
}
