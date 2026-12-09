const {
  DEFAULT_EMBEDDING_MODEL,
  embedBatchWithOpenSource,
  generateWithGptOss,
  hasPromptStructureLeak,
  hasUnsupportedGenderedPronouns,
  rewriteWithoutGenderedPronouns
} = require("../lib/model-provider");
const { guardRequest } = require("../lib/request-guard");

const STOP_WORDS = new Set([
  "about", "after", "again", "also", "and", "are", "because", "been", "before",
  "being", "between", "both", "can", "could", "does", "doing", "did", "done", "down", "each", "good", "bad", "many",
  "for", "from", "further", "had", "has", "have", "having", "how", "into", "its", "tell", "about", "give", "please", "would",
  "itself", "just", "more", "most", "not", "now", "off", "once", "only", "other",
  "our", "ours", "out", "over", "own", "same", "should", "some", "such", "than",
  "that", "the", "their", "theirs", "them", "then", "there", "these", "they",
  "this", "those", "through", "under", "until", "very", "was", "were", "what",
  "when", "where", "which", "while", "who", "will", "with", "would", "you", "your"
]);
// Domain-neutral synonym groups (business / policy knowledge bases).
const GENERIC_CONCEPT_VARIANTS = {
  remote: ["remotely", "wfh", "telework"],
  refund: ["return", "reimburse", "reimbursement"],
  secure: ["security", "securely", "protect"],
  encryption: ["encrypt", "encrypted", "tls", "aes"],
  cost: ["price", "pricing", "charge", "fee"],
  customer: ["client", "account", "user"],
  support: ["help", "ticket", "service"],
  onboarding: ["setup", "getting-started", "introduction"],
  renewal: ["renew", "subscription", "anniversary"],
  policy: ["rule", "guideline", "standard"]
};
// Extra groups that help résumé / profile-style sources (people, roles, careers).
const PROFILE_CONCEPT_VARIANTS = {
  role: ["position", "job", "title"],
  company: ["employer", "organization"],
  degree: ["education", "university", "bachelor", "economics"],
  study: ["education", "university", "bachelor", "degree", "school"],
  technology: ["technologies", "tool", "tools", "platform", "stack"],
  use: ["used", "using", "utilized", "applied"],
  build: ["built", "founded", "created", "developed"],
  work: ["working", "job", "role", "position"],
  experience: ["career", "work"],
  skill: ["capability", "programming", "scripting"],
  summarize: ["summary", "overview", "career", "experience"],
  achieve: ["achieved", "outcome", "result", "impact"]
};
const CONCEPT_VARIANTS = { ...GENERIC_CONCEPT_VARIANTS, ...PROFILE_CONCEPT_VARIANTS };
const HEADING_MATCH_WEIGHT = 0.6;
// Words that refer to a document or a part of it rather than to a topic. With these and the
// source's own name set aside, what is left of "Summarize the security rules" is "security".
const DOCUMENT_WORD_LIST = ["summarize", "summarise", "summary", "overview", "rule", "policy", "guideline", "section", "part", "detail", "information", "info", "say", "tell", "about", "document", "handbook", "manual", "describe", "explain", "cover", "list"];
// Words that ask "what about X" without naming a property of X.
const GENERIC_QUESTION_WORD_LIST = ["use", "mean", "know", "say", "describe", "explain", "allow", "permit"];
const CONCEPT_LOOKUP = Object.entries(CONCEPT_VARIANTS).reduce((lookup, [canonical, variants]) => {
  if (!lookup[stemToken(canonical)]) lookup[stemToken(canonical)] = canonical;
  variants.forEach((variant) => {
    const key = stemToken(variant);
    if (!lookup[key]) lookup[key] = canonical;
  });
  return lookup;
}, {});

function canonicalConcept(term) {
  return CONCEPT_LOOKUP[term] || term;
}

// The stemmed form to look for in text: the concept's canonical word when the term
// belongs to a concept, otherwise the term itself (which is already a stem).
function conceptStem(term) {
  return CONCEPT_LOOKUP[term] ? stemToken(CONCEPT_LOOKUP[term]) : term;
}

// Words in any script. Chinese, Japanese and Korean have no spaces between
// words, so a run of those characters is indexed as overlapping character
// pairs ("退货政策" -> 退货, 货政, 政策), the usual dictionary-free approach.
const CJK_CHAR = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const CJK_RUNS = /([\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+)/;
const CJK_STOP_PATTERN = /什么|怎么办|怎么|怎样|如何|多少|哪些|哪个|哪里|是否|可以|能否|请问|我们|你们|他们|有没有|没有|一个|这个|那个|[的了是吗呢有在和与及或谁哪何]/;

function wordTokens(text, forQuery = false) {
  const tokens = [];
  for (const piece of String(text || "").toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!piece) continue;
    for (const run of piece.split(CJK_RUNS)) {
      if (!run) continue;
      if (!CJK_CHAR.test(run)) {
        tokens.push(run);
        continue;
      }
      // A question drops its function words first ("年假有多少天" -> 年假, 天).
      const segments = forQuery ? run.split(CJK_STOP_PATTERN).filter(Boolean) : [run];
      for (const segment of segments) {
        if (segment.length === 1) tokens.push(segment);
        else for (let index = 0; index < segment.length - 1; index += 1) tokens.push(segment.slice(index, index + 2));
      }
    }
  }
  return tokens;
}

function termsFor(question) {
  return [...new Set(
    wordTokens(question, true)
      .filter((term) => CJK_CHAR.test(term) || (term.length > 2 && !STOP_WORDS.has(term)))
      .map(stemToken)
  )];
}

// Second stage of stemming: fold the endings that made "submit"/"submitted",
// "approve"/"approval" and "encrypt"/"encryption" miss each other. Applied to
// both questions and sources, so it only has to be consistent, not linguistic.
function wordRoot(stem) {
  let root = stem;
  if (root.length > 7 && root.endsWith("ment")) root = root.slice(0, -4);
  if (root.length > 6 && root.endsWith("ion")) root = root.slice(0, -3);
  if (root.length > 6 && /[vs]al$/.test(root)) root = root.slice(0, -2);
  if (root.length > 4 && root.endsWith("ie")) root = `${root.slice(0, -2)}y`;
  if (root.length > 4 && root.endsWith("e")) root = root.slice(0, -1);
  if (root.length > 4 && /([b-df-hj-np-tv-z])\1$/.test(root)) root = root.slice(0, -1);
  return root;
}

function stemToken(token) {
  if (token.endsWith("ingly")) return wordRoot(token.slice(0, -5));
  if (token.endsWith("ing") && token.length > 5) return wordRoot(token.slice(0, -3));
  if (token.endsWith("edly")) return wordRoot(token.slice(0, -4));
  if (token.endsWith("ed") && token.length > 4) return wordRoot(token.slice(0, -2));
  if (token.endsWith("ly") && token.length > 4) return wordRoot(token.slice(0, -2));
  if (token.endsWith("s") && !token.endsWith("ss") && token.length > 3) return wordRoot(token.slice(0, -1));
  return wordRoot(token);
}

// Compared with stemmed query terms, so stemmed the same way.
const DOCUMENT_WORDS = new Set(DOCUMENT_WORD_LIST.map(stemToken));
const GENERIC_QUESTION_TERMS = new Set(GENERIC_QUESTION_WORD_LIST.map(stemToken));

function tokensFor(text) {
  return wordTokens(text).map(stemToken);
}

function countOccurrences(tokens, term) {
  return tokens.reduce((count, token) => count + (token === term ? 1 : 0), 0);
}

function documentFrequencies(sources, terms) {
  const frequencies = new Map(terms.map((term) => [term, 0]));
  sources.forEach((source) => {
    const tokens = new Set(tokensFor(String(source?.content || "")));
    terms.forEach((term) => {
      const canonical = canonicalConcept(term);
      const variants = [conceptStem(term), ...(CONCEPT_VARIANTS[canonical] || []).map(stemToken)];
      if (variants.some((variant) => tokens.has(variant))) frequencies.set(term, frequencies.get(term) + 1);
    });
  });
  return frequencies;
}

function conceptOccurrences(tokens, term) {
  const canonical = canonicalConcept(term);
  const primary = countOccurrences(tokens, conceptStem(term));
  const expanded = (CONCEPT_VARIANTS[canonical] || []).map(stemToken)
    .reduce((count, variant) => count + countOccurrences(tokens, variant), 0);
  return primary + expanded * 0.72;
}

function phraseBonus(question, sentence) {
  const query = question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const normalized = sentence.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (query.length > 8 && normalized.includes(query)) return 5;
  const words = query.split(" ");
  const questionBigrams = words.slice(0, -1).map((word, index) => `${word} ${words[index + 1]}`);
  return questionBigrams.reduce((bonus, bigram) => bonus + (normalized.includes(bigram) ? 1.25 : 0), 0);
}

function redactSensitive(value) {
  let redactions = 0;
  const patterns = [
    [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email redacted]"],
    [/\b(?:\+?\d[\d\s().-]{7,}\d)\b/g, "[phone redacted]"],
    [/\b(?:sk|pk|ghp|github_pat)_[A-Za-z0-9_-]{12,}\b/g, "[secret redacted]"],
    [/\b\d{3}-\d{2}-\d{4}\b/g, "[id redacted]"]
  ];
  let output = String(value || "");
  patterns.forEach(([pattern, replacement]) => {
    output = output.replace(pattern, () => {
      redactions += 1;
      return replacement;
    });
  });
  return { value: output, redactions };
}

function sourceWeight(source) {
  const authorityWeights = { authoritative: 1.18, approved: 1.08, draft: 0.92, deprecated: 0.55 };
  const authority = source?.context?.authority;
  let weight = authorityWeights[authority] || 1;
  const reviewDate = Date.parse(source?.context?.reviewDate || "");
  if (Number.isFinite(reviewDate)) {
    const ageDays = Math.max(0, (Date.now() - reviewDate) / 86400000);
    if (ageDays <= 90) weight *= 1.08;
    else if (ageDays <= 365) weight *= 1;
    else weight *= 0.88;
  } else {
    weight *= 0.94;
  }
  return weight;
}

function cosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length || !left.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += Number(left[index] || 0) * Number(right[index] || 0);
    leftNorm += Number(left[index] || 0) ** 2;
    rightNorm += Number(right[index] || 0) ** 2;
  }
  return leftNorm && rightNorm ? dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm)) : 0;
}

// Named entities (companies, products, schools, people) are learned from the
// corpus instead of being hardcoded: a token is an entity when it is almost
// always written capitalized mid-sentence, and it is discriminative only when it
// appears in a minority of sentences (a subject named everywhere is not).
const CALENDAR_WORDS = new Set([
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "present"
]);

// "National University of Singapore" -> "nus", so an acronym in a question
// finds the spelled-out name in the corpus (and vice versa).
const NAME_PHRASE = /[A-Z][A-Za-z]+(?:\s+(?:(?:of|and|for|the|&)\s+)?[A-Z][A-Za-z]+)+/g;

function collectAcronyms(sentence, aliases, aliasSentences) {
  const seen = new Set();
  for (const phrase of sentence.match(NAME_PHRASE) || []) {
    const words = phrase.split(/\s+/).filter((word) => /^[A-Z]/.test(word));
    if (words.length < 3 || words.length > 6) continue;
    const acronym = words.map((word) => word[0]).join("").toLowerCase();
    if (!aliases.has(acronym)) aliases.set(acronym, new Set());
    aliases.get(acronym).add(phrase.toLowerCase());
    if (!seen.has(acronym)) {
      aliasSentences.set(acronym, (aliasSentences.get(acronym) || 0) + 1);
      seen.add(acronym);
    }
  }
}

function corpusEntities(sources) {
  const stats = new Map();
  const aliases = new Map();
  const aliasSentences = new Map();
  let sentenceCount = 0;
  for (const source of sources) {
    if (!source || typeof source.content !== "string") continue;
    for (const sentence of sentencesFor(source.content)) {
      sentenceCount += 1;
      collectAcronyms(sentence, aliases, aliasSentences);
      const seen = new Set();
      sentence.split(/[^A-Za-z0-9]+/).filter(Boolean).forEach((token, index) => {
        const key = token.toLowerCase();
        if (key.length < 2 || /^\d+$/.test(key) || STOP_WORDS.has(key) || CALENDAR_WORDS.has(key)) return;
        const entry = stats.get(key) || { total: 0, capitalized: 0, sentences: 0 };
        // Sentence-initial capitals say nothing about whether a word is a name.
        if (index > 0) {
          entry.total += 1;
          if (/^[A-Z]/.test(token)) entry.capitalized += 1;
        }
        if (!seen.has(key)) {
          entry.sentences += 1;
          seen.add(key);
        }
        stats.set(key, entry);
      });
    }
  }
  const maxSentences = Math.max(2, sentenceCount * 0.3);
  // Map of entity -> number of sentences mentioning it (its centrality).
  const entities = new Map();
  stats.forEach((entry, key) => {
    if (entry.capitalized && entry.capitalized / entry.total >= 0.8 && entry.sentences <= maxSentences) entities.set(key, entry.sentences);
  });
  aliasSentences.forEach((count, acronym) => {
    if (!STOP_WORDS.has(acronym)) entities.set(acronym, (entities.get(acronym) || 0) + count);
  });
  entities.sentenceCount = sentenceCount;
  entities.aliases = aliases;
  return entities;
}

// When a question names several entities, the rarest one is the real target
// ("what did <person> do at <company>" is about the company).
function focusEntities(entities, knownEntities) {
  if (entities.length < 2) return entities;
  const rarest = Math.min(...entities.map((entity) => knownEntities.get(entity) || Infinity));
  return entities.filter((entity) => (knownEntities.get(entity) || Infinity) <= rarest * 2);
}

function questionEntities(question, entities) {
  return [...new Set(String(question || "").toLowerCase().split(/[^a-z0-9]+/).filter((token) => entities.has(token)))];
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesEntity(entity, value, aliases) {
  const text = String(value || "");
  if (new RegExp(`\\b${escapeRegExp(entity)}\\b`, "i").test(text)) return true;
  const phrases = aliases?.get(entity);
  if (!phrases) return false;
  const lower = text.toLowerCase();
  return [...phrases].some((phrase) => lower.includes(phrase));
}

function entityBonus(entities, sentence, aliases) {
  return entities.reduce((bonus, entity) => bonus + (matchesEntity(entity, sentence, aliases) ? 1.5 : 0), 0);
}

const INSTRUCTION_HEADING = /^(response|answer|answering|assistant|bot|chatbot)\s+(policy|policies|instructions|rules|guidelines)$/i;

// A bare heading: short, no sentence punctuation, no numbers. Headings label
// sections; they are not facts and should never be cited as evidence.
// A delimited record is never a heading, however short: a table row (cells
// separated by tabs, as DOCX tables are extracted, or a "| a | b |" row) or a
// CSV row ("South,Ben Lim,Johor office") is data.
const DELIMITED_ROW = /\t|^\||,\S/;

function isHeading(line) {
  if (/^#{1,6}\s/.test(line)) return true;
  if (DELIMITED_ROW.test(line)) return false;
  // Headings are short and unpunctuated. Text without spaces between words is measured in characters.
  const short = CJK_CHAR.test(line) ? line.length <= 14 : line.split(/\s+/).length <= 6;
  return !/[.!?:;。！？：；]$/.test(line) && !/\d/.test(line) && short;
}

// A tab-separated table (how DOCX tables are extracted) starts with a header
// row. A data row alone ("Johor\tPasir Gudang warehouse") does not say what its
// cells mean, and the header row alone answers nothing, so each data row is
// read as "region: Johor; returns warehouse: Pasir Gudang warehouse." and the
// header row is dropped. Labels are lower-cased: they are field names, not names of things. Needs a header plus at least one row of equal width.
function labelTableRows(content) {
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

// A CSV file is a table too: when every line has the same number of commas
// (and there are at least a header and two rows), read it as one.
function csvAsTable(content) {
  const lines = String(content || "").split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length < 3 || lines.some((line) => line.includes("\t"))) return content;
  const commas = (line) => line.split(",").length - 1;
  const width = commas(lines[0]);
  if (width < 1 || /[.!?。]$/.test(lines[0]) || lines.some((line) => commas(line) !== width)) return content;
  return lines.map((line) => line.split(",").map((cell) => cell.trim().replace(/^"(.*)"$/, "$1")).join("\t")).join("\n");
}

// Returns the sentences of a source. The array also carries `headings`, a
// parallel list with the section heading each sentence sits under ("" if none):
// "Passwords are stored in 1Password." under "Security" is about security even
// though the sentence never says so.
function sentencesFor(content) {
  const sentences = [];
  sentences.headings = [];
  let currentHeading = "";
  let inInstructionSection = false;
  for (const rawLine of labelTableRows(csvAsTable(content)).split(/\n+/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const isBullet = /^\s*[-•]/.test(rawLine);
    if (!isBullet && isHeading(line)) {
      // Sections that instruct the assistant are configuration, not knowledge.
      currentHeading = line.replace(/^#+\s*/, "").replace(/[*_`#]+/g, "").trim();
      inInstructionSection = INSTRUCTION_HEADING.test(currentHeading);
      continue;
    }
    if (inInstructionSection) continue;
    line.replace(/^[-•]\s*/, "").split(/(?<=[.!?])\s+|(?<=[。！？])/)
      .map((sentence) => sentence.trim())
      .filter(Boolean)
      .forEach((sentence) => {
        sentences.push(sentence);
        sentences.headings.push(currentHeading);
      });
  }
  return sentences;
}

function selectAnswerEvidence(pool, { synthesis, report, entities, question, knownEntities = new Map() }) {
  if (!synthesis) return pool.slice(0, 1);
  const scoped = entities.length
    ? pool.filter((item) => entities.some((entity) => matchesEntity(entity, item.sentence, knownEntities.aliases) || matchesEntity(entity, item.sourceName, knownEntities.aliases)))
    : pool;
  const normalizedQuestion = String(question || "").toLowerCase();
  const currentRoleIntent = /\b(current|now|today|present|working as|working in|job|role|position)\b/i.test(normalizedQuestion);
  const buildIntent = /\bwhat did .* (build|built)|what .* (build|built)\b/i.test(normalizedQuestion);
  if (currentRoleIntent) {
    const currentEvidence = scoped.filter((item) => /\b(current|currently|present|now|today)\b/i.test(item.sentence));
    if (currentEvidence.length) return currentEvidence.slice(0, 2);
  }
  if (buildIntent) {
    const buildEvidence = scoped.filter((item) => /\b(built|builds|owns|created|developed|founded|launched|designed)\b/i.test(item.sentence));
    if (buildEvidence.length) return buildEvidence.slice(0, 2);
  }
  if (report) {
    // Diversify a summary: take sentences in rank order, but skip one that
    // repeats a specific entity (an employer, product, school) already covered.
    const specificLimit = Math.max(2, (knownEntities.sentenceCount || 0) * 0.1);
    const specificEntities = [...knownEntities.entries()].filter(([, count]) => count <= specificLimit).map(([entity]) => entity);
    const selected = [];
    const covered = new Set();
    for (const candidate of scoped) {
      const mentioned = specificEntities.filter((entity) => matchesEntity(entity, candidate.sentence, knownEntities.aliases));
      if (!mentioned.length || mentioned.some((entity) => covered.has(entity))) continue;
      mentioned.forEach((entity) => covered.add(entity));
      selected.push(candidate);
      if (selected.length >= 5) break;
    }
    if (selected.length) {
      const fillers = scoped.filter((item) => !selected.includes(item)).slice(0, 6 - selected.length);
      return [...selected, ...fillers];
    }
  }
  const groups = new Map();
  scoped.forEach((item) => {
    const group = groups.get(item.sourceName) || [];
    group.push(item);
    groups.set(item.sourceName, group);
  });
  const orderedGroups = [...groups.values()].sort((left, right) => right.length - left.length);
  const limit = report ? 6 : 4;
  const selected = [];
  for (let round = 0; selected.length < limit; round += 1) {
    let added = false;
    for (const group of orderedGroups) {
      const item = group[round];
      if (item && !selected.includes(item)) {
        selected.push(item);
        added = true;
        if (selected.length >= limit) break;
      }
    }
    if (!added) break;
  }
  return selected.length ? selected : scoped.slice(0, limit);
}

function dedupeAnswerEvidence(items) {
  const selected = [];
  items.forEach((item) => {
    const tokens = new Set(tokensFor(item.sentence));
    const duplicate = selected.some((existing) => {
      const existingTokens = new Set(tokensFor(existing.sentence));
      const intersection = [...tokens].filter((token) => existingTokens.has(token)).length;
      const overlap = intersection / Math.max(Math.min(tokens.size, existingTokens.size), 1);
      return overlap >= 0.78;
    });
    if (!duplicate) selected.push(item);
  });
  return selected;
}

function retrieveEvidence(question, sources, options = {}) {
  const terms = termsFor(question);
  const profile = ["recall", "balanced", "precision"].includes(options.profile) ? options.profile : "balanced";
  const threshold = { recall: 1, balanced: 2, precision: 3 }[profile];
  const topK = Math.max(1, Math.min(Number(options.topK) || 24, 48));
  const candidates = [];
  const frequencies = documentFrequencies(sources, terms);
  const documentCount = Math.max(sources.length, 1);
  const normalizedQuestion = question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const seenSentences = new Set();
  let duplicatesSuppressed = 0;
  // Search terms may include earlier turns (for follow-ups), but what the user
  // is asking right now - intent and named entities - comes from this turn only.
  const intentQuestion = typeof options.intentQuestion === "string" && options.intentQuestion ? options.intentQuestion : question;
  const knownEntities = corpusEntities(sources);
  const entities = focusEntities(questionEntities(intentQuestion, knownEntities), knownEntities);
  const wantsReport = /\b(summar(y|ize)|report|overview|compare|analysis)\b/i.test(intentQuestion);
  const wantsSynthesis = wantsReport || /\b(who is|tell me about|background|experience|career|current|now|today|job|working|role|position|what did .* (build|do|achieve|study)|what .* (build|achieve|study)|what roles|what technologies|what tools|how did)\b/i.test(intentQuestion);
  // A sentence that only shares the subject's name with the question says
  // nothing about what was asked ("What is Alex's favourite food?" vs "Alex
  // founded the company"). For a specific question, evidence must match at
  // least one term that is not an entity name to count as an extractive answer.
  // Such sentences still reach the model as context, which makes the final
  // call. Overview questions ("who is Alex", "what do we use Zendesk for") and
  // strong vector matches are exempt.
  const entityStems = new Set(questionEntities(intentQuestion, knownEntities).map(stemToken));
  const contentTerms = termsFor(intentQuestion).filter((term) => !entityStems.has(term) && !GENERIC_QUESTION_TERMS.has(term));
  const requireContentMatch = !wantsSynthesis && contentTerms.length > 0 && entityStems.size > 0;

  for (const source of sources) {
    if (!source || typeof source.content !== "string") continue;
    const sourceName = String(source.name || "Untitled source").slice(0, 160);
    const provenanceWeight = sourceWeight(source);
    const sourceSentences = sentencesFor(source.content);
    const sourceNameTokens = new Set(tokensFor(sourceName));
    for (const [position, sentence] of sourceSentences.entries()) {
      const signature = `${sourceName.toLowerCase()}:${sentence.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()}`;
      if (seenSentences.has(signature)) {
        duplicatesSuppressed += 1;
        continue;
      }
      seenSentences.add(signature);
      const tokens = tokensFor(sentence);
      const tokenSet = new Set(tokens);
      const heading = sourceSentences.headings[position] || "";
      const headingTokens = heading ? tokensFor(heading) : [];
      // A question whose topic is exactly a section heading ("What does the handbook say about
      // leave?" under "Leave") is answered by that section, whatever words its sentences use.
      const topicTerms = terms.filter((term) => !DOCUMENT_WORDS.has(term) && !sourceNameTokens.has(term));
      const sectionMatch = headingTokens.length > 0 && topicTerms.length > 0 && topicTerms.every((term) => conceptOccurrences(headingTokens, term));
      let rawScore = 0;
      let matchedTermCount = 0;
      let literalMatches = 0;
      for (const term of terms) {
        // A lone CJK character left over from a question ("天") is matched in the text itself.
        let occurrences = conceptOccurrences(tokens, term) || (term.length === 1 && CJK_CHAR.test(term) && sentence.includes(term) ? 1 : 0);
        // A term found only in the section heading still says what the sentence is about, at a discount.
        let weight = 1;
        if (!occurrences && headingTokens.length && conceptOccurrences(headingTokens, term)) {
          occurrences = 1;
          weight = HEADING_MATCH_WEIGHT;
        }
        if (!occurrences) continue;
        matchedTermCount += 1;
        if (tokenSet.has(term)) literalMatches += 1;
        const documentFrequency = frequencies.get(term) || 1;
        const inverseDocumentFrequency = Math.log((documentCount + 1) / (documentFrequency + 1)) + 1;
        rawScore += weight * Math.min(occurrences, 3) * inverseDocumentFrequency * (term.length > 6 ? 1.15 : 1);
        if (conceptStem(term) !== term) rawScore += weight * 1.2 * inverseDocumentFrequency;
      }
      rawScore += phraseBonus(normalizedQuestion, sentence);
      if (sourceName.toLowerCase().includes(normalizedQuestion)) rawScore += 1;
      rawScore += entityBonus(entities, sentence, knownEntities.aliases);
      const vectorScore = cosineSimilarity(options.queryEmbedding, source.embedding);
      const entityOnly = !sectionMatch && requireContentMatch && vectorScore < 0.72 && !contentTerms.some((term) => conceptOccurrences(tokens, term));
      const queryCoverage = sectionMatch ? 1 : matchedTermCount / Math.max(terms.length, 1);
      rawScore += vectorScore * 2.2 * (0.35 + queryCoverage * 0.65);
      if (sectionMatch) rawScore = Math.max(rawScore, threshold * 1.6);
      rawScore *= provenanceWeight;
      const score = rawScore / Math.pow(Math.max(tokens.length, 8), 0.35);
      if (rawScore > 0) candidates.push({ sentence, sourceName, score, rawScore, entityOnly, literalMatches, matchedTermCount, sectionKey: sectionMatch ? `${sourceName}\n${heading}` : "", provenanceWeight, queryCoverage, vectorScore, position, sourceSentences });
    }
  }

  candidates.sort((left, right) => right.score - left.score);
  // A sentence that shares no actual word with the question and only a synonym for part of it
  // ("stock price" vs "the plan costs 49 USD") is not an answer on its own; the model may still read it.
  // "What does WFH allow?" is still answered by a remote-work sentence: what it leaves unmatched ("allow") names no topic.
  const topicTerms = terms.filter((term) => !GENERIC_QUESTION_TERMS.has(term));
  const synonymOnly = (item) => !item.literalMatches && item.matchedTermCount < topicTerms.length && item.queryCoverage < 0.75 && !item.sectionKey && item.vectorScore < 0.72;
  const thresholdEvidence = candidates.slice(0, topK).filter((item) => !item.entityOnly && !synonymOnly(item) && (
    item.rawScore >= threshold || (item.queryCoverage >= 0.5 && item.rawScore >= threshold * 0.75)
  ));
  const vectorFallback = candidates.filter((item) => item.vectorScore >= 0.72).slice(0, 3);
  const evidence = thresholdEvidence.length ? thresholdEvidence : vectorFallback;
  const best = evidence[0] || null;
  const weak = !best;
  const synthesisPool = candidates.slice(0, Math.max(topK, 12)).filter((item) => item.rawScore >= threshold * 0.5);
  const answerEvidence = dedupeAnswerEvidence(
    selectAnswerEvidence(wantsSynthesis ? synthesisPool : evidence, {
      synthesis: wantsSynthesis,
      report: wantsReport,
      entities,
      question: intentQuestion,
      knownEntities
    })
  );
  // A section question is answered with that section, in document order.
  if (best?.sectionKey) {
    const section = candidates.filter((item) => item.sectionKey === best.sectionKey).sort((left, right) => left.position - right.position).slice(0, 4);
    answerEvidence.splice(0, answerEvidence.length, ...section);
  }
  const answerLead = answerEvidence[0] || best;
  // The model sees more than the sentences picked for the extractive answer:
  // the best-ranked passages, each with its neighbouring sentences, so it can
  // combine a rule with its exception ("under 200 SGD ... 200 SGD or more ...").
  // Precision keeps only threshold evidence; Recall lets the model judge any match.
  const contextFloor = { recall: 0, balanced: threshold * 0.4, precision: threshold }[profile];
  const contextPool = [...answerEvidence, ...candidates.filter((item) => item.rawScore >= contextFloor)];
  const contextEvidence = [];
  const coveredSentences = new Set();
  for (const item of contextPool) {
    if (contextEvidence.length >= 6) break;
    if (coveredSentences.has(`${item.sourceName}:${item.position}`)) continue;
    const start = Math.max(0, item.position - 1);
    const end = Math.min(item.sourceSentences.length, item.position + 2);
    for (let index = start; index < end; index += 1) coveredSentences.add(`${item.sourceName}:${index}`);
    contextEvidence.push({
      sourceName: item.sourceName,
      sentence: item.sentence,
      passage: item.sourceSentences.slice(start, end).join(" ")
    });
  }
  // Quote-style answers carry a short frame; a question in Chinese gets a Chinese frame.
  const chinese = /[\u4e00-\u9fff]/.test(String(question || ""));
  const answer = weak
    ? (chinese ? "现有资料中没有足够的依据来回答这个问题。" : "I do not have enough high-confidence evidence to answer that reliably under the selected retrieval profile.")
    : answerEvidence.length > 1
      ? `${chinese ? "要点：" : "Key findings: "}${answerEvidence.map((item) => item.sentence).join(" • ")}`
      : `${chinese ? "根据已连接的资料：" : "Based on the connected workspace: "}${answerLead.sentence}`;
  const confidence = weak
    ? 48 + Math.round((best?.score || 0) * 5)
    : Math.min(80 + Math.round(best.rawScore * 3), 97);
  const uniqueSourceCount = new Set(answerEvidence.map((item) => item.sourceName)).size;

  return {
    answer,
    confidence: `${confidence}%`,
    sources: `${uniqueSourceCount} ${uniqueSourceCount === 1 ? "source" : "sources"}`,
    chunks: `${answerEvidence.length} chunk${answerEvidence.length === 1 ? "" : "s"}`,
    evidenceSource: answerLead?.sourceName,
    evidence: answerEvidence.map((item) => ({ sentence: item.sentence, sourceName: item.sourceName })),
    contextEvidence,
    abstained: weak,
    trace: {
      profile,
      candidateDepth: topK,
      candidates: candidates.length,
      retainedEvidence: evidence.length,
      threshold,
      topScore: Number((best?.score || 0).toFixed(3)),
      rawTopScore: Number((best?.rawScore || 0).toFixed(3)),
      queryTerms: terms,
      expandedConcepts: terms.filter((term) => CONCEPT_VARIANTS[canonicalConcept(term)]).map((term) => ({
        term,
        canonical: canonicalConcept(term),
        variants: CONCEPT_VARIANTS[canonicalConcept(term)]
      })),
      duplicatesSuppressed: duplicatesSuppressed > 0,
      duplicateCount: duplicatesSuppressed,
      checkpoints: ["query.received", "sources.scoped", "evidence.retrieved", "policy.checked", "answer.ready"],
      provenanceWeights: candidates.slice(0, 8).map((candidate) => ({
        source: candidate.sourceName,
        weight: Number(candidate.provenanceWeight.toFixed(3))
      })),
      vector: {
        used: Boolean(options.queryEmbedding && sources.some((source) => Array.isArray(source.embedding))),
        model: options.embeddingModel || process.env.EMBEDDING_MODEL || "bge-m3",
        topScore: Number((candidates[0]?.vectorScore || 0).toFixed(3))
      },
      ranking: "tf-idf+phrase+length-normalized+provenance"
    }
  };
}

// "And when do they renew?", "what about Unilever?", "why?" lean on earlier
// turns; a full question that merely matches weakly does not.
const FOLLOW_UP = /^\s*(and|also|but|so|then|what about|how about)\b|\b(he|him|his|she|hers|they|them|their|theirs|it|its|that|those|these|there|same)\b/i;

function looksLikeFollowUp(question) {
  const text = String(question || "").trim();
  // "Short" is three words, or six characters where words are not spaced (Chinese, Japanese).
  const short = /[\u3040-\u30ff\u4e00-\u9fff]/.test(text) ? text.length <= 6 : text.split(/\s+/).filter(Boolean).length <= 3;
  return short || FOLLOW_UP.test(question);
}

// The model decides whether the passages actually answer the question, so its
// verdict - not the retrieval score alone - sets abstention and confidence.
function applyGeneratedAnswer(result, generated, contextEvidence) {
  const { text, insufficient, malformed } = parseGeneratedAnswer(generated.text);
  if (malformed) {
    // The model reproduced prompt structure instead of answering (see
    // parseGeneratedAnswer). Keep the extractive answer and verdict.
    result.trace.generation = {
      mode: "deterministic-fallback",
      reason: "Model output contained prompt markup",
      model: generated.model,
      usage: generated.usage
    };
    return;
  }
  const retrievalWeak = result.abstained;
  result.answer = text;
  result.trace.generation = {
    mode: "gpt-oss",
    model: generated.model,
    usage: generated.usage,
    contextPassages: contextEvidence.length,
    verdict: insufficient ? "insufficient-evidence" : retrievalWeak ? "answered-from-weak-retrieval" : "answered"
  };
  if (insufficient) {
    result.abstained = true;
    result.confidence = `${Math.min(Number.parseInt(result.confidence, 10) || 45, 45)}%`;
    return;
  }
  if (retrievalWeak) {
    // Grounded in real passages but below the retrieval threshold: answer, and
    // keep confidence under the review-queue line so a human checks it.
    result.abstained = false;
    result.confidence = "68%";
    // Show what the model actually read: the passages, not just their lead sentences.
    result.evidence = contextEvidence.slice(0, 4).map((item) => ({ sentence: item.sentence, passage: item.passage, sourceName: item.sourceName }));
    result.trace.retainedEvidence = result.evidence.length;
    result.evidenceSource = result.evidence[0]?.sourceName;
    const sourceCount = new Set(result.evidence.map((item) => item.sourceName)).size;
    result.sources = `${sourceCount} ${sourceCount === 1 ? "source" : "sources"}`;
    result.chunks = `${result.evidence.length} chunk${result.evidence.length === 1 ? "" : "s"}`;
  }
}

const INSUFFICIENT_MARKER = /^\s*INSUFFICIENT_EVIDENCE\s*:?\s*/i;
// The marker on a later line ("answer...\nINSUFFICIENT_EVIDENCE: ...") breaks
// the one-line abstention format; the model itself said evidence is missing.
const INSUFFICIENT_MARKER_ANY_LINE = /(^|\n)[ \t]*INSUFFICIENT_EVIDENCE\b[ \t]*:?[ \t]*/i;
const INSUFFICIENT_MARKER_ANY_LINE_ALL = new RegExp(INSUFFICIENT_MARKER_ANY_LINE.source, "gi");
const INSUFFICIENT_PHRASES = /\b(evidence|sources?|passages?|information provided|provided (evidence|information))\b[^.]*\b(does not|doesn't|do not|don't)\b[^.]*\b(contain|include|mention|say|cover|answer)|\b(don't|do not|cannot|can't) (have|find)\b[^.]*\b(evidence|information)\b/i;

// Deterministic checks on model output. None looks at topic words, so a
// legitimate answer about, say, a security policy is never refused:
// - malformed: the output contains our own <passage>/<question> markup or a
//   chat-template token. Those cannot come from quoting a document (every "<"
//   that could start one is neutralized before passages are sent), so the
//   model echoed prompt structure, e.g. a forged passage list.
// - the abstention marker counts at the start of the output or at the start of
//   any later line, and is never shown to the user.
function parseGeneratedAnswer(raw) {
  const value = String(raw || "").trim();
  const fallbackReason = "The connected sources do not contain enough evidence to answer that.";
  if (hasPromptStructureLeak(value)) return { text: "", insufficient: false, malformed: true };
  if (INSUFFICIENT_MARKER.test(value)) {
    const reason = value.replace(INSUFFICIENT_MARKER, "").replace(INSUFFICIENT_MARKER_ANY_LINE_ALL, "$1").trim();
    return { text: reason || fallbackReason, insufficient: true, malformed: false };
  }
  if (INSUFFICIENT_MARKER_ANY_LINE.test(value)) {
    const stripped = value.replace(INSUFFICIENT_MARKER_ANY_LINE_ALL, "$1").trim();
    return { text: stripped || fallbackReason, insufficient: true, malformed: false };
  }
  return { text: value, insufficient: INSUFFICIENT_PHRASES.test(value) && value.length < 400, malformed: false };
}

function embeddingBudgetMs() {
  const configured = Number(process.env.EMBEDDING_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 4500;
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const RETRIEVAL_PROFILES = ["recall", "balanced", "precision"];

async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Method not allowed" });
  }
  if (!guardRequest(request, response, { route: "retrieve", limitPerMinute: 20 })) return;

  const body = request.body || {};
  const question = typeof body.question === "string" ? body.question.trim().slice(0, 2000) : "";
  const sources = Array.isArray(body.sources) ? body.sources.slice(0, 25) : [];
  if (!question || !sources.length) {
    return response.status(400).json({ error: "question and sources are required" });
  }

  const policyMode = body.policy?.mode === "log-only" ? "log-only" : "enforce";
  const piiRedaction = body.policy?.piiRedaction !== false;
  let redactions = 0;
  const sanitizedMessages = (Array.isArray(body.messages) ? body.messages.slice(-8) : []).map((message) => {
    const rawText = String(message?.text || message?.content || "").slice(0, 4000);
    const redacted = piiRedaction ? redactSensitive(rawText) : { value: rawText, redactions: 0 };
    redactions += redacted.redactions;
    return {
      role: message?.role === "assistant" || message?.role === "bot" ? "assistant" : "user",
      text: policyMode === "enforce" ? redacted.value : rawText
    };
  }).filter((message) => message.text);
  const userTurns = sanitizedMessages.filter((message) => message.role === "user").map((message) => message.text);
  // The client usually includes the current question as the last message.
  if (userTurns.length && userTurns[userTurns.length - 1].trim() === question) userTurns.pop();
  const priorQuestions = userTurns.slice(-2);
  const sanitizedSources = sources.map((source) => {
    const rawContent = typeof source.content === "string" ? source.content.slice(0, 200000) : "";
    const redacted = piiRedaction ? redactSensitive(rawContent) : { value: rawContent, redactions: 0 };
    redactions += redacted.redactions;
    return {
      name: typeof source.name === "string" ? source.name.slice(0, 200) : "Untitled source",
      content: policyMode === "enforce" ? redacted.value : rawContent,
      embedding: Array.isArray(source.embedding) ? source.embedding.slice(0, 4096) : undefined,
      context: source.context && typeof source.context === "object" ? {
        owner: String(source.context.owner || "").slice(0, 120),
        authority: String(source.context.authority || "").slice(0, 40),
        classification: String(source.context.classification || "").slice(0, 40),
        reviewDate: String(source.context.reviewDate || "").slice(0, 32)
      } : {}
    };
  });
  const startedAt = Date.now();
  // The model is server-controlled; clients cannot pick a pricier one.
  const embeddingModel = process.env.EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL;
  const embeddingConfigured = Boolean(
    process.env.EMBEDDING_API_URL &&
    (process.env.EMBEDDING_API_KEY || process.env.AI_GATEWAY_API_KEY)
  );
  let queryEmbedding = Array.isArray(body.queryEmbedding) ? body.queryEmbedding.slice(0, 4096) : null;
  let retrievalSources = sanitizedSources;
  let embeddingError = null;
  if (body.policy?.useVectors !== false && (embeddingConfigured || queryEmbedding)) {
    try {
      const missingSources = sanitizedSources.filter((source) => !Array.isArray(source.embedding));
      const inputs = queryEmbedding ? missingSources.map((source) => source.content) : [question, ...missingSources.map((source) => source.content)];
      // Embedding every source after a cold start can take longer than the
      // user should wait. Cap it: past the budget, answer lexically now and let
      // the request finish in the background so the cache is warm next time.
      const embedding = embedBatchWithOpenSource(inputs, embeddingModel);
      embedding.catch(() => {});
      const vectors = await withTimeout(embedding, embeddingBudgetMs(), "Embedding still warming; lexical retrieval used");
      if (vectors) {
        let vectorIndex = 0;
        if (!queryEmbedding) queryEmbedding = vectors[vectorIndex++] || null;
        const embeddingBySource = new Map(missingSources.map((source) => [source, vectors[vectorIndex++]]));
        retrievalSources = sanitizedSources.map((source) => ({
          ...source,
          embedding: source.embedding || embeddingBySource.get(source) || undefined
        }));
      }
    } catch (error) {
      embeddingError = error.message || "Embedding unavailable";
    }
  }
  // Only the options retrieveEvidence reads, coerced and bounded; nothing else
  // from the request body reaches it.
  const retrievalOptions = {
    profile: RETRIEVAL_PROFILES.includes(body.profile) ? body.profile : "balanced",
    topK: Math.max(1, Math.min(Math.floor(Number(body.topK)) || 24, 48)),
    queryEmbedding,
    embeddingModel,
    intentQuestion: question
  };
  // Answer the current question on its own first. Earlier turns are added only
  // when that fails, which is what a real follow-up ("when did they start?")
  // looks like; otherwise they would steer an unrelated new question.
  const retrievalStartedAt = Date.now();
  let result = retrieveEvidence(question, retrievalSources, retrievalOptions);
  let usedHistory = false;
  if (result.abstained && priorQuestions.length && looksLikeFollowUp(question)) {
    const followUp = retrieveEvidence([...priorQuestions, question].join("\n"), retrievalSources, retrievalOptions);
    if (!followUp.abstained) {
      result = followUp;
      usedHistory = true;
    }
  }
  result.trace.vector.configured = embeddingConfigured;
  if (embeddingError) result.trace.vector.error = embeddingError;
  // Where the time went: embedding and source prep, ranking, then the model.
  const timings = { prepareMs: retrievalStartedAt - startedAt, rankMs: Date.now() - retrievalStartedAt, generateMs: 0 };
  const generationStartedAt = Date.now();
  const contextEvidence = result.contextEvidence || [];
  delete result.contextEvidence;
  if (body.policy?.useGptOss !== false && contextEvidence.length) {
    try {
      const generated = await generateWithGptOss({
        question,
        evidence: contextEvidence,
        trace: result.trace,
        messages: sanitizedMessages,
        style: ["concise", "detailed", "bullets"].includes(body.answer?.style) ? body.answer.style : "concise",
        language: ["auto", "en", "zh"].includes(body.answer?.language) ? body.answer.language : "auto"
      });
      if (generated?.text) {
        const pronounFix = hasUnsupportedGenderedPronouns(generated.text, contextEvidence);
        if (pronounFix) generated.text = await rewriteWithoutGenderedPronouns(generated.text);
        applyGeneratedAnswer(result, generated, contextEvidence);
        if (pronounFix) result.trace.generation.pronounRewrite = true;
      } else {
        result.trace.generation = { mode: "deterministic-fallback", reason: "GPT-OSS not configured" };
      }
    } catch {
      result.trace.generation = { mode: "deterministic-fallback", reason: "GPT-OSS unavailable" };
    }
  } else if (body.policy?.useGptOss !== false) {
    result.trace.generation = { mode: "skipped", reason: "No candidate evidence" };
  }
  if (result.trace.generation && result.trace.generation.mode !== "skipped") timings.generateMs = Date.now() - generationStartedAt;
  result.trace.timings = timings;
  result.trace.policy = { mode: policyMode, piiRedaction, redactions };
  result.trace.context = {
    messages: sanitizedMessages.length,
    priorQuestions: priorQuestions.length,
    usedHistory
  };
  result.trace.provenance = {
    sources: sanitizedSources.map((source) => ({
      name: source.name,
      ...source.context
    }))
  };
  const traceId = typeof body.traceId === "string" && body.traceId.length <= 80
    ? body.traceId
    : `kb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  return response.status(200).json({ ...result, traceId, resumeToken: traceId, latencyMs: Date.now() - startedAt });
}

module.exports = handler;
module.exports.retrieveEvidence = retrieveEvidence;
module.exports.corpusEntities = corpusEntities;
module.exports.parseGeneratedAnswer = parseGeneratedAnswer;
module.exports.looksLikeFollowUp = looksLikeFollowUp;
