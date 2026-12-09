import { readFile } from "node:fs/promises";

// The frontend is split into classic scripts that share one global scope, loaded in this order.
export const APP_SCRIPTS = ["state", "ui", "knowledge", "retrieval", "chat", "docx", "pdf", "main"];

export async function loadAppSource() {
  const parts = await Promise.all(
    APP_SCRIPTS.map((name) => readFile(new URL(`../../js/${name}.js`, import.meta.url), "utf8"))
  );
  return parts.join("\n");
}
