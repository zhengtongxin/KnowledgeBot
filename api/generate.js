const { generateWithGptOss } = require("../lib/model-provider");
const { guardRequest } = require("../lib/request-guard");
const { validateGenerateBody } = require("../lib/validate-generate");

async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Method not allowed" });
  }
  if (!guardRequest(request, response, { route: "generate", limitPerMinute: 10 })) return;
  const parsed = validateGenerateBody(request.body);
  if (!parsed.ok) return response.status(400).json({ error: parsed.error });
  try {
    const result = await generateWithGptOss(parsed.value);
    if (!result) return response.status(503).json({ error: "GPT-OSS is not configured" });
    response.setHeader("Cache-Control", "no-store");
    return response.status(200).json(result);
  } catch (error) {
    return response.status(502).json({ error: error.message || "Generation failed" });
  }
}

module.exports = handler;
