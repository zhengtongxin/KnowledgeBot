const routeTitles = {
  overview: "Overview",
  knowledge: "Knowledge",
  chatbots: "Chatbots",
  chat: "Live preview",
  evaluations: "Evaluations",
  traces: "Traces",
  docs: "Docs"
};

// What each profile really does: the evidence score a passage needs before the
// assistant answers from it (see `threshold` in api/retrieve.js).
const profileData = {
  recall: { title: "Recall retrieval", copy: "Accepts weaker matches, so more questions get an answer. Use it when a missing answer costs more than a loose one." },
  balanced: { title: "Balanced retrieval", copy: "Needs a solid match before answering. The default for most knowledge bases." },
  precision: { title: "Precision retrieval", copy: "Answers only on strong evidence and abstains otherwise. Use it when a wrong answer is costly." }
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
// Words for scripts with spaces plus one per Chinese, Japanese or Korean character,
// so a Chinese document is not reported as a handful of "words".
const countWords = (text) => {
  const value = String(text || "");
  const cjk = value.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g)?.length || 0;
  const rest = value.replace(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g, " ").trim();
  return cjk + (rest ? rest.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length : 0);
};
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

// Source text in IndexedDB is keyed by source id in the default workspace and
// "<workspaceId>:<id>" elsewhere. Never touch another workspace's key: a backup
// imported into a new workspace keeps its source ids, so the bare id there is
// the default workspace's copy of the same source.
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
      if (!source.content && entries.has(key)) source.content = entries.get(key);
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
      });
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  } catch {
    state.databaseAvailable = false;
  }
}
