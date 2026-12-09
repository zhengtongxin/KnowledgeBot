import assert from "node:assert/strict";
import vm from "node:vm";
import { loadAppSource } from "./helpers/load-app.mjs";

// Pure helpers from the frontend scripts, run without a DOM.
const app = await loadAppSource();
function extract(name) {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `missing ${name}`);
  // Functions in these files end with a closing brace at column 0.
  const end = app.indexOf("\n}\n", start);
  return app.slice(start, end + 3);
}
const countWordsStart = app.indexOf("const countWords = ");
const countWordsSource = app.slice(countWordsStart, app.indexOf("};", countWordsStart) + 2);
const context = vm.createContext({ state: { workspaceName: "My Workspace", sources: [] }, Intl, Date });
vm.runInContext([countWordsSource, extract("exportFilename"), extract("uniqueSourceName"), extract("pdfPageText"), extract("formatMessageTime"),
  "this.api = { countWords, exportFilename, uniqueSourceName, pdfPageText, formatMessageTime };"].join("\n"), context);
const { countWords, exportFilename, uniqueSourceName, pdfPageText, formatMessageTime } = context.api;

// Words: spaced scripts by word, Chinese by character, punctuation ignored.
assert.equal(countWords(""), 0);
assert.equal(countWords("Refunds are processed within five days."), 6);
assert.equal(countWords("全职员工每年享有18天年假。"), 11 + 1);
assert.equal(countWords("  —  ·  "), 0);

// Export names carry the workspace and date and are safe as file names.
context.state.workspaceName = "HR / Policies: 2026?";
assert.match(exportFilename("traces", "csv"), /^knowledgebot-hr-policies-2026-traces-\d{4}-\d{2}-\d{2}\.csv$/);
context.state.workspaceName = "人事手册";
assert.match(exportFilename("chat", "md"), /^knowledgebot-人事手册-chat-/);
context.state.workspaceName = "///";
assert.match(exportFilename("workspace", "json"), /^knowledgebot-workspace-workspace-/);

// A second source with the same name is numbered, not silently merged.
context.state.sources = [{ name: "Policy.txt" }, { name: "Policy.txt (2)" }];
assert.equal(uniqueSourceName("Policy.txt"), "Policy.txt (3)");
assert.equal(uniqueSourceName("Other.txt"), "Other.txt");

// PDF runs: wrapped lines of one size join, a heading keeps its line, a gap starts a paragraph,
// hyphenated breaks are healed, Chinese lines join without a space, compatibility forms are folded.
const run = (str, y, height = 10) => ({ str, height, transform: [1, 0, 0, 1, 0, y] });
assert.equal(pdfPageText([run("Travel Policy", 700, 20), run("Economy class is required for flights", 670), run("under six hours.", 658), run("Hotels are capped.", 620)]),
  "Travel Policy\nEconomy class is required for flights under six hours.\n\nHotels are capped.");
assert.equal(pdfPageText([run("Heading", 700, 16), run("Body starts here", 684, 10)]), "Heading\nBody starts here");
assert.equal(pdfPageText([run("The reimburse-", 700), run("ment is paid monthly.", 688)]), "The reimbursement is paid monthly.");
assert.equal(pdfPageText([run("出差结束后十个工作日内", 700), run("必须提交报销单。", 688)]), "出差结束后十个工作日内必须提交报销单。");
assert.equal(pdfPageText([run("⼗个⼯作⽇ ﬁle", 700)]), "十个工作日 file");
assert.equal(pdfPageText([]), "");

// Message times: empty for legacy messages, a clock time today.
assert.equal(formatMessageTime(""), "");
assert.equal(formatMessageTime("not a date"), "");
assert.match(formatMessageTime(new Date().toISOString()), /\d/);
console.log("frontend helpers ok");
