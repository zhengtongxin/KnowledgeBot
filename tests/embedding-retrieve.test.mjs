import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const handler = require("../api/retrieve.js");

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
process.env.EMBEDDING_API_URL = "https://ai-gateway.vercel.sh/v1/embeddings";
process.env.AI_GATEWAY_API_KEY = "gateway-key";
process.env.EMBEDDING_MODEL = "alibaba/qwen3-embedding-8b";
process.env.EMBEDDING_PROVIDER_ORDER = "nebius,deepinfra";

globalThis.fetch = async (url, options) => {
  const body = JSON.parse(options.body);
  assert.equal(url, "https://ai-gateway.vercel.sh/v1/embeddings");
  assert.equal(body.model, "alibaba/qwen3-embedding-8b");
  assert.deepEqual(body.providerOptions.gateway.order, ["nebius", "deepinfra"]);
  assert.ok(Array.isArray(body.input) && body.input.length === 2);
  return new Response(JSON.stringify({
    data: body.input.map((_, index) => ({ embedding: index === 0 ? [0, 1, 0] : [0, 1, 0] }))
  }), { status: 200 });
};

const response = {
  statusCode: 0,
  headers: {},
  setHeader(key, value) { this.headers[key] = value; },
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return body; }
};

await handler({
  method: "POST",
  body: {
    question: "Find the matching source",
    profile: "balanced",
    sources: [{ name: "profile.txt", content: "Unrelated content." }],
    policy: { useGptOss: false }
  }
}, response);

assert.equal(response.statusCode, 200);
assert.equal(response.body.trace.vector.used, true);
assert.equal(response.body.trace.vector.configured, true);
assert.equal(response.body.trace.vector.model, "alibaba/qwen3-embedding-8b");

globalThis.fetch = originalFetch;
Object.assign(process.env, originalEnv);
console.log("Embedding retrieval checks passed: Gateway batching and live vector scoring.");
