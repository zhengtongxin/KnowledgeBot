import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { retrieveEvidence } = require("../api/retrieve.js");

const corpus = [
  { name: "remote-policy.txt", content: "Employees may work remotely every Friday. Manager approval is not required." },
  { name: "billing-guide.txt", content: "Refunds are returned to the original payment method within five business days." },
  { name: "security-standard.txt", content: "Customer data is encrypted at rest with AES-256 and in transit with TLS." },
  { name: "onboarding-guide.txt", content: "New customers complete workspace setup before inviting teammates." },
  { name: "research-notes.txt", content: "Interview participants want faster onboarding and clearer account ownership." },
  { name: "account-handbook.txt", content: "Annual subscriptions renew on the contract anniversary date." }
];

const cases = [
  { question: "Can employees work remotely on Friday?", profile: "balanced", expected: "remote-policy.txt" },
  { question: "How long do refunds take?", profile: "balanced", expected: "billing-guide.txt" },
  { question: "How is customer data encrypted?", profile: "balanced", expected: "security-standard.txt" },
  { question: "What happens before inviting teammates?", profile: "balanced", expected: "onboarding-guide.txt" },
  { question: "What did interview participants want?", profile: "recall", expected: "research-notes.txt" },
  { question: "When do annual subscriptions renew?", profile: "balanced", expected: "account-handbook.txt" },
  { question: "What does WFH allow?", profile: "balanced", expected: "remote-policy.txt" },
  { question: "What is the office seating policy?", profile: "precision", expected: null },
  { question: "What is the legal hold period?", profile: "precision", expected: null }
];

let sourceCorrect = 0;
let answerable = 0;
let abstentionCorrect = 0;
let abstentions = 0;
let retainedRelevant = 0;
let retainedTotal = 0;
let expectedFound = 0;
let expectedTotal = 0;

for (const testCase of cases) {
  const result = retrieveEvidence(testCase.question, corpus, {
    profile: testCase.profile,
    topK: 24
  });
  if (testCase.expected) {
    answerable += 1;
    expectedTotal += 1;
    if (result.evidenceSource === testCase.expected) sourceCorrect += 1;
    if (result.evidenceSource) expectedFound += 1;
  } else {
    abstentions += 1;
    if (result.abstained) abstentionCorrect += 1;
  }
  const relevantRetained = testCase.expected && result.evidenceSource === testCase.expected ? 1 : 0;
  retainedRelevant += relevantRetained;
  retainedTotal += Math.min(result.trace.retainedEvidence, 3);
}

const metrics = {
  sourceAccuracy: sourceCorrect / answerable,
  abstentionAccuracy: abstentionCorrect / abstentions,
  retrievalPrecision: retainedRelevant / Math.max(retainedTotal, 1),
  retrievalRecall: expectedFound / expectedTotal
};

assert.ok(metrics.sourceAccuracy >= 0.85, `Source accuracy too low: ${metrics.sourceAccuracy}`);
assert.ok(metrics.abstentionAccuracy === 1, `Abstention accuracy too low: ${metrics.abstentionAccuracy}`);
assert.ok(metrics.retrievalPrecision >= 0.35, `Retrieval precision too low: ${metrics.retrievalPrecision}`);
assert.ok(metrics.retrievalRecall >= 0.85, `Retrieval recall too low: ${metrics.retrievalRecall}`);

console.log("Retrieval evaluation passed:", metrics);
