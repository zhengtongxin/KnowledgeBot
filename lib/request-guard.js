// Shared guard for API routes that can spend model-provider credits.
//
// - Origin allowlist: browsers always send Origin on POST, so a cross-site page
//   cannot drive these endpoints. Requests without Origin (curl, server-to-server)
//   are still allowed but are rate limited like everyone else.
// - Per-client fixed-window rate limit, keyed by the client IP Vercel forwards.
//
// The limiter is in-memory, so it is per function instance: it stops bursts from
// a single client but is not a global quota. For a hard ceiling, also set a
// spend limit on the AI Gateway and/or a Vercel Firewall rate-limit rule.

const DEFAULT_ALLOWED_ORIGINS = [
  "https://knowledgebot-studio.vercel.app",
  "http://localhost:4173",
  "http://127.0.0.1:4173"
];
const WINDOW_MS = 60_000;
const MAX_TRACKED_CLIENTS = 5000;
const buckets = new Map();

function header(request, name) {
  const headers = request?.headers || {};
  const value = typeof headers.get === "function" ? headers.get(name) : headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function allowedOrigins() {
  const configured = String(process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return configured.length ? configured : DEFAULT_ALLOWED_ORIGINS;
}

function isOriginAllowed(origin) {
  if (!origin) return true;
  const normalized = String(origin).replace(/\/+$/, "");
  if (allowedOrigins().includes(normalized)) return true;
  // Vercel preview deployments of this project.
  if (process.env.ALLOW_VERCEL_PREVIEWS !== "false" && /^https:\/\/knowledgebot[a-z0-9-]*\.vercel\.app$/i.test(normalized)) return true;
  return false;
}

function clientKey(request) {
  const forwarded = header(request, "x-forwarded-for");
  const ip = (forwarded ? String(forwarded).split(",")[0] : header(request, "x-real-ip")) || request?.socket?.remoteAddress;
  return String(ip || "unknown").trim();
}

function takeToken(key, limit, now = Date.now()) {
  let bucket = buckets.get(key);
  if (!bucket || now - bucket.start >= WINDOW_MS) {
    bucket = { start: now, count: 0 };
    buckets.delete(key);
    buckets.set(key, bucket);
    if (buckets.size > MAX_TRACKED_CLIENTS) buckets.delete(buckets.keys().next().value);
  }
  bucket.count += 1;
  return {
    allowed: bucket.count <= limit,
    remaining: Math.max(0, limit - bucket.count),
    resetSeconds: Math.max(1, Math.ceil((bucket.start + WINDOW_MS - now) / 1000))
  };
}

// Returns true when the request may proceed; otherwise it has already responded.
function guardRequest(request, response, { route, limitPerMinute }) {
  const origin = header(request, "origin");
  if (!isOriginAllowed(origin)) {
    response.status(403).json({ error: "Origin not allowed" });
    return false;
  }
  const envLimit = Number(process.env.RATE_LIMIT_PER_MINUTE);
  const limit = Number.isFinite(envLimit) && envLimit > 0 ? envLimit : limitPerMinute;
  const result = takeToken(`${route}:${clientKey(request)}`, limit);
  response.setHeader("X-RateLimit-Limit", String(limit));
  response.setHeader("X-RateLimit-Remaining", String(result.remaining));
  if (!result.allowed) {
    response.setHeader("Retry-After", String(result.resetSeconds));
    response.status(429).json({ error: "Too many requests", retryAfterSeconds: result.resetSeconds });
    return false;
  }
  return true;
}

function resetRateLimits() {
  buckets.clear();
}

module.exports = { guardRequest, isOriginAllowed, resetRateLimits };
