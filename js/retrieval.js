// Mirrors wordTokens() in api/retrieve.js: words in any script, with Chinese,
// Japanese and Korean runs indexed as overlapping character pairs.
const localCjkChar = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const localCjkRuns = /([\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+)/;
const localCjkStopPattern = /什么|怎么办|怎么|怎样|如何|多少|哪些|哪个|哪里|是否|可以|能否|请问|我们|你们|他们|有没有|没有|一个|这个|那个|[的了是吗呢有在和与及或谁哪何]/;

function localWordTokens(text, forQuery = false) {
  const tokens = [];
  for (const piece of String(text || "").toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!piece) continue;
    for (const run of piece.split(localCjkRuns)) {
      if (!run) continue;
      if (!localCjkChar.test(run)) {
        tokens.push(run);
        continue;
      }
      // A question drops its function words first ("年假有多少天" -> 年假, 天).
      const segments = forQuery ? run.split(localCjkStopPattern).filter(Boolean) : [run];
      for (const segment of segments) {
        if (segment.length === 1) tokens.push(segment);
        else for (let index = 0; index < segment.length - 1; index += 1) tokens.push(segment.slice(index, index + 2));
      }
    }
  }
  return tokens;
}

const localIsQueryTerm = (term) => localCjkChar.test(term) || (term.length > 2 && !localStopWords.has(term));

// Mirrors wordRoot() in api/retrieve.js. Second stage of stemming: fold the endings that made "submit"/"submitted",
// "approve"/"approval" and "encrypt"/"encryption" miss each other. Applied to
// both questions and sources, so it only has to be consistent, not linguistic.
function localWordRoot(stem) {
  let root = stem;
  if (root.length > 7 && root.endsWith("ment")) root = root.slice(0, -4);
  if (root.length > 6 && root.endsWith("ion")) root = root.slice(0, -3);
  if (root.length > 6 && /[vs]al$/.test(root)) root = root.slice(0, -2);
  if (root.length > 4 && root.endsWith("ie")) root = `${root.slice(0, -2)}y`;
  if (root.length > 4 && root.endsWith("e")) root = root.slice(0, -1);
  if (root.length > 4 && /([b-df-hj-np-tv-z])\1$/.test(root)) root = root.slice(0, -1);
  return root;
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
  if (irregular[term]) return localWordRoot(irregular[term]);
  if (term.endsWith("ing") && term.length > 5) return localWordRoot(term.slice(0, -3));
  if (term.endsWith("ed") && term.length > 4) return localWordRoot(term.slice(0, -2));
  if (term.endsWith("ly") && term.length > 4) return localWordRoot(term.slice(0, -2));
  return localWordRoot(term.endsWith("s") && !term.endsWith("ss") ? term.slice(0, -1) : term);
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
// The table above is written with plain words; terms arrive stemmed, so index it by stem.
const localConceptsByStem = Object.fromEntries(Object.entries(localConceptVariants).map(([word, variants]) => [localStem(word), variants]));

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

// Mirrors labelTableRows() in api/retrieve.js. A tab-separated table (how DOCX tables are extracted) starts with a header
// row. A data row alone ("Johor\tPasir Gudang warehouse") does not say what its
// cells mean, and the header row alone answers nothing, so each data row is
// read as "region: Johor; returns warehouse: Pasir Gudang warehouse." and the
// header row is dropped. Labels are lower-cased: they are field names, not names of things. Needs a header plus at least one row of equal width.
function localLabelTableRows(content) {
  const lines = String(content || "").split("\n");
  const cellsOf = (line) => line.includes("\t") ? line.split("\t").map((cell) => cell.trim()) : null;
  const output = [];
  for (let index = 0; index < lines.length;) {
    const header = cellsOf(lines[index]);
    let end = index + 1;
    if (header && header.length > 1 && header.every(Boolean)) {
      while (end < lines.length && cellsOf(lines[end])?.length === header.length) end += 1;
    }
    if (end - index < 2) {
      output.push(lines[index]);
      index += 1;
      continue;
    }
    for (let row = index + 1; row < end; row += 1) {
      const pairs = cellsOf(lines[row]).map((cell, column) => cell ? `${header[column].toLowerCase()}: ${cell}` : "").filter(Boolean);
      if (pairs.length) output.push(`${pairs.join("; ")}.`);
    }
    index = end;
  }
  return output.join("\n");
}

// Mirrors csvAsTable() in api/retrieve.js. A CSV file is a table too: when every line has the same number of commas
// (and there are at least a header and two rows), read it as one.
function localCsvAsTable(content) {
  const lines = String(content || "").split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length < 3 || lines.some((line) => line.includes("\t"))) return content;
  const commas = (line) => line.split(",").length - 1;
  const width = commas(lines[0]);
  if (width < 1 || /[.!?。]$/.test(lines[0]) || lines.some((line) => commas(line) !== width)) return content;
  return lines.map((line) => line.split(",").map((cell) => cell.trim().replace(/^"(.*)"$/, "$1")).join("\t")).join("\n");
}

// Mirrors sentencesFor() in api/retrieve.js: headings label sections and are
// never evidence, and sections that instruct the assistant are skipped.
function localSentences(content) {
  const instructionHeading = /^(response|answer|answering|assistant|bot|chatbot)\s+(policy|policies|instructions|rules|guidelines)$/i;
  const sentences = [];
  // Parallel to `sentences`: the section heading each one sits under (see sentencesFor() on the server).
  sentences.headings = [];
  let currentHeading = "";
  let inInstructionSection = false;
  localLabelTableRows(localCsvAsTable(content)).split(/\n+/).forEach((rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    const isBullet = /^[-•]/.test(line);
    // A delimited record (tab-separated table row, "| a | b |" row, CSV row) is data, never a heading.
    const isDelimitedRow = /\t|^\||,\S/.test(line);
    const isHeading = /^#{1,6}\s/.test(line) || (!isDelimitedRow && !/[.!?:;。！？：；]$/.test(line) && !/\d/.test(line) && (localCjkChar.test(line) ? line.length <= 14 : line.split(/\s+/).length <= 6));
    if (!isBullet && isHeading) {
      currentHeading = line.replace(/^#+\s*/, "").replace(/[*_`#]+/g, "").trim();
      inInstructionSection = instructionHeading.test(currentHeading);
      return;
    }
    if (inInstructionSection) return;
    line.replace(/^[-•]\s*/, "").split(/(?<=[.!?])\s+|(?<=[。！？])/).map((sentence) => sentence.trim()).filter(Boolean).forEach((sentence) => {
      sentences.push(sentence);
      sentences.headings.push(currentHeading);
    });
  });
  return sentences;
}

// Overview questions ("who is Alex") may be answered from any sentence about the subject.
const localGenericQuestionTerms = new Set(["use", "mean", "know", "say", "describe", "explain", "allow", "permit"].map(localStem));
const localDocumentWords = new Set(["summarize", "summarise", "summary", "overview", "rule", "policy", "guideline", "section", "part", "detail", "information", "info", "say", "tell", "about", "document", "handbook", "manual", "describe", "explain", "cover", "list"].map(localStem));
const localSynthesisIntent = /\b(who is|tell me about|background|experience|career|current|now|today|job|working|role|position|what did .* (build|do|achieve)|what .* (build|achieve)|what roles|what technologies|how did)\b/i;

function findTextEvidenceList(question, sources = state.sources) {
  const terms = localWordTokens(question, true).filter(localIsQueryTerm).map(localStem);
  const entityTerms = localQuestionEntities(question, sources);
  if (!terms.length) return [];
  // Mirrors api/retrieve.js: for a specific question, a sentence that only
  // shares the subject's name with it is not evidence.
  const entityStems = new Set(entityTerms.map(localStem));
  const contentTerms = terms.filter((term) => !entityStems.has(term) && !localGenericQuestionTerms.has(term));
  const requireContentMatch = !localSynthesisIntent.test(question) && contentTerms.length > 0 && entityStems.size > 0;
  const matches = [];
  sources.forEach((source) => {
    if (!source.content) return;
    const sourceSentences = localSentences(source.content);
    const sourceNameTokens = new Set(localWordTokens(source.name || "").map(localStem));
    // Mirrors the section match in api/retrieve.js: a question whose topic is a heading is answered by that section.
    const topicTerms = terms.filter((term) => !localDocumentWords.has(term) && !sourceNameTokens.has(term));
    sourceSentences.forEach((sentence, position) => {
      const normalized = sentence.toLowerCase();
      // A term found only in the section heading counts at a discount (mirrors the server).
      const headingTokens = new Set(localWordTokens(sourceSentences.headings[position] || "").map(localStem));
      const matchesHeading = (term) => headingTokens.size > 0 && [term, ...(localConceptsByStem[term] || []).map(localStem)].some((variant) => headingTokens.has(variant));
      const normalizedStems = localWordTokens(normalized).map(localStem);
      const normalizedTokens = new Set(normalizedStems);
      // A lone CJK character left over from a question ("天") is matched in the text itself.
      const matchesTerm = (term) => [term, ...(localConceptsByStem[term] || []).map(localStem)].some((variant) => normalizedTokens.has(variant))
        || (term.length === 1 && localCjkChar.test(term) && normalized.includes(term));
      const sectionMatch = headingTokens.size > 0 && topicTerms.length > 0 && topicTerms.every(matchesHeading);
      if (sectionMatch) {
        matches.push({ score: 10 - position / 1000, sentence, source, section: true });
        return;
      }
      if (requireContentMatch && !contentTerms.some(matchesTerm)) return;
      const totalScore = terms.reduce((total, term) => {
        return total + (matchesTerm(term) ? 1 : matchesHeading(term) ? 0.6 : 0);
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
    .slice(0, 4);
}

function findTextEvidence(question, sources = state.sources) {
  return findTextEvidenceList(question, sources)[0] || null;
}

function dedupeLocalEvidence(items) {
  const selected = [];
  items.forEach((item) => {
    const tokens = new Set(localWordTokens(item.sentence).map(localStem));
    const duplicate = selected.some((existing) => {
      const existingTokens = new Set(localWordTokens(existing.sentence).map(localStem));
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
    const wantsSynthesis = localSynthesisIntent.test(question);
    const requestedEntities = localQuestionEntities(question, sources);
    const scopedMatches = requestedEntities.length
      ? matches.filter((item) => requestedEntities.some((entity) => localMentions(entity, item.sentence) || localMentions(entity, item.source.name)))
      : matches;
    // A section question (see findTextEvidenceList) is answered with the section's sentences, in order.
    const sectionMatches = matches.filter((item) => item.section);
    const answerEvidence = dedupeLocalEvidence(
      evidence.section ? sectionMatches.slice(0, 4) : wantsSynthesis ? (scopedMatches.length ? scopedMatches : matches).slice(0, 3) : [evidence]
    );
    const answerText = answerEvidence.length > 1
      ? `${/[\u4e00-\u9fff]/.test(question) ? "要点：" : "Key findings: "}${answerEvidence.map((item) => item.sentence.trim()).join(" • ")}`
      : `${/[\u4e00-\u9fff]/.test(question) ? "根据已连接的资料：" : "Based on the connected workspace: "}${evidence.sentence.trim()}`;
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
        queryTerms: localWordTokens(normalized, true).filter(localIsQueryTerm).map(localStem),
        checkpoints: ["query.received", "sources.scoped", "evidence.retrieved", "policy.checked", "answer.ready"],
        vector: { used: false, model: "local lexical fallback", topScore: 0 },
        ranking: "local-tf-idf+concept+entity"
      }
    };
  }
  return {
    text: /[\u4e00-\u9fff]/.test(question) ? "现有资料中没有足够的依据来回答这个问题。" : "I do not have enough high-confidence evidence to answer that reliably under the selected retrieval profile.",
    confidence: "58%",
    sources: "0 sources",
    chunks: "3 chunks",
    abstained: true
  };
}

function activeBotName() {
  return state.bots.find((bot) => bot.id === state.activeBotId)?.name || "Knowledge Assistant";
}

// "10:42" today, "Dec 8, 10:42" on other days; empty for messages saved before timestamps existed.
function formatMessageTime(at) {
  const date = new Date(at);
  if (!at || Number.isNaN(date.getTime())) return "";
  const sameDay = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(undefined, sameDay ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

// `details` (bot answers only): { at, sources, question, traceId, confidence }.
function renderMessage(role, text, meta = "", details = {}) {
  const messages = $("#chat-messages");
  const message = document.createElement("div");
  message.className = `message ${role === "user" ? "user-message" : "bot-message"}`;
  const time = formatMessageTime(details.at);
  const label = role === "user" ? time : [meta === "just now" ? "" : meta, time].filter(Boolean).join(" · ");
  message.innerHTML = `<div class="message-avatar" aria-hidden="true">${role === "user" ? "Y" : "✦"}</div><div class="message-content"><div class="message-name">${role === "user" ? "You" : escapeHtml(activeBotName())} <small>${escapeHtml(label)}</small></div><p>${role === "bot" ? renderRichText(text) : escapeHtml(text)}</p></div>`;
  if (role === "bot") {
    const content = $(".message-content", message);
    const sources = (details.sources || []).filter(Boolean);
    if (sources.length) {
      const list = document.createElement("div");
      list.className = "message-sources";
      list.innerHTML = `<span>From</span>${sources.map((name) => `<button type="button" data-message-source="${escapeHtml(name)}" title="View this source">${escapeHtml(name)}</button>`).join("")}`;
      content.appendChild(list);
    }
    const actions = document.createElement("div");
    actions.className = "message-actions";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "text-button copy-answer";
    copy.dataset.copyMessage = text;
    copy.textContent = "Copy answer";
    actions.appendChild(copy);
    if (details.question) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "text-button copy-answer";
      retry.dataset.retryQuestion = details.question;
      retry.textContent = "Ask again";
      const flag = document.createElement("button");
      flag.type = "button";
      flag.className = "text-button copy-answer";
      flag.dataset.flagQuestion = details.question;
      flag.dataset.flagTrace = details.traceId || "";
      flag.dataset.flagConfidence = details.confidence || "";
      flag.dataset.flagAbstained = meta === "abstained" ? "true" : "";
      flag.textContent = "Flag for review";
      actions.append(retry, flag);
    }
    content.appendChild(actions);
  }
  messages.appendChild(message);
  messages.scrollTop = messages.scrollHeight;
}

function renderMessages() {
  state.messages.forEach((message) => renderMessage(message.role, message.text, message.meta, message));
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
    empty.innerHTML = "<div><b>No evidence used</b><small>Nothing in the sources matched this question strongly enough.</small></div>";
    evidenceSection.insertBefore(empty, action || null);
    return;
  }
  evidence.forEach((item) => {
    const source = state.sources.find((candidate) => candidate.name === item.sourceName);
    const type = String(source?.type || "TXT").slice(0, 4).toLowerCase();
    const shown = String(item.passage || item.sentence || "").replace(/\s+/g, " ").trim();
    const excerpt = shown.slice(0, 260);
    const row = document.createElement("div");
    row.className = "evidence-item";
    if (source) {
      row.classList.add("clickable");
      row.tabIndex = 0;
      row.setAttribute("role", "button");
      row.setAttribute("aria-label", `Open ${item.sourceName} at this passage`);
      const open = () => openSourceViewer(source.id, String(item.sentence || "").replace(/\s+/g, " ").trim().slice(0, 60));
      row.addEventListener("click", open);
      row.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } });
    }
    row.innerHTML = `<div class="source-icon ${escapeHtml(type)}">${escapeHtml(type.toUpperCase())}</div><div><b>${escapeHtml(item.sourceName)}</b><small>${escapeHtml(excerpt)}${shown.length > 260 ? "…" : ""}</small></div>`;
    evidenceSection.insertBefore(row, action || null);
  });
}

function updateTrace(answer) {
  // An abstention has no answer to be confident in.
  $("#trace-confidence").textContent = answer.abstained ? "—" : answer.confidence;
  $(".confidence-bar span").style.width = answer.abstained ? "0%" : answer.confidence;
  const latency = Number.isFinite(answer.latencyMs)
    ? `${Math.max(answer.latencyMs / 1000, 0.1).toFixed(1)}s`
    : "<10ms";
  $(".trace-stats").innerHTML = `<span>${answer.chunks}</span><span>${answer.sources}</span><span>${latency}</span>`;
  const timelineDetails = $$(".timeline-item small");
  const generationMode = answer.trace?.generation?.mode || "retrieval only";
  const generationLabel = { "deterministic-fallback": "no model (quoted from evidence)", "retrieval only": "no model (quoted from evidence)", skipped: "not run (nothing to answer from)" }[generationMode] || generationMode;
  const timings = answer.trace?.timings;
  const ms = (value) => (value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${Math.round(value)}ms`);
  const timingLabel = timings ? ` · prepare ${ms(timings.prepareMs)}, rank ${ms(timings.rankMs)}${timings.generateMs ? `, model ${ms(timings.generateMs)}` : ""}` : "";
  if (timelineDetails[0]) timelineDetails[0].textContent = `Retrieval: ${answer.retrievalMode || "local"} · Generation: ${generationLabel}${timingLabel}`;
  $(".trace-card")?.classList.toggle("abstained", Boolean(answer.abstained));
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
      ? `Ranked by term, concept and entity match${vectorStatus}`
      : retrievalTrace.generation?.verdict === "answered-from-weak-retrieval"
        ? `${retainedEvidence} passage${retainedEvidence === 1 ? "" : "s"} given to the model · none strong enough to quote on its own${vectorStatus}`
        : `${retainedEvidence} evidence item${retainedEvidence === 1 ? "" : "s"} · top score ${retrievalTrace.topScore || 0}${vectorStatus}`;
  }
  if (timelineDetails[3]) {
    const generation = answer.trace?.generation || {};
    timelineDetails[3].textContent = answer.abstained
      ? "Abstained · the evidence did not answer the question"
      : generation.mode && generation.mode !== "deterministic-fallback" && generation.mode !== "retrieval only"
        ? `Written by ${generation.model || generation.mode} from the evidence below`
        : "Quoted from the best-matching passage (no model used)";
  }
  const badge = $(".trace-heading .badge");
  badge.textContent = answer.abstained ? "Abstained" : "Grounded";
  badge.className = answer.abstained ? "badge warning" : "badge success";
  renderTraceEvidence(answer);
}
