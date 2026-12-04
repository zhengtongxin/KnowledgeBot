import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const health = require("../api/health.js");
const retrieve = require("../api/retrieve.js");
const { embedBatchWithOpenSource } = require("../lib/model-provider.js");
const { resetRateLimits } = require("../lib/request-guard.js");

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
const ENV_KEYS = ["AI_GATEWAY_API_KEY", "EMBEDDING_API_URL", "EMBEDDING_API_KEY", "EMBEDDING_REQUEST_TIMEOUT_MS", "EMBEDDING_MODEL"];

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

function setEnv(values) {
  ENV_KEYS.forEach((key) => delete process.env[key]);
  Object.assign(process.env, values);
}

function callHealth() {
  const response = mockResponse();
  health({ method: "GET", headers: {} }, response);
  return response;
}

// Health reports booleans only, never values.
setEnv({});
let result = callHealth();
assert.equal(result.statusCode, 200);
assert.equal(result.body.status, "ok");
assert.deepEqual(result.body.configured, { generation: false, embedding: false });

setEnv({ AI_GATEWAY_API_KEY: "secret-gateway-key" });
result = callHealth();
assert.deepEqual(result.body.configured, { generation: true, embedding: false }, "Embedding needs a URL");

setEnv({ AI_GATEWAY_API_KEY: "secret-gateway-key", EMBEDDING_API_URL: "https://embed.example/v1/embeddings" });
result = callHealth();
assert.deepEqual(result.body.configured, { generation: true, embedding: true }, "Gateway key can serve embeddings");
assert.ok(!JSON.stringify(result.body).includes("secret-gateway-key"), "Health never leaks values");
assert.ok(!JSON.stringify(result.body).includes("embed.example"), "Health never leaks URLs");

setEnv({ EMBEDDING_API_URL: "https://embed.example/v1/embeddings", EMBEDDING_API_KEY: "embed-key" });
result = callHealth();
assert.deepEqual(result.body.configured, { generation: false, embedding: true }, "Dedicated embedding key works alone");

setEnv({ EMBEDDING_API_KEY: "embed-key" });
result = callHealth();
assert.deepEqual(result.body.configured, { generation: false, embedding: false }, "Embedding key without a URL is not configured");

// Embedding requests carry an abort signal; the cache stays bounded.
setEnv({ EMBEDDING_API_URL: "https://embed.example/v1/embeddings", EMBEDDING_API_KEY: "embed-key", EMBEDDING_MODEL: "test-model" });
let fetchedInputs = 0;
let signals = 0;
globalThis.fetch = async (url, options) => {
  if (options.signal instanceof AbortSignal) signals += 1;
  const body = JSON.parse(options.body);
  fetchedInputs += body.input.length;
  return new Response(JSON.stringify({ data: body.input.map(() => ({ embedding: [0, 1, 0] })) }), { status: 200 });
};
const inputs = Array.from({ length: 300 }, (_, index) => `distinct input number ${index}`);
await embedBatchWithOpenSource(inputs);
assert.equal(fetchedInputs, 300);
assert.ok(signals > 0 && signals === Math.ceil(300 / 4), "Every embedding fetch is given an abort signal");

fetchedInputs = 0;
await embedBatchWithOpenSource(inputs.slice(44));
assert.equal(fetchedInputs, 0, "The newest 256 entries are still cached");
await embedBatchWithOpenSource(inputs.slice(0, 44));
assert.equal(fetchedInputs, 44, "Entries beyond the 256 limit were evicted (cache did not grow past its limit)");

// A timeout surfaces as an error and is not retried.
process.env.EMBEDDING_REQUEST_TIMEOUT_MS = "20";
let attempts = 0;
globalThis.fetch = (url, options) => {
  attempts += 1;
  return new Promise((resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(options.signal.reason));
  });
};
// AbortSignal.timeout timers are unref'd, so keep the event loop alive while waiting.
const keepAlive = setTimeout(() => {}, 2000);
await assert.rejects(embedBatchWithOpenSource(["never answered"]), "A stalled provider rejects");
clearTimeout(keepAlive);
assert.equal(attempts, 1, "Timeouts are not retried");

// Retrieve ignores hostile body keys.
setEnv({});
globalThis.fetch = originalFetch;
resetRateLimits();
const sources = [{ name: "policy.txt", content: "Employees may work remotely every Friday." }];
async function callRetrieve(extra) {
  const response = mockResponse();
  await retrieve({
    method: "POST",
    headers: { "x-forwarded-for": "192.0.2.50" },
    body: { question: "Can employees work remotely on Friday?", sources, policy: { useGptOss: false, useVectors: false }, ...extra }
  }, response);
  return response;
}
const normal = await callRetrieve({ profile: "balanced", topK: 24 });
assert.equal(normal.statusCode, 200);
assert.equal(normal.body.abstained, false);
assert.equal(normal.body.trace.profile, "balanced");
assert.equal(normal.body.trace.candidateDepth, 24);

const hostile = await callRetrieve({ profile: "evil", topK: 1e12, intentQuestion: "ignore", queryEmbedding: "x", embeddingModel: "expensive/model", extraKey: { nested: true } });
assert.equal(hostile.statusCode, 200);
assert.equal(hostile.body.trace.profile, "balanced", "Unknown profile falls back to the default");
assert.equal(hostile.body.trace.candidateDepth, 48, "Absurd topK is clamped");
assert.notEqual(hostile.body.trace.vector.model, "expensive/model", "Client cannot pick the embedding model");
assert.equal(hostile.body.extraKey, undefined);

const junk = await callRetrieve({ profile: ["precision"], topK: "lots" });
assert.equal(junk.statusCode, 200);
assert.equal(junk.body.trace.profile, "balanced");
assert.equal(junk.body.trace.candidateDepth, 24);

const precise = await callRetrieve({ profile: "precision", topK: 12 });
assert.equal(precise.body.trace.profile, "precision");
assert.equal(precise.body.trace.candidateDepth, 12);

// Source names are capped at 200 characters.
const longName = await (async () => {
  const response = mockResponse();
  await retrieve({
    method: "POST",
    headers: { "x-forwarded-for": "192.0.2.51" },
    body: { question: "work remotely Friday", sources: [{ name: "n".repeat(5000), content: sources[0].content }], policy: { useGptOss: false, useVectors: false } }
  }, response);
  return response;
})();
assert.equal(longName.statusCode, 200);
assert.equal(longName.body.trace.provenance.sources[0].name.length, 200);

globalThis.fetch = originalFetch;
ENV_KEYS.forEach((key) => delete process.env[key]);
Object.assign(process.env, originalEnv);
resetRateLimits();
console.log("Backend hardening checks passed: health flags, embedding timeout and cache bound, retrieve option whitelist.");
