import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { validateGenerateBody } = createRequire(import.meta.url)("../lib/validate-generate.js");

assert.equal(validateGenerateBody(null).ok, false);
assert.equal(validateGenerateBody([]).ok, false);
assert.equal(validateGenerateBody({ question: "  " }).ok, false);
assert.equal(validateGenerateBody({ question: "hi", evidence: "x" }).ok, false);

const ok = validateGenerateBody({
  question: "q".repeat(5000),
  evidence: [
    { passage: "p".repeat(5000), sourceName: "Doc", extra: "dropped" },
    "not an object",
    { passage: "" },
    ...Array.from({ length: 20 }, () => ({ sentence: "s" }))
  ],
  trace: { latencyMs: 12, ok: true, note: "n", nested: { a: 1 }, list: [1] }
});
assert.ok(ok.ok);
assert.equal(ok.value.question.length, 2000);
assert.equal(ok.value.evidence.length <= 8, true);
assert.equal(ok.value.evidence[0].passage.length, 2000);
assert.equal("extra" in ok.value.evidence[0], false);
assert.deepEqual(ok.value.trace, { latencyMs: 12, ok: true, note: "n" });
console.log("validate-generate ok");
