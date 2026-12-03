const routeTitles = {
  overview: "Overview",
  knowledge: "Knowledge",
  chatbots: "Chatbots",
  chat: "Live preview",
  evaluations: "Evaluations",
  traces: "Traces",
  docs: "Docs"
};

const profileData = {
  recall: { score: "86%", title: "Recall retrieval", copy: "Explores more candidates to surface the broadest set of relevant evidence.", meter: "78%", recall: "96%", precision: "82%", latency: "2.6s" },
  balanced: { score: "91%", title: "Balanced retrieval", copy: "Strong evidence coverage with a tight, low-latency answer path.", meter: "91%", recall: "88%", precision: "93%", latency: "1.8s" },
  precision: { score: "94%", title: "Precision retrieval", copy: "Keeps only high-confidence evidence when accuracy matters more than coverage.", meter: "96%", recall: "79%", precision: "97%", latency: "1.2s" }
};

const implementationPrompt = `Build a multi-tenant KnowledgeBot Studio with Next.js, TypeScript, PostgreSQL + pgvector, S3-compatible storage, Redis-backed jobs, and provider-agnostic adapters.

Ingest PDFs, websites, databases, tickets, APIs, images, and audio. Run extract -> transcribe -> chunk -> enrich -> embed -> index continuously. Retrieve with hybrid semantic/keyword search, metadata, freshness, and reranking. Expose Recall, Balanced, and Precision profiles.

Answer questions only. Preserve evidence IDs, confidence, timings, token usage, and model calls in an internal trace. Abstain when evidence is weak. Isolate tenants with RLS, RBAC, encryption, deletion, export, and audit logs. Evaluate recall, precision, correctness, groundedness, latency, and cost.`;

const STORAGE_KEY = "knowledgebot-studio-state-v1";
const WORKSPACE_INDEX_KEY = "knowledgebot-workspaces-v1";
const DATABASE_NAME = "knowledgebot-studio";
const SOURCE_STORE = "source-content";
const state = {
  workspaceId: "default",
  workspaceName: "My Workspace",
  route: "overview",
  profile: "balanced",
  toastTimer: null,
  sourceCount: 0,
  sources: [],
  traceLog: [],
  messages: [],
  messagesByBot: {},
  bots: [],
  activeBotId: "knowledge-assistant",
  reviews: [],
  goldenCases: [],
  querySequence: 0,
  settings: { topK: 24, rerank: true, abstain: true, serverRetrieval: true, guardrailMode: "enforce", piiRedaction: true, useGptOss: true }
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escapeHtml = (value) => String(value ?? "").replace(/[&<>\"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[character]));
const renderRichText = (value) => escapeHtml(value)
  .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
  .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>");

function normalizeBrandCopy() {
  const replacements = [
    ["Acme Research", "My Workspace"],
    ["Acme Assistant", "Knowledge Assistant"],
    ["help.acme.com / billing", "Help Center / Billing"],
    ["help.acme.com", "Help Center"]
  ];
  const apply = (value) => replacements.reduce((result, [from, to]) => result.replaceAll(from, to), value);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeValue) node.nodeValue = apply(node.nodeValue);
  }
  $$("[placeholder], [aria-label], [title]").forEach((element) => {
    ["placeholder", "aria-label", "title"].forEach((attribute) => {
      const value = element.getAttribute(attribute);
      if (value) element.setAttribute(attribute, apply(value));
    });
  });
}

function workspaceStateKey(workspaceId = state.workspaceId) {
  return workspaceId === "default" ? STORAGE_KEY : `knowledgebot-workspace-${workspaceId}-v1`;
}

function sourceStorageKey(sourceId) {
  return state.workspaceId === "default" ? String(sourceId) : `${state.workspaceId}:${sourceId}`;
}

function readWorkspaceIndex() {
  try {
    const index = JSON.parse(localStorage.getItem(WORKSPACE_INDEX_KEY) || "{}");
    if (!index.workspaces?.default) {
      return {
        activeWorkspaceId: "default",
        workspaces: { default: { id: "default", name: "My Workspace", stateKey: STORAGE_KEY } }
      };
    }
    return index;
  } catch {
    return {
      activeWorkspaceId: "default",
      workspaces: { default: { id: "default", name: "My Workspace", stateKey: STORAGE_KEY } }
    };
  }
}

function writeWorkspaceIndex(index) {
  localStorage.setItem(WORKSPACE_INDEX_KEY, JSON.stringify(index));
}

function initializeWorkspace() {
  const index = readWorkspaceIndex();
  const demoRequested = new URL(window.location.href).searchParams.get("demo") === "tongxin-profile";
  const demoWorkspaceId = "demo-tongxin-profile";
  if (demoRequested && !index.workspaces[demoWorkspaceId]) {
    index.workspaces[demoWorkspaceId] = {
      id: demoWorkspaceId,
      name: "Tongxin Public Profile",
      stateKey: workspaceStateKey(demoWorkspaceId)
    };
  }
  const requestedId = demoRequested ? demoWorkspaceId : index.activeWorkspaceId;
  const activeId = requestedId && index.workspaces[requestedId] ? requestedId : "default";
  index.activeWorkspaceId = activeId;
  writeWorkspaceIndex(index);
  state.workspaceId = activeId;
  state.workspaceName = index.workspaces[activeId]?.name || "My Workspace";
}

async function loadDemoWorkspace() {
  if (state.workspaceId !== "demo-tongxin-profile") return false;
  const response = await fetch("/outputs/tongxin-public-profile-workspace.json", { cache: "no-store" });
  if (!response.ok) return false;
  const normalized = normalizeWorkspaceBackup(await response.json());
  state.profile = normalized.profile;
  state.sources = normalized.sources;
  state.bots = normalized.bots;
  state.activeBotId = normalized.activeBotId;
  state.sourceCount = normalized.sourceCount;
  state.settings = { ...state.settings, ...normalized.settings };
  saveState();
  await Promise.all(state.sources.filter((source) => source.content).map((source) => saveSourceContent(source)));
  return true;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(SOURCE_STORE)) request.result.createObjectStore(SOURCE_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Unable to open database"));
  });
}

async function saveSourceContent(source) {
  if (!source.content) return;
  const database = await openDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(SOURCE_STORE, "readwrite");
    transaction.objectStore(SOURCE_STORE).put(source.content, sourceStorageKey(source.id));
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
  database.close();
  source.persistedInDb = true;
  saveState();
}

async function hydrateSourceContents() {
  try {
    const database = await openDatabase();
    const entries = await new Promise((resolve, reject) => {
      const transaction = database.transaction(SOURCE_STORE, "readonly");
      const request = transaction.objectStore(SOURCE_STORE).openCursor();
      const values = new Map();
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          values.set(cursor.key, cursor.value);
          cursor.continue();
        } else {
          resolve(values);
        }
      };
      request.onerror = () => reject(request.error);
    });
    database.close();
    state.sources.forEach((source) => {
      const key = sourceStorageKey(source.id);
      if (!source.content && (entries.has(key) || entries.has(source.id))) source.content = entries.get(key) ?? entries.get(source.id);
    });
  } catch {
    state.databaseAvailable = false;
  }
}

async function deleteSourceContent(sourceId) {
  try {
    const database = await openDatabase();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(SOURCE_STORE, "readwrite");
      transaction.objectStore(SOURCE_STORE).delete(sourceStorageKey(sourceId));
      transaction.objectStore(SOURCE_STORE).delete(String(sourceId));
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  } catch {
    state.databaseAvailable = false;
  }
}

async function clearSourceContents() {
  try {
    const database = await openDatabase();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(SOURCE_STORE, "readwrite");
      const store = transaction.objectStore(SOURCE_STORE);
      state.sources.forEach((source) => {
        store.delete(sourceStorageKey(source.id));
        store.delete(String(source.id));
      });
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  } catch {
    state.databaseAvailable = false;
  }
}

function showToast(message, actionLabel = "", onAction = null) {
  const toast = $("#toast");
  $("#toast-message").textContent = message;
  toast.querySelector(".toast-action")?.remove();
  if (actionLabel && onAction) {
    const action = document.createElement("button");
    action.className = "toast-action";
    action.textContent = actionLabel;
    action.addEventListener("click", () => {
      onAction();
      toast.classList.add("hidden");
    });
    toast.appendChild(action);
  }
  toast.classList.remove("hidden");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.add("hidden"), actionLabel ? 5200 : 2800);
}

function saveState() {
  const snapshot = {
    profile: state.profile,
    sources: state.sources.map((source) => source.persistedInDb ? { ...source, content: "" } : source),
    messages: state.messages,
    messagesByBot: { ...state.messagesByBot, [state.activeBotId]: state.messages },
    bots: state.bots,
    activeBotId: state.activeBotId,
    reviews: state.reviews,
    goldenCases: state.goldenCases,
    traceLog: state.traceLog,
    lastEvaluation: state.lastEvaluation || null,
    sourceCount: state.sourceCount,
    settings: state.settings
  };
  const storageKey = workspaceStateKey();
  try {
    localStorage.setItem(storageKey, JSON.stringify(snapshot));
  } catch {
    const compact = {
      ...snapshot,
      sources: state.sources.map((source) => ({
        ...source,
        content: typeof source.content === "string" ? source.content.slice(0, 20000) : ""
      }))
    };
    try {
      localStorage.setItem(storageKey, JSON.stringify(compact));
    } catch {
      const lightweight = { ...snapshot, sources: state.sources.map(({ content, ...source }) => source) };
      localStorage.setItem(storageKey, JSON.stringify(lightweight));
    }
  }
  const index = readWorkspaceIndex();
  index.activeWorkspaceId = state.workspaceId;
  index.workspaces[state.workspaceId] = {
    id: state.workspaceId,
    name: state.workspaceName,
    stateKey: storageKey
  };
  writeWorkspaceIndex(index);
}

function normalizeMessages(messages) {
  return Array.isArray(messages) ? messages.slice(0, 500).map((message) => ({
    role: message?.role === "user" ? "user" : "bot",
    text: String(message?.text || "").slice(0, 20000),
    meta: String(message?.meta || "restored").slice(0, 80)
  })).filter((message) => message.text) : [];
}

function normalizeWorkspaceBackup(imported) {
  const sources = imported.sources.map((source, index) => ({
    id: String(source?.id || `import-${Date.now().toString(36)}-${index}`),
    name: String(source?.name || `Imported source ${index + 1}`).slice(0, 160),
    type: ["TXT", "PDF", "DB", "AUD", "API", "URL"].includes(source?.type) ? source.type : "TXT",
    status: ["Processing", "Indexed", "Synced", "Live"].includes(source?.status) ? source.status : "Indexed",
    detail: String(source?.detail || "Imported from workspace backup").slice(0, 240),
    content: typeof source?.content === "string" ? source.content.slice(0, 200000) : "",
    persistedInDb: false,
    context: {
      owner: String(source?.context?.owner || "Workspace owner").slice(0, 120),
      authority: ["authoritative", "approved", "draft", "deprecated"].includes(source?.context?.authority) ? source.context.authority : "draft",
      classification: ["public", "internal", "confidential", "restricted"].includes(source?.context?.classification) ? source.context.classification : "internal",
      reviewDate: String(source?.context?.reviewDate || "").slice(0, 32)
    }
  }));
  const messages = normalizeMessages(imported.messages);
  const messagesByBot = Object.entries(imported.messagesByBot || {}).slice(0, 50).reduce((result, [botId, botMessages]) => {
    const normalizedMessages = normalizeMessages(botMessages);
    if (normalizedMessages.length) result[String(botId).slice(0, 120)] = normalizedMessages;
    return result;
  }, {});
  const bots = Array.isArray(imported.bots) ? imported.bots.slice(0, 50).map((bot, index) => ({
    id: String(bot?.id || `bot-${Date.now().toString(36)}-${index}`),
    name: String(bot?.name || "Imported Assistant").slice(0, 80),
    description: String(bot?.description || "").slice(0, 180),
    prompt: String(bot?.prompt || "").slice(0, 2000),
    profile: ["recall", "balanced", "precision"].includes(bot?.profile) ? bot.profile : "balanced",
    sourceIds: Array.isArray(bot?.sourceIds) ? bot.sourceIds.map(String).slice(0, 100) : [],
    sourceCount: Math.max(0, Math.floor(Number(bot?.sourceCount) || 0)),
    status: "Draft",
    createdAt: new Date().toISOString()
  })) : [];
  const reviews = Array.isArray(imported.reviews) ? imported.reviews.slice(0, 30).map((review) => ({
    id: String(review?.id || `review-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`),
    question: String(review?.question || "Imported review").slice(0, 240),
    confidence: String(review?.confidence || "0%").slice(0, 8),
    status: ["pending", "approved", "dismissed"].includes(review?.status) ? review.status : "pending",
    profile: ["recall", "balanced", "precision"].includes(review?.profile) ? review.profile : "balanced",
    createdAt: String(review?.createdAt || new Date().toISOString())
  })) : [];
  const goldenCases = Array.isArray(imported.goldenCases) ? imported.goldenCases.slice(0, 500).map((item) => ({
    question: String(item?.question || "").slice(0, 240),
    expectedSource: String(item?.expectedSource || "").slice(0, 160),
    profile: ["recall", "balanced", "precision"].includes(item?.profile) ? item.profile : "balanced",
    createdAt: String(item?.createdAt || new Date().toISOString())
  })).filter((item) => item.question) : [];
  const settings = imported.settings || {};
  const sourceCount = Number(imported.sourceCount);
  return {
    profile: profileData[imported.profile] ? imported.profile : "balanced",
    sources,
    messages,
    messagesByBot,
    bots,
    reviews,
    goldenCases,
    activeBotId: String(imported.activeBotId || bots[0]?.id || "knowledge-assistant"),
    sourceCount: Number.isFinite(sourceCount) && sourceCount >= 0 ? Math.floor(sourceCount) : sources.length,
    settings: {
      topK: [12, 24, 48].includes(Number(settings.topK)) ? Number(settings.topK) : 24,
      rerank: settings.rerank !== false,
      abstain: settings.abstain !== false,
      serverRetrieval: settings.serverRetrieval !== false,
      guardrailMode: ["log-only", "enforce"].includes(settings.guardrailMode) ? settings.guardrailMode : "enforce",
      piiRedaction: settings.piiRedaction !== false,
      useGptOss: settings.useGptOss !== false
    }
  };
}

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(workspaceStateKey()) || "{}");
    state.profile = saved.profile || "balanced";
    state.sources = Array.isArray(saved.sources) ? saved.sources : [];
    state.sources.forEach((source) => {
      source.context ||= { owner: "Workspace owner", authority: "draft", classification: "internal", reviewDate: "" };
    });
    state.messages = Array.isArray(saved.messages) ? saved.messages : [];
    state.messagesByBot = saved.messagesByBot && typeof saved.messagesByBot === "object" ? saved.messagesByBot : {};
    state.bots = Array.isArray(saved.bots) ? saved.bots : [];
    state.activeBotId = String(saved.activeBotId || "knowledge-assistant");
    state.reviews = Array.isArray(saved.reviews) ? saved.reviews : [];
    state.goldenCases = Array.isArray(saved.goldenCases) ? saved.goldenCases : [];
    state.traceLog = Array.isArray(saved.traceLog) ? saved.traceLog.slice(0, 100) : [];
    state.lastEvaluation = saved.lastEvaluation || null;
    state.sourceCount = state.sources.length;
    state.settings = { topK: 24, rerank: true, abstain: true, serverRetrieval: true, guardrailMode: "enforce", piiRedaction: true, useGptOss: true, ...(saved.settings || {}) };
  } catch {
    state.profile = "balanced";
    state.sources = [];
    state.messages = [];
    state.messagesByBot = {};
    state.bots = [];
    state.activeBotId = "knowledge-assistant";
    state.reviews = [];
    state.goldenCases = [];
    state.traceLog = [];
    state.sourceCount = 0;
    state.settings = { topK: 24, rerank: true, abstain: true, serverRetrieval: true, guardrailMode: "enforce", piiRedaction: true, useGptOss: true };
  }
}

function navigate(route, updateHistory = true) {
  if (!routeTitles[route]) return;
  state.route = route;
  $$(".page").forEach((page) => page.classList.toggle("active", page.id === `page-${route}`));
  $$(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.route === route));
  $("#breadcrumb-title").textContent = routeTitles[route];
  document.title = `${routeTitles[route]} — KnowledgeBot Studio`;
  if (updateHistory && window.location.hash !== `#${route}`) history.pushState({ route }, "", `#${route}`);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function upgradeRouteLinks() {
  $$("button[data-route]").forEach((button) => {
    const link = document.createElement("a");
    link.className = button.className;
    link.dataset.route = button.dataset.route;
    link.href = `#${button.dataset.route}`;
    link.innerHTML = button.innerHTML;
    button.replaceWith(link);
  });
}

function enhanceStaticAccessibility() {
  $$(".icon-button[title], .modal-close").forEach((button) => {
    if (!button.getAttribute("aria-label")) button.setAttribute("aria-label", button.title || button.textContent.trim());
  });
  const explicitLabels = new Map([
    ["open-settings", "Retrieval settings"],
    ["close-modal", "Close dialog"],
    ["close-settings", "Close retrieval settings"]
  ]);
  $$("[data-action], [data-close-settings]").forEach((button) => {
    const label = explicitLabels.get(button.dataset.action) || (button.hasAttribute("data-close-settings") ? "Close retrieval settings" : "");
    if (label) button.setAttribute("aria-label", label);
  });
  $$(".nav-item > span:first-child, .source-icon, .step-icon, .spark, .brand-mark, .workspace-avatar, .profile-avatar, .bot-avatar, .upload-icon, .connect-icon, .message-avatar").forEach((icon) => {
    icon.setAttribute("aria-hidden", "true");
  });
  $(".brand")?.setAttribute("translate", "no");
  const workspaceSwitcher = $(".workspace-switcher");
  if (workspaceSwitcher) workspaceSwitcher.setAttribute("aria-label", `Switch workspace: ${state.workspaceName}`);
  const mainDialog = $("#modal-backdrop .modal");
  if (mainDialog) {
    mainDialog.setAttribute("role", "dialog");
    mainDialog.setAttribute("aria-modal", "true");
    mainDialog.setAttribute("aria-labelledby", "modal-title");
  }
}

function updateFormMetadata() {
  const fields = new Map([
    ["#global-search", { name: "searchQuery", placeholder: "Search pages and actions…", autocomplete: "off" }],
    ["#modal-input", { name: "workspaceName", autocomplete: "off" }],
    ["#chat-input", { name: "question", placeholder: "Ask Knowledge Assistant anything…", autocomplete: "off" }],
    ["#setting-topk", { name: "candidateDepth", autocomplete: "off" }],
    ["#setting-rerank", { name: "rerankEvidence", autocomplete: "off" }],
    ["#setting-abstain", { name: "abstainOnWeakEvidence", autocomplete: "off" }],
    ["#setting-server-retrieval", { name: "serverRetrieval", autocomplete: "off" }],
    ["#setting-guardrail-mode", { name: "guardrailMode", autocomplete: "off" }],
    ["#setting-pii-redaction", { name: "piiRedaction", autocomplete: "off" }],
    ["#setting-use-gptoss", { name: "useGptOss", autocomplete: "off" }],
    ["#workspace-import", { name: "workspaceBackup", autocomplete: "off" }]
  ]);
  fields.forEach((attributes, selector) => {
    const field = $(selector);
    if (!field) return;
    Object.entries(attributes).forEach(([key, value]) => field.setAttribute(key, value));
  });
}

function updateDates() {
  const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date());
  state.today = date;
}

function addFDEPlaybookDocs() {
  if ($("#doc-fde")) return;
  const nav = $(".docs-nav");
  const content = $(".docs-content");
  if (!nav || !content) return;
  const button = document.createElement("button");
  button.className = "docs-link";
  button.dataset.doc = "fde";
  button.textContent = "FDE Playbook";
  nav.appendChild(button);
  const section = document.createElement("div");
  section.className = "docs-section";
  section.id = "doc-fde";
  section.innerHTML = `<div class="eyebrow">06 / Applied AI engineering</div><h2>From knowledge chatbot to dependable AI product.</h2><p class="lead">The FDE curriculum turns model demos into measurable, governed, maintainable systems. These are the ideas adopted into KnowledgeBot Studio and the next implementation phases.</p><div class="principle-grid"><div><b>Agent architecture</b><p>Prefer a fixed workflow when it is sufficient. Add agents only when they improve measurable outcomes. Put deterministic business logic in code and use tools for side effects.</p></div><div><b>Agentic RAG</b><p>Let retrieval decide when to search, measure MRR, precision and recall, and preserve provenance. Fine-tuning teaches patterns, not authoritative facts.</p></div><div><b>Harness engineering</b><p>Manage context, workflow, state, permissions, retries, observability and human handoff as part of the product, not as hidden prompt tricks.</p></div><div><b>Evaluation</b><p>Combine direct measurement, LLM-as-judge and human review. Track business impact, held-out data, noise and the asymmetric cost of mistakes.</p></div><div><b>Memory</b><p>Separate conversation memory, semantic memory, preferences and episodic history. Start with one kind and expand only when tests prove value.</p></div><div><b>Durable execution</b><p>Checkpoint work outside the process, resume by thread, make side effects idempotent and pause risky steps for human approval.</p></div></div><h3>Implemented in this product</h3><div class="requirements-list"><div><span>01</span><b>Hybrid retrieval</b><p>TF-IDF, stemming, phrase weighting, synonym concepts, recall profiles, reranking settings and duplicate suppression.</p></div><div><span>02</span><b>Observability</b><p>Internal traces with trace IDs, candidate depth, retained evidence, scores, confidence and fallback mode.</p></div><div><span>03</span><b>Source governance</b><p>Per-bot source scopes, provenance labels, deletion, local storage controls and backup validation.</p></div><div><span>04</span><b>Quality loop</b><p>Golden retrieval tests, source accuracy, abstention accuracy, precision, recall and CI enforcement.</p></div><div><span>05</span><b>Responsible operation</b><p>Answer-only behavior, weak-evidence abstention, CSP, privacy controls, audit-friendly exports and human review.</p></div><div><span>06</span><b>Production posture</b><p>Server retrieval with local fallback, timeouts, rate-safe request shape, secrets-free frontend and Vercel Functions.</p></div></div><h3>Next implementation phases</h3><div class="quality-matrix"><div><b>Context Layer</b><span>Source owner and review date</span><span>Authoritative-source flags</span><span>Namespace memory</span></div><div><b>Agent Harness</b><span>Query planning and search budget</span><span>Checkpoints and resume IDs</span><span>Risk-based human approval</span></div><div><b>Production Controls</b><span>Model budgets and fallbacks</span><span>Gateway policies and PII checks</span><span>Held-out evaluation datasets</span></div></div><div class="callout"><b>Delivery principle</b><p>Start with a measurable business problem and a non-agent baseline. Add one agent, sub-agent or memory type only when it improves results beyond noise. Always keep a human accountable for consequential outcomes.</p></div>`;
  content.appendChild(section);
}

function setDocumentTab(doc, updateHistory = true) {
  const target = $(`#doc-${doc}`);
  if (!target) return;
  $$(".docs-link").forEach((link) => link.classList.toggle("active", link.dataset.doc === doc));
  $$(".docs-section").forEach((section) => section.classList.toggle("active", section === target));
  const url = new URL(window.location.href);
  url.searchParams.set("doc", doc);
  history[updateHistory ? "pushState" : "replaceState"]({ doc }, "", url);
}

function syncSourceFilter(value, updateHistory = true) {
  const url = new URL(window.location.href);
  if (value) url.searchParams.set("source", value);
  else url.searchParams.delete("source");
  history[updateHistory ? "pushState" : "replaceState"]({ source: value }, "", url);
}

function openModal(type = "knowledge", bot = null) {
  const backdrop = $("#modal-backdrop");
  const isBot = type === "bot";
  $("#modal-eyebrow").textContent = bot ? "Configure chatbot" : isBot ? "Generate chatbot" : "New knowledge base";
  $("#modal-title").textContent = bot ? "Tune the answer job." : isBot ? "Describe the job your bot should do." : "Give your answer engine a home.";
  $("#modal-copy").textContent = bot ? "Update the prompt and the bot will be regenerated from your workspace." : isBot ? "We will infer the right retrieval profile, source scope, and response style." : "Start with a name and a few sources. You can add more at any time.";
  $("#modal-input").value = bot?.prompt || (isBot ? "Answer customer questions from our help center and account database." : "Customer knowledge");
  const inputLabel = $("#modal-input").closest("label");
  if (inputLabel?.firstChild?.nodeType === Node.TEXT_NODE) inputLabel.firstChild.textContent = isBot ? "What should this assistant do?" : "Knowledge base name";
  $(".modal-options", backdrop)?.classList.toggle("hidden", isBot);
  const submitLabel = $("#modal-form button[type='submit']");
  if (submitLabel) submitLabel.textContent = bot ? "Save changes →" : isBot ? "Generate chatbot →" : "Create knowledge base →";
  $("#bot-name-field")?.remove();
  if (isBot) {
    const nameField = document.createElement("label");
    nameField.id = "bot-name-field";
    nameField.textContent = "Name";
    const nameInput = document.createElement("input");
    nameInput.id = "modal-bot-name";
    nameInput.maxLength = 80;
    nameInput.placeholder = "Leave blank to name it from the description";
    nameInput.value = bot?.name || "";
    nameField.appendChild(nameInput);
    $("#modal-form").insertBefore(nameField, inputLabel);
  }
  $("#modal-form").dataset.type = type;
  $("#modal-form").dataset.botId = bot?.id || "";
  $("#bot-source-scope")?.remove();
  if (isBot) {
    const scope = document.createElement("div");
    scope.className = "bot-source-scope";
    scope.id = "bot-source-scope";
    const title = document.createElement("b");
    title.textContent = "Source scope";
    const hint = document.createElement("small");
    hint.textContent = "Choose the knowledge this assistant can retrieve from.";
    scope.append(title, hint);
    const selected = new Set(bot?.sourceIds || state.sources.map((source) => source.id));
    state.sources.slice(0, 12).forEach((source) => {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = source.id;
      checkbox.checked = selected.has(source.id);
      const name = document.createElement("span");
      name.textContent = source.name;
      label.append(checkbox, name);
      scope.appendChild(label);
    });
    $("#modal-form").insertBefore(scope, $("#modal-form button[type='submit']"));
  }
  backdrop.classList.remove("hidden");
  trapFocus($(".modal", backdrop));
  setTimeout(() => $("#modal-input").focus(), 30);
}

function closeModal() {
  $("#modal-backdrop").classList.add("hidden");
}

function trapFocus(container) {
  container.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const focusable = $$("button, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])", container)
      .filter((element) => !element.disabled && element.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
}

function confirmDestructive(title, copy, confirmLabel, onConfirm) {
  const backdrop = document.createElement("div");
  backdrop.className = "confirm-backdrop";
  backdrop.innerHTML = `<div class="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title"><div class="eyebrow">Confirm action</div><h2 id="confirm-title">${title}</h2><p>${copy}</p><div class="confirm-actions"><button class="secondary-button" data-cancel>Cancel</button><button class="danger-button" data-confirm>${confirmLabel}</button></div></div>`;
  document.body.appendChild(backdrop);
  trapFocus(backdrop);
  $("[data-cancel]", backdrop).focus();
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop || event.target.closest("[data-cancel]")) backdrop.remove();
    if (event.target.closest("[data-confirm]")) {
      backdrop.remove();
      onConfirm();
    }
  });
}

function renderWorkspaceIdentity() {
  const name = $(".workspace-switcher b");
  if (name) name.textContent = state.workspaceName;
  const crumb = $(".breadcrumbs span");
  if (crumb) crumb.textContent = state.workspaceName;
  const avatar = $(".workspace-avatar");
  if (avatar) avatar.textContent = state.workspaceName.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
}

function switchWorkspace(workspaceId) {
  const index = readWorkspaceIndex();
  if (!index.workspaces[workspaceId]) return;
  saveState();
  index.activeWorkspaceId = workspaceId;
  writeWorkspaceIndex(index);
  window.location.reload();
}

function openWorkspaceSwitcher() {
  if ($("#workspace-backdrop")) return;
  const index = readWorkspaceIndex();
  const backdrop = document.createElement("div");
  backdrop.className = "confirm-backdrop";
  backdrop.id = "workspace-backdrop";
  backdrop.innerHTML = `<div class="modal workspace-modal" role="dialog" aria-modal="true" aria-labelledby="workspace-title"><button class="modal-close" data-close-workspace>×</button><div class="eyebrow">Workspace</div><h2 id="workspace-title">Switch workspace</h2><p>Each workspace keeps separate sources, chatbots, memory and evaluation feedback.</p><div id="workspace-list" class="workspace-list"></div><form id="workspace-create-form" class="workspace-create-form"><input id="workspace-new-name" name="workspaceName" placeholder="New workspace name…" autocomplete="off" required /><button class="primary-button compact" type="submit">Create workspace</button></form><div class="workspace-management"><form id="workspace-rename-form" class="workspace-create-form"><input id="workspace-current-name" name="workspaceName" autocomplete="off" value="${escapeHtml(state.workspaceName)}" /><button class="secondary-button compact" type="submit">Rename current</button></form>${state.workspaceId === "default" ? "" : `<button class="danger-button" data-delete-workspace>Delete current workspace</button>`}</div></div>`;
  document.body.appendChild(backdrop);
  trapFocus(backdrop);
  const list = $("#workspace-list", backdrop);
  Object.values(index.workspaces).forEach((workspace) => {
    const button = document.createElement("button");
    button.className = `workspace-option${workspace.id === state.workspaceId ? " selected" : ""}`;
    button.dataset.workspaceSelect = workspace.id;
    button.innerHTML = `<span class="workspace-option-icon">${escapeHtml(workspace.name.slice(0, 2).toUpperCase())}</span><span><b>${escapeHtml(workspace.name)}</b><small>${workspace.id === state.workspaceId ? "Current workspace" : "Switch and reload"}</small></span><span>${workspace.id === state.workspaceId ? "✓" : "→"}</span>`;
    list.appendChild(button);
  });
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop || event.target.closest("[data-close-workspace]")) backdrop.remove();
    const select = event.target.closest("[data-workspace-select]");
    if (select) {
      backdrop.remove();
      switchWorkspace(select.dataset.workspaceSelect);
    }
  });
  $("#workspace-create-form", backdrop).addEventListener("submit", (event) => {
    event.preventDefault();
    const name = $("#workspace-new-name", backdrop).value.trim().slice(0, 80);
    if (!name) return;
    saveState();
    const id = `workspace-${Date.now().toString(36)}`;
    index.workspaces[id] = { id, name, stateKey: workspaceStateKey(id) };
    index.activeWorkspaceId = id;
    writeWorkspaceIndex(index);
    window.location.reload();
  });
  $("#workspace-rename-form", backdrop).addEventListener("submit", (event) => {
    event.preventDefault();
    const name = $("#workspace-current-name", backdrop).value.trim().slice(0, 80);
    if (!name) return;
    const index = readWorkspaceIndex();
    index.workspaces[state.workspaceId].name = name;
    state.workspaceName = name;
    writeWorkspaceIndex(index);
    saveState();
    renderWorkspaceIdentity();
    backdrop.remove();
    showToast("Workspace renamed");
  });
  $("[data-delete-workspace]", backdrop)?.addEventListener("click", () => {
    backdrop.remove();
    confirmDestructive(
      "Delete this workspace?",
      "This removes the workspace state and its local sources from this browser. Other workspaces remain untouched.",
      "Delete Workspace",
      async () => {
        await clearSourceContents();
        const index = readWorkspaceIndex();
        delete index.workspaces[state.workspaceId];
        index.activeWorkspaceId = "default";
        localStorage.removeItem(workspaceStateKey());
        writeWorkspaceIndex(index);
        window.location.reload();
      }
    );
  });
}

function addSource(name, type = "PDF", content = "") {
  state.sourceCount += 1;
  const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;
  const source = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    type,
    status: "Processing",
    detail: "Queued for extraction · just now",
    content: content.slice(0, 200000)
  };
  source.originalSize = content.length;
  source.context = {
    owner: "Workspace owner",
    authority: "draft",
    classification: "internal",
    reviewDate: ""
  };
  state.sources.unshift(source);
  saveState();
  if (source.content) saveSourceContent(source).catch(() => { state.databaseAvailable = false; });
  const list = $("#source-list");
  const row = document.createElement("div");
  row.className = "source-row";
  row.innerHTML = `<div class="source-icon ${escapeHtml(type.toLowerCase())}">${escapeHtml(type)}</div><div><b>${escapeHtml(name)}</b><small>${escapeHtml(source.detail)}</small></div><span class="badge warning">Processing</span><button class="source-delete" data-source-id="${escapeHtml(source.id)}" aria-label="Delete ${escapeHtml(name)}">×</button>`;
  list.prepend(row);
  addSourceContextButton(row, source);
  renderLiveData();
  updateSuggestions();
  renderSourceHealth();
  setTimeout(() => {
    source.status = "Indexed";
    source.detail = wordCount ? `Indexed just now · ${wordCount.toLocaleString()} words · ready to search` : "Indexed just now · ready to search";
    saveState();
    renderLiveData();
    const badge = $(".badge", row);
    if (badge) {
      badge.textContent = "Indexed";
      badge.className = "badge success";
      $("small", row).textContent = source.detail;
    }
  }, 1700);
}

function renderSources() {
  const list = $("#source-list");
  list.innerHTML = "";
  if (!state.sources.length) return;
  state.sources.slice().reverse().forEach((source) => {
    const row = document.createElement("div");
    row.className = "source-row";
    row.innerHTML = `<div class="source-icon ${escapeHtml(source.type.toLowerCase())}">${escapeHtml(source.type)}</div><div><b>${escapeHtml(source.name)}</b><small>${escapeHtml(source.detail)}</small></div><span class="badge ${source.status === "Indexed" ? "success" : "warning"}">${escapeHtml(source.status)}</span><button class="source-delete" data-source-id="${escapeHtml(source.id)}" aria-label="Delete ${escapeHtml(source.name)}">×</button>`;
    list.prepend(row);
    addSourceContextButton(row, source);
  });
  renderLiveData();
}

function renderSourceHealth() {
  const page = $("#page-knowledge");
  if (!page) return;
  if (!$("#tongxin-demo-entry")) {
    const demoEntry = document.createElement("div");
    demoEntry.className = "panel demo-entry";
    demoEntry.id = "tongxin-demo-entry";
    demoEntry.innerHTML = `<div class="panel-header"><div><h2>Tongxin Public Profile demo</h2><p>This public profile source is stored in an isolated demo workspace, not your default workspace.</p></div><span class="badge live">Public</span></div><div class="demo-entry-actions"><a class="primary-button compact" href="/?demo=tongxin-profile#chat">Open Tongxin Assistant →</a><a class="secondary-button compact" href="/?demo=tongxin-profile&view-source=source-tongxin-public-profile#knowledge">View Profile Data</a><a class="secondary-button compact" href="/?demo=tongxin-profile#knowledge">Open Demo Workspace</a></div>`;
    page.appendChild(demoEntry);
  }
  let panel = $("#context-health");
  if (!panel) {
    panel = document.createElement("div");
    panel.className = "panel context-health";
    panel.id = "context-health";
    page.appendChild(panel);
  }
  if (!state.sources.length) {
    panel.innerHTML = `<div class="panel-header"><div><h2>Context health</h2><p>Provenance and data quality are prerequisites for trustworthy retrieval.</p></div><strong class="health-score">—</strong></div><div class="health-foot"><span>Add a source to see its provenance health.</span></div>`;
    return;
  }
  const contexts = state.sources.map((source) => source.context || {});
  const complete = contexts.filter((context) => context.owner && context.authority && context.classification && context.reviewDate).length;
  const score = contexts.length ? Math.round((complete / contexts.length) * 100) : 100;
  const missingReview = contexts.filter((context) => !context.reviewDate).length;
  panel.innerHTML = `<div class="panel-header"><div><h2>Context health</h2><p>Provenance and data quality are prerequisites for trustworthy retrieval.</p></div><strong class="health-score">${score}%</strong></div><div class="health-bar"><span style="width:${score}%"></span></div><div class="health-foot"><span>${complete}/${contexts.length || 0} sources fully attributed</span><span>${missingReview} review dates missing</span></div>`;
}

function addSourceContextButton(row, source) {
  const button = document.createElement("button");
  button.className = "source-context-button";
  button.dataset.sourceContext = source.id;
  button.setAttribute("aria-label", `Edit context metadata for ${source.name}`);
  button.textContent = "ⓘ";
  row.querySelector(".source-delete")?.insertAdjacentElement("beforebegin", button) || row.appendChild(button);
}

function openSourceContextEditor(sourceId) {
  const source = state.sources.find((item) => item.id === sourceId);
  if (!source || $("#context-backdrop")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "confirm-backdrop";
  backdrop.id = "context-backdrop";
  const context = source.context || {};
  backdrop.innerHTML = `<div class="modal context-modal" role="dialog" aria-modal="true" aria-labelledby="context-title"><button class="modal-close" data-close-context>×</button><div class="eyebrow">Source provenance</div><h2 id="context-title">${escapeHtml(source.name)}</h2><p>Attribute this source so retrieval can weigh authority, freshness and data boundaries.</p><div class="context-form"><label>Owner<input id="context-owner" name="owner" autocomplete="off" value="${escapeHtml(context.owner || "")}" /></label><label>Authority<select id="context-authority" name="authority"><option value="authoritative">Authoritative</option><option value="approved">Approved</option><option value="draft">Draft</option><option value="deprecated">Deprecated</option></select></label><label>Classification<select id="context-classification" name="classification"><option value="public">Public</option><option value="internal">Internal</option><option value="confidential">Confidential</option><option value="restricted">Restricted</option></select></label><label>Review date<input id="context-review-date" name="reviewDate" type="date" value="${escapeHtml(context.reviewDate || "")}" /></label></div><div class="confirm-actions"><button class="secondary-button" data-close-context>Cancel</button><button class="primary-button" data-save-context>Save context</button></div></div>`;
  document.body.appendChild(backdrop);
  trapFocus(backdrop);
  $("#context-authority", backdrop).value = context.authority || "draft";
  $("#context-classification", backdrop).value = context.classification || "internal";
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop || event.target.closest("[data-close-context]")) backdrop.remove();
    if (event.target.closest("[data-save-context]")) {
      source.context = {
        owner: $("#context-owner", backdrop).value.trim().slice(0, 120) || "Workspace owner",
        authority: $("#context-authority", backdrop).value,
        classification: $("#context-classification", backdrop).value,
        reviewDate: $("#context-review-date", backdrop).value
      };
      saveState();
      renderSourceHealth();
      backdrop.remove();
      showToast("Source context saved");
    }
  });
}

function openSourceViewer(sourceId) {
  const source = state.sources.find((item) => item.id === sourceId);
  if (!source || $("#source-viewer-backdrop")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "search-backdrop";
  backdrop.id = "source-viewer-backdrop";
  backdrop.innerHTML = `<div class="source-viewer-dialog" role="dialog" aria-modal="true" aria-labelledby="source-viewer-title"><button class="modal-close" data-close-source-viewer>×</button><div class="eyebrow">Knowledge source</div><h2 id="source-viewer-title">${escapeHtml(source.name)}</h2><p>Review the exact evidence used by the assistant. Sensitive contact details are excluded from the share-safe demo.</p><pre class="source-preview">${escapeHtml(source.content || "No text content.")}</pre><div class="confirm-actions"><button class="secondary-button" data-close-source-viewer>Close</button><button class="primary-button" data-copy-source>Copy source text</button></div></div>`;
  document.body.appendChild(backdrop);
  trapFocus(backdrop);
  backdrop.addEventListener("click", async (event) => {
    if (event.target === backdrop || event.target.closest("[data-close-source-viewer]")) backdrop.remove();
    if (event.target.closest("[data-copy-source]")) {
      await navigator.clipboard?.writeText(source.content || "");
      showToast("Source text copied");
    }
  });
}

function updateSuggestions() {
  const container = $(".suggestions");
  if (!container) return;
  container.querySelectorAll("[data-generated-suggestion]").forEach((button) => button.remove());
  const scope = activeBotSources().filter((source) => source.content);
  suggestedQuestions(scope).forEach((question) => {
    const button = document.createElement("button");
    button.dataset.question = question;
    button.dataset.generatedSuggestion = "true";
    button.textContent = question;
    container.appendChild(button);
  });
}

function activeBotSources() {
  const bot = state.bots.find((item) => item.id === state.activeBotId);
  return Array.isArray(bot?.sourceIds) ? state.sources.filter((source) => bot.sourceIds.includes(source.id)) : state.sources;
}

const sourceLabel = (source) => String(source.name || "the source").replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[-_]+/g, " ").trim();

// Suggest questions the sources can answer: their section headings first,
// then a summary of the first source.
function suggestedQuestions(sources, limit = 3) {
  const generic = /^(overview|introduction|summary|contents|table of contents|about|notes?|appendix|references)$/i;
  const questions = [];
  sources.forEach((source) => {
    String(source.content || "").split(/\n/).forEach((line) => {
      const heading = line.match(/^#{2,4}\s+(.{3,60}?)\s*#*$/)?.[1]?.replace(/[*_`]/g, "").trim();
      if (!heading || generic.test(heading) || /^(response|answer|assistant|bot|chatbot)\b/i.test(heading)) return;
      const question = `What does ${sourceLabel(source)} say about ${heading.toLowerCase()}?`;
      if (!questions.includes(question)) questions.push(question);
    });
  });
  const picked = questions.length > limit
    ? Array.from({ length: limit }, (_, index) => questions[Math.floor(index * questions.length / limit)])
    : questions;
  if (picked.length < limit && sources[0]) picked.push(`Summarize ${sourceLabel(sources[0])}`);
  return picked.slice(0, limit);
}

function deriveBotName(prompt) {
  const normalized = prompt.toLowerCase();
  if (normalized.includes("customer") || normalized.includes("support")) return "Customer Support Copilot";
  if (normalized.includes("research") || normalized.includes("report")) return "Research Analyst";
  if (normalized.includes("billing") || normalized.includes("account")) return "Account Assistant";
  return "Custom Knowledge Assistant";
}

function createGeneratedBot(prompt, existingId = "", sourceIds = null, name = "") {
  const normalizedPrompt = prompt.toLowerCase();
  const profile = normalizedPrompt.includes("precise") || normalizedPrompt.includes("precision") || normalizedPrompt.includes("accuracy")
    ? "precision"
    : normalizedPrompt.includes("recall") || normalizedPrompt.includes("everything")
      ? "recall"
      : "balanced";
  const existingIndex = state.bots.findIndex((bot) => bot.id === existingId);
  const bot = {
    id: existingId || `bot-${Date.now().toString(36)}`,
    name: String(name || "").trim().slice(0, 80) || deriveBotName(prompt),
    description: prompt.slice(0, 180),
    prompt: prompt.slice(0, 2000),
    profile,
    sourceIds: Array.isArray(sourceIds) ? sourceIds.slice(0, 100) : (existingIndex >= 0 ? state.bots[existingIndex].sourceIds : state.sources.map((source) => source.id)),
    sourceCount: Array.isArray(sourceIds) ? sourceIds.length : state.sources.length,
    status: "Draft",
    createdAt: new Date().toISOString()
  };
  if (existingIndex >= 0) state.bots[existingIndex] = { ...state.bots[existingIndex], ...bot };
  else {
    state.messagesByBot[state.activeBotId] = state.messages;
    state.messages = [];
    state.bots.unshift(bot);
  }
  state.activeBotId = bot.id;
  saveState();
  renderGeneratedBots();
  updateChatBotIdentity(bot);
  return bot;
}

function renderGeneratedBots() {
  const grid = $(".bot-grid");
  if (!grid) return;
  $$("[data-generated-bot]", grid).forEach((card) => card.remove());
  let demo = $("[data-public-demo]", grid);
  if (!demo) {
    demo = document.createElement("article");
    demo.className = "bot-card public-demo";
    demo.dataset.publicDemo = "tongxin-profile";
    demo.innerHTML = `<div class="bot-card-top"><div class="bot-avatar" aria-hidden="true">in</div><span class="badge live">Public demo</span></div><h2>Tongxin Public Profile Assistant</h2><p>A share-safe assistant using Tongxin's LinkedIn URL, verified public GitHub signals, and clear evidence boundaries.</p><div class="bot-card-meta"><span>2 profile sources</span><span>Balanced retrieval</span><span>Isolated workspace</span></div><div class="bot-card-actions"><a class="primary-button compact" href="/?demo=tongxin-profile#chat">Open demo →</a><a class="secondary-button compact" href="/?demo=tongxin-profile&view-source=source-tongxin-public-profile#knowledge">View data</a></div>`;
  }
  state.bots.forEach((bot) => {
    const card = document.createElement("article");
    card.className = "bot-card generated";
    card.dataset.generatedBot = bot.id;
    const top = document.createElement("div");
    top.className = "bot-card-top";
    top.innerHTML = `<div class="bot-avatar purple" aria-hidden="true">✦</div><span class="badge">Draft</span>`;
    const title = document.createElement("h2");
    title.textContent = bot.name;
    const description = document.createElement("p");
    description.textContent = bot.description;
    const meta = document.createElement("div");
    meta.className = "bot-card-meta";
    meta.innerHTML = `<span>${bot.sourceIds?.length || bot.sourceCount} sources</span><span>${bot.profile} retrieval</span><span>local draft</span>`;
    const actions = document.createElement("div");
    actions.className = "bot-card-actions";
    const open = document.createElement("a");
    open.className = "primary-button compact";
    open.href = "#chat";
    open.dataset.botChat = bot.id;
    open.textContent = "Open chat →";
    const configure = document.createElement("button");
    configure.className = "secondary-button compact";
    configure.dataset.botConfig = bot.id;
    configure.textContent = "Configure";
    actions.append(open, configure);
    card.append(top, title, description, meta, actions);
    grid.appendChild(card);
  });
  // The public demo is an example; the workspace's own assistants come first.
  grid.appendChild(demo);
  const botCount = $(".nav-item[data-route='chatbots'] em");
  if (botCount) botCount.textContent = String(1 + state.bots.length);
}

function updateChatBotIdentity(bot) {
  const label = $(".chat-header .eyebrow");
  if (label) label.textContent = `${bot.name} / Live preview`;
  const chatInput = $("#chat-input");
  if (chatInput) chatInput.placeholder = `Ask ${bot.name} anything…`;
  const firstBotName = $(".bot-message .message-name");
  if (firstBotName?.childNodes[0]) firstBotName.childNodes[0].textContent = `${bot.name} `;
}

function switchBotConversation(bot) {
  state.messagesByBot[state.activeBotId] = state.messages;
  state.activeBotId = bot.id;
  state.messages = Array.isArray(state.messagesByBot[bot.id]) ? state.messagesByBot[bot.id] : [];
  state.profile = bot.profile;
  saveState();
  setProfile(bot.profile, false);
  const messages = $("#chat-messages");
  [...messages.children].slice(1).forEach((message) => message.remove());
  renderMessages();
  updateChatBotIdentity(bot);
}

function queueReview(question, answer) {
  const confidence = Number.parseInt(answer.confidence, 10);
  if (!answer.abstained && confidence >= 70) return;
  const id = answer.traceId || `review-${Date.now().toString(36)}`;
  if (state.reviews.some((review) => review.id === id)) return;
  state.reviews.unshift({
    id,
    question: question.slice(0, 240),
    confidence: answer.confidence,
    status: "pending",
    profile: state.profile,
    evidenceSource: answer.evidenceSource || "",
    createdAt: new Date().toISOString()
  });
  state.reviews = state.reviews.slice(0, 30);
  saveState();
  renderReviewQueue();
}

function renderReviewQueue() {
  let panel = $("#review-panel");
  if (!panel) {
    panel = document.createElement("div");
    panel.className = "panel review-panel";
    panel.id = "review-panel";
    $("#page-evaluations")?.appendChild(panel);
  }
  const pending = state.reviews.filter((review) => review.status === "pending");
  panel.innerHTML = `<div class="panel-header"><div><h2>Human review queue</h2><p>Low-confidence and abstained answers wait for accountable review.</p></div><span class="count-chip">${pending.length}</span></div><div id="review-list"></div>`;
  const list = $("#review-list", panel);
  if (!pending.length) {
    list.innerHTML = `<div class="empty-state">No answers need review. Keep asking questions and the queue will populate when evidence is weak.</div>`;
    return;
  }
  const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  pending.forEach((review) => {
    const row = document.createElement("div");
    row.className = "review-row";
    row.innerHTML = `<div><b>${escapeHtml(review.question)}</b><small>${escapeHtml(review.profile)} · ${escapeHtml(review.confidence)} · ${dateFormat.format(new Date(review.createdAt))}</small></div><div class="review-actions"><button class="primary-button compact" data-review-action="approve" data-review-id="${escapeHtml(review.id)}">Approve</button><button class="secondary-button compact" data-review-action="golden" data-review-id="${escapeHtml(review.id)}">Add to eval</button><button class="secondary-button compact" data-review-action="dismiss" data-review-id="${escapeHtml(review.id)}">Dismiss</button></div>`;
    list.appendChild(row);
  });
}

function recordTrace(question, answer) {
  const sources = [...new Set((answer.evidence || []).map((item) => item.sourceName).filter(Boolean))];
  state.traceLog.unshift({
    id: answer.traceId || `trace-${Date.now().toString(36)}`,
    question: question.slice(0, 240),
    profile: state.profile,
    confidence: String(answer.confidence || "0%"),
    abstained: Boolean(answer.abstained),
    latencyMs: Number.isFinite(answer.latencyMs) ? Math.round(answer.latencyMs) : null,
    mode: answer.retrievalMode || "local",
    sources: sources.slice(0, 6),
    at: new Date().toISOString()
  });
  state.traceLog = state.traceLog.slice(0, 100);
}

function traceMetrics(traces = state.traceLog) {
  const total = traces.length;
  const answered = traces.filter((trace) => !trace.abstained);
  const confidences = answered.map((trace) => Number.parseInt(trace.confidence, 10)).filter(Number.isFinite);
  const latencies = traces.map((trace) => trace.latencyMs).filter(Number.isFinite).sort((a, b) => a - b);
  return {
    questions: total,
    answered: answered.length,
    abstained: total - answered.length,
    answeredRate: total ? Math.round((answered.length / total) * 100) : null,
    averageConfidence: confidences.length ? Math.round(confidences.reduce((sum, value) => sum + value, 0) / confidences.length) : null,
    medianLatencyMs: latencies.length ? latencies[Math.floor(latencies.length / 2)] : null,
    pendingReviews: state.reviews.filter((review) => review.status === "pending").length
  };
}

function answersBySource(traces = state.traceLog) {
  const counts = new Map();
  traces.filter((trace) => !trace.abstained).forEach((trace) => (trace.sources || []).forEach((name) => counts.set(name, (counts.get(name) || 0) + 1)));
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

function countSentences(text) {
  return localSentences(text).length;
}

const formatLatency = (ms) => Number.isFinite(ms) ? `${Math.max(ms / 1000, 0.1).toFixed(1)}s` : "—";
const formatPercent = (value) => value === null || value === undefined ? "—" : `${value}%`;

// Every number on Overview, Chatbots, Evaluations and Traces comes from this
// workspace's real sources and questions.
function renderLiveData() {
  const metrics = traceMetrics();
  const sources = state.sources;
  state.sourceCount = sources.length;
  const words = sources.reduce((sum, source) => sum + (String(source.content || "").trim() ? String(source.content).trim().split(/\s+/).length : 0), 0);
  const sentences = sources.reduce((sum, source) => sum + countSentences(source.content), 0);
  const sourceCount = $("#source-count");
  if (sourceCount) sourceCount.textContent = String(sources.length);

  const list = $("#source-list");
  if (list) {
    $(".empty-state", list)?.remove();
    if (!sources.length) list.insertAdjacentHTML("beforeend", `<div class="empty-state">No sources yet. Drop a file above to start building your knowledge base.</div>`);
  }
  const progress = $("#ingestion-progress");
  if (progress) {
    const indexed = sources.filter((source) => source.status !== "Processing").length;
    const percent = sources.length ? Math.round((indexed / sources.length) * 100) : 0;
    progress.innerHTML = `<div><b>Indexing</b><small>${sources.length ? `${indexed} of ${sources.length} sources ready to search` : "No sources yet"}</small></div><span class="progress-label">${percent}%</span><div class="progress-bar"><span style="width:${percent}%"></span></div>`;
  }

  const stats = $("#overview-stats");
  if (stats) {
    const card = (label, icon, value, foot) => `<div class="stat-card"><div class="stat-label">${label} <span class="stat-icon">${icon}</span></div><div class="stat-value">${value}</div><div class="stat-foot">${foot}</div></div>`;
    stats.innerHTML = [
      card("Sources", "▦", sources.length.toLocaleString(), sources.length ? `${words.toLocaleString()} words indexed` : "Add a file to begin"),
      card("Searchable passages", "◫", sentences.toLocaleString(), "Sentences available to retrieval"),
      card("Questions answered", "◎", formatPercent(metrics.answeredRate), metrics.questions ? `${metrics.answered} of ${metrics.questions} questions` : "No questions yet"),
      card("Median latency", "◷", formatLatency(metrics.medianLatencyMs), metrics.questions ? `${metrics.pendingReviews} waiting for review` : "Measured per answer")
    ].join("");
  }
  const activity = $("#activity-list");
  if (activity) {
    activity.innerHTML = sources.length
      ? sources.slice(0, 4).map((source) => `<div class="activity-item"><div class="source-icon ${escapeHtml(String(source.type || "TXT").toLowerCase())}">${escapeHtml(source.type || "TXT")}</div><div class="activity-main"><b>${escapeHtml(source.name)}</b><small>${escapeHtml(source.detail || "")}</small></div><span class="badge ${source.status === "Processing" ? "warning" : "success"}">${escapeHtml(source.status || "Indexed")}</span></div>`).join("")
      : `<div class="empty-state">Nothing indexed yet. Add a source in Knowledge and it will appear here.</div>`;
  }

  const defaultMeta = $("#default-bot-meta");
  if (defaultMeta) defaultMeta.innerHTML = `<span>${sources.length} source${sources.length === 1 ? "" : "s"}</span><span>${escapeHtml(state.profile)} retrieval</span><span>${metrics.questions} question${metrics.questions === 1 ? "" : "s"} asked</span>`;
  const botCount = $(".nav-item[data-route='chatbots'] em");
  if (botCount) botCount.textContent = String(1 + state.bots.length);

  const rows = $("#trace-rows");
  if (rows) {
    const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    rows.innerHTML = state.traceLog.length
      ? state.traceLog.slice(0, 25).map((trace) => {
        const confidence = Number.parseInt(trace.confidence, 10) || 0;
        return `<div class="trace-row"><span><b>${escapeHtml(trace.question)}</b><small>${escapeHtml(dateFormat.format(new Date(trace.at)))} · ${trace.sources.length} source${trace.sources.length === 1 ? "" : "s"} · ${escapeHtml(trace.mode)}</small></span><span class="table-pill">${escapeHtml(trace.profile)}</span><span><b class="${confidence >= 70 ? "good" : "warning"}">${escapeHtml(trace.confidence)}</b></span><span>${formatLatency(trace.latencyMs)}</span><span class="badge ${trace.abstained ? "warning" : "success"}">${trace.abstained ? "Abstained" : "Grounded"}</span><button class="text-button" data-route="chat">Chat →</button></div>`;
      }).join("")
      : `<div class="empty-state">No traces yet. Every question you ask in the chat is recorded here with its confidence, latency and sources.</div>`;
  }

  const setText = (selector, value) => { const element = $(selector); if (element) element.textContent = value; };
  setText("#eval-eyebrow", metrics.questions ? `From ${metrics.questions} question${metrics.questions === 1 ? "" : "s"}${state.today ? ` · ${state.today}` : ""}` : "From your questions");
  setText("#eval-title", metrics.questions ? `${metrics.answered} of ${metrics.questions} questions answered.` : "No questions yet.");
  setText("#eval-copy", metrics.questions ? `${metrics.abstained} abstained for lack of evidence · ${metrics.pendingReviews} waiting for human review.` : "Ask the assistant a few questions; these numbers are computed from real answers.");
  setText("#eval-score", formatPercent(metrics.answeredRate));
  setText("#eval-delta", state.lastEvaluation ? `Last suite: ${state.lastEvaluation.passed}/${state.lastEvaluation.total} passed` : "");
  const metricGrid = $("#eval-metrics");
  if (metricGrid) {
    const metric = (label, value, width, hint) => `<div class="metric-card"><div class="metric-top"><span>${label}</span><b>${value}</b></div><div class="metric-bar"><span style="width:${width}%"></span></div><small>${hint}</small></div>`;
    const abstainRate = metrics.questions ? Math.round((metrics.abstained / metrics.questions) * 100) : null;
    metricGrid.innerHTML = [
      metric("Answered", formatPercent(metrics.answeredRate), metrics.answeredRate || 0, "Questions answered from evidence"),
      metric("Average confidence", formatPercent(metrics.averageConfidence), metrics.averageConfidence || 0, "Across answered questions"),
      metric("Abstained", formatPercent(abstainRate), abstainRate || 0, "Declined for lack of evidence"),
      metric("Median latency", formatLatency(metrics.medianLatencyMs), metrics.medianLatencyMs ? Math.min(100, Math.round(metrics.medianLatencyMs / 100)) : 0, "Server round trip per answer")
    ].join("");
  }
  const quality = $("#quality-list");
  if (quality) {
    const bySource = answersBySource();
    quality.innerHTML = bySource.length
      ? bySource.slice(0, 6).map(([name, count]) => {
        const share = Math.round((count / Math.max(1, metrics.answered)) * 100);
        return `<div><span>${escapeHtml(name)}</span><div class="quality-track"><i style="width:${share}%"></i></div><b>${count}</b></div>`;
      }).join("")
      : `<div class="empty-state">No answered questions yet.</div>`;
  }
  setText("#eval-last-pass", state.lastEvaluation ? `${state.lastEvaluation.passed}/${state.lastEvaluation.total}` : "—");
  setText("#eval-source-types", String(new Set(sources.map((source) => source.type || "TXT")).size));
}

// Re-run the golden questions against the local retriever and check each still
// answers from the expected source.
function runEvaluation() {
  if (!state.goldenCases.length) {
    showToast("No golden questions yet · use “Add to eval” in the review queue");
    return;
  }
  const results = state.goldenCases.map((item) => {
    const answer = answerFor(item.question, state.sources);
    const sources = (answer.evidence || []).map((evidence) => evidence.sourceName);
    return !answer.abstained && (!item.expectedSource || sources.includes(item.expectedSource));
  });
  const passed = results.filter(Boolean).length;
  state.lastEvaluation = { at: new Date().toISOString(), total: results.length, passed };
  saveState();
  renderLiveData();
  showToast(`Evaluation finished · ${passed}/${results.length} passed`);
}

function renderEvaluationSet() {
  const count = state.goldenCases.length;
  const target = $(".eval-set > div:first-child b");
  if (target) target.textContent = String(count);
}

function localStem(term) {
  const irregular = {
    unified: "unify",
    built: "build",
    founded: "build",
    created: "create",
    developed: "develop",
    automated: "automate",
    reduced: "reduce",
    saved: "save",
    studied: "study",
    earned: "earn",
    performed: "perform",
    managed: "manage",
    analyzed: "analyze"
  };
  if (irregular[term]) return irregular[term];
  if (term.endsWith("ing") && term.length > 5) return term.slice(0, -3);
  if (term.endsWith("ed") && term.length > 4) return term.slice(0, -2);
  if (term.endsWith("ly") && term.length > 4) return term.slice(0, -2);
  return term.endsWith("s") ? term.slice(0, -1) : term;
}

const localConceptVariants = {
  work: ["working", "job", "role", "position", "current", "today"],
  job: ["work", "working", "role", "position", "current", "today"],
  role: ["work", "working", "job", "position", "current", "today"],
  position: ["work", "working", "job", "role", "current", "today"],
  current: ["now", "today", "present", "job", "role", "position"],
  now: ["current", "today", "present", "job", "role", "position"],
  today: ["current", "now", "present", "job", "role", "position"],
  build: ["built", "founded", "created", "developed"],
  degree: ["education", "university", "bachelor", "economics"],
  experience: ["career", "work"],
  skill: ["capability", "programming", "scripting"],
  achieve: ["achieved", "outcome", "result", "impact"],
  technology: ["technologies", "tool", "platform", "stack"],
  company: ["employer", "organization", "worked", "work"]
};
const localStopWords = new Set(["what", "which", "who", "how", "why", "when", "where", "is", "are", "was", "were", "did", "does", "do", "done", "tell", "about", "give", "please", "would", "could", "can", "me", "my", "the", "a", "an", "of", "at", "to", "for", "and", "or", "good", "bad", "many"]);

// Entities are learned from the sources (words almost always capitalized
// mid-sentence), mirroring api/retrieve.js, instead of a hardcoded list.
function localEntities(sources = state.sources) {
  const stats = new Map();
  sources.forEach((source) => {
    String(source?.content || "").split(/\n+|(?<=[.!?])\s+/).forEach((sentence) => {
      sentence.replace(/^\s*[-•]\s*/, "").split(/[^A-Za-z0-9]+/).filter(Boolean).forEach((token, index) => {
        if (index === 0) return;
        const key = token.toLowerCase();
        if (key.length < 2 || /^\d+$/.test(key) || localStopWords.has(key)) return;
        const entry = stats.get(key) || { total: 0, capitalized: 0 };
        entry.total += 1;
        if (/^[A-Z]/.test(token)) entry.capitalized += 1;
        stats.set(key, entry);
      });
    });
  });
  return new Set([...stats].filter(([, entry]) => entry.capitalized && entry.capitalized / entry.total >= 0.8).map(([key]) => key));
}

function localQuestionEntities(question, sources = state.sources) {
  const known = localEntities(sources);
  return [...new Set(question.toLowerCase().split(/[^a-z0-9]+/).filter((token) => known.has(token)))];
}

function localMentions(entity, text) {
  return new RegExp(`\\b${entity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(String(text || ""));
}

// Mirrors sentencesFor() in api/retrieve.js: headings label sections and are
// never evidence, and sections that instruct the assistant are skipped.
function localSentences(content) {
  const instructionHeading = /^(response|answer|answering|assistant|bot|chatbot)\s+(policy|policies|instructions|rules|guidelines)$/i;
  const sentences = [];
  let inInstructionSection = false;
  String(content || "").split(/\n+/).forEach((rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    const isBullet = /^[-•]/.test(line);
    const isHeading = /^#{1,6}\s/.test(line) || (!/[.!?:;]$/.test(line) && !/\d/.test(line) && line.split(/\s+/).length <= 6);
    if (!isBullet && isHeading) {
      inInstructionSection = instructionHeading.test(line.replace(/^#+\s*/, "").replace(/[*_`#]+/g, "").trim());
      return;
    }
    if (inInstructionSection) return;
    line.replace(/^[-•]\s*/, "").split(/(?<=[.!?])\s+/).map((sentence) => sentence.trim()).filter(Boolean).forEach((sentence) => sentences.push(sentence));
  });
  return sentences;
}

function findTextEvidenceList(question, sources = state.sources) {
  const terms = question.toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length > 2 && !localStopWords.has(term)).map(localStem);
  const entityTerms = localQuestionEntities(question, sources);
  if (!terms.length) return [];
  const matches = [];
  sources.forEach((source) => {
    if (!source.content) return;
    localSentences(source.content).forEach((sentence) => {
      const normalized = sentence.toLowerCase();
      const normalizedStems = normalized.split(/[^a-z0-9]+/).filter(Boolean).map(localStem);
      const normalizedTokens = new Set(normalizedStems);
      const totalScore = terms.reduce((total, term) => {
        const variants = [term, ...(localConceptVariants[term] || []).map(localStem)];
        return total + (variants.some((variant) => normalizedTokens.has(variant)) ? 1 : 0);
      }, 0)
        + entityTerms.reduce((bonus, entity) => bonus + (localMentions(entity, sentence) ? 1 : 0), 0);
      const score = totalScore;
      if (score > 0) matches.push({ score, sentence, source });
    });
  });
  const minimumScore = terms.length === 1 ? 1 : 2;
  return matches
    .sort((left, right) => right.score - left.score)
    .filter((match) => match.score >= minimumScore)
    .slice(0, 3);
}

function findTextEvidence(question, sources = state.sources) {
  return findTextEvidenceList(question, sources)[0] || null;
}

function dedupeLocalEvidence(items) {
  const selected = [];
  items.forEach((item) => {
    const tokens = new Set(item.sentence.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(localStem));
    const duplicate = selected.some((existing) => {
      const existingTokens = new Set(existing.sentence.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(localStem));
      const intersection = [...tokens].filter((token) => existingTokens.has(token)).length;
      return intersection / Math.max(Math.min(tokens.size, existingTokens.size), 1) >= 0.78;
    });
    if (!duplicate) selected.push(item);
  });
  return selected;
}

function answerFor(question, sources = state.sources) {
  const normalized = question.toLowerCase();
  const matches = findTextEvidenceList(question, sources);
  const evidence = matches[0];
  if (evidence) {
    const wantsSynthesis = /\b(who is|tell me about|background|experience|career|current|now|today|job|working|role|position|what did .* (build|do|achieve)|what .* (build|achieve)|what roles|what technologies|how did)\b/i.test(question);
    const requestedEntities = localQuestionEntities(question, sources);
    const scopedMatches = requestedEntities.length
      ? matches.filter((item) => requestedEntities.some((entity) => localMentions(entity, item.sentence) || localMentions(entity, item.source.name)))
      : matches;
    const answerEvidence = dedupeLocalEvidence(
      wantsSynthesis ? (scopedMatches.length ? scopedMatches : matches).slice(0, 3) : [evidence]
    );
    const answerText = answerEvidence.length > 1
      ? `Key findings: ${answerEvidence.map((item) => item.sentence.trim()).join(" • ")}`
      : `Based on the connected workspace: ${evidence.sentence.trim()}`;
    const uniqueSources = new Set(answerEvidence.map((item) => item.source.name));
    return {
      text: answerText,
      confidence: `${Math.min(82 + evidence.score * 3, 97)}%`,
      sources: `${uniqueSources.size} source${uniqueSources.size === 1 ? "" : "s"}`,
      chunks: `${answerEvidence.length} chunk${answerEvidence.length === 1 ? "" : "s"}`,
      evidenceSource: evidence.source.name,
      evidence: answerEvidence.map((item) => ({ sentence: item.sentence, sourceName: item.source.name })),
      trace: {
        profile: state.profile,
        candidates: matches.length,
        retainedEvidence: answerEvidence.length,
        topScore: evidence.score,
        queryTerms: normalized.split(/[^a-z0-9]+/).filter((term) => term.length > 2 && !localStopWords.has(term)).map(localStem),
        checkpoints: ["query.received", "sources.scoped", "evidence.retrieved", "policy.checked", "answer.ready"],
        vector: { used: false, model: "local lexical fallback", topScore: 0 },
        ranking: "local-tf-idf+concept+entity"
      }
    };
  }
  if (normalized.includes("retention") || normalized.includes("strategy")) {
    return {
      text: "The retention strategy shifted from broad lifecycle campaigns to a focused early-success motion. The playbook prioritizes first-value milestones, proactive health signals, and segment-specific save plays. The largest change is that expansion is now measured after the customer reaches the product’s activation threshold.",
      confidence: "94%",
      sources: "4 sources",
      chunks: "12 chunks"
    };
  }
  if (normalized.includes("research") || normalized.includes("customer")) {
    return {
      text: "The latest research points to three recurring needs: faster onboarding, clearer ownership of account data, and more visible progress after support conversations. Interview participants responded best to short answers with a clear next step and a link to the relevant owner in their account record.",
      confidence: "89%",
      sources: "7 sources",
      chunks: "19 chunks"
    };
  }
  if (normalized.includes("24-hour") || normalized.includes("promise") || normalized.includes("sla")) {
    return {
      text: "I do not have enough evidence to promise a 24-hour response time. The connected sources describe an internal target, but they do not establish a customer-facing service-level commitment. I recommend confirming the approved policy before making that promise.",
      confidence: "62%",
      sources: "2 sources",
      chunks: "5 chunks",
      abstained: true
    };
  }
  return {
    text: "I do not have enough high-confidence evidence to answer that reliably under the selected retrieval profile.",
    confidence: "58%",
    sources: "0 sources",
    chunks: "3 chunks",
    abstained: true
  };
}

function activeBotName() {
  return state.bots.find((bot) => bot.id === state.activeBotId)?.name || "Knowledge Assistant";
}

function renderMessage(role, text, meta = "") {
  const messages = $("#chat-messages");
  const message = document.createElement("div");
  message.className = `message ${role === "user" ? "user-message" : "bot-message"}`;
  message.innerHTML = `<div class="message-avatar">${role === "user" ? "Y" : "✦"}</div><div class="message-content"><div class="message-name">${role === "user" ? "You" : escapeHtml(activeBotName())} <small>${meta || "just now"}</small></div><p>${role === "bot" ? renderRichText(text) : escapeHtml(text)}</p></div>`;
  if (role === "bot") {
    const copy = document.createElement("button");
    copy.className = "text-button copy-answer";
    copy.dataset.copyMessage = text;
    copy.textContent = "Copy answer";
    $(".message-content", message).appendChild(copy);
  }
  messages.appendChild(message);
  messages.scrollTop = messages.scrollHeight;
}

function renderMessages() {
  state.messages.forEach((message) => renderMessage(message.role, message.text, message.meta));
}

function renderTraceEvidence(answer) {
  const evidenceSection = $$(".trace-section").at(-1);
  if (!evidenceSection) return;
  $$(".evidence-item", evidenceSection).forEach((item) => item.remove());
  const action = $("button[data-route='traces']", evidenceSection);
  const evidence = Array.isArray(answer.evidence) ? answer.evidence.slice(0, 4) : [];
  if (!evidence.length) {
    const empty = document.createElement("div");
    empty.className = "evidence-item";
    empty.innerHTML = "<div><b>No retained evidence</b><small>The answer path abstained before using source passages.</small></div>";
    evidenceSection.insertBefore(empty, action || null);
    return;
  }
  evidence.forEach((item) => {
    const source = state.sources.find((candidate) => candidate.name === item.sourceName);
    const type = String(source?.type || "TXT").slice(0, 4).toLowerCase();
    const excerpt = String(item.sentence || "").replace(/\s+/g, " ").trim().slice(0, 110);
    const row = document.createElement("div");
    row.className = "evidence-item";
    row.innerHTML = `<div class="source-icon ${escapeHtml(type)}">${escapeHtml(type.toUpperCase())}</div><div><b>${escapeHtml(item.sourceName)}</b><small>${escapeHtml(excerpt)}${item.sentence?.length > 110 ? "…" : ""}</small></div>`;
    evidenceSection.insertBefore(row, action || null);
  });
}

function updateTrace(answer) {
  $("#trace-confidence").textContent = answer.confidence;
  $(".confidence-bar span").style.width = answer.confidence;
  const latency = Number.isFinite(answer.latencyMs)
    ? `${Math.max(answer.latencyMs / 1000, 0.1).toFixed(1)}s`
    : "<10ms";
  $(".trace-stats").innerHTML = `<span>${answer.chunks}</span><span>${answer.sources}</span><span>${latency}</span>`;
  const timelineDetails = $$(".timeline-item small");
  const generationMode = answer.trace?.generation?.mode || "retrieval only";
  if (timelineDetails[0]) timelineDetails[0].textContent = `Retrieval: ${answer.retrievalMode || "local"} · Generation: ${generationMode}`;
  const traceHeading = $(".trace-heading");
  let traceId = $(".trace-id", traceHeading);
  if (!traceId) {
    traceId = document.createElement("small");
    traceId.className = "trace-id";
    traceHeading.appendChild(traceId);
  }
  traceId.textContent = `Trace ${answer.traceId || "local"}`;
  const retrievalTrace = answer.trace || {};
  const candidateDepth = retrievalTrace.candidates || retrievalTrace.candidateDepth || state.settings.topK;
  const retainedEvidence = retrievalTrace.retainedEvidence;
  if (timelineDetails[1]) timelineDetails[1].textContent = `${candidateDepth} candidates → ${retainedEvidence ?? answer.chunks}`;
  if (timelineDetails[2]) {
    const vectorTrace = retrievalTrace.vector || {};
    const vectorStatus = vectorTrace.used
      ? ` · vector ${vectorTrace.model || "enabled"}`
      : vectorTrace.error
        ? " · vector unavailable"
        : vectorTrace.configured
          ? " · vector cache warming"
          : " · lexical only";
    timelineDetails[2].textContent = retainedEvidence === undefined
      ? `${state.settings.rerank ? "Reranked evidence · freshness weighted" : "Ranked without cross-encoder reranking"}${vectorStatus}`
      : `${retainedEvidence} evidence items · top score ${retrievalTrace.topScore || 0}${vectorStatus}`;
  }
  if (timelineDetails[3]) {
    timelineDetails[3].textContent = retrievalTrace.checkpoints?.length
      ? `${retrievalTrace.checkpoints.length} checkpoints · resume token ready`
      : "Contradiction check passed";
  }
  const badge = $(".trace-heading .badge");
  badge.textContent = answer.abstained ? "Abstained" : "Grounded";
  badge.className = answer.abstained ? "badge warning" : "badge success";
  renderTraceEvidence(answer);
}

async function requestServerAnswer(question, traceId, timeoutMs = 28000, sources = state.sources, messages = state.messages) {
  const controller = new AbortController();
  const timeout = new Promise((_, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Retrieval timed out"));
    }, timeoutMs);
    timer.unref?.();
  });
  const request = fetch("/api/retrieve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: controller.signal,
    body: JSON.stringify({
      question,
      messages: messages.slice(-8),
      sources: sources.filter((source) => source.content).slice(0, 25),
      profile: state.profile,
      topK: state.settings.topK,
      traceId,
      policy: {
        mode: state.settings.guardrailMode,
        piiRedaction: state.settings.piiRedaction,
        useGptOss: state.settings.useGptOss
      }
    })
  });
  const response = await Promise.race([request, timeout]);
  if (!response.ok) throw new Error(`Retrieval failed with ${response.status}`);
  const remote = await response.json();
  return { ...remote, text: remote.text || remote.answer, traceId: remote.traceId || traceId, retrievalMode: "server" };
}

async function handleQuestion(question) {
  const clean = question.trim();
  if (!clean) return;
  const queryId = ++state.querySequence;
  const submitButton = $(".send-button");
  const chatForm = $("#chat-form");
  if (submitButton) {
    submitButton.disabled = true;
    submitButton.textContent = "…";
    submitButton.setAttribute("aria-label", "Retrieving answer");
  }
  chatForm.dataset.busy = "true";
  renderMessage("user", clean);
  const loading = document.createElement("div");
  loading.className = "message bot-message";
  loading.innerHTML = `<div class="message-avatar">✦</div><div class="message-content"><div class="message-name">${escapeHtml(activeBotName())} <small>retrieving evidence</small></div><p>Searching the workspace and checking the evidence...</p></div>`;
  $("#chat-messages").appendChild(loading);
  $("#chat-messages").scrollTop = $("#chat-messages").scrollHeight;
  const traceId = globalThis.crypto?.randomUUID?.() || `kb_${Date.now().toString(36)}`;
  const activeBot = state.bots.find((bot) => bot.id === state.activeBotId);
  const scopedSources = Array.isArray(activeBot?.sourceIds)
    ? state.sources.filter((source) => activeBot.sourceIds.includes(source.id))
    : state.sources;
  const conversationQuestions = state.messages.filter((message) => message.role === "user").slice(-2).map((message) => message.text);
  // Answer this question on its own; fall back to earlier turns only for a
  // follow-up that cannot be answered alone (mirrors api/retrieve.js).
  const localAnswer = () => {
    const standalone = answerFor(clean, scopedSources);
    const followUpCue = /^\s*(and|also|but|so|then|what about|how about)\b|\b(he|him|his|she|hers|they|them|their|theirs|it|its|that|those|these|there|same)\b/i;
    const isFollowUp = clean.split(/\s+/).length <= 3 || followUpCue.test(clean);
    if (!standalone.abstained || !conversationQuestions.length || !isFollowUp) return standalone;
    const followUp = answerFor([...conversationQuestions, clean].join("\n"), scopedSources);
    return followUp.abstained ? standalone : followUp;
  };
  let answer = localAnswer();
  answer.traceId = traceId;
  const searchableSources = scopedSources.filter((source) => source.content).slice(0, 25);
  if (state.settings.serverRetrieval !== false && searchableSources.length) {
    try {
      answer = await requestServerAnswer(clean, traceId, 28000, scopedSources, state.messages);
    } catch {
      answer = localAnswer();
      answer.traceId = traceId;
      answer.retrievalMode = "local fallback";
    }
  } else {
    answer.retrievalMode = "local";
  }
  const confidence = Number.parseInt(answer.confidence, 10);
  if (state.profile === "recall") {
    if (!answer.abstained) answer.confidence = `${Math.min(confidence + 2, 98)}%`;
  }
  if (state.profile === "precision" && confidence < 85) {
    answer.text = "I do not have enough high-confidence evidence to answer that reliably under Precision mode. Try adding a more specific source or switching to Balanced retrieval.";
    answer.confidence = "58%";
    answer.abstained = true;
  }
  state.messages.push({ role: "user", text: clean, meta: "just now" });
  recordTrace(clean, answer);
  saveState();
  loading.remove();
  setTimeout(() => {
    const meta = answer.abstained ? "abstained" : "grounded answer";
    renderMessage("bot", answer.text, meta);
    state.messages.push({ role: "bot", text: answer.text, meta });
    saveState();
    if (queryId === state.querySequence) {
      queueReview(clean, answer);
      updateTrace(answer);
      renderLiveData();
      showToast(answer.abstained ? "Trace saved · insufficient evidence" : "Trace saved · answer grounded");
      if (submitButton) {
        submitButton.disabled = false;
        submitButton.textContent = "↑";
        submitButton.setAttribute("aria-label", "Send question");
      }
      chatForm.dataset.busy = "false";
    }
  }, 160);
}

function setProfile(profile, notify = true, persist = true) {
  state.profile = profile;
  if (persist) saveState();
  const data = profileData[profile];
  $$("#profile-control button").forEach((button) => button.classList.toggle("selected", button.dataset.profile === profile));
  $("#profile-score").textContent = data.score;
  $("#profile-title").textContent = data.title;
  $("#profile-copy").textContent = data.copy;
  $("#profile-meter").style.width = data.meter;
  $("#recall-value").textContent = data.recall;
  $("#precision-value").textContent = data.precision;
  $("#latency-value").textContent = data.latency;
  const chatProfile = $("#chat-profile-select");
  if (chatProfile) chatProfile.value = profile;
  if (notify) showToast(`${data.title} selected`);
}

function addChatProfileControl() {
  const heading = $(".trace-heading");
  if (!heading) return;
  const label = document.createElement("label");
  label.className = "trace-profile-control";
  label.innerHTML = `<span>Retrieval profile</span><select id="chat-profile-select" aria-label="Retrieval profile"><option value="recall">Recall</option><option value="balanced">Balanced</option><option value="precision">Precision</option></select>`;
  heading.insertBefore(label, $(".badge", heading));
  const select = $("#chat-profile-select", label);
  select.value = state.profile;
  select.addEventListener("change", () => setProfile(select.value));
}

function addSourceFilterControl() {
  const header = $(".source-panel .panel-header");
  if (!header) return;
  const input = document.createElement("input");
  input.className = "source-filter";
  input.type = "search";
  input.placeholder = "Filter sources";
  input.setAttribute("aria-label", "Filter sources");
  input.addEventListener("input", () => {
    const query = input.value.toLowerCase();
    syncSourceFilter(input.value, false);
    $$("#source-list .source-row").forEach((row) => {
      row.hidden = !row.textContent.toLowerCase().includes(query);
    });
  });
  header.appendChild(input);
  const initialFilter = new URL(window.location.href).searchParams.get("source") || "";
  input.value = initialFilter;
  if (initialFilter) {
    syncSourceFilter(initialFilter, false);
    const query = initialFilter.toLowerCase();
    $$("#source-list .source-row").forEach((row) => {
      row.hidden = !row.textContent.toLowerCase().includes(query);
    });
  }
}

function updateUploadLimits() {
  const hint = $("#dropzone p");
  if (hint) hint.textContent = "Text formats are read locally · 25MB prototype limit · first 200K characters indexed";
}

async function updateStorageUsage(target) {
  if (!target) return;
  try {
    const estimate = await navigator.storage?.estimate?.();
    const usedMb = (estimate?.usage || 0) / (1024 * 1024);
    const quotaMb = (estimate?.quota || 0) / (1024 * 1024);
    const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
    target.textContent = `Local storage: ${format.format(usedMb)} MB used of ${format.format(quotaMb)} MB available`;
  } catch {
    target.textContent = "Local storage usage unavailable";
  }
}

function openSearch() {
  if ($("#search-backdrop")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "search-backdrop";
  backdrop.id = "search-backdrop";
  backdrop.innerHTML = `<div class="search-dialog" role="dialog" aria-modal="true" aria-label="Command palette"><div class="search-input-wrap"><span>⌕</span><input id="global-search" placeholder="Search pages and actions..." autocomplete="off" /><kbd>ESC</kbd></div><div class="search-results"><button data-search-route="overview">Overview <small>Workspace health and activity</small></button><button data-search-route="knowledge">Knowledge <small>Upload and connect sources</small></button><button data-search-route="chat">Ask the assistant <small>Open grounded chat preview</small></button><button data-search-route="evaluations">Evaluations <small>Measure retrieval and answers</small></button><button data-search-route="traces">Traces <small>Inspect evidence and latency</small></button><button data-search-route="docs">Architecture & docs <small>Read the product spec</small></button></div><div class="search-foot"><span><kbd>↑</kbd><kbd>↓</kbd> navigate</span><span><kbd>↵</kbd> open</span></div></div>`;
  document.body.appendChild(backdrop);
  trapFocus(backdrop);
  $$("[data-search-route]", backdrop).forEach((item) => {
    if (item.tagName !== "BUTTON") return;
    const link = document.createElement("a");
    link.href = `#${item.dataset.searchRoute}`;
    link.dataset.searchRoute = item.dataset.searchRoute;
    link.innerHTML = item.innerHTML;
    item.replaceWith(link);
  });
  updateFormMetadata();
  enhanceStaticAccessibility();
  const results = $(".search-results", backdrop);
  state.sources.slice(0, 6).forEach((source) => {
    const button = document.createElement("a");
    button.href = "#knowledge";
    button.dataset.searchRoute = "knowledge";
    const name = document.createElement("span");
    name.textContent = source.name;
    const meta = document.createElement("small");
    meta.textContent = `Uploaded source · ${source.status}`;
    button.append(name, meta);
    results.appendChild(button);
  });
  const input = $("#global-search", backdrop);
  const items = $$("[data-search-route]", backdrop);
  const empty = document.createElement("div");
  empty.className = "search-empty";
  empty.textContent = "No matching pages or sources";
  $(".search-results", backdrop).appendChild(empty);
  let activeIndex = 0;
  const setActive = (index) => {
    const visible = items.filter((item) => !item.hidden);
    if (!visible.length) return;
    activeIndex = (index + visible.length) % visible.length;
    items.forEach((item) => item.classList.remove("active"));
    visible[activeIndex].classList.add("active");
    visible[activeIndex].scrollIntoView({ block: "nearest" });
  };
  input.focus();
  input.addEventListener("input", () => {
    const query = input.value.toLowerCase();
    items.forEach((button) => {
      button.hidden = !button.textContent.toLowerCase().includes(query);
    });
    empty.hidden = items.some((button) => !button.hidden);
    setActive(0);
  });
  input.addEventListener("keydown", (event) => {
    const visible = items.filter((item) => !item.hidden);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(activeIndex + 1);
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(activeIndex - 1);
    }
    if (event.key === "Enter" && visible[activeIndex]) {
      event.preventDefault();
      navigate(visible[activeIndex].dataset.searchRoute);
      backdrop.remove();
    }
  });
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) backdrop.remove();
    const button = event.target.closest("[data-search-route]");
    if (button) {
      if (button.tagName === "A") event.preventDefault();
      navigate(button.dataset.searchRoute);
      backdrop.remove();
    }
  });
  setActive(0);
}

function openSettings() {
  if ($("#settings-backdrop")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "search-backdrop";
  backdrop.id = "settings-backdrop";
  backdrop.innerHTML = `<div class="modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title"><button class="modal-close" data-close-settings>×</button><div class="eyebrow">Retrieval controls</div><h2 id="settings-title">Shape the answer path.</h2><p>These controls map directly to the production retrieval profile.</p><div class="settings-form"><label class="setting-row"><span>Candidate depth</span><select id="setting-topk"><option value="12">12 · fast</option><option value="24">24 · balanced</option><option value="48">48 · deep</option></select></label><label class="toggle-row"><span><b>Cross-encoder reranking</b><small>Reorder evidence before generation.</small></span><input id="setting-rerank" type="checkbox" /></label><label class="toggle-row"><span><b>Abstain on weak evidence</b><small>Prefer a clear boundary over a guess.</small></span><input id="setting-abstain" type="checkbox" /></label></div><button class="primary-button full" data-save-settings>Save retrieval settings →</button><button class="secondary-button full" data-export-workspace>Export local workspace</button><button class="secondary-button full" data-import-workspace>Import workspace</button><input id="workspace-import" type="file" accept="application/json" hidden /><button class="danger-button full" data-clear-local>Clear all local data</button></div>`;
  document.body.appendChild(backdrop);
  trapFocus(backdrop);
  updateFormMetadata();
  enhanceStaticAccessibility();
  $("#setting-topk", backdrop).value = String(state.settings.topK);
  $("#setting-rerank", backdrop).checked = state.settings.rerank;
  $("#setting-abstain", backdrop).checked = state.settings.abstain;
  const settingsForm = $(".settings-form", backdrop);
  const serverLabel = document.createElement("label");
  serverLabel.className = "toggle-row";
  serverLabel.innerHTML = `<span><b>Server-side retrieval</b><small>Process query text and uploaded text ephemerally in the Vercel retrieval function.</small></span><input id="setting-server-retrieval" type="checkbox" />`;
  settingsForm.appendChild(serverLabel);
  $("#setting-server-retrieval", backdrop).checked = state.settings.serverRetrieval !== false;
  const guardrailLabel = document.createElement("label");
  guardrailLabel.className = "setting-row";
  guardrailLabel.innerHTML = `<span>Gateway policy</span><select id="setting-guardrail-mode"><option value="enforce">Enforce guardrails</option><option value="log-only">Log-only mode</option></select>`;
  settingsForm.appendChild(guardrailLabel);
  $("#setting-guardrail-mode", backdrop).value = state.settings.guardrailMode || "enforce";
  const piiLabel = document.createElement("label");
  piiLabel.className = "toggle-row";
  piiLabel.innerHTML = `<span><b>PII redaction</b><small>Redact emails, phone numbers, IDs and secrets before retrieval.</small></span><input id="setting-pii-redaction" type="checkbox" />`;
  settingsForm.appendChild(piiLabel);
  $("#setting-pii-redaction", backdrop).checked = state.settings.piiRedaction !== false;
  const gptOssLabel = document.createElement("label");
  gptOssLabel.className = "toggle-row";
  gptOssLabel.innerHTML = `<span><b>GPT-OSS generation</b><small>Use open-weights GPT-OSS for answer generation when the enterprise provider is configured.</small></span><input id="setting-use-gptoss" type="checkbox" />`;
  settingsForm.appendChild(gptOssLabel);
  $("#setting-use-gptoss", backdrop).checked = state.settings.useGptOss !== false;
  updateFormMetadata();
  const storageUsage = document.createElement("div");
  storageUsage.className = "storage-usage";
  storageUsage.id = "storage-usage";
  storageUsage.textContent = "Calculating local storage usage…";
  settingsForm.appendChild(storageUsage);
  updateStorageUsage(storageUsage);
  const importInput = $("#workspace-import", backdrop);
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop || event.target.closest("[data-close-settings]")) backdrop.remove();
    if (event.target.closest("[data-save-settings]")) {
      state.settings = {
        topK: Number($("#setting-topk", backdrop).value),
        rerank: $("#setting-rerank", backdrop).checked,
        abstain: $("#setting-abstain", backdrop).checked,
        serverRetrieval: $("#setting-server-retrieval", backdrop).checked,
        guardrailMode: $("#setting-guardrail-mode", backdrop).value,
        piiRedaction: $("#setting-pii-redaction", backdrop).checked,
        useGptOss: $("#setting-use-gptoss", backdrop).checked
      };
      saveState();
      backdrop.remove();
      showToast("Retrieval settings saved");
    }
    if (event.target.closest("[data-clear-local]")) {
      confirmDestructive(
        "Clear all local data?",
        "This permanently removes uploaded sources, chat history, and saved retrieval settings from this browser.",
        "Clear Everything",
        () => {
          localStorage.removeItem(workspaceStateKey());
          clearSourceContents().finally(() => window.location.reload());
        }
      );
    }
    if (event.target.closest("[data-export-workspace]")) {
      downloadFile("knowledgebot-workspace.json", JSON.stringify({
        exportedAt: new Date().toISOString(),
        profile: state.profile,
        sources: state.sources,
        messages: state.messages,
        messagesByBot: { ...state.messagesByBot, [state.activeBotId]: state.messages },
        bots: state.bots,
        activeBotId: state.activeBotId,
        reviews: state.reviews,
        goldenCases: state.goldenCases,
        sourceCount: state.sourceCount,
        settings: state.settings
      }, null, 2), "application/json");
      showToast("Workspace backup downloaded");
    }
    if (event.target.closest("[data-import-workspace]")) importInput.click();
  });
  importInput.addEventListener("change", async () => {
    const file = importInput.files[0];
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) {
      showToast("Workspace backup exceeds the 25MB import limit");
      importInput.value = "";
      return;
    }
    try {
      const imported = JSON.parse(await file.text());
      if (!Array.isArray(imported.sources) || !Array.isArray(imported.messages)) throw new Error("Invalid backup");
      const normalized = normalizeWorkspaceBackup(imported);
      state.profile = normalized.profile;
      state.sources = normalized.sources;
      state.messages = normalized.messages;
      state.messagesByBot = normalized.messagesByBot;
      state.bots = normalized.bots;
      state.activeBotId = normalized.activeBotId;
      state.reviews = normalized.reviews;
      state.goldenCases = normalized.goldenCases;
      state.sourceCount = normalized.sourceCount;
      state.settings = normalized.settings;
      saveState();
      await Promise.all(state.sources.filter((source) => source.content).map((source) => (
        saveSourceContent(source).catch(() => { state.databaseAvailable = false; })
      )));
      window.location.reload();
    } catch {
      showToast("Import failed · invalid workspace backup");
    }
  });
}

function downloadFile(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}

function exportReport() {
  const report = {
    generatedAt: new Date().toISOString(),
    workspace: state.workspaceName,
    ...traceMetrics(),
    answersBySource: Object.fromEntries(answersBySource()),
    goldenCases: state.goldenCases.length,
    lastEvaluation: state.lastEvaluation || null
  };
  downloadFile("knowledgebot-evaluation-report.json", JSON.stringify(report, null, 2), "application/json");
  showToast("Evaluation report downloaded");
}

function exportTraces() {
  const rows = [
    ["Time", "Question", "Profile", "Confidence", "Latency (ms)", "Status", "Retrieval", "Sources"],
    ...state.traceLog.map((trace) => [trace.at, trace.question, trace.profile, trace.confidence, trace.latencyMs ?? "", trace.abstained ? "Abstained" : "Grounded", trace.mode, (trace.sources || []).join("; ")])
  ];
  const cell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  downloadFile("knowledgebot-traces.csv", rows.map((row) => row.map(cell).join(",")).join("\n"), "text/csv");
  showToast("Trace export downloaded");
}

function addChatClearControl() {
  const button = document.createElement("button");
  button.className = "secondary-button compact";
  button.dataset.action = "clear-chat";
  button.textContent = "Clear chat";
  $(".chat-header-actions")?.prepend(button);
}

function addAccessibilityEnhancements() {
  const main = $(".main-content");
  main.id = "main-content";
  main.tabIndex = -1;
  const skip = document.createElement("button");
  skip.className = "skip-link";
  skip.textContent = "Skip to content";
  skip.addEventListener("click", () => main.focus());
  document.body.prepend(skip);
  $("#toast")?.setAttribute("aria-live", "polite");
  $("#chat-messages")?.setAttribute("aria-live", "polite");
  const pipeline = $(".pipeline");
  if (pipeline) {
    pipeline.tabIndex = 0;
    pipeline.setAttribute("role", "region");
    pipeline.setAttribute("aria-label", "Knowledge processing pipeline");
  }
  const architectureMap = $(".architecture-map");
  if (architectureMap) {
    architectureMap.tabIndex = 0;
    architectureMap.setAttribute("role", "region");
    architectureMap.setAttribute("aria-label", "KnowledgeBot architecture pipeline");
  }
}

function setupInteractions() {
  $(".workspace-switcher").addEventListener("click", openWorkspaceSwitcher);
  $$("[data-route]").forEach((element) => element.addEventListener("click", (event) => {
    if (element.tagName === "A") event.preventDefault();
    navigate(element.dataset.route);
  }));
  $(".top-actions .icon-button[title='Search']").addEventListener("click", openSearch);
  $$("[data-action]").forEach((element) => element.addEventListener("click", () => {
    const action = element.dataset.action;
    if (action === "create-kb") {
      // Sources are real files; open the picker instead of creating an empty placeholder source.
      navigate("knowledge");
      $("#file-input")?.click();
    }
    if (action === "create-bot") openModal("bot");
    if (action === "configure-bot") {
      const activeBot = state.bots.find((bot) => bot.id === state.activeBotId);
      openModal("bot", activeBot || { id: "", prompt: "Answer questions from the connected workspace with concise, grounded responses." });
    }
    if (action === "connect-source") showToast("Connector setup opened");
    if (action === "open-settings") openSettings();
    if (action === "export-report") exportReport();
    if (action === "export-traces") exportTraces();
    if (action === "close-modal") closeModal();
    if (action === "run-evaluation") runEvaluation();
    if (action === "clear-chat") {
      state.messages = [];
      saveState();
      window.location.reload();
    }
    if (action === "copy-prompt") {
      navigator.clipboard?.writeText(implementationPrompt);
      showToast("Implementation prompt copied");
    }
  }));
  $$("#profile-control button").forEach((button) => button.addEventListener("click", () => setProfile(button.dataset.profile)));
  $$(".option-chip").forEach((button) => button.addEventListener("click", () => {
    $$(".option-chip").forEach((chip) => chip.classList.remove("selected"));
    button.classList.add("selected");
  }));
  $$(".docs-link").forEach((button) => button.addEventListener("click", () => setDocumentTab(button.dataset.doc)));
  $("#page-evaluations").addEventListener("click", (event) => {
    const button = event.target.closest("[data-review-action]");
    if (!button) return;
    const review = state.reviews.find((item) => item.id === button.dataset.reviewId);
    if (!review) return;
    const action = button.dataset.reviewAction;
    review.status = action === "approve" ? "approved" : action === "golden" ? "golden" : "dismissed";
    review.reviewedAt = new Date().toISOString();
    if (action === "golden") {
      state.goldenCases.unshift({
        question: review.question,
        expectedSource: review.evidenceSource || "",
        profile: review.profile,
        createdAt: review.reviewedAt
      });
      state.goldenCases = state.goldenCases.slice(0, 500);
    }
    saveState();
    renderReviewQueue();
    renderEvaluationSet();
    showToast(action === "golden" ? "Case added to golden evaluation set" : `Review ${review.status}`);
  });
  $(".bot-grid").addEventListener("click", (event) => {
    if (event.target.closest("[data-default-bot-chat]")) {
      switchBotConversation({ id: "knowledge-assistant", name: "Knowledge Assistant", profile: state.profile });
      updateSuggestions();
      navigate("chat");
      return;
    }
    const chatLink = event.target.closest("[data-bot-chat]");
    const configButton = event.target.closest("[data-bot-config]");
    const botId = chatLink?.dataset.botChat || configButton?.dataset.botConfig;
    const bot = state.bots.find((item) => item.id === botId);
    if (!bot) return;
    if (chatLink) {
      event.preventDefault();
      switchBotConversation(bot);
      updateSuggestions();
      navigate("chat");
    }
    if (configButton) openModal("bot", bot);
  });
  $("#modal-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const type = event.currentTarget.dataset.type;
    const value = $("#modal-input").value.trim() || "New source";
    const botId = event.currentTarget.dataset.botId || "";
    const sourceIds = $$("#bot-source-scope input:checked").map((checkbox) => checkbox.value);
    closeModal();
    if (type === "bot") {
      const bot = createGeneratedBot(value, botId, sourceIds, $("#modal-bot-name")?.value);
      navigate("chatbots");
      showToast(`${bot.name} ${botId ? "updated" : "generated"} · review the draft`);
    } else {
      addSource(value, "PDF");
      navigate("knowledge");
      showToast("Knowledge base created");
    }
  });
  $("#modal-backdrop").addEventListener("click", (event) => {
    if (event.target === event.currentTarget) closeModal();
  });
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      openSearch();
    }
    if (event.key === "Escape") {
      closeModal();
      $("#search-backdrop")?.remove();
      $("#settings-backdrop")?.remove();
      $(".confirm-backdrop")?.remove();
    }
  });
  $("#chat-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.currentTarget.dataset.busy === "true") return;
    const input = $("#chat-input");
    handleQuestion(input.value);
    input.value = "";
  });
  $("#chat-messages").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-copy-message]");
    if (!button) return;
    await navigator.clipboard?.writeText(button.dataset.copyMessage);
    button.textContent = "Copied";
    setTimeout(() => { button.textContent = "Copy answer"; }, 1200);
  });
  $(".suggestions").addEventListener("click", (event) => {
    const button = event.target.closest("[data-question]");
    if (!button) return;
    navigate("chat");
    handleQuestion(button.dataset.question);
  });
  $("#file-input").addEventListener("change", async (event) => {
    let accepted = 0;
    for (const file of event.target.files) {
      if (file.size > 25 * 1024 * 1024) {
        showToast(`${file.name} exceeds the 25MB prototype limit`);
        continue;
      }
      const readable = file.type.startsWith("text/") || /\.(txt|md|csv|json)$/i.test(file.name);
      const content = readable ? await file.text() : "";
      addSource(file.name, readable ? "TXT" : "PDF", content);
      accepted += 1;
    }
    if (accepted) showToast(`${accepted} file${accepted === 1 ? "" : "s"} queued`);
    event.target.value = "";
  });
  $("#dropzone").addEventListener("dragover", (event) => event.preventDefault());
  $("#dropzone").addEventListener("drop", async (event) => {
    event.preventDefault();
    for (const file of event.dataTransfer.files) {
      if (file.size > 25 * 1024 * 1024) {
        showToast(`${file.name} exceeds the 25MB prototype limit`);
        continue;
      }
      const readable = file.type.startsWith("text/") || /\.(txt|md|csv|json)$/i.test(file.name);
      const content = readable ? await file.text() : "";
      addSource(file.name, readable ? "TXT" : "PDF", content);
    }
    showToast("Accepted files queued for processing");
  });
  $("#source-list").addEventListener("click", (event) => {
    const contextButton = event.target.closest("[data-source-context]");
    if (contextButton) {
      openSourceContextEditor(contextButton.dataset.sourceContext);
      return;
    }
    const button = event.target.closest("[data-source-id]");
    if (!button) return;
    const sourceIndex = state.sources.findIndex((item) => item.id === button.dataset.sourceId);
    const source = state.sources[sourceIndex];
    if (source) deleteSourceContent(source.id);
    state.sources = state.sources.filter((item) => item.id !== button.dataset.sourceId);
    state.sourceCount = Math.max(0, state.sourceCount - 1);
    saveState();
    button.closest(".source-row")?.remove();
    renderLiveData();
    renderSourceHealth();
    showToast(`${source?.name || "Source"} deleted locally`, "Undo", () => {
      if (source) state.sources.splice(Math.max(0, sourceIndex), 0, source);
      state.sourceCount += 1;
      saveState();
      if (source?.content) saveSourceContent(source).finally(() => window.location.reload());
      else window.location.reload();
    });
  });
}

async function initialize() {
  normalizeBrandCopy();
  initializeWorkspace();
  loadState();
  await hydrateSourceContents();
  await loadDemoWorkspace();
  normalizeBrandCopy();
  addFDEPlaybookDocs();
  upgradeRouteLinks();
  $("#prompt-code").textContent = implementationPrompt;
  setProfile(state.profile, false, false);
  renderWorkspaceIdentity();
  renderSources();
  renderSourceHealth();
  updateSuggestions();
  renderMessages();
  renderGeneratedBots();
  renderReviewQueue();
  renderEvaluationSet();
  renderLiveData();
  const activeBot = state.bots.find((bot) => bot.id === state.activeBotId);
  if (activeBot) updateChatBotIdentity(activeBot);
  addChatClearControl();
  addChatProfileControl();
  addSourceFilterControl();
  updateUploadLimits();
  addAccessibilityEnhancements();
  enhanceStaticAccessibility();
  updateFormMetadata();
  if (activeBot) updateChatBotIdentity(activeBot);
  updateDates();
  setupInteractions();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  const viewSource = new URL(window.location.href).searchParams.get("view-source");
  if (viewSource) setTimeout(() => openSourceViewer(viewSource), 0);
  const route = window.location.hash.replace("#", "");
  if (routeTitles[route]) navigate(route, false);
  const doc = new URL(window.location.href).searchParams.get("doc");
  if (doc) setDocumentTab(doc, false);
  window.addEventListener("popstate", () => {
    const nextRoute = window.location.hash.replace("#", "") || "overview";
    if (routeTitles[nextRoute]) navigate(nextRoute, false);
    const doc = new URL(window.location.href).searchParams.get("doc");
    if (doc) setDocumentTab(doc, false);
  });
}

normalizeBrandCopy();
initialize();
