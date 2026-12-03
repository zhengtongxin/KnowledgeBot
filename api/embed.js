const { DEFAULT_EMBEDDING_MODEL, embedWithOpenSource } = require("../lib/model-provider");
const { guardRequest } = require("../lib/request-guard");

async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Method not allowed" });
  }
  if (!guardRequest(request, response, { route: "embed", limitPerMinute: 30 })) return;
  const body = request.body || {};
  const text = String(body.text || "").slice(0, 24000);
  if (!text) return response.status(400).json({ error: "text is required" });
  try {
    const embedding = await embedWithOpenSource(text);
    if (!embedding) return response.status(503).json({ error: "Embedding model is not configured" });
    response.setHeader("Cache-Control", "no-store");
    return response.status(200).json({ embedding, model: process.env.EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL, dimensions: embedding.length });
  } catch (error) {
    return response.status(502).json({ error: error.message || "Embedding failed" });
  }
}

module.exports = handler;
