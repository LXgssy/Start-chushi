// host/font-cmap.js — 把 PDF 文本里被写成「部首码位」的汉字，按内嵌字体的 cmap 还原。
// 背景：Chrome / Edge「打印为 PDF」时，Skia 写 ToUnicode 对同时挂在部首码位（康熙部首 U+2F00–U+2FD5 /
// 中日韩部首补充 U+2E80–U+2EF3）与汉字码位上的字形，取码位较小的那一个（大→⼤、户→⼾、长→⻓），
// pdf.js 照抽，转出的 Word 里就是形近但搜不到的部首字符；pdf.js 加载时又重写了内嵌字体的 cmap，
// 事后从它的字体对象里查不回原码位。
// 依据：PDF 里内嵌的子集 TrueType / OpenType 字体程序，其 cmap 的同一字形同时列着部首码位与汉字码位。
// 取舍：
//   · 一个字形只对应一个汉字码位时才还原；各字体对同一部首码位说法不一（或对应多个汉字）则保持原样；
//   · 只在页面文本里真的出现部首码位时才去解析字体，且整份文档只解析一次；
//   · 任何一步失败（字体未内嵌、CFF 无 cmap、流解不开……）都保持原样，绝不影响转换。
const RADICAL = /[\u2e80-\u2fff]/u;
const MAX_PDF_BYTES = 256 * 1024 * 1024;
const MAX_FONT_BYTES = 128 * 1024 * 1024;
const OTHER_FILTERS = /\/Predictor|\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode|\/JBIG2Decode|\/LZWDecode|\/ASCIIHexDecode|\/ASCII85Decode|\/RunLengthDecode|\/Crypt/;

const isRadical = (code) => code >= 0x2e80 && code <= 0x2fff;
const isIdeograph = (code) => (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0x9fff)
  || (code >= 0x20000 && code <= 0x323af);
// TrueType：00 01 00 00 / true / ttcf；OpenType：OTTO / typos（minified 里 t + r / t + y 两种开头都认）。
const isFontProgram = (bytes) => bytes.length >= 12 && (bytes[0] === 0 && bytes[1] === 1 || bytes[0] === 0x4f
  || bytes[0] === 0x74 && (bytes[1] === 0x72 || bytes[1] === 0x79));

// fflate 的 inflateSync 解不了 Chrome / zlib 写出的流（只会报 unexpected EOF），改用运行环境自带的
// DecompressionStream；解压结果超过上限就放弃（返回 null）。
async function inflate(bytes, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((total += value.length) > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

// 逐个取出 PDF 对象里的流：字典带 /Length1（字体程序专有）且只用了 FlateDecode 的，解压后作为候选。
async function* fontPrograms(bytes) {
  const text = new TextDecoder("latin1").decode(bytes);
  const objects = /\b(\d{1,10})\s+(\d{1,5})\s+obj\b/g;
  for (let match = objects.exec(text); match; match = objects.exec(text)) {
    const body = match.index + match[0].length;
    const streamAt = text.indexOf("stream", body);
    if (streamAt < 0 || streamAt > body + 4096) continue;
    const dictionaryEnd = text.lastIndexOf(">>", streamAt);
    if (dictionaryEnd < body || text.slice(dictionaryEnd + 2, streamAt).trim()) continue;
    const dictionary = text.slice(body, dictionaryEnd + 2);
    if (!/^\s*<<\s*\//.test(dictionary)) continue;
    const start = streamAt + 6 + (text[streamAt + 6] === "\r" ? 1 : 0) + (text[streamAt + 6] === "\n" || text[streamAt + 7] === "\n" ? 1 : 0);
    const indirect = /\/Length\s+\d+\s+\d+\s+R/.test(dictionary);
    const declared = indirect ? NaN : Number(/\/Length\s+(\d+)/.exec(dictionary)?.[1]);
    let end = declared >= 0 && start + declared <= text.length ? start + declared : -1;
    if (end < 0) {
      end = text.indexOf("endstream", start);
      if (text[end - 1] === "\n") end -= 1;
      if (text[end - 1] === "\r") end -= 1;
    }
    if (!(end > start)) continue;
    let program;
    if (/\/Filter/.test(dictionary)) {
      if (!/\/FlateDecode/.test(dictionary) || OTHER_FILTERS.test(dictionary)) continue;
      const length1 = Number(/\/Length1\s+(\d+)/.exec(dictionary)?.[1]);
      if (!(length1 > 0 && length1 <= MAX_FONT_BYTES)) continue;
      try {
        program = await inflate(bytes.subarray(start, end), MAX_FONT_BYTES);
      } catch {}
      if (!program) continue;
    } else program = bytes.subarray(start, end);
    if (isFontProgram(program)) yield program;
  }
}

// 读字体程序的 cmap：字形号 → 它被登记的所有 Unicode 码位。认 0 / 4 / 6 / 10 / 12 / 13 六种子表。
function glyphCodes(program) {
  const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
  const u16 = (at) => view.getUint16(at);
  const u32 = (at) => view.getUint32(at);
  const codes = new Map;
  const add = (glyph, code) => {
    if (!glyph || code === 0xffff) return;
    if (!codes.has(glyph)) codes.set(glyph, new Set);
    codes.get(glyph).add(code);
  };
  try {
    const count = u16(4);
    let cmapAt = -1;
    for (let index = 0; index < count; index += 1) {
      const record = 12 + 16 * index;
      if (u32(record) === 1668112752 && u32(record + 8) <= program.byteLength - 4) {
        cmapAt = u32(record + 8);
        break;
      }
    }
    if (cmapAt < 0) return codes;
    for (let index = 0, tables = u16(cmapAt + 2); index < tables; index += 1) {
      const table = cmapAt + u32(cmapAt + 8 + 8 * index);
      const format = u16(table);
      if (format === 0) {
        for (let code = 0; code < 256; code += 1) add(view.getUint8(table + 6 + code), code);
      } else if (format === 4) {
        const segCount = u16(table + 6) / 2;
        const endAt = table + 14;
        const startAt = endAt + 2 * segCount + 2;
        const deltaAt = startAt + 2 * segCount;
        const rangeAt = deltaAt + 2 * segCount;
        for (let segment = 0; segment < segCount; segment += 1) {
          const end = u16(endAt + 2 * segment);
          const start = u16(startAt + 2 * segment);
          const delta = u16(deltaAt + 2 * segment);
          const rangeOffset = u16(rangeAt + 2 * segment);
          for (let code = start; code <= end && code !== 0xffff; code += 1) {
            if (rangeOffset === 0) add(code + delta & 0xffff, code);
            else {
              const glyph = u16(rangeAt + 2 * segment + rangeOffset + 2 * (code - start));
              add(glyph ? glyph + delta & 0xffff : 0, code);
            }
          }
        }
      } else if (format === 6) {
        const first = u16(table + 6);
        for (let index = 0, count = u16(table + 8); index < count; index += 1) add(u16(table + 10 + 2 * index), first + index);
      } else if (format === 10) {
        const first = u32(table + 12);
        for (let index = 0, count = u32(table + 16); index < count; index += 1) add(u16(table + 20 + 2 * index), first + index);
      } else if (format === 12 || format === 13) {
        for (let index = 0, groups = u32(table + 12); index < groups; index += 1) {
          const group = table + 16 + 12 * index;
          const start = u32(group);
          const last = u32(group);
          const glyph = u32(group + 8);
          for (let code = start, id = glyph; code <= last; code += 1, id += 1) add(format === 12 ? id : glyph, code);
        }
      }
    }
  } catch {}
  return codes;
}

// 部首码位 → 汉字码位。同一部首码位在不同字形 / 字体上指向不同汉字时记成 0（= 不还原）。
export async function radicalMap(bytes) {
  const map = new Map();
  if (!bytes?.length || bytes.length > MAX_PDF_BYTES) return map;
  for await (const program of fontPrograms(bytes)) {
    for (const codes of glyphCodes(program).values()) {
      const radicals = [...codes].filter(isRadical);
      if (!radicals.length) continue;
      const ideographs = [...codes].filter(isIdeograph);
      const target = ideographs.length === 1 ? ideographs[0] : 0;
      for (const radical of radicals) map.set(radical, map.has(radical) && map.get(radical) !== target ? 0 : target);
    }
  }
  return map;
}

export const containsRadical = (text) => RADICAL.test(text);

export function repairRadicals(text, map) {
  return Array.from(text, (char) => {
    const code = char.codePointAt(0);
    const target = isRadical(code) ? map.get(code) : 0;
    return target ? String.fromCodePoint(target) : char;
  }).join("");
}
