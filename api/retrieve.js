const { DEFAULT_EMBEDDING_MODEL, embedBatchWithOpenSource, generateWithGptOss } = require("../lib/model-provider");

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
const CONCEPT_VARIANTS = {
  remote: ["remotely", "wfh", "telework"],
  refund: ["return", "reimburse", "reimbursement"],
  secure: ["security", "securely", "protect"],
  encryption: ["encrypt", "encrypted", "tls", "aes"],
  cost: ["price", "pricing", "charge", "fee"],
  customer: ["client", "account", "user"],
  support: ["help", "ticket", "service"],
  onboarding: ["setup", "getting-started", "introduction"],
  renewal: ["renew", "subscription", "anniversary"],
  policy: ["rule", "guideline", "standard"],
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
const CONCEPT_LOOKUP = Object.entries(CONCEPT_VARIANTS).reduce((lookup, [canonical, variants]) => {
  if (!lookup[canonical]) lookup[canonical] = canonical;
  variants.forEach((variant) => {
    const key = stemToken(variant);
    if (!lookup[key]) lookup[key] = canonical;
  });
  return lookup;
}, {});
const ENTITY_VARIANTS = {
  ocbc: ["ocbc"],
  xiaomi: ["xiaomi"],
  avibe: ["avibe"],
  nucon: ["nucon"],
  nus: ["nus", "national university of singapore"],
  unilever: ["unilever"],
  yonsei: ["yonsei"],
  raffles: ["raffles"],
  jd: ["jd.com", "jd"],
  oral: ["oral"],
  maxillofacial: ["maxillofacial"],
  practice: ["practice"],
  cypress: ["cypress"]
};

function canonicalConcept(term) {
  return CONCEPT_LOOKUP[term] || term;
}

function termsFor(question) {
  return [...new Set(
    question.toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length > 2 && !STOP_WORDS.has(term)).map(stemToken)
  )];
}

function stemToken(token) {
  if (token.endsWith("ingly")) return token.slice(0, -5);
  if (token.endsWith("ing") && token.length > 5) return token.slice(0, -3);
  if (token.endsWith("edly")) return token.slice(0, -4);
  if (token.endsWith("ed") && token.length > 4) return token.slice(0, -2);
  if (token.endsWith("ly") && token.length > 4) return token.slice(0, -2);
  if (token.endsWith("s") && token.length > 3) return token.slice(0, -1);
  return token;
}

function tokensFor(text) {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stemToken);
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
      const variants = [canonical, ...(CONCEPT_VARIANTS[canonical] || []).map(stemToken)];
      if (variants.some((variant) => tokens.has(variant))) frequencies.set(term, frequencies.get(term) + 1);
    });
  });
  return frequencies;
}

function conceptOccurrences(tokens, term) {
  const canonical = canonicalConcept(term);
  const primary = countOccurrences(tokens, canonical);
  const expanded = (CONCEPT_VARIANTS[canonical] || []).map(stemToken)
    .reduce((count, variant) => count + countOccurrences(tokens, variant), 0);
  return primary + expanded * 0.72;
}

function phraseBonus(question, sentence) {
  const query = question.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const normalized = sentence.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (query.length > 8 && normalized.includes(query)) return 5;
  const questionBigrams = query.split(" ").slice(0, -1).map((word, index, words) => `${word} ${words[index + 1]}`);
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

function entityBonus(questionTerms, sentence) {
  return Object.keys(ENTITY_VARIANTS).reduce((bonus, entity) => bonus + (questionTerms.includes(entity) && matchesEntity(entity, sentence) ? 1.5 : 0), 0);
}

function requestedEntities(questionTerms) {
  return Object.keys(ENTITY_VARIANTS)
    .filter((entity) => questionTerms.includes(entity));
}

function matchesEntity(entity, value) {
  const normalized = String(value || "").toLowerCase();
  return (ENTITY_VARIANTS[entity] || [entity]).some((variant) => normalized.includes(variant));
}

function sentencesFor(content) {
  return String(content || "")
    .split(/\n+/)
    .flatMap((line) => line.replace(/^\s*[-•]\s*/, "").split(/(?<=[.!?])\s+/))
    .map((sentence) => sentence.trim())
    .filter((sentence) => Boolean(sentence) && !/^(earlier experience|experience|education|certifications|skills|identity|summary|projects|activities|tongxin.*profile summary|treat this profile)\b/i.test(sentence));
}

function selectAnswerEvidence(pool, { synthesis, report, entities, question }) {
  if (!synthesis) return pool.slice(0, 1);
  const scoped = entities.length
    ? pool.filter((item) => entities.some((entity) => matchesEntity(entity, item.sentence) || matchesEntity(entity, item.sourceName)))
    : pool;
  const normalizedQuestion = String(question || "").toLowerCase();
  const currentRoleIntent = /\b(current|now|today|present|working as|working in|job|role|position)\b/i.test(normalizedQuestion);
  const buildIntent = /\bwhat did .* (build|built)|what .* (build|built)\b/i.test(normalizedQuestion);
  if (currentRoleIntent) {
    const currentEvidence = scoped.filter((item) => /\b(current|present|xiaomi|platform & ai automation|november 2025)\b/i.test(item.sentence));
    if (currentEvidence.length) return currentEvidence.slice(0, 2);
  }
  if (buildIntent) {
    const buildEvidence = scoped.filter((item) => /\b(built|builds|owns|avibe|created|developed|founded)\b/i.test(item.sentence));
    if (buildEvidence.length) return buildEvidence.slice(0, 2);
  }
  if (report) {
    const selected = [];
    for (const entity of ["xiaomi", "ocbc", "nucon", "jd", "unilever", "raffles", "yonsei", "cypress", "oral", "practice"]) {
      const item = scoped.find((candidate) => matchesEntity(entity, candidate.sentence) && !selected.includes(candidate));
      if (item) selected.push(item);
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
  const normalizedQuestion = question.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const seenSentences = new Set();
  let duplicatesSuppressed = 0;

  for (const source of sources) {
    if (!source || typeof source.content !== "string") continue;
    const sourceName = String(source.name || "Untitled source").slice(0, 160);
    const provenanceWeight = sourceWeight(source);
    for (const sentence of sentencesFor(source.content)) {
      const signature = `${sourceName.toLowerCase()}:${sentence.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;
      if (seenSentences.has(signature)) {
        duplicatesSuppressed += 1;
        continue;
      }
      seenSentences.add(signature);
      const tokens = tokensFor(sentence);
      const tokenSet = new Set(tokens);
      let rawScore = 0;
      let matchedTermCount = 0;
      for (const term of terms) {
        const occurrences = conceptOccurrences(tokens, term);
        if (!occurrences) continue;
        matchedTermCount += 1;
        const documentFrequency = frequencies.get(term) || 1;
        const inverseDocumentFrequency = Math.log((documentCount + 1) / (documentFrequency + 1)) + 1;
        rawScore += Math.min(occurrences, 3) * inverseDocumentFrequency * (term.length > 6 ? 1.15 : 1);
        if (canonicalConcept(term) !== term) rawScore += 1.2 * inverseDocumentFrequency;
      }
      rawScore += phraseBonus(normalizedQuestion, sentence);
      if (sourceName.toLowerCase().includes(normalizedQuestion)) rawScore += 1;
      rawScore += entityBonus(terms, sentence);
      const vectorScore = cosineSimilarity(options.queryEmbedding, source.embedding);
      const queryCoverage = matchedTermCount / Math.max(terms.length, 1);
      rawScore += vectorScore * 2.2 * (0.35 + queryCoverage * 0.65);
      rawScore *= provenanceWeight;
      const score = rawScore / Math.pow(Math.max(tokens.length, 8), 0.35);
      if (rawScore > 0) candidates.push({ sentence, sourceName, score, rawScore, provenanceWeight, queryCoverage, vectorScore });
    }
  }

  candidates.sort((left, right) => right.score - left.score);
  const thresholdEvidence = candidates.slice(0, topK).filter((item) => (
    item.rawScore >= threshold || (item.queryCoverage >= 0.5 && item.rawScore >= threshold * 0.75)
  ));
  const vectorFallback = candidates.filter((item) => item.vectorScore >= 0.72).slice(0, 3);
  const evidence = thresholdEvidence.length ? thresholdEvidence : vectorFallback;
  const best = evidence[0] || null;
  const weak = !best;
  const wantsReport = /\b(summar(y|ize)|report|overview|compare|analysis)\b/i.test(question);
  const wantsSynthesis = wantsReport || /\b(who is|tell me about|background|experience|career|current|now|today|job|working|role|position|what did .* (build|do|achieve|study)|what .* (build|achieve|study)|what roles|what technologies|what tools|how did)\b/i.test(question);
  const entities = requestedEntities(terms);
  const synthesisPool = candidates.slice(0, Math.max(topK, 12)).filter((item) => item.rawScore >= threshold * 0.5);
  const answerEvidence = dedupeAnswerEvidence(
    selectAnswerEvidence(wantsSynthesis ? synthesisPool : evidence, {
      synthesis: wantsSynthesis,
      report: wantsReport,
      entities,
      question
    })
  );
  const answerLead = answerEvidence[0] || best;
  const answer = weak
    ? "I do not have enough high-confidence evidence to answer that reliably under the selected retrieval profile."
    : answerEvidence.length > 1
      ? `Key findings: ${answerEvidence.map((item) => item.sentence).join(" • ")}`
      : `Based on the connected workspace: ${answerLead.sentence}`;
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

async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Method not allowed" });
  }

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
  const priorQuestions = sanitizedMessages.filter((message) => message.role === "user").slice(-2).map((message) => message.text);
  const retrievalQuestion = [...priorQuestions, question].join("\n");
  const sanitizedSources = sources.map((source) => {
    const rawContent = typeof source.content === "string" ? source.content.slice(0, 200000) : "";
    const redacted = piiRedaction ? redactSensitive(rawContent) : { value: rawContent, redactions: 0 };
    redactions += redacted.redactions;
    return {
      name: typeof source.name === "string" ? source.name : "Untitled source",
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
  const embeddingModel = body.embeddingModel || process.env.EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL;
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
      const inputs = queryEmbedding ? missingSources.map((source) => source.content) : [retrievalQuestion, ...missingSources.map((source) => source.content)];
      const vectors = await embedBatchWithOpenSource(inputs, embeddingModel);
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
  const result = retrieveEvidence(retrievalQuestion, retrievalSources, {
    ...body,
    queryEmbedding,
    embeddingModel
  });
  result.trace.vector.configured = embeddingConfigured;
  if (embeddingError) result.trace.vector.error = embeddingError;
  if (body.policy?.useGptOss !== false) {
    try {
      const generated = await generateWithGptOss({
        question,
        evidence: result.evidence || [],
        trace: result.trace,
        messages: sanitizedMessages
      });
      if (generated?.text) {
        result.answer = generated.text;
        result.trace.generation = { mode: "gpt-oss", model: generated.model, usage: generated.usage };
      } else {
        result.trace.generation = { mode: "deterministic-fallback", reason: "GPT-OSS not configured" };
      }
    } catch {
      result.trace.generation = { mode: "deterministic-fallback", reason: "GPT-OSS unavailable" };
    }
  }
  result.trace.policy = { mode: policyMode, piiRedaction, redactions };
  result.trace.context = {
    messages: sanitizedMessages.length,
    priorQuestions: priorQuestions.length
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
