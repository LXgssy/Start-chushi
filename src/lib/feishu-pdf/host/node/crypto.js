// host/node/crypto.js — 飞鼠 `const crypto = require("crypto")` / `const { randomUUID } = require("crypto")` 拿到的模块。
import { crypto } from "../core.js";

export default crypto;
export const randomUUID = crypto.randomUUID;
export const randomBytes = crypto.randomBytes;
export const randomInt = crypto.randomInt;
export const createHash = crypto.createHash;
export const createHmac = crypto.createHmac;
export const timingSafeEqual = crypto.timingSafeEqual;
export const getRandomValues = crypto.getRandomValues;
export const webcrypto = crypto.webcrypto;
export const subtle = crypto.subtle;
