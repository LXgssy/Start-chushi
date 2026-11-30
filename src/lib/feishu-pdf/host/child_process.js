// host/child_process.js — Node `child_process` 在浏览器里的替身：把 spawn() 变成「虚拟进程」。
// 飞鼠 utils.run(command, args) 依赖的事件契约：
//   child.stdin.end() / child.stdout.on("data") / child.stderr.on("data") / child.on("close", (code, signal)) /
//   child.on("error", err)（未知命令 → err.code === "ENOENT"）/ child.kill() → 之后 close(null, "SIGKILL")。
// 真正的「进程逻辑」在 host/engines.js（qpdf / pdftoppm）。
import { Buffer } from "buffer";
import { EventEmitter } from "./core.js";
import { Readable, Writable } from "./stream.js";
import { runVirtualProcess } from "./engines.js";

let nextPid = 1000;

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

class VirtualStdin extends Writable {
  constructor() {
    super({ emitClose: false, autoDestroy: false, highWaterMark: 16 * 1024 });
    this.chunks = [];
    this.ended = false;
  }
  _write(chunk, encoding, callback) { this.chunks.push(Buffer.from(chunk)); callback(); }
  _final(callback) { this.ended = true; callback(); }
  read() { return Buffer.concat(this.chunks); }
}

function createOutput() {
  // push() 的数据在下一个 tick 才以 "data" 事件派发，所以 child_process 在 close 之前会等一轮。
  return new Readable({ read() {}, emitClose: false, autoDestroy: false, highWaterMark: 64 * 1024 });
}

export function spawn(command, args = [], options = {}) {
  const child = new EventEmitter();
  child.pid = nextPid;
  nextPid += 1;
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  child.connected = false;
  child.channel = null;
  child.stdin = new VirtualStdin();
  child.stdout = createOutput();
  child.stderr = createOutput();
  child.stdio = [child.stdin, child.stdout, child.stderr, null, null];
  child.send = () => false;
  child.disconnect = () => {};
  child.unref = () => child;
  child.ref = () => child;
  child._controller = new AbortController();

  const killSignal = (signal) => (typeof signal === "string" && signal ? signal : "SIGTERM");
  child.kill = (signal) => {
    if (child.exitCode !== null || child.signalCode !== null) return false;
    child.killed = true;
    child._pendingSignal = killSignal(signal);
    child._controller.abort();
    return true;
  };

  const start = async () => {
    // utils.run 在 spawn() 返回后同步挂监听器；这里让出一轮，保证监听器先就位。
    await delay(0);
    const { signal } = child._controller;
    const abortedError = () => Object.assign(new Error("Conversion process was killed."), { code: "KILLED" });
    const io = {
      signal,
      abortError: abortedError,
      stdin: () => child.stdin.read(),
      stdout: (chunk) => child.stdout.push(Buffer.from(chunk)),
      stderr: (chunk) => child.stderr.push(Buffer.from(chunk)),
      progress: () => {},
    };
    let code = 0;
    let signalName = null;
    let failure = null;
    try {
      if (child.killed) throw abortedError();
      const result = await runVirtualProcess(command, args, io);
      code = Number.isInteger(result.code) ? result.code : 0;
      if (result.stdout) child.stdout.push(Buffer.from(result.stdout));
      if (result.stderr) child.stderr.push(Buffer.from(result.stderr));
      if (result.outputs) child.outputFiles = result.outputs;
    } catch (error) {
      if (error?.code === "ENOENT") {
        failure = error;
        code = -2;
      } else if (error?.code === "KILLED" || child.killed || signal.aborted) {
        signalName = child._pendingSignal || "SIGKILL";
        code = null;
      } else {
        // 真进程的非零退出伴着 stderr 诊断；虚拟进程的 JS 异常没有这条通道，
        // 把异常写进虚拟 stderr——utils.run 会拿 stderr 文本当错误消息，
        // UI/日志看到的是真实原因而不是「exited with code 1」。
        const reason = String(error?.stack || error?.message || error || "virtual process failed");
        child.stderr.push(Buffer.from(`virtual process error: ${reason}\n`));
        failure = error;
        code = 1;
      }
    }
    child.stdout.push(null);
    child.stderr.push(null);
    await delay(0);
    if (signalName) child.signalCode = signalName;
    else child.exitCode = code;
    if (failure && failure.code === "ENOENT") {
      child.emit("error", failure);
      child.emit("close", -2, null);
      return;
    }
    child.emit("exit", code, signalName);
    child.emit("close", code, signalName);
  };
  child._started = start();
  return child;
}

export function execFile(file, args, options, callback) {
  const cb = typeof options === "function" ? options : callback;
  const child = spawn(file, Array.isArray(args) ? args : [], typeof options === "object" && options ? options : {});
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
  child.on("error", (error) => cb && cb(error, stdout, stderr));
  child.on("close", (code, signal) => {
    if (code === 0) cb && cb(null, stdout, stderr);
    else {
      const error = Object.assign(new Error(`Command failed: ${file}`), { code, signal, stdout, stderr });
      cb && cb(error, stdout, stderr);
    }
  });
  return child;
}

export const exec = execFile;
export const spawnSync = () => { throw new Error("child_process.spawnSync is not available in the browser host"); };
export const execSync = spawnSync;
export const fork = () => { throw new Error("child_process.fork is not available in the browser host"); };

export default { spawn, execFile, exec, spawnSync, execSync, fork };
