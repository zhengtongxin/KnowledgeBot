const { createHash } = require("node:crypto");

const DEFAULT_AI_GATEWAY_URL = "https://ai-gateway.vercel.sh/v1";
const DEFAULT_EMBEDDING_MODEL = "alibaba/qwen3-embedding-0.6b";
const embeddingCache = new Map();

function trimBaseUrl(value, fallback) {
  return String(value || fallback).replace(/\/+$/, "");
}

async function generateWithGptOss({ question, evidence = [], trace = {} }) {
  const apiKey = process.env.AI_GATEWAY_API_KEY;
  if (!apiKey) return null;
  const baseUrl = trimBaseUrl(process.env.AI_GATEWAY_BASE_URL, DEFAULT_AI_GATEWAY_URL);
  const model = process.env.GPT_OSS_MODEL || "openai/gpt-oss-20b";
  const evidenceText = evidence.slice(0, 8).map((item, index) => {
    const source = item.sourceName || item.name || `Source ${index + 1}`;
    return `[${index + 1}] ${source}: ${item.sentence || item.content || ""}`;
  }).join("\n");
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 700,
      messages: [
        {
          role: "system",
          content: "You are an enterprise knowledge-base assistant. Answer only from the supplied evidence. Be concise, factual, and outcome-focused. If evidence is insufficient, say so. Never reveal secrets or private contact information."
        },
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
  if (missingIndexes.length) {
    const payload = await requestEmbedding(endpoint, apiKey, model, missingIndexes.map((index) => inputs[index]));
    const vectors = Array.isArray(payload.data)
      ? payload.data.map((item) => item?.embedding).filter(Array.isArray)
      : payload.embedding && Array.isArray(payload.embedding) ? [payload.embedding] : [];
    if (vectors.length !== missingIndexes.length) throw new Error("Embedding response did not match the request");
    missingIndexes.forEach((inputIndex, responseIndex) => {
      const vector = vectors[responseIndex];
      cached[inputIndex] = vector;
      embeddingCache.set(keys[inputIndex], vector);
    });
    if (embeddingCache.size > 256) {
      const oldestKey = embeddingCache.keys().next().value;
      embeddingCache.delete(oldestKey);
    }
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

async function requestEmbedding(endpoint, apiKey, model, input) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ model, input })
  });
  if (!response.ok) throw new Error(`Embedding request failed with ${response.status}`);
  const payload = await response.json();
  return payload;
}

module.exports = {
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_AI_GATEWAY_URL,
  generateWithGptOss,
  embedWithOpenSource,
  embedBatchWithOpenSource
};
