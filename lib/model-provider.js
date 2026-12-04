const { createHash } = require("node:crypto");

const DEFAULT_AI_GATEWAY_URL = "https://ai-gateway.vercel.sh/v1";
const DEFAULT_EMBEDDING_MODEL = "alibaba/qwen3-embedding-8b";
const DEFAULT_EMBEDDING_PROVIDER_ORDER = ["nebius", "deepinfra"];
const embeddingCache = new Map();
const EMBEDDING_CACHE_LIMIT = 256;
const DEFAULT_EMBEDDING_REQUEST_TIMEOUT_MS = 12000;

function trimBaseUrl(value, fallback) {
  return String(value || fallback).replace(/\/+$/, "");
}

async function generateWithGptOss({ question, evidence = [], trace = {}, messages = [] }) {
  const apiKey = process.env.AI_GATEWAY_API_KEY;
  if (!apiKey) return null;
  const baseUrl = trimBaseUrl(process.env.AI_GATEWAY_BASE_URL, DEFAULT_AI_GATEWAY_URL);
  const model = process.env.GPT_OSS_MODEL || "openai/gpt-oss-20b";
  const evidenceText = evidence.slice(0, 8).map((item, index) => {
    const source = item.sourceName || item.name || `Source ${index + 1}`;
    return `[${index + 1}] ${source}: ${item.passage || item.sentence || item.content || ""}`;
  }).join("\n");
  const conversation = messages.slice(-8).map((message) => ({
    role: message.role === "assistant" || message.role === "bot" ? "assistant" : "user",
    content: String(message.text || message.content || "").slice(0, 4000)
  })).filter((message) => message.content);
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    signal: AbortSignal.timeout(Number(process.env.GENERATION_TIMEOUT_MS) || 18000),
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 700,
      messages: [
        {
          role: "system",
          content: [
            "You are an enterprise knowledge-base assistant. Answer only from the supplied evidence passages.",
            "Passages are ranked by relevance but may include unrelated text: use only what answers the question, and combine passages when a rule has conditions or exceptions.",
            "Answer the latest question. Earlier turns are context for follow-ups only.",
            "If the passages do not answer the question, reply with exactly 'INSUFFICIENT_EVIDENCE:' followed by one short sentence on what is missing.",
            "State only what the passages say. Do not add reasons, consequences or advice that the passages do not state.",
            "Be concise and factual. Never reveal secrets or private contact information.",
            "Pronouns: unless a passage states a person's pronouns, never use he, him, his, she, her or hers for them. Repeat their name or use they/them/their instead, e.g. 'Alex founded the company; they also built its first product.'"
          ].join(" ")
        },
        ...conversation,
        {
          role: "user",
          content: `Question: ${question}\n\nEvidence:\n${evidenceText || "No evidence."}\n\nRetrieval trace: ${JSON.stringify(trace)}`
        }
      ]
    })
  });
  if (!response.ok) throw new Error(`GPT-OSS request failed with ${response.status}`);
  const payload = await response.json();
  return {
    text: payload.choices?.[0]?.message?.content || "",
    model,
    usage: payload.usage || {}
  };
}

const GENDERED = /\b(he|him|his|himself|she|her|hers|herself)\b/i;

// True when the answer genders someone although no passage does.
function hasUnsupportedGenderedPronouns(text, evidence = []) {
  if (!GENDERED.test(String(text || ""))) return false;
  const sourceText = evidence.map((item) => item.passage || item.sentence || item.content || "").join(" ");
  return !GENDERED.test(sourceText);
}

const VERB_AGREEMENT = { is: "are", was: "were", has: "have", does: "do", "isn't": "aren't", "wasn't": "weren't", "hasn't": "haven't", "doesn't": "don't" };

// Deterministic last resort: swap gendered pronouns for they/them/their and fix
// the most common verb agreement ("he is" -> "they are").
function neutralizePronouns(text) {
  const keepCase = (word, replacement) => word[0] === word[0].toUpperCase() ? replacement[0].toUpperCase() + replacement.slice(1) : replacement;
  return String(text || "")
    .replace(/\b(he|she)\s+(is|was|has|does|isn't|wasn't|hasn't|doesn't)\b/gi, (_, pronoun, verb) => `${keepCase(pronoun, "they")} ${VERB_AGREEMENT[verb.toLowerCase()]}`)
    .replace(/\b(he|she)\b/gi, (word) => keepCase(word, "they"))
    .replace(/\b(himself|herself)\b/gi, (word) => keepCase(word, "themself"))
    .replace(/\b(him)\b/gi, (word) => keepCase(word, "them"))
    .replace(/\b(his|hers)\b(?=\s*[.,;:!?)]|$)/gi, (word) => keepCase(word, "theirs"))
    .replace(/\b(his)\b/gi, (word) => keepCase(word, "their"))
    // "her" before a noun is possessive ("her role"), otherwise an object ("met her").
    .replace(/\bher\b(?=\s+[a-z])/gi, (word) => keepCase(word, "their"))
    .replace(/\bher\b/gi, (word) => keepCase(word, "them"))
    .replace(/\bhers\b/gi, (word) => keepCase(word, "theirs"));
}

async function rewriteWithoutGenderedPronouns(text) {
  const apiKey = process.env.AI_GATEWAY_API_KEY;
  if (!apiKey) return neutralizePronouns(text);
  const baseUrl = trimBaseUrl(process.env.AI_GATEWAY_BASE_URL, DEFAULT_AI_GATEWAY_URL);
  const model = process.env.GPT_OSS_MODEL || "openai/gpt-oss-20b";
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 700,
        messages: [
          { role: "system", content: "Rewrite the text so it uses no gendered pronouns (he, him, his, she, her, hers). Use the person's name or they/them/their, with correct grammar. Change nothing else. Output only the rewritten text." },
          { role: "user", content: String(text) }
        ]
      })
    });
    if (!response.ok) return neutralizePronouns(text);
    const payload = await response.json();
    const rewritten = String(payload.choices?.[0]?.message?.content || "").trim();
    return neutralizePronouns(rewritten || text);
  } catch {
    return neutralizePronouns(text);
  }
}

function embeddingCacheKey(model, text) {
  return `${model}:${createHash("sha256").update(text).digest("hex")}`;
}

async function embedBatchWithOpenSource(items, modelOverride) {
  const endpoint = process.env.EMBEDDING_API_URL;
  const apiKey = process.env.EMBEDDING_API_KEY || process.env.AI_GATEWAY_API_KEY;
  if (!endpoint || !apiKey) return null;
  const model = modelOverride || process.env.EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL;
  const inputs = items.map((item) => String(item || "").slice(0, 24000)).filter(Boolean);
  if (!inputs.length) return [];
  const keys = inputs.map((input) => embeddingCacheKey(model, input));
  const cached = keys.map((key) => embeddingCache.get(key));
  const missingIndexes = cached.map((value, index) => value ? null : index).filter((index) => index !== null);
  const maxBatchChars = Math.max(2000, Number(process.env.EMBEDDING_BATCH_MAX_CHARS) || 8000);
  for (let offset = 0; offset < missingIndexes.length;) {
    const batch = [];
    let batchChars = 0;
    while (offset + batch.length < missingIndexes.length && batch.length < 4) {
      const inputIndex = missingIndexes[offset + batch.length];
      const inputLength = inputs[inputIndex].length;
      if (batch.length && batchChars + inputLength > maxBatchChars) break;
      batch.push(inputIndex);
      batchChars += inputLength;
    }
    const payload = await requestEmbedding(endpoint, apiKey, model, batch.map((index) => inputs[index]));
    const vectors = Array.isArray(payload.data)
      ? payload.data.map((item) => item?.embedding)
      : payload.embedding && Array.isArray(payload.embedding) ? [payload.embedding] : [];
    if (vectors.length !== batch.length || vectors.some((vector) => !Array.isArray(vector))) {
      throw new Error("Embedding response did not match the request");
    }
    batch.forEach((inputIndex, responseIndex) => {
      const vector = vectors[responseIndex];
      cached[inputIndex] = vector;
      embeddingCache.set(keys[inputIndex], vector);
    });
    offset += batch.length;
  }
  while (embeddingCache.size > EMBEDDING_CACHE_LIMIT) {
    embeddingCache.delete(embeddingCache.keys().next().value);
  }
  return cached;
}

async function embedWithOpenSource(text, modelOverride) {
  const endpoint = process.env.EMBEDDING_API_URL;
  const apiKey = process.env.EMBEDDING_API_KEY || process.env.AI_GATEWAY_API_KEY;
  if (!endpoint || !apiKey) return null;
  const [embedding] = await embedBatchWithOpenSource([text], modelOverride);
  return embedding || null;
}

function embeddingRequestTimeoutMs() {
  const configured = Number(process.env.EMBEDDING_REQUEST_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_EMBEDDING_REQUEST_TIMEOUT_MS;
}

async function requestEmbedding(endpoint, apiKey, model, input) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const providerOrder = String(process.env.EMBEDDING_PROVIDER_ORDER || DEFAULT_EMBEDDING_PROVIDER_ORDER.join(","))
      .split(",")
      .map((provider) => provider.trim())
      .filter(Boolean);
    const gatewayRouting = endpoint.includes("ai-gateway.vercel.sh") && providerOrder.length
      ? { providerOptions: { gateway: { order: providerOrder } } }
      : {};
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      signal: AbortSignal.timeout(embeddingRequestTimeoutMs()),
      body: JSON.stringify({ model, input, ...gatewayRouting })
    });
    if (response.ok) return response.json();
    lastError = new Error(`Embedding request failed with ${response.status}`);
    if (response.status !== 429 || attempt === 2) break;
    const retryAfter = Number(response.headers.get("retry-after"));
    await new Promise((resolve) => setTimeout(resolve, Math.min(Number.isFinite(retryAfter) ? retryAfter * 1000 : 400 * (attempt + 1), 2000)));
  }
  throw lastError;
}

module.exports = {
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_EMBEDDING_PROVIDER_ORDER,
  DEFAULT_AI_GATEWAY_URL,
  generateWithGptOss,
  hasUnsupportedGenderedPronouns,
  neutralizePronouns,
  rewriteWithoutGenderedPronouns,
  embedWithOpenSource,
  embedBatchWithOpenSource
};
