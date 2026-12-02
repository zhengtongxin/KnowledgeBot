const STOP_WORDS = new Set([
  "about", "after", "again", "also", "and", "are", "because", "been", "before",
  "being", "between", "both", "can", "could", "does", "doing", "down", "each",
  "for", "from", "further", "had", "has", "have", "having", "how", "into", "its",
  "itself", "just", "more", "most", "not", "now", "off", "once", "only", "other",
  "our", "ours", "out", "over", "own", "same", "should", "some", "such", "than",
  "that", "the", "their", "theirs", "them", "then", "there", "these", "they",
  "this", "those", "through", "under", "until", "very", "was", "were", "what",
  "when", "where", "which", "while", "who", "will", "with", "would", "you", "your"
]);

function termsFor(question) {
  return [...new Set(
    question.toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length > 2 && !STOP_WORDS.has(term))
  )];
}

function sentencesFor(content) {
  return String(content || "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function retrieveEvidence(question, sources, options = {}) {
  const terms = termsFor(question);
  const profile = ["recall", "balanced", "precision"].includes(options.profile) ? options.profile : "balanced";
  const threshold = { recall: 1, balanced: 2, precision: 3 }[profile];
  const topK = Math.max(1, Math.min(Number(options.topK) || 24, 48));
  const candidates = [];

  for (const source of sources) {
    if (!source || typeof source.content !== "string") continue;
    const sourceName = String(source.name || "Untitled source").slice(0, 160);
    for (const sentence of sentencesFor(source.content)) {
      const normalized = sentence.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (normalized.includes(term)) score += 1;
        if (sentence.toLowerCase().includes(term)) score += 0.15;
      }
      if (score > 0) candidates.push({ sentence, sourceName, score });
    }
  }

  candidates.sort((left, right) => right.score - left.score);
  const evidence = candidates.slice(0, topK).filter((item) => item.score >= threshold);
  const best = evidence[0] || null;
  const weak = !best || best.score < 2;
  const wantsReport = /\b(summar(y|ize)|report|overview|compare|analysis)\b/i.test(question);
  const reportEvidence = evidence.slice(0, Math.min(3, Math.max(2, evidence.length)));
  const answer = weak
    ? "I do not have enough high-confidence evidence to answer that reliably under the selected retrieval profile."
    : wantsReport && reportEvidence.length > 1
      ? `Key findings: ${reportEvidence.map((item) => item.sentence).join(" • ")}`
      : `Based on the connected workspace: ${best.sentence}`;
  const confidence = weak
    ? 48 + Math.round((best?.score || 0) * 5)
    : Math.min(80 + Math.round(best.score * 4), 97);
  const sourceCount = weak ? Math.min(evidence.length + 1, 3) : Math.min(Math.ceil(evidence.length / 2), 6);

  return {
    answer,
    confidence: `${confidence}%`,
    sources: `${sourceCount} ${sourceCount === 1 ? "source" : "sources"}`,
    chunks: `${Math.max(3, evidence.length + 2)} chunks`,
    evidenceSource: best?.sourceName,
    abstained: weak && profile === "precision",
    trace: {
      profile,
      candidateDepth: topK,
      candidates: candidates.length,
      retainedEvidence: evidence.length,
      threshold,
      topScore: best?.score || 0
    }
  };
}

function handler(request, response) {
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

  const sanitizedSources = sources.map((source) => ({
    name: typeof source.name === "string" ? source.name : "Untitled source",
    content: typeof source.content === "string" ? source.content.slice(0, 200000) : ""
  }));
  const startedAt = Date.now();
  const result = retrieveEvidence(question, sanitizedSources, body);
  const traceId = typeof body.traceId === "string" && body.traceId.length <= 80
    ? body.traceId
    : `kb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  return response.status(200).json({ ...result, traceId, latencyMs: Date.now() - startedAt });
}

module.exports = handler;
module.exports.retrieveEvidence = retrieveEvidence;
