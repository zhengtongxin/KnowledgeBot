function setupInteractions() {
  $(".workspace-switcher").addEventListener("click", openWorkspaceSwitcher);
  $$("[data-route]").forEach((element) => element.addEventListener("click", (event) => {
    if (element.tagName === "A") event.preventDefault();
    navigate(element.dataset.route);
  }));
  $(".top-actions .icon-button[title^='Search']").addEventListener("click", openSearch);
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
      openModal("bot", activeBot || null);
    }
    if (action === "paste-text") openPasteText();
    if (action === "load-sample") loadSampleSource();
    if (action === "open-settings") openSettings();
    if (action === "export-report") exportReport();
    if (action === "export-traces") exportTraces();
    if (action === "close-modal") closeModal();
    if (action === "run-evaluation") runEvaluation();
    if (action === "clear-chat") {
      if (!state.messages.length) {
        showToast("The chat is already empty");
        return;
      }
      confirmDestructive("Clear this chat?", "The conversation is removed from this browser. Traces of the questions are kept.", "Clear chat", () => {
        state.messages = [];
        saveState();
        // Keep the greeting (first message) and drop the conversation.
        $$("#chat-messages .message").slice(1).forEach((message) => message.remove());
        showToast("Chat cleared");
      });
    }
    if (action === "export-chat") exportChat();
    if (action === "clear-traces") {
      if (!state.traceLog.length) {
        showToast("There are no traces to clear");
        return;
      }
      confirmDestructive("Clear all traces?", `${state.traceLog.length} recorded question${state.traceLog.length === 1 ? "" : "s"} and the numbers computed from them are removed from this browser. Chats and sources are kept.`, "Clear traces", () => {
        state.traceLog = [];
        saveState();
        renderLiveData();
        showToast("Traces cleared");
      });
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
  $("#recent-questions").addEventListener("click", (event) => {
    const again = event.target.closest("[data-ask-again]");
    if (!again) return;
    navigate("chat");
    if ($("#chat-form").dataset.busy !== "true") handleQuestion(again.dataset.askAgain);
  });
  $("#trace-search").addEventListener("input", renderTraceRows);
  $("#trace-status").addEventListener("change", renderTraceRows);
  $("#golden-add").addEventListener("submit", (event) => {
    event.preventDefault();
    const question = $("#golden-question").value.trim().slice(0, 240);
    if (!question) return;
    if (state.goldenCases.some((item) => item.question.toLowerCase() === question.toLowerCase())) {
      showToast("That question is already in the golden set");
      return;
    }
    state.goldenCases.unshift({ id: `golden-${Date.now().toString(36)}`, question, expectedSource: "", expectAbstain: $("#golden-expect").value === "abstain", lastPassed: null });
    state.goldenCases = state.goldenCases.slice(0, 200);
    $("#golden-question").value = "";
    saveState();
    renderEvaluationSet();
    renderLiveData();
  });
  $("#trace-rows").addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-trace-toggle]");
    if (toggle) {
      const detail = toggle.closest(".trace-row").nextElementSibling;
      if (detail?.classList.contains("trace-detail")) {
        detail.hidden = !detail.hidden;
        toggle.setAttribute("aria-expanded", String(!detail.hidden));
      }
      return;
    }
    const again = event.target.closest("[data-ask-again]");
    if (!again) return;
    navigate("chat");
    if ($("#chat-form").dataset.busy !== "true") handleQuestion(again.dataset.askAgain);
  });
  $("#page-evaluations").addEventListener("click", (event) => {
    const removeGolden = event.target.closest("[data-golden-remove]");
    if (removeGolden) {
      state.goldenCases.splice(Number(removeGolden.dataset.goldenRemove), 1);
      saveState();
      renderEvaluationSet();
      renderLiveData();
      showToast("Golden question removed");
      return;
    }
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
        expectedSource: review.abstained ? "" : review.evidenceSource || "",
        expectAbstain: Boolean(review.abstained),
        profile: review.profile,
        createdAt: review.reviewedAt
      });
      state.goldenCases = state.goldenCases.slice(0, 500);
    }
    saveState();
    renderReviewQueue();
    renderEvaluationSet();
    showToast(action === "golden" ? "Added to the golden questions" : `Review ${review.status}`);
  });
  $(".bot-grid").addEventListener("click", (event) => {
    if (event.target.closest("[data-default-bot-chat]")) {
      switchBotConversation({ id: "knowledge-assistant", name: "Knowledge Assistant", profile: state.profile });
      updateSuggestions();
      navigate("chat");
      return;
    }
    const deleteButton = event.target.closest("[data-bot-delete]");
    if (deleteButton) {
      const target = state.bots.find((item) => item.id === deleteButton.dataset.botDelete);
      if (!target) return;
      confirmDestructive("Delete this chatbot?", `“${escapeHtml(target.name)}” and its conversation are removed from this browser. Sources and traces are kept.`, "Delete chatbot", () => {
        // Fall back to the default assistant if the deleted bot was in the chat.
        if (state.activeBotId === target.id) switchBotConversation({ id: "knowledge-assistant", name: "Knowledge Assistant", profile: state.profile });
        state.bots = state.bots.filter((item) => item.id !== target.id);
        delete state.messagesByBot[target.id];
        saveState();
        renderGeneratedBots();
        renderLiveData();
        showToast(`${target.name} deleted`);
      });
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
      const bot = createGeneratedBot($("#modal-input").value.trim(), botId, sourceIds, $("#modal-bot-name")?.value, $("#modal-bot-profile")?.value);
      navigate("chatbots");
      showToast(`${bot.name} ${botId ? "updated" : "created"}`);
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
      $("#source-viewer-backdrop")?.remove();
      $(".confirm-backdrop")?.remove();
    }
  });
  $("#chat-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.currentTarget.dataset.busy === "true") {
      // Clicking the button while a question is in flight stops it; Enter does nothing.
      if (event.submitter?.classList.contains("send-button")) stopPendingQuestion();
      return;
    }
    const input = $("#chat-input");
    handleQuestion(input.value);
    input.value = "";
    resizeChatInput();
  });
  // Enter sends, Shift+Enter adds a line. Enter while an IME is composing
  // (Chinese, Japanese, Korean input) only confirms the candidate.
  $("#chat-input").addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    $("#chat-form").requestSubmit();
  });
  $("#chat-input").addEventListener("input", resizeChatInput);
  // Up arrow in an empty box brings back the last question for editing.
  $("#chat-input").addEventListener("keydown", (event) => {
    if (event.key !== "ArrowUp" || event.currentTarget.value) return;
    const last = [...state.messages].reverse().find((message) => message.role === "user");
    if (!last) return;
    event.preventDefault();
    event.currentTarget.value = last.text;
    resizeChatInput();
  });
  // "?" lists the keyboard shortcuts.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "?" || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.closest?.("input, textarea, select, [contenteditable]") || $(".modal-backdrop:not(.hidden), .confirm-backdrop, .search-backdrop")) return;
    event.preventDefault();
    openShortcutHelp();
  });
  // "/" jumps to the question box from anywhere outside a text field.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.closest?.("input, textarea, select, [contenteditable]") || $(".modal-backdrop:not(.hidden), .confirm-backdrop, .search-backdrop")) return;
    event.preventDefault();
    navigate("chat");
    $("#chat-input").focus();
  });
  $("#chat-messages").addEventListener("click", async (event) => {
    const sourceChip = event.target.closest("[data-message-source]");
    if (sourceChip) {
      const source = state.sources.find((item) => item.name === sourceChip.dataset.messageSource);
      if (source) openSourceViewer(source.id);
      else showToast("That source is no longer in this workspace");
      return;
    }
    const retry = event.target.closest("[data-retry-question]");
    if (retry) {
      if ($("#chat-form").dataset.busy !== "true") handleQuestion(retry.dataset.retryQuestion);
      return;
    }
    const flag = event.target.closest("[data-flag-question]");
    if (flag) {
      const before = state.reviews.length;
      queueReview(flag.dataset.flagQuestion, { traceId: flag.dataset.flagTrace, confidence: flag.dataset.flagConfidence || "0%", abstained: flag.dataset.flagAbstained === "true" }, true);
      flag.textContent = "Flagged";
      flag.disabled = true;
      showToast(state.reviews.length > before ? "Added to the review queue in Evaluations" : "Already in the review queue");
      return;
    }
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
    const files = [...event.target.files];
    event.target.value = "";
    await addUploadedFiles(files);
  });
  $("#dropzone").addEventListener("dragover", (event) => {
    event.preventDefault();
    event.currentTarget.classList.add("dragging");
  });
  ["dragleave", "dragend", "drop"].forEach((type) => $("#dropzone").addEventListener(type, (event) => event.currentTarget.classList.remove("dragging")));
  $("#dropzone").addEventListener("drop", (event) => {
    event.preventDefault();
    addUploadedFiles([...event.dataTransfer.files]);
  });
  $("#activity-list").addEventListener("click", (event) => {
    const quick = event.target.closest("[data-quick]")?.dataset.quick;
    if (!quick) return;
    navigate("knowledge");
    if (quick === "upload") $("#file-input").click();
    if (quick === "paste") openPasteText();
    if (quick === "sample") loadSampleSource();
  });
  $("#source-list").addEventListener("click", (event) => {
    const pauseButton = event.target.closest("[data-source-pause]");
    if (pauseButton) {
      const target = state.sources.find((item) => item.id === pauseButton.dataset.sourcePause);
      if (!target) return;
      target.paused = !target.paused;
      saveState();
      renderSources();
      renderLiveData();
      updateSuggestions();
      showToast(target.paused ? `${target.name} paused · it will not be used for answers` : `${target.name} resumed`);
      return;
    }
    const viewButton = event.target.closest("[data-view-source-id]");
    if (viewButton) {
      openSourceViewer(viewButton.dataset.viewSourceId);
      return;
    }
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
    showToast(`${source?.name || "Source"} deleted`, "Undo", () => {
      if (!source) return;
      state.sources.splice(Math.max(0, sourceIndex), 0, source);
      state.sourceCount += 1;
      saveState();
      if (source.content) saveSourceContent(source).catch(() => { state.databaseAvailable = false; });
      renderSources();
      renderSourceHealth();
      updateSuggestions();
    });
  });
}

// The sidebar says what will actually answer a question right now.
async function renderServerStatus() {
  const pill = $(".privacy-pill");
  if (!pill) return;
  let label = "Stored in this browser";
  let level = "ok";
  if (navigator.onLine === false) {
    label = "Offline · keyword answers only";
    level = "warn";
  } else {
    try {
      const health = await (await fetch("/api/health", { cache: "no-store" })).json();
      label = health?.configured?.generation ? "Server and model available" : "Server available · no model configured";
    } catch {
      label = "Server unreachable · keyword answers only";
      level = "warn";
    }
  }
  pill.innerHTML = `<span></span>${escapeHtml(label)}`;
  pill.classList.toggle("warn", level === "warn");
}

function resizeChatInput() {
  const input = $("#chat-input");
  if (!input) return;
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 150)}px`;
}

// Visible text of an HTML file: scripts, styles and tags removed, block ends kept as line breaks.
// The result is only ever used as plain text (never inserted as markup).
function htmlToText(html) {
  const text = String(html)
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|header|footer|table|ul|ol|blockquote)\s*>|<br\s*\/?>/gi, "\n")
    .replace(/<\/(td|th)\s*>/gi, "\t")
    .replace(/<[^>]*>/g, " ");
  const decoder = document.createElement("textarea");
  decoder.innerHTML = text.replace(/</g, "&lt;");
  return decoder.value.replace(/[ \u00a0]+/g, " ").replace(/ *\t */g, "\t").replace(/\t+\n/g, "\n").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function uploadType(file) {
  if (/\.docx$/i.test(file.name) || file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "DOCX";
  if (file.type.startsWith("text/") || /\.(txt|md|markdown|csv|tsv|json|jsonl|html?|xml|ya?ml|log|rst)$/i.test(file.name)) return "TXT";
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return "PDF";
  if (file.type.startsWith("audio/")) return "AUD";
  if (file.type.startsWith("image/")) return "IMG";
  return "FILE";
}

// Shared by the file picker and drag-and-drop. Only text and DOCX are read; other formats are stored, not searchable.
async function addUploadedFiles(files) {
  let accepted = 0;
  let storedOnly = 0;
  const problems = [];
  for (const file of files) {
    if (file.size > 25 * 1024 * 1024) {
      problems.push(`${file.name} exceeds the 25MB prototype limit`);
      continue;
    }
    const type = uploadType(file);
    let content = "";
    try {
      if (type === "DOCX") content = await extractDocxText(file);
      else if (type === "PDF") {
        showToast(`Reading ${file.name}…`);
        const pdf = await extractPdfText(file);
        content = pdf.text;
        if (pdf.truncated) problems.push(`${file.name} is long: only its first 200,000 characters are searchable`);
      } else if (type === "TXT") content = /\.html?$/i.test(file.name) || file.type === "text/html" ? htmlToText(await file.text()) : await file.text();
    } catch (error) {
      problems.push(`${file.name} was not added: ${error.message}`);
      continue;
    }
    // The same text under another name would only produce duplicate evidence.
    const twin = content.trim() && state.sources.find((source) => source.content && source.content.trim() === content.trim().slice(0, 200000));
    if (twin) {
      problems.push(`${file.name} has the same text as ${twin.name} and was not added again`);
      continue;
    }
    addSource(file.name, type, content);
    accepted += 1;
    if (!content.trim()) storedOnly += 1;
  }
  const summary = [
    accepted ? `${accepted} file${accepted === 1 ? "" : "s"} added` : "",
    storedOnly ? `${storedOnly} stored but not searchable` : "",
    problems[0] || "",
    problems.length > 1 ? `${problems.length - 1} more not added` : ""
  ].filter(Boolean).join(" · ");
  if (summary) showToast(summary);
}

async function initialize() {
  normalizeBrandCopy();
  initializeWorkspace();
  loadState();
  await hydrateSourceContents();
  await loadDemoWorkspace();
  normalizeEmptySources();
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
  renderDemoBanner();
  renderServerStatus();
  // Two tabs on one workspace overwrite each other's saves; offer a reload when another tab writes.
  window.addEventListener("storage", (event) => {
    if (event.key === workspaceStateKey() && event.newValue !== null) showToast("This workspace changed in another tab", "Reload", () => window.location.reload());
  });
  // Surface unexpected script errors instead of failing silently (once per page load).
  let errorShown = false;
  window.addEventListener("error", () => {
    if (errorShown) return;
    errorShown = true;
    showToast("Something went wrong · reload the page if it stops responding");
  });
  window.addEventListener("offline", () => { showToast("You are offline · answers use this browser only"); renderServerStatus(); });
  window.addEventListener("online", renderServerStatus);
  window.addEventListener("online", () => showToast("Back online · server answers are available again"));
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
