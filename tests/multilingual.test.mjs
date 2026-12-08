import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";
import { loadAppSource } from "./helpers/load-app.mjs";

// Questions and sources in Chinese and French must work in both retrievers:
// tokenization is not ASCII-only, and Chinese is indexed as character pairs.
const { retrieveEvidence } = createRequire(import.meta.url)("../api/retrieve.js");
const app = await loadAppSource();
const start = app.indexOf("// Mirrors wordTokens() in api/retrieve.js");
const end = app.indexOf("function activeBotName");
assert.ok(start >= 0 && end > start);
const context = vm.createContext({ state: { profile: "balanced", sources: [] } });
vm.runInContext(`${app.slice(start, end)}\nthis.answerFor = answerFor;`, context);

const sources = [
  { id: "zh", name: "员工手册.md", content: "# 员工手册\n\n## 请假制度\n全职员工每年享有18天年假。未使用的年假最多可结转5天到下一年。\n病假连续两天以上需要提供医生证明。\n\n## 报销\n200新元以下的报销在系统中自动批准。200新元及以上的报销需要财务部审批。\n报销申请必须在消费后30天内提交。\n\n## 设备\n笔记本电脑丢失必须在24小时内向IT服务台报告。" },
  { id: "fr", name: "politique.md", content: "Politique de congés\nLes employés à temps plein reçoivent 25 jours de congés payés par an.\nLes notes de frais doivent être soumises dans les 30 jours." }
];
const cases = [
  ["年假有多少天？", /18天年假/],
  ["报销需要谁审批？", /财务部审批/],
  ["笔记本电脑丢失怎么办？", /24小时内/],
  ["病假需要什么证明？", /医生证明/],
  ["Combien de jours de congés payés ?", /25 jours/]
];
for (const [question, expected] of cases) {
  const server = retrieveEvidence(question, sources, { profile: "balanced", topK: 24 });
  assert.equal(server.abstained, false, `server abstained: ${question}`);
  assert.match(server.answer, expected, `server: ${question}`);
  const local = context.answerFor(question, sources);
  assert.ok(!local.abstained, `local abstained: ${question}`);
  assert.match(local.text, expected, `local: ${question}`);
}
// Still abstains when the sources do not cover the question.
for (const question of ["公司的股票代码是什么？", "What is the dress code?"]) {
  assert.equal(retrieveEvidence(question, sources, { profile: "balanced", topK: 24 }).abstained, true, question);
  assert.equal(context.answerFor(question, sources).abstained, true, question);
}
// Two sentences that differ only in non-Latin text are not duplicates of each other.
const two = retrieveEvidence("报销需要谁审批？", [{ name: "a.md", content: "200新元以下的报销在系统中自动批准。200新元及以上的报销需要财务部审批。" }], { profile: "balanced" });
assert.match(two.answer, /财务部审批/);

// A CSV file is read as a table: each row carries its column names.
const csv = [{ id: "c", name: "offices.csv", content: "region,manager,office\nNorth,Alice Tan,Kuala Lumpur office\nSouth,Ben Lim,Johor Bahru office" }];
assert.match(retrieveEvidence("Who is the manager for the South region?", csv, { profile: "balanced", topK: 24 }).answer, /manager: Ben Lim/);
assert.match(context.answerFor("Who is the manager for the South region?", csv).text, /manager: Ben Lim/);
// Column names are field labels, not entities: a question naming a column and a cell still answers.
const html = [{ id: "h", name: "faq.html", content: "Returns FAQ\nOpened pallets carry a 15% restocking fee.\nRegion\tWarehouse\nJohor\tPasir Gudang\nPenang\tBayan Lepas" }];
assert.match(retrieveEvidence("Which warehouse handles Johor?", html, { profile: "balanced", topK: 24 }).answer, /warehouse: Pasir Gudang/);
assert.match(context.answerFor("Which warehouse handles Johor?", html).text, /warehouse: Pasir Gudang/);
console.log("multilingual ok");
