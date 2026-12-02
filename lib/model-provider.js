const DEFAULT_AI_GATEWAY_URL = "https://ai-gateway.vercel.sh/v1";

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

async function embedWithOpenSource(text, modelOverride) {
  const endpoint = process.env.EMBEDDING_API_URL;
  const apiKey = process.env.EMBEDDING_API_KEY || process.env.AI_GATEWAY_API_KEY;
  if (!endpoint || !apiKey) return null;
  const model = modelOverride || process.env.EMBEDDING_MODEL || "bge-m3";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ model, input: text })
  });
  if (!response.ok) throw new Error(`Embedding request failed with ${response.status}`);
  const payload = await response.json();
  return payload.data?.[0]?.embedding || payload.embedding || null;
}

module.exports = {
  DEFAULT_AI_GATEWAY_URL,
  generateWithGptOss,
  embedWithOpenSource
};
