import { Resolver } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";

// Włączane wyłącznie przez runner przez --import, nigdy przez env aplikacji.
globalThis.kadrStripeTransport = { host: "127.0.0.1", port: 3103, protocol: "http" };
const originalFetch = globalThis.fetch;
globalThis.kadrServiceFetch = (input, options) => {
  const url = new URL(input);
  const service = url.hostname === "api.resend.com" ? "resend" : "voucherify";
  return originalFetch(`http://127.0.0.1:3104/${service}${url.pathname}${url.search}`, options);
};
// Keep the production DNS check and HTTP request setup in the integration path.
const resolve4 = Resolver.prototype.resolve4;
Resolver.prototype.resolve4 = function (hostname, ...args) {
  if (hostname === "partner-hooks.example.net") return Promise.resolve(["8.8.8.8"]);
  if (hostname === "private-hooks.example.net") return Promise.resolve(["127.0.0.1"]);
  return resolve4.call(this, hostname, ...args);
};
const httpsRequest = https.request;
https.request = (url, options, callback) => {
  if (!(url instanceof URL) || url.hostname !== "partner-hooks.example.net") return httpsRequest(url, options, callback);
  return http.request(`http://127.0.0.1:3104/partner${url.pathname}`, {
    method: options.method, signal: options.signal, headers: options.headers
  }, callback);
};
syncBuiltinESMExports();
