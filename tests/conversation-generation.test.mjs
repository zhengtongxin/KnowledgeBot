import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

// Regressions found by testing the live site as a user.
const require = createRequire(import.meta.url);
const handler = require("../api/retrieve.js");
const { resetRateLimits } = require("../lib/request-guard.js");
const { parseGeneratedAnswer } = handler;

const handbook = await readFile(new URL("./fixtures/northwind-handbook.md", import.meta.url), "utf8");
const profile = JSON.parse(await readFile(new URL("../outputs/tongxin-public-profile-workspace.json", import.meta.url), "utf8"));
const handbookSources = [{ name: "northwind-handbook.md", content: handbook }];
const profileSources = profile.sources.map(({ name, content }) => ({ name, content }));

function mockResponse() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

async function ask(question, sources, { history = [], useGptOss = false } = {}) {
  resetRateLimits();
  const response = mockResponse();
  await handler({
    method: "POST",
    headers: {},
    body: {
      question,
      sources,
      profile: "balanced",
      topK: 24,
      messages: history.map((text) => ({ role: "user", text })),
      policy: { useGptOss, useVectors: false }
    }
  }, response);
  assert.equal(response.statusCode, 200);
  return response.body;
}

const evidenceText = (result) => result.evidence.map((item) => item.sentence).join("\n");

// 1. Earlier turns must not steer an unrelated new question.
const nus = await ask("What did Tongxin study at NUS?", profileSources, { history: ["What did Tongxin do at JD.com?"] });
assert.match(evidenceText(nus), /Bachelor|Economics/, "NUS question must not be answered with JD.com evidence");
assert.doesNotMatch(evidenceText(nus), /JD\.com/);
assert.equal(nus.trace.context.usedHistory, false);

const build = await ask("what did tongxin build", profileSources, { history: ["what is tongxin working as now?"] });
assert.match(evidenceText(build), /Avibe/, "'now' in an earlier question must not force current-role evidence");

const claim = await ask("How long do I have to submit an expense claim?", handbookSources, {
  history: ["I bought a 350 SGD keyboard, who approves it?", "How many days of annual leave do I get?"]
});
assert.doesNotMatch(evidenceText(claim), /annual leave/, "Leave evidence must not leak into an expenses question");

// A genuine follow-up still uses the earlier turn.
const followUp = await ask("and when do they renew?", [{ name: "accounts.md", content: "Annual subscriptions renew on the contract anniversary date. Monthly plans can be cancelled at any time." }], {
  history: ["Tell me about annual subscriptions"]
});
assert.match(evidenceText(followUp), /anniversary/);

// 2. The model receives neighbouring context, not just one sentence.
const originalFetch = globalThis.fetch;
process.env.AI_GATEWAY_API_KEY = "test-key";
process.env.AI_GATEWAY_BASE_URL = "https://gateway.example/v1";
let promptSent = "";
let modelReply = "";
globalThis.fetch = async (url, options) => {
  promptSent = JSON.parse(options.body).messages.at(-1).content;
  return new Response(JSON.stringify({ choices: [{ message: { content: modelReply } }], usage: {} }), { status: 200 });
};

modelReply = "A 350 SGD expense needs approval from the finance team.";
const keyboard = await ask("I bought a 350 SGD keyboard, who approves it?", handbookSources, { useGptOss: true });
assert.match(promptSent, /under 200 SGD/);
assert.match(promptSent, /200 SGD or more need approval from the finance team/, "The exception sentence must reach the model");
assert.equal(keyboard.abstained, false);

// 3. Confidence follows the model's verdict.
modelReply = "INSUFFICIENT_EVIDENCE: The handbook does not describe parental leave.";
const parental = await ask("What is the parental leave policy?", handbookSources, { useGptOss: true });
assert.equal(parental.abstained, true, "A model 'cannot answer' must be reported as abstained");
assert.ok(Number.parseInt(parental.confidence, 10) <= 45, `Confidence must be low, got ${parental.confidence}`);
assert.doesNotMatch(parental.answer, /INSUFFICIENT_EVIDENCE/, "The marker is stripped before display");

modelReply = "Lost laptops must be reported to the IT helpdesk within 24 hours.";
const laptop = await ask("What happens if I lose my laptop?", handbookSources, { useGptOss: true });
assert.match(promptSent, /Lost laptops must be reported/, "Weak but relevant passages still reach the model");
assert.equal(laptop.abstained, false);
assert.equal(laptop.confidence, "68%", "Answers from weak retrieval stay under the review-queue line");
assert.ok(laptop.evidence.length > 0);

assert.equal(parseGeneratedAnswer("I'm sorry, but the provided evidence does not contain Tongxin's email address.").insufficient, true);
assert.equal(parseGeneratedAnswer("Passwords are stored in 1Password.").insufficient, false);

globalThis.fetch = originalFetch;
delete process.env.AI_GATEWAY_API_KEY;
delete process.env.AI_GATEWAY_BASE_URL;
console.log("Conversation and generation checks passed: history isolation, context passages, model-verdict confidence.");
