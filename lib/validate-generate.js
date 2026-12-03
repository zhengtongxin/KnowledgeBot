// Strict input shaping for /api/generate. The endpoint spends model credits, so only
// whitelisted, size-capped fields reach the prompt.

const MAX_QUESTION = 2000;
const MAX_EVIDENCE_ITEMS = 8;
const MAX_FIELD = 2000;
const MAX_NAME = 200;
const MAX_TRACE_KEYS = 20;
const MAX_TRACE_VALUE = 200;

function text(value, max) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function sanitizeEvidenceItem(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const cleaned = {
    sourceName: text(item.sourceName, MAX_NAME),
    name: text(item.name, MAX_NAME),
    passage: text(item.passage, MAX_FIELD),
    sentence: text(item.sentence, MAX_FIELD),
    content: text(item.content, MAX_FIELD)
  };
  return cleaned.passage || cleaned.sentence || cleaned.content ? cleaned : null;
}

function sanitizeTrace(trace) {
  const out = {};
  if (!trace || typeof trace !== "object" || Array.isArray(trace)) return out;
  for (const [key, value] of Object.entries(trace).slice(0, MAX_TRACE_KEYS)) {
    if (typeof value === "string") out[key.slice(0, 50)] = value.slice(0, MAX_TRACE_VALUE);
    else if (typeof value === "number" && Number.isFinite(value)) out[key.slice(0, 50)] = value;
    else if (typeof value === "boolean") out[key.slice(0, 50)] = value;
  }
  return out;
}

// Returns { ok: true, value } or { ok: false, error }.
function validateGenerateBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Body must be a JSON object" };
  const question = text(body.question, MAX_QUESTION).trim();
  if (!question) return { ok: false, error: "question is required" };
  if (body.evidence !== undefined && !Array.isArray(body.evidence)) return { ok: false, error: "evidence must be an array" };
  const evidence = (body.evidence || []).slice(0, MAX_EVIDENCE_ITEMS).map(sanitizeEvidenceItem).filter(Boolean);
  return { ok: true, value: { question, evidence, trace: sanitizeTrace(body.trace) } };
}

module.exports = { validateGenerateBody };
