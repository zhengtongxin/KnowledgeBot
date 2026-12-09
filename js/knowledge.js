// Status and detail for a source with no extracted text (shared by addSource and load-time normalization).
function emptySourceState(type) {
  return {
    status: "Stored",
    detail: type === "PDF"
      ? "Stored · no text layer found (a scanned PDF needs OCR first) · not searchable"
      : ["TXT", "DOCX"].includes(type) ? "Stored · no text found · not searchable" : `Stored · ${type} content is not read in this prototype · not searchable`
  };
}

// Sources saved before "Stored" existed load as "Indexed" with no text. Run only
// after every content load (IndexedDB hydration, demo workspace) has finished.
function normalizeEmptySources() {
  if (state.databaseAvailable === false) return;
  let changed = false;
  state.sources.forEach((source) => {
    if (source.status !== "Indexed" || source.persistedInDb || String(source.content || "").trim()) return;
    Object.assign(source, emptySourceState(source.type));
    changed = true;
  });
  if (changed) saveState();
}

// "Policy.txt" twice becomes "Policy.txt" and "Policy.txt (2)", so sources stay tellable apart.
function uniqueSourceName(name) {
  const taken = new Set(state.sources.map((source) => source.name));
  if (!taken.has(name)) return name;
  let index = 2;
  while (taken.has(`${name} (${index})`)) index += 1;
  return `${name} (${index})`;
}

function addSource(name, type = "PDF", content = "") {
  name = uniqueSourceName(name);
  state.sourceCount += 1;
  const wordCount = countWords(content);
  const source = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    type,
    content: content.slice(0, 200000),
    addedAt: new Date().toISOString()
  };
  // Text is already extracted by the time a source is added, so it is ready at once.
  const truncated = content.length > 200000;
  if (wordCount) {
    source.status = "Indexed";
    source.detail = `${wordCount.toLocaleString()} words${type === "DOCX" ? " extracted from DOCX" : type === "PDF" ? " extracted from PDF" : ""} · added ${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date())}${truncated ? " · only the first 200,000 characters are searchable" : ""}`;
  } else {
    Object.assign(source, emptySourceState(type));
  }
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
  // Ask the browser not to evict this site's storage under pressure (it may decline).
  navigator.storage?.persist?.().catch(() => {});
  const list = $("#source-list");
  const row = document.createElement("div");
  row.className = "source-row";
  row.innerHTML = `<div class="source-icon ${escapeHtml(type.toLowerCase())}">${escapeHtml(type)}</div><div><button type="button" class="source-name" data-view-source-id="${escapeHtml(source.id)}" title="View extracted text">${escapeHtml(name)}</button><small>${escapeHtml(source.detail)}</small></div><span class="badge ${wordCount ? "success" : "warning"}">${escapeHtml(source.status)}</span><button class="source-delete" data-source-id="${escapeHtml(source.id)}" aria-label="Delete ${escapeHtml(name)}">×</button>`;
  list.prepend(row);
  addSourceContextButton(row, source);
    addSourcePauseButton(row, source);
  renderLiveData();
  updateSuggestions();
  renderSourceHealth();
}

function renderSources() {
  const list = $("#source-list");
  list.innerHTML = "";
  if (!state.sources.length) return;
  // Display order only; the stored order (oldest first) is untouched.
  const order = state.sourceSort || "newest";
  const sorted = state.sources.slice();
  if (order === "name") sorted.sort((left, right) => right.name.localeCompare(left.name, undefined, { numeric: true, sensitivity: "base" }));
  if (order === "largest") sorted.sort((left, right) => String(left.content || "").length - String(right.content || "").length);
  (order === "newest" ? sorted.reverse() : sorted).forEach((source) => {
    const row = document.createElement("div");
    row.className = "source-row";
    row.innerHTML = `<div class="source-icon ${escapeHtml(source.type.toLowerCase())}">${escapeHtml(source.type)}</div><div><button type="button" class="source-name" data-view-source-id="${escapeHtml(source.id)}" title="View extracted text">${escapeHtml(source.name)}</button><small>${escapeHtml(source.detail)}</small></div><span class="badge ${source.status === "Indexed" ? "success" : "warning"}">${escapeHtml(source.status)}</span><button class="source-delete" data-source-id="${escapeHtml(source.id)}" aria-label="Delete ${escapeHtml(source.name)}">×</button>`;
    list.prepend(row);
    addSourceContextButton(row, source);
    addSourcePauseButton(row, source);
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
    panel.innerHTML = `<div class="panel-header"><div><h2>Source records</h2><p>Sources with an authority level and review date are ranked more reliably. This shows how many are fully described.</p></div><strong class="health-score">—</strong></div><div class="health-foot"><span>Add a source to see its provenance health.</span></div>`;
    return;
  }
  const contexts = state.sources.map((source) => source.context || {});
  const complete = contexts.filter((context) => context.owner && context.authority && context.classification && context.reviewDate).length;
  const score = contexts.length ? Math.round((complete / contexts.length) * 100) : 100;
  const missingReview = contexts.filter((context) => !context.reviewDate).length;
  panel.innerHTML = `<div class="panel-header"><div><h2>Source records</h2><p>Sources with an authority level and review date are ranked more reliably. This shows how many are fully described.</p></div><strong class="health-score">${score}%</strong></div><div class="health-bar"><span style="width:${score}%"></span></div><div class="health-foot"><span>${complete}/${contexts.length || 0} sources fully attributed</span><span>${missingReview} review dates missing</span></div>`;
}

// Pause keeps a source in the workspace but out of answers; useful for comparing with and without it.
function addSourcePauseButton(row, source) {
  if (!String(source.content || "").trim()) return;
  const button = document.createElement("button");
  button.className = "source-context-button source-pause-button";
  button.dataset.sourcePause = source.id;
  button.setAttribute("aria-pressed", String(Boolean(source.paused)));
  button.setAttribute("aria-label", `${source.paused ? "Resume" : "Pause"} ${source.name}`);
  button.title = source.paused ? "Resume: use this source for answers again" : "Pause: keep this source but do not answer from it";
  button.textContent = source.paused ? "▶" : "⏸";
  row.querySelector(".source-context-button")?.insertAdjacentElement("beforebegin", button) || row.appendChild(button);
  row.classList.toggle("paused", Boolean(source.paused));
  if (source.paused) {
    const badge = row.querySelector(".badge");
    if (badge) { badge.textContent = "Paused"; badge.className = "badge warning"; }
  }
}

function openShortcutHelp() {
  if ($("#shortcut-backdrop")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "confirm-backdrop";
  backdrop.id = "shortcut-backdrop";
  const rows = [["/", "Jump to the question box"], ["Enter", "Send the question"], ["Shift + Enter", "New line in the question"], ["↑", "Bring back your last question (empty box)"], ["Ctrl / ⌘ + K", "Search pages, actions and sources"], ["Esc", "Close a dialog"], ["?", "Show this list"]];
  backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="shortcut-title"><button type="button" class="modal-close" data-close-shortcuts aria-label="Close">×</button><div class="eyebrow">Keyboard</div><h2 id="shortcut-title">Shortcuts</h2><dl class="shortcut-list">${rows.map(([key, label]) => `<div><dt><kbd>${escapeHtml(key)}</kbd></dt><dd>${escapeHtml(label)}</dd></div>`).join("")}</dl></div>`;
  document.body.appendChild(backdrop);
  trapFocus(backdrop);
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop || event.target.closest("[data-close-shortcuts]")) backdrop.remove();
  });
}

function addSourceContextButton(row, source) {
  const button = document.createElement("button");
  button.className = "source-context-button";
  button.dataset.sourceContext = source.id;
  button.setAttribute("aria-label", `Rename or edit details for ${source.name}`);
  button.title = "Rename or edit details";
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
  backdrop.innerHTML = `<div class="modal context-modal" role="dialog" aria-modal="true" aria-labelledby="context-title"><button type="button" class="modal-close" data-close-context aria-label="Close">×</button><div class="eyebrow">Source details</div><h2 id="context-title">${escapeHtml(source.name)}</h2><p>Authority and review date adjust ranking on the server: authoritative and recently reviewed sources are preferred, deprecated ones are ranked down. Owner and classification are notes for you.</p><div class="context-form"><label class="context-name">Name<input id="context-name" name="name" autocomplete="off" maxlength="120" value="${escapeHtml(source.name)}" /></label><label>Owner<input id="context-owner" name="owner" autocomplete="off" value="${escapeHtml(context.owner || "")}" /></label><label>Authority<select id="context-authority" name="authority"><option value="authoritative">Authoritative</option><option value="approved">Approved</option><option value="draft">Draft</option><option value="deprecated">Deprecated</option></select></label><label>Classification<select id="context-classification" name="classification"><option value="public">Public</option><option value="internal">Internal</option><option value="confidential">Confidential</option><option value="restricted">Restricted</option></select></label><label>Review date<input id="context-review-date" name="reviewDate" type="date" value="${escapeHtml(context.reviewDate || "")}" /></label></div><div class="confirm-actions"><button class="secondary-button" data-close-context>Cancel</button><button class="primary-button" data-save-context>Save context</button></div></div>`;
  document.body.appendChild(backdrop);
  trapFocus(backdrop);
  $("#context-authority", backdrop).value = context.authority || "draft";
  $("#context-classification", backdrop).value = context.classification || "internal";
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop || event.target.closest("[data-close-context]")) backdrop.remove();
    if (event.target.closest("[data-save-context]")) {
      const renamed = $("#context-name", backdrop).value.trim().slice(0, 120);
      if (renamed && renamed !== source.name) {
        source.name = state.sources.some((item) => item !== source && item.name === renamed) ? uniqueSourceName(renamed) : renamed;
        renderSources();
        updateSuggestions();
      }
      source.context = {
        owner: $("#context-owner", backdrop).value.trim().slice(0, 120) || "Workspace owner",
        authority: $("#context-authority", backdrop).value,
        classification: $("#context-classification", backdrop).value,
        reviewDate: $("#context-review-date", backdrop).value
      };
      saveState();
      renderSourceHealth();
      backdrop.remove();
      showToast("Source details saved");
    }
  });
}

// Add a source by pasting text: for notes, policies or FAQs that are not in a file.
function openPasteText() {
  if ($("#paste-backdrop")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "confirm-backdrop";
  backdrop.id = "paste-backdrop";
  backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="paste-title"><form class="paste-modal"><button type="button" class="modal-close" data-close-paste aria-label="Close">×</button><div class="eyebrow">New source</div><h2 id="paste-title">Paste text</h2><p>The assistant will answer from this text. It stays in this browser.</p><label>Name<input id="paste-name" name="name" autocomplete="off" maxlength="120" placeholder="Returns policy" required /></label><label>Text<textarea id="paste-content" name="content" rows="10" maxlength="200000" placeholder="Paste or type the content here…" required></textarea></label><div class="confirm-actions"><button type="button" class="secondary-button" data-close-paste>Cancel</button><button type="submit" class="primary-button">Add source →</button></div></form></div>`;
  document.body.appendChild(backdrop);
  trapFocus(backdrop);
  $("#paste-name", backdrop).focus();
  backdrop.addEventListener("click", (event) => {
    const viaButton = event.target.closest("[data-close-paste]");
    if (event.target !== backdrop && !viaButton) return;
    // A stray click outside must not throw away text that took effort to paste or type.
    if (!viaButton && $("#paste-content", backdrop).value.trim()) return;
    backdrop.remove();
  });
  $("form", backdrop).addEventListener("submit", (event) => {
    event.preventDefault();
    const name = $("#paste-name", backdrop).value.trim().slice(0, 120);
    const content = $("#paste-content", backdrop).value.trim();
    if (!name || !content) return;
    backdrop.remove();
    addSource(name, "TXT", content);
    showToast(`${name} added`);
  });
}

// A short fictional handbook so a new workspace has something to ask about.
async function loadSampleSource() {
  const name = "Northwind handbook (sample)";
  if (state.sources.some((source) => source.name === name)) {
    showToast("The sample handbook is already in this workspace");
    return;
  }
  try {
    const response = await fetch("/samples/northwind-handbook.md");
    if (!response.ok) throw new Error("unavailable");
    addSource(name, "TXT", await response.text());
    showToast("Sample handbook added · try a question in the chat");
  } catch {
    showToast("The sample handbook could not be loaded");
  }
}

function openSourceViewer(sourceId, find = "") {
  const source = state.sources.find((item) => item.id === sourceId);
  if (!source || $("#source-viewer-backdrop")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "search-backdrop";
  backdrop.id = "source-viewer-backdrop";
  backdrop.innerHTML = `<div class="source-viewer-dialog" role="dialog" aria-modal="true" aria-labelledby="source-viewer-title"><button type="button" class="modal-close" data-close-source-viewer aria-label="Close">×</button><div class="eyebrow">Knowledge source</div><h2 id="source-viewer-title">${escapeHtml(source.name)}</h2><p>${source.content ? `The text the assistant searches for this source · ${countWords(source.content).toLocaleString()} words.` : "No text was extracted from this source, so it cannot be searched."}</p><input class="source-find" id="source-find" type="search" placeholder="Find in this source" aria-label="Find in this source" /><pre class="source-preview" id="source-preview" tabindex="0" aria-label="Source text">${escapeHtml(source.content || "No text content.")}</pre><div class="confirm-actions"><button class="secondary-button" data-close-source-viewer>Close</button><button class="primary-button" data-copy-source>Copy source text</button><button type="button" class="secondary-button compact" data-download-source>Download .txt</button></div></div>`;
  document.body.appendChild(backdrop);
  trapFocus(backdrop);
  // Highlight matches as you type; the text is escaped before any markup is added.
  $("#source-find", backdrop).addEventListener("input", (event) => {
    const query = event.target.value.trim();
    const preview = $("#source-preview", backdrop);
    const text = String(source.content || "");
    if (query.length < 2) {
      preview.textContent = text;
      return;
    }
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    let last = 0;
    let html = "";
    let count = 0;
    for (const match of text.matchAll(pattern)) {
      if (count >= 500) break;
      html += `${escapeHtml(text.slice(last, match.index))}<mark>${escapeHtml(match[0])}</mark>`;
      last = match.index + match[0].length;
      count += 1;
    }
    preview.innerHTML = html + escapeHtml(text.slice(last));
    $("mark", preview)?.scrollIntoView({ block: "center" });
  });
  if (find) {
    $("#source-find", backdrop).value = find;
    $("#source-find", backdrop).dispatchEvent(new Event("input"));
  }
  backdrop.addEventListener("click", async (event) => {
    if (event.target === backdrop || event.target.closest("[data-close-source-viewer]")) backdrop.remove();
    if (event.target.closest("[data-download-source]")) downloadFile(`${source.name.replace(/\.[a-z0-9]{1,5}$/i, "")}.txt`, source.content || "", "text/plain");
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
      const question = /[\u4e00-\u9fff]/.test(heading) ? `${sourceLabel(source)}里关于“${heading}”是怎么说的？` : `What does ${sourceLabel(source)} say about ${heading.toLowerCase()}?`;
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

function createGeneratedBot(prompt, existingId = "", sourceIds = null, name = "", chosenProfile = "") {
  // The profile is whatever the person picked; nothing is inferred from the description.
  const profile = profileData[chosenProfile] ? chosenProfile : (state.bots.find((bot) => bot.id === existingId)?.profile || state.profile || "balanced");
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
  else state.bots.unshift(bot);
  const saved = state.bots.find((item) => item.id === bot.id);
  // The saved bot becomes active. Switching files the current conversation
  // under the bot it belongs to and loads this bot's own (empty when new);
  // only the active bot's history may stay in state.messages.
  if (state.activeBotId !== saved.id) switchBotConversation(saved);
  else saveState();
  renderGeneratedBots();
  updateChatBotIdentity(saved);
  return saved;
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
    top.innerHTML = `<div class="bot-avatar purple" aria-hidden="true">✦</div>${bot.id === state.activeBotId ? `<span class="badge success">In chat</span>` : ""}`;
    const title = document.createElement("h2");
    title.textContent = bot.name;
    const description = document.createElement("p");
    description.textContent = bot.description || "No description.";
    const meta = document.createElement("div");
    meta.className = "bot-card-meta";
    const scoped = (bot.sourceIds || []).filter((id) => state.sources.some((source) => source.id === id)).length;
    const asked = (state.messagesByBot[bot.id] || (bot.id === state.activeBotId ? state.messages : [])).filter((message) => message.role === "user").length;
    meta.innerHTML = `<span>${scoped} source${scoped === 1 ? "" : "s"}</span><span>${escapeHtml(bot.profile)} retrieval</span><span>${asked} question${asked === 1 ? "" : "s"} asked</span>`;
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
    configure.textContent = "Edit";
    const remove = document.createElement("button");
    remove.className = "text-button bot-delete";
    remove.dataset.botDelete = bot.id;
    remove.textContent = "Delete";
    actions.append(open, configure, remove);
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
  if (label) label.textContent = `Chatting with ${bot.name}`;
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

// `force` queues an answer a person flagged, whatever its confidence.
function queueReview(question, answer, force = false) {
  const confidence = Number.parseInt(answer.confidence, 10);
  if (!force && !answer.abstained && confidence >= 70) return;
  const id = answer.traceId || `review-${Date.now().toString(36)}`;
  if (state.reviews.some((review) => review.id === id)) return;
  state.reviews.unshift({
    id,
    question: question.slice(0, 240),
    confidence: answer.confidence,
    status: "pending",
    profile: state.profile,
    evidenceSource: answer.evidenceSource || "",
    abstained: Boolean(answer.abstained),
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
  panel.innerHTML = `<div class="panel-header"><div><h2>Human review queue</h2><p>Low-confidence, abstained and flagged answers wait here for a person to check.</p></div><span class="count-chip">${pending.length}</span></div><div id="review-list"></div>`;
  const list = $("#review-list", panel);
  if (!pending.length) {
    list.innerHTML = `<div class="empty-state">Nothing to review. Answers land here when confidence is low, the assistant abstains, or you flag one in the chat.</div>`;
    return;
  }
  const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  pending.forEach((review) => {
    const row = document.createElement("div");
    row.className = "review-row";
    // Show what was actually answered, so the review does not need a trip to the trace table.
    const trace = state.traceLog.find((item) => item.id === review.id);
    const answered = trace?.answer ? `<small class="review-answer">${escapeHtml(review.abstained ? "Abstained: " : "Answered: ")}${escapeHtml(trace.answer.slice(0, 260))}${trace.answer.length > 260 ? "…" : ""}</small>` : "";
    row.innerHTML = `<div><b>${escapeHtml(review.question)}</b><small>${escapeHtml(review.profile)} · ${review.abstained ? "abstained" : `match ${escapeHtml(review.confidence)}`} · ${dateFormat.format(new Date(review.createdAt))}</small>${answered}</div><div class="review-actions"><button class="primary-button compact" data-review-action="approve" data-review-id="${escapeHtml(review.id)}">Looks right</button><button class="secondary-button compact" data-review-action="golden" data-review-id="${escapeHtml(review.id)}">Add to eval</button><button class="secondary-button compact" data-review-action="dismiss" data-review-id="${escapeHtml(review.id)}">Dismiss</button></div>`;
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
    // Enough to review the answer later without re-asking: its text and the passages behind it.
    answer: String(answer.text || "").slice(0, 600),
    evidence: (answer.evidence || []).slice(0, 4).map((item) => ({ sourceName: String(item.sourceName || "").slice(0, 160), text: String(item.passage || item.sentence || "").replace(/\s+/g, " ").trim().slice(0, 320) })),
    generation: String(answer.trace?.generation?.model || answer.trace?.generation?.mode || "").slice(0, 80),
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

// Splitting megabytes of text on every render is wasteful; count once per distinct text.
const sentenceCountCache = new Map();
function countSentences(text) {
  const value = String(text || "");
  if (!value) return 0;
  const key = `${value.length}:${value.slice(0, 64)}:${value.slice(-64)}`;
  if (!sentenceCountCache.has(key)) {
    if (sentenceCountCache.size > 200) sentenceCountCache.clear();
    sentenceCountCache.set(key, localSentences(value).length);
  }
  return sentenceCountCache.get(key);
}

const formatLatency = (ms) => Number.isFinite(ms) ? `${Math.max(ms / 1000, 0.1).toFixed(1)}s` : "—";
const formatPercent = (value) => value === null || value === undefined ? "—" : `${value}%`;

// The profile panel shows what this workspace measured under the selected
// profile, never preset figures.
function renderProfileMetrics() {
  const ring = $("#profile-ring");
  if (!ring) return;
  const metrics = traceMetrics(state.traceLog.filter((trace) => trace.profile === state.profile));
  const setText = (selector, value) => { const element = $(selector); if (element) element.textContent = value; };
  setText("#profile-score", formatPercent(metrics.answeredRate));
  ring.style.setProperty("--ring", `${metrics.answeredRate || 0}%`);
  ring.setAttribute("aria-label", metrics.questions ? `${metrics.answeredRate}% of ${metrics.questions} questions answered with this profile` : "No questions asked with this profile yet");
  setText("#profile-questions", String(metrics.questions));
  setText("#profile-abstained", metrics.questions ? String(metrics.abstained) : "—");
  setText("#profile-latency", formatLatency(metrics.medianLatencyMs));
}

// The hero card mirrors the latest real answer, or invites the first question.
function renderHeroCard() {
  if (!$("#hero-card")) return;
  const setText = (selector, value) => { const element = $(selector); if (element) element.textContent = value; };
  const sources = state.sources;
  const latest = state.traceLog[0];
  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
  setText("#hero-card-name", activeBotName());
  if (latest) {
    setText("#hero-card-status", latest.abstained ? "Abstained" : "Answered");
    setText("#hero-card-question", latest.question);
    setText("#hero-card-sources", latest.abstained ? "No evidence used" : `${plural(latest.sources.length, "source")} used`);
    setText("#hero-card-confidence", latest.abstained ? "not enough evidence" : `${latest.confidence} confidence`);
    setText("#hero-chip-one", `${latest.profile} profile`);
    setText("#hero-chip-two", Number.isFinite(latest.latencyMs) ? `answered in ${formatLatency(latest.latencyMs)}` : "latest question");
  } else {
    setText("#hero-card-status", sources.length ? "Ready" : "Empty");
    setText("#hero-card-question", sources.length ? (suggestedQuestions(sources, 1)[0] || "Ask your first question.") : "Add a source, then ask your first question.");
    setText("#hero-card-sources", sources.length ? `${plural(sources.length, "source")} ready` : "No sources yet");
    setText("#hero-card-confidence", "No answers yet");
    setText("#hero-chip-one", "answers only from your sources");
    setText("#hero-chip-two", "abstains when evidence is thin");
  }
  $("#hero-card").classList.toggle("abstained", Boolean(latest?.abstained));
}

// The trace table, narrowed by the search box and status filter above it.
function renderTraceRows() {
  const rows = $("#trace-rows");
  if (!rows) return;
  const query = ($("#trace-search")?.value || "").trim().toLowerCase();
  const status = $("#trace-status")?.value || "";
  const matches = state.traceLog.filter((trace) => {
    if (status && (status === "abstained") !== Boolean(trace.abstained)) return false;
    return !query || `${trace.question} ${(trace.sources || []).join(" ")}`.toLowerCase().includes(query);
  });
  const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  if (!state.traceLog.length) {
    rows.innerHTML = `<div class="empty-state" role="row"><span role="cell">No traces yet. Every question you ask in the chat is recorded here with its confidence, latency and sources.</span></div>`;
    return;
  }
  if (!matches.length) {
    rows.innerHTML = `<div class="empty-state" role="row"><span role="cell">No traces match this filter.</span></div>`;
    return;
  }
  rows.innerHTML = matches.map((trace) => {
    const confidence = Number.parseInt(trace.confidence, 10) || 0;
    const sources = (trace.sources || []).length ? trace.sources.map(escapeHtml).join(", ") : "no source used";
    const detail = trace.answer
      ? `<div class="trace-detail" role="row" hidden><div role="cell"><b>Answer${trace.generation ? ` · ${escapeHtml(trace.generation)}` : ""}</b><p>${escapeHtml(trace.answer)}</p>${(trace.evidence || []).length ? `<b>Evidence</b><ul>${trace.evidence.map((item) => `<li><span>${escapeHtml(item.sourceName)}</span>${escapeHtml(item.text)}</li>`).join("")}</ul>` : ""}<small>Trace ${escapeHtml(trace.id)}</small></div></div>`
      : "";
    return `<div class="trace-row" role="row"><span role="cell">${trace.answer ? `<button type="button" class="trace-toggle" data-trace-toggle aria-expanded="false">${escapeHtml(trace.question)}</button>` : `<b>${escapeHtml(trace.question)}</b>`}<small>${escapeHtml(dateFormat.format(new Date(trace.at)))} · ${escapeHtml(trace.mode)} · ${sources}</small></span><span class="table-pill" role="cell">${escapeHtml(trace.profile)}</span><span role="cell"><b class="${trace.abstained ? "warning" : confidence >= 70 ? "good" : "warning"}">${trace.abstained ? "—" : escapeHtml(trace.confidence)}</b></span><span role="cell">${formatLatency(trace.latencyMs)}</span><span role="cell"><span class="badge ${trace.abstained ? "warning" : "success"}">${trace.abstained ? "Abstained" : "Grounded"}</span></span><span role="cell"><button type="button" class="text-button" data-ask-again="${escapeHtml(trace.question)}">Ask again →</button></span></div>${detail}`;
  }).join("");
}

// Every number on Overview, Chatbots, Evaluations and Traces comes from this
// workspace's real sources and questions.
function renderLiveData() {
  const metrics = traceMetrics();
  const sources = state.sources;
  state.sourceCount = sources.length;
  const words = sources.reduce((sum, source) => sum + countWords(source.content), 0);
  const sentences = sources.reduce((sum, source) => sum + countSentences(source.content), 0);
  const sourceCount = $("#source-count");
  if (sourceCount) sourceCount.textContent = String(sources.length);
  const sourceSummary = $(".source-panel .panel-header p");
  if (sourceSummary) sourceSummary.textContent = sources.length ? `What the assistant can answer from · ${words.toLocaleString()} words in total.` : "What the assistant can answer from.";

  const list = $("#source-list");
  if (list) {
    $(".empty-state", list)?.remove();
    if (!sources.length) list.insertAdjacentHTML("beforeend", `<div class="empty-state">No sources yet. Drop a file above to start building your knowledge base.</div>`);
  }
  const progress = $("#ingestion-progress");
  if (progress) {
    const indexed = sources.filter((source) => source.status !== "Processing" && source.status !== "Stored").length;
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
      ? sources.slice(0, 4).map((source) => `<div class="activity-item"><div class="source-icon ${escapeHtml(String(source.type || "TXT").toLowerCase())}">${escapeHtml(source.type || "TXT")}</div><div class="activity-main"><b>${escapeHtml(source.name)}</b><small>${escapeHtml(source.detail || "")}</small></div><span class="badge ${source.status === "Processing" || source.status === "Stored" ? "warning" : "success"}">${escapeHtml(source.status || "Indexed")}</span></div>`).join("")
      : `<div class="get-started"><b>Start in three steps</b><ol><li><span>1</span><div><b>Add something to answer from</b><div class="get-started-actions"><button type="button" class="primary-button compact" data-quick="upload">Upload a file</button><button type="button" class="secondary-button compact" data-quick="paste">Paste text</button><button type="button" class="secondary-button compact" data-quick="sample">Load the sample handbook</button></div></div></li><li><span>2</span><div><b>Ask a question</b><small>The assistant answers only from your sources, or says it cannot.</small></div></li><li><span>3</span><div><b>Check the trace</b><small>See which passages were used and how confident the answer is.</small></div></li></ol></div>`;
  }

  const defaultMeta = $("#default-bot-meta");
  if (defaultMeta) defaultMeta.innerHTML = `<span>${sources.length} source${sources.length === 1 ? "" : "s"}</span><span>${escapeHtml(state.profile)} retrieval</span><span>${metrics.questions} question${metrics.questions === 1 ? "" : "s"} asked</span>`;
  const botCount = $(".nav-item[data-route='chatbots'] em");
  if (botCount) botCount.textContent = String(1 + state.bots.length);

  renderTraceRows();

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
  setText("#eval-expect-abstain", String(state.goldenCases.filter((item) => item.expectAbstain).length));
  renderProfileMetrics();
  renderHeroCard();
  renderRecentQuestions();
}

// The last few questions on Overview, so the page opens on what the assistant has been asked.
function renderRecentQuestions() {
  const list = $("#recent-questions");
  if (!list) return;
  const panel = list.closest(".panel");
  if (panel) panel.hidden = !state.traceLog.length;
  list.innerHTML = state.traceLog.slice(0, 5).map((trace) => `<button type="button" class="recent-row" data-ask-again="${escapeHtml(trace.question)}"><span><b>${escapeHtml(trace.question)}</b><small>${escapeHtml((trace.sources || []).join(", ") || "no source used")} · ${formatLatency(trace.latencyMs)}</small></span><span class="badge ${trace.abstained ? "warning" : "success"}">${trace.abstained ? "Abstained" : "Grounded"}</span></button>`).join("");
}

// Re-run the golden questions against the local retriever and check each still
// answers from the expected source (or still abstains, for unanswerable ones).
// Answers a golden question the way the chat would: through the server when it
// is enabled and reachable, otherwise in the browser. No chat history is sent.
async function answerForEvaluation(question) {
  if (state.settings.serverRetrieval !== false && navigator.onLine !== false) {
    try {
      const remote = await requestServerAnswer(question, `eval-${Date.now().toString(36)}`, 28000, state.sources.filter((source) => !source.paused), []);
      return { ...remote, via: "server" };
    } catch {
      // fall through to the browser
    }
  }
  return { ...answerFor(question, state.sources.filter((source) => !source.paused)), via: "browser" };
}

let evaluationRunning = false;
async function runEvaluation() {
  if (evaluationRunning) return;
  if (!state.goldenCases.length) {
    showToast("No golden questions yet · add one below or use “Add to eval” in the review queue");
    return;
  }
  evaluationRunning = true;
  const buttons = $$('[data-action="run-evaluation"]');
  buttons.forEach((button) => { button.disabled = true; });
  const cases = state.goldenCases.slice(0, 40);
  // The server allows 20 questions a minute; pace longer runs so they are not cut off.
  const minimumGapMs = cases.length > 15 ? 3300 : 0;
  let viaServer = 0;
  try {
    for (const [index, item] of cases.entries()) {
      buttons.forEach((button) => { button.textContent = `Running ${index + 1} of ${cases.length}…`; });
      const started = Date.now();
      const answer = await answerForEvaluation(item.question);
      if (answer.via === "server") viaServer += 1;
      const sources = (answer.evidence || []).map((evidence) => evidence.sourceName);
      // A question the sources cannot answer passes when the assistant still abstains.
      item.lastPassed = item.expectAbstain
        ? Boolean(answer.abstained)
        : !answer.abstained && (!item.expectedSource || sources.includes(item.expectedSource));
      item.lastAnswer = String(answer.text || "").slice(0, 240);
      item.lastVia = answer.via;
      renderEvaluationSet();
      const wait = minimumGapMs - (Date.now() - started);
      if (wait > 0 && index < cases.length - 1) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    const passed = cases.filter((item) => item.lastPassed).length;
    state.lastEvaluation = { at: new Date().toISOString(), total: cases.length, passed, via: viaServer === cases.length ? "server" : viaServer ? "mixed" : "browser" };
    saveState();
    renderLiveData();
    renderEvaluationSet();
    showToast(`Evaluation finished · ${passed}/${cases.length} passed · ${viaServer === cases.length ? "run on the server" : viaServer ? "partly run in this browser" : "run in this browser"}`);
  } finally {
    evaluationRunning = false;
    buttons.forEach((button) => { button.disabled = false; button.textContent = "Run golden questions →"; });
  }
}

function renderEvaluationSet() {
  const count = state.goldenCases.length;
  const target = $(".eval-set > div:first-child b");
  if (target) target.textContent = String(count);
  const list = $("#golden-list");
  if (!list) return;
  list.innerHTML = state.goldenCases.slice(0, 50).map((item, index) => {
    const expectation = item.expectAbstain ? "should abstain" : item.expectedSource ? `should answer from ${escapeHtml(item.expectedSource)}` : "should answer";
    const result = item.lastPassed === true ? `<span class="badge success">Passed</span>` : item.lastPassed === false ? `<span class="badge warning">Failed</span>` : `<span class="badge">Not run</span>`;
    const last = item.lastAnswer ? `<small class="golden-answer">${item.lastVia === "server" ? "Server" : "Browser"} answered: ${escapeHtml(item.lastAnswer)}</small>` : "";
    return `<div class="golden-row"><div><b>${escapeHtml(item.question)}</b><small>${expectation}</small>${last}</div>${result}<button type="button" class="source-delete" data-golden-remove="${index}" aria-label="Remove this golden question">×</button></div>`;
  }).join("");
  const hint = $("#eval-hint");
  if (hint) hint.hidden = count > 0;
}
