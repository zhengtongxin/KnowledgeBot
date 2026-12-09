# KnowledgeBot Studio

KnowledgeBot Studio is a product prototype for turning growing business knowledge into grounded, answer-only chatbots.

Live site: https://knowledgebot-studio.vercel.app

## Current experience

- Workspace dashboard where every number is measured from this workspace (no preset figures)
- File upload (PDF, DOCX and text formats, all read in the browser), pasted-text sources and a loadable sample handbook; no external connectors
- A question about a section ("What does the handbook say about leave?") is answered from that section
- Golden questions run through the same path as the chat and can be written by hand; traces expand to show the answer and its passages
- Word forms match by stem ("approves" finds "approved", "submit" finds "submitted"); a synonym for only part of a question is not treated as an answer
- Recent questions can be asked again from the chat page; sources can be sorted by name, size or date
- Trace export includes the answer, who wrote it and the trace id; review items show the answer being reviewed
- First-run guide, `/` to jump to the question box, Enter to send and Shift+Enter for a new line
- Questions and sources in any script; Chinese, Japanese and Korean text is indexed as character pairs and answered in Chinese
- Chat answers show their sources, with ask-again, flag-for-review and Markdown export
- Chatbots are a name, a set of sources and a retrieval profile; nothing is inferred from a description
- Traces can be filtered and cleared; evaluations show a result per golden question
- Accessibility checked with axe-core on every page and dialog at desktop and phone sizes
- Phone layout with a labelled bottom navigation bar
- Browser-side retrieval for uploaded `.txt`, `.md`, `.csv`, `.json` and `.docx` content (DOCX text is extracted locally, with no library)
- Scanned PDFs (no text layer), images and audio are stored and listed as "Stored · not searchable"; there is no OCR or transcription
- Ephemeral server-side retrieval API with local fallback
- Persistent IndexedDB source storage with `localStorage` metadata fallback
- Recall, Balanced, and Precision retrieval profiles
- Persistent generated chatbots with independent source scopes
- Create and switch isolated workspaces with separate source and memory state
- Human review queue for low-confidence and abstained answers
- Context health and provenance metadata for source governance
- Gateway guardrails with PII redaction and log-only/enforce policy modes
- Grounded chat preview with an internal response trace
- Retrieval settings, command palette, evaluation exports, and trace exports
- Installable PWA shell; offline, answers fall back to in-browser keyword retrieval and API responses are never cached
- Embedded architecture, PRD, developer prompt, evaluation, and privacy documentation
- Embedded FDE Playbook covering agent architecture, Agentic RAG, evals, memory, gateways, and responsible AI

## Local preview

```bash
python3 -m http.server 4173
```

Open http://localhost:4173.

## Prototype boundary

The deployed site is an interactive front-end prototype. PDF, DOCX and text files up to 25MB are read locally in the browser (PDFs with pdf.js, vendored under `vendor/pdfjs`), with the first 200K characters indexed. DOCX extraction (`js/docx.js`) reads body text, tables, hyperlinks, tracked insertions, footnotes and endnotes, skips headers, footers and deleted text, and stops decompressing after 8MB of XML. PDF, images and audio are stored but not read, so they are not searchable; OCR, transcription and production ingestion are not implemented in the prototype. The production target is documented in the site's Docs section:

- Next.js and TypeScript
- PostgreSQL with pgvector
- S3-compatible object storage
- Redis-backed ingestion and evaluation jobs
- Provider-agnostic embedding, reranking, generation, OCR, and transcription adapters
- Tenant isolation, RBAC, encryption, deletion, export, and audit logging

## Open-source model configuration

The production adapter is designed around open-weight GPT-OSS generation and an OpenAI-compatible embedding service:

- `AI_GATEWAY_API_KEY`
- `AI_GATEWAY_BASE_URL` (default: `https://ai-gateway.vercel.sh/v1`)
- `GPT_OSS_MODEL` (default: `openai/gpt-oss-20b`)
- `EMBEDDING_API_URL`
- `EMBEDDING_API_KEY`
- `EMBEDDING_MODEL` (recommended: `alibaba/qwen3-embedding-8b`, an open-weights model with Nebius and DeepInfra routing through Vercel AI Gateway)
- `EMBEDDING_PROVIDER_ORDER` (recommended: `nebius,deepinfra`)
- `EMBEDDING_TIMEOUT_MS` (default `4500`): after a cold start, embedding every source can be slow. Past this budget the request answers with lexical retrieval and the embeddings finish in the background to warm the cache.
- `GENERATION_TIMEOUT_MS` (default `18000`): limit for the GPT-OSS call.

## API protection

The in-memory limiter only throttles bursts per function instance. For a hard ceiling, also configure (in the Vercel dashboard, not in code):

- a Vercel Firewall rate-limit rule on `/api/*`
- a spend limit on the AI Gateway key
- `ALLOWED_ORIGINS` for your production domains

`/api/generate` validates its body (`lib/validate-generate.js`): non-empty `question`, array `evidence` of whitelisted, size-capped fields, and a flat primitive-only `trace`.


`/api/retrieve`, `/api/generate` and `/api/embed` can spend model credits, so they share a guard in `lib/request-guard.js`:

- Browser requests from other origins get `403`. Allowed origins default to the production domain, this project's Vercel previews and `localhost:4173`; override with `ALLOWED_ORIGINS` (comma-separated) and disable previews with `ALLOW_VERCEL_PREVIEWS=false`.
- Each client IP is rate limited per route (retrieve 20/min, generate 10/min, embed 30/min; override all with `RATE_LIMIT_PER_MINUTE`), returning `429` with `Retry-After`.
- The embedding model is chosen by the server only; clients cannot request a different model.

The limiter is in memory, so it is per function instance. For a hard ceiling, also set a spend limit on the AI Gateway and a Vercel Firewall rate-limit rule.

When `AI_GATEWAY_API_KEY` is absent, the site keeps the deterministic retrieval composer as a safe fallback. When embedding configuration is available, `api/retrieve.js` batches and caches source embeddings, then blends cosine similarity with lexical and provenance scoring.

## Verification

The project has been checked with:

- JavaScript syntax validation
- Browser loading and console-error checks
- Navigation and command-palette tests
- LocalStorage persistence tests
- Retrieval-profile chat behavior tests
- Evaluation and trace export tests
- Live Vercel deployment checks

Run the local smoke suite with:

```bash
for f in js/*.js; do node --check "$f"; done
node tests/model-provider.test.mjs
node tests/embedding-retrieve.test.mjs
node tests/local-retrieval.test.mjs
node tests/docx-extract.test.mjs
node tests/api-retrieve.test.mjs
node tests/profile-retrieval.test.mjs
node tests/smoke.mjs
node tests/retrieval-eval.mjs
node tests/generic-entities.test.mjs
node tests/request-guard.test.mjs
node tests/conversation-generation.test.mjs
node tests/cold-start-pronouns.test.mjs
```

### Browser end-to-end smoke test (local only)

`tests/e2e/` drives the real app in Chrome against the real `api/` handlers. It is not part of CI, which has no browser. It needs Node, Python Playwright (`pip install playwright`) and Chrome or Chromium (`CHROME_PATH` to choose one), with ports 4173 and 4199 free:

```bash
python3 tests/e2e/smoke.py
```

It starts `tests/e2e/server.mjs` (static files with the `vercel.json` headers, including the CSP, and `/api/*` routed to the handlers) twice: once with no model configured, and once with generation and embeddings pointed at `tests/e2e/fake-model.mjs`, a deterministic OpenAI-compatible stand-in. Each run loads the app with no console errors or CSP violations, uploads a TXT and a DOCX, asks answerable and unanswerable questions, reloads to check persistence and checks the 429 fallback label. It exits non-zero on failure. `node tests/e2e/server.mjs` alone serves the app on http://localhost:4173 for manual testing.
