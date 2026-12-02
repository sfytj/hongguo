/*
 * 红果（hongguo）模块
 *
 * 上游接口与签名按 lvguo-core（Rust 版红果核心）重新实现，模块协议沿用 guoapp：
 *   core/src/upstream/device.rs    设备注册（log5-applog + AES128-CBC/gzip 报文）
 *   core/src/upstream/content.rs   目录/推荐/详情/搜索/取流/弹幕
 *   core/src/upstream/account.rs   App 通用接口（v3 签名）
 *   core/src/sign/mod.rs           v3 签名（Gorgon/Helios/Medusa/Argus/Ladon）
 *   core/src/sign/v5.rs            v5 取流签名（Helios/Medusa/Carrier）
 *   core/src/sign/argus.rs         播放 Argus/Ladon
 *   core/src/sign/passport.rs      播放设备注册的 Passport Gorgon
 *
 * 与旧版（1.3.0）的关键差异：
 *   1. 设备注册改到 log5-applog-lf/lq.fqnovel.com，请求体 gzip + SHA512/AES128-CBC
 *      加密（旧版走的 log.snssdk.com 明文注册已被服务端丢弃，返回 200 空包）。
 *   2. App 接口按上游分成两套签名：
 *      - v5（detail / 榜单目录 / 季列表 / 弹幕 / 取流）：74332 身份 + 六头；
 *      - v3（搜索 / 推荐 / 书城 tab）：71932 身份 + Gorgon/Helios/Medusa/Argus/Ladon。
 *      旧版详情与搜索只发 Gorgon/Argus/Ladon，缺 Helios/Medusa，被静默拒绝。
 *   3. 取流使用独立注册的播放设备（log5-applog-lq，73932 身份），旧版复用主设备。
 *   4. 目录/榜单按上游 cell/change 协议，推荐按书城 tab + cell/change 分页。
 */

const siteBaseUrl = "https://hongguoduanju.com";
const appBaseUrls = [
  "https://api5-normal-sinfonlinea.fqnovel.com",
  "https://api3-normal-sinfonlinea.fqnovel.com",
];
const playBaseUrl = appBaseUrls[0];
const registerBaseUrl = "https://log5-applog-lf.fqnovel.com";
const registerUrl =
  registerBaseUrl +
  "/service/2/device_register/?tt_data=a&cronet_version=8d40f833_2026-03-03&ttnet_version=4.2.243.31-douyin&use_store_region_cookie=1";
const playRegisterUrl = "https://log5-applog-lq.fqnovel.com/service/2/device_register/";

const appUserAgent = "com.phoenix.read/72232 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3)";
const appPostUserAgent =
  "com.phoenix.read/71332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)";
const playUserAgent = "com.phoenix.read/73932 (Linux; U; Android 12; zh_CN_#Hans; PGT-AN10; Build/V417IR;tt-ok/3.12.13.20)";
const playRegisterUserAgent =
  "com.phoenix.read/73932 (Linux; U; Android 14; zh_CN; 23127PN0CC; Build/UKQ1.230804.001; Cronet/TTNetVersion:8d40f833 2026-03-03 QuicVersion:21ac1950 2025-11-18)";
const contentUserAgent =
  "com.phoenix.read/71932 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3;tt-ok/3.12.13.20)";

const mediaReferer = "https://novel.snssdk.com/";
const cencScheme = "hongguo-cenc://";
const numericPattern = /^[0-9]{1,32}$/;
const audioScheme = "hongguo-audio://";
const bookPrefix = "book-";
const bookTtlMs = 5 * 60 * 1000;

const genres = [
  { key: "short_play", scene: "default", name: "真人剧" },
  { key: "comic_series", scene: "comic_series", name: "漫剧" },
  { key: "ai_series", scene: "ai_series", name: "AI剧" },
];

const paths = {
  videoDetail: "/novel/player/video_detail/v1/",
  playModel: "/novel/player/multi_video_model/player/v1/",
  searchTab: "/reading/bookapi/search/tab/v1/",
  searchSuggest: "/reading/bookapi/search/suggest/v1/",
  bookmallTab: "/reading/bookapi/bookmall/tab/v1/",
  cellChange: "/reading/bookapi/bookmall/cell/change/v1/",
  commentList: "/novel/commentapi/comment/list/",
  audioDetail: "/reading/bookapi/detail/v1/",
  audioTone: "/reading/bookapi/audio/toneinfo/",
  audioDirectory: "/reading/bookapi/directory/all_items/v1/",
  audioPlayInfo: "/reading/reader/audio/playinfo/",
};

/* 上游编译期固定参数 */
const deviceKdfSaltHex =
  "4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58";
const mainDeviceVersionCode = "71932";
const mainDeviceVersionName = "7.1.9.32";

const rankingBoards = {
  "hongguo-hot": { path: "hot-drama", name: "总热播榜" },
  "hongguo-real": { path: "hot-real-drama", name: "真人剧榜" },
  "hongguo-comic": { path: "hot-comic-drama", name: "漫剧榜" },
  "hongguo-ai": { path: "hot-ai-drama", name: "AI剧榜" },
};

const secondMs = 1000;
const minuteMs = 60 * secondMs;
const detailTtlMs = 5 * minuteMs;
const searchTtlMs = 5 * minuteMs;
const suggestionTtlMs = 2 * minuteMs;
const danmakuTtlMs = 5 * minuteMs;
const danmakuErrorTtlMs = 15 * secondMs;
const danmakuMaxDurationMs = 24 * 60 * minuteMs;
const registerPauseMs = 10 * minuteMs;

function bytes(size) {
  return new Uint8Array(size);
}

function copyBytes(value) {
  if (value instanceof Uint8Array) {
    return new Uint8Array(value);
  }
  if (typeof value === "string") {
    return host.utf8Encode(value);
  }
  if (Array.isArray(value)) {
    return new Uint8Array(value);
  }
  return new Uint8Array(0);
}

function concatBytes(...parts) {
  let total = 0;
  const chunks = parts.map((part) => {
    const bytes = copyBytes(part);
    total += bytes.length;
    return bytes;
  });
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function hexToBytes(text) {
  const clean = String(text).trim();
  if (clean === "") {
    return new Uint8Array(0);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let index = 0; index < out.length; index++) {
    out[index] = parseInt(clean.substr(index * 2, 2), 16);
  }
  return out;
}

function bytesToHex(value) {
  return host.hexEncode(value);
}

function base64Encode(value) {
  return host.base64Encode(value);
}

function base64Decode(value) {
  try {
    return host.base64Decode(String(value));
  } catch (error) {
    return null;
  }
}

function base64UrlNoPad(value) {
  return base64Encode(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function utf8Bytes(text) {
  return host.utf8Encode(String(text));
}

function utf8Text(value) {
  return host.utf8Decode(value);
}

function randomBytes(size) {
  return host.randomBytes(size);
}

function md5Bytes(value) {
  return host.md5(value);
}

/* 大整数在 JSON.parse 之前先转成字符串，避免 19 位剧集 ID 丢精度 */
function parseJson(text) {
  const raw = typeof text === "string" ? text : String(text);
  return JSON.parse(host.preserveIntegers(raw));
}

/* ------------------------------------------------------------------ 32/64 位运算 */

const mask64 = (1n << 64n) - 1n;

function rotl32(value, shift) {
  let amount = shift % 32;
  if (amount < 0) {
    amount += 32;
  }
  if (amount === 0) {
    return value >>> 0;
  }
  return ((value << amount) | (value >>> (32 - amount))) >>> 0;
}

function rotl8(value, shift) {
  let amount = shift % 8;
  if (amount < 0) {
    amount += 8;
  }
  const byte = value & 255;
  if (amount === 0) {
    return byte;
  }
  return ((byte << amount) | (byte >>> (8 - amount))) & 255;
}

function reverse8(value) {
  let out = 0;
  const byte = value & 255;
  for (let index = 0; index < 8; index++) {
    out |= ((byte >>> index) & 1) << (7 - index);
  }
  return out;
}

function add32(...values) {
  let sum = 0;
  for (const value of values) {
    sum = (sum + (value >>> 0)) >>> 0;
  }
  return sum >>> 0;
}

function u32le(value) {
  const out = new Uint8Array(4);
  out[0] = value & 255;
  out[1] = (value >>> 8) & 255;
  out[2] = (value >>> 16) & 255;
  out[3] = (value >>> 24) & 255;
  return out;
}

function u32be(value) {
  const out = new Uint8Array(4);
  out[0] = (value >>> 24) & 255;
  out[1] = (value >>> 16) & 255;
  out[2] = (value >>> 8) & 255;
  out[3] = value & 255;
  return out;
}

function readU32le(data, offset) {
  return (data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24)) >>> 0;
}

function readU32be(data, offset) {
  return ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0;
}

function readU64le(data, offset) {
  let value = 0n;
  for (let index = 7; index >= 0; index--) {
    value = (value << 8n) | BigInt(data[offset + index]);
  }
  return value;
}

function writeU64le(data, offset, value) {
  let rest = value & mask64;
  for (let index = 0; index < 8; index++) {
    data[offset + index] = Number(rest & 255n);
    rest >>= 8n;
  }
}

function rotl64(value, shift) {
  let amount = shift % 64;
  if (amount < 0) {
    amount += 64;
  }
  const input = value & mask64;
  if (amount === 0) {
    return input;
  }
  const bits = BigInt(amount);
  return ((input << bits) | (input >> (64n - bits))) & mask64;
}

function float32le(value) {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, value, true);
  return new Uint8Array(view.buffer);
}

function appendUvarint(out, value) {
  let rest = BigInt(value);
  while (rest >= 0x80n) {
    out.push(Number((rest & 0x7fn) | 0x80n));
    rest >>= 7n;
  }
  out.push(Number(rest));
  return out;
}

/* ------------------------------------------------------------------ SM3 */

const sm3Constants = [0x79cc4519, 0x7a879d8a];

function sm3(input) {
  const data = copyBytes(input);
  const length = data.length;
  const blocks = Math.floor((length + 9 + 63) / 64);
  const buffer = new Uint8Array(blocks * 64);
  buffer.set(data);
  buffer[length] = 0x80;
  const bitLength = BigInt(length) * 8n;
  for (let index = 0; index < 8; index++) {
    buffer[buffer.length - 1 - index] = Number((bitLength >> BigInt(index * 8)) & 255n);
  }

  const state = new Uint32Array([0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e]);
  const words = new Uint32Array(68);
  const folded = new Uint32Array(64);

  for (let offset = 0; offset < buffer.length; offset += 64) {
    for (let index = 0; index < 16; index++) {
      words[index] = readU32be(buffer, offset + index * 4);
    }
    for (let index = 16; index < 68; index++) {
      const mixed = (words[index - 16] ^ words[index - 9] ^ rotl32(words[index - 3], 15)) >>> 0;
      words[index] = (mixed ^ rotl32(mixed, 15) ^ rotl32(mixed, 23) ^ rotl32(words[index - 13], 7) ^ words[index - 6]) >>> 0;
    }
    for (let index = 0; index < 64; index++) {
      folded[index] = (words[index] ^ words[index + 4]) >>> 0;
    }

    let a = state[0];
    let b = state[1];
    let c = state[2];
    let d = state[3];
    let e = state[4];
    let f = state[5];
    let g = state[6];
    let h = state[7];

    for (let index = 0; index < 64; index++) {
      const constant = index < 16 ? sm3Constants[0] : sm3Constants[1];
      const ff = index < 16 ? (a ^ b ^ c) >>> 0 : ((a & b) | (a & c) | (b & c)) >>> 0;
      const gg = index < 16 ? (e ^ f ^ g) >>> 0 : ((e & f) | (~e & g)) >>> 0;
      const ss1 = rotl32(add32(rotl32(a, 12), e, rotl32(constant, index)), 7);
      const ss2 = (ss1 ^ rotl32(a, 12)) >>> 0;
      const tt1 = add32(ff, d, ss2, folded[index]);
      const tt2 = add32(gg, h, ss1, words[index]);
      d = c;
      c = rotl32(b, 9);
      b = a;
      a = tt1;
      h = g;
      g = rotl32(f, 19);
      f = e;
      e = (tt2 ^ rotl32(tt2, 9) ^ rotl32(tt2, 17)) >>> 0;
    }

    state[0] = (state[0] ^ a) >>> 0;
    state[1] = (state[1] ^ b) >>> 0;
    state[2] = (state[2] ^ c) >>> 0;
    state[3] = (state[3] ^ d) >>> 0;
    state[4] = (state[4] ^ e) >>> 0;
    state[5] = (state[5] ^ f) >>> 0;
    state[6] = (state[6] ^ g) >>> 0;
    state[7] = (state[7] ^ h) >>> 0;
  }

  const out = new Uint8Array(32);
  for (let index = 0; index < 8; index++) {
    out.set(u32be(state[index]), index * 4);
  }
  return out;
}

/* ------------------------------------------------------------------ 杂项辅助 */

function firstNonEmpty(...values) {
  for (const value of values) {
    if (value === null || value === undefined) {
      continue;
    }
    const text = String(value).trim();
    if (text !== "") {
      return text;
    }
  }
  return "";
}

function mapString(row, ...keys) {
  if (!row || typeof row !== "object") {
    return "";
  }
  for (const key of keys) {
    const value = row[key];
    if (value === null || value === undefined) {
      continue;
    }
    if (typeof value === "string") {
      const text = value.trim();
      if (text !== "") {
        return text;
      }
    } else if (typeof value === "boolean") {
      return value ? "true" : "false";
    } else if (typeof value === "number") {
      return Number.isInteger(value) ? String(value) : String(value);
    } else if (typeof value === "bigint") {
      return value.toString();
    }
  }
  return "";
}

function mapStringList(row, ...keys) {
  const seen = new Set();
  const out = [];
  const add = (value) => {
    const text = String(value).trim();
    if (text !== "" && !seen.has(text)) {
      seen.add(text);
      out.push(text);
    }
  };
  if (!row || typeof row !== "object") {
    return out;
  }
  for (const key of keys) {
    const value = row[key];
    if (value === null || value === undefined) {
      continue;
    }
    if (typeof value === "string") {
      for (const part of value.split(/[,/，、]/)) {
        add(part);
      }
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const name = mapString(item, "name", "title", "label", "tag");
          if (name !== "") {
            add(name);
            continue;
          }
        }
        if (item !== null && item !== undefined) {
          add(item);
        }
      }
    }
  }
  return out;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nested(value, ...keys) {
  let current = value;
  for (const key of keys) {
    if (!isRecord(current)) {
      return null;
    }
    current = current[key];
  }
  return current === undefined ? null : current;
}

function nestedMap(value, ...keys) {
  const found = nested(value, ...keys);
  return isRecord(found) ? found : null;
}

function anyList(value) {
  if (Array.isArray(value)) {
    return value;
  }
  if (isRecord(value)) {
    for (const key of ["list", "items", "data"]) {
      const found = anyList(value[key]);
      if (found.length > 0) {
        return found;
      }
    }
  }
  return [];
}

function parseInteger(value) {
  const text = String(value === null || value === undefined ? "" : value).trim();
  if (text === "") {
    return NaN;
  }
  const number = Number(text);
  return Number.isFinite(number) ? Math.trunc(number) : NaN;
}

function parseFloatValue(value) {
  const text = String(value === null || value === undefined ? "" : value).trim();
  if (text === "") {
    return NaN;
  }
  const number = Number(text);
  return Number.isFinite(number) ? number : NaN;
}

function truncate(text, limit) {
  const runes = Array.from(String(text));
  return runes.length > limit ? runes.slice(0, limit).join("") : String(text);
}

function displayTitle(drama) {
  const title = firstNonEmpty(drama && drama.title);
  if (title !== "") {
    return title;
  }
  const name = firstNonEmpty(drama && drama.name);
  return name !== "" ? name : "短剧";
}

function stableSort(list, compare) {
  return list
    .map((value, index) => ({ value, index }))
    .sort((left, right) => compare(left.value, right.value) || left.index - right.index)
    .map((item) => item.value);
}

function message(error) {
  if (error === null || error === undefined) {
    return "未知错误";
  }
  const text = typeof error === "string" ? error : error.message || String(error);
  return text === "" ? "未知错误" : text;
}

function joinErrors(...errors) {
  const texts = errors
    .filter((error) => error !== null && error !== undefined)
    .map((error) => message(error))
    .filter((text, index, list) => text !== "" && list.indexOf(text) === index);
  return texts.length === 0 ? null : new Error(texts.join("；"));
}

/* 与 Go 的 url.QueryEscape 保持一致 */
function queryEscape(value) {
  return String(value).replace(/[^0-9A-Za-z\-_.~]/g, (char) => {
    if (char === " ") {
      return "+";
    }
    const code = char.charCodeAt(0);
    let encoded = "";
    for (const byte of utf8Bytes(char)) {
      encoded += "%" + (byte < 16 ? "0" : "") + byte.toString(16).toUpperCase();
    }
    return encoded === "" ? "%" + code.toString(16).toUpperCase() : encoded;
  });
}

function queryString(values) {
  const keys = Object.keys(values).filter((key) => values[key] !== undefined && values[key] !== null);
  keys.sort();
  return keys.map((key) => queryEscape(key) + "=" + queryEscape(values[key])).join("&");
}

function isHttpAddress(value) {
  if (typeof value !== "string") {
    return false;
  }
  const text = value.trim();
  if (!/^https?:\/\//i.test(text)) {
    return false;
  }
  const rest = text.replace(/^https?:\/\//i, "");
  const slash = rest.indexOf("/");
  const hostPart = slash < 0 ? rest : rest.slice(0, slash);
  return hostPart !== "" && !hostPart.includes("@");
}

function normalizeDate(value) {
  const text = String(value === null || value === undefined ? "" : value).trim();
  if (text === "") {
    return "";
  }
  const matches = text.match(/[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}/g) || [];
  for (const match of matches) {
    const parts = match.split("-");
    const year = Number(parts[0]);
    const month = Number(parts[1]);
    const day = Number(parts[2]);
    if (year >= 2000 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return (
        String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0")
      );
    }
  }
  return "";
}

function chinaDateText(stamp) {
  const date = new Date((stamp + 8 * 3600) * 1000);
  const year = date.getUTCFullYear();
  if (year < 2000 || year > 2100) {
    return "";
  }
  return (
    String(year).padStart(4, "0") +
    "-" +
    String(date.getUTCMonth() + 1).padStart(2, "0") +
    "-" +
    String(date.getUTCDate()).padStart(2, "0")
  );
}

function providerTimestampDate(value) {
  const text = String(value === null || value === undefined ? "" : value).trim();
  if (!/^[0-9]+$/.test(text)) {
    return "";
  }
  let stamp = Number(text);
  if (!Number.isFinite(stamp) || stamp <= 0) {
    return "";
  }
  if (stamp > 100000000000) {
    stamp = Math.floor(stamp / 1000);
  }
  return chinaDateText(stamp);
}

function releaseStatusFromRemark(remark) {
  const text = String(remark || "");
  if (text.includes("未完结") || text.includes("更新至") || text.includes("连载")) {
    return "ongoing";
  }
  if (/(?:全\s*\d+\s*集|\d+\s*集全|已完结|大结局)/.test(text) || text.includes("完结")) {
    return "finished";
  }
  return "unknown";
}

function coverAddress(...values) {
  for (const value of values) {
    let text = String(value === null || value === undefined ? "" : value).trim();
    if (text === "" || text.length > 8192) {
      continue;
    }
    if (text.startsWith("//")) {
      text = "https:" + text;
    }
    if (isHttpAddress(text)) {
      return text;
    }
  }
  return "";
}

function hongguoHeat(row) {
  const hot = nestedMap(row, "hot_score_data");
  const score = firstNonEmpty(mapString(hot, "score"), mapString(row, "hot_score"));
  if (score !== "") {
    const value = Number(score);
    if (Number.isFinite(value) && value >= 0) {
      return score;
    }
  }
  return mapString(hot, "text");
}

function hongguoOnlineDate(row, now) {
  const stampDate = providerTimestampDate(mapString(row, "first_visible_time"));
  if (stampDate !== "") {
    return stampDate;
  }
  const day = new Date(now + 8 * 3600 * 1000);
  const today = chinaDateText(Math.floor(now / 1000));
  const yesterday = chinaDateText(Math.floor(now / 1000) - 86400);
  for (const value of anyList(row && row.sub_title_list)) {
    const label = mapString(nestedMap(value), "content");
    if (label === "今日上新") {
      return today;
    }
    if (label === "昨日上新") {
      return yesterday;
    }
    if (label.endsWith("上新")) {
      const date = normalizeDate(label);
      if (date !== "") {
        return date;
      }
    }
  }
  return "";
}

/* ------------------------------------------------------------------ 状态 */

const stateStore = {
  version: 2,
  deviceId: "",
  installId: "",
  registered: false,
  cdid: "",
  openudid: "",
  clientudid: "",
  egdi: "",
  playDeviceId: "",
  playInstallId: "",
  playRegistered: false,
  playCdid: "",
  playOpenudid: "",
  playEgdi: "",
  helperDeviceId: "",
  helperInstallId: "",
  helperRegistered: false,
  feeds: {},
};

let stateLoaded = false;
let registerPausedUntil = 0;
let registerPauseError = null;
const detailCache = new Map();
const searchCache = new Map();
const suggestionCache = new Map();
const danmakuCache = new Map();
const searchIds = {};
const processNonce = { value: "", started: 0 };

function newDeviceId() {
  let text = "";
  for (let index = 0; index < 19; index++) {
    text += String(Math.floor(Math.random() * 10));
  }
  return text.replace(/^0+(?=.)/, "");
}

function uuidLike() {
  const raw = randomBytes(16);
  const hex = bytesToHex(raw);
  return (
    hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20, 32)
  );
}

function emptyCursor() {
  return {
    offset: 0,
    sessionId: "",
    lastId: "",
    pageSignature: "",
    initialized: false,
    exhausted: false,
    updatedAt: 0,
  };
}

function loadState() {
  if (!stateLoaded) {
    stateLoaded = true;
    let saved = null;
    try {
      saved = host.cacheGet("hongguo:state");
    } catch (error) {
      saved = null;
    }
    if (typeof saved === "string" && saved !== "") {
      try {
        saved = parseJson(saved);
      } catch (error) {
        saved = null;
      }
    }
    if (isRecord(saved) && (saved.version === 1 || saved.version === 2)) {
      applyState(saved);
    }
  }
  if (stateStore.deviceId === "" || !numericPattern.test(stateStore.deviceId)) {
    stateStore.deviceId = "";
    stateStore.installId = "";
    stateStore.registered = false;
  }
  if (stateStore.installId === "" || !numericPattern.test(stateStore.installId)) {
    stateStore.installId = "";
    stateStore.registered = false;
  }
  if (stateStore.playDeviceId === "" || !numericPattern.test(stateStore.playDeviceId)) {
    stateStore.playDeviceId = "";
    stateStore.playInstallId = "";
    stateStore.playRegistered = false;
  }
  if (stateStore.playInstallId === "" || !numericPattern.test(stateStore.playInstallId)) {
    stateStore.playInstallId = "";
    stateStore.playRegistered = false;
  }
  return stateStore;
}

function applyState(raw) {
  if (!isRecord(raw)) {
    return;
  }
  if (numericPattern.test(String(raw.deviceId || ""))) {
    stateStore.deviceId = String(raw.deviceId);
  }
  if (numericPattern.test(String(raw.installId || ""))) {
    stateStore.installId = String(raw.installId);
  }
  stateStore.registered = raw.registered === true;
  stateStore.cdid = String(raw.cdid || "").slice(0, 64);
  stateStore.openudid = String(raw.openudid || "").slice(0, 64);
  stateStore.clientudid = String(raw.clientudid || "").slice(0, 64);
  stateStore.egdi = String(raw.egdi || "").slice(0, 4096);
  if (numericPattern.test(String(raw.playDeviceId || ""))) {
    stateStore.playDeviceId = String(raw.playDeviceId);
  }
  if (numericPattern.test(String(raw.playInstallId || ""))) {
    stateStore.playInstallId = String(raw.playInstallId);
  }
  stateStore.playRegistered = raw.playRegistered === true;
  stateStore.playCdid = String(raw.playCdid || "").slice(0, 64);
  stateStore.playOpenudid = String(raw.playOpenudid || "").slice(0, 64);
  stateStore.playEgdi = String(raw.playEgdi || "").slice(0, 4096);
  if (numericPattern.test(String(raw.helperDeviceId || ""))) {
    stateStore.helperDeviceId = String(raw.helperDeviceId);
  }
  if (numericPattern.test(String(raw.helperInstallId || ""))) {
    stateStore.helperInstallId = String(raw.helperInstallId);
  }
  stateStore.helperRegistered = raw.helperRegistered === true;
  if (isRecord(raw.feeds)) {
    stateStore.feeds = {};
    for (const name of Object.keys(raw.feeds)) {
      const cursor = raw.feeds[name];
      if (!isRecord(cursor)) {
        continue;
      }
      const normalized = emptyCursor();
      normalized.offset = parseInteger(cursor.offset);
      normalized.sessionId = String(cursor.sessionId === undefined ? "" : cursor.sessionId).slice(0, 4096);
      normalized.lastId = String(cursor.lastId === undefined ? "" : cursor.lastId).slice(0, 256);
      normalized.pageSignature = String(cursor.pageSignature === undefined ? "" : cursor.pageSignature).slice(0, 64);
      normalized.initialized = cursor.initialized === true;
      normalized.exhausted = cursor.exhausted === true;
      normalized.updatedAt = parseInteger(cursor.updatedAt) || 0;
      if (Number.isNaN(normalized.offset) || normalized.offset < 0 || normalized.offset > 1000000) {
        continue;
      }
      stateStore.feeds[name] = normalized;
    }
  }
}

function saveState() {
  try {
    host.cacheSet("hongguo:state", JSON.stringify(stateStore), 0);
  } catch (error) {
    /* 状态写不进去只影响续页，不影响本次结果 */
  }
}

function deviceOf(state, helper) {
  return helper ? [state.helperDeviceId, state.helperInstallId, state.helperRegistered] : [state.deviceId, state.installId, state.registered];
}

function catalogSnapshot() {
  const state = loadState();
  const feeds = {};
  for (const name of Object.keys(state.feeds)) {
    feeds[name] = Object.assign({}, state.feeds[name]);
  }
  return {
    version: 2,
    deviceId: state.deviceId,
    installId: state.installId,
    registered: state.registered,
    cdid: state.cdid,
    openudid: state.openudid,
    clientudid: state.clientudid,
    egdi: state.egdi,
    playDeviceId: state.playDeviceId,
    playInstallId: state.playInstallId,
    playRegistered: state.playRegistered,
    playCdid: state.playCdid,
    playOpenudid: state.playOpenudid,
    playEgdi: state.playEgdi,
    helperDeviceId: state.helperDeviceId,
    helperInstallId: state.helperInstallId,
    helperRegistered: state.helperRegistered,
    feeds,
  };
}

/* ------------------------------------------------------------------ 目录请求签名 */

const v3SboxB64 =
  "+n0Ia5xZs0sEXznQOEqRmQBnpiCf9U2Ccybu3xhmgzOAAxn72f6uqqmwUsYL83klTni0NqxdGieeiNu9PGPsSRXBMB/cuFbUbM3KCUPINaPvHvSW0vwOcnuUhNHqRVpiAj/TEoE0K91+5ijypUYTATsh9mE3KSoN7Yyvv51cuyR2D3XkU4nhmI2xmmVwT1RMWKtub4sjxAcRDLrPoKSO2AU9FLLadMPX577Wf95IFj6FkKFVt3dCIsmGUC4X+WQxLJvxbRxEaOPpqJOXyzJX6+Vxaq3AzMfF/WAdoi1Hp+JRaV56zgpBtpWP97mH4DoGEIq1+FvV8LyS/3wvwugbQOwb2r26mJEMsiuDQTRn+wrYdrVGBVlhI3WQhyrjUBVMrLF5667llUcEaPCGPVGLD8qO5LlO8hKCvA7V9+8oJc9bXelqVQLhM76T5/WtnT45JKji+hdX0HoNCDDWuKON/QeaxB5uImSX0h2wv0VmP2zd2yeApxHcpsVS+MC2yFwAc2B7oBkTqsk1SEvTpM2fmfMQREBUfin0Bh+iq6EvPPavhWI2IX9e3yAas7Tm/3KEj2UmlFp36kN4x0rMLBRrxuh0U/zUHM4xcAMYjJY4MonxOl/X+alpt2M3WMI7w3HLnpIBigtNiJu7T21v4P6lSd5WFgntnMEt7oF92XzRLkJbTcGmXepE/UVOG6E/0YnhfS+q26utWcuxzpooyeD2cDlK1/8w9d28VzsRjbLuALbmGlp8+d7EzS6Au7lMpZ+ECMZvQmzwJ+eLOpxR+2chdUExp8ogQyq3v9l68rX4jCwjg0+PYKAEEzcU4wHFY2ZcdIHfWL1okD3SszT0GZMyKdZJrg1L2AeerB4tC0C4crp2EHGo5FYdSP7lwkeR2ocmnR+Ia8CYviUJlzOjhRZef9xuVOn3qcjow3fQgivsAmKKkg4+sA8F8/GWeDiGNhg8JM8KtFPMYWWkx5TVFX5t73kiNRJqjlIGVXtGZFCV4gzt0xcDopuZ6xz8r9Rzafpf9ywev8jh8592gHFIqpStZPuJxmDDMrNN0uBE3V+oscdoIzTJbRJ/t+sVvqnReJOgDJKk10fjisJwqyZBmnmn2BSFj8BvVtCMEbkuPOKdzw7eA11GPs04Qw8zWtkaZWwiO/wwpojqN6K0jY5RnNZA7vn4hPSul+nKCkVnVwQvg1zVxcSCtqORmB9KrJaBbssbCQivGJVJfVTt+hYxOtq4ZvWl8f4QAQZ0zGPffCgl9s6yT4vlvIdpu4YhBwA25wtQWZsc6GJYGWHyvSdeuh3mmUI9DSq13Fsp8C1MU3tqc04/df9LoTUXVXI5INOw/e8C7Hd+5CvbkMEFnnrUUmskEw==";

const v3AesCon = [
  [1, 0, 2, 3],
  [2, 0, 3, 1],
  [0, 1, 3, 2],
  [1, 0, 2, 3],
];
const v3AesOrder = [
  [0, 9, 14, 11, 4, 13, 2, 7, 8, 1, 6, 15, 12, 5, 10, 3],
  [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
  [0, 9, 14, 7, 4, 13, 2, 11, 8, 1, 6, 3, 12, 5, 10, 15],
  [0, 9, 14, 11, 4, 13, 2, 7, 8, 1, 6, 15, 12, 5, 10, 3],
];
const v3AesInitial = [0xca025ddc, 0x823dc546, 0xc9420583, 0xc298225f];
const v3HashBases = [0xc4a78580, 0xb3c0fd39, 0xc58c5686, 0xc9aa3ba7, 0xf5a7adf2, 0x963c2ed1];
const v3HashTables = [
  [101, 5, 7, 6, 3, 2, 1, 0, 5, 4, 3],
  [96, 0, 6, 7, 5, 3, 2, 1, 5, 4, 4],
  [96, 7, 6, 2, 1, 4, 0, 5, 4, 3, 5],
  [99, 3, 6, 2, 4, 5, 1, 0, 0, 7, 6],
  [96, 0, 5, 6, 7, 3, 1, 2, 5, 4, 4],
  [100, 2, 0, 3, 5, 4, 6, 7, 2, 1, 5],
];

let v3SboxCache = null;
function v3SboxBytes() {
  if (v3SboxCache === null) {
    v3SboxCache = copyBytes(host.base64Decode(v3SboxB64));
  }
  return v3SboxCache;
}

function v3SumMd5(data) {
  let check = 0x20220420;
  const count = Math.min(12, data.length);
  for (let index = 0; index < count; index++) {
    let temp;
    if ((index & 1) === 0) {
      temp = (check >>> 3) ^ check;
      check = (data[index] ^ (check << 7)) >>> 0;
    } else {
      temp = (check >>> 5) ^ check;
      check = ~(data[index] | (check << 11)) >>> 0;
    }
    check = (check ^ temp) >>> 0;
  }
  return ((check | 4) ^ 0x1000000) >>> 0;
}

function v3GetIv(initial, data) {
  let value = initial >>> 0;
  for (let index = 0; index < data.length; index++) {
    const byte = data[index];
    if ((index & 1) === 0) {
      value = ((value >>> 4) ^ value ^ (value << 6) ^ byte) >>> 0;
    } else {
      value = ~(((value >>> 7) ^ value ^ (byte | (value << 12))) >>> 0) >>> 0;
    }
  }
  return value >>> 0;
}

function v3Iv(queryHash, bodyMd5, ts) {
  return v3GetIv(v3GetIv(v3GetIv(0x20230928, queryHash), bodyMd5), u32le(ts));
}

function v3Branch(query, body, ts) {
  const bodyMd5 = body !== null && body !== undefined ? md5Bytes(body) : new Uint8Array(16);
  return (v3Iv(sm3(utf8Bytes(query)), bodyMd5, ts) & 15) % 3;
}

function v3HashFilter(queryHash, bodyMd5, ts) {
  const value = v3Iv(queryHash, bodyMd5, ts);
  if ((value & 15) % 3 !== 0) {
    throw new Error("红果签名分支不匹配");
  }
  const index = ((value & 15) / 3) | 0;
  const base0 = v3HashBases[index];
  const count = (base0 + ts) >>> 0;

  const table = new Uint32Array(64);
  for (let index = 0; index < 64; index++) {
    table[index] = rotl32(v5HashTable[index], -((count + 1) & 255));
  }
  const shift = (count + 2) & 7;
  const padding = new Uint8Array(4);
  [0xfa, 0x45, 0x61, 0xd7].forEach((item, index) => {
    padding[index] = ((item | (item << 8)) >>> shift) & 255;
  });

  const data = concatBytes(queryHash, bodyMd5, u32le(ts), padding, [0, 0, 0, 0, 0, 0, 1, 0xa0]);
  const words = [];
  for (let index = 0; index < data.length; index += 4) {
    words.push(readU32be(data, index));
  }
  for (let index = 0; index < 112; index++) {
    const x = words[index + 1];
    const y = words[index + 14];
    words.push(
      add32(
        words[index],
        words[index + 9],
        (rotl32(x, 14) ^ rotl32(x, 25) ^ (x >>> 3)) >>> 0,
        (rotl32(y, 13) ^ rotl32(y, 15) ^ (y >>> 10)) >>> 0,
      ),
    );
  }

  const initial = [0x7aba4fc8, 0x67166507, 0x6403fa00, 0x340f512f, 984304912, 3005047866, 2874125293, 2152413264].map(
    (item) => rotl32(item, -count),
  );
  const state = initial.slice();
  const c = v3HashTables[index];
  for (let index = 0; index < c[0]; index++) {
    const base = (base0 + index) >>> 0;
    const n1 = (((state[c[3]] ^ state[c[4]]) & state[c[1]]) ^ state[c[3]]) >>> 0;
    const n2 = (rotl32(state[c[1]], 26) ^ rotl32(state[c[1]], 21) ^ rotl32(state[c[1]], 7)) >>> 0;
    const n4 = add32(words[base & 127], n1, n2, table[base & 63], state[c[5]]);
    const n5 = (rotl32(state[c[2]], 30) ^ rotl32(state[c[2]], 19) ^ rotl32(state[c[2]], 10)) >>> 0;
    const n6 = ((state[c[2]] & state[c[6]]) | ((state[c[2]] | state[c[6]]) & state[c[7]])) >>> 0;
    const old = state[c[9]];
    const last = state[7];
    for (let slot = 7; slot >= 1; slot--) {
      state[slot] = state[slot - 1];
    }
    state[0] = last;
    state[c[10]] = add32(n5, n6, n4);
    state[c[8]] = (old + n4) >>> 0;
  }

  const folded = new Uint8Array(16);
  for (let index = 0; index < 8; index++) {
    const word = (state[index] + initial[index]) >>> 0;
    folded[index * 4] = (word >>> 24) & 255;
    folded[index * 4 + 1] = (word >>> 16) & 255;
    folded[index * 4 + 2] = (word >>> 8) & 255;
    folded[index * 4 + 3] = word & 255;
  }
  const output = new Uint8Array(16);
  for (let index = 0; index < 16; index++) {
    output[index] = folded[index] ^ folded[16 + index];
  }
  return concatBytes(output, u32le(v3SumMd5(output)));
}

function v3Xor32(a, b) {
  const out = new Uint8Array(a.length);
  for (let index = 0; index < a.length; index++) {
    out[index] = (a[index] ^ b[index % b.length]) & 255;
  }
  return out;
}

function v3AesCreate(key, ts) {
  const word = ts & 3;
  const source = v3SboxBytes();
  const box = new Uint8Array(256);
  for (let index = 0; index < 256; index++) {
    box[index] = source[word * 256 + index];
  }
  const con = v3AesCon[word];
  const order = v3AesOrder[word];
  const initial = v3AesInitial[word];

  const init4 = u32le(initial);
  const ex = new Array(48).fill(0);
  for (let index = 0; index < 16; index++) {
    ex[index] = (init4[index % 4] ^ key[index % key.length]) & 255;
  }
  let rounds = 8;
  for (let index = 4; index < 12; index++) {
    const at = 4 * (index - 1);
    let x = ex[at];
    let y = ex[at + 1];
    let z = ex[at + 2];
    let w = ex[at + 3];
    if ((index & 3) === 0) {
      const mixed = (((initial >>> (rounds & 24)) ^ box[y]) & 255) >>> 0;
      y = box[z];
      z = box[w];
      w = box[x];
      x = mixed;
    }
    rounds += 2;
    ex[at + 4] = x ^ ex[at - 12];
    ex[at + 5] = y ^ ex[at - 11];
    ex[at + 6] = z ^ ex[at - 10];
    ex[at + 7] = w ^ ex[at - 9];
  }
  const keys = [];
  for (let index = 0; index < 12; index++) {
    keys.push([ex[index * 4], ex[index * 4 + 1], ex[index * 4 + 2], ex[index * 4 + 3]]);
  }
  return { box, con, order, keys };
}

function v3AesXtime(value) {
  let out = value << 1;
  if ((value & 128) !== 0) {
    out ^= 0x1b;
  }
  return out & 255;
}

function v3AesAddCon(ctx, rows, offset) {
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      rows[i][j] ^= ctx.keys[offset + i][ctx.con[j]];
    }
  }
}

function v3AesBlock(ctx, value) {
  const rows = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      rows[i][j] = value[i * 4 + j];
    }
  }
  v3AesAddCon(ctx, rows, 0);

  for (let round = 1; round <= 2; round++) {
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        rows[i][j] = ctx.box[rows[i][j]];
      }
    }
    const before = rows.map((row) => row.slice());
    for (let i = 0; i < 4; i++) {
      rows[i] = before[ctx.con[i]].slice();
    }
    const flat = new Array(16);
    for (let index = 0; index < 16; index++) {
      flat[index] = rows[(index / 4) | 0][index % 4];
    }
    for (let index = 0; index < 16; index++) {
      rows[(index / 4) | 0][index % 4] = flat[ctx.order[index]];
    }
    if (round === 1) {
      for (let i = 0; i < 4; i++) {
        const old = rows[i].slice();
        rows[i] = [old[ctx.con[0]], old[ctx.con[1]], old[ctx.con[2]], old[ctx.con[3]]];
      }
      for (let i = 0; i < 4; i++) {
        const total = rows[0][i] ^ rows[1][i] ^ rows[2][i] ^ rows[3][i];
        const first = rows[0][i];
        rows[0][i] ^= total ^ v3AesXtime(rows[0][i] ^ rows[1][i]);
        rows[1][i] ^= total ^ v3AesXtime(rows[1][i] ^ rows[2][i]);
        rows[2][i] ^= total ^ v3AesXtime(rows[2][i] ^ rows[3][i]);
        rows[3][i] ^= total ^ v3AesXtime(rows[3][i] ^ first);
      }
    }
    v3AesAddCon(ctx, rows, round * 4);
  }

  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      rows[i][j] ^= ctx.keys[4 + i][j];
    }
  }
  const out = new Uint8Array(16);
  for (let index = 0; index < 16; index++) {
    out[index] = rows[(index / 4) | 0][index % 4] & 255;
  }
  return out;
}

function v3AesV3Encrypt(source, key, ivb, ts) {
  if (source.length < 248) {
    throw new Error("红果签名数据过短");
  }
  const plaintext = new Uint8Array(32);
  for (let index = 0; index < 31; index++) {
    const at = index * 8;
    plaintext[index] =
      (((source[at] >>> 4) & 2) |
        (source[at + 1] & 64) |
        ((source[at + 2] >>> 2) & 1) |
        ((source[at + 3] << 3) & 128) |
        ((source[at + 4] >>> 1) & 4) |
        ((source[at + 5] << 3) & 16) |
        ((source[at + 6] << 5) & 32) |
        ((source[at + 7] >>> 4) & 8)) &
      255;
  }
  plaintext[31] = 1;

  const ctx = v3AesCreate(key, ts);
  const first = v3AesBlock(ctx, v3Xor32(plaintext.subarray(0, 16), ivb));
  const second = v3AesBlock(ctx, v3Xor32(plaintext.subarray(16), first));
  const material = concatBytes(first, second);

  const out = new Uint8Array(source.length + 1);
  out[0] = material[31];
  out.set(source, 1);
  for (let index = 0; index < 31; index++) {
    const at = 1 + index * 8;
    const k = material[index];
    out[at] = (out[at] & 0xdf) | ((k << 4) & 32);
    out[at + 1] = (out[at + 1] & 0xbf) | (k & 64);
    out[at + 2] = (out[at + 2] & 0xfb) | ((k << 2) & 4);
    out[at + 3] = (out[at + 3] & 0xef) | ((k >>> 3) & 16);
    out[at + 4] = (out[at + 4] & 0xf7) | ((k + k) & 8);
    out[at + 5] = (out[at + 5] & 0xfd) | ((k >>> 3) & 2);
    out[at + 6] = (out[at + 6] & 0xfe) | ((k >>> 5) & 1);
    out[at + 7] = (out[at + 7] & 0x7f) | ((k << 4) & 128);
  }
  return out;
}

function v3DeviceProto(deviceId) {
  return v5Proto([
    v5Num(1, 1),
    v5Num(2, 2),
    v5TextField(3, "8662"),
    v5TextField(4, deviceId),
    v5TextField(5, "Ai6svO3PyrwDOUSmO6ZcResxu"),
    v5TextField(6, "!noperm!"),
    v5Num(7, -888888),
    v5Num(8, -888888),
    v5Num(9, 3),
    v5Num(10, -888888),
    v5TextField(11, "!notset!"),
    v5TextField(12, "Asia/Shanghai,8"),
    v5TextField(13, "zh_CN"),
    v5Num(14, 4),
    v5Flt(16, 255.24993896484375),
    v5Flt(17, 35.58599090576172),
    v5Flt(18, 3.467449188232422),
    v5Flt(19, 3.467449188232422),
    v5Flt(20, 255.1754913330078),
    v5Flt(21, 42.17544174194336),
    v5TextField(22, "16"),
    v5Num(23, 41),
    v5Num(24, 36),
    v5Num(25, 1728388016635),
    v5Num(26, 1728388016635),
    v5Num(27, 1728388016635),
    v5Num(28, 1728388016637),
    v5Num(29, -1),
    v5TextField(30, "25053RT47C"),
    v5TextField(31, "Redmi"),
    v5TextField(32, "25053RT47C"),
    v5TextField(33, "25053RT47C"),
    v5TextField(34, "Xiaomi"),
    v5TextField(35, "Redmi"),
    v5TextField(36, "Redmi"),
    v5Num(38, 31),
  ]);
}

function v3Helios(ts, rnd) {
  const seed = concatBytes(u32le(rnd), utf8Bytes("8662"));
  const ascii = utf8Bytes(bytesToHex(md5Bytes(seed)));
  const words = [readU64le(ascii, 0), readU64le(ascii, 8)];
  const queue = [readU64le(ascii, 16), readU64le(ascii, 24)];
  const keys = [];
  let left = words[0];
  let right = words[1];
  for (let index = 0; index < 34; index++) {
    keys.push(left);
    const mixed = (((rotl64(right, -8) + left) & mask64) ^ BigInt(index)) & mask64;
    queue.push(mixed);
    left = (mixed ^ rotl64(left, 3)) & mask64;
    right = queue.shift();
  }

  const data = v5Pad16(utf8Bytes(ts + "-1588093228-8662"));
  for (let offset = 0; offset < data.length; offset += 16) {
    let a = readU64le(data, offset);
    let b = readU64le(data, offset + 8);
    for (const key of keys) {
      b = (key ^ ((a + rotl64(b, -8)) & mask64)) & mask64;
      a = (b ^ rotl64(a, 3)) & mask64;
    }
    writeU64le(data, offset, a);
    writeU64le(data, offset + 8, b);
  }
  return base64Encode(concatBytes(u32le(rnd), data));
}

function v3Medusa(rawUrl, body, ts, deviceId, version, nowMs) {
  const bodyMd5 = body !== null && body !== undefined ? md5Bytes(body) : new Uint8Array(16);
  const mark = rawUrl.indexOf("?");
  const query = mark >= 0 ? utf8Bytes(rawUrl.slice(mark + 1)) : new Uint8Array(0);
  const querySm3 = sm3(query);
  const filter = v3HashFilter(querySm3, bodyMd5, ts);

  const nested = v5Proto([v5Num(1, 111), v5Num(2, 10), v5Num(3, 694367), v5Num(5, 586952199)]);
  const messageRand = v3RandomInt();
  const envLaunch = Math.floor(v3RandomFloat() * 21) + 100;
  const envPid = Math.floor(v3RandomFloat() * 2000) + 10001;
  const sub13 = v5Proto([v5Num(1, Math.floor(nowMs / 1000)), v5Num(2, -2), v5Num(4, 200)]);
  const env = v5Proto([
    v5Num(1, envLaunch),
    v5Num(2, 146331399),
    v5Num(3, 146331396),
    v5Num(5, 7),
    v5TextField(6, "v04.06.04.03-bugfix"),
    v5Num(7, envPid),
    v5BytesField(12, v3DeviceProto(deviceId)),
    v5BytesField(13, sub13),
    v5TextField(14, version),
  ]);

  const queryHash = sm3(concatBytes(query, bodyMd5, utf8Bytes("none")));

  const message = v5Proto([
    v5BytesField(1, hexToBytes("f7e85ffad7d7dc3bd62ac87057cf6118")),
    v5Num(2, 3),
    v5Num(3, messageRand),
    v5TextField(4, "8662"),
    v5TextField(5, deviceId),
    v5TextField(6, "1588093228"),
    v5TextField(7, version),
    v5TextField(8, "v04.06.04-ml-android"),
    v5Num(9, 67503104),
    v5BytesField(10, hexToBytes("4001000000000000")),
    v5Num(12, ts),
    v5BytesField(13, filter),
    v5BytesField(14, querySm3.subarray(0, 6)),
    v5BytesField(15, nested),
    v5TextField(16, "AXYQOS6n2m60x1fVZHIrH3iol"),
    v5Num(17, ts),
    v5BytesField(19, queryHash),
    v5TextField(20, "none"),
    v5Num(21, 312),
    v5BytesField(23, env),
    v5TextField(
      24,
      '{"cmr":16777216,"cmr2":16777216,"un_h":1879194040,"vpn":0,"kd":0,"fkd":3672518972,"pd":-1872573247,"dyn":"","do":0,"tk":true}',
    ),
  ]);

  const nonce = v3RandomInt();
  const signKey = hexToBytes("8ebdfa3806ecc5cee79423e6029ed82540bc2218bb7eaef71cb691f7aa8aa2f5");
  const hash = sm3(concatBytes(signKey, u32le(nonce), signKey));
  const high = (nonce >>> 16) & 255;
  const seedValue = ~(((high << 11) | (nonce >>> 24)) ^ (high >>> 5) ^ high) >>> 0;
  const seed = u32le(seedValue);

  const transformed = concatBytes(hexToBytes("4001000000000000"), v5Xmxor(message, hash));
  transformed.reverse();
  for (let index = 0; index < transformed.length; index++) {
    transformed[index] = (transformed[index] ^ seed[~index & 3]) & 255;
  }

  const check = (((querySm3[0] & 63) << 14) | 0x18000001 | ((filter[0] & 63) << 8)) >>> 0;
  const packed = concatBytes(
    [0x35],
    u32le(v3RandomInt()),
    u32le(check),
    transformed,
    [(nonce >>> 16) & 255, (nonce >>> 24) & 255],
  );

  const encrypted = v3AesV3Encrypt(
    packed,
    hexToBytes("f1593376766ea98d34f31b057a9d5be4"),
    hexToBytes("1fe109a4125283f418de9e051a969e12"),
    ts,
  );

  const vector = hexToBytes("03000000f7e85ffad7d7dc3bd62ac87057cf6118");
  const prefix = new Uint8Array(20);
  for (let index = 0; index < 20; index += 4) {
    const value = (readU32le(vector, index) ^ ts) >>> 0;
    prefix.set(u32le(value), index);
  }
  return base64Encode(
    concatBytes(prefix, [nonce & 255, (nonce >>> 8) & 255, 0, 1], encrypted),
  );
}

function v3RandomFloat() {
  const data = randomBytes(4);
  return (readU32le(data, 0) >>> 0) / 4294967296;
}

function v3RandomInt() {
  return readU32le(randomBytes(4), 0) >>> 0;
}

function v3EncComponent(value) {
  let out = "";
  for (const byte of utf8Bytes(value)) {
    const char = String.fromCharCode(byte);
    if (/[0-9A-Za-z_.~*-]/.test(char)) {
      out += char;
    } else if (byte === 0x20) {
      out += "%20";
    } else {
      out += "%" + byte.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}

function v3EncodeParams(params) {
  return params.map((param) => v3EncComponent(param.key) + "=" + v3EncComponent(param.value)).join("&");
}

function v3SetParam(params, key, value) {
  for (const param of params) {
    if (param.key === key) {
      param.value = value;
      return;
    }
  }
  params.push({ key, value });
}

function signV3(base, params, body, deviceId, version, nowMs) {
  const ts = Math.floor(nowMs / 1000) >>> 0;
  for (let offset = 0; offset < 128; offset++) {
    const ticket = nowMs + offset;
    const merged = params.map((param) => ({ key: param.key, value: param.value }));
    v3SetParam(merged, "ts", String(ts));
    v3SetParam(merged, "_rticket", String(ticket));
    const query = v3EncodeParams(merged);
    if (v3Branch(query, body, ts) !== 0) {
      continue;
    }
    const url = base + "?" + query;
    const rnd = Math.floor(v3RandomFloat() * 65536) & 0xffff;
    const headers = {
      "User-Agent": body !== null && body !== undefined ? appPostUserAgent : appUserAgent,
      Accept: "application/json; charset=utf-8,application/x-protobuf",
      "x-ss-req-ticket": String(ticket),
      "x-tt-request-tag": "t=0;n=0",
      "sdk-version": "2",
      "passport-sdk-version": "50561",
      "x-xs-from-web": "0",
      "x-khronos": String(ts),
      "x-ladon": base64Encode(u32be(ts)),
      "x-argus": base64Encode(u32le(ts)),
      "x-gorgon": v5Gorgon(query, body, ts, rnd),
      "x-helios": v3Helios(ts, rnd),
      "x-medusa": v3Medusa(url, body, ts, deviceId, version, nowMs),
      "x-tt-dt": "",
    };
    if (body !== null && body !== undefined) {
      headers["Content-Type"] = "application/json; charset=UTF-8";
      headers["x-vc-bdturing-sdk-version"] = "3.7.2.cn";
      headers["x-ss-stub"] = bytesToHex(md5Bytes(body)).toUpperCase();
    }
    return { url, headers };
  }
  throw new Error("红果请求签名失败");
}

/* ------------------------------------------------------------------ 设备注册（加密报文） */

function sha512Bytes(data) {
  return copyBytes(host.sha512(data));
}

function pkcs7Pad(data) {
  const pad = 16 - (data.length % 16);
  const out = new Uint8Array(data.length + pad);
  out.set(data);
  out.fill(pad, data.length);
  return out;
}

function pkcs7Unpad(data) {
  if (data.length === 0) {
    return data;
  }
  const pad = data[data.length - 1];
  if (pad < 1 || pad > 16 || pad > data.length) {
    return data;
  }
  return data.subarray(0, data.length - pad);
}

function deviceDerive(seed) {
  const salt = hexToBytes(deviceKdfSaltHex);
  return sha512Bytes(concatBytes(sha512Bytes(seed), salt));
}

function ttEncrypt(data) {
  const seed = randomBytes(32);
  const derived = deviceDerive(seed);
  const plain = pkcs7Pad(concatBytes(sha512Bytes(data), data));
  const encrypted = copyBytes(host.aesCbcEncrypt(derived.subarray(0, 16), derived.subarray(16, 32), plain));
  return concatBytes([0x74, 0x63, 0x05, 0x10, 0, 0], seed, encrypted);
}

function ttDecrypt(packet) {
  if (packet.length < 118 || packet[0] !== 0x74 || packet[1] !== 0x63) {
    throw new Error("红果设备注册响应无效");
  }
  const seed = packet.subarray(6, 38);
  const derived = deviceDerive(seed);
  const plain = pkcs7Unpad(copyBytes(host.aesCbcDecrypt(derived.subarray(0, 16), derived.subarray(16, 32), packet.subarray(38))));
  if (plain.length < 64) {
    throw new Error("红果设备注册响应无效");
  }
  const digest = sha512Bytes(plain.subarray(64));
  for (let index = 0; index < 64; index++) {
    if (digest[index] !== plain[index]) {
      throw new Error("红果设备注册响应校验失败");
    }
  }
  return copyBytes(host.gunzip(plain.subarray(64)));
}

function passportEncrypt(plain, seed) {
  const packed = copyBytes(host.gzip(plain));
  if (packed.length >= 10) {
    packed.set([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0], 0);
  }
  const derived = deviceDerive(seed);
  const body = pkcs7Pad(concatBytes(sha512Bytes(packed), packed));
  const encrypted = copyBytes(host.aesCbcEncrypt(derived.subarray(0, 16), derived.subarray(16, 32), body));
  return concatBytes([0x74, 0x63, 0x05, 0x10, 0, 0], seed, encrypted);
}

function passportGorgon(query, body, ts, nonce) {
  const queryMd5 = md5Bytes(utf8Bytes(query));
  const bodyMd5 = body && body.length > 0 ? md5Bytes(body) : new Uint8Array(16);
  const payload = new Uint8Array(20);
  payload.set(queryMd5.subarray(0, 4), 0);
  payload.set(bodyMd5.subarray(0, 4), 4);
  payload.set(u32le(67503104), 12);
  payload.set(u32be(ts), 16);

  const key = [0x4a, 0x40, 0x16, (nonce >>> 8) & 255, 0x47, 0x6c, 1, nonce & 255];
  const table = new Uint8Array(256);
  for (let index = 0; index < 256; index++) {
    table[index] = index;
  }
  let j = 0;
  for (let index = 0; index < 256; index++) {
    j = (j + table[index] + key[index % 8]) & 255;
    table[index] = table[j];
  }
  j = 0;
  const mixed = new Uint8Array(payload.length);
  for (let index = 0; index < payload.length; index++) {
    const slot = index + 1;
    j = (j + table[slot]) & 255;
    const y = table[j];
    table[slot] = y;
    mixed[index] = (payload[index] ^ table[(y + y) & 255]) & 255;
  }
  for (let index = 0; index < mixed.length; index++) {
    const rotated = rotl8(mixed[index], 4);
    const next = index + 1 < mixed.length ? mixed[index + 1] : mixed[0];
    mixed[index] = ~(reverse8((next ^ rotated) & 255) ^ 20) & 255;
  }
  return bytesToHex(concatBytes([0x84, 4, nonce & 255, (nonce >>> 8) & 255, 0x40, 1], mixed));
}

function mainDeviceHeader(prev, nowMs) {
  const cdid = prev && prev.cdid ? prev.cdid : uuidLike();
  const openudid = prev && prev.openudid ? prev.openudid : uuidLike().replace(/-/g, "").slice(0, 16);
  const clientudid = prev && prev.clientudid ? prev.clientudid : uuidLike();
  const header = {
    display_name: "红果免费短剧",
    update_version_code: 71932,
    manifest_version_code: 71932,
    app_version_minor: "",
    aid: 8662,
    channel: "update_64",
    package: "com.phoenix.read",
    app_version: mainDeviceVersionName,
    version_code: 71932,
    sdk_version: "3.7.0-rc.34-fanqie-xiaoshuo",
    sdk_target_version: 29,
    git_hash: "3a88f4e",
    os: "Android",
    os_version: "16",
    os_api: 36,
    device_model: "25053RT47C",
    device_brand: "Redmi",
    device_manufacturer: "Xiaomi",
    cpu_abi: "arm64-v8a",
    release_build: "b5e187f",
    density_dpi: 520,
    display_density: "mdpi",
    resolution: "1280x2772",
    language: "zh",
    timezone: 8,
    access: "wifi",
    not_request_sender: 0,
    carrier: "CHINA MOBILE",
    mcc_mnc: "46000",
    rom: "eng.root.20231116.160340",
    rom_version: "W528JS release-keys",
    cdid,
    sig_hash: "56a962410c494bbaf0b58dba20cae56f",
    openudid,
    clientudid,
    ipv6_list: [],
    region: "CN",
    tz_name: "Asia/Shanghai",
    tz_offset: 28800,
    sim_region: "cn",
    sim_serial_number: [],
    oaid_may_support: false,
    req_id: uuidLike(),
    device_platform: "android",
    custom: {
      account_region_src: "fallback",
      host_bit: 64,
      account_region: "cn",
      dragon_device_type: "phone",
    },
    pre_installed_channel: "",
    apk_first_install_time: nowMs,
    is_system_app: 0,
    sdk_flavor: "china",
    guest_mode: 0,
  };
  if (prev && prev.deviceId) {
    header.device_id = prev.deviceId;
    header.install_id = prev.installId;
  }
  return { header, cdid, openudid, clientudid };
}

function registerMainDevice(prev, nowMs) {
  const built = mainDeviceHeader(prev, nowMs);
  const payload = utf8Bytes(
    JSON.stringify({ magic_tag: "ss_app_log", header: built.header, _gen_time: nowMs }),
  );
  const body = ttEncrypt(copyBytes(host.gzip(payload)));

  let response;
  try {
    response = host.fetch({
      method: "POST",
      url: registerUrl,
      headers: {
        "User-Agent": appUserAgent,
        "Content-Type": "application/octet-stream;tt-data=a",
        "log-encode-type": "gzip",
        "x-ss-dp": "8662",
        "x-ss-req-ticket": String(nowMs),
        "x-vc-bdturing-sdk-version": "4.0.3.cn",
        lc: "101",
        "sdk-version": "2",
        "passport-sdk-version": "5051452",
        "x-neptune": "-8|50:51:59:30:40:47:49:39",
        "x-ss-stub": bytesToHex(md5Bytes(body)).toUpperCase(),
      },
      body,
      limit: 256 * 1024,
      timeoutMs: 20000,
      followRedirects: true,
      anyStatus: true,
    });
  } catch (error) {
    throw new Error("红果设备注册失败：" + message(error));
  }
  if (response.status !== 200) {
    throw new Error("红果设备注册 HTTP " + response.status);
  }

  let raw = typeof response.body === "string" ? utf8Bytes(response.body) : copyBytes(response.body);
  if (raw.length > 6 && raw[0] === 0x74 && raw[1] === 0x63) {
    raw = ttDecrypt(raw);
  }
  let result;
  try {
    result = parseJson(utf8Text(raw));
  } catch (error) {
    throw new Error("红果设备注册返回格式异常");
  }
  const deviceId = mapString(result, "device_id_str", "device_id");
  const installId = mapString(result, "install_id_str", "install_id");
  if (!numericPattern.test(deviceId) || !numericPattern.test(installId) || deviceId === "0" || installId === "0") {
    throw new Error("红果设备注册未返回设备号");
  }
  activateDevice(deviceId, installId, "update_64", 71932, mainDeviceVersionName, appUserAgent);
  return {
    deviceId,
    installId,
    cdid: built.cdid,
    openudid: built.openudid,
    clientudid: built.clientudid,
    egdi: mapString(result, "klink_egdi", "egdi"),
  };
}

function activateDevice(deviceId, installId, channel, versionCode, versionName, userAgent) {
  const url =
    registerBaseUrl +
    "/service/2/app_alert_check/?aid=8662&app_name=novelread&channel=" +
    encodeURIComponent(channel) +
    "&device_id=" +
    encodeURIComponent(deviceId) +
    "&iid=" +
    encodeURIComponent(installId) +
    "&device_platform=android&os=android&version_code=" +
    versionCode +
    "&version_name=" +
    encodeURIComponent(versionName) +
    "&_rticket=" +
    Date.now();
  try {
    host.fetch({
      method: "GET",
      url,
      headers: { "User-Agent": userAgent },
      limit: 16 * 1024,
      timeoutMs: 8000,
      followRedirects: true,
      anyStatus: true,
    });
  } catch (error) {
    /* 激活失败不影响注册结果 */
  }
}

function registerPlayDevice(nowMs) {
  const cdid = uuidLike();
  const clientudid = uuidLike();
  const openudid = uuidLike().replace(/-/g, "").slice(0, 16);
  const header = {
    aid: 8662,
    access: "wifi",
    app_version: "7.3.9.32",
    app_version_minor: "7.3.9.32",
    channel: "xiaomi_8662_64",
    device_brand: "Xiaomi",
    device_manufacturer: "Xiaomi",
    device_model: "23127PN0CC",
    device_category: "phone",
    device_platform: "android",
    os: "Android",
    os_api: 34,
    os_version: "14",
    density_dpi: 460,
    display_density: "xxxhdpi",
    resolution: "2670x1200",
    language: "zh",
    timezone: 8,
    tz_name: "Asia/Shanghai",
    tz_offset: 28800,
    region: "CN",
    package: "com.phoenix.read",
    version_code: 73932,
    manifest_version_code: 73932,
    update_version_code: 73932,
    apk_first_install_time: nowMs,
    cdid,
    clientudid,
    openudid,
    cpu_abi: "arm64-v8a",
    display_name: "红果免费短剧",
    sdk_version: "3.7.2",
    sdk_target_version: 29,
    sdk_flavor: "china",
    guest_mode: 0,
    is_system_app: 0,
    not_request_sender: 0,
    oaid_may_support: true,
    ipv6_list: [],
    sim_serial_number: [],
    device_id: "0",
    install_id: "0",
    req_id: clientudid,
    oaid: {
      req_id: cdid,
      hw_id_version_code: "0",
      take_ms: "6",
      is_track_limited: "false",
      query_times: "1",
      id: cdid,
      time: String(nowMs - 200),
    },
    custom: { is_android_fold: 0, filter_warn: 0, web_ua: "", is_android_pad: 0, client_ipv4: "" },
  };
  const payload = utf8Bytes(
    JSON.stringify({ magic_tag: "ss_app_log", header, _gen_time: nowMs }),
  );
  const seed = randomBytes(32);
  const body = passportEncrypt(payload, seed);

  const ts = Math.floor(nowMs / 1000) >>> 0;
  const params = [
    { key: "channel", value: "xiaomi_8662_64" },
    { key: "cdid", value: cdid },
    { key: "openudid", value: openudid },
    { key: "version_code", value: "73932" },
    { key: "version_name", value: "7.3.9.32" },
    { key: "device_platform", value: "android" },
    { key: "os", value: "android" },
    { key: "ssmix", value: "a" },
    { key: "device_type", value: "23127PN0CC" },
    { key: "device_brand", value: "Xiaomi" },
    { key: "language", value: "zh" },
    { key: "os_api", value: "34" },
    { key: "os_version", value: "14" },
    { key: "manifest_version_code", value: "73932" },
    { key: "resolution", value: "1200*2670" },
    { key: "dpi", value: "460" },
    { key: "update_version_code", value: "73932" },
    { key: "host_abi", value: "arm64-v8a" },
    { key: "dragon_device_type", value: "phone" },
    { key: "pv_player", value: "73932" },
    { key: "compliance_status", value: "0" },
    { key: "need_personal_recommend", value: "1" },
    { key: "player_so_load", value: "1" },
    { key: "is_android_pad_screen", value: "0" },
    { key: "tt_data", value: "a" },
    { key: "ts", value: String(ts) },
    { key: "_rticket", value: String(nowMs) },
    { key: "package", value: "com.phoenix.read" },
  ];
  params.sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
  const query = v3EncodeParams(params);
  const nonce = readU32le(randomBytes(4), 0) & 0xffff;

  let response;
  try {
    response = host.fetch({
      method: "POST",
      url: playRegisterUrl + "?" + query,
      headers: {
        "User-Agent": playRegisterUserAgent,
        "Content-Type": "application/octet-stream;tt-data=a",
        Accept: "application/json; charset=utf-8,application/x-protobuf",
        "Content-Encoding": "gzip",
        "X-Tt-Request-Tag": "t=0;n=1",
        "Log-Encode-Type": "gzip",
        Lc: "102",
        "Sdk-Version": "2",
        "Passport-Sdk-Version": "60755",
        "Passport-Sdk-Settings": "device_transfer_s_0,device_transfer_ab_1",
        "X-SS-DP": "8662",
        "X-Vc-Bdturing-Sdk-Version": "4.0.3.cn",
        "X-Tt-Store-Region": "cn",
        "X-Tt-Store-Region-Src": "did",
        "X-Khronos": String(ts),
        "X-Argus": base64Encode(u32le(ts)),
        "X-SS-Req-Ticket": String(nowMs),
        "X-SS-STUB": bytesToHex(md5Bytes(body)),
        "X-Gorgon": passportGorgon(query, body, ts, nonce),
      },
      body,
      limit: 256 * 1024,
      timeoutMs: 20000,
      followRedirects: true,
      anyStatus: true,
    });
  } catch (error) {
    throw new Error("红果播放设备注册失败：" + message(error));
  }
  if (response.status !== 200) {
    throw new Error("红果播放设备注册 HTTP " + response.status);
  }

  let raw = typeof response.body === "string" ? utf8Bytes(response.body) : copyBytes(response.body);
  if (raw.length > 6 && raw[0] === 0x74 && raw[1] === 0x63) {
    raw = ttDecrypt(raw);
  }
  let result;
  try {
    result = parseJson(utf8Text(raw));
  } catch (error) {
    throw new Error("红果播放设备注册返回格式异常");
  }
  const deviceId = mapString(result, "device_id_str", "device_id");
  const installId = mapString(result, "install_id_str", "install_id");
  if (!numericPattern.test(deviceId) || !numericPattern.test(installId) || deviceId === "0" || installId === "0") {
    throw new Error("红果播放设备注册未返回设备号");
  }
  activateDevice(deviceId, installId, "xiaomi_8662_64", 73932, "7.3.9.32", playRegisterUserAgent);
  return {
    deviceId,
    installId,
    cdid,
    openudid,
    egdi: mapString(result, "klink_egdi", "egdi"),
  };
}

/* ------------------------------------------------------------------ 设备 */

function appQuery(state) {
  const params = [
    { key: "aid", value: "8662" },
    { key: "app_name", value: "novelread" },
    { key: "device_platform", value: "android" },
    { key: "device_type", value: "25053RT47C" },
    { key: "device_brand", value: "Redmi" },
    { key: "channel", value: "update_64" },
    { key: "version_code", value: mainDeviceVersionCode },
    { key: "version_name", value: mainDeviceVersionName },
    { key: "manifest_version_code", value: mainDeviceVersionCode },
    { key: "update_version_code", value: mainDeviceVersionCode },
    { key: "pv_player", value: mainDeviceVersionCode },
    { key: "os", value: "android" },
    { key: "os_version", value: "16" },
    { key: "os_api", value: "36" },
    { key: "ac", value: "wifi" },
    { key: "language", value: "zh" },
    { key: "resolution", value: "1280*2772" },
    { key: "dpi", value: "520" },
    { key: "host_abi", value: "arm64-v8a" },
    { key: "ssmix", value: "a" },
    { key: "dragon_device_type", value: "phone" },
    { key: "compliance_status", value: "0" },
    { key: "need_personal_recommend", value: "1" },
    { key: "player_so_load", value: "1" },
    { key: "is_android_pad_screen", value: "0" },
    { key: "device_id", value: state.deviceId },
    { key: "iid", value: state.installId },
  ];
  if (state.cdid) {
    params.push({ key: "cdid", value: state.cdid });
  }
  if (state.openudid) {
    params.push({ key: "openudid", value: state.openudid });
  }
  if (state.clientudid) {
    params.push({ key: "clientudid", value: state.clientudid });
  }
  return params;
}

function playerQuery(state) {
  const params = [
    { key: "device_platform", value: "android" },
    { key: "os", value: "android" },
    { key: "ssmix", value: "a" },
    { key: "_rticket", value: "0" },
    { key: "cdid", value: state.cdid || state.deviceId },
    { key: "channel", value: "vivo_8662_64" },
    { key: "aid", value: "8662" },
    { key: "app_name", value: "novelread" },
    { key: "version_code", value: "74332" },
    { key: "version_name", value: "7.4.3.32" },
    { key: "manifest_version_code", value: "74332" },
    { key: "update_version_code", value: "74332" },
    { key: "resolution", value: "1920*1080" },
    { key: "dpi", value: "280" },
    { key: "device_type", value: "PGT-AN10" },
    { key: "device_brand", value: "HONOR" },
    { key: "language", value: "zh" },
    { key: "os_api", value: "31" },
    { key: "os_version", value: "12" },
    { key: "ac", value: "wifi" },
    { key: "host_abi", value: "arm64-v8a" },
    { key: "dragon_device_type", value: "phone" },
    { key: "pv_player", value: "74332" },
    { key: "compliance_status", value: "0" },
    { key: "need_personal_recommend", value: "1" },
    { key: "player_so_load", value: "1" },
    { key: "is_android_pad_screen", value: "0" },
    { key: "rom_version", value: "V417IR+release-keys" },
    { key: "iid", value: state.installId },
    { key: "device_id", value: state.deviceId },
  ];
  if (state.egdi) {
    params.push({ key: "klink_egdi", value: state.egdi });
  }
  return params;
}

function ensureDevice(helper, rejected) {
  const state = loadState();
  const settled = () => {
    const [current, , registered] = deviceOf(state, helper);
    return rejected === "" ? registered : rejected !== current;
  };
  if (settled()) {
    return null;
  }
  if (Date.now() < registerPausedUntil) {
    return new Error("红果设备注册暂不可用：" + message(registerPauseError));
  }
  try {
    const prev =
      state.deviceId !== "" && numericPattern.test(state.deviceId)
        ? {
            deviceId: state.deviceId,
            installId: state.installId,
            cdid: state.cdid,
            openudid: state.openudid,
            clientudid: state.clientudid,
          }
        : null;
    const device = registerMainDevice(prev, Date.now());
    state.deviceId = device.deviceId;
    state.installId = device.installId;
    state.cdid = device.cdid;
    state.openudid = device.openudid;
    state.clientudid = device.clientudid;
    state.egdi = device.egdi;
    state.registered = true;
    if (helper) {
      state.helperDeviceId = device.deviceId;
      state.helperInstallId = device.installId;
      state.helperRegistered = true;
    }
    saveState();
    return null;
  } catch (error) {
    registerPausedUntil = Date.now() + registerPauseMs;
    registerPauseError = error;
    return new Error("红果设备注册暂不可用：" + message(error));
  }
}

function ensurePlayDevice(rejected) {
  const state = loadState();
  if (state.playRegistered && (rejected === "" || rejected !== state.playDeviceId)) {
    return null;
  }
  try {
    const device = registerPlayDevice(Date.now());
    state.playDeviceId = device.deviceId;
    state.playInstallId = device.installId;
    state.playCdid = device.cdid;
    state.playOpenudid = device.openudid;
    state.playEgdi = device.egdi;
    state.playRegistered = true;
    saveState();
    return null;
  } catch (error) {
    return new Error("红果播放设备注册暂不可用：" + message(error));
  }
}

function applyExtraParams(params, extra) {
  if (extra && typeof extra === "object") {
    for (const key of Object.keys(extra)) {
      if (extra[key] !== undefined && extra[key] !== null) {
        v3SetParam(params, key, String(extra[key]));
      }
    }
  }
  return params;
}

function appRequest(method, path, extra, payload, options) {
  const opts = options || {};
  const unsigned = opts.unsigned === true;
  const player = opts.player === true;
  const helper = opts.helper === true;

  let registerError = null;
  if (!unsigned) {
    registerError = ensureDevice(helper, "");
  }

  const body = payload === null || payload === undefined ? null : utf8Bytes(JSON.stringify(payload));
  const attempts = Math.min(Math.max(host.retries(), 1), 3);
  let lastError = null;
  let rotations = 0;

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) {
      host.sleep(attempt * 800);
    }
    const nowMs = Date.now();
    const base = appBaseUrls[attempt % appBaseUrls.length];
    const state = loadState();

    let requestUrl;
    let headers;
    if (unsigned) {
      const params = applyExtraParams(appQuery(state), extra);
      requestUrl = base + path + "?" + v3EncodeParams(params);
      headers = {
        "User-Agent": contentUserAgent,
        Accept: "application/json; charset=utf-8",
        "x-ss-req-ticket": String(nowMs),
        "sdk-version": "2",
      };
      if (body !== null) {
        headers["Content-Type"] = "application/json; charset=utf-8";
        headers["X-SS-STUB"] = bytesToHex(md5Bytes(body)).toUpperCase();
      }
    } else if (player) {
      const params = applyExtraParams(playerQuery(state), extra);
      const signedRequest = v5SignPlayback(base + path, params, body, nowMs);
      requestUrl = signedRequest.url;
      headers = Object.assign(
        {
          "User-Agent": playUserAgent,
          Accept: "application/json",
        },
        signedRequest.headers,
      );
    } else {
      const params = applyExtraParams(appQuery(state), extra);
      let version = mainDeviceVersionName;
      for (const param of params) {
        if (param.key === "version_name") {
          version = param.value;
        }
      }
      const signedRequest = signV3(base + path, params, body, state.deviceId, version, nowMs);
      requestUrl = signedRequest.url;
      headers = signedRequest.headers;
    }

    let response;
    try {
      response = host.fetch({
        method,
        url: requestUrl,
        headers,
        body: body === null ? undefined : body,
        limit: 8 * 1024 * 1024,
        timeoutMs: 20000,
        followRedirects: true,
        anyStatus: true,
      });
    } catch (error) {
      lastError = error;
      continue;
    }

    const text = typeof response.body === "string" ? response.body : utf8Text(response.body);

    if (response.status !== 200) {
      lastError = new Error("红果 App 接口 HTTP " + response.status);
      if (response.status >= 400 && response.status < 500) {
        throw lastError;
      }
      continue;
    }

    if (text === "") {
      lastError = new Error("红果 App 接口未返回有效数据");
      if (!unsigned && rotations < 1) {
        const rotateError = ensureDevice(helper, state.deviceId);
        if (rotateError === null) {
          rotations++;
          continue;
        }
        registerError = rotateError;
      }
      if (registerError !== null) {
        lastError = new Error("红果 App 接口未返回有效数据（设备注册失败：" + message(registerError) + "）");
      }
      continue;
    }

    let result;
    try {
      result = parseJson(text);
    } catch (error) {
      throw new Error("红果 App 接口返回格式异常");
    }
    if (!isRecord(result)) {
      throw new Error("红果 App 接口返回格式异常");
    }
    const code = firstNonEmpty(
      mapString(result, "code", "Code", "status_code"),
      mapString(nestedMap(result, "BaseResp"), "StatusCode"),
    );
    if (code !== "" && code !== "0" && code !== "101116") {
      throw new Error("红果 App 接口暂不可用（" + truncate(code, 20) + "）");
    }
    return result;
  }

  throw lastError === null ? new Error("红果 App 接口暂不可用") : lastError;
}

const v5MagicHex = "2d4b4fca49750d433fb5ae2c226dcc56";
const v5KeyHex = "b23c2a470a20d105dc3f8c4438f8272ed46d6c89ffdcdedd5108698d26e9489d";
const v5SboxHex =
  "53290fe9e51f316f90f74a7e034d367784ab49237cd0135cdc632c322fd3be0e2624a417ecd9151a7ff64f60730a87f9445ec6ada2f865d22b696c4188f24c0df37b75510b939f6bc2fe6883e68bc8c722181ba0bdb08c9871b50c9a16b46eea8eed20ba4b8a14e0fcf1468dbbef05a93e5a9d7dcf06898635c1fd99f5de287a80c594daaab19b6279fbd75070cb52eb2555c456e39e7839853874e2f0013ac0b64742d8ca10e4b79c955de8b843ce4ed464a6a72ed508091c92e7b3eedd1e1dd12afac321618fa3d65f9167c982f43d66a53c6a1997585b346dbf9672ff37cdbc073b2dae11453304df00815476b2a13fccdb30b957a8acafe127400248591238922563e36406d37a24100b7902a028044e218453c2a399199c9d13dc40c55ba67e502273850ebdc1a2e2188b8f2d9e3cb909b8c46a2a9f4a6dd93007eafa65b7b3a881aa908cc74f0ad76bbbb58617c37012ca05a469fd44e62eecf1e4272ce860c0ae5eadf99b20d8f0234174006f3f110d7657d01645d4eff8f71471cbfe1cb2f52648727bf3c9de55153e031b4d61757db63dbf7782eeafe9018a8891362fb14759ac32bab03b349aeb5a377c5156be4c8dfbe13a684bda39cf836697c894545fe0f2491acea9fc6252f4ff1e0fe72bd2df6e67a7f635e5bcc6d1a5dd951d89960887a18eb40c785cdb1f80ed42299333ab98cdd67f316cd54346585dccd759fb722789b08807cc0fda293f7e5e1819bb0353517020b31d3d00374952bea2c421e862040a9ec892a05b266b7a0d0cc316f483b81af39715657ffe32ad8de0c13077646035236ee5363e5f900e9a7cf850a81cd9960b6df73317226f99eaa6fff15cec34acb98246639b918ab2851466a7cdfc4ad1b52c2ae95a58d3734e47ddd5b7560193f644ef9c408b7dee39b4d6aabf4de761e3252d4c7ba3843187745d55e6a5db05d42b45caed43c0c5d0b64bfa9d94a4a9d8f2f0e1a108dcfd288fd2bc1fc7bd675412138169cb09249875ba3b68cfb11180afae104fc9789571c6dfce02413886796ae21e3c488cc21b9f423a066c2eabf98e2fdeeb5776e4f5d09a515ba58cbbab3e37b09fd4f6d9244df80512e84cd7956be301cf64f1429d58577cc241f3a2c655144f81aaf95a4e108da894b38970561ae9002619fbbac91fa922ed202bfc62cb08e0de2a7f3631435f8b47c8a3c563b4db4071ce74c46da6fa696a9e282d1e825d663b93bfd56c48dce1884bb10fccea063929f746443fd830a4232e53da21a1f2d1bdfebc3a02c10a1b8ad31d04fd616590d272ac737e98eb33af60528716bee78ec0ee8699031177277d9cff32542c67caf5f44591681335ae0e178f3409a7803db83892dde5b9b7f0c750e24aef077badd678a09b850b84ec1597e4963cb5e675df1c0d6fb618496ecd76c35c798325590c2fb27a5e";

const v5MagicBytes = hexToBytes(v5MagicHex);
const v5KeyBytes = hexToBytes(v5KeyHex);
const v5SboxBytes = hexToBytes(v5SboxHex);

const v5HashTable = [
  0xebb64faf, 0x07aadcc2, 0xcf3187bf, 0xe01138ff,
  0x6d0bfcff, 0x5a30a3be, 0xb41ad638, 0x34180eb8,
  0xf233eb6f, 0xb1a584cc, 0xccc30dc7, 0x47d1db51,
  0xd55653de, 0x70a84fa1, 0x57473c12, 0xf76f0288,
  0x2c077f0a, 0xda0dcad0, 0xfbb86f6c, 0xfdc4cf00,
  0x688a020d, 0xe676c6a6, 0x8cd6338b, 0x1a3c8d0e,
  0xcce8b06b, 0x6ad0ed0b, 0xa0522717, 0xdc71ac83,
  0x2285db71, 0xd5b4dda6, 0x736f8650, 0x6560306c,
  0x617ce2a6, 0xe423417e, 0x0a40e143, 0x544e4032,
  0x88dffb2a, 0x716c1ae0, 0x4c467a88, 0x05b23bb3,
  0xe1d0b866, 0xbaa3dcb8, 0xae3374d3, 0xc3381a50,
  0x1702f75b, 0xfe6da368, 0xf0b4cf48, 0x4e0ffbb8,
  0x72aad10d, 0x26c53a3d, 0xf2bce0f6, 0xb4557581,
  0x4a257fdd, 0x8c3182a2, 0xab0b3b86, 0x3d5dfb14,
  0x4f103634, 0xd37b52d7, 0x444eff16, 0xeb0a33d1,
  0x6ca86f6e, 0x00284ba7, 0x08387cfa, 0x5fb37586,
];

function v5Sm3(data) {
  return sm3(data);
}

function v5Iv(queryHash, bodyMd5, ts) {
  let value = 0x20230928;
  const groups = [queryHash, bodyMd5, u32le(ts)];
  for (const data of groups) {
    for (let index = 0; index < data.length; index++) {
      if ((index & 1) === 0) {
        value = ((value >>> 4) ^ value ^ (value << 6) ^ data[index]) >>> 0;
      } else {
        value = ~(((value >>> 7) ^ value ^ (data[index] | (value << 12))) >>> 0) >>> 0;
      }
    }
  }
  return value >>> 0;
}

function v5Hash(queryHash, bodyMd5, ts) {
  const initialIv = 0x9d4a97c2;
  const count = (initialIv + ts) >>> 0;

  const table = new Uint32Array(64);
  for (let index = 0; index < 64; index++) {
    table[index] = rotl32(v5HashTable[index], -((count + 1) & 255));
  }

  const shift = (count + 2) & 7;
  const padding = new Uint8Array(4);
  [0xfa, 0x45, 0x61, 0xd7].forEach((value, index) => {
    const widened = (value | (value << 8)) >>> 0;
    padding[index] = (widened >>> shift) & 255;
  });

  const data = concatBytes(queryHash, bodyMd5, u32le(ts), padding, [0, 0, 0, 0, 0, 0, 1, 0xa0]);

  const words = [];
  for (let index = 0; index < data.length; index += 4) {
    words.push(readU32be(data, index));
  }
  for (let index = 0; index < 112; index++) {
    const x = words[index + 1];
    const y = words[index + 14];
    words.push(
      add32(
        words[index],
        words[index + 9],
        (rotl32(x, 14) ^ rotl32(x, 25) ^ (x >>> 3)) >>> 0,
        (rotl32(y, 13) ^ rotl32(y, 15) ^ (y >>> 10)) >>> 0,
      ),
    );
  }

  const initial = [
    0x7aba4fc8,
    0x67166507,
    0x6403fa00,
    0x340f512f,
    984304912,
    3005047866,
    2874125293,
    2152413264,
  ].map((value) => rotl32(value, -count));

  const state = initial.slice();
  for (let index = 0; index < 96; index++) {
    const base = (initialIv + index) >>> 0;
    const choose = (((state[4] ^ state[0]) & state[1]) ^ state[4]) >>> 0;
    const sigma1 = (rotl32(state[1], 26) ^ rotl32(state[1], 21) ^ rotl32(state[1], 7)) >>> 0;
    const mixed = add32(words[base & 127], choose, sigma1, table[base & 63], state[6]);
    const sigma0 = (rotl32(state[3], 30) ^ rotl32(state[3], 19) ^ rotl32(state[3], 10)) >>> 0;
    const majority = ((state[3] & state[5]) | ((state[3] | state[5]) & state[2])) >>> 0;
    const old = state[7];
    for (let slot = 7; slot >= 1; slot--) {
      state[slot] = state[slot - 1];
    }
    state[0] = (old + mixed) >>> 0;
    state[7] = add32(sigma0, majority, mixed);
  }

  const digest = new Uint8Array(32);
  for (let index = 0; index < 8; index++) {
    digest.set(u32be(add32(state[index], initial[index])), index * 4);
  }
  const folded = new Uint8Array(16);
  for (let index = 0; index < 16; index++) {
    folded[index] = (digest[index] ^ digest[index + 16]) & 255;
  }

  let check = 0x20220420;
  for (let index = 0; index < 12; index++) {
    if ((index & 1) === 0) {
      const temp = ((check >>> 3) ^ check) >>> 0;
      check = ((folded[index] ^ (check << 7)) ^ temp) >>> 0;
    } else {
      const temp = ((check >>> 5) ^ check) >>> 0;
      check = ~((folded[index] | (check << 11)) >>> 0) ^ temp;
      check = check >>> 0;
    }
  }
  return concatBytes(folded, u32le((((check | 4) ^ 0x1000000) | 0x20) >>> 0));
}

function v5Proto(fields) {
  const out = [];
  for (const field of fields) {
    if (field.kind === "float") {
      appendUvarint(out, field.tag * 8 + 5);
      for (const byte of field.bytes) {
        out.push(byte);
      }
      continue;
    }
    if (field.kind === "num") {
      const value = BigInt(field.value);
      const encoded = value < 0n ? -value * 2n - 1n : value * 2n;
      appendUvarint(out, field.tag * 8);
      appendUvarint(out, encoded);
      continue;
    }
    if (field.bytes.length === 0) {
      continue;
    }
    appendUvarint(out, field.tag * 8 + 2);
    appendUvarint(out, field.bytes.length);
    for (const byte of field.bytes) {
      out.push(byte);
    }
  }
  return new Uint8Array(out);
}

function v5Num(tag, value) {
  return { kind: "num", tag, value };
}

function v5Flt(tag, value) {
  return { kind: "float", tag, bytes: float32le(value) };
}

function v5BytesField(tag, value) {
  return { kind: "bytes", tag, bytes: copyBytes(value) };
}

function v5TextField(tag, value) {
  return { kind: "bytes", tag, bytes: utf8Bytes(value) };
}

function v5Xmxor(data, key) {
  const encoded = new Uint8Array(data.length);
  for (let index = 0; index < data.length; index++) {
    const at = (index * 4) & 28;
    const d0 = key[at];
    const d1 = key[at + 1];
    let mixed = (rotl8(data[index], 4) + d0) & 255;
    mixed = (~mixed ^ d1) & 255;
    mixed = rotl8(mixed, 3);
    mixed = (mixed + d1) & 255;
    mixed = (mixed ^ d0) & 255;
    encoded[data.length - index - 1] = ~mixed & 255;
  }

  const last = encoded.length - 1;
  const tail = (encoded[last] ^ encoded[last - 1]) & 255;
  const head = encoded[0];
  encoded[0] = (((~tail & 255) + head) & 255) & 255;
  encoded[1] = (((encoded[0] ^ encoded[last] ^ 254) & 255) + encoded[1]) & 255;
  encoded[2] = (((tail - head) & 255) ^ rotl8(encoded[1], 3) ^ 2) + encoded[2];
  encoded[2] = encoded[2] & 255;
  for (let index = 0; index < encoded.length - 4; index++) {
    const mixed = (rotl8(encoded[index + 2], 3) ^ encoded[index + 1] ^ (index + 3)) & 255;
    encoded[index + 3] = ((~mixed & 255) + encoded[index + 3]) & 255;
  }
  encoded[last] = (encoded[last] ^ encoded[last - 1]) & 255;

  let sum = 0;
  for (let index = 1; index < encoded.length; index++) {
    sum = (sum + encoded[index]) & 255;
  }
  encoded[0] = (((encoded[0] ^ encoded[1]) & 255) + sum) & 255;
  return encoded;
}

function v5Pad16(data) {
  const padding = 16 - (data.length % 16);
  const out = new Uint8Array(data.length + padding);
  out.set(data);
  out.fill(padding, data.length);
  return out;
}

function v5Helios(ts) {
  const prefix = new Uint8Array(randomBytes(4));
  const hashed = md5Bytes(concatBytes(prefix, utf8Bytes("8662")));
  const ascii = utf8Bytes(bytesToHex(hashed));

  let left = readU64le(ascii, 0);
  let right = readU64le(ascii, 8);
  const queue = [readU64le(ascii, 16), readU64le(ascii, 24)];
  const keys = [];
  for (let index = 0; index < 34; index++) {
    keys.push(left);
    const mixed = (((rotl64(right, -8) + left) & mask64) ^ BigInt(index)) & mask64;
    queue.push(mixed);
    left = (mixed ^ rotl64(left, 3)) & mask64;
    right = queue.shift();
  }

  const data = v5Pad16(utf8Bytes(ts + "-646637794-8662"));
  for (let offset = 0; offset < data.length; offset += 16) {
    let a = readU64le(data, offset);
    let b = readU64le(data, offset + 8);
    for (const key of keys) {
      b = (key ^ ((a + rotl64(b, -8)) & mask64)) & mask64;
      a = (b ^ rotl64(a, 3)) & mask64;
    }
    writeU64le(data, offset, a);
    writeU64le(data, offset + 8, b);
  }
  return base64Encode(concatBytes(prefix, data));
}

const v5CarrierCon = [
  [2, 0, 3, 1],
  [1, 3, 2, 0],
  [3, 2, 1, 0],
  [2, 3, 1, 0],
];
const v5CarrierOrders = [
  [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
  [0, 9, 14, 11, 4, 13, 2, 3, 8, 1, 6, 15, 12, 5, 10, 7],
  [0, 9, 14, 3, 4, 13, 2, 15, 8, 1, 6, 11, 12, 5, 10, 7],
  [0, 9, 14, 15, 4, 13, 2, 3, 8, 1, 6, 11, 12, 5, 10, 7],
];
const v5CarrierInitial = [0xbbb5de72, 0xd4638d5b, 0x92a5f73b, 0x89f8a1c9];
const v5CarrierWire = [6, 5, 3, 4, 2, 7, 1, 0];
const v5CarrierCompact = [1, 7, 3, 6, 2, 0, 4, 5];

function v5Carrier(keyBytes, ivBytes, source, ts) {
  const variant = ts & 3;
  const box = v5SboxBytes.subarray(variant * 256, (variant + 1) * 256);
  const con = v5CarrierCon[variant];
  const order = v5CarrierOrders[variant];
  const initial = v5CarrierInitial[variant];

  const initialBytes = u32le(initial);
  const expanded = new Uint8Array(48);
  for (let index = 0; index < 16; index++) {
    expanded[index] = (initialBytes[index & 3] ^ keyBytes[index]) & 255;
  }

  let rounds = 8;
  for (let index = 4; index < 12; index++) {
    const at = 4 * (index - 1);
    let a = expanded[at];
    let b = expanded[at + 1];
    let c = expanded[at + 2];
    let d = expanded[at + 3];
    if ((index & 3) === 0) {
      const next = (((initial | 0) >> (rounds & 24)) ^ box[b]) & 255;
      b = box[c];
      c = box[d];
      d = box[a];
      a = next;
    }
    rounds += 2;
    expanded[at + 4] = (a ^ expanded[at - 12]) & 255;
    expanded[at + 5] = (b ^ expanded[at - 11]) & 255;
    expanded[at + 6] = (c ^ expanded[at - 10]) & 255;
    expanded[at + 7] = (d ^ expanded[at - 9]) & 255;
  }

  const xt = (value) => (((value & 128) !== 0 ? (value << 1) ^ 0x1b : value << 1) & 255);

  const block = (value) => {
    let rows = [];
    for (let index = 0; index < 4; index++) {
      rows.push([value[index * 4], value[index * 4 + 1], value[index * 4 + 2], value[index * 4 + 3]]);
    }
    const addCon = (offset) => {
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
          rows[i][j] = (rows[i][j] ^ expanded[(offset + i) * 4 + con[j]]) & 255;
        }
      }
    };
    addCon(0);
    for (let round = 1; round <= 2; round++) {
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
          rows[i][j] = box[rows[i][j]];
        }
      }
      const before = rows.map((row) => row.slice());
      for (let i = 0; i < 4; i++) {
        rows[i] = before[con[i]].slice();
      }
      const flat = [];
      for (let i = 0; i < 4; i++) {
        flat.push(...rows[i]);
      }
      for (let index = 0; index < 16; index++) {
        rows[Math.floor(index / 4)][index % 4] = flat[order[index]];
      }
      if (round === 1) {
        for (let i = 0; i < 4; i++) {
          const tmp = [];
          for (let k = 0; k < 4; k++) {
            tmp.push(rows[i][con[k]]);
          }
          rows[i] = tmp;
        }
        for (let index = 0; index < 4; index++) {
          const mixed = (rows[0][index] ^ rows[1][index] ^ rows[2][index] ^ rows[3][index]) & 255;
          const first = rows[0][index];
          rows[0][index] = (rows[0][index] ^ mixed ^ xt(rows[0][index] ^ rows[1][index])) & 255;
          rows[1][index] = (rows[1][index] ^ mixed ^ xt(rows[1][index] ^ rows[2][index])) & 255;
          rows[2][index] = (rows[2][index] ^ mixed ^ xt(rows[2][index] ^ rows[3][index])) & 255;
          rows[3][index] = (rows[3][index] ^ mixed ^ xt(rows[3][index] ^ first)) & 255;
        }
      }
      addCon(round * 4);
    }
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        rows[i][j] = (rows[i][j] ^ expanded[(4 + i) * 4 + j]) & 255;
      }
    }
    const out = [];
    for (let i = 0; i < 4; i++) {
      out.push(...rows[i]);
    }
    return out;
  };

  const plaintext = new Uint8Array(32);
  for (let i = 0; i < 31; i++) {
    for (let j = 0; j < 8; j++) {
      plaintext[i] |= ((source[i * 8 + j] >> v5CarrierWire[j]) & 1) << v5CarrierCompact[j];
    }
  }
  plaintext[31] = 1;

  const input = new Uint8Array(16);
  for (let index = 0; index < 16; index++) {
    input[index] = (plaintext[index] ^ ivBytes[index]) & 255;
  }
  const first = block(input);
  for (let index = 0; index < 16; index++) {
    input[index] = (plaintext[index + 16] ^ first[index]) & 255;
  }
  const key = first.concat(block(input));

  const out = new Uint8Array(1 + source.length);
  out[0] = key[31];
  out.set(source, 1);
  for (let i = 0; i < 31; i++) {
    for (let j = 0; j < 8; j++) {
      const at = 1 + i * 8 + j;
      out[at] &= ~(1 << v5CarrierWire[j]) & 255;
      out[at] |= (((key[i] >> v5CarrierCompact[j]) & 1) << v5CarrierWire[j]) & 255;
    }
  }
  return out;
}

function v5SecToken() {
  const nonce = processNonce.value;
  if (nonce.length === 25 && nonce[0] === "A") {
    return nonce;
  }
  if (nonce.length >= 24) {
    return "A" + nonce.slice(0, 24);
  }
  return "A" + nonce + "A".repeat(24 - nonce.length);
}

function v5Medusa(queryHash, f13, ts, who, nowMs) {
  if (processNonce.value === "") {
    processNonce.value = base64UrlNoPad(randomBytes(18));
    processNonce.started = nowMs;
  }

  const flags = hexToBytes("4480000000000000");
  const secToken = v5SecToken();
  let started = processNonce.started;
  if (!started || started <= 0) {
    started = nowMs;
  }
  const brand = who.deviceBrand === "" ? "HONOR" : who.deviceBrand;

  const device = v5Proto([
    v5Num(1, 1),
    v5Num(2, 2),
    v5TextField(3, "8662"),
    v5TextField(4, who.deviceID),
    v5TextField(5, secToken),
    v5TextField(6, "!noperm!"),
    v5Num(7, -888888),
    v5Num(8, -888888),
    v5Num(9, 3),
    v5Num(10, -888888),
    v5TextField(11, "!notset!"),
    v5TextField(12, "Asia/Shanghai,8"),
    v5TextField(13, "zh_CN"),
    v5Num(14, 4),
    v5Flt(16, 0),
    v5Flt(17, 0),
    v5Flt(18, 0),
    v5Flt(19, 0),
    v5Flt(20, 0),
    v5Flt(21, 0),
    v5TextField(22, who.osVersion),
    v5Num(23, 41),
    v5Num(24, 36),
    v5Num(25, started),
    v5Num(26, started),
    v5Num(27, started),
    v5Num(28, nowMs),
    v5Num(29, -1),
    v5TextField(30, who.deviceType),
    v5TextField(31, brand),
    v5TextField(32, who.deviceType),
    v5TextField(33, who.deviceType),
    v5TextField(34, brand),
    v5TextField(35, brand),
    v5TextField(36, brand),
    v5Num(38, 31),
  ]);

  const envLaunch = (randomBytes(1)[0] % 21) + 100;
  const envPidBytes = randomBytes(2);
  const envPid = ((envPidBytes[0] | (envPidBytes[1] << 8)) % 2000) + 10001;
  const env = v5Proto([
    v5Num(1, envLaunch),
    v5Num(2, 247235599),
    v5Num(3, 247235596),
    v5Num(5, 7),
    v5TextField(6, "v04.10.03.04-bugfix"),
    v5Num(7, envPid),
    v5TextField(8, who.channel),
    v5BytesField(12, device),
    v5BytesField(13, v5Proto([v5Num(1, ts), v5Num(2, -2), v5Num(4, 200)])),
    v5TextField(14, who.versionName),
  ]);

  const nested = v5Proto([v5Num(1, 305), v5Num(2, 4), v5Num(3, 694367), v5Num(5, 1621072674)]);

  const message = v5Proto([
    v5BytesField(1, v5MagicBytes),
    v5Num(2, 5),
    v5Num(3, readU32le(randomBytes(4), 0)),
    v5TextField(4, "8662"),
    v5TextField(5, who.deviceID),
    v5TextField(6, "646637794"),
    v5TextField(7, who.versionName),
    v5TextField(8, "v04.10.03-ml-android"),
    v5Num(9, 0x040a0300),
    v5BytesField(10, flags),
    v5Num(12, ts),
    v5BytesField(13, f13),
    v5BytesField(14, queryHash.subarray(0, 6)),
    v5BytesField(15, nested),
    v5TextField(16, secToken),
    v5Num(17, ts),
    v5TextField(20, "none"),
    v5Num(21, 312),
    v5BytesField(23, env),
    v5TextField(24, '{"cmr":16777216,"cmr2":16777216,"un_h":11,"vpn":0,"kd":0,"dyn":"","do":1,"tk":true}'),
  ]);

  const nonce = readU32le(randomBytes(4), 0);
  const hash = v5Sm3(concatBytes(v5KeyBytes, u32le(nonce), v5KeyBytes));

  const high = (nonce >>> 16) & 255;
  const seedValue = ~(((high << 11) | (nonce >>> 24)) ^ (high >>> 5) ^ high) >>> 0;
  const seed = u32le(seedValue);

  const transformed = concatBytes(flags, v5Xmxor(message, hash));
  transformed.reverse();
  for (let index = 0; index < transformed.length; index++) {
    transformed[index] = (transformed[index] ^ seed[~index & 3]) & 255;
  }

  const check =
    (0x18000001 | ((queryHash[0] & 63) << 14) | ((f13[0] & 63) << 8)) >>> 0;

  const packed = concatBytes(
    [0xca],
    randomBytes(4),
    u32le(check),
    transformed,
    [(nonce >>> 16) & 255, (nonce >>> 24) & 255],
  );

  const encrypted = v5Carrier(
    md5Bytes(v5KeyBytes.subarray(0, 16)),
    md5Bytes(v5KeyBytes.subarray(16, 32)),
    packed,
    ts,
  );

  const prefix = concatBytes(u32le(5), v5MagicBytes);
  const stamp = u32le(ts);
  for (let index = 0; index < prefix.length; index++) {
    prefix[index] = (prefix[index] ^ stamp[index & 3]) & 255;
  }
  const tail = concatBytes(prefix, [nonce & 255, (nonce >>> 8) & 255, 0, 1]);
  return base64Encode(concatBytes(tail, encrypted));
}

function v5Enc(text) {
  const source = utf8Bytes(text);
  let out = "";
  for (const byte of source) {
    const char = String.fromCharCode(byte);
    if (/[0-9A-Za-z_.~*-]/.test(char)) {
      out += char;
    } else if (byte === 0x20) {
      out += "%20";
    } else {
      out += "%" + byte.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}

function v5EncodeParams(params) {
  return params.map((param) => v5Enc(param.key) + "=" + v5Enc(param.value)).join("&");
}

function v5Gorgon(query, body, ts, rnd) {
  const bodyHead = new Uint8Array(4);
  if (body !== null && body !== undefined) {
    bodyHead.set(md5Bytes(body).subarray(0, 4));
  }
  const queryHash = md5Bytes(utf8Bytes(query));

  const payload = concatBytes(queryHash.subarray(0, 4), bodyHead, [0, 0, 0, 0], u32le(67503104), u32be(ts));

  const key = [0x4a, 0x40, 0x16, (rnd >>> 8) & 255, 0x47, 0x6c, 1, rnd & 255];
  const table = new Uint8Array(256);
  for (let index = 0; index < 256; index++) {
    table[index] = index;
  }
  let j = 0;
  for (let index = 0; index < 256; index++) {
    j = (j + table[index] + key[index % 8]) & 255;
    table[index] = table[j];
  }

  j = 0;
  const mixed = new Uint8Array(payload.length);
  for (let offset = 0; offset < payload.length; offset++) {
    const i = offset + 1;
    j = (j + table[i]) & 255;
    const y = table[j];
    table[i] = y;
    mixed[offset] = (payload[offset] ^ table[(y + y) & 255]) & 255;
  }
  for (let index = 0; index < mixed.length; index++) {
    const rotated = rotl8(mixed[index], 4);
    const next = index + 1 < mixed.length ? mixed[index + 1] : mixed[0];
    mixed[index] = ~(reverse8((next ^ rotated) & 255) ^ 20) & 255;
  }

  return "8404" + bytesToHex([rnd & 255, (rnd >>> 8) & 255, 0x40, 1]) + bytesToHex(mixed);
}

function v5SignPlayback(base, params, body, nowMs) {
  const ts = Math.floor(nowMs / 1000) >>> 0;
  const hasBody = body !== null && body !== undefined;
  const bodyMd5 = hasBody ? md5Bytes(body) : new Uint8Array(16);

  for (let offset = 0; offset < 1024; offset++) {
    const query = [];
    for (const param of params) {
      if (param.key === "_rticket") {
        continue;
      }
      query.push(param);
    }
    query.push({ key: "_rticket", value: String(nowMs + offset) });

    const encoded = v5EncodeParams(query);
    const queryHash = v5Sm3(utf8Bytes(encoded));
    if ((v5Iv(queryHash, bodyMd5, ts) & 15) !== 12) {
      continue;
    }

    const who = {
      deviceID: "",
      versionName: "",
      osVersion: "",
      deviceType: "",
      channel: "",
      deviceBrand: "",
    };
    for (const param of query) {
      if (param.key === "device_id") {
        who.deviceID = param.value;
      } else if (param.key === "version_name") {
        who.versionName = param.value;
      } else if (param.key === "os_version") {
        who.osVersion = param.value;
      } else if (param.key === "device_type") {
        who.deviceType = param.value;
      } else if (param.key === "channel") {
        who.channel = param.value;
      } else if (param.key === "device_brand") {
        who.deviceBrand = param.value;
      }
    }
    if (who.deviceBrand === "") {
      who.deviceBrand = "HONOR";
    }

    const f13 = v5Hash(queryHash, bodyMd5, ts);
    const rnd = new Uint8Array(randomBytes(2));
    const headers = {
      "X-Khronos": String(ts),
      "X-Gorgon": v5Gorgon(encoded, body, ts, (rnd[0] | (rnd[1] << 8)) & 0xffff),
      "X-Argus": base64Encode(u32le(ts)),
      "X-Ladon": base64Encode(u32be(ts)),
      "X-Helios": v5Helios(ts),
      "X-Medusa": v5Medusa(queryHash, f13, ts, who, nowMs),
      "X-XS-From-Web": "0",
    };
    if (hasBody) {
      headers["X-SS-STUB"] = bytesToHex(bodyMd5).toUpperCase();
      headers["Content-Type"] = "application/json; charset=utf-8";
    }
    return { url: base + "?" + encoded, headers };
  }
  throw new Error("红果取流签名失败：1024 次尝试未命中 v5 分支");
}

/* ------------------------------------------------------------------ 网页兜底 */

function sliceJsonObject(text) {
  const start = text.indexOf("{");
  if (start < 0) {
    return null;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === "{") {
      depth++;
    } else if (char === "}") {
      depth--;
      if (depth === 0) {
        return text.slice(start, index + 1);
      }
    }
  }
  return null;
}

function parseRouterData(raw) {
  const match = /(?:window\.)?_ROUTER_DATA\s*=\s*/.exec(raw);
  if (!match) {
    return null;
  }
  const slice = sliceJsonObject(raw.slice(match.index + match[0].length));
  if (slice === null) {
    return null;
  }
  try {
    return parseJson(slice);
  } catch (error) {
    return null;
  }
}

function routerLoaderMap(data, ...names) {
  if (!isRecord(data) || !isRecord(data.loaderData)) {
    return null;
  }
  const loader = data.loaderData;
  for (const name of names) {
    const page = nestedMap(loader, name);
    if (page !== null && Object.keys(page).length > 0) {
      return page;
    }
  }
  for (const key of Object.keys(loader)) {
    for (const name of names) {
      const prefix = name.replace(/\$+$/, "");
      if (prefix !== "" && key.startsWith(prefix)) {
        const page = loader[key];
        if (isRecord(page) && Object.keys(page).length > 0) {
          return page;
        }
      }
    }
  }
  return null;
}

function fetchProviderText(url, referer) {
  const response = host.fetchText({ url, referer });
  const body = response && response.body;
  if (typeof body !== "string" || body === "") {
    throw new Error("红果网页未返回内容");
  }
  return body;
}

/* ------------------------------------------------------------------ 剧集解析 */

function dramaFromAny(value, category, now) {
  if (!isRecord(value)) {
    return null;
  }
  const detail = nestedMap(value, "video_data");
  const source = detail !== null && Object.keys(detail).length > 0 ? detail : value;
  const sourceID = firstNonEmpty(
    mapString(source, "series_id_str", "series_id"),
    mapString(value, "series_id_str", "series_id"),
    mapString(source, "keyword"),
    mapString(value, "keyword"),
  );
  if (!numericPattern.test(sourceID)) {
    return null;
  }
  const title = firstNonEmpty(
    mapString(source, "series_title", "series_name", "title"),
    mapString(value, "series_name", "name"),
    sourceID,
  );
  const cover = firstNonEmpty(mapString(source, "series_cover", "cover"), mapString(value, "series_cover"));
  const intro = firstNonEmpty(mapString(source, "series_intro", "video_desc"), mapString(value, "series_intro"));
  const count = firstNonEmpty(mapString(source, "episode_cnt"), mapString(value, "episode_cnt"));
  let remark = firstNonEmpty(mapString(source, "episode_right_text"), mapString(value, "episode_right_text"));
  let releaseStatus = releaseStatusFromRemark(remark);
  const seriesStatus = mapString(source, "series_status");
  if (seriesStatus === "1") {
    releaseStatus = "finished";
  } else if (seriesStatus === "0") {
    releaseStatus = "ongoing";
  }
  if (remark === "" && count !== "") {
    remark = "共" + count + "集";
  }
  const tags = mapStringList(source, "tags");
  for (const item of anyList(source.category_list)) {
    const name = mapString(item, "name");
    if (name !== "" && tags.indexOf(name) < 0) {
      tags.push(name);
    }
  }
  const schema = mapString(source, "category_schema");
  if (schema !== "") {
    try {
      const parsed = parseJson(schema);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const name = mapString(item, "name");
          if (name !== "" && tags.indexOf(name) < 0) {
            tags.push(name);
          }
        }
      }
    } catch (error) {
      /* 分类 schema 解析失败不影响主体 */
    }
  }
  let genre = mapString(source, "category_name", "categoryName", "category");
  if (genre === "" && tags.length > 0) {
    genre = tags[0];
  }
  return {
    id: "hongguo:" + sourceID,
    source: "hongguo",
    sourceId: sourceID,
    title,
    name: title,
    desc: intro,
    intro,
    cover,
    coverUrl: cover,
    categoryName: firstNonEmpty(genre, category),
    channelName: "红果",
    remark,
    totalEpisode: count,
    episodeCount: count,
    tags,
    releaseStatus,
    score: mapString(source, "score"),
    views: mapString(source, "series_play_cnt", "play_cnt"),
    heat: hongguoHeat(source),
    onlineDate: hongguoOnlineDate(source, now),
  };
}

function mergeDrama(base, extra) {
  const merged = Object.assign({}, base);
  const empty = (key) => String(merged[key] === null || merged[key] === undefined ? "" : merged[key]).trim() === "";
  for (const key of ["id", "source", "sourceId", "title", "name", "desc", "intro", "cover", "coverUrl", "totalEpisode", "episodeCount", "channelName", "categoryName", "remark", "score", "views", "heat", "onlineDate", "releaseStatus"]) {
    if (empty(key)) {
      merged[key] = extra[key];
    }
  }
  if ((!Array.isArray(merged.tags) || merged.tags.length === 0) && Array.isArray(extra.tags)) {
    merged.tags = extra.tags;
  }
  return merged;
}

/* ------------------------------------------------------------------ App 目录 */

function cursorOf(name) {
  const state = loadState();
  if (!state.feeds[name]) {
    state.feeds[name] = emptyCursor();
  }
  return state.feeds[name];
}

function saveCursor(name, cursor) {
  const state = loadState();
  state.feeds[name] = cursor;
  saveState();
}

function fetchWebChapters(sourceID) {
  const body = fetchProviderText(siteBaseUrl + "/detail?series_id=" + queryEscape(sourceID), siteBaseUrl + "/");
  const page = routerLoaderMap(parseRouterData(body), "detail_page", "detail_");
  const detail = page === null ? null : nestedMap(page, "seriesDetail");
  if (detail === null || Object.keys(detail).length === 0) {
    throw new Error("红果网页详情为空");
  }
  const title = firstNonEmpty(mapString(detail, "series_name", "series_title", "name"), sourceID);
  const chapters = [];
  anyList(detail.vid_list).forEach((value, index) => {
    const videoId = String(value === null || value === undefined ? "" : value).trim();
    if (videoId === "" || videoId === "<nil>") {
      return;
    }
    const number = index + 1;
    chapters.push({
      id: "hongguo:" + sourceID + ":" + videoId,
      source: "hongguo",
      title: "第" + number + "集",
      videoUrl: cencScheme + videoId,
      currentEpisode: number,
    });
  });
  if (chapters.length === 0) {
    throw new Error("红果详情没有返回剧集 ID");
  }
  return { title, chapters };
}

function chapterIndexOf(chapter, fallback) {
  const raw = chapter && chapter.currentEpisode;
  const number = parseInteger(raw);
  return Number.isNaN(number) || number <= 0 ? fallback : number;
}

function detailPayload(seriesID) {
  return {
    series_id: String(seriesID),
    biz_param: {
      caller_scene: "single_col",
      detail_page_version: 0,
      from_video_id: "",
      need_all_video_definition: false,
      need_mp4_align: false,
      source: 4,
      video_id_type: 1,
    },
  };
}

function appDetail(seriesID, now) {
  if (!numericPattern.test(seriesID)) {
    throw new Error("红果剧集 ID 无效");
  }
  const cached = detailCache.get(seriesID);
  if (cached && now < cached.expiresAt) {
    return cached;
  }
  const result = appRequest("POST", paths.videoDetail, null, detailPayload(seriesID), { player: true });
  const entry = parseAppDetail(result, seriesID, now);
  if (detailCache.size >= 128) {
    detailCache.clear();
  }
  entry.expiresAt = now + detailTtlMs;
  detailCache.set(seriesID, entry);
  return entry;
}

function parseAppDetail(result, seriesID, now) {
  const detail = nestedMap(result, "data", "video_data");
  const returned = mapString(detail, "series_id_str", "series_id");
  if (returned !== seriesID) {
    throw new Error("红果 App 未返回所请求的剧集");
  }
  const drama = dramaFromAny(detail, "短剧", now);
  const chapters = [];
  const seen = new Set();
  const episodes = new Set();
  for (const row of anyList(detail && detail.video_list)) {
    const video = isRecord(row) ? row : null;
    const videoId = mapString(video, "vid");
    const index = parseInteger(mapString(video, "vid_index"));
    if (!video || Number.isNaN(index) || index < 1 || !numericPattern.test(videoId)) {
      throw new Error("红果 App 分集编号或视频 ID 无效");
    }
    const identifier = mapString(video, "series_id");
    if (identifier !== "" && identifier !== seriesID) {
      throw new Error("红果 App 返回了其他剧集的分集");
    }
    if (seen.has(videoId) || episodes.has(index)) {
      throw new Error("红果 App 返回了重复分集");
    }
    seen.add(videoId);
    episodes.add(index);
    const chapter = {
      id: "hongguo:" + seriesID + ":" + videoId,
      source: "hongguo",
      title: "第" + index + "集",
      videoUrl: cencScheme + videoId,
      currentEpisode: index,
    };
    if (typeof video.vertical === "boolean") {
      chapter.vertical = video.vertical;
    }
    chapters.push(chapter);
  }
  chapters.sort((left, right) => chapterIndexOf(left, 0) - chapterIndexOf(right, 0));
  const total = parseInteger(mapString(detail, "episode_cnt"));
  if (chapters.length === 0 || (!Number.isNaN(total) && total > chapters.length)) {
    throw new Error("红果 App 未返回完整分集，已尝试其他详情入口");
  }
  for (let index = 0; index < chapters.length; index++) {
    if (chapterIndexOf(chapters[index], index + 1) !== index + 1) {
      throw new Error("红果 App 分集列表不连续");
    }
  }
  return { drama, chapters };
}

/* ------------------------------------------------------------------ 取流 */

function decodeBase64Strict(value) {
  const text = String(value).trim();
  if (text === "") {
    return null;
  }
  return base64Decode(text);
}

function popCount(value) {
  let count = 0;
  let rest = value >>> 0;
  while (rest !== 0) {
    count += rest & 1;
    rest >>>= 1;
  }
  return count;
}

function contentKey(value) {
  const text = String(value === null || value === undefined ? "" : value);
  if (text.length > 1024) {
    throw new Error("红果媒体密钥数据过长");
  }
  const raw = decodeBase64Strict(text);
  if (raw === null || raw.length < 3) {
    throw new Error("红果媒体密钥编码无效");
  }
  const tagLength = (raw[0] ^ raw[1] ^ raw[2]) - 48;
  const contentLength = raw.length - tagLength - 1;
  if (tagLength < 1 || contentLength < 33 || contentLength >= raw.length) {
    throw new Error("红果媒体密钥结构无效");
  }
  const seed = raw[raw.length - tagLength - 2] ^ raw[raw.length - tagLength - 1];
  const tag = [];
  for (let index = 0; index < tagLength; index++) {
    tag.push(String.fromCharCode(raw[raw.length - tagLength + index] ^ seed));
  }
  const tagText = tag.join("");
  if (tagText === "app_v2" || tagText === "web_v2") {
    throw new Error("红果媒体密钥版本暂不支持");
  }
  const decoded = new Uint8Array(contentLength);
  let previousEven = 250;
  let previousOdd = 85;
  for (let index = 0; index < contentLength; index++) {
    const current = raw[1 + index];
    let previous = previousEven;
    if (index % 2 === 0) {
      previousEven = current;
    } else {
      previous = previousOdd;
      previousOdd = current;
    }
    decoded[index] = (previous ^ current) - 21 - popCount(index);
    decoded[index] &= 255;
  }
  const padding = parseInt(String.fromCharCode(decoded[0]), 36);
  if (Number.isNaN(padding) || contentLength - padding - 1 !== 32) {
    throw new Error("红果媒体密钥内容无效");
  }
  let hex = "";
  for (let index = 1; index < 33; index++) {
    hex += String.fromCharCode(decoded[index]);
  }
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) {
    throw new Error("红果媒体密钥不是有效的 AES-128 密钥");
  }
  return hexToBytes(hex);
}

function mediaAddresses(info) {
  const out = [];
  const seen = new Set();
  const add = (value) => {
    if (typeof value === "string") {
      let address = value.trim();
      if (address.length > 8192) {
        return;
      }
      if (!isHttpAddress(address)) {
        const decoded = decodeBase64Strict(address);
        if (decoded === null) {
          return;
        }
        address = utf8Text(decoded).trim();
      }
      if (isHttpAddress(address) && !seen.has(address)) {
        seen.add(address);
        out.push(address);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        add(item);
      }
    }
  };
  for (const key of ["main_url", "backup_url", "backup_url_1", "backup_url_2", "backup_urls", "url_list"]) {
    add(info[key]);
  }
  return out;
}

function variantHeight(meta) {
  const height = parseInteger(mapString(meta, "vheight"));
  const definitionText = mapString(meta, "definition");
  const definition = parseInteger((definitionText.match(/[0-9]+/) || [""])[0]);
  if (!Number.isNaN(definition) && definition > 0) {
    return definition;
  }
  const width = parseInteger(mapString(meta, "vwidth"));
  if (!Number.isNaN(width) && width > 0 && (Number.isNaN(height) || height === 0 || width < height)) {
    return width;
  }
  return Number.isNaN(height) ? 0 : height;
}

function decodeVideoModel(raw) {
  if (isRecord(raw)) {
    return raw;
  }
  if (typeof raw !== "string") {
    return null;
  }
  const encoded = raw.trim();
  if (encoded === "" || encoded.length > 8 * 1024 * 1024) {
    return null;
  }
  const decoded = decodeBase64Strict(encoded);
  if (decoded !== null && decoded.length > 0) {
    const model = parseVideoModelJson(utf8Text(decoded));
    if (model !== null) {
      return model;
    }
  }
  return parseVideoModelJson(encoded);
}

function parseVideoModelJson(text) {
  try {
    const value = parseJson(text);
    return isRecord(value) ? value : null;
  } catch (error) {
    return null;
  }
}

function videoModelVariants(model) {
  let rows = anyList(model.video_list);
  if (rows.length === 0 && isRecord(model.video_list)) {
    rows = Object.keys(model.video_list)
      .sort()
      .map((key) => model.video_list[key]);
  }
  return rows.filter((row) => isRecord(row));
}

function selectAppMedia(model) {
  const variants = videoModelVariants(model);
  const duration = parseFloatValue(mapString(model, "video_duration", "duration"));
  let keyError = null;
  const choices = [];
  for (const variant of variants) {
    const meta = nestedMap(variant, "video_meta");
    const codec = firstNonEmpty(mapString(meta, "codec_type"), mapString(variant, "codec_type")).toLowerCase();
    if (codec === "bytevc2" || mapString(variant, "gear_des_key").toLowerCase().includes("bytevc2")) {
      continue;
    }
    const addresses = mediaAddresses(variant);
    if (addresses.length === 0) {
      continue;
    }
    const media = {
      referer: mediaReferer,
      durationMs: Number.isNaN(duration) ? 0 : Math.round(duration * 1000),
    };
    const encryption = nestedMap(variant, "encrypt_info");
    if (
      mapString(encryption, "spade_a") !== "" ||
      (encryption !== null && encryption.encrypt === true) ||
      mapString(encryption, "encryption_method") === "cenc-aes-ctr"
    ) {
      try {
        media.cencKey = base64Encode(contentKey(mapString(encryption, "spade_a")));
      } catch (error) {
        keyError = error;
        continue;
      }
    }
    media.quality = variantHeight(meta);
    let score = media.quality * 10;
    if (codec.startsWith("h264") || codec.startsWith("avc")) {
      score++;
    }
    for (const address of addresses) {
      choices.push({ media: Object.assign({}, media, { url: address }), score });
    }
  }
  if (choices.length === 0) {
    if (keyError !== null) {
      throw new Error("红果 App 媒体密钥不可用: " + message(keyError));
    }
    throw new Error("红果 App 未返回兼容的媒体，已跳过不支持的编码");
  }
  const sorted = stableSort(choices, (left, right) => right.score - left.score);
  const selected = Object.assign({}, sorted[0].media);
  selected.variants = sorted.map((choice) => choice.media);
  return selected;
}

function playbackModelOf(result, videoID) {
  const data = nestedMap(result, "data");
  if (data === null) {
    throw new Error("红果 App 接口未返回数据");
  }
  let scope = data;
  const typed = nestedMap(data, "1004");
  if (typed !== null) {
    scope = typed;
  }
  const entry = nestedMap(scope, videoID);
  if (entry === null) {
    throw new Error("红果 App 未返回该集的播放信息");
  }
  if (entry.video_model !== undefined) {
    const decoded = decodeVideoModel(entry.video_model);
    if (decoded !== null) {
      return decoded;
    }
  }
  if (Array.isArray(entry.video_list) && entry.video_list.length > 0) {
    return { video_list: entry.video_list, video_duration: entry.video_duration, duration: entry.duration };
  }
  throw new Error("红果 App 未返回该集的播放信息");
}

function videoModelOf(result, videoID) {
  let data = nestedMap(result, "data");
  if (data === null || Object.keys(data).length === 0) {
    data = result;
  }
  const entry = nestedMap(data, videoID);
  const candidates = [
    entry === null ? undefined : entry.video_model,
    data.video_model,
    nestedMap(data, "video_data") === null ? undefined : nestedMap(data, "video_data").video_model,
  ];
  for (const candidate of candidates) {
    const model = decodeVideoModel(candidate);
    if (model !== null && Object.keys(model).length > 0) {
      return model;
    }
  }
  if (entry !== null && anyList(entry.video_list).length > 0) {
    return entry;
  }
  if (anyList(data.video_list).length > 0) {
    return { video_list: data.video_list, video_duration: data.video_duration, duration: data.duration };
  }
  throw new Error("红果 App 播放信息格式异常");
}

function playbackPayload(videoID) {
  return JSON.stringify({
    biz_param: {
      detail_page_version: 0,
      device_level: 1,
      disable_digg_stat: false,
      disable_video_relate_book: false,
      need_all_video_definition: true,
      need_mp4_align: false,
      use_os_player: false,
      use_server_dns: false,
      video_platform: 1024,
    },
    dr_scene: "player",
    mixed_video_id_map: { 1004: [videoID] },
    video_id: videoID,
    content_type: 1,
  });
}

function playbackQuery(device) {
  return [
    { key: "device_platform", value: "android" },
    { key: "os", value: "android" },
    { key: "ssmix", value: "a" },
    { key: "_rticket", value: "0" },
    { key: "cdid", value: device.cdid || device.deviceId },
    { key: "channel", value: "vivo_8662_64" },
    { key: "aid", value: "8662" },
    { key: "app_name", value: "novelread" },
    { key: "version_code", value: "74332" },
    { key: "version_name", value: "7.4.3.32" },
    { key: "manifest_version_code", value: "74332" },
    { key: "update_version_code", value: "74332" },
    { key: "resolution", value: "1920*1080" },
    { key: "dpi", value: "280" },
    { key: "device_type", value: "PGT-AN10" },
    { key: "device_brand", value: "HONOR" },
    { key: "language", value: "zh" },
    { key: "os_api", value: "31" },
    { key: "os_version", value: "12" },
    { key: "ac", value: "wifi" },
    { key: "host_abi", value: "arm64-v8a" },
    { key: "dragon_device_type", value: "phone" },
    { key: "pv_player", value: "74332" },
    { key: "compliance_status", value: "0" },
    { key: "need_personal_recommend", value: "1" },
    { key: "player_so_load", value: "1" },
    { key: "is_android_pad_screen", value: "0" },
    { key: "rom_version", value: "V417IR+release-keys" },
    { key: "iid", value: device.installId },
    { key: "device_id", value: device.deviceId },
  ];
}

function playbackRequest(videoID, nowMs) {
  const registerError = ensurePlayDevice("");
  if (registerError !== null) {
    throw registerError;
  }
  const state = loadState();
  if (state.playDeviceId === "" || state.playInstallId === "") {
    throw new Error("红果播放设备标识缺失");
  }
  const payload = playbackPayload(videoID);
  const body = new Uint8Array(host.gzip(utf8Bytes(payload)));
  const device = {
    deviceId: state.playDeviceId,
    installId: state.playInstallId,
    cdid: state.playCdid,
  };
  const signed = v5SignPlayback(playBaseUrl + paths.playModel, playbackQuery(device), body, nowMs);

  const response = host.fetch({
    method: "POST",
    url: signed.url,
    headers: Object.assign(
      {
        "User-Agent": playUserAgent,
        Accept: "application/json",
        "Content-Encoding": "gzip",
      },
      signed.headers,
    ),
    body,
    limit: 8 * 1024 * 1024,
    timeoutMs: 20000,
    followRedirects: true,
    anyStatus: true,
  });

  const text = typeof response.body === "string" ? response.body : utf8Text(response.body);
  if (response.status !== 200) {
    throw new Error("红果播放接口 HTTP " + response.status);
  }
  if (text === "") {
    throw new Error("红果 App 接口未返回有效数据");
  }
  let result;
  try {
    result = parseJson(text);
  } catch (error) {
    throw new Error("红果 App 接口返回格式异常");
  }
  if (!isRecord(result)) {
    throw new Error("红果 App 接口返回格式异常");
  }
  return result;
}

function playbackFallbacks(videoID) {
  return [
    {
      path: paths.playModel,
      payload: {
        biz_param: {
          detail_page_version: 0,
          device_level: 4,
          disable_digg_stat: false,
          need_all_video_definition: true,
          need_mp4_align: false,
          use_os_player: false,
          use_server_dns: false,
          video_platform: 1024,
        },
        dr_scene: "player",
        mixed_video_id_map: { [videoID]: [videoID] },
      },
    },
    {
      path: paths.playModel,
      payload: { video_id: videoID, biz_param: { need_all_video_definition: true } },
    },
  ];
}

function resolveAppMedia(videoID, now) {
  if (!numericPattern.test(videoID)) {
    throw new Error("红果视频 ID 无效");
  }
  try {
    const result = playbackRequest(videoID, now);
    return selectAppMedia(playbackModelOf(result, videoID));
  } catch (error) {
    /* 继续走目录接口的兜底请求 */
  }
  let lastError = null;
  for (const request of playbackFallbacks(videoID)) {
    try {
      const result = appRequest("POST", request.path, null, request.payload, { player: true });
      const model = videoModelOf(result, videoID);
      return selectAppMedia(model);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError === null ? new Error("红果 App 未返回播放信息") : lastError;
}

function resolveWebMedia(seriesID, videoID) {
  const pageURL = siteBaseUrl + "/player/" + encodeURIComponent(seriesID) + "/" + encodeURIComponent(videoID);
  const body = fetchProviderText(pageURL, siteBaseUrl + "/");
  const page = routerLoaderMap(parseRouterData(body), "player_", "player_page");
  if (page === null || mapString(page, "vid") !== videoID || mapString(page, "series_id") !== seriesID) {
    throw new Error("红果未返回所请求的剧集，可能仅允许网页试看；请在站点确认该集的访问权限");
  }
  const info = isRecord(page.video_player_info) ? page.video_player_info : {};
  const addresses = mediaAddresses(info);
  if (addresses.length === 0) {
    throw new Error("红果该集未提供公开播放地址，可能需要登录或 App 授权；不会将试看集冒充该集下载");
  }
  const duration = parseFloatValue(mapString(info, "duration"));
  const media = {
    url: addresses[0],
    referer: siteBaseUrl + "/",
    durationMs: Number.isNaN(duration) ? 0 : Math.round(duration * 1000),
  };
  media.variants = addresses.map((address) => Object.assign({}, media, { url: address, variants: undefined }));
  return media;
}

/* ------------------------------------------------------------------ 搜索 */

function normalizeSearchKeyword(keyword) {
  const text = String(keyword === null || keyword === undefined ? "" : keyword).normalize("NFKC").trim();
  if (text === "" || Array.from(text).length > 80 || /[\u0000-\u001f\u007f-\u009f]/.test(text)) {
    throw new Error("请输入 1 至 80 个字符的搜索词");
  }
  return text;
}

function searchText(text) {
  const normalized = String(text || "")
    .normalize("NFKC")
    .replace(/[\s\p{P}]/gu, "")
    .toLowerCase();
  return normalized === "" ? String(text || "").trim().toLowerCase() : normalized;
}

function titleSearchRank(title, query) {
  const words = String(query || "")
    .normalize("NFKC")
    .split(/[\s\p{P}]+/u)
    .filter((word) => word !== "");
  const target = searchText(query);
  const source = searchText(title);
  if (source === target) {
    return 0;
  }
  if (source.startsWith(target)) {
    return 1;
  }
  if (source.includes(target)) {
    return 2;
  }
  let matches = 0;
  for (const word of words) {
    if (source.includes(searchText(word))) {
      matches++;
    }
  }
  if (words.length > 0 && matches === words.length) {
    return 3;
  }
  return 4;
}

function mergeSearchDramas(list, batch) {
  const positions = new Map();
  list.forEach((drama, index) => positions.set(drama.id, index));
  for (const drama of batch) {
    if (!drama || drama.id === "") {
      continue;
    }
    if (positions.has(drama.id)) {
      const index = positions.get(drama.id);
      list[index] = mergeDrama(list[index], drama);
    } else {
      positions.set(drama.id, list.length);
      list.push(drama);
    }
  }
  return list;
}

function suggestionRecords(query, count) {
  const url =
    siteBaseUrl +
    "/incent_resource/suggestion?" +
    queryString({ app_id: "8662", query, count: String(count) });
  const response = host.fetchText({ url, referer: siteBaseUrl + "/" });
  const body = response && response.body;
  if (typeof body !== "string" || body === "") {
    throw new Error("红果搜索联想未返回有效数据");
  }
  if (body.length > 256 * 1024) {
    throw new Error("红果搜索联想响应过大");
  }
  let result;
  try {
    result = parseJson(body);
  } catch (error) {
    throw new Error("红果搜索联想未返回有效数据");
  }
  const rows = isRecord(result) ? (Array.isArray(result.suggest_list) ? result.suggest_list : nested(result, "data", "suggest_list")) : null;
  if (!Array.isArray(rows)) {
    throw new Error("红果搜索联想未返回有效数据");
  }
  return rows.filter((row) => isRecord(row)).map((row) => ({
    name: mapString(row, "name"),
    wordType: mapString(row, "word_type"),
    keyword: row.keyword,
    videoData: isRecord(row.video_data) ? row.video_data : null,
  }));
}

function searchNames(keyword) {
  const cached = suggestionCache.get("names:" + keyword);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.items;
  }
  const records = suggestionRecords(keyword, 50);
  const dramas = [];
  for (const record of records) {
    if (record.wordType !== "short_play_name") {
      continue;
    }
    if (!record.videoData || !numericPattern.test(mapString(record.videoData, "series_id_str", "series_id"))) {
      continue;
    }
    const drama = dramaFromAny({ video_data: record.videoData, name: record.name, keyword: record.keyword }, "短剧", Date.now());
    if (drama !== null && displayTitle(drama) !== drama.sourceId) {
      dramas.push(drama);
    }
  }
  if (suggestionCache.size >= 64) {
    suggestionCache.clear();
  }
  suggestionCache.set("names:" + keyword, { items: dramas, expiresAt: Date.now() + searchTtlMs });
  return dramas;
}

function searchPage(keyword, pageNumber) {
  const offset = String((pageNumber - 1) * 15);
  const extra = {
    version_code: "73532",
    version_name: "7.3.5.32",
    manifest_version_code: "73532",
    update_version_code: "73532",
    pv_player: "73532",
    query: keyword,
    count: "0",
    tab_type: "11",
    offset,
    bookshelf_search_plan: "4",
    search_source: "0",
    use_correct: "true",
    user_is_login: "0",
  };
  if (pageNumber > 1) {
    extra.passback = offset;
    const stored = searchIds[keyword];
    if (stored) {
      extra.search_id = stored;
    }
  }
  const result = appRequest("GET", paths.searchTab, extra, null);
  let tab = null;
  for (const item of anyList(result.search_tabs)) {
    if (isRecord(item) && mapString(item, "tab_type") === "11") {
      tab = item;
    }
  }
  if (tab === null) {
    throw new Error("红果搜索未返回有效结果");
  }
  const searchID = mapString(tab, "search_id");
  if (pageNumber === 1 && searchID !== "") {
    if (Object.keys(searchIds).length >= 64) {
      for (const key of Object.keys(searchIds)) {
        delete searchIds[key];
      }
    }
    searchIds[keyword] = searchID;
  }
  const seen = new Set();
  const items = [];
  for (const cell of anyList(tab.data)) {
    if (!isRecord(cell)) {
      continue;
    }
    for (const video of anyList(cell.video_data)) {
      const drama = dramaFromAny({ video_data: video }, "短剧", Date.now());
      if (drama !== null && !seen.has(drama.id)) {
        seen.add(drama.id);
        items.push(drama);
      }
    }
  }
  if (anyList(tab.data).length > 0 && items.length === 0) {
    throw new Error("红果搜索结果中没有可识别的剧集");
  }
  return {
    items,
    hasMore: tab.has_more === true,
    total: Math.max(parseInteger(mapString(tab, "total")) || 0, items.length),
  };
}

function searchPageCached(keyword, pageNumber) {
  const key = "page:" + keyword + ":" + pageNumber;
  const cached = searchCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.entry;
  }
  const entry = searchPage(keyword, pageNumber);
  if (searchCache.size >= 64) {
    searchCache.clear();
  }
  searchCache.set(key, { entry, expiresAt: Date.now() + searchTtlMs });
  return entry;
}

function searchDramas(keyword) {
  const normalized = normalizeSearchKeyword(keyword);
  const cached = searchCache.get("entry:" + normalized);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.entry;
  }
  let names = [];
  let namesError = null;
  try {
    names = searchNames(normalized);
  } catch (error) {
    namesError = error;
  }
  let page = null;
  let pageError = null;
  try {
    page = searchPageCached(normalized, 1);
  } catch (error) {
    pageError = error;
  }
  if (pageError !== null && namesError !== null) {
    throw joinErrors(pageError, namesError);
  }
  if (pageError !== null && names.length === 0 && namesError !== null) {
    throw joinErrors(pageError, namesError);
  }
  const entry = {
    items: mergeSearchDramas(mergeSearchDramas([], page === null ? [] : page.items), names),
    total: page === null ? names.length : page.total,
    hasMore: page === null ? false : page.hasMore,
    warning: "",
  };
  entry.items = stableSort(entry.items, (left, right) => {
    const leftRank = titleSearchRank(displayTitle(left), normalized);
    const rightRank = titleSearchRank(displayTitle(right), normalized);
    if (leftRank !== rightRank) {
      return leftRank - rightRank;
    }
    return 0;
  });
  if (pageError !== null) {
    entry.warning = "红果综合搜索暂不可用，已保留名称匹配结果，可重试";
  } else if (namesError !== null) {
    entry.warning = "红果名称检索暂不可用，结果可能缺少部分剧集，可重试";
  }
  if (entry.total < entry.items.length) {
    entry.total = entry.items.length;
  }
  if (entry.warning === "" && searchCache.size < 64) {
    searchCache.set("entry:" + normalized, { entry, expiresAt: Date.now() + searchTtlMs });
  }
  return entry;
}

function searchScore(dramaId, title) {
  let keyword;
  try {
    keyword = normalizeSearchKeyword(title);
  } catch (error) {
    return "";
  }
  try {
    const page = searchPageCached(keyword, 1);
    for (const drama of page.items) {
      if (drama.id === dramaId) {
        return drama.score;
      }
    }
  } catch (error) {
    return "";
  }
  return "";
}

function htmlNodes(root, predicate, out) {
  const found = out || [];
  if (!root || typeof root !== "object") {
    return found;
  }
  if (predicate(root)) {
    found.push(root);
  }
  for (const child of root.children || []) {
    htmlNodes(child, predicate, found);
  }
  return found;
}

function htmlAttr(node, name) {
  return node && node.attrs && node.attrs[name] !== undefined ? String(node.attrs[name]) : "";
}

function htmlText(node) {
  if (!node || typeof node !== "object") {
    return "";
  }
  let text = node.text ? String(node.text) : "";
  for (const child of node.children || []) {
    text += htmlText(child);
  }
  return text;
}

function htmlParse(body) {
  if (body.length > 4 * 1024 * 1024) {
    throw new Error("红果榜单页面过大");
  }
  return host.parseHtml(body);
}

function tagOf(node) {
  return node && node.tag ? String(node.tag).toLowerCase() : "";
}

function rankingPathFor(boardID) {
  const board = rankingBoards[boardID];
  if (!board) {
    throw new Error("红果榜单无效");
  }
  return board;
}

function rankingPageOf(address, board) {
  const parsed = host.parseUrl(address);
  const pathname = "/" + String(parsed.path || "").replace(/^\/+|\/+$/g, "");
  if (pathname !== "/rank/" + board.path) {
    return 0;
  }
  if (parsed.hostname !== "" && parsed.hostname !== "hongguoduanju.com" && parsed.hostname !== "www.hongguoduanju.com") {
    return 0;
  }
  const query = parsed.query || "";
  const match = /(?:^|&)page=([^&]*)/.exec(query);
  if (!match) {
    return 1;
  }
  const value = parseInteger(decodeURIComponent(match[1].replace(/\+/g, " ")));
  return Number.isNaN(value) || value < 1 || value > 500 ? 0 : value;
}

function rankingDramaId(address) {
  const parsed = host.parseUrl(address);
  const pathname = "/" + String(parsed.path || "").replace(/^\/+|\/+$/g, "");
  if (pathname !== "/detail") {
    return "";
  }
  if (parsed.hostname !== "" && parsed.hostname !== "hongguoduanju.com" && parsed.hostname !== "www.hongguoduanju.com") {
    return "";
  }
  const match = /(?:^|&)series_id=([^&]*)/.exec(parsed.query || "");
  const id = match ? decodeURIComponent(match[1].replace(/\+/g, " ")) : "";
  return numericPattern.test(id) ? id : "";
}

function rankingFromJsonLd(body, board, page) {
  const pattern = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = pattern.exec(body)) !== null) {
    let value;
    try {
      value = parseJson(match[1]);
    } catch (error) {
      continue;
    }
    if (!isRecord(value) || mapString(value, "@type") !== "ItemList") {
      continue;
    }
    const actual = rankingPageOf(mapString(value, "url"), board);
    const items = Array.isArray(value.itemListElement) ? value.itemListElement : [];
    if (actual !== page || items.length === 0 || items.length > 20) {
      continue;
    }
    const out = [];
    for (const row of items) {
      const id = rankingDramaId(mapString(row, "url"));
      const title = mapString(row, "name");
      out.push({
        rank: parseInteger(mapString(row, "position")) || 0,
        drama: {
          id: "hongguo:" + id,
          source: "hongguo",
          sourceId: id,
          title,
          name: title,
          channelName: "红果",
        },
        metric: "",
      });
    }
    return out;
  }
  return null;
}

function rankingFromArticle(article) {
  const label = htmlAttr(article, "aria-labelledby");
  const id = label.replace(/^rank-title-/, "");
  if (!numericPattern.test(id) || label === id) {
    return null;
  }
  const headings = htmlNodes(article, (node) => (tagOf(node) === "h2" || tagOf(node) === "h3") && htmlAttr(node, "id") === label);
  if (headings.length !== 1) {
    return null;
  }
  const title = htmlText(headings[0]).trim();
  if (title === "" || Array.from(title).length > 200) {
    return null;
  }
  const drama = {
    id: "hongguo:" + id,
    source: "hongguo",
    sourceId: id,
    title,
    name: title,
    channelName: "红果",
  };
  let rank = 0;
  for (const link of htmlNodes(article, (node) => tagOf(node) === "a" && htmlAttr(node, "aria-label").startsWith("查看"))) {
    if (rankingDramaId(htmlAttr(link, "href")) !== id) {
      return null;
    }
    const value = parseInteger(htmlText(link).trim());
    if (!Number.isNaN(value) && value > 0 && (rank === 0 || rank === value)) {
      rank = value;
    }
    for (const image of htmlNodes(link, (node) => tagOf(node) === "img")) {
      const cover = coverAddress(htmlAttr(image, "src"));
      if (cover !== "") {
        drama.cover = cover;
        drama.coverUrl = cover;
        break;
      }
    }
  }
  for (const node of htmlNodes(article, (child) => tagOf(child) === "" && child.text)) {
    const text = String(node.text).trim();
    if (/^[0-9]+(?:\.[0-9]+)?[万亿]?热度$/.test(text)) {
      drama.heat = text;
    }
    if (text.startsWith("评分")) {
      drama.score = text.slice(2).trim();
    }
  }
  for (const paragraph of htmlNodes(article, (node) => tagOf(node) === "p")) {
    const tags = [];
    for (const child of paragraph.children || []) {
      if (tagOf(child) === "span" && (child.children || []).length === 1 && tagOf(child.children[0]) === "") {
        const value = htmlText(child).trim();
        if (value !== "" && Array.from(value).length <= 20 && !value.includes("热度")) {
          tags.push(value);
        }
      }
    }
    if (tags.length > 0) {
      drama.tags = tags;
      drama.categoryName = tags[0];
    } else if ((paragraph.children || []).length === 1 && tagOf(paragraph.children[0]) === "") {
      drama.desc = htmlText(paragraph).trim();
      drama.intro = drama.desc;
    }
  }
  return rank > 0 ? { rank, drama, metric: drama.heat || "" } : null;
}

function parseRanking(body, board, page, loader) {
  const document = htmlParse(body);
  let identified = loader !== null && Object.keys(loader).length > 0;
  for (const node of htmlNodes(document, (item) => tagOf(item) === "link" && htmlAttr(item, "rel") === "canonical")) {
    if (rankingPageOf(htmlAttr(node, "href"), board) !== page) {
      throw new Error("红果榜单格式异常");
    }
    identified = true;
  }
  if (!identified) {
    throw new Error("红果榜单未完整返回");
  }
  const pagination = htmlNodes(document, (node) => tagOf(node) === "nav" && htmlAttr(node, "aria-label") === "榜单分页");
  if (pagination.length !== 1) {
    throw new Error("红果榜单未完整返回");
  }
  const current = htmlNodes(pagination[0], (node) => htmlAttr(node, "aria-current") === "page");
  if (current.length !== 1 || htmlText(current[0]).trim() !== String(page)) {
    throw new Error("红果榜单格式异常");
  }
  const result = { items: [], hasMore: false, totalPages: 0, updatedText: loader ? mapString(loader, "updatedText") : "" };
  let maximumPage = page;
  for (const link of htmlNodes(pagination[0], (node) => tagOf(node) === "a")) {
    const actual = rankingPageOf(htmlAttr(link, "href"), board);
    if (actual === 0) {
      throw new Error("红果榜单格式异常");
    }
    if (actual > maximumPage) {
      maximumPage = actual;
    }
    if (htmlAttr(link, "rel") === "next") {
      if (actual !== page + 1) {
        throw new Error("红果榜单格式异常");
      }
      result.hasMore = true;
    }
  }
  if (!result.hasMore) {
    if (maximumPage !== page) {
      throw new Error("红果榜单格式异常");
    }
    result.totalPages = page;
  }
  /* 榜单正文（含热度/封面/标签）优先，JSON-LD 只作为版面变动时的兜底 */
  for (const list of htmlNodes(document, (node) => tagOf(node) === "ol" && htmlAttr(node, "aria-label") !== "")) {
    const articles = htmlNodes(list, (node) => tagOf(node) === "article" && htmlAttr(node, "aria-labelledby").startsWith("rank-title-"));
    if (articles.length === 0) {
      continue;
    }
    if (result.items.length !== 0 || articles.length > 20) {
      throw new Error("红果榜单格式异常");
    }
    for (const article of articles) {
      const item = rankingFromArticle(article);
      if (item === null) {
        throw new Error("红果榜单未完整返回");
      }
      result.items.push(item);
    }
  }
  if (result.items.length === 0) {
    const jsonLd = rankingFromJsonLd(body, board, page);
    if (jsonLd !== null) {
      result.items = jsonLd;
    }
  }
  if (result.items.length === 0) {
    throw new Error("红果榜单未完整返回");
  }
  let previous = (page - 1) * 20;
  const seen = new Set();
  for (const item of result.items) {
    if (!numericPattern.test(item.drama.sourceId) || item.drama.title === "" || item.rank <= previous || item.rank > page * 20 || seen.has(item.drama.sourceId)) {
      throw new Error("红果榜单格式异常");
    }
    seen.add(item.drama.sourceId);
    previous = item.rank;
  }
  if (result.hasMore && result.items.length !== 20) {
    throw new Error("红果榜单未完整返回");
  }
  return result;
}

function rankingPage(boardID, page) {
  const board = rankingPathFor(boardID);
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      host.sleep(attempt * attempt * 300);
    }
    const address = siteBaseUrl + "/rank/" + board.path + (page > 1 ? "?page=" + page : "");
    let body;
    try {
      body = fetchProviderText(address, siteBaseUrl + "/");
    } catch (error) {
      throw error;
    }
    try {
      const loader = routerLoaderMap(parseRouterData(body), "ranking_page", "rank_page");
      return parseRanking(body, board, page, loader);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError === null ? new Error("红果榜单暂不可用") : lastError;
}

/* ------------------------------------------------------------------ 弹幕 */

function playbackIds(task) {
  const dramaId = String((task && task.dramaId) || "");
  const match = /^hongguo:(.+)$/.exec(dramaId);
  if (!match) {
    return null;
  }
  const seriesID = match[1].trim();
  const chapter = task && task.chapter;
  if (!chapter || chapter.source !== "hongguo" || !String(chapter.videoUrl || "").startsWith(cencScheme)) {
    return null;
  }
  const videoID = String(chapter.videoUrl).slice(cencScheme.length);
  if (!numericPattern.test(seriesID) || !numericPattern.test(videoID)) {
    return null;
  }
  return { series: seriesID, video: videoID };
}

function parseDanmaku(result, videoID, start, duration) {
  const data = nestedMap(result, "data");
  const rows = data === null ? null : data.data_list;
  const extra = nestedMap(data, "extra");
  const next = parseInteger(mapString(extra, "next_query_danmaku_list_time"));
  if (!Array.isArray(rows) || Number.isNaN(next) || next <= start || next > danmakuMaxDurationMs) {
    throw new Error("红果弹幕时间段格式无效");
  }
  const page = { episodeId: videoID, items: [], startMs: start, nextMs: Math.min(next, duration), total: 0 };
  const cursorRaw = mapString(nestedMap(data, "common_list_info"), "cursor");
  if (cursorRaw !== "" && cursorRaw.length <= 8192) {
    try {
      const cursor = parseJson(cursorRaw);
      const total = parseInteger(mapString(cursor, "danmaku_count"));
      if (!Number.isNaN(total) && total >= 0) {
        page.total = total;
      }
    } catch (error) {
      /* 游标解析失败只影响总数 */
    }
  }
  const seen = new Set();
  for (const raw of rows) {
    if (!isRecord(raw)) {
      continue;
    }
    const comment = nestedMap(raw, "comment");
    const common = nestedMap(comment, "common");
    if (mapString(common, "group_id") !== videoID || mapString(common, "status") !== "1") {
      continue;
    }
    const position = parseInteger(mapString(nestedMap(comment, "expand"), "offset_time"));
    let text = mapString(nestedMap(common, "content"), "text").replace(/[\u0000-\u001f\u2028\u2029]/g, " ").trim();
    const id = mapString(comment, "comment_id");
    if (Number.isNaN(position) || position < start || position >= page.nextMs || text === "" || id === "" || id.length > 120 || seen.has(id)) {
      continue;
    }
    if (Array.from(text).length > 180) {
      text = Array.from(text).slice(0, 180).join("") + "…";
    }
    seen.add(id);
    page.items.push({ id, text, timeMs: position });
    if (page.items.length === 90) {
      break;
    }
  }
  page.items.sort((left, right) => left.timeMs - right.timeMs);
  return page;
}

function danmaku(series, video, start, duration) {
  if (!numericPattern.test(series) || !numericPattern.test(video) || start < 0 || duration <= start || duration > danmakuMaxDurationMs) {
    throw new Error("弹幕请求参数无效");
  }
  const key = series + ":" + video + ":" + start + ":" + duration;
  const cached = danmakuCache.get(key);
  const now = Date.now();
  if (cached && now < cached.expiresAt) {
    if (cached.error !== null) {
      throw cached.error;
    }
    return Object.assign({}, cached.page, { items: cached.page.items.map((item) => Object.assign({}, item)) });
  }
  let page = null;
  let error = null;
  try {
    const payload = {
      comment_source: 601,
      server_channel: 1000,
      group_id: video,
      group_type: 30,
      comment_type: 20,
      sort: 1,
      count: 90,
      cursor: "",
      aid: 8662,
      compliance_status: 0,
      business_param: {
        book_id: series,
        start_offset_time: start,
        playlet_item_duration: duration,
        need_danmaku_guide_type: [1, 3, 4, 2],
      },
    };
    const result = appRequest("POST", paths.commentList + video + "/v1/", null, payload, { player: true, background: true });
    page = parseDanmaku(result, video, start, duration);
  } catch (caught) {
    error = caught;
  }
  if (danmakuCache.size >= 128) {
    danmakuCache.clear();
  }
  danmakuCache.set(key, {
    page: page === null ? { episodeId: video, items: [], startMs: start, nextMs: start, total: 0 } : page,
    error,
    expiresAt: now + (error === null ? danmakuTtlMs : danmakuErrorTtlMs),
  });
  if (error !== null) {
    throw error;
  }
  return Object.assign({}, page, { items: page.items.map((item) => Object.assign({}, item)) });
}

/* ------------------------------------------------------------------ 元数据 */

function parseWebSortDetail(body, sourceID) {
  const page = routerLoaderMap(parseRouterData(body), "detail_page", "detail_");
  const row = page === null ? null : nestedMap(page, "seriesDetail");
  if (row === null || mapString(row, "series_id", "series_id_str") !== sourceID || mapString(row, "series_name", "series_title") === "") {
    throw new Error("红果网页详情与请求剧集不符");
  }
  const patch = dramaFromAny(row, "", Date.now()) || {};
  const title = mapString(row, "series_name", "series_title");
  patch.title = title;
  patch.name = title;
  patch.onlineDate = providerTimestampDate(mapString(row, "first_visible_time"));
  const cover = coverAddress(mapString(row, "series_cover", "cover"));
  if (cover !== "") {
    patch.cover = cover;
    patch.coverUrl = cover;
  }
  return patch;
}

function extraMetadata(drama, sourceID) {
  const updated = Object.assign({}, drama);
  if (String(sourceID === null || sourceID === undefined ? "" : sourceID).startsWith(bookPrefix)) {
    return updated;
  }
  let patch = null;
  if (!updated.onlineDate) {
    if (!numericPattern.test(sourceID)) {
      throw new Error("红果剧集 ID 无效");
    }
    const body = fetchProviderText(siteBaseUrl + "/detail?series_id=" + queryEscape(sourceID), siteBaseUrl + "/");
    patch = parseWebSortDetail(body, sourceID);
  }
  if (patch !== null && patch.id === updated.id) {
    for (const key of Object.keys(patch)) {
      const value = patch[key];
      if (value === null || value === undefined) {
        continue;
      }
      if (Array.isArray(value) ? value.length > 0 : String(value).trim() !== "") {
        updated[key] = value;
      }
    }
  }
  if (!updated.score) {
    updated.score = searchScore(updated.id, updated.title);
  }
  return updated;
}

/* ------------------------------------------------------------------ 导出 */

function validCategory(category) {
  const text = String(category === null || category === undefined ? "" : category).trim();
  return text === "" || genres.some((genre) => genre.key === text);
}

function bookCacheKey(bookID) {
  return "hongguo:book:" + bookID;
}

function bookCacheRead(bookID) {
  try {
    const raw = host.cacheGet(bookCacheKey(bookID));
    if (typeof raw !== "string" || raw === "") {
      return null;
    }
    const parsed = parseJson(raw);
    return isRecord(parsed) ? parsed : null;
  } catch (error) {
    return null;
  }
}

function bookCacheWrite(bookID, entry) {
  try {
    host.cacheSet(bookCacheKey(bookID), JSON.stringify(entry), bookTtlMs);
  } catch (error) {
    /* 缓存写不进去不影响本次结果 */
  }
}

/* book_data 可能藏在任意一层 cell 里，深度遍历收集 */

function audioDrama(book, category) {
  const bookID = mapString(book, "book_id", "bookId");
  if (!numericPattern.test(bookID)) {
    return null;
  }
  const sourceID = bookPrefix + bookID;
  const title = firstNonEmpty(mapString(book, "book_name", "bookName", "original_book_name"), bookID);
  const cover = firstNonEmpty(
    mapString(book, "audio_thumb_url_hd", "audio_thumb_url"),
    mapString(book, "thumb_url", "horiz_thumb_url"),
  );
  const intro = mapString(book, "abstract", "book_abstract");
  const genre = mapString(book, "category", "genre_name");
  const count = mapString(book, "chapter_number", "serial_count", "chapterNumber");
  const tags = [];
  const kind = mapString(book, "genre");
  if (kind === "4") {
    tags.push("真人录音");
  } else if (kind === "0" || kind === "6") {
    tags.push("AI 朗读");
  }
  for (const tag of mapStringList(book, "tags")) {
    tags.push(tag);
  }
  return {
    id: "hongguo:" + sourceID,
    source: "hongguo",
    sourceId: sourceID,
    title,
    name: title,
    desc: intro,
    intro,
    cover,
    coverUrl: cover,
    categoryName: firstNonEmpty(genre, category),
    channelName: "红果听书",
    remark: count !== "" ? "共" + count + "章" : "",
    badge: count !== "" ? category + " · 共 " + count + " 章" : category,
    totalEpisode: count,
    episodeCount: count,
    tags,
  };
}

function audioTone(bookID) {
  const result = appRequest("GET", paths.audioTone, { book_id: bookID }, null);
  for (const item of anyList(nestedMap(result, "data") === null ? null : nestedMap(result, "data").tts_tones)) {
    const id = parseInteger(mapString(item, "id", "tone_id"));
    if (id > 0) {
      return id;
    }
  }
  return 0;
}

function audioEntry(bookID) {
  if (!numericPattern.test(bookID)) {
    throw new Error("红果听书 ID 无效");
  }
  const cached = bookCacheRead(bookID);
  if (cached !== null) {
    return cached;
  }
  const result = appRequest("GET", paths.audioDetail, { book_id: bookID }, null);
  const detailData = nestedMap(result, "data");
  if (mapString(detailData, "book_id") !== bookID) {
    throw new Error("红果听书未返回所请求的书籍");
  }
  const drama = audioDrama(detailData, "听书");
  if (drama === null) {
    throw new Error("红果听书详情无效");
  }
  const directory = appRequest("GET", paths.audioDirectory, { book_id: bookID }, null);
  const directoryData = nestedMap(directory, "data");
  let items = anyList(directoryData === null ? null : directoryData.item_data_list);
  if (items.length === 0) {
    items = anyList(directoryData === null ? null : directoryData.item_list);
  }
  const chapters = [];
  items.forEach((item, index) => {
    const itemID = mapString(item, "item_id", "chapter_id");
    if (!numericPattern.test(itemID)) {
      return;
    }
    chapters.push({
      id: "hongguo:" + drama.sourceId + ":" + itemID,
      source: "hongguo",
      title: firstNonEmpty(mapString(item, "title"), "第" + (index + 1) + "章"),
      videoUrl: audioScheme + itemID,
      currentEpisode: index + 1,
      mediaType: "audio",
    });
  });
  if (chapters.length === 0) {
    throw new Error("红果听书未返回章节");
  }
  if (drama.totalEpisode === "") {
    drama.totalEpisode = chapters.length;
    drama.episodeCount = chapters.length;
  }
  let tone = 0;
  try {
    tone = audioTone(bookID);
  } catch (error) {
    tone = 0;
  }
  const entry = { drama, chapters, tone };
  bookCacheWrite(bookID, entry);
  return entry;
}

function audioDetail(bookID) {
  const entry = audioEntry(bookID);
  return { drama: entry.drama, chapters: entry.chapters };
}

function resolveAudioMedia(task) {
  const dramaID = String((task && task.dramaId) || "");
  const match = /^hongguo:(.+)$/.exec(dramaID);
  const sourceID = match ? match[1].trim() : "";
  const bookID = sourceID.startsWith(bookPrefix) ? sourceID.slice(bookPrefix.length) : "";
  if (!numericPattern.test(bookID)) {
    throw new Error("红果听书任务无效");
  }
  const chapter = task && task.chapter;
  const itemID = String((chapter && chapter.videoUrl) || "").replace(audioScheme, "");
  if (!numericPattern.test(itemID)) {
    throw new Error("红果听书章节无效");
  }
  const cached = bookCacheRead(bookID);
  let tone = cached === null ? 0 : parseInteger(cached.tone) || 0;
  if (cached === null) {
    try {
      tone = audioTone(bookID);
    } catch (error) {
      tone = 0;
    }
  }
  const extra = { book_id: bookID, item_ids: itemID, req_type: "0" };
  if (tone > 0) {
    extra.tone_id = String(tone);
  }
  const result = appRequest("GET", paths.audioPlayInfo, extra, null);
  for (const item of anyList(result.data)) {
    const address = firstNonEmpty(mapString(item, "main_url", "backup_url"));
    if (address === "") {
      continue;
    }
    if (!isHttpAddress(address)) {
      continue;
    }
    const seconds = parseFloatValue(mapString(item, "duration"));
    const media = {
      url: address,
      referer: mediaReferer,
      durationMs: seconds > 0 ? Math.trunc(seconds * 1000) : 0,
    };
    const keyText = mapString(item, "encryption_key");
    if (keyText !== "" || mapString(item, "is_encrypt") === "true") {
      media.cencKey = base64Encode(contentKey(keyText));
    }
    return media;
  }
  throw new Error("红果听书未返回播放地址");
}

function detail(sourceID) {
  const raw = String(sourceID === null || sourceID === undefined ? "" : sourceID).trim();
  /* 听书/小说的 sourceId 是 book-<book_id>，走书城详情，不参与短剧接口 */
  if (raw.startsWith(bookPrefix)) {
    return audioDetail(raw.slice(bookPrefix.length));
  }
  const id = raw.replace(/^hg-series-v1:/, "");
  if (id === "") {
    throw new Error("红果剧集 ID 无效");
  }
  const now = Date.now();
  let appError = null;
  try {
    const entry = appDetail(id, now);
    return {
      drama: Object.assign({ source: "hongguo", sourceId: id, coverUrl: "" }, entry.drama, { channelName: "红果" }),
      chapters: entry.chapters,
    };
  } catch (error) {
    appError = error;
  }
  try {
    const web = fetchWebChapters(id);
    return {
      drama: { id: "hongguo:" + id, source: "hongguo", sourceId: id, title: web.title, name: web.title, channelName: "红果" },
      chapters: web.chapters,
    };
  } catch (webError) {
    throw new Error("App 详情失败：" + message(appError) + "；网页详情失败：" + message(webError));
  }
}

/*
 * 交付媒体前的收尾。
 *
 * cencKey 必须原样以 base64 字符串交给宿主：宿主 jsMedia.CENCKey 是 []byte，
 * 一旦经过 host.finishMedia 的 goja 结构体往返，[]byte 会被转成 ArrayBuffer，
 * 宿主再用 JSON 序列化时密钥就成了 {}，播放器拿不到内容密钥只会黑屏并跳到下一集。
 * 旧版实现同样跳过 CENC 媒体的 finishMedia，这里保持一致。
 */
function deliverMedia(media) {
  const finished = Object.assign({}, media);
  if (finished.cencKey) {
    finished.cencKey = String(finished.cencKey);
    if (Array.isArray(finished.variants)) {
      finished.variants = finished.variants.map((variant) => {
        const copy = Object.assign({}, variant);
        if (copy.cencKey) {
          copy.cencKey = String(copy.cencKey);
        }
        return copy;
      });
    }
    return finished;
  }
  return host.finishMedia ? host.finishMedia(finished) : finished;
}

function resolveMedia(task) {
  const dramaId = String((task && task.dramaId) || "");
  const match = /^hongguo:(.+)$/.exec(dramaId);
  if (!match) {
    throw new Error("红果章节缺少剧 ID，请刷新剧库后重新加入队列");
  }
  const seriesID = match[1].trim();
  const chapter = task && task.chapter;
  const videoUrl = String((chapter && chapter.videoUrl) || "");
  /* 听书章节用 hongguo-audio://item_id，走书城播放信息接口 */
  if (videoUrl.startsWith(audioScheme)) {
    return deliverMedia(resolveAudioMedia(task));
  }
  const videoID = videoUrl.replace(cencScheme, "");
  /* 网页兜底详情给的是 v1_xxx 这类非数字 vid，只能走网页播放器，不能进 App 取流 */
  const nativeVideo = numericPattern.test(videoID);
  if (videoID === "" || !numericPattern.test(seriesID)) {
    throw new Error("红果章节 ID 无效，请重新获取章节");
  }
  const now = Date.now();
  let nativeError = null;
  if (nativeVideo) {
    try {
      return deliverMedia(resolveAppMedia(videoID, now));
    } catch (error) {
      nativeError = error;
    }
  }
  try {
    return deliverMedia(resolveWebMedia(seriesID, videoID));
  } catch (webError) {
    if (nativeError === null) {
      throw new Error("红果网页取流失败：" + message(webError));
    }
    throw new Error("红果 App 取流失败：" + message(nativeError) + "；网页取流失败：" + message(webError));
  }
}

function danmakuIds(task) {
  return playbackIds(task);
}

function devices(register) {
  if (register) {
    registerPausedUntil = 0;
    registerPauseError = null;
    for (const helper of [false, true]) {
      const error = ensureDevice(helper, "");
      if (error !== null) {
        throw error;
      }
    }
  }
  const state = loadState();
  return state.registered && state.helperRegistered;
}

function catalogState() {
  return catalogSnapshot();
}

function restoreCatalogState(raw) {
  let state = raw;
  if (typeof state === "string") {
    try {
      state = parseJson(state);
    } catch (error) {
      return;
    }
  }
  if (!isRecord(state) || (state.version !== 1 && state.version !== 2)) {
    return;
  }
  if (!numericPattern.test(String(state.deviceId || "")) || !numericPattern.test(String(state.installId || ""))) {
    return;
  }
  const restored = JSON.parse(JSON.stringify(state));
  if (!numericPattern.test(String(restored.helperDeviceId || "")) || !numericPattern.test(String(restored.helperInstallId || ""))) {
    restored.helperDeviceId = newDeviceId();
    restored.helperInstallId = newDeviceId();
    restored.helperRegistered = false;
  }
  const feeds = {};
  for (const name of Object.keys(restored.feeds || {})) {
    const cursor = restored.feeds[name];
    const key = name.startsWith("catalog:") ? name.slice(8) : name.startsWith("category:") ? name.slice(9) : name;
    const known = key === "" || genres.some((genre) => genre.key === key);
    if (
      !isRecord(cursor) ||
      !known ||
      cursor.initialized !== true ||
      !(cursor.offset >= 0 && cursor.offset <= 1000000) ||
      String(cursor.sessionId || "").length > 4096 ||
      String(cursor.lastId || "").length > 256 ||
      String(cursor.pageSignature || "").length > 64
    ) {
      continue;
    }
    feeds[name] = cursor;
  }
  restored.feeds = feeds;
  if (Object.keys(loadState().feeds).length > 0) {
    return;
  }
  applyState(restored);
  stateLoaded = true;
  saveState();
}

function isBookDrama(drama, sourceID) {
  const text = String(sourceID === null || sourceID === undefined ? "" : sourceID);
  if (text !== "") {
    return text.startsWith(bookPrefix);
  }
  const entry = drama && typeof drama === "object" ? drama : {};
  const id = String(entry.sourceId || entry.id || "");
  return id.startsWith(bookPrefix) || id.startsWith("hongguo:" + bookPrefix);
}

function needsExtraMetadata(drama) {
  if (!drama || drama.source !== "hongguo") {
    return false;
  }
  /* 听书/小说没有上映日期与评分，也不走短剧元数据补全 */
  if (isBookDrama(drama, "")) {
    return false;
  }
  return !drama.onlineDate || !drama.score;
}

function coverAddressOf(drama, sourceID) {
  if (isBookDrama(drama, sourceID)) {
    const entry = drama && typeof drama === "object" ? drama : {};
    return firstNonEmpty(entry.coverUrl, entry.cover);
  }
  const text = String(sourceID === null || sourceID === undefined ? "" : sourceID);
  if (!numericPattern.test(text)) {
    throw new Error("无效的红果剧集 ID");
  }
  const result = appRequest("POST", paths.videoDetail, null, detailPayload(sourceID), { player: true });
  const row = nestedMap(result, "data", "video_data");
  if (mapString(row, "series_id_str", "series_id") !== String(sourceID)) {
    throw new Error("红果详情与请求剧集不符");
  }
  return coverAddress(mapString(row, "series_cover", "cover"));
}

function seasons() {
  return [];
}

/* ------------------------------------------------------------------ 目录/推荐（lvguo 接口） */

function feedChannelOf(category) {
  if (category === "comic_series") {
    return "36";
  }
  if (category === "short_play" || category === "ai_series") {
    return "39";
  }
  return "16";
}

function collectFeedDramas(value, out, seen, category, now, depth) {
  if (depth > 6 || out.length >= 120) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectFeedDramas(item, out, seen, category, now, depth + 1);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  const drama = dramaFromAny(value, category, now);
  if (drama !== null && !seen.has(drama.id)) {
    seen.add(drama.id);
    out.push(drama);
  }
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (Array.isArray(child) || isRecord(child)) {
      collectFeedDramas(child, out, seen, category, now, depth + 1);
    }
  }
}

function feedCellOf(tab) {
  for (const cell of anyList(tab.cell_data)) {
    if (!isRecord(cell)) {
      continue;
    }
    const id = firstNonEmpty(mapString(cell, "cell_id_str"), mapString(cell, "cell_id"));
    if (numericPattern.test(id) && id !== "0") {
      return id;
    }
  }
  return "";
}

function feedInitial(channel, category, now) {
  const result = appRequest("GET", paths.bookmallTab, {
    bottom_tab_type: "7",
    landing_bottom_tab_type: "7",
    need_personal_recommend: "1",
    device_level: "3",
    screen_width_px: "1078",
    is_horizontal_screen: "false",
    disable_digg_stat: "false",
    auth_aweme: "true",
    auth_backward: "true",
    has_video_cache: "false",
    last_tab_type: "0",
    last_tab_index: "0",
    tab_index: "0",
    req_rank_category_id: "0",
    video_type_preferences_str: "[]",
    tab_type: channel,
    offset: "0",
    session_id: "",
    client_req_type: "1",
  }, null);
  let tab = null;
  for (const item of anyList(nested(result, "data", "tab_item"))) {
    if (isRecord(item) && mapString(item, "tab_type") === channel) {
      tab = item;
    }
  }
  if (tab === null) {
    throw new Error("红果推荐频道加载失败");
  }
  const items = [];
  const seen = new Set();
  collectFeedDramas(tab.cell_data, items, seen, category, now, 0);
  const cellId = feedCellOf(tab);
  return {
    items,
    cellId,
    plan: mapString(tab, "bookstore_id"),
    session: mapString(tab, "session_id"),
    more: cellId !== "",
  };
}

function feedMore(channel, cellId, plan, offset, session, category, now) {
  const result = appRequest("GET", paths.cellChange, {
    bottom_tab_type: "7",
    client_req_type: "2",
    client_template: "7",
    change_type: "0",
    category_id: "0",
    cell_sub_id: "0",
    limit: "0",
    need_personal_recommend: "1",
    video_type_preferences_str: "[]",
    cell_id: cellId,
    plan_id: plan,
    tab_type: channel,
    offset: String(offset),
    session_id: session,
    filter_ids: "",
  }, null);
  const cell = nestedMap(result, "data", "cell_view");
  if (cell === null) {
    throw new Error("红果推荐数据格式异常");
  }
  const items = [];
  const seen = new Set();
  collectFeedDramas(cell.cell_data, items, seen, category, now, 0);
  const next = parseInteger(mapString(cell, "next_offset"));
  const hasMore = cell.has_more === true && !Number.isNaN(next) && next > offset;
  return {
    items,
    next: Number.isNaN(next) ? offset : next,
    session: firstNonEmpty(mapString(cell, "session_id"), session),
    more: hasMore,
  };
}

function categories(force) {
  return [
    { id: "", name: "推荐" },
    { id: "short_play", name: "真人剧" },
    { id: "comic_series", name: "漫剧" },
    { id: "ai_series", name: "AI剧" },
  ];
}

function catalogPage(page, category) {
  const text = String(category === null || category === undefined ? "" : category).trim();
  const known = text === "" || genres.some((genre) => genre.key === text);
  if (!known) {
    throw new Error("红果分类无效");
  }
  const now = Date.now();
  const key = "catalog:" + text;
  const cursor = cursorOf(key);
  const channel = feedChannelOf(text);

  if (cursor.lastId === "") {
    const first = feedInitial(channel, text, now);
    const state = Object.assign(emptyCursor(), {
      offset: 0,
      lastId: first.cellId,
      pageSignature: first.plan,
      sessionId: first.session,
      initialized: true,
      exhausted: !first.more,
      updatedAt: now,
    });
    saveCursor(key, state);
    return { items: first.items, hasMore: first.more, warning: "" };
  }

  const more = feedMore(channel, cursor.lastId, cursor.pageSignature, cursor.offset, cursor.sessionId, text, now);
  cursor.offset = more.next;
  cursor.sessionId = more.session;
  cursor.initialized = true;
  cursor.exhausted = !more.more;
  cursor.updatedAt = now;
  saveCursor(key, cursor);
  return { items: more.items, hasMore: more.more, warning: "" };
}

function recommendations(genre, cursor, seen) {
  const key = String(genre || "");
  if (key !== "" && !genres.some((item) => item.key === key)) {
    throw new Error("推荐分类无效");
  }
  const seenIds = new Set((Array.isArray(seen) ? seen : []).map((id) => String(id).replace(/^hongguo:/, "")));
  let state = { offset: 0, cellId: "", plan: "", session: "" };
  if (typeof cursor === "string" && cursor.trim() !== "") {
    let parsed;
    try {
      parsed = parseJson(cursor);
    } catch (error) {
      throw new Error("推荐位置已失效，请刷新推荐");
    }
    if (isRecord(parsed)) {
      state = {
        offset: parseInteger(parsed.offset) || 0,
        cellId: String(parsed.cellId || ""),
        plan: String(parsed.plan || ""),
        session: String(parsed.session || ""),
      };
    }
  }

  const now = Date.now();
  const channel = feedChannelOf(key);
  let items = [];
  let hasMore = false;
  let nextState = state;
  if (state.cellId === "") {
    const first = feedInitial(channel, key, now);
    items = first.items;
    hasMore = first.more;
    nextState = { offset: 0, cellId: first.cellId, plan: first.plan, session: first.session };
  } else {
    const more = feedMore(channel, state.cellId, state.plan, state.offset, state.session, key, now);
    items = more.items;
    hasMore = more.more;
    nextState = { offset: more.next, cellId: state.cellId, plan: state.plan, session: more.session };
  }

  const filtered = items.filter((item) => !seenIds.has(String(item.sourceId)));
  return {
    items: filtered,
    cursor: JSON.stringify(nextState),
    hasMore,
  };
}

function validRecommendation(genre, cursor) {
  try {
    const key = String(genre || "");
    if (key !== "" && !genres.some((item) => item.key === key)) {
      return false;
    }
    if (typeof cursor === "string" && cursor.trim() !== "") {
      const parsed = parseJson(cursor);
      if (!isRecord(parsed)) {
        return false;
      }
      const offset = parseInteger(parsed.offset);
      if (Number.isNaN(offset) || offset < 0 || offset > 1000000) {
        return false;
      }
    }
    return true;
  } catch (error) {
    return false;
  }
}

function search(page, query) {
  const keyword = normalizeSearchKeyword(query);
  const pageNumber = Math.max(1, page);
  const result = pageNumber <= 1 ? searchDramas(keyword) : searchPageCached(keyword, pageNumber);
  return { items: result.items, hasMore: result.hasMore, warning: "" };
}

function suggestions(query) {
  const keyword = String(query === null || query === undefined ? "" : query).trim();
  if (keyword === "") {
    return [];
  }
  const cacheKey = "suggest:" + keyword;
  const cached = suggestionCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.items;
  }
  const result = appRequest("GET", paths.searchSuggest, {
    version_code: "72232",
    version_name: "7.2.2.32",
    manifest_version_code: "72232",
    update_version_code: "72232",
    pv_player: "72232",
    q: keyword,
    count: "0",
    tab_type: "11",
    bookshelf_search_plan: "4",
    search_source: "0",
    bookstore_tab: "0",
    user_is_login: "0",
  }, null);
  const items = [];
  const seen = new Set();
  for (const row of anyList(nested(result, "data", "query_result_v2"))) {
    if (!isRecord(row)) {
      continue;
    }
    const name = firstNonEmpty(mapString(row, "name", "book_name", "title")).trim();
    if (name === "" || seen.has(name) || items.length >= 10) {
      continue;
    }
    seen.add(name);
    items.push(name);
  }
  if (suggestionCache.size >= 128) {
    suggestionCache.clear();
  }
  suggestionCache.set(cacheKey, { items, expiresAt: Date.now() + suggestionTtlMs });
  return items;
}

module.exports = {
  categories,
  validCategory,
  catalogPage,
  search,
  detail,
  resolveMedia,
  suggestions,
  validRecommendation,
  recommendations,
  danmakuIds,
  danmaku,
  devices,
  rankingPage,
  seasons,
  coverAddress: coverAddressOf,
  needsExtraMetadata,
  extraMetadata,
  catalogState,
  restoreCatalogState,
};

