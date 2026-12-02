function handler(request, response) {
  response.setHeader("Cache-Control", "no-store");
  return response.status(200).json({
    status: "ok",
    service: "knowledgebot-retrieval",
    timestamp: new Date().toISOString()
  });
}

module.exports = handler;
