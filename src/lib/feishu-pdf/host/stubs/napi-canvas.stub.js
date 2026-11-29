// host/stubs/napi-canvas.stub.js — 浏览器包里 @napi-rs/canvas 的空桩（esbuild 把 host/canvas.js 的这个依赖映射到这里）。
// 原生模块进不了扩展；host/canvas.js 用 typeof createCanvas === "function" 判定是否处于 Node 测试态，
// 所以这里显式导出 createCanvas = undefined（既让判定为假、也不触发 esbuild 的「导入不存在」告警）。
// 其余 API 一律「调用即报错」，避免任何路径悄悄走到原生分支。
export const createCanvas = undefined;
export const loadImage = () => { throw new Error("@napi-rs/canvas.loadImage is a Node-only module and is not bundled into the browser host."); };
export const Image = loadImage;
export const ImageData = loadImage;
export const DOMMatrix = loadImage;
export const Path2D = loadImage;
