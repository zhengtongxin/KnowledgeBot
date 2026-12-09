import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { loadAppSource } from "./helpers/load-app.mjs";

// Found on the live site: "Summarize the security rules." abstained although the
// handbook has a Security section, because none of its sentences contain the
// word "security". The same went for the app's own suggested questions
// ("What does <source> say about leave?"). A question whose topic is a section
// heading is answered by that section, in both retrievers.
const { retrieveEvidence } = createRequire(import.meta.url)("../api/retrieve.js");
const app = await loadAppSource();
const start = app.indexOf("// Mirrors wordTokens() in api/retrieve.js");
const end = app.indexOf("function activeBotName");
const context = vm.createContext({ state: { profile: "balanced", sources: [] } });
vm.runInContext(`${app.slice(start, end)}\nthis.answerFor = answerFor;`, context);

const sources = [{ id: "n", name: "Northwind handbook (sample)", content: await readFile(new URL("../samples/northwind-handbook.md", import.meta.url), "utf8") }];
const cases = [
  ["Summarize the security rules.", /full-disk encryption[\s\S]*1Password[\s\S]*Two-factor/],
  ["What does Northwind handbook (sample) say about leave?", /18 days of annual leave[\s\S]*carried over/],
  ["What does Northwind handbook (sample) say about equipment?", /MacBook Pro[\s\S]*IT helpdesk/],
  ["What does Northwind handbook (sample) say about working hours?", /Core hours/],
  ["Tell me about expenses", /under 200 SGD[\s\S]*finance team/]
];
for (const [question, expected] of cases) {
  const server = retrieveEvidence(question, sources, { profile: "balanced", topK: 24 });
  assert.equal(server.abstained, false, `server abstained: ${question}`);
  assert.match(server.answer, expected, `server: ${question}`);
  assert.ok(server.contextEvidence.length > 0, `model context is empty: ${question}`);
  const local = context.answerFor(question, sources);
  assert.ok(!local.abstained, `local abstained: ${question}`);
  assert.match(local.text, expected, `local: ${question}`);
}
// A topic that is not a heading and not in the text still abstains.
for (const question of ["What is the dress code?", "What's the wifi password?", "Summarize the parking rules."]) {
  assert.equal(retrieveEvidence(question, sources, { profile: "balanced", topK: 24 }).abstained, true, question);
  assert.equal(context.answerFor(question, sources).abstained, true, question);
}
// A heading match never outranks a direct answer elsewhere in the document.
const direct = retrieveEvidence("Where are passwords stored?", sources, { profile: "balanced", topK: 24 });
assert.match(direct.answer, /1Password/);
console.log("section questions ok");

// Word forms are matched by stem, and a synonym for half a question is not an answer.
{
  const handbook = [{ name: "handbook.md", content: "## Expenses\nExpenses under 200 SGD are approved automatically. Claims must be submitted within 30 days of purchase.\n\n## Pricing\nThe Pro plan costs 49 USD per user per month." }];
  const ask = (question) => retrieveEvidence(question, handbook, { profile: "balanced", topK: 24 });
  assert.match(ask("Who approves large expenses?").answer, /approved automatically/);
  assert.match(ask("When must I submit a claim?").answer, /within 30 days/);
  assert.match(ask("What is the price of the Pro plan?").answer, /49 USD/);
  assert.equal(ask("What is the stock price?").abstained, true, "a synonym for one of two topic words is not evidence");
}
