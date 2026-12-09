function handler(request, response) {
  response.setHeader("Cache-Control", "no-store");
  return response.status(200).json({
    status: "ok",
    service: "knowledgebot-retrieval",
    timestamp: new Date().toISOString(),
    // Short commit id of this deployment, so a bug report can say which build it was.
    version: String(process.env.VERCEL_GIT_COMMIT_SHA || "").slice(0, 7) || "dev",
    configured: {
      generation: Boolean(process.env.AI_GATEWAY_API_KEY),
      embedding: Boolean(process.env.EMBEDDING_API_URL && (process.env.EMBEDDING_API_KEY || process.env.AI_GATEWAY_API_KEY))
    }
  });
}

module.exports = handler;
