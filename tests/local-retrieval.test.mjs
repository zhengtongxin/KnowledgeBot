import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { loadAppSource } from "./helpers/load-app.mjs";

const app = await loadAppSource();
const start = app.indexOf("// Mirrors wordTokens() in api/retrieve.js");
const end = app.indexOf("function activeBotName");
assert.ok(start >= 0 && end > start, "Local retrieval implementation was not found");

const context = vm.createContext({
  state: {
    profile: "balanced",
    sources: []
  }
});
vm.runInContext(`${app.slice(start, end)}\nthis.localRetrieval = { answerFor, findTextEvidenceList };`, context);

const profileSource = {
  name: "Tongxin Career Highlights",
  content: [
    "Tongxin built and owns Avibe at Xiaomi Technologies Singapore.",
    "Tongxin's current job is Platform & AI Automation Engineer at Xiaomi Technologies Singapore.",
    "Tongxin reduced manual handling from 40 hours per week to 5 hours per week at Xiaomi."
  ].join("\n")
};

const currentRole = context.localRetrieval.answerFor("what is tongxin working as now?", [profileSource]);
assert.match(currentRole.text, /Platform & AI Automation Engineer/);
assert.equal(currentRole.sources, "1 source");
assert.equal(currentRole.evidence.length, 1);
assert.equal(currentRole.trace.vector.used, false);

const built = context.localRetrieval.answerFor("what did tongxin build", [profileSource]);
assert.match(built.text, /Avibe/);

const achievement = context.localRetrieval.answerFor("what did tongxin achieve at Xiaomi", [profileSource]);
assert.match(achievement.text, /40 hours per week to 5 hours per week/);

const singleTerm = context.localRetrieval.answerFor("Avibe", [profileSource]);
assert.match(singleTerm.text, /Avibe/);

// Mirrors api/retrieve.js: tab-separated DOCX table rows and CSV rows are data, not headings.
const tableSources = [{
  name: "returns-handbook.docx",
  content: "Returns operations handbook\nThe courier collects returns every Tuesday.\nRegion\tReturns warehouse\nJohor\tPasir Gudang warehouse\nPenang\tBayan Lepas warehouse"
}, {
  name: "regions.csv",
  content: "region,manager,office\nNorth,Alice Tan,Kuala Lumpur office\nSouth,Ben Lim,Johor Bahru office"
}];
assert.match(context.localRetrieval.answerFor("Which warehouse is in Penang?", tableSources).text, /Bayan Lepas/);
assert.match(context.localRetrieval.answerFor("Which office is in Kuala Lumpur?", tableSources).text, /Alice Tan/);
assert.match(context.localRetrieval.answerFor("Which warehouse handles Johor returns?", tableSources).text, /Region: Johor; Returns warehouse: Pasir Gudang warehouse/);
const peopleSources = [{ id: "p", name: "team.md", content: "Team\n- The founder of Northwind is Priya Raman, who started it in Penang.\n- Support at Northwind is led by Priya Raman.\n- Marcus Lee joined Northwind as the finance lead.\n- Invoices are sent on the first working day of each month.\n- The office is closed on public holidays.\n- Refunds are processed within five working days." }];
assert.equal(context.localRetrieval.answerFor("What is Priya's favourite food?", peopleSources).abstained, true);
assert.ok(!context.localRetrieval.answerFor("Who leads support, is it Priya?", peopleSources).abstained);
// No canned answers: with nothing relevant in the sources the assistant abstains.
assert.equal(context.localRetrieval.answerFor("What changed in our retention strategy?", peopleSources).abstained, true);
assert.equal(context.localRetrieval.answerFor("What does the latest customer research say?", []).abstained, true);

console.log("Local retrieval checks passed: colloquial role, build, achievement, single-term fallback, table and CSV rows.");
