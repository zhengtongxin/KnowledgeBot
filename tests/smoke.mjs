import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { loadAppSource } from "./helpers/load-app.mjs";

const [html, css, app, manifest, serviceWorker, robots, sitemap, vercelConfig] = await Promise.all([
  readFile(new URL("../index.html", import.meta.url), "utf8"),
  readFile(new URL("../styles.css", import.meta.url), "utf8"),
  loadAppSource(),
  readFile(new URL("../manifest.json", import.meta.url), "utf8"),
  readFile(new URL("../sw.js", import.meta.url), "utf8"),
  readFile(new URL("../robots.txt", import.meta.url), "utf8"),
  readFile(new URL("../sitemap.xml", import.meta.url), "utf8"),
  readFile(new URL("../vercel.json", import.meta.url), "utf8")
]);
const api = await readFile(new URL("../api/retrieve.js", import.meta.url), "utf8");

new vm.Script(app, { filename: "app (concatenated js/*.js)" });

const requiredRoutes = ["overview", "knowledge", "chatbots", "chat", "evaluations", "traces", "docs"];
for (const route of requiredRoutes) {
  assert.ok(html.includes(`id="page-${route}"`), `Missing page: ${route}`);
}

for (const id of ["chat-form", "chat-input", "source-list", "profile-control", "prompt-code"]) {
  assert.ok(html.includes(`id="${id}"`), `Missing interactive element: ${id}`);
}

for (const feature of ["function openSearch", "function openSettings", "function exportReport", "function exportTraces", "function findTextEvidence", "function handleQuestion"]) {
  assert.ok(app.includes(feature), `Missing feature: ${feature}`);
}
assert.ok(app.includes("data-source-id"), "Missing source deletion control");
assert.ok(app.includes("data-clear-local"), "Missing local data reset control");
assert.ok(app.includes('action === "clear-chat"'), "Missing chat reset control");
assert.ok(app.includes("wordCount"), "Missing ingestion word count");
assert.ok(app.includes("state.sources.slice(0, 50)"), "Missing source search entries");
assert.ok(app.includes("${candidateDepth} candidates"), "Missing settings-aware trace");
assert.ok(app.includes("popstate"), "Missing browser history navigation");
assert.ok(app.includes("const lightweight"), "Missing storage fallback");
assert.ok(app.includes("addAccessibilityEnhancements"), "Missing accessibility enhancements");
assert.ok(app.includes("addChatProfileControl"), "Missing chat retrieval profile control");
assert.ok(app.includes('ranking: "local-tf-idf+concept+entity"'), "Missing local retrieval trace");
assert.ok(!app.includes('answer.sources = "6 sources"'), "Fallback trace must not fabricate source counts");
assert.ok(app.includes("const latency = Number.isFinite(answer.latencyMs)"), "Missing real latency trace rendering");
assert.ok(app.includes('? ` · vector ${vectorTrace.model || "enabled"}`'), "Missing visible vector trace status");
assert.ok(app.includes("async function requestServerAnswer"), "Missing retrieval timeout handler");
assert.ok(app.includes("queryId === state.querySequence"), "Missing concurrent query trace guard");
assert.ok(app.includes("data-copy-message"), "Missing answer copy control");
assert.ok(app.includes("addSourceFilterControl"), "Missing source filter");
assert.ok(app.includes("updateSuggestions"), "Missing generated question suggestions");
assert.ok(app.includes("25 * 1024 * 1024"), "Missing upload size guard");
assert.ok(app.includes("accepted += 1"), "Missing accepted upload count");
assert.ok(app.includes("upgradeRouteLinks"), "Missing link-based navigation");
assert.ok(app.includes("confirmDestructive"), "Missing destructive confirmation");
assert.ok(app.includes('showToast(`${source?.name || "Source"} deleted`, "Undo"'), "Missing source delete undo");
assert.ok(app.includes('pipeline.setAttribute("aria-label"'), "Missing pipeline keyboard label");
assert.ok(app.includes('pipeline.setAttribute("role", "region")'), "Missing pipeline region role");
assert.ok(app.includes('workspaceSwitcher.title = "Switch workspace"'), "Missing workspace switcher name");
assert.ok(app.includes('architectureMap.setAttribute("role", "region")'), "Missing architecture map keyboard access");
assert.ok(app.includes("function setDocumentTab"), "Missing deep-linked documentation tabs");
assert.ok(app.includes("function syncSourceFilter"), "Missing URL-synced source filtering");
assert.ok(app.includes('submitButton.setAttribute("aria-label", "Stop this question")'), "Missing in-flight state on the send button");
assert.ok(app.includes("syncSourceFilter(input.value, false)"), "Missing history-safe filter updates");
assert.ok(app.includes('link.href = `#${item.dataset.searchRoute}`'), "Missing link-based command results");
assert.ok(app.includes('["open-settings", "Retrieval settings"]'), "Missing explicit icon button labels");
assert.ok(app.includes('aria-labelledby="settings-title"'), "Missing settings dialog semantics");
assert.ok(app.includes("function trapFocus"), "Missing dialog focus trap");
assert.ok(app.includes('$("#settings-backdrop")?.remove()'), "Missing settings Escape handling");
assert.ok(app.includes("const DATABASE_NAME"), "Missing IndexedDB persistence layer");
assert.ok(app.includes("async function hydrateSourceContents"), "Missing IndexedDB hydration");
assert.ok(app.includes("function normalizeWorkspaceBackup"), "Missing workspace import validation");
assert.ok(app.includes("No matching pages or sources"), "Missing search empty state");
assert.ok(app.includes("async function updateStorageUsage"), "Missing storage usage reporting");
assert.ok(app.includes("Workspace backup exceeds the 25MB import limit"), "Missing backup import size guard");
assert.ok(app.includes("function createGeneratedBot"), "Missing generated chatbot workflow");
assert.ok(app.includes("data-bot-chat"), "Missing generated chatbot navigation");
assert.ok(app.includes("profileData[chosenProfile] ? chosenProfile"), "Chatbot profile must be the one the person picked");
assert.ok(app.includes("activeBot.sourceIds.includes(source.id)"), "Missing bot source isolation");
assert.ok(app.includes('scope.id = "bot-source-scope"'), "Missing bot source scope editor");
assert.ok(app.includes("data-export-workspace"), "Missing workspace export");
assert.ok(app.includes("data-import-workspace"), "Missing workspace import");

assert.ok(css.includes("@media (max-width: 780px)"), "Missing mobile layout rules");
assert.ok(css.includes(".main-content { padding: 0 12px 36px; }"), "Missing mobile content width optimization");
assert.ok(css.includes("color-scheme: dark"), "Missing dark form color scheme");
assert.ok(css.includes("prefers-reduced-motion"), "Missing reduced-motion support");
assert.ok(css.includes("touch-action: manipulation"), "Missing touch interaction optimization");
assert.ok(css.includes("overscroll-behavior: contain"), "Missing modal overscroll containment");
assert.ok(css.includes("font-variant-numeric: tabular-nums"), "Missing tabular numeric alignment");
assert.ok(css.includes("text-wrap: balance"), "Missing balanced headings");
assert.ok(css.includes("grid-template-columns: repeat(2, minmax(0, 1fr))"), "Missing mobile-safe connector grid");
assert.ok(html.includes("aria-label=\"Primary navigation\""), "Missing navigation accessibility label");
assert.ok(!html.includes("TODO"), "Unresolved TODO found");
assert.ok(!app.includes("console.log"), "Debug logging found");
assert.ok(html.includes('rel="manifest"'), "Missing PWA manifest");
assert.ok(JSON.parse(manifest).display === "standalone", "Manifest is not installable");
assert.ok(serviceWorker.includes("CACHE_NAME"), "Missing offline cache");
assert.ok(serviceWorker.includes("knowledgebot-studio-v16"), "Missing cache version bump");
assert.ok(html.includes('/js/main.js?v=16'), "Missing app shell cache-busting version");
assert.ok(html.includes('/styles.css?v=12'), "Missing style cache-busting version");
assert.ok(serviceWorker.includes('/js/main.js?v=16'), "Service worker must cache the versioned app shell");
assert.ok(serviceWorker.includes('/styles.css?v=12'), "Service worker must cache the versioned stylesheet");
assert.ok(html.includes('rel="canonical"'), "Missing canonical URL");
assert.ok(robots.includes("Sitemap:"), "Missing sitemap discovery");
assert.ok(sitemap.includes("knowledgebot-studio.vercel.app"), "Missing sitemap URL");
const headers = JSON.parse(vercelConfig).headers.flatMap((entry) => entry.headers);
assert.equal(JSON.parse(vercelConfig).functions["api/*.js"].maxDuration, 30, "API functions need enough time for GPT-OSS generation");
assert.ok(headers.some((header) => header.key === "Content-Security-Policy"), "Missing CSP");
assert.ok(headers.some((header) => header.key === "Permissions-Policy"), "Missing permissions policy");
assert.ok(api.includes("function retrieveEvidence"), "Missing server retrieval API");
assert.ok(app.includes('fetch("/api/retrieve"'), "Missing client retrieval API integration");
assert.ok(app.includes("remote.text || remote.answer"), "Missing API response mapping");
assert.ok(app.includes("retrievalTrace.retainedEvidence"), "Missing live retrieval trace rendering");
assert.ok(api.includes("traceId"), "Missing server trace ID");
assert.ok(api.includes("wantsReport"), "Missing report-mode retrieval");
assert.ok(api.includes("CONCEPT_LOOKUP"), "Missing concept synonym expansion");
assert.ok(api.includes("duplicatesSuppressed"), "Missing duplicate evidence suppression");
assert.ok(api.includes("function redactSensitive"), "Missing gateway PII redaction");
assert.ok(app.includes("function renderSourceHealth"), "Missing context health dashboard");
assert.ok(api.includes("result.trace.provenance"), "Missing provenance trace");
assert.ok(app.includes('className = "trace-id"'), "Missing trace ID rendering");
const handleQuestionSource = app.slice(app.indexOf("async function handleQuestion"), app.indexOf("function setProfile"));
assert.ok(handleQuestionSource.indexOf("appendChild(loading)") < handleQuestionSource.indexOf("await requestServerAnswer"), "Loading state must render before retrieval");
assert.ok(app.includes("function addFDEPlaybookDocs"), "Missing FDE playbook documentation");
assert.ok(app.includes("function queueReview"), "Missing human review queue");
assert.ok(app.includes("data-review-action"), "Missing human review controls");
assert.ok(app.includes("function switchBotConversation"), "Missing per-bot memory namespace");
assert.ok(app.includes("function openSourceContextEditor"), "Missing provenance metadata editor");
assert.ok(app.includes("const escapeHtml"), "Missing user content escaping");
assert.ok(app.includes("const renderRichText"), "Missing safe Markdown rendering");
assert.ok(app.includes("messages: messages.slice(-8)"), "Missing conversation history in retrieval requests");
assert.ok(api.includes("currentRoleIntent"), "Missing intent-specific deterministic evidence selection");
assert.ok(api.includes("function dedupeAnswerEvidence"), "Missing deterministic answer deduplication");
assert.ok(api.includes("const uniqueSourceCount"), "Missing truthful source counts");
assert.ok(app.includes("function renderTraceEvidence"), "Missing dynamic trace evidence rendering");
assert.ok(app.includes("answer.evidence.slice(0, 4)"), "Trace evidence must use the current answer");
assert.ok(app.includes("evidence: answerEvidence.map"), "Local fallback must provide Trace evidence");
assert.ok(app.includes("timeoutMs = 28000"), "Server retrieval timeout must allow embedding warm-up plus GPT-OSS generation");
assert.ok(app.includes("goldenCases"), "Missing golden evaluation feedback loop");
assert.ok(app.includes("messagesByBot: { ...state.messagesByBot"), "Missing memory-aware workspace backup");
assert.ok(app.includes("function openWorkspaceSwitcher"), "Missing workspace switcher");
assert.ok(app.includes("function sourceStorageKey"), "Missing workspace source namespace");
assert.ok(app.includes("data-delete-workspace"), "Missing workspace deletion control");
assert.ok(app.includes("workspace-rename-form"), "Missing workspace rename control");
assert.ok(app.includes("loadDemoWorkspace"), "Missing public demo workspace loader");
assert.ok(app.includes("data-public-demo"), "Missing visible public demo entry");
assert.ok(app.includes("setting-use-gptoss"), "Missing GPT-OSS generation setting");
assert.ok(app.includes("function openSourceViewer"), "Missing source data viewer");
assert.ok(app.includes("function normalizeBrandCopy"), "Missing neutral brand normalization");
assert.ok(app.includes('normalizeBrandCopy();\ninitialize();'), "Missing early brand normalization");

console.log(`Smoke checks passed: ${requiredRoutes.length} routes, 5 interactive systems, responsive layout.`);
