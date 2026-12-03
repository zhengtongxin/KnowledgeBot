import assert from "node:assert/strict";
import { createRequire } from "node:module";

// Cold-start latency, gendered pronouns and markdown headings.
const require = createRequire(import.meta.url);
const provider = require("../lib/model-provider.js");
const { hasUnsupportedGenderedPronouns, neutralizePronouns } = provider;
const handler = require("../api/retrieve.js");
const { resetRateLimits } = require("../lib/request-guard.js");

// 1. Pronoun safeguard.
assert.equal(hasUnsupportedGenderedPronouns("He built Avibe.", [{ passage: "Tongxin built Avibe." }]), true);
assert.equal(hasUnsupportedGenderedPronouns("She leads the team.", [{ passage: "She leads the team." }]), false, "Pronouns stated by the source are kept");
assert.equal(hasUnsupportedGenderedPronouns("Tongxin built Avibe.", [{ passage: "Tongxin built Avibe." }]), false);
assert.equal(
  neutralizePronouns("He is a founder and his role is CTO. He was at JD.com before he joined. I met him; the idea was his."),
  "They are a founder and their role is CTO. They were at JD.com before they joined. I met them; the idea was theirs."
);
assert.equal(neutralizePronouns("She met her team and thanked her."), "They met their team and thanked them.");

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
function mockResponse() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}
async function ask(question, sources, policy = {}) {
  resetRateLimits();
  const response = mockResponse();
  await handler({ method: "POST", headers: {}, body: { question, sources, profile: "balanced", topK: 24, policy } }, response);
  assert.equal(response.statusCode, 200);
  return response.body;
}
const profileSources = [{ name: "profile.md", content: "Tongxin founded Avibe in 2024. Tongxin built an AI ticket-triage system at JD.com." }];

// 2. A gendered answer is rewritten before it reaches the user.
process.env.AI_GATEWAY_API_KEY = "test-key";
process.env.AI_GATEWAY_BASE_URL = "https://gateway.example/v1";
delete process.env.EMBEDDING_API_URL;
let calls = 0;
globalThis.fetch = async (url, options) => {
  calls += 1;
  const body = JSON.parse(options.body);
  const isRewrite = body.messages[0].content.startsWith("Rewrite the text");
  const content = isRewrite ? "Tongxin founded Avibe; they also built a ticket-triage system." : "He founded Avibe and he also built a ticket-triage system.";
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
};
const pronounResult = await ask("What did Tongxin build?", profileSources);
assert.equal(calls, 2, "One generation call plus one rewrite call");
assert.doesNotMatch(pronounResult.answer, /\b(he|his|him)\b/i);
assert.equal(pronounResult.trace.generation.pronounRewrite, true);

// 3. Slow embeddings (cold start) must not block the answer.
process.env.EMBEDDING_API_URL = "https://embed.example/v1/embeddings";
process.env.EMBEDDING_API_KEY = "embed-key";
process.env.EMBEDDING_TIMEOUT_MS = "150";
globalThis.fetch = async (url) => {
  if (String(url).includes("embed.example")) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return new Response(JSON.stringify({ data: [{ embedding: [1, 0] }, { embedding: [1, 0] }] }), { status: 200 });
  }
  return new Response(JSON.stringify({ choices: [{ message: { content: "Tongxin founded Avibe." } }] }), { status: 200 });
};
const startedAt = Date.now();
const slow = await ask("What did Tongxin found?", profileSources);
assert.ok(Date.now() - startedAt < 500, "Answer returns within the embedding budget");
assert.match(slow.trace.vector.error, /warming/);
assert.match(slow.answer, /Avibe/);
await new Promise((resolve) => setTimeout(resolve, 700));

// 4. Markdown headings are never evidence, even long ones.
delete process.env.EMBEDDING_API_URL;
const headings = await ask("What does the handbook say about leave?", [{
  name: "handbook.md",
  content: "# Northwind Robotics Employee Handbook For All Full-Time Staff\n\n## Leave\nFull-time employees receive 18 days of annual leave per year."
}], { useGptOss: false });
assert.doesNotMatch(headings.evidence.map((item) => item.sentence).join("\n"), /^#/m);

globalThis.fetch = originalFetch;
process.env = originalEnv;
console.log("cold-start, pronoun and heading tests passed");
