const { generateWithGptOss } = require("../lib/model-provider");
const { guardRequest } = require("../lib/request-guard");

async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Method not allowed" });
  }
  if (!guardRequest(request, response, { route: "generate", limitPerMinute: 10 })) return;
  const body = request.body || {};
  try {
    const result = await generateWithGptOss({
      question: String(body.question || "").slice(0, 2000),
      evidence: Array.isArray(body.evidence) ? body.evidence.slice(0, 8) : [],
      trace: body.trace || {}
    });
    if (!result) return response.status(503).json({ error: "GPT-OSS is not configured" });
    response.setHeader("Cache-Control", "no-store");
    return response.status(200).json(result);
  } catch (error) {
    return response.status(502).json({ error: error.message || "Generation failed" });
  }
}

module.exports = handler;
