// Turn an uploaded file into plain text the agent can read, whatever agent it is.
// Text and code are kept as they are; .docx is unzipped and stripped; .pdf uses
// pdftotext when it is installed. Images and anything else are kept as-is, and
// the agent opens the original if it can.
import fs from "node:fs";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";

const TEXT_EXT = new Set([
  "md", "markdown", "txt", "text", "rst", "adoc", "csv", "tsv", "json", "jsonc", "yaml", "yml", "toml", "ini", "xml",
  "html", "htm", "css", "scss", "js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "rb", "go", "rs", "java", "kt", "swift",
  "c", "h", "cpp", "hpp", "cs", "php", "sh", "ps1", "sql", "graphql", "proto", "vue", "svelte", "env.example", "log",
]);
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);
const VIDEO_EXT = new Set(["mp4", "m4v", "mov", "webm", "mkv", "avi"]);

export const ext = (name) => (String(name).toLowerCase().match(/\.([a-z0-9.]+)$/)?.[1] || "").split(".").pop();

export function kindOf(name) {
  const e = ext(name);
  if (TEXT_EXT.has(e)) return "text";
  if (e === "docx") return "docx";
  if (e === "pdf") return "pdf";
  if (IMAGE_EXT.has(e)) return "image";
  if (VIDEO_EXT.has(e)) return "video";
  return "other";
}

// Is this buffer plausibly UTF-8 text (no NUL bytes, decodes cleanly)?
export function looksLikeText(buf) {
  const head = buf.subarray(0, 8192);
  if (head.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head);
    return true;
  } catch {
    return false;
  }
}

// Minimal ZIP reader: find one entry by name through the central directory.
export function unzipEntry(buf, wanted) {
  const EOCD = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad zip directory");
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    if (name === wanted) {
      const lNameLen = buf.readUInt16LE(local + 26);
      const lExtraLen = buf.readUInt16LE(local + 28);
      const start = local + 30 + lNameLen + lExtraLen;
      const data = buf.subarray(start, start + compSize);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: 64 * 1024 * 1024 });
      throw new Error(`unsupported zip method ${method}`);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`${wanted} not found`);
}

const decodeEntities = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");

export function docxToText(buf) {
  const xml = unzipEntry(buf, "word/document.xml").toString("utf8");
  return decodeEntities(
    xml
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<w:br[^>]*\/>/g, "\n")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<w:pStyle w:val="Heading(\d)"\/>/g, (_, n) => `\u0000H${n}\u0000`)
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\u0000H(\d)\u0000/g, (_, n) => "#".repeat(Number(n)) + " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function pdfToText(file) {
  try {
    return execFileSync("pdftotext", ["-layout", "-enc", "UTF-8", file, "-"], {
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
      timeout: 30_000,
    }).toString("utf8");
  } catch {
    return null; // not installed, or not a text PDF
  }
}

// Returns { text, note }: text is null when nothing could be extracted.
export function extractText(file, name) {
  const kind = kindOf(name);
  const buf = fs.readFileSync(file);
  try {
    if (kind === "docx") return { text: docxToText(buf), note: "text extracted from .docx" };
    if (kind === "pdf") {
      const text = pdfToText(file);
      return text && text.trim()
        ? { text, note: "text extracted with pdftotext" }
        : { text: null, note: "no text extracted (pdftotext missing or scanned PDF); read the original" };
    }
    if (kind === "image") return { text: null, note: "image; open the original" };
    if (kind === "text" || looksLikeText(buf)) return { text: buf.toString("utf8"), note: "plain text" };
  } catch (err) {
    return { text: null, note: `could not extract text: ${err.message}` };
  }
  return { text: null, note: "binary file; read the original if your tools can" };
}
