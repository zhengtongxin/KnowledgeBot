import assert from "node:assert/strict";
import vm from "node:vm";
import { loadAppSource } from "./helpers/load-app.mjs";

const app = await loadAppSource();
const start = app.indexOf("function utf8Bytes");
const end = app.indexOf("async function requestServerAnswer");
assert.ok(start >= 0 && end > start, "Request budget implementation was not found");

const context = vm.createContext({ TextEncoder });
vm.runInContext(`${app.slice(start, end)}\nthis.budget = { utf8Bytes, fitSourcesToBudget, serverFailureMode };`, context);
const { utf8Bytes, fitSourcesToBudget, serverFailureMode } = context.budget;
const size = (list) => utf8Bytes(JSON.stringify(list));

const small = [{ id: "a", content: "short" }, { id: "b", content: "text" }];
const untouched = fitSourcesToBudget(small, 10000);
assert.equal(untouched.trimmed, false);
assert.equal(untouched.sources, small);

const mixed = [
  { id: "long", content: "a".repeat(5000) },
  { id: "mid", content: "b".repeat(1000) },
  { id: "tiny", content: "c".repeat(50) }
];
const limit = 2500;
const result = fitSourcesToBudget(mixed, limit);
assert.equal(result.trimmed, true);
assert.ok(size(result.sources) <= limit, "Trimmed sources must fit the limit");
assert.deepEqual(result.sources.map((source) => source.id), ["long", "mid", "tiny"]);
assert.ok(result.sources.every((source) => source.content.length > 0), "Every source keeps content");
const [long, mid, tiny] = result.sources.map((source) => source.content.length);
assert.ok(long < 5000, "Longest source is trimmed");
assert.ok(long <= mid || mid === 1000, "Longest is trimmed before shorter ones");
assert.equal(tiny, 50, "Shortest source is untouched");
assert.equal(mixed[0].content.length, 5000, "Input is not mutated");

const chinese = [{ id: "zh", content: "知识库".repeat(2000) }, { id: "en", content: "x".repeat(2000) }];
assert.ok(utf8Bytes(chinese[0].content) === chinese[0].content.length * 3, "Chinese characters are 3 bytes each");
const zhLimit = 4000;
assert.ok(size(chinese) > zhLimit);
const zh = fitSourcesToBudget(chinese, zhLimit);
assert.equal(zh.trimmed, true);
assert.ok(size(zh.sources) <= zhLimit, "Multi-byte text is measured in bytes");
assert.ok(zh.sources[0].content.length < 2000 && zh.sources[0].content.length > 0);
assert.ok(JSON.stringify(zh.sources).length < zhLimit, "Fits even by character count");

console.log("Request budget checks passed: untouched under limit, longest-first trimming, byte-accurate Chinese.");

const header = (status, retryAfter) => ({ status, retryAfter });
assert.equal(serverFailureMode(header(429, "12")), "local fallback (rate limited, retry in 12s)");
assert.equal(serverFailureMode(header(429, null)), "local fallback (rate limited)");
assert.equal(serverFailureMode(header(413)), "local fallback (request too large)");
assert.equal(serverFailureMode({ timedOut: true }), "local fallback (server timed out)");
assert.equal(serverFailureMode(header(500)), "local fallback (server unavailable)");
assert.equal(serverFailureMode(new Error("network")), "local fallback (server unavailable)");
console.log("Failure mode labels passed.");
