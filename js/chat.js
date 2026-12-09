const REQUEST_BODY_LIMIT = 3.5 * 1024 * 1024;

function utf8Bytes(text) {
  return new TextEncoder().encode(text).length;
}

// Trim the longest source contents first (a shared cap) so every source still
// contributes and the JSON array fits the byte limit. Pure: no DOM or state.
function fitSourcesToBudget(sources, limitBytes) {
  const measure = (list) => utf8Bytes(JSON.stringify(list));
  if (measure(sources) <= limitBytes) return { sources, trimmed: false };
  const capped = (cap) => sources.map((source) => {
    const content = String(source.content || "");
    if (content.length <= cap) return source;
    let next = content.slice(0, cap);
    const last = next.charCodeAt(next.length - 1);
    if (next.length > 1 && last >= 0xd800 && last <= 0xdbff) next = next.slice(0, -1);
    return { ...source, content: next };
  });
  let low = 1;
  let high = Math.max(1, ...sources.map((source) => String(source.content || "").length));
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(capped(mid)) <= limitBytes) low = mid;
    else high = mid - 1;
  }
  return { sources: capped(low), trimmed: true };
}

function serverFailureMode(error) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "local fallback (offline)";
  if (error?.timedOut || error?.name === "AbortError") return "local fallback (server timed out)";
  if (error?.status === 429) {
    const header = String(error.retryAfter ?? "").trim();
    const seconds = /^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header) - Date.now()) / 1000);
    return Number.isFinite(seconds) && header ? `local fallback (rate limited, retry in ${Math.max(seconds, 1)}s)` : "local fallback (rate limited)";
  }
  if (error?.status === 413) return "local fallback (request too large)";
  return "local fallback (server unavailable)";
}

async function requestServerAnswer(question, traceId, timeoutMs = 28000, sources = state.sources, messages = state.messages) {
  const controller = new AbortController();
  if (messages === state.messages) state.pendingController = controller;
  const timeout = new Promise((_, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(Object.assign(new Error("Retrieval timed out"), { timedOut: true }));
    }, timeoutMs);
    timer.unref?.();
  });
  const payload = {
    question,
    messages: messages.slice(-8),
    sources: sources.filter((source) => source.content).slice(0, 25),
    profile: state.profile,
    topK: state.settings.topK,
    traceId,
    answer: { style: state.settings.answerStyle || "concise", language: state.settings.answerLanguage || "auto" },
    policy: {
      mode: state.settings.guardrailMode,
      piiRedaction: state.settings.piiRedaction,
      useGptOss: state.settings.useGptOss
    }
  };
  let trimmed = false;
  if (utf8Bytes(JSON.stringify(payload)) > REQUEST_BODY_LIMIT) {
    const overhead = utf8Bytes(JSON.stringify({ ...payload, sources: [] }));
    ({ sources: payload.sources, trimmed } = fitSourcesToBudget(payload.sources, REQUEST_BODY_LIMIT - overhead));
  }
  const request = fetch("/api/retrieve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: controller.signal,
    body: JSON.stringify(payload)
  });
  const response = await Promise.race([request, timeout]);
  if (!response.ok) {
    throw Object.assign(new Error(`Retrieval failed with ${response.status}`), { status: response.status, retryAfter: response.headers?.get?.("Retry-After") });
  }
  const remote = await response.json();
  return { ...remote, text: remote.text || remote.answer, traceId: remote.traceId || traceId, retrievalMode: trimmed ? "server (sources trimmed to fit)" : "server" };
}

function stopPendingQuestion() {
  if (!state.pendingController) return;
  state.stopRequested = true;
  state.pendingController.abort();
}

async function handleQuestion(question) {
  const clean = question.trim();
  if (!clean) return;
  if (!state.sources.some((source) => !source.paused && String(source.content || "").trim())) {
    // Nothing to answer from: say so instead of recording an empty abstention.
    renderMessage("user", clean, "", { at: new Date().toISOString() });
    renderMessage("bot", state.sources.some((source) => source.paused) ? "Every searchable source in this workspace is paused. Resume one in Knowledge, then ask again." : "This workspace has no searchable sources yet. Open Knowledge to upload a file, paste text, or load the sample handbook, then ask again.", "no sources");
    return;
  }
  const queryId = ++state.querySequence;
  const submitButton = $(".send-button");
  const chatForm = $("#chat-form");
  if (submitButton) {
    // While a question is in flight the button stops it instead of sending another.
    submitButton.textContent = "■";
    submitButton.setAttribute("aria-label", "Stop this question");
    submitButton.title = "Stop";
  }
  state.stopRequested = false;
  const restoreComposer = () => {
    if (submitButton) {
      submitButton.textContent = "↑";
      submitButton.setAttribute("aria-label", "Send question");
      submitButton.title = "";
    }
    chatForm.dataset.busy = "false";
    state.pendingController = null;
  };
  chatForm.dataset.busy = "true";
  const askedAt = new Date().toISOString();
  renderMessage("user", clean, "", { at: askedAt });
  const loading = document.createElement("div");
  loading.className = "message bot-message";
  loading.innerHTML = `<div class="message-avatar">✦</div><div class="message-content"><div class="message-name">${escapeHtml(activeBotName())} <small>searching your sources</small></div><p class="typing" aria-label="Working on an answer"><i></i><i></i><i></i></p></div>`;
  $("#chat-messages").appendChild(loading);
  $("#chat-messages").scrollTop = $("#chat-messages").scrollHeight;
  const traceId = globalThis.crypto?.randomUUID?.() || `kb_${Date.now().toString(36)}`;
  const activeBot = state.bots.find((bot) => bot.id === state.activeBotId);
  const scopedSources = (Array.isArray(activeBot?.sourceIds)
    ? state.sources.filter((source) => activeBot.sourceIds.includes(source.id))
    : state.sources).filter((source) => !source.paused);
  const conversationQuestions = state.messages.filter((message) => message.role === "user").slice(-2).map((message) => message.text);
  // Answer this question on its own; fall back to earlier turns only for a
  // follow-up that cannot be answered alone (mirrors api/retrieve.js).
  const localAnswer = () => {
    const standalone = answerFor(clean, scopedSources);
    const followUpCue = /^\s*(and|also|but|so|then|what about|how about)\b|\b(he|him|his|she|hers|they|them|their|theirs|it|its|that|those|these|there|same)\b/i;
    // "Short" is three words, or six characters where words are not spaced (Chinese, Japanese).
    const isFollowUp = (/[\u3040-\u30ff\u4e00-\u9fff]/.test(clean) ? clean.length <= 6 : clean.split(/\s+/).length <= 3) || followUpCue.test(clean);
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
    } catch (error) {
      if (state.stopRequested) {
        // Stopped by the person: no answer, no trace, nothing saved.
        loading.remove();
        renderMessage("bot", "Stopped before an answer arrived.", "stopped");
        restoreComposer();
        return;
      }
      answer = localAnswer();
      answer.traceId = traceId;
      answer.retrievalMode = serverFailureMode(error);
    }
  } else {
    answer.retrievalMode = "local";
  }
  // The server applies the profile's evidence threshold itself. The local
  // fallback has a single threshold, so Precision adds its stricter bar here.
  const isLocal = String(answer.retrievalMode || "local").startsWith("local");
  if (isLocal && state.profile === "precision" && !answer.abstained && Number.parseInt(answer.confidence, 10) < 85) {
    answer.text = /[\u4e00-\u9fff]/.test(clean) ? "在精确模式下，现有资料的依据不够充分，无法可靠回答。可以补充更具体的资料，或改用平衡模式。" : "I do not have enough high-confidence evidence to answer that reliably under Precision mode. Try adding a more specific source or switching to Balanced retrieval.";
    answer.confidence = "58%";
    answer.abstained = true;
  }
  state.messages.push({ role: "user", text: clean, meta: "just now", at: askedAt });
  recordTrace(clean, answer);
  saveState();
  loading.remove();
  setTimeout(() => {
    const meta = answer.abstained ? "abstained" : "grounded answer";
    const details = {
      at: new Date().toISOString(),
      sources: [...new Set((answer.abstained ? [] : answer.evidence || []).map((item) => item.sourceName).filter(Boolean))].slice(0, 6),
      question: clean,
      traceId: answer.traceId || "",
      confidence: String(answer.confidence || "")
    };
    renderMessage("bot", answer.text, meta, details);
    state.messages.push({ role: "bot", text: answer.text, meta, ...details });
    saveState();
    if (queryId === state.querySequence) {
      queueReview(clean, answer);
      updateTrace(answer);
      renderLiveData();
      showToast(answer.abstained ? "Trace saved · insufficient evidence" : "Trace saved · answer grounded");
      restoreComposer();
      // Ready for the next question without reaching for the mouse.
      if (document.activeElement === document.body || document.activeElement === submitButton) $("#chat-input")?.focus({ preventScroll: true });
    }
  }, 160);
}

function setProfile(profile, notify = true, persist = true) {
  state.profile = profile;
  if (persist) saveState();
  const data = profileData[profile];
  $$("#profile-control button").forEach((button) => button.classList.toggle("selected", button.dataset.profile === profile));
  $("#profile-title").textContent = data.title;
  $("#profile-copy").textContent = data.copy;
  renderProfileMetrics();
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
  const sort = document.createElement("select");
  sort.className = "source-sort";
  sort.setAttribute("aria-label", "Sort sources");
  [["newest", "Newest first"], ["name", "Name"], ["largest", "Largest first"]].forEach(([value, label]) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    sort.appendChild(option);
  });
  sort.addEventListener("change", () => {
    state.sourceSort = sort.value;
    renderSources();
    input.dispatchEvent(new Event("input"));
  });
  input.className = "source-filter";
  input.type = "search";
  input.placeholder = "Filter sources";
  input.setAttribute("aria-label", "Filter sources");
  input.addEventListener("input", () => {
    const query = input.value.toLowerCase();
    syncSourceFilter(input.value, false);
    const rows = $$("#source-list .source-row");
    rows.forEach((row) => {
      row.hidden = !row.textContent.toLowerCase().includes(query);
    });
    $("#source-filter-empty")?.remove();
    if (rows.length && rows.every((row) => row.hidden)) $("#source-list").insertAdjacentHTML("beforeend", `<div class="empty-state" id="source-filter-empty">No source matches “${escapeHtml(input.value)}”.</div>`);
  });
  const tools = document.createElement("div");
  tools.className = "source-tools";
  tools.append(sort, input);
  header.appendChild(tools);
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
  if (hint) hint.textContent = "PDF, DOCX and text files (TXT, MD, CSV, TSV, JSON, HTML, XML, YAML, LOG) are read in this browser · scanned PDFs, images and audio are stored but not searchable · 25MB per file · first 200,000 characters searchable";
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
  backdrop.innerHTML = `<div class="search-dialog" role="dialog" aria-modal="true" aria-label="Command palette"><div class="search-input-wrap"><span>⌕</span><input id="global-search" placeholder="Search pages, actions and sources…" aria-label="Search pages, actions and sources" autocomplete="off" /><kbd>ESC</kbd></div><div class="search-results"><button data-search-route="overview">Overview <small>Sources, answer rate, latest answer</small></button><button data-search-route="knowledge">Knowledge <small>Sources and uploads</small></button><button data-search-route="chat">Ask the assistant <small>Open the chat</small></button><button data-search-route="evaluations">Evaluations <small>Answer rates, golden questions, review queue</small></button><button data-search-route="traces">Traces <small>Every recorded question</small></button><button data-search-route="docs">Docs <small>How it works and where data goes</small></button><button data-search-route="knowledge" data-search-action="paste">Paste text <small>Add a source without a file</small></button><button data-search-route="chatbots" data-search-action="bot">New chatbot <small>Pick sources and a profile</small></button><button data-search-route="overview" data-search-action="settings">Settings <small>Server, model, redaction, backup</small></button></div><div class="search-foot"><span><kbd>↑</kbd><kbd>↓</kbd> navigate</span><span><kbd>↵</kbd> open</span></div></div>`;
  document.body.appendChild(backdrop);
  trapFocus(backdrop);
  $$("[data-search-route]", backdrop).forEach((item) => {
    if (item.tagName !== "BUTTON") return;
    const link = document.createElement("a");
    link.href = `#${item.dataset.searchRoute}`;
    link.dataset.searchRoute = item.dataset.searchRoute;
    if (item.dataset.searchAction) link.dataset.searchAction = item.dataset.searchAction;
    link.innerHTML = item.innerHTML;
    item.replaceWith(link);
  });
  updateFormMetadata();
  enhanceStaticAccessibility();
  const results = $(".search-results", backdrop);
  state.sources.slice(0, 50).forEach((source) => {
    const button = document.createElement("a");
    button.href = "#knowledge";
    button.dataset.searchRoute = "knowledge";
    button.dataset.searchSource = source.id;
    const name = document.createElement("span");
    name.textContent = source.name;
    const meta = document.createElement("small");
    meta.textContent = `Source · ${source.status === "Indexed" ? "open its text" : source.status}`;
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
      runSearchItem(visible[activeIndex], backdrop);
    }
  });
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) backdrop.remove();
    const button = event.target.closest("[data-search-route]");
    if (button) {
      if (button.tagName === "A") event.preventDefault();
      runSearchItem(button, backdrop);
    }
  });
  setActive(0);
}

// A palette entry is a page, an action on a page, or a source to open.
function runSearchItem(item, backdrop) {
  navigate(item.dataset.searchRoute);
  backdrop.remove();
  const action = item.dataset.searchAction;
  if (action === "paste") openPasteText();
  if (action === "bot") openModal("bot");
  if (action === "settings") openSettings();
  if (item.dataset.searchSource) openSourceViewer(item.dataset.searchSource);
}

function openSettings() {
  if ($("#settings-backdrop")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "search-backdrop";
  backdrop.id = "settings-backdrop";
  backdrop.innerHTML = `<div class="modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title"><button type="button" class="modal-close" data-close-settings aria-label="Close">×</button><div class="eyebrow">Settings</div><h2 id="settings-title">How questions are answered</h2><p>These apply to this workspace and are saved in this browser.</p><div class="settings-form"><label class="setting-row"><span><b>Passages considered</b><small>How many top-ranked passages are kept for each question.</small></span><select id="setting-topk"><option value="12">12 · faster</option><option value="24">24 · default</option><option value="48">48 · broader</option></select></label><label class="toggle-row"><span><b>Use the server</b><small>Sends the question and the sources in scope to the server for ranking and model answers. Off: everything runs in this browser with keyword matching.</small></span><input id="setting-server-retrieval" type="checkbox" /></label><label class="toggle-row"><span><b>Model-written answers</b><small id="setting-model-status">Checking whether a model is configured…</small></span><input id="setting-use-gptoss" type="checkbox" /></label><label class="setting-row"><span><b>Answer style</b><small>How model-written answers are shaped. Quoted answers are not affected.</small></span><select id="setting-answer-style"><option value="concise">Concise</option><option value="detailed">Detailed</option><option value="bullets">Bulleted list</option></select></label><label class="setting-row"><span><b>Answer language</b><small>Auto follows the language of each question.</small></span><select id="setting-answer-language"><option value="auto">Auto</option><option value="en">English</option><option value="zh">中文</option></select></label><label class="toggle-row"><span><b>Redact personal data</b><small>Masks emails, phone numbers, IDs and secrets in the question and sources before they are searched.</small></span><input id="setting-pii-redaction" type="checkbox" /></label><label class="setting-row"><span><b>Redaction mode</b><small>Log only counts what would be masked without changing the text.</small></span><select id="setting-guardrail-mode"><option value="enforce">Mask</option><option value="log-only">Log only</option></select></label></div><button type="button" class="primary-button full" data-save-settings>Save settings →</button><div class="settings-data"><b>Workspace data</b><div class="storage-usage" id="storage-usage">Calculating local storage usage…</div><div class="settings-data-actions"><button type="button" class="secondary-button compact" data-export-workspace>Export backup</button><button type="button" class="secondary-button compact" data-import-workspace>Import backup</button><button type="button" class="danger-button compact" data-clear-local>Clear all local data</button></div><input id="workspace-import" type="file" accept="application/json,.json" hidden /></div></div>`;
  document.body.appendChild(backdrop);
  trapFocus(backdrop);
  updateFormMetadata();
  enhanceStaticAccessibility();
  $("#setting-topk", backdrop).value = String(state.settings.topK);
  $("#setting-server-retrieval", backdrop).checked = state.settings.serverRetrieval !== false;
  $("#setting-guardrail-mode", backdrop).value = state.settings.guardrailMode || "enforce";
  $("#setting-pii-redaction", backdrop).checked = state.settings.piiRedaction !== false;
  $("#setting-use-gptoss", backdrop).checked = state.settings.useGptOss !== false;
  $("#setting-answer-style", backdrop).value = state.settings.answerStyle || "concise";
  $("#setting-answer-language", backdrop).value = state.settings.answerLanguage || "auto";
  updateStorageUsage($("#storage-usage", backdrop));
  // Say whether a model is actually available instead of implying one is.
  const modelStatus = $("#setting-model-status", backdrop);
  fetch("/api/health").then((response) => response.json()).then((health) => {
    const usage = $("#storage-usage", backdrop);
    if (usage && health?.version) usage.insertAdjacentHTML("afterend", `<div class="storage-usage">Build ${escapeHtml(String(health.version))}</div>`);
    modelStatus.textContent = health?.configured?.generation
      ? "A model rewrites the evidence into a direct answer. Off: answers quote the best-matching passage."
      : "No model is configured on this deployment, so answers quote the best-matching passage either way.";
  }).catch(() => {
    modelStatus.textContent = "The server could not be reached, so answers quote the best-matching passage.";
  });
  const importInput = $("#workspace-import", backdrop);
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop || event.target.closest("[data-close-settings]")) backdrop.remove();
    if (event.target.closest("[data-save-settings]")) {
      state.settings = {
        topK: Number($("#setting-topk", backdrop).value),
        serverRetrieval: $("#setting-server-retrieval", backdrop).checked,
        guardrailMode: $("#setting-guardrail-mode", backdrop).value,
        piiRedaction: $("#setting-pii-redaction", backdrop).checked,
        useGptOss: $("#setting-use-gptoss", backdrop).checked,
        answerStyle: $("#setting-answer-style", backdrop).value,
        answerLanguage: $("#setting-answer-language", backdrop).value
      };
      saveState();
      backdrop.remove();
      showToast("Settings saved");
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
      downloadFile(exportFilename("workspace", "json"), JSON.stringify({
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
      importInput.value = "";
      confirmDestructive(
        "Replace this workspace?",
        `Importing replaces the ${state.sources.length} source${state.sources.length === 1 ? "" : "s"}, chatbots and conversations in “${escapeHtml(state.workspaceName)}” with the backup (${normalized.sources.length} source${normalized.sources.length === 1 ? "" : "s"}). This cannot be undone. To keep both, create a new workspace first and import there.`,
        "Replace workspace",
        () => applyWorkspaceBackup(normalized)
      );
    } catch {
      showToast("Import failed · invalid workspace backup");
    }
  });
}

async function applyWorkspaceBackup(normalized) {
  // Drop the replaced sources' stored text so it does not linger in IndexedDB.
  await clearSourceContents().catch(() => {});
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
}

// knowledgebot-<workspace>-<kind>-<date>.<ext>, so several exports can sit in one folder.
function exportFilename(kind, extension) {
  const workspace = String(state.workspaceName || "workspace").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "workspace";
  return `knowledgebot-${workspace}-${kind}-${new Date().toISOString().slice(0, 10)}.${extension}`;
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
    goldenResults: state.goldenCases.map((item) => ({ question: item.question, expects: item.expectAbstain ? "abstain" : item.expectedSource ? `answer from ${item.expectedSource}` : "answer", lastPassed: item.lastPassed ?? null })),
    lastEvaluation: state.lastEvaluation || null
  };
  downloadFile(exportFilename("evaluation-report", "json"), JSON.stringify(report, null, 2), "application/json");
  showToast("Evaluation report downloaded");
}

function exportTraces() {
  const rows = [
    ["Time", "Question", "Answer", "Profile", "Match strength", "Latency (ms)", "Status", "Retrieval", "Written by", "Sources", "Trace id"],
    ...state.traceLog.map((trace) => [trace.at, trace.question, trace.answer || "", trace.profile, trace.abstained ? "" : trace.confidence, trace.latencyMs ?? "", trace.abstained ? "Abstained" : "Grounded", trace.mode, trace.generation || "", (trace.sources || []).join("; "), trace.id])
  ];
  // A leading =, +, - or @ would run as a formula when the CSV is opened in a spreadsheet.
  const cell = (value) => {
    const text = String(value ?? "");
    return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
  };
  downloadFile(exportFilename("traces", "csv"), rows.map((row) => row.map(cell).join(",")).join("\n"), "text/csv");
  showToast("Trace export downloaded");
}

function addChatClearControl() {
  const button = document.createElement("button");
  button.className = "secondary-button compact";
  button.dataset.action = "clear-chat";
  button.textContent = "Clear chat";
  const exportButton = document.createElement("button");
  exportButton.className = "secondary-button compact";
  exportButton.dataset.action = "export-chat";
  exportButton.textContent = "Export chat";
  $(".chat-header-actions")?.prepend(button, exportButton);
}

// The conversation as Markdown, for pasting into a document or ticket.
function exportChat() {
  if (!state.messages.length) {
    showToast("Nothing to export yet");
    return;
  }
  const lines = [`# ${activeBotName()} · ${state.workspaceName}`, ""];
  state.messages.forEach((message) => {
    const time = formatMessageTime(message.at);
    lines.push(`**${message.role === "user" ? "You" : activeBotName()}**${time ? ` (${time})` : ""}`, "", message.text, "");
    if (message.role === "bot" && message.sources?.length) lines.push(`_From: ${message.sources.join(", ")}_`, "");
  });
  downloadFile(exportFilename("chat", "md"), lines.join("\n"), "text/markdown");
  showToast("Chat exported");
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
