// Local stand-in for the Vercel deployment, for browser end-to-end tests.
//   node tests/e2e/server.mjs            (PORT defaults to 4173)
// - Serves static files from the repo root with the response headers declared
//   in vercel.json (including the CSP), so CSP problems show up locally.
// - Routes /api/<name> to the real handler in api/<name>.js with a parsed JSON
//   body and a minimal status()/json() response shim, like Vercel's Node runtime.
// - Rejects bodies over 4.5MB with 413, like Vercel's request body limit.
// - Test hook: POST /__e2e/fault {"route":"retrieve","status":429,"retryAfter":7,"count":1}
//   makes the next `count` calls to that route answer with `status` instead.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PORT = Number(process.env.PORT) || 4173;
const BODY_LIMIT = 4.5 * 1024 * 1024;
const require = createRequire(import.meta.url);
const vercel = JSON.parse(await readFile(join(ROOT, "vercel.json"), "utf8"));
const headerRules = (vercel.headers || []).map((rule) => ({ pattern: new RegExp(`^${rule.source}$`), headers: rule.headers }));
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8", ".md": "text/markdown; charset=utf-8"
};
const API_ROUTES = new Set(["retrieve", "generate", "embed", "health"]);
const faults = new Map();

function applyVercelHeaders(pathname, response) {
  for (const rule of headerRules) {
    if (rule.pattern.test(pathname)) rule.headers.forEach(({ key, value }) => response.setHeader(key, value));
  }
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) reject(Object.assign(new Error("Payload too large"), { status: 413 }));
      else chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function addShim(response) {
  response.status = (code) => { response.statusCode = code; return response; };
  response.json = (value) => {
    if (!response.getHeader("Content-Type")) response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.end(JSON.stringify(value));
    return response;
  };
  return response;
}

async function handleApi(name, request, response, url) {
  addShim(response);
  const fault = faults.get(name);
  if (fault && fault.count > 0) {
    fault.count -= 1;
    if (fault.retryAfter !== undefined) response.setHeader("Retry-After", String(fault.retryAfter));
    return response.status(fault.status).json({ error: `Injected ${fault.status}` });
  }
  let raw = "";
  try {
    raw = await readBody(request);
  } catch (error) {
    request.resume();
    response.setHeader("Connection", "close");
    return response.status(error.status || 400).json({ error: error.message });
  }
  let body = {};
  if (raw && /json/i.test(request.headers["content-type"] || "")) {
    try { body = JSON.parse(raw); } catch { return response.status(400).json({ error: "Invalid JSON" }); }
  }
  request.body = body;
  request.query = Object.fromEntries(url.searchParams);
  const handler = require(join(ROOT, "api", `${name}.js`));
  try {
    await handler(request, response);
  } catch (error) {
    if (!response.headersSent) response.status(500).json({ error: String(error?.message || error) });
  }
}

async function handleStatic(pathname, response) {
  const relative = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  const file = normalize(join(ROOT, relative));
  if (!file.startsWith(ROOT) || file.split(sep).some((part) => part.startsWith(".") && part.length > 1)) {
    response.statusCode = 404;
    return response.end("Not found");
  }
  try {
    if (!(await stat(file)).isFile()) throw new Error("not a file");
    const data = await readFile(file);
    response.setHeader("Content-Type", TYPES[extname(file)] || "application/octet-stream");
    response.end(data);
  } catch {
    response.statusCode = 404;
    response.end("Not found");
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  applyVercelHeaders(url.pathname, response);
  if (url.pathname === "/__e2e/fault" && request.method === "POST") {
    const spec = JSON.parse(await readBody(request) || "{}");
    faults.set(spec.route, { status: Number(spec.status), retryAfter: spec.retryAfter, count: Number(spec.count) || 1 });
    response.setHeader("Content-Type", "application/json");
    return response.end(JSON.stringify({ ok: true }));
  }
  const api = url.pathname.match(/^\/api\/([a-z-]+)\/?$/);
  if (api) {
    if (!API_ROUTES.has(api[1])) {
      response.statusCode = 404;
      return response.end("Not found");
    }
    return handleApi(api[1], request, response, url);
  }
  return handleStatic(url.pathname, response);
});

server.listen(PORT, "127.0.0.1", () => {
  const generation = process.env.AI_GATEWAY_API_KEY ? "configured" : "not configured";
  console.log(`e2e server on http://localhost:${PORT} (generation ${generation})`);
});
