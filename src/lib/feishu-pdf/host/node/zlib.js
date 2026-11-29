// host/node/zlib.js — 飞鼠 / yazl / yauzl `require("zlib")` 拿到的模块：
// fflate 实现的同步压缩/解压、回调版 deflate，以及可串进流管道的 Transform 子类。
import { zlib } from "../core.js";

export default zlib;
export const deflateSync = zlib.deflateSync;
export const deflateRawSync = zlib.deflateRawSync;
export const gzipSync = zlib.gzipSync;
export const zlibSync = zlib.zlibSync;
export const unzipSync = zlib.unzipSync;
export const inflateSync = zlib.inflateSync;
export const inflateRawSync = zlib.inflateRawSync;
export const gunzipSync = zlib.gunzipSync;
export const deflate = zlib.deflate;
export const deflateRaw = zlib.deflateRaw;
export const gzip = zlib.gzip;
export const Deflate = zlib.Deflate;
export const DeflateRaw = zlib.DeflateRaw;
export const Inflate = zlib.Inflate;
export const InflateRaw = zlib.InflateRaw;
export const Gzip = zlib.Gzip;
export const Gunzip = zlib.Gunzip;
export const Zlib = zlib.Zlib;
export const createDeflate = zlib.createDeflate;
export const createDeflateRaw = zlib.createDeflateRaw;
export const createInflate = zlib.createInflate;
export const createInflateRaw = zlib.createInflateRaw;
export const createGzip = zlib.createGzip;
export const createGunzip = zlib.createGunzip;
export const createZlib = zlib.createZlib;
export const constants = zlib.constants;
