// host/pdfjs-math.js — 飞鼠 pdf-native-math.js 专用的 pdfjs 入口（打包脚本把它的 require("./pdfjs") 指到这里）。
// 作用：在飞鼠从操作符列表里找分式线之前，先把「多段共线、首尾相接的表格横线」从候选里去掉。
// 根因：Chrome / Edge 打印的 PDF 把表格横线画成许多条相邻的细矩形，每一条都落在飞鼠的
// 「短、细、水平」分式线判定里，一条横线就被数成十几个分式，飞鼠因无法可靠重建而中止导出。
// 做法：按 pdf.js 的图形状态（变换矩阵 / 线宽 / 剪裁框）把每条候选折算成页面坐标下的方框，
// 同一行（上下沿误差 ≤ 0.5pt）且水平方向首尾相接（间隙 ≤ 1pt）的候选归为一组，
// 组内多于一条的判定为表格横线，把它们的绘制操作符替换成 endPath（不再画线，飞鼠也看不到）。
// 其余导出与 host/pdfjs.js 完全一致。
import { facade, loadPdfjs as loadBasePdfjs, withPromise } from "./pdfjs.js";

export * from "./pdfjs.js";

const MAX_RULE_THICKNESS = 0.15;
const GAP_TOLERANCE = 1;
const ROW_TOLERANCE = 0.5;
const isFiniteList = (value, length) => (Array.isArray(value) || ArrayBuffer.isView(value)) && value.length === length && Array.from(value).every(Number.isFinite);
const multiply = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
// 只有不旋转、不斜切的矩阵，横线在页面上才仍是水平的。
const isAxisAligned = (matrix) => isFiniteList(matrix, 6) && Math.abs(matrix[1]) < 0.0000001 && Math.abs(matrix[2]) < 0.0000001;
const transformBox = (matrix, box) => {
  const xs = [matrix[0] * box[0] + matrix[4], matrix[0] * box[2] + matrix[4]];
  const ys = [matrix[3] * box[1] + matrix[5], matrix[3] * box[3] + matrix[5]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
const withinClip = (clip, box) => !!clip && box[0] >= clip[0] - MAX_RULE_THICKNESS && box[1] >= clip[1] - MAX_RULE_THICKNESS && box[2] <= clip[2] + MAX_RULE_THICKNESS && box[3] <= clip[3] + MAX_RULE_THICKNESS;

// pdf.js 的 constructPath 参数是 [绘制方式, [[操作码, x, y, …]], 变换矩阵]；这里只认纯直线段。
function parsePath(args) {
  if (!isFiniteList(args?.[2], 4) || !Array.isArray(args?.[1]) || args[1].length !== 1) return null;
  const points = Array.from(args[1][0] || []);
  if (points.length > 1e4) return null;
  const result = [];
  let started = false;
  let closed = false;
  for (let at = 0; at < points.length;) {
    const op = points[at++];
    if (op === 4) {
      if (!started) return null;
      closed = true;
      continue;
    }
    if (![0, 1].includes(op) || at + 1 >= points.length || op === 1 && !started) return null;
    const x = points[at++];
    const y = points[at++];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    result.push([x, y]);
    started = true;
  }
  return result.length >= 2 ? { points: result, closed } : null;
}

function fractionBarCandidates(operators, OPS, viewport) {
  let state = { matrix: Array.from(viewport.transform), width: 1, clip: [0, 0, viewport.width, viewport.height] };
  const stack = [];
  const bars = [];
  let pendingClip = false;
  for (let index = 0; index < operators.fnArray.length; index++) {
    const fn = operators.fnArray[index];
    const args = operators.argsArray[index] || [];
    if (fn === OPS.save) {
      stack.push({ ...state, matrix: state.matrix.slice(), clip: state.clip?.slice() });
      continue;
    }
    if (fn === OPS.restore) {
      if (stack.length) state = stack.pop();
      continue;
    }
    if (fn === OPS.transform) {
      if (isFiniteList(args, 6)) state = { ...state, matrix: multiply(state.matrix, args) };
      continue;
    }
    if (fn === OPS.setLineWidth) {
      state = { ...state, width: Number(args[0]) };
      continue;
    }
    if (fn === OPS.clip || fn === OPS.eoClip) {
      pendingClip = true;
      continue;
    }
    if (fn !== OPS.constructPath) continue;
    const path = parsePath(args);
    if (!path || !isAxisAligned(state.matrix)) {
      pendingClip = false;
      continue;
    }
    const xs = path.points.map((point) => point[0]);
    const ys = path.points.map((point) => point[1]);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const y0 = Math.min(...ys);
    const y1 = Math.max(...ys);
    const box = transformBox(state.matrix, [x0, y0, x1, y1]);
    if (pendingClip) {
      // 紧跟在剪裁后面的矩形是单元格剪裁框：记下来，后面被它完全包住的横线才算表格线。
      pendingClip = false;
      if (args[0] === OPS.endPath && path.closed && new Set(path.points.map((point) => point.join(","))).size === 4 && path.points.every((point) => (point[0] === x0 || point[0] === x1) && (point[1] === y0 || point[1] === y1))) {
        state = { ...state, clip: state.clip && [Math.max(state.clip[0], box[0]), Math.max(state.clip[1], box[1]), Math.min(state.clip[2], box[2]), Math.min(state.clip[3], box[3])] };
      }
      continue;
    }
    const stroked = args[0] === OPS.stroke || args[0] === OPS.closeStroke;
    const filled = args[0] === OPS.fill || args[0] === OPS.eoFill;
    if (!stroked && !filled) continue;
    if (stroked) {
      if (!Number.isFinite(state.width) || state.width < 0 || box[3] - box[1] > MAX_RULE_THICKNESS) continue;
      const thickness = Math.max(0.2, state.width * Math.max(Math.abs(state.matrix[0]), Math.abs(state.matrix[3])));
      box[1] -= thickness / 2;
      box[3] += thickness / 2;
    } else if (!path.closed) continue;
    const width = box[2] - box[0];
    const height = box[3] - box[1];
    if (width >= 4 && width <= 180 && height > 0 && height <= 2.5 && width >= height * 6 && withinClip(state.clip, box)) bars.push({ index, box });
  }
  return bars;
}

// 并查集：同一行且首尾相接的候选归为一组，只返回多于一条的组。
function groupCollinear(bars) {
  const parent = bars.map((_, index) => index);
  const find = (index) => parent[index] === index ? index : (parent[index] = find(parent[index]));
  for (let i = 0; i < bars.length; i++) {
    for (let j = i + 1; j < bars.length; j++) {
      const a = bars[i].box;
      const b = bars[j].box;
      const sameRow = Math.abs(a[1] - b[1]) <= ROW_TOLERANCE && Math.abs(a[3] - b[3]) <= ROW_TOLERANCE;
      const touching = Math.max(a[0], b[0]) - Math.min(a[2], b[2]) <= GAP_TOLERANCE;
      if (sameRow && touching) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  bars.forEach((bar, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(bar);
  });
  return [...groups.values()].filter((group) => group.length > 1);
}

function dropTableRules(operators, viewport, OPS) {
  const groups = groupCollinear(fractionBarCandidates(operators, OPS, viewport));
  if (!groups.length) return operators;
  const fnArray = Array.from(operators.fnArray);
  const argsArray = operators.argsArray.slice();
  for (const group of groups) {
    for (const bar of group) {
      fnArray[bar.index] = OPS.endPath;
      argsArray[bar.index] = [];
    }
  }
  return { fnArray, argsArray };
}

export function loadPdfjs() {
  return loadBasePdfjs().then((pdfjs) => ({
    ...pdfjs,
    getDocument(options) {
      const task = pdfjs.getDocument(options);
      const promise = task.promise.then((doc) => facade(doc, {
        getPage: (number) => doc.getPage(number).then((page) => facade(page, {
          getOperatorList: () => page.getOperatorList().then((operators) => dropTableRules(operators, page.getViewport({ scale: 1 }), pdfjs.OPS)),
        })),
      }));
      return withPromise(task, promise);
    },
  }));
}
