#!/usr/bin/env python3
"""Browser end-to-end smoke test for KnowledgeBot Studio.

    python3 tests/e2e/smoke.py

Needs Node, Python Playwright (`pip install playwright`) and Chrome or Chromium
(set CHROME_PATH to pick a binary; otherwise /usr/bin/google-chrome, then
Playwright's own Chromium). Port 4173 must be free: the API origin check allows
http://localhost:4173.

Runs the core path twice against tests/e2e/server.mjs (static files with the
vercel.json headers, including the CSP, and the real api/ handlers):
  A. no model env vars: server retrieval is lexical, generation is not configured;
  B. AI_GATEWAY_* and EMBEDDING_API_URL pointed at tests/e2e/fake-model.mjs, so
     the generation prompt and output parsing run for real.
Each mode: first load without console errors or CSP violations, upload a .txt
and a .docx, ask answerable, table-row and unanswerable questions, check the
trace and review queue, reload and check that everything persisted, then check
the label shown when the server answers 429. Exits non-zero on any failure.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
BASE = "http://localhost:4173"
MODEL_PORT = 4199
failures = []


def check(condition, message):
    print(("  ok   " if condition else "  FAIL ") + message)
    if not condition:
        failures.append(message)


def write_fixtures(directory):
    (directory / "refund-policy.txt").write_text(
        "Refund policy\n\nCustomers can request a refund within 30 days of purchase.\n"
        "Refunds over 200 SGD need manager approval.\n"
    )

    def paragraph(text):
        return f'<w:p><w:r><w:t xml:space="preserve">{text}</w:t></w:r></w:p>'

    def row(*cells):
        return "<w:tr>" + "".join(f"<w:tc>{paragraph(cell)}</w:tc>" for cell in cells) + "</w:tr>"

    document = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
        + paragraph("Returns operations handbook")
        + paragraph("The courier collects returns every Tuesday.")
        + "<w:tbl>" + row("Region", "Returns warehouse") + row("Johor", "Pasir Gudang warehouse")
        + row("Penang", "Bayan Lepas warehouse") + "</w:tbl></w:body></w:document>"
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    )
    with zipfile.ZipFile(directory / "returns-handbook.docx", "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", content_types)
        archive.writestr("word/document.xml", document)
    return [str(directory / "refund-policy.txt"), str(directory / "returns-handbook.docx")]


def port_open(port):
    with socket.socket() as probe:
        probe.settimeout(0.2)
        return probe.connect_ex(("127.0.0.1", port)) == 0


def start(script, env, port):
    process = subprocess.Popen(["node", str(ROOT / "tests/e2e" / script)], cwd=ROOT, env=env,
                               stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    for _ in range(100):
        if port_open(port):
            return process
        if process.poll() is not None:
            raise RuntimeError(f"{script} exited: {process.stderr.read()}")
        time.sleep(0.05)
    process.kill()
    raise RuntimeError(f"{script} did not start on port {port}")


def chrome_path():
    if os.environ.get("CHROME_PATH"):
        return os.environ["CHROME_PATH"]
    for candidate in ("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"):
        if Path(candidate).exists():
            return candidate
    return None


def post_json(url, body):
    request = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json"})
    urllib.request.urlopen(request).read()


def run_mode(browser, mode, files):
    print(f"\nMode {mode}: " + ("generation via fake model" if mode == "B" else "no model configured"))
    context = browser.new_context(viewport={"width": 1366, "height": 900})
    # Init scripts run outside the page CSP; this reports every violation to the console.
    context.add_init_script(
        "document.addEventListener('securitypolicyviolation', (event) => "
        "console.error(`CSP violation: ${event.violatedDirective} ${event.blockedURI}`));"
    )
    page = context.new_page()
    errors = []
    page.on("console", lambda message: message.type == "error" and errors.append(message.text))
    page.on("pageerror", lambda error: errors.append(f"pageerror: {error}"))

    def ask(question):
        page.fill("#chat-input", question)
        page.press("#chat-input", "Enter")
        page.wait_for_selector("#chat-form[data-busy=false]", state="attached", timeout=40000)
        page.wait_for_timeout(250)
        return page.evaluate("""() => ({
          answer: [...document.querySelectorAll('.bot-message .message-content p')].at(-1).textContent,
          badge: document.querySelector('.trace-heading .badge').textContent,
          path: document.querySelector('.timeline-item small').textContent
        })""")

    page.goto(BASE + "/")
    page.wait_for_load_state("networkidle")
    registrations = page.evaluate("navigator.serviceWorker.ready.then(() => navigator.serviceWorker.getRegistrations()).then((list) => list.length)")
    check(registrations >= 1, "service worker registered")

    page.click(".nav-item[data-route=knowledge]")
    page.set_input_files("#file-input", files)
    page.wait_for_function("() => [...document.querySelectorAll('#source-list .badge')].filter((b) => b.textContent === 'Indexed').length === 2", timeout=10000)
    check(True, "uploaded .txt and .docx are indexed")

    page.click(".nav-item[data-route=chatbots]")
    page.click("[data-default-bot-chat]")
    expected_generation = "Generation: gpt-oss" if mode == "B" else "Generation: no model (quoted from evidence)"

    result = ask("How long do customers have to request a refund?")
    check("30 days" in result["answer"] and result["badge"] == "Grounded", f"answerable question grounded: {result['answer'][:80]!r}")
    check("Retrieval: server" in result["path"] and expected_generation in result["path"], f"trace path: {result['path']!r}")

    result = ask("Which warehouse is in Penang?")
    check("Bayan Lepas" in result["answer"] and result["badge"] == "Grounded", f"DOCX table row answered: {result['answer'][:80]!r}")

    result = ask("What is the capital of France?")
    check(result["badge"] == "Abstained", f"unanswerable question abstained: {result['answer'][:80]!r}")
    pending = page.evaluate("state.reviews.filter((review) => review.status === 'pending').map((review) => review.question)")
    check("What is the capital of France?" in pending, "abstained question is in the review queue")

    if mode == "B":
        log = json.load(urllib.request.urlopen(f"http://127.0.0.1:{MODEL_PORT}/__log"))
        prompts = [entry["body"]["messages"][-1]["content"] for entry in log if entry["url"].endswith("/chat/completions")]
        check(any('<passage id="1" source="refund-policy.txt">' in prompt and "<question>" in prompt for prompt in prompts),
              "generation prompt carries <passage> and <question> elements")
        check(any(entry["url"].endswith("/embeddings") for entry in log), "embeddings endpoint was called")

    page.reload()
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(300)
    persisted = page.evaluate("""() => ({
      sources: state.sources.map((source) => [source.name, source.status, (source.content || '').length > 0]),
      messages: document.querySelectorAll('#chat-messages .message').length,
      traces: document.querySelectorAll('#trace-rows .trace-row').length
    })""")
    check(sorted(persisted["sources"]) == [["refund-policy.txt", "Indexed", True], ["returns-handbook.docx", "Indexed", True]],
          f"sources and their text persisted: {persisted['sources']}")
    check(persisted["messages"] == 7, f"chat history persisted ({persisted['messages']} messages incl. greeting)")
    check(persisted["traces"] == 3, f"traces persisted ({persisted['traces']})")
    result = ask("When does the courier collect returns?")
    check("Tuesday" in result["answer"], f"answers from reloaded DOCX text: {result['answer'][:80]!r}")

    check(not errors, f"no console errors or CSP violations {errors[:3]}")

    post_json(BASE + "/__e2e/fault", {"route": "retrieve", "status": 429, "retryAfter": 7})
    result = ask("How long do customers have to request a refund?")
    check("local fallback (rate limited, retry in 7s)" in result["path"] and "30 days" in result["answer"],
          f"429 falls back locally with its label: {result['path']!r}")

    errors.clear()  # the forced 429 above logs a console error by design
    # A pasted Chinese source: text without spaces is searchable, and the answer is framed in Chinese.
    page.evaluate("navigate('knowledge')")
    page.click('[data-action="paste-text"]')
    page.fill("#paste-name", "请假制度")
    page.fill("#paste-content", "全职员工每年享有18天年假。病假连续两天以上需要提供医生证明。")
    page.click(".paste-modal button[type=submit]")
    page.wait_for_timeout(300)
    check(page.evaluate("state.sources[0].name === '请假制度' && state.sources[0].status === 'Indexed'"), "pasted text becomes an indexed source")
    page.evaluate("navigate('chat')")
    result = ask("年假有多少天？")
    if mode == "A":
        check("18天年假" in result["answer"] and result["answer"].startswith("根据已连接的资料"), f"Chinese question answered in Chinese: {result['answer'][:60]!r}")
    else:
        check(bool(result["answer"]), "Chinese question handled with a model configured")
    check(not errors, f"no console errors after paste and Chinese question {errors[:3]}")

    # A real PDF (printed by the browser itself): pdf.js must load and run under the CSP.
    maker = context.new_page()
    maker.set_content("<h1>Travel Policy</h1><h2>Hotels</h2><p>The nightly hotel cap is 220 SGD in Singapore and 180 USD elsewhere.</p>")
    pdf_path = str(Path(files[0]).parent / "travel-policy.pdf")
    maker.pdf(path=pdf_path)
    maker.close()
    page.evaluate("navigate('knowledge')")
    page.set_input_files("#file-input", pdf_path)
    for _ in range(60):  # polling: wait_for_function would need eval, which the page's CSP forbids
        if page.evaluate("state.sources.some((source) => source.name === 'travel-policy.pdf')"):
            break
        page.wait_for_timeout(500)
    pdf_source = page.evaluate("state.sources.find((source) => source.name === 'travel-policy.pdf')")
    check(pdf_source["status"] == "Indexed" and "220 SGD" in pdf_source["content"], f"PDF text extracted in the browser: {pdf_source['detail']!r}")
    check(not errors, f"no console errors or CSP violations while reading a PDF {errors[:3]}")
    context.close()


def main():
    if port_open(4173) or port_open(MODEL_PORT):
        print("Port 4173 or 4199 is already in use; stop the other server first.")
        return 2
    temp = Path(tempfile.mkdtemp(prefix="kb-e2e-"))
    processes = []
    try:
        files = write_fixtures(temp)
        base_env = {key: value for key, value in os.environ.items()
                    if not key.startswith(("AI_GATEWAY_", "EMBEDDING_", "GPT_OSS_", "GENERATION_", "RATE_LIMIT", "ALLOWED_ORIGINS"))}
        model_env = {**base_env, "PORT": str(MODEL_PORT)}
        mode_b_env = {**base_env, "AI_GATEWAY_API_KEY": "e2e-test-key",
                      "AI_GATEWAY_BASE_URL": f"http://127.0.0.1:{MODEL_PORT}/v1",
                      "EMBEDDING_API_URL": f"http://127.0.0.1:{MODEL_PORT}/v1/embeddings"}
        with sync_playwright() as playwright:
            executable = chrome_path()
            browser = playwright.chromium.launch(
                executable_path=executable,
                args=["--no-sandbox", "--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-component-update"],
            )
            for mode, env in (("A", base_env), ("B", mode_b_env)):
                if mode == "B":
                    processes.append(start("fake-model.mjs", model_env, MODEL_PORT))
                server = start("server.mjs", env, 4173)
                processes.append(server)
                try:
                    run_mode(browser, mode, files)
                except Exception as error:  # a timeout or crash is a failure, not a stack trace
                    check(False, f"mode {mode} stopped: {error}")
                finally:
                    server.terminate()
                    server.wait(timeout=5)
            browser.close()
    finally:
        for process in processes:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=5)
        shutil.rmtree(temp, ignore_errors=True)
    print(f"\n{'FAILED: ' + str(len(failures)) + ' check(s)' if failures else 'All e2e checks passed.'}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
