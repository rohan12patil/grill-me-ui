// Uploading documents: extraction, storage, the docs action, and the guard rails.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { docxToText, kindOf, looksLikeText } from "../skills/grill-me-ui/lib/extract.mjs";
import { safeName, uploadLimit } from "../skills/grill-me-ui/lib/uploads.mjs";
import { ignoreReference, saveReference } from "../skills/grill-me-ui/lib/references.mjs";
import { frameTimes, parseDuration } from "../skills/grill-me-ui/lib/video.mjs";

// A tiny ZIP writer, enough to build a .docx fixture without dependencies.
function zip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content);
    const comp = zlib.deflateRawSync(data);
    const crc = zlib.crc32(data);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, comp);
    centrals.push(central, n);
    offset += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
const DOCX = zip({
  "[Content_Types].xml": "<Types/>",
  "word/document.xml":
    '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Checkout PRD</w:t></w:r></w:p>' +
    "<w:p><w:r><w:t>Guests must pay without an account &amp; get a receipt.</w:t></w:r></w:p></w:body></w:document>",
});

test("kinds and text sniffing", () => {
  assert.equal(kindOf("notes.MD"), "text");
  assert.equal(kindOf("spec.docx"), "docx");
  assert.equal(kindOf("a.pdf"), "pdf");
  assert.equal(kindOf("shot.png"), "image");
  assert.equal(looksLikeText(Buffer.from("héllo")), true);
  assert.equal(looksLikeText(Buffer.from([0x89, 0x50, 0x00, 0x01])), false);
});

test("docx text keeps headings and paragraphs", () => {
  assert.equal(docxToText(DOCX), "# Checkout PRD\nGuests must pay without an account & get a receipt.");
});

test("upload names cannot escape the uploads folder", () => {
  assert.equal(safeName("../../etc/passwd"), "passwd");
  assert.equal(safeName("C:\\Users\\me\\My Spec (v2).md"), "My-Spec-_v2_.md");
  assert.equal(safeName(".env"), "env");
});

// ---- through the real server ----
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "grill-me-ui", "bin", "grill.mjs");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "grill-up-"));
const env = { ...process.env, GRILL_ME_HOME: HOME };
const PROJECT = path.join(HOME, "project");
fs.mkdirSync(PROJECT);
const run = (args, input) => spawnSync(process.execPath, [CLI, ...args], { env, input, encoding: "utf8", cwd: PROJECT });
let session, url;

before(() => {
  session = JSON.parse(execFileSync(process.execPath, [CLI, "new", "--topic", "Uploads"], { env, encoding: "utf8", cwd: PROJECT })).session;
  run(["patch", "--session", session], JSON.stringify({
    agent: { status: "waiting" },
    questions: [{ id: "q1", round: 1, title: "Q", options: [{ k: "A", text: "a" }], rec: { option: "A" } }],
  }));
  url = JSON.parse(run(["serve", "--session", session, "--detach", "--port", "0"]).stdout).url;
});
after(() => {
  run(["stop", "--session", session]);
  fs.rmSync(HOME, { recursive: true, force: true });
});

const upload = (name, body) => fetch(`${url}api/uploads?name=${encodeURIComponent(name)}`, { method: "POST", body });

test("uploads are stored with a text copy and listed in state", async () => {
  const md = await (await upload("notes.md", "# Notes\nShip on Friday.")).json();
  assert.equal(md.id, "d1");
  assert.equal(md.text, md.file); // plain text needs no copy
  const docx = await (await upload("PRD.docx", DOCX)).json();
  assert.equal(docx.id, "d2");
  assert.match(fs.readFileSync(path.join(session, docx.text), "utf8"), /Guests must pay/);
  const png = await (await upload("shot.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))).json();
  assert.equal(png.text, null);
  const state = await (await fetch(url + "api/state")).json();
  assert.deepEqual(state.uploads.map((u) => u.id), ["d1", "d2", "d3"]);
});

test("a docs action reaches the agent with absolute paths", async () => {
  const res = await fetch(url + "api/send", { method: "POST", body: JSON.stringify({ actions: [{ type: "docs", ids: ["d1", "d2"] }] }) });
  assert.equal(res.status, 200);
  const ev = JSON.parse(run(["pending", "--session", session]).stdout.trim().split("\n").pop());
  const [a] = ev.actions;
  assert.equal(a.files.length, 2);
  assert.ok(path.isAbsolute(a.files[1].path) && fs.existsSync(a.files[1].text));
  assert.equal(a.files[1].kind, "docx");
  // Sent files now live in the project; the extracted text stays in the session.
  assert.match(a.files[1].reference, /^docs\/references\/\d{4}-\d\d-\d\d-uploads\/PRD\.docx$/);
  assert.equal(fs.realpathSync(a.files[1].path), fs.realpathSync(path.join(PROJECT, a.files[1].reference)));
  assert.equal(fs.readFileSync(a.files[0].text, "utf8"), "# Notes\nShip on Friday.");
  assert.ok(!fs.existsSync(path.join(session, "uploads", "d1-notes.md")));
  assert.equal(fs.readdirSync(path.dirname(a.files[0].path)).length, 2); // not the unsent d3
});

test("sent uploads cannot be deleted; unsent ones can", async () => {
  assert.equal((await fetch(url + "api/uploads/d1", { method: "DELETE" })).status, 409);
  assert.equal((await fetch(url + "api/uploads/d3", { method: "DELETE" })).status, 200);
  const state = await (await fetch(url + "api/state")).json();
  assert.deepEqual(state.uploads.map((u) => u.id), ["d1", "d2"]);
  assert.deepEqual(state.sentUploads.sort(), ["d1", "d2"]);
});

test("files can be attached to a question, which must exist", async () => {
  const ok = await (await fetch(`${url}api/uploads?name=a.md&q=q1`, { method: "POST", body: "x" })).json();
  assert.equal(ok.q, "q1");
  assert.equal((await fetch(`${url}api/uploads?name=a.md&q=q9`, { method: "POST", body: "x" })).status, 400);
  const res = await fetch(url + "api/send", { method: "POST", body: JSON.stringify({ actions: [{ type: "docs", q: "q1", ids: [ok.id] }] }) });
  assert.equal(res.status, 200);
  const ev = JSON.parse(run(["pending", "--session", session]).stdout.trim().split("\n").pop());
  assert.equal(ev.actions[0].files[0].q, "q1");
});

test("unknown upload ids and empty files are refused", async () => {
  const bad = await fetch(url + "api/send", { method: "POST", body: JSON.stringify({ actions: [{ type: "docs", ids: ["d9"] }] }) });
  assert.equal(bad.status, 400);
  assert.equal((await upload("empty.txt", "")).status, 400);
});

test("agent doc notes and question refs validate", () => {
  const ok = run(["patch", "--session", session], JSON.stringify({
    docs: [{ id: "d2", name: "PRD.docx", status: "read", summary: "Guest checkout requirements." }],
    questions: [{ id: "q1", refs: ["d2", "src/checkout.ts"] }],
  }));
  assert.equal(ok.status, 0, ok.stderr);
  const bad = run(["patch", "--session", session], JSON.stringify({ docs: [{ id: "d1", status: "skimmed", summary: "x" }] }));
  assert.notEqual(bad.status, 0);
});

test("videos get a larger limit, and frames are spread across them", () => {
  assert.equal(kindOf("demo.MP4"), "video");
  assert.equal(uploadLimit("demo.mp4") / uploadLimit("demo.pdf"), 20);
  assert.equal(parseDuration("  Duration: 00:03:20.50, start: 0"), 200.5);
  assert.deepEqual(frameTimes(10), [2.5, 7.5]);
  assert.equal(frameTimes(3600).length, 12);
  assert.equal(frameTimes(0.4).length, 1);
});

test("a file over its limit is refused and leaves nothing behind", async () => {
  const res = await upload("big.txt", Buffer.alloc(25 * 1024 * 1024 + 1, 97));
  assert.equal(res.status, 413);
  assert.deepEqual(fs.readdirSync(path.join(session, "uploads")).filter((f) => f.startsWith(".incoming")), []);
});

test("previews serve images and byte ranges, and nothing else", async () => {
  const img = await (await upload("pic.png", Buffer.from("0123456789"))).json();
  const at = `${url}api/uploads/${img.id}/file`;
  const whole = await fetch(at);
  assert.equal(whole.headers.get("content-type"), "image/png");
  assert.match(whole.headers.get("content-security-policy"), /sandbox/);
  assert.equal(await whole.text(), "0123456789");
  const part = await fetch(at, { headers: { range: "bytes=2-4" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 2-4/10");
  assert.equal(await part.text(), "234");
  assert.equal((await fetch(at, { headers: { range: "bytes=50-" } })).status, 416);
  const html = await (await upload("x.html", "<script>1</script>")).json();
  assert.equal((await fetch(`${url}api/uploads/${html.id}/file`)).status, 404);
});

test("references never overwrite each other, and big ones are kept out of git", () => {
  const dir = fs.mkdtempSync(path.join(HOME, "refs-"));
  const save = (text) => {
    const from = path.join(dir, "in");
    fs.writeFileSync(from, text);
    return saveReference(dir, "docs/references/x", "a.mp4", from);
  };
  assert.equal(save("1"), "docs/references/x/a.mp4");
  assert.equal(save("2"), "docs/references/x/a-2.mp4");
  assert.equal(fs.readFileSync(path.join(dir, "docs/references/x/a.mp4"), "utf8"), "1");
  ignoreReference(dir, "docs/references/x/a.mp4");
  ignoreReference(dir, "docs/references/x/a.mp4");
  assert.equal(fs.readFileSync(path.join(dir, "docs/references/.gitignore"), "utf8").match(/^\/x\/a\.mp4$/gm).length, 1);
});
