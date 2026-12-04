// Tiny deterministic OpenAI-compatible model server for browser e2e tests.
//   node tests/e2e/fake-model.mjs        (PORT defaults to 4199)
// POST /v1/chat/completions
//   - Generation prompt: picks the <passage> sharing the most question words.
//     With a match it answers "From <source>: <passage text>"; with none it
//     answers "INSUFFICIENT_EVIDENCE: ..." (the format api/retrieve.js parses).
//   - Pronoun-rewrite prompt: echoes the <text> body unchanged.
// POST /v1/embeddings: hashed bag-of-words vectors (64 dims), deterministic.
// GET /__log: the last requests received, so a test can inspect prompts.
import { createServer } from "node:http";

const PORT = Number(process.env.PORT) || 4199;
const STOP = new Set(["what", "which", "does", "with", "from", "that", "this", "have", "about", "there", "their", "when", "where", "who", "how", "the", "and", "for", "are", "our", "you", "your", "say", "says"]);
const log = [];

const words = (text) => String(text || "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2 && !STOP.has(word)).map((word) => word.replace(/s$/, ""));

function generate(messages) {
  const system = messages[0]?.content || "";
  const user = messages[messages.length - 1]?.content || "";
  if (/^Rewrite the text/.test(system)) return (user.match(/<text>\n([\s\S]*)\n<\/text>/) || [, user])[1];
  const question = (user.match(/<question>\n([\s\S]*?)\n<\/question>/) || [, ""])[1];
  const passages = [...user.matchAll(/<passage id="(\d+)" source="([^"]*)">\n([\s\S]*?)\n<\/passage>/g)]
    .map(([, id, source, text]) => ({ id, source, text }));
  const asked = new Set(words(question));
  let best = null;
  for (const passage of passages) {
    const overlap = new Set(words(passage.text).filter((word) => asked.has(word))).size;
    if (overlap >= 2 && (!best || overlap > best.overlap)) best = { ...passage, overlap };
  }
  if (!best) return "INSUFFICIENT_EVIDENCE: The passages do not cover this question.";
  return `From ${best.source}: ${best.text}`;
}

function embed(text) {
  const vector = new Array(64).fill(0);
  for (const word of words(text)) {
    let hash = 0;
    for (const character of word) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
    vector[hash % 64] += 1;
  }
  return vector;
}

createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const send = (status, value) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (request.method === "GET" && request.url === "/__log") return send(200, log);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return send(400, { error: "bad json" }); }
    log.push({ url: request.url, auth: Boolean(request.headers.authorization), body });
    if (log.length > 50) log.shift();
    if (request.url === "/v1/chat/completions") {
      const content = generate(body.messages || []);
      return send(200, { choices: [{ message: { role: "assistant", content } }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } });
    }
    if (request.url === "/v1/embeddings") {
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return send(200, { data: inputs.map((input, index) => ({ index, embedding: embed(input) })) });
    }
    return send(404, { error: "not found" });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`fake model on http://127.0.0.1:${PORT}`));
