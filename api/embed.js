const { embedWithOpenSource } = require("../lib/model-provider");

async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Method not allowed" });
  }
  const body = request.body || {};
  const text = String(body.text || "").slice(0, 200000);
  if (!text) return response.status(400).json({ error: "text is required" });
  try {
    const embedding = await embedWithOpenSource(text, body.model);
    if (!embedding) return response.status(503).json({ error: "Embedding model is not configured" });
    response.setHeader("Cache-Control", "no-store");
    return response.status(200).json({ embedding, model: body.model || process.env.EMBEDDING_MODEL || "bge-m3", dimensions: embedding.length });
  } catch (error) {
    return response.status(502).json({ error: error.message || "Embedding failed" });
  }
}

module.exports = handler;
