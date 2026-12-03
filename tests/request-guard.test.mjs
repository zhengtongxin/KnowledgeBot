import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { guardRequest, isOriginAllowed, resetRateLimits } = require("../lib/request-guard.js");
const retrieve = require("../api/retrieve.js");
const generate = require("../api/generate.js");

function mockResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

// Origin allowlist.
assert.equal(isOriginAllowed(undefined), true, "Requests without Origin (server-to-server) are allowed");
assert.equal(isOriginAllowed("https://knowledgebot-studio.vercel.app"), true);
assert.equal(isOriginAllowed("https://knowledgebot-studio-git-main-x.vercel.app"), true, "Preview deployments are allowed");
assert.equal(isOriginAllowed("https://evil.example"), false);
assert.equal(isOriginAllowed("https://knowledgebot-studio.vercel.app.evil.example"), false);

const crossSite = mockResponse();
await generate({ method: "POST", headers: { origin: "https://evil.example" }, body: { question: "hi" } }, crossSite);
assert.equal(crossSite.statusCode, 403, "Cross-site browser calls must not spend model credits");

// Rate limit per client and route.
resetRateLimits();
const client = { headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1" } };
for (let index = 0; index < 3; index += 1) {
  assert.equal(guardRequest(client, mockResponse(), { route: "test", limitPerMinute: 3 }), true);
}
const limited = mockResponse();
assert.equal(guardRequest(client, limited, { route: "test", limitPerMinute: 3 }), false);
assert.equal(limited.statusCode, 429);
assert.ok(Number(limited.headers["Retry-After"]) >= 1);
assert.equal(guardRequest({ headers: { "x-forwarded-for": "198.51.100.9" } }, mockResponse(), { route: "test", limitPerMinute: 3 }), true, "Other clients are unaffected");
assert.equal(guardRequest(client, mockResponse(), { route: "other", limitPerMinute: 3 }), true, "Limits are per route");

// The retrieve route is guarded end to end.
resetRateLimits();
const sources = [{ name: "a.txt", content: "Employees may work remotely every Friday." }];
let lastStatus = 0;
for (let index = 0; index < 21; index += 1) {
  const response = mockResponse();
  await retrieve({ method: "POST", headers: { "x-forwarded-for": "192.0.2.1" }, body: { question: "remote Friday", sources, policy: { useGptOss: false } } }, response);
  lastStatus = response.statusCode;
}
assert.equal(lastStatus, 429, "Retrieve is limited to 20 requests per minute per client");
resetRateLimits();

console.log("Request guard checks passed: origin allowlist, per-client rate limits, guarded routes.");
