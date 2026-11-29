// host/bytes.js — Node Buffer 语义的编码/解码辅助（utf8 / latin1 / base64 / hex / utf16le）。
// 飞鼠代码里 fsp.writeFile(path, text, "utf8")、buffer.toString("latin1") 等都依赖这套语义。
import { Buffer } from "buffer";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

export function toArrayBufferView(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof Blob) throw new TypeError("Blob input must be read before use");
  return new Uint8Array(data); // ArrayBufferLike / iterable
}

export function decodeText(data, encoding = "utf8") {
  const view = toArrayBufferView(data);
  return buf(view).toString(normalizeEncoding(encoding));
}

export function encodeText(text, encoding = "utf8") {
  const enc = normalizeEncoding(encoding);
  if (enc === "utf8" || enc === "utf-8") return encoder.encode(String(text));
  return new Uint8Array(Buffer.from(String(text), enc));
}

export function normalizeEncoding(encoding) {
  const enc = String(encoding || "utf8").toLowerCase();
  if (enc === "utf-8" || enc === "utf8" || enc === "") return "utf8";
  if (enc === "binary" || enc === "latin1" || enc === "ascii" || enc === "us-ascii") return enc === "us-ascii" ? "ascii" : enc;
  if (enc === "ucs2" || enc === "ucs-2" || enc === "utf16le" || enc === "utf-16le") return "utf16le";
  return enc; // base64 / hex / base64url
}

export function buf(data) {
  if (Buffer.isBuffer(data)) return data;
  return Buffer.from(toArrayBufferView(data).buffer, toArrayBufferView(data).byteOffset, toArrayBufferView(data).byteLength);
}

export function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  return Buffer.from(toArrayBufferView(data));
}

export function copyBytes(data) {
  const view = toArrayBufferView(data);
  return view.slice();
}

export function concat(chunks) {
  let length = 0;
  for (const c of chunks) length += c.byteLength;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const c of chunks) { out.set(toArrayBufferView(c), offset); offset += c.byteLength; }
  return out;
}
