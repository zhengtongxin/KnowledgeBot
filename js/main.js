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
      openModal("bot", activeBot || { id: "", prompt: "Answer questions from the connected workspace with concise, grounded responses." });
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
      $("#source-viewer-backdrop")?.remove();
      $(".confirm-backdrop")?.remove();
    }
  });
  $("#chat-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.currentTarget.dataset.busy === "true") return;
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
  // "/" jumps to the question box from anywhere outside a text field.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.closest?.("input, textarea, select, [contenteditable]") || $(".modal-backdrop:not(.hidden), .confirm-backdrop, .search-backdrop")) return;
    event.preventDefault();
    navigate("chat");
    $("#chat-input").focus();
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
    const files = [...event.target.files];
    event.target.value = "";
    await addUploadedFiles(files);
  });
  $("#dropzone").addEventListener("dragover", (event) => event.preventDefault());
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
    showToast(`${source?.name || "Source"} deleted locally`, "Undo", () => {
      if (source) state.sources.splice(Math.max(0, sourceIndex), 0, source);
      state.sourceCount += 1;
      saveState();
      if (source?.content) saveSourceContent(source).finally(() => window.location.reload());
      else window.location.reload();
    });
  });
}

function resizeChatInput() {
  const input = $("#chat-input");
  if (!input) return;
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 150)}px`;
}

function uploadType(file) {
  if (/\.docx$/i.test(file.name) || file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "DOCX";
  if (file.type.startsWith("text/") || /\.(txt|md|csv|json)$/i.test(file.name)) return "TXT";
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
      else if (type === "TXT") content = await file.text();
    } catch (error) {
      problems.push(`${file.name} was not added: ${error.message}`);
      continue;
    }
    addSource(file.name, type, content);
    accepted += 1;
    if (!content.trim()) storedOnly += 1;
  }
  const summary = [
    accepted ? `${accepted} file${accepted === 1 ? "" : "s"} queued` : "",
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
