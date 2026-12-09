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
    // Source text also lives in IndexedDB; say so once rather than shrinking the copy silently.
    if (!state.storageWarned) {
      state.storageWarned = true;
      setTimeout(() => showToast("Browser storage is nearly full · export a backup from Settings and remove sources you no longer need"), 0);
    }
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
    meta: String(message?.meta || "restored").slice(0, 80),
    at: Number.isFinite(Date.parse(message?.at)) ? String(message.at) : "",
    sources: Array.isArray(message?.sources) ? message.sources.slice(0, 6).map((name) => String(name).slice(0, 200)) : [],
    question: String(message?.question || "").slice(0, 2000),
    traceId: String(message?.traceId || "").slice(0, 80),
    confidence: String(message?.confidence || "").slice(0, 8)
  })).filter((message) => message.text) : [];
}

function normalizeWorkspaceBackup(imported) {
  const sources = imported.sources.map((source, index) => ({
    id: String(source?.id || `import-${Date.now().toString(36)}-${index}`),
    name: String(source?.name || `Imported source ${index + 1}`).slice(0, 160),
    type: ["TXT", "DOCX", "PDF", "IMG", "FILE", "DB", "AUD", "API", "URL"].includes(source?.type) ? source.type : "TXT",
    status: ["Processing", "Indexed", "Stored", "Synced", "Live"].includes(source?.status) ? source.status : "Indexed",
    detail: String(source?.detail || "Imported from workspace backup").slice(0, 240),
    content: typeof source?.content === "string" ? source.content.slice(0, 200000) : "",
    addedAt: Number.isFinite(Date.parse(source?.addedAt)) ? String(source.addedAt) : "",
    paused: Boolean(source?.paused),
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
    evidenceSource: String(review?.evidenceSource || "").slice(0, 160),
    abstained: Boolean(review?.abstained),
    createdAt: String(review?.createdAt || new Date().toISOString())
  })) : [];
  const goldenCases = Array.isArray(imported.goldenCases) ? imported.goldenCases.slice(0, 500).map((item) => ({
    question: String(item?.question || "").slice(0, 240),
    expectedSource: String(item?.expectedSource || "").slice(0, 160),
    expectAbstain: Boolean(item?.expectAbstain),
    lastPassed: typeof item?.lastPassed === "boolean" ? item.lastPassed : null,
    lastAnswer: String(item?.lastAnswer || "").slice(0, 240),
    lastVia: item?.lastVia === "server" ? "server" : item?.lastVia === "browser" ? "browser" : "",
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
      useGptOss: settings.useGptOss !== false,
      answerStyle: ["concise", "detailed", "bullets"].includes(settings.answerStyle) ? settings.answerStyle : "concise",
      answerLanguage: ["auto", "en", "zh"].includes(settings.answerLanguage) ? settings.answerLanguage : "auto"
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
  $$(".nav-item").forEach((item) => {
    const current = item.dataset.route === route;
    item.classList.toggle("active", current);
    if (current) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  $("#breadcrumb-title").textContent = routeTitles[route];
  document.title = `${routeTitles[route]} — KnowledgeBot Studio`;
  if (updateHistory && window.location.hash !== `#${route}`) history.pushState({ route }, "", `#${route}`);
  window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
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
  if (workspaceSwitcher) {
    // The visible "Workspace <name>" text is the accessible name; decoration stays out of it.
    workspaceSwitcher.removeAttribute("aria-label");
    workspaceSwitcher.title = "Switch workspace";
    workspaceSwitcher.setAttribute("aria-haspopup", "dialog");
    $$(".workspace-avatar, .chevron", workspaceSwitcher).forEach((element) => element.setAttribute("aria-hidden", "true"));
  }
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
  section.innerHTML = `<div class="eyebrow">06 / Applied AI engineering</div><h2>From knowledge chatbot to dependable AI product.</h2><p class="lead">The FDE curriculum turns model demos into measurable, governed, maintainable systems. These are the ideas adopted into KnowledgeBot Studio and the next implementation phases.</p><div class="principle-grid"><div><b>Agent architecture</b><p>Prefer a fixed workflow when it is sufficient. Add agents only when they improve measurable outcomes. Put deterministic business logic in code and use tools for side effects.</p></div><div><b>Agentic RAG</b><p>Let retrieval decide when to search, measure MRR, precision and recall, and preserve provenance. Fine-tuning teaches patterns, not authoritative facts.</p></div><div><b>Harness engineering</b><p>Manage context, workflow, state, permissions, retries, observability and human handoff as part of the product, not as hidden prompt tricks.</p></div><div><b>Evaluation</b><p>Combine direct measurement, LLM-as-judge and human review. Track business impact, held-out data, noise and the asymmetric cost of mistakes.</p></div><div><b>Memory</b><p>Separate conversation memory, semantic memory, preferences and episodic history. Start with one kind and expand only when tests prove value.</p></div><div><b>Durable execution</b><p>Checkpoint work outside the process, resume by thread, make side effects idempotent and pause risky steps for human approval.</p></div></div><h3>Implemented in this product</h3><div class="requirements-list"><div><span>01</span><b>Hybrid retrieval</b><p>Keyword and concept scoring with phrase weighting, optional vector similarity, three evidence thresholds, duplicate suppression, and Chinese text indexed as character pairs.</p></div><div><span>02</span><b>Observability</b><p>Internal traces with trace IDs, candidate depth, retained evidence, scores, confidence and fallback mode.</p></div><div><span>03</span><b>Source governance</b><p>Per-bot source scopes, provenance labels, deletion, local storage controls and backup validation.</p></div><div><span>04</span><b>Quality loop</b><p>Golden retrieval tests, source accuracy, abstention accuracy, precision, recall and CI enforcement.</p></div><div><span>05</span><b>Responsible operation</b><p>Answer-only behavior, weak-evidence abstention, CSP, privacy controls, audit-friendly exports and human review.</p></div><div><span>06</span><b>Production posture</b><p>Server retrieval with local fallback, timeouts, rate-safe request shape, secrets-free frontend and Vercel Functions.</p></div></div><h3>Next implementation phases</h3><div class="quality-matrix"><div><b>Context Layer</b><span>Source owner and review date</span><span>Authoritative-source flags</span><span>Namespace memory</span></div><div><b>Agent Harness</b><span>Query planning and search budget</span><span>Checkpoints and resume IDs</span><span>Risk-based human approval</span></div><div><b>Production Controls</b><span>Model budgets and fallbacks</span><span>Gateway policies and PII checks</span><span>Held-out evaluation datasets</span></div></div><div class="callout"><b>Delivery principle</b><p>Start with a measurable business problem and a non-agent baseline. Add one agent, sub-agent or memory type only when it improves results beyond noise. Always keep a human accountable for consequential outcomes.</p></div>`;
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
  $("#modal-eyebrow").textContent = bot?.id ? "Edit chatbot" : isBot ? "New chatbot" : "New knowledge base";
  $("#modal-title").textContent = isBot ? "A chatbot is a name, a set of sources and a profile." : "Give your answer engine a home.";
  $("#modal-copy").textContent = isBot ? "Each chatbot answers only from the sources you tick and keeps its own conversation." : "Start with a name and a few sources.";
  $("#modal-input").value = bot?.prompt || (isBot ? "" : "Customer knowledge");
  $("#modal-input").placeholder = isBot ? "e.g. Answers HR policy questions for new joiners" : "";
  $("#modal-input").required = !isBot;
  const inputLabel = $("#modal-input").closest("label");
  if (inputLabel?.firstChild?.nodeType === Node.TEXT_NODE) inputLabel.firstChild.textContent = isBot ? "Description (optional)" : "Knowledge base name";
  $(".modal-options", backdrop)?.classList.toggle("hidden", isBot);
  const submitLabel = $("#modal-form button[type='submit']");
  if (submitLabel) submitLabel.textContent = bot?.id ? "Save changes →" : isBot ? "Create chatbot →" : "Create knowledge base →";
  $("#bot-name-field")?.remove();
  if (isBot) {
    const nameField = document.createElement("label");
    nameField.id = "bot-name-field";
    nameField.textContent = "Name";
    const nameInput = document.createElement("input");
    nameInput.id = "modal-bot-name";
    nameInput.maxLength = 80;
    nameInput.placeholder = "e.g. HR Policy Assistant";
    nameInput.required = true;
    nameInput.value = bot?.name || "";
    nameField.appendChild(nameInput);
    $("#modal-form").insertBefore(nameField, inputLabel);
  }
  $("#bot-profile-field")?.remove();
  if (isBot) {
    const profileField = document.createElement("label");
    profileField.id = "bot-profile-field";
    profileField.textContent = "Retrieval profile";
    const select = document.createElement("select");
    select.id = "modal-bot-profile";
    [["recall", "Recall · answers on weaker matches"], ["balanced", "Balanced · needs a solid match"], ["precision", "Precision · answers only on strong evidence"]].forEach(([value, label]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      select.appendChild(option);
    });
    select.value = bot?.profile || state.profile || "balanced";
    profileField.appendChild(select);
    $("#modal-form").insertBefore(profileField, $("#modal-form button[type='submit']"));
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
    hint.textContent = state.sources.length ? "This chatbot answers only from the sources ticked here." : "No sources yet. Add one in Knowledge, then edit this chatbot to tick it.";
    scope.append(title, hint);
    const selected = new Set(bot?.sourceIds || state.sources.map((source) => source.id));
    state.sources.forEach((source) => {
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
  setTimeout(() => ($("#modal-bot-name") || $("#modal-input")).focus(), 30);
}

function closeModal() {
  $("#modal-backdrop").classList.add("hidden");
}

function trapFocus(container) {
  const opener = document.activeElement;
  const focusableIn = () => $$("button, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])", container)
    .filter((element) => !element.disabled && element.offsetParent !== null);
  // Move focus into the dialog, or Tab keeps walking the page behind it.
  if (!container.contains(document.activeElement)) focusableIn()[0]?.focus();
  // When the dialog is removed or hidden, give focus back to what opened it,
  // unless focus has already moved on (for example into a follow-up dialog).
  const observer = new MutationObserver(() => {
    if (container.isConnected && !container.closest(".hidden")) return;
    observer.disconnect();
    const active = document.activeElement;
    if ((!active || active === document.body || container.contains(active)) && opener?.isConnected) opener.focus();
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  if (container.dataset.focusTrap) return;
  container.dataset.focusTrap = "true";
  container.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const focusable = focusableIn();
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
  // A ?demo= link pins the demo workspace on every load, so leave it behind when switching away.
  const url = new URL(window.location.href);
  if (url.searchParams.has("demo") && workspaceId !== "demo-tongxin-profile") {
    url.searchParams.delete("demo");
    url.searchParams.delete("view-source");
    window.location.replace(url.toString());
    return;
  }
  window.location.reload();
}

// Make it obvious when the open workspace is the public demo, with a way back.
function renderDemoBanner() {
  $("#demo-banner")?.remove();
  if (state.workspaceId !== "demo-tongxin-profile") return;
  const banner = document.createElement("div");
  banner.id = "demo-banner";
  banner.className = "demo-banner";
  banner.innerHTML = `<span><b>Demo workspace.</b> A public sample profile. Nothing here touches your own workspace.</span><button type="button" class="secondary-button compact" data-leave-demo>Back to my workspace</button>`;
  $(".topbar")?.insertAdjacentElement("afterend", banner);
  $("[data-leave-demo]", banner).addEventListener("click", () => switchWorkspace("default"));
}

function openWorkspaceSwitcher() {
  if ($("#workspace-backdrop")) return;
  const index = readWorkspaceIndex();
  const backdrop = document.createElement("div");
  backdrop.className = "confirm-backdrop";
  backdrop.id = "workspace-backdrop";
  backdrop.innerHTML = `<div class="modal workspace-modal" role="dialog" aria-modal="true" aria-labelledby="workspace-title"><button type="button" class="modal-close" data-close-workspace aria-label="Close">×</button><div class="eyebrow">Workspace</div><h2 id="workspace-title">Switch workspace</h2><p>Each workspace keeps separate sources, chatbots, memory and evaluation feedback.</p><div id="workspace-list" class="workspace-list"></div><form id="workspace-create-form" class="workspace-create-form"><input id="workspace-new-name" name="workspaceName" placeholder="New workspace name…" autocomplete="off" required /><button class="primary-button compact" type="submit">Create workspace</button></form><div class="workspace-management"><form id="workspace-rename-form" class="workspace-create-form"><input id="workspace-current-name" name="workspaceName" autocomplete="off" aria-label="Rename this workspace" value="${escapeHtml(state.workspaceName)}" /><button class="secondary-button compact" type="submit">Rename current</button></form>${state.workspaceId === "default" ? "" : `<button class="danger-button" data-delete-workspace>Delete current workspace</button>`}</div></div>`;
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
