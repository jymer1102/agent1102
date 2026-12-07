// Chat backgrounds: working out what a picture really is, deciding whether it is safe to host, and turning iPhone
// photos (HEIC) into something every browser can show. Used by routes/chatbackground.js.
"use strict";

const MAX_BYTES = 15 * 1024 * 1024; // animated GIFs are big; keep in sync with MAX_BYTES in public/js/chatbackground.js

// What gets stored, and the file ending used for it. (HEIC / HEIF are not here: they are converted to JPEG first.)
const EXT = {
  "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp",
  "image/svg+xml": "svg", "image/avif": "avif", "image/bmp": "bmp",
};
// Content-Types the upload route reads as a raw picture. Includes HEIC / HEIF so they reach the converter.
const UPLOAD_TYPES = [...Object.keys(EXT), "image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"];

const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"]);
const AVIF_BRANDS = new Set(["avif", "avis"]);

// The "ftyp" box that starts HEIC / HEIF / AVIF files: its main brand and the brands it is compatible with.
function brandsOf(buf) {
  if (buf.length < 16 || buf.toString("latin1", 4, 8) !== "ftyp") return null;
  const size = Math.min(buf.readUInt32BE(0) || 16, buf.length, 256);
  const brands = [buf.toString("latin1", 8, 12)];
  for (let i = 16; i + 4 <= size; i += 4) brands.push(buf.toString("latin1", i, i + 4));
  return brands;
}

// A picture's real type, from its first bytes (never from what the browser claimed). Returns null for anything else.
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length > 6 && /^GIF8[79]a$/.test(buf.toString("latin1", 0, 6))) return "image/gif";
  if (buf.length > 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (buf.length > 26 && buf[0] === 0x42 && buf[1] === 0x4d && buf.readUInt32LE(6) === 0 && [12, 40, 52, 56, 64, 108, 124].includes(buf.readUInt32LE(14))) return "image/bmp";
  const brands = brandsOf(buf);
  if (brands) {
    if (brands.some(b => AVIF_BRANDS.has(b))) return "image/avif";
    if (brands.some(b => HEIC_BRANDS.has(b))) return "image/heic";
  }
  // SVG is text: an optional XML line, comments and doctype, then an <svg> tag
  const head = buf.toString("utf8", 0, Math.min(buf.length, 4096)).replace(/^\uFEFF/, "").trimStart();
  if (head[0] === "<" && /^(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)) return "image/svg+xml";
  return null;
}

// Pictures are shown from the storage address, and an SVG opened on its own address can run scripts. So an SVG that holds
// anything active is refused (not "cleaned": a quiet rewrite could change how the picture looks). Returns why, or null if fine.
function svgProblem(text) {
  if (/<\s*(script|foreignObject|iframe|object|embed|audio|video|canvas)\b/i.test(text)) return "scripts or embedded pages";
  if (/<!ENTITY/i.test(text)) return "entity definitions";
  if (/[\s"'/]on[a-z]+\s*=/i.test(text)) return "event handlers";
  if (/(?:javascript|vbscript)\s*:/i.test(text) || /data\s*:\s*text\/html/i.test(text)) return "script links";
  return null;
}

// HEIC (what iPhones save) -> JPEG, so it shows in every browser. Done here because the page's security policy doesn't allow
// the in-browser converters. `heic-convert` is plain JavaScript (no system libraries).
async function heicToJpeg(buf) {
  const convert = require("heic-convert");
  return Buffer.from(await convert({ buffer: buf, format: "JPEG", quality: 0.9 }));
}

module.exports = { MAX_BYTES, EXT, UPLOAD_TYPES, sniffImage, svgProblem, heicToJpeg };
