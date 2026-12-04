import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import zlib from "node:zlib";

vm.runInThisContext(await readFile(new URL("../js/docx.js", import.meta.url), "utf8"), { filename: "js/docx.js" });
const extract = globalThis.extractDocxText;
assert.equal(typeof extract, "function", "js/docx.js must declare a global extractDocxText");

// Minimal ZIP writer: method 0 (stored) or 8 (deflate); `descriptor` sets flag bit 3, zeroes the
// local-header sizes and writes a data descriptor after the data, as Word and Google Docs do.
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function zip(files, { flags = 0 } = {}) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const raw = Buffer.from(file.data);
    const method = file.method ?? 8;
    const data = file.compressed ?? (method === 8 ? zlib.deflateRawSync(raw) : raw);
    const crc = crc32(raw);
    const entryFlags = flags | (file.descriptor ? 8 : 0) | 0x800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entryFlags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(file.descriptor ? 0 : crc, 14);
    local.writeUInt32LE(file.descriptor ? 0 : data.length, 18);
    local.writeUInt32LE(file.descriptor ? 0 : raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const parts = [local, name, data];
    if (file.descriptor) {
      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc, 4);
      descriptor.writeUInt32LE(data.length, 8);
      descriptor.writeUInt32LE(raw.length, 12);
      parts.push(descriptor);
    }
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(entryFlags, 8);
    header.writeUInt16LE(method, 10);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(raw.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, name);
    for (const part of parts) { chunks.push(part); offset += part.length; }
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, directory, end]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const documentXml = (body) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`;
const p = (...runs) => `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>${runs.join("")}</w:p>`;
const r = (text) => `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const cell = (text) => `<w:tc><w:tcPr><w:tcW w:w="2000"/></w:tcPr>${p(r(text))}</w:tc>`;
const contentTypes = { name: "[Content_Types].xml", data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' };

const body = [
  p(r("Refund policy overview")),
  p(r("Name"), "<w:r><w:tab/></w:r>", r("Value")),
  p(r("Line one"), "<w:r><w:br/></w:r>", r("Line two")),
  `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${cell("Plan")}${cell("Price")}</w:tr><w:tr>${cell("Pro")}${cell("$20 &amp; up")}</w:tr></w:tbl>`,
  p(r("Tom &amp; Jerry &lt;3 &quot;caf&#233;&quot; &#x1F600; &apos;ok&apos;")),
  p(r("Kept "), '<w:del w:id="1" w:author="A"><w:r><w:delText>removed words</w:delText></w:r></w:del>', '<w:ins w:id="2" w:author="A"><w:r><w:t>inserted words</w:t></w:r></w:ins>'),
  p(r("See "), '<w:hyperlink r:id="rId5" xmlns:r="x"><w:r><w:t>the help center</w:t></w:r></w:hyperlink>', r(" for details.")),
  p('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "https://example.com" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>', r("Field link text"), '<w:r><w:fldChar w:fldCharType="end"/></w:r>'),
  p('<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><w:txbxContent>', p(r("Boxed note")), '</w:txbxContent></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent>', p(r("Boxed note")), "</w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r>"),
  p(),
  p(r("Last paragraph."))
].join("");

const footnotes = `<?xml version="1.0"?><w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:id="1">${p(r("Footnote: prices exclude tax."))}</w:footnote></w:footnotes>`;
const header = `<?xml version="1.0"?><w:hdr ${W}>${p(r("CONFIDENTIAL HEADER"))}</w:hdr>`;

// Word/Google style: deflate, data descriptor, zero sizes in local headers, document.xml not first.
const docx = zip([
  contentTypes,
  { name: "word/header1.xml", data: header, descriptor: true },
  { name: "word/document.xml", data: documentXml(body), descriptor: true },
  { name: "word/footnotes.xml", data: footnotes, method: 0 }
]);
const text = await extract(new Blob([docx]));
const expected = [
  "Refund policy overview",
  "Name\tValue",
  "Line one\nLine two",
  "Plan\tPrice",
  "Pro\t$20 & up",
  "Tom & Jerry <3 \"café\" \u{1F600} 'ok'",
  "Kept inserted words",
  "See the help center for details.",
  "Field link text",
  "Boxed note",
  "",
  "Last paragraph.",
  "",
  "Footnote: prices exclude tax."
].join("\n");
assert.equal(text, expected);
assert.ok(!text.includes("removed words"), "Tracked deletions must be skipped");
assert.ok(!text.includes("HYPERLINK"), "Field instructions must be skipped");
assert.ok(!text.includes("CONFIDENTIAL HEADER"), "Headers are not indexed");

// Stored entry, ArrayBuffer and Uint8Array inputs.
const stored = zip([{ name: "word/document.xml", data: documentXml(p(r("Stored entry text"))), method: 0 }]);
assert.equal(await extract(stored.buffer.slice(stored.byteOffset, stored.byteOffset + stored.length)), "Stored entry text");
assert.equal(await extract(new Uint8Array(stored)), "Stored entry text");

// Non-ZIP and non-DOCX inputs.
await assert.rejects(extract(new Blob(["just some text that is not a zip archive"])), /not a DOCX \(not a ZIP archive\)/);
await assert.rejects(extract(new Blob([Buffer.from("d0cf11e0a1b11ae1" + "00".repeat(40), "hex")])), /legacy \.doc/);
await assert.rejects(extract(zip([contentTypes, { name: "xl/workbook.xml", data: "<workbook/>" }])), /no word\/document\.xml/);
await assert.rejects(extract(docx.subarray(0, docx.length - 30)), /damaged/);

// Encrypted entries are rejected rather than misread.
await assert.rejects(extract(zip([{ name: "word/document.xml", data: documentXml(p(r("secret"))) }], { flags: 1 })), /encrypted/);

// ZIP64 marker in the end-of-central-directory record.
const zip64 = Buffer.from(stored);
zip64.writeUInt32LE(0xffffffff, zip64.length - 6);
await assert.rejects(extract(zip64), /ZIP64/);

// Corrupt deflate data inside an otherwise valid archive.
await assert.rejects(extract(zip([{ name: "word/document.xml", data: "x", compressed: Buffer.from([0xff, 0xff, 0xff, 0xff]) }])), /could not be decompressed/);

// Decompressed-size cap: ~48MB of XML compresses to ~100KB. The deflate stream is cut short, so
// inflating to the end would throw; stopping at the cap returns the leading text instead.
const paragraph = p(r("Highly repetitive paragraph about refunds."));
const huge = documentXml(paragraph.repeat(Math.ceil(48 * 1024 * 1024 / paragraph.length)));
const hugeDeflated = zlib.deflateRawSync(Buffer.from(huge), { level: 9 });
const cut = hugeDeflated.subarray(0, Math.floor(hugeDeflated.length * 0.9));
const bomb = zip([{ name: "word/document.xml", data: huge, compressed: cut, descriptor: true }]);
const started = performance.now();
const capped = await extract(bomb);
const elapsed = performance.now() - started;
const lines = capped.split("\n");
assert.ok(lines.length > 1000, "Capped extraction should still return the leading text");
assert.ok(capped.length < 8 * 1024 * 1024 / 4, `Capped text unexpectedly large: ${capped.length}`);
assert.ok(lines.slice(0, -1).every((line) => line === "Highly repetitive paragraph about refunds."), "Capped text must be clean paragraphs");
assert.ok(elapsed < 5000, `Capped extraction took ${Math.round(elapsed)}ms`);
await assert.rejects(extract(bomb, { maxXmlBytes: 64 * 1024 * 1024 }), /could not be decompressed/, "Without the cap the truncated stream is inflated to its broken end");
const small = await extract(bomb, { maxXmlBytes: 4096 });
assert.ok(small.length > 0 && small.length < 4096, "A smaller cap stops sooner");

console.log("docx extraction tests passed");
