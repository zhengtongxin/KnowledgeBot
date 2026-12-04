// DOCX text extraction without dependencies: parse the ZIP central directory, inflate the
// WordprocessingML parts with DecompressionStream, and scan the XML for text runs.
// The app indexes the first 200K characters, so inflation stops at DOCX_XML_LIMIT bytes of XML
// (WordprocessingML is typically 5-40x larger than its text) instead of inflating a zip bomb.
const DOCX_XML_LIMIT = 8 * 1024 * 1024;
const DOCX_INFLATE_CHUNK = 4 * 1024;
const DOCX_WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

async function extractDocxText(input, options = {}) {
  const bytes = await docxBytes(input);
  const entries = docxEntries(bytes);
  const main = entries.get("word/document.xml");
  if (!main) throw new Error("This file has no word/document.xml, so it is not a Word document");
  let budget = Number.isFinite(options.maxXmlBytes) ? options.maxXmlBytes : DOCX_XML_LIMIT;
  const parts = [];
  // Footnotes and endnotes carry real content; headers and footers are skipped as repeated boilerplate.
  for (const name of ["word/document.xml", "word/footnotes.xml", "word/endnotes.xml"]) {
    const entry = entries.get(name);
    if (!entry || budget <= 0) continue;
    const xml = await docxEntryText(bytes, entry, budget);
    budget -= xml.byteLength;
    const text = docxXmlToText(new TextDecoder("utf-8").decode(xml));
    if (text) parts.push(text);
  }
  return parts.join("\n\n");
}

async function docxBytes(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input && typeof input.arrayBuffer === "function") return new Uint8Array(await input.arrayBuffer());
  throw new Error("Expected a File, Blob or ArrayBuffer");
}

function docxEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (offset) => view.getUint32(offset, true);
  const u16 = (offset) => view.getUint16(offset, true);
  if (bytes.length >= 4 && u32(0) === 0xe011cfd0) throw new Error("This is a password-protected or legacy .doc file, not a DOCX");
  if (bytes.length < 22 || u32(0) !== 0x04034b50) throw new Error("This file is not a DOCX (not a ZIP archive)");
  let eocd = -1;
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 22 - 0xffff); offset -= 1) {
    if (u32(offset) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) throw new Error("This DOCX is damaged (ZIP directory not found)");
  const count = u16(eocd + 10);
  const size = u32(eocd + 12);
  const start = u32(eocd + 16);
  if ((eocd >= 20 && u32(eocd - 20) === 0x07064b50) || count === 0xffff || size === 0xffffffff || start === 0xffffffff) {
    throw new Error("ZIP64 DOCX files are not supported");
  }
  if (u16(eocd + 4) || u16(eocd + 6)) throw new Error("Multi-part ZIP archives are not supported");
  if (start + size > eocd) throw new Error("This DOCX is damaged (ZIP directory out of range)");
  const names = new TextDecoder("utf-8");
  const entries = new Map();
  let offset = start;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > eocd || u32(offset) !== 0x02014b50) throw new Error("This DOCX is damaged (bad ZIP directory entry)");
    const nameLength = u16(offset + 28);
    const name = names.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    entries.set(name.replace(/\\/g, "/").toLowerCase(), {
      name,
      flags: u16(offset + 8),
      method: u16(offset + 10),
      compressedSize: u32(offset + 20),
      size: u32(offset + 24),
      localOffset: u32(offset + 42)
    });
    offset += 46 + nameLength + u16(offset + 30) + u16(offset + 32);
  }
  return entries;
}

async function docxEntryText(bytes, entry, limit) {
  if (entry.flags & 1) throw new Error(`${entry.name} is encrypted; password-protected DOCX files are not supported`);
  if (entry.compressedSize === 0xffffffff || entry.size === 0xffffffff || entry.localOffset === 0xffffffff) {
    throw new Error("ZIP64 DOCX files are not supported");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const local = entry.localOffset;
  if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) throw new Error(`This DOCX is damaged (${entry.name} not found)`);
  // Sizes come from the central directory: local headers hold zeros when the data-descriptor flag is set.
  const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length) throw new Error(`This DOCX is damaged (${entry.name} is truncated)`);
  const data = bytes.subarray(dataStart, dataEnd);
  if (entry.method === 0) return data.subarray(0, Math.min(data.length, limit));
  if (entry.method !== 8) throw new Error(`${entry.name} uses unsupported ZIP compression (method ${entry.method})`);
  return docxInflate(data, limit, entry.name);
}

async function docxInflate(data, limit, name) {
  let offset = 0;
  // Feed small slices so one slice can expand to at most ~4MB (deflate tops out near 1032:1) before the cap check.
  const source = new ReadableStream({
    pull(controller) {
      if (offset >= data.length) controller.close();
      else controller.enqueue(data.slice(offset, offset += DOCX_INFLATE_CHUNK));
    }
  }, { highWaterMark: 0 });
  const reader = source.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = Math.min(value.length, limit - total);
      chunks.push(take === value.length ? value : value.subarray(0, take));
      total += take;
    }
  } catch {
    throw new Error(`This DOCX is damaged (${name} could not be decompressed)`);
  }
  if (total >= limit) reader.cancel().catch(() => {});
  const result = new Uint8Array(total);
  let position = 0;
  chunks.forEach((chunk) => { result.set(chunk, position); position += chunk.length; });
  return result;
}

function docxDecodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|quot|apos);/g, (match, entity) => {
    if (entity[0] !== "#") return { lt: "<", gt: ">", amp: "&", quot: "\"", apos: "'" }[entity];
    const code = entity[1] === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : "�";
  });
}

// A purpose-built scan of WordprocessingML: only w:t text counts (never w:delText or field instructions),
// paragraphs become lines, table cells are tab-separated and each table row is one line.
function docxXmlToText(xml) {
  const declared = xml.slice(0, 8192).match(new RegExp(`xmlns(?::([\\w.-]+))?="${DOCX_WORD_NS.replace(/[./]/g, "\\$&")}"`));
  const w = declared ? (declared[1] ? `${declared[1]}:` : "") : "w:";
  const tag = /<(\/?)([A-Za-z_][\w.:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>/g;
  const out = [];
  let inText = false;
  let skip = 0;
  let tabs = 0;
  const cells = [];
  let last = 0;
  let match;
  // Trims trailing spaces piece by piece: regex or indexing on one growing string would be quadratic.
  const trimEnd = () => {
    while (out.length) {
      const trimmed = out[out.length - 1].replace(/ +$/, "");
      if (trimmed) { out[out.length - 1] = trimmed; return; }
      out.pop();
    }
  };
  while ((match = tag.exec(xml))) {
    if (inText && !skip) out.push(docxDecodeEntities(xml.slice(last, match.index)));
    last = tag.lastIndex;
    if (match[5] !== undefined) {
      if (inText && !skip) out.push(match[5]);
      continue;
    }
    if (!match[2]) continue;
    const closing = match[1] === "/";
    const empty = match[4] === "/";
    const qname = match[2];
    const local = qname.slice(qname.indexOf(":") + 1);
    if (local === "Fallback" || qname === `${w}del` || qname === `${w}moveFrom`) {
      if (!empty) skip += closing ? -1 : 1;
      continue;
    }
    if (!qname.startsWith(w) || qname.length === w.length) continue;
    const name = qname.slice(w.length);
    if (name === "t") inText = !closing && !empty;
    else if (skip || closing && name !== "p" && name !== "tc" && name !== "tr" && name !== "tabs") continue;
    else if (name === "tabs") tabs += closing ? -1 : empty ? 0 : 1;
    else if ((name === "tab" && !tabs) || name === "ptab") out.push("\t");
    else if (name === "br" || name === "cr") out.push(cells.length ? " " : "\n");
    else if (name === "noBreakHyphen") out.push("-");
    else if (name === "p" && closing) {
      trimEnd();
      out.push(cells.length ? " " : "\n");
    } else if (name === "tr") {
      if (closing) { trimEnd(); out.push(cells.length > 1 ? " " : "\n"); cells.pop(); }
      else if (!empty) cells.push(0);
    } else if (name === "tc" && cells.length) {
      if (closing) trimEnd();
      else if (cells[cells.length - 1]++ > 0) out.push("\t");
    }
  }
  return out.join("").replace(/ +$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}
