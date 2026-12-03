const { createHash } = require("node:crypto");

const DEFAULT_AI_GATEWAY_URL = "https://ai-gateway.vercel.sh/v1";
const DEFAULT_EMBEDDING_MODEL = "alibaba/qwen3-embedding-8b";
const DEFAULT_EMBEDDING_PROVIDER_ORDER = ["nebius", "deepinfra"];
const embeddingCache = new Map();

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
            "Be concise and factual. Refer to people by name or as 'they'; never assume gender. Never reveal secrets or private contact information."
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
  if (embeddingCache.size > 256) {
    const oldestKey = embeddingCache.keys().next().value;
    embeddingCache.delete(oldestKey);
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
  embedWithOpenSource,
  embedBatchWithOpenSource
};
