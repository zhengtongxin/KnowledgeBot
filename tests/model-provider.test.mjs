import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { embedBatchWithOpenSource, generateWithGptOss, embedWithOpenSource } = require("../lib/model-provider.js");

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
process.env.AI_GATEWAY_API_KEY = "test-key";
process.env.AI_GATEWAY_BASE_URL = "https://gateway.example/v1";
process.env.GPT_OSS_MODEL = "openai/gpt-oss-20b";
process.env.EMBEDDING_API_URL = "https://ai-gateway.vercel.sh/v1/embeddings";
process.env.EMBEDDING_API_KEY = "embed-key";
process.env.EMBEDDING_MODEL = "bge-m3";
process.env.EMBEDDING_PROVIDER_ORDER = "nebius,deepinfra";

let lastRequest;
globalThis.fetch = async (url, options) => {
  lastRequest = { url, options, body: JSON.parse(options.body) };
  if (url.includes("gateway.example")) {
    return new Response(JSON.stringify({ choices: [{ message: { content: "GPT-OSS ready" } }], usage: { total_tokens: 12 } }), { status: 200 });
  }
  return new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }), { status: 200 });
};

const generated = await generateWithGptOss({
  question: "What did he build?",
  evidence: [{ sourceName: "profile", sentence: "Tongxin built Avibe." }],
  messages: [
    { role: "user", text: "Who is Tongxin?" },
    { role: "bot", text: "Tongxin is an AI automation engineer." }
  ]
});
assert.equal(generated.text, "GPT-OSS ready");
assert.equal(lastRequest.body.model, "openai/gpt-oss-20b");
assert.deepEqual(lastRequest.body.messages.slice(1, 3).map((message) => message.role), ["user", "assistant"]);

const embedding = await embedWithOpenSource("Tongxin works on AI.");
assert.deepEqual(embedding, [0.1, 0.2, 0.3]);
assert.equal(lastRequest.body.model, "bge-m3");
assert.deepEqual(lastRequest.body.providerOptions.gateway.order, ["nebius", "deepinfra"]);

const batch = await embedBatchWithOpenSource(["Tongxin works on AI.", "A second source"]);
assert.deepEqual(batch, [[0.1, 0.2, 0.3], [0.1, 0.2, 0.3]]);
assert.deepEqual(lastRequest.body.input, ["A second source"], "Embedding cache must avoid re-embedding unchanged text");

let embeddingAttempts = 0;
globalThis.fetch = async () => {
  embeddingAttempts += 1;
  if (embeddingAttempts === 1) return new Response("", { status: 429, headers: { "retry-after": "0" } });
  return new Response(JSON.stringify({ data: [{ embedding: [0.4, 0.5, 0.6] }] }), { status: 200 });
};
const retried = await embedBatchWithOpenSource(["Retry after rate limiting"]);
assert.deepEqual(retried, [[0.4, 0.5, 0.6]]);
assert.equal(embeddingAttempts, 2, "Rate-limited embeddings must retry");

let batchRequests = 0;
globalThis.fetch = async (url, options) => {
  batchRequests += 1;
  const body = JSON.parse(options.body);
  return new Response(JSON.stringify({ data: body.input.map(() => ({ embedding: [0.7, 0.8, 0.9] })) }), { status: 200 });
};
const splitBatch = await embedBatchWithOpenSource(["a".repeat(5000), "b".repeat(5000)]);
assert.deepEqual(splitBatch, [[0.7, 0.8, 0.9], [0.7, 0.8, 0.9]]);
assert.equal(batchRequests, 2, "Large embedding inputs must be split into bounded batches");

globalThis.fetch = originalFetch;
Object.assign(process.env, originalEnv);
console.log("Model provider checks passed: GPT-OSS generation and open-source embeddings.");
