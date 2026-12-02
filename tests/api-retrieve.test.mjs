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

const recall = retrieveEvidence("remote Friday work", sources, {
  profile: "recall",
  topK: 48
});
assert.equal(recall.trace.profile, "recall");
assert.ok(recall.trace.retainedEvidence > 0);

console.log("API retrieval checks passed: grounded answer, Precision abstention, Recall coverage.");
