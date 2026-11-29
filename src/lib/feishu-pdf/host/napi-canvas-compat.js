// host/napi-canvas-compat.js — 飞鼠源码里直接 require('@napi-rs/canvas').createCanvas 的地方
// （pdf-inline-image-docx.js 的矢量文字验证渲染）在浏览器里拿到的是同一个宿主画布工厂。
// 浏览器：DOM <canvas>；Node 测试态：真实的 @napi-rs/canvas（由 host/canvas.js 分流）。
export { createCanvas, IS_NODE } from "./canvas.js";
