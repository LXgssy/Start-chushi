// host/stream.js — Node `stream` / `stream/promises` 在浏览器里的替身。
// 直接复用 readable-stream（Node 官方 streams 的浏览器版实现，yazl/yauzl 自己也依赖它），
// 这里只补 pipeline / finished 的 Promise 形态。
import { Readable, Writable, Duplex, Transform, PassThrough, finished as finishedCb, pipeline as pipelineCb } from "readable-stream";

export { Readable, Writable, Duplex, Transform, PassThrough };

export function finished(stream, options) {
  return new Promise((resolve, reject) => {
    finishedCb(stream, options, (err) => (err ? reject(err) : resolve()));
  });
}

export function pipeline(...streams) {
  return new Promise((resolve, reject) => {
    const callback = (err) => (err ? reject(err) : resolve());
    // readable-stream 3 的 pipeline 是回调版（流…, callback）；飞鼠调用点不传 options。
    if (streams.length && typeof streams[streams.length - 1] === "function") pipelineCb(...streams);
    else pipelineCb(...streams, callback);
  });
}

export function promisifyPipeline(...streams) {
  return pipeline(...streams);
}

export function isBufferLike(value) {
  return value instanceof Uint8Array || (typeof Buffer !== "undefined" && Buffer.isBuffer(value));
}

export function toWebStream(stream) {
  return Readable.toWeb ? Readable.toWeb(stream) : Readable.from(stream);
}

export function noop() {}
