import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const handler = require("../api/retrieve.js");
const { retrieveEvidence } = handler;

const sources = [{
  name: "remote-policy.txt",
  content: "Employees may work remotely every Friday. Manager approval is not required."
}];

const balanced = retrieveEvidence("Can employees work remotely on Friday?", sources, {
  profile: "balanced",
  topK: 24
});
assert.match(balanced.answer, /Employees may work remotely every Friday/);
assert.equal(balanced.evidenceSource, "remote-policy.txt");
assert.equal(balanced.sources, "1 source");
assert.equal(balanced.abstained, false);

const precision = retrieveEvidence("What is the office seating policy?", sources, {
  profile: "precision",
  topK: 12
});
assert.equal(precision.abstained, true);
assert.match(precision.answer, /enough high-confidence evidence/);

const balancedWeak = retrieveEvidence("What is the office seating policy?", sources, {
  profile: "balanced",
  topK: 12
});
assert.equal(balancedWeak.abstained, true);

const recall = retrieveEvidence("remote Friday work", sources, {
  profile: "recall",
  topK: 48
});
assert.equal(recall.trace.profile, "recall");
assert.ok(recall.trace.retainedEvidence > 0);
assert.equal(recall.trace.ranking, "tf-idf+phrase+length-normalized+provenance");

const ranked = retrieveEvidence("remote work policy", [
  { name: "generic.txt", content: "Work is important for every team." },
  { name: "remote-policy.txt", content: "The remote work policy allows Friday work." }
], { profile: "balanced", topK: 24 });
assert.equal(ranked.evidenceSource, "remote-policy.txt");
assert.ok(ranked.trace.queryTerms.includes("remote"));

const concept = retrieveEvidence("What does WFH allow?", [{
  name: "remote-policy.txt",
  content: "Employees may work remotely every Friday."
}], { profile: "balanced", topK: 24 });
assert.equal(concept.evidenceSource, "remote-policy.txt");

const deduplicated = retrieveEvidence("remote work policy", [{
  name: "duplicate.txt",
  content: "The remote work policy allows Friday work. The remote work policy allows Friday work."
}], { profile: "recall", topK: 24 });
assert.equal(deduplicated.trace.retainedEvidence, 1);
assert.equal(deduplicated.trace.duplicatesSuppressed, true);

function responseMock() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return body; }
  };
}

const methodResponse = responseMock();
await handler({ method: "GET", body: {} }, methodResponse);
assert.equal(methodResponse.statusCode, 405);

const invalidResponse = responseMock();
await handler({ method: "POST", body: { question: "" } }, invalidResponse);
assert.equal(invalidResponse.statusCode, 400);

const validResponse = responseMock();
await handler({ method: "POST", body: { question: "Remote Friday", profile: "balanced", sources, policy: { useGptOss: false } } }, validResponse);
assert.equal(validResponse.statusCode, 200);
assert.match(validResponse.body.traceId, /^kb_/);
assert.match(validResponse.body.resumeToken, /^kb_/);
assert.equal(validResponse.body.trace.checkpoints.length, 5);
assert.equal(validResponse.headers["Cache-Control"], "no-store");

const redactionResponse = responseMock();
await handler({
  method: "POST",
  body: {
    question: "Who is the contact?",
    profile: "recall",
    policy: { mode: "enforce", piiRedaction: true, useGptOss: false },
    sources: [{ name: "contact.txt", content: "Contact ada@example.com or +1 415 555 0123. Secret ghp_abcdefghijklmno." }]
  }
}, redactionResponse);
assert.doesNotMatch(redactionResponse.body.answer, /ada@example\.com|\+1 415 555 0123|ghp_abcdefghijklmno/);
assert.equal(redactionResponse.body.trace.policy.mode, "enforce");
assert.ok(redactionResponse.body.trace.policy.redactions >= 3);
assert.equal(redactionResponse.body.trace.provenance.sources[0].name, "contact.txt");

const report = retrieveEvidence("Summarize the remote work policy", [{
  name: "remote-policy.txt",
  content: "Employees may work remotely every Friday. Remote work does not require manager approval. The remote work policy keeps the office open for optional collaboration."
}], { profile: "recall", topK: 24 });
assert.match(report.answer, /^Key findings:/);
assert.match(report.answer, /does not require manager approval/i);
assert.equal(report.sources, "1 source");
assert.equal(report.chunks, "3 chunks");

const entityRanked = retrieveEvidence("What OCBC technologies did Tongxin use?", [
  { name: "avibe.txt", content: "Tongxin built Avibe and uses automation." },
  { name: "ocbc.txt", content: "Tongxin used Apache, OAuth 2.0, F5, OpenShift, and Control-M at OCBC." }
], { profile: "balanced", topK: 24 });
assert.equal(entityRanked.evidenceSource, "ocbc.txt");

const vectorRanked = retrieveEvidence("Find the matching source", [
  { name: "wrong.txt", content: "Unrelated content.", embedding: [1, 0, 0] },
  { name: "right.txt", content: "Unrelated content.", embedding: [0, 1, 0] }
], { profile: "balanced", topK: 24, queryEmbedding: [0, 1, 0], embeddingModel: "bge-m3" });
assert.equal(vectorRanked.evidenceSource, "right.txt");
assert.equal(vectorRanked.trace.vector.used, true);

const colloquialRole = retrieveEvidence("what is tongxin working as now?", [
  { name: "profile.txt", content: "Tongxin's current role is Platform & AI Automation Engineer at Xiaomi Technologies Singapore." }
], { profile: "balanced", topK: 24 });
assert.match(colloquialRole.answer, /Platform & AI Automation Engineer/);

const colloquialBuild = retrieveEvidence("what did tongxin build", [
  { name: "profile.txt", content: "Tongxin built and owns Avibe at Xiaomi Technologies Singapore." }
], { profile: "balanced", topK: 24 });
assert.match(colloquialBuild.answer, /Avibe/);

const synthesized = retrieveEvidence("Tell me about Tongxin's experience at OCBC", [
  { name: "profile.txt", content: "Tongxin worked at OCBC as Manager. Tongxin used Apache and OAuth 2.0 at OCBC. Tongxin automated housekeeping for 50 servers at OCBC." }
], { profile: "recall", topK: 24 });
assert.match(synthesized.answer, /^Key findings:/);
assert.ok(synthesized.answer.split("•").length >= 2);

const contextualResponse = responseMock();
await handler({
  method: "POST",
  body: {
    question: "What day is that allowed?",
    profile: "balanced",
    sources,
    messages: [
      { role: "user", text: "Can employees work remotely on Friday?" },
      { role: "bot", text: "Yes, employees may work remotely every Friday." }
    ],
    policy: { useGptOss: false }
  }
}, contextualResponse);
assert.match(contextualResponse.body.answer, /remote.*Friday/i);
assert.equal(contextualResponse.body.trace.context.messages, 2);
assert.equal(contextualResponse.body.trace.context.priorQuestions, 1);

console.log("API retrieval checks passed: grounded answer, Precision abstention, Recall coverage.");
