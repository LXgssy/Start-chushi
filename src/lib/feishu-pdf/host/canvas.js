// host/canvas.js — 宿主里唯一的「画布」来源。
// 浏览器：DOM <canvas> + createImageBitmap；Node 测试态（由 scripts/build-feishu-pdf-bundle.mjs 的 --node 测试包决定）：
// @napi-rs/canvas。浏览器包里 @napi-rs/canvas 被 esbuild 映射为一个空桩，不会进入产物。
import * as napiCanvas from "@napi-rs/canvas";

export const IS_NODE = typeof document === "undefined" && typeof napiCanvas.createCanvas === "function";

export function createCanvas(width, height) {
  if (IS_NODE) return napiCanvas.createCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

export function getContext(canvas) {
  // willReadFrequently：这些画布全是大图逐像素读写，强制 CPU 后端比 GPU 回读快得多。
  return canvas.getContext("2d", IS_NODE ? undefined : { willReadFrequently: true });
}

// 解码 PNG / JPEG / WebP / GIF / BMP / ICO / SVG / AVIF 为可绘制图像源。
// 浏览器 createImageBitmap 默认按 EXIF 方向摆正（等价 sharp 的 .rotate() 自动定向）。
export async function decodeImage(bytes, mime) {
  if (IS_NODE) {
    const image = await napiCanvas.loadImage(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    return { source: image, width: image.width, height: image.height };
  }
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mime || undefined }));
  return { source: bitmap, width: bitmap.width, height: bitmap.height };
}

// RGBA（非预乘）像素读取 / 回写。
export function getPixels(canvas) {
  const { width, height } = canvas;
  const ctx = getContext(canvas);
  const image = ctx.getImageData(0, 0, width, height);
  return { data: image.data, width, height };
}

export function putPixels(canvas, data) {
  const ctx = getContext(canvas);
  if (IS_NODE) ctx.putImageData(new napiCanvas.ImageData(data, canvas.width, canvas.height), 0, 0);
  else ctx.putImageData(new ImageData(data, canvas.width, canvas.height), 0, 0);
}

export function fillCanvas(canvas, r, g, b, a = 255) {
  const ctx = getContext(canvas);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (a === 0) return;
  ctx.fillStyle = `rgba(${r},${g},${b},${a / 255})`;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

// 以「高质量缩放」把 source 画到新画布上；transform 可选 { angle, translateX, translateY }。
export function drawImage(source, sw, sh, width, height, { dx = 0, dy = 0, dwidth = width, dheight = height, angle = 0, background } = {}) {
  const canvas = createCanvas(width, height);
  const ctx = getContext(canvas);
  if (background && background.a > 0) {
    ctx.fillStyle = `rgba(${background.r},${background.g},${background.b},${background.a / 255})`;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  if (angle) {
    ctx.translate(width / 2, height / 2);
    ctx.rotate((angle * Math.PI) / 180);
    ctx.drawImage(source, 0, 0, sw, sh, -dwidth / 2, -dheight / 2, dwidth, dheight);
  } else {
    ctx.drawImage(source, 0, 0, sw, sh, dx, dy, dwidth, dheight);
  }
  return canvas;
}

// 编码：format = "png" | "jpeg" | "webp"，quality 取 1-100（jpeg / webp）。
export async function encodeCanvas(canvas, format, quality) {
  if (IS_NODE) {
    if (format === "png") return new Uint8Array(canvas.toBuffer("image/png"));
    return new Uint8Array(await canvas.encode(format, Math.round(quality)));
  }
  const mime = format === "png" ? "image/png" : format === "jpeg" ? "image/jpeg" : "image/webp";
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((value) => (value ? resolve(value) : reject(new Error(`Canvas ${format} encoding failed`))), mime, quality / 100);
  });
  return new Uint8Array(await blob.arrayBuffer());
}

// 供 pdf.js page.render({ canvas }) 使用：与 sharp 无关的裸画布。
export function createRenderCanvas(width, height) {
  return createCanvas(width, height);
}

// @napi-rs/canvas 的 createCanvas 兼容入口（飞鼠 pdf-inline-image-docx 直接 require('@napi-rs/canvas').createCanvas）。
export function createNapiCompatibleCanvas(width, height) {
  return createCanvas(width, height);
}
