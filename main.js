/*
 * 红果（hongguo）模块
 *
 * 按 D:\代码\小恐龙app\guoapp-main\native\core\provider_hongguo*.go 逐函数移植：
 *   provider_hongguo.go              目录/详情/取流总入口、网页兜底、Drama 解析
 *   provider_hongguo_app.go          目录身份、参数、分页游标、重试与设备轮换
 *   provider_hongguo_device.go       设备注册
 *   provider_hongguo_catalog.go      App 分类目录
 *   provider_hongguo_detail.go       App 详情
 *   provider_hongguo_playback.go     内容密钥（spade_a）
 *   provider_hongguo_playback_v5.go  V5 取流请求
 *   provider_hongguo_v5.go           V5 六头签名
 *   provider_hongguo_player_sign.go  目录请求 Gorgon/Argus/Ladon
 *   provider_hongguo_comment_sign.go 文字/弹幕请求签名与 SM3
 *   provider_hongguo_native_media.go 播放信息解析与清晰度选择
 *   provider_hongguo_search*.go      搜索、联想、季数补齐
 *   provider_hongguo_recommendations.go / tags.go / rankings_hongguo.go
 *
 * 与 Go 版的差异（均已实测）：
 *   1. 目录接口身份用 74332 / 7.4.3.32 + com.phoenix.read/72232 UA：Go 的
 *      73532/7.3.5.32 现在会被服务端以 200 空包静默拒绝。
 *   2. 榜单解析改成适配宿主 parseHtml 的节点树（Go 版用 golang.org/x/net/html
 *      的 parent 指针与 TextNode，JS 侧改用 aria-labelledby + href 定位）。
 *   3. 搜索未移植 provider_hongguo_search_seasons.go 的「季数补齐」：结果仍按
 *      标题相关度排序，只是同一部剧的多季可能分列。
 *   4. Go 的 goroutine/context 去重改为同进程缓存 + 顺序请求。
 *   5. 取流链路按 D:\My\code\konglong-core-main\core\src\upstream\content.rs 重写：
 *      独立播放设备（log5-applog passport 加密注册 + klink_egdi）、
 *      videotab / single / dynamic / legacy 四路由回退（dynamic 与 legacy 的
 *      请求体按新版 MGetVideoModelV2 / GetVideoModel 区分）、空包换身份重试、
 *      fallback_api 二级取源（key_seed + AES-128-CBC 地址解密），
 *      X-Argus/X-Ladon 用真实 Simon/Speck 签名。
 *   6. 2026-12-02 上游新增设备风险标记位校验：X-Medusa 的 8 字节 flags 与
 *      X-Gorgon 的 2 字节标记位必须清零，V5 的 SDK 版本码统一为 0x040a0300，
 *      注册/取流/video_tab 统一用 74332 + PGT-AN10/HONOR/Android 12 设备画像。
 *   7. X-Argus 设备环境字段 4 必须是 0x80e0d800（写成十进制近似值会被判异常）；
 *      播放设备缓存带 profile 标记，画像变更后自动重新注册，避免沿用旧身份。
 *      原 Go 版只打 multi_video_model/player，服务端改版后经常返回空包。
 */

const siteBaseUrl = "https://hongguoduanju.com";
const appBaseUrl = "https://api5-normal-sinfonlineb.fqnovel.com";
const playBaseUrl = "https://api5-normal-sinfonlinea.fqnovel.com";
const registerUrl = "https://log.snssdk.com/service/2/device_register/";

const appUserAgent = "com.phoenix.read/72232 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3)";
const playUserAgent = "com.phoenix.read/74332 (Linux; U; Android 12; zh_CN_#Hans; PGT-AN10; Build/V417IR;tt-ok/3.12.13.20)";
const webUserAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1";

const mediaReferer = "https://novel.snssdk.com/";
const cencScheme = "hongguo-cenc://";
const legacySeriesPrefix = "hg-series-v1:";
const tagPrefix = "tag:";
const numericPattern = /^[0-9]{1,32}$/;
const tagPattern = /^tag:cate_[0-9]{1,9}$/;
const audioScheme = "hongguo-audio://";
const bookPrefix = "book-";
const audioSearchSize = 10;
const audioSearchTab = "2";
const bookTtlMs = 5 * 60 * 1000;

const genres = [
  { key: "short_play", scene: "default", name: "真人剧" },
  { key: "comic_series", scene: "comic_series", name: "漫剧" },
  { key: "ai_series", scene: "ai_series", name: "AI剧" },
];

/* 听书/小说：同一套书城 tab 接口，tab=5 听书、tab=2 小说 */
const audioCategories = [
  { key: "listen", tab: "5", name: "听书" },
  { key: "novel", tab: "2", name: "小说" },
];

const paths = {
  landpage: "/reading/distribution/category/landpage/v/",
  videoDetail: "/novel/player/video_detail/v1/",
  playModel: "/novel/player/multi_video_model/player/v1/",
  searchTab: "/reading/bookapi/search/tab/v/",
  tagLanding: "/reading/bookapi/new_category/landing/v/",
  bookmallTab: "/reading/bookapi/bookmall/tab/v1/",
  cellChange: "/reading/bookapi/bookmall/cell/change/v1/",
  commentList: "/novel/commentapi/comment/list/",
  audioDetail: "/reading/bookapi/detail/v1/",
  audioTone: "/reading/bookapi/audio/toneinfo/",
  audioDirectory: "/reading/bookapi/directory/all_items/v1/",
  audioPlayInfo: "/reading/reader/audio/playinfo/",
  audioSearch: "/reading/bookapi/search/tab/v1/",
};

const rankingBoards = {
  "hongguo-hot": { path: "hot-drama", name: "总热播榜" },
  "hongguo-real": { path: "hot-real-drama", name: "真人剧榜" },
  "hongguo-comic": { path: "hot-comic-drama", name: "漫剧榜" },
  "hongguo-ai": { path: "hot-ai-drama", name: "AI剧榜" },
};

const secondMs = 1000;
const minuteMs = 60 * secondMs;
const sessionTtlMs = 30 * minuteMs;
const detailTtlMs = 5 * minuteMs;
const searchTtlMs = 5 * minuteMs;
const suggestionTtlMs = 2 * minuteMs;
const danmakuTtlMs = 5 * minuteMs;
const danmakuErrorTtlMs = 15 * secondMs;
const danmakuMaxDurationMs = 24 * 60 * minuteMs;
const registerPauseMs = 10 * minuteMs;
const deviceRotations = 3;

/* ------------------------------------------------------------------ 字节工具 */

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

function u32le16(value) {
  const out = new Uint8Array(2);
  out[0] = value & 255;
  out[1] = (value >>> 8) & 255;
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
  version: 1,
  deviceId: "",
  installId: "",
  registered: false,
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
const tagCursors = {};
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

function randomHex(size) {
  return bytesToHex(randomBytes(size));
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
    if (isRecord(saved) && saved.version === 1) {
      applyState(saved);
    }
  }
  if (stateStore.deviceId === "" || !numericPattern.test(stateStore.deviceId)) {
    stateStore.deviceId = newDeviceId();
  }
  if (stateStore.installId === "" || !numericPattern.test(stateStore.installId)) {
    stateStore.installId = newDeviceId();
  }
  if (stateStore.helperDeviceId === "" || !numericPattern.test(stateStore.helperDeviceId)) {
    stateStore.helperDeviceId = newDeviceId();
  }
  if (stateStore.helperInstallId === "" || !numericPattern.test(stateStore.helperInstallId)) {
    stateStore.helperInstallId = newDeviceId();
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
    version: 1,
    deviceId: state.deviceId,
    installId: state.installId,
    registered: state.registered,
    helperDeviceId: state.helperDeviceId,
    helperInstallId: state.helperInstallId,
    helperRegistered: state.helperRegistered,
    feeds,
  };
}

/* ------------------------------------------------------------------ 目录请求签名 */

const playerSignKey = hexToBytes("44b9b9d9a4aef9fca493aa757ca3c2c4a496938f");
const commentSignKeyHex = "ac1adaae95a7af94a5114ab3b3a97dd80050aa0a39314c40528caec95256c28c";

function padPkcs7(data) {
  const padding = 16 - (data.length % 16);
  const out = new Uint8Array(data.length + padding);
  out.set(data);
  out.fill(padding, data.length);
  return out;
}

function appendVarint(out, field, value) {
  appendUvarint(out, field * 8);
  appendUvarint(out, value);
  return out;
}

function appendBytesField(out, field, value) {
  const bytes = copyBytes(value);
  appendUvarint(out, field * 8 + 2);
  appendUvarint(out, bytes.length);
  for (const byte of bytes) {
    out.push(byte);
  }
  return out;
}

function gorgonSignature(query, body, stamp) {
  const payload = new Uint8Array(20);
  const queryHash = md5Bytes(query);
  payload.set(queryHash.subarray(0, 4), 0);
  if (body !== null && body !== undefined) {
    const bodyHash = md5Bytes(body);
    payload.set(bodyHash.subarray(0, 4), 4);
  }
  payload[12] = 0;
  payload[13] = 6;
  payload[14] = 11;
  payload[15] = 28;
  payload.set(u32be(stamp >>> 0), 16);

  for (let index = 0; index < payload.length; index++) {
    payload[index] = (payload[index] ^ playerSignKey[index]) & 255;
  }
  for (let index = 0; index < payload.length; index++) {
    const mixed = (rotl8(payload[index], 4) ^ payload[(index + 1) % payload.length]) & 255;
    payload[index] = (reverse8(mixed) ^ 0xff ^ payload.length) & 255;
  }
  return bytesToHex(concatBytes([0x84, 0x04, 0x40, 0x1c, 0, 0], payload));
}

function argusCipher(data, key) {
  const seed = concatBytes(key, [0x3c, 0xcc, 0x56, 0x7b], key);
  const derived = sm3(seed);
  const rounds = new Array(72);
  for (let index = 0; index < 4; index++) {
    rounds[index] = readU64le(derived, index * 8);
  }
  const tailConstant = 0x3dc94c3a046d678bn;
  for (let index = 4; index < rounds.length; index++) {
    let mixed = (rotl64(rounds[index - 1], -3) ^ rounds[index - 3]) & mask64;
    mixed = (mixed ^ rotl64(mixed, -1)) & mask64;
    const bit = (tailConstant >> BigInt((index - 4) % 62)) & 1n;
    rounds[index] = ((~rounds[index - 4] & mask64) ^ mixed ^ bit ^ 3n) & mask64;
  }
  for (let offset = 0; offset < data.length; offset += 16) {
    let left = readU64le(data, offset);
    let right = readU64le(data, offset + 8);
    for (const round of rounds) {
      const next = (left ^ (rotl64(right, 1) & rotl64(right, 8)) ^ rotl64(right, 2) ^ round) & mask64;
      left = right;
      right = next;
    }
    writeU64le(data, offset, left);
    writeU64le(data, offset + 8, right);
  }
  return data;
}

const argusMask = new Uint8Array([0xd0, 0x4f, 0xfd, 0xff, 0xd0, 0x4f, 0xfd, 0xff]);

function argusSeal(message, key) {
  let data = argusCipher(padPkcs7(message), key);
  for (let index = 0; index < data.length; index++) {
    data[index] = (data[index] ^ argusMask[index % 8]) & 255;
  }
  let sealed = concatBytes(argusMask, data);
  sealed.reverse();
  const container = padPkcs7(concatBytes([0xa6, 0xe7, 0x83, 0xee, 0x70, 0x01, 0x10, 0x09, 0x18], sealed, [0x56, 0x7b]));
  const aesKey = md5Bytes(key.subarray(0, 16));
  const iv = md5Bytes(key.subarray(16, 32));
  const encrypted = host.aesCbcEncrypt(aesKey, iv, container);
  return base64Encode(concatBytes([0x3c, 0xcc], encrypted));
}

/* 注意：密钥材料是 md5(prefix + aid)，与真正加密的 payload 文本不是同一段 */
function ladonSeal(payloadText, secretText, prefix) {
  const hash = md5Bytes(concatBytes(prefix, utf8Bytes(secretText)));
  const digest = utf8Bytes(bytesToHex(hash));
  let left = readU64le(digest, 0);
  let right = readU64le(digest, 8);
  const queue = [readU64le(digest, 16), readU64le(digest, 24)];
  const keys = [];
  for (let index = 0; index < 34; index++) {
    keys.push(left);
    const mixed = (((rotl64(right, -8) + left) & mask64) ^ BigInt(index)) & mask64;
    queue.push(mixed);
    left = (mixed ^ rotl64(left, 3)) & mask64;
    right = queue.shift();
  }
  const data = padPkcs7(utf8Bytes(payloadText));
  for (let offset = 0; offset < data.length; offset += 16) {
    let a = readU64le(data, offset);
    let b = readU64le(data, offset + 8);
    for (const key of keys) {
      const next = (key ^ ((a + rotl64(b, -8)) & mask64)) & mask64;
      a = (next ^ rotl64(a, 3)) & mask64;
      b = next;
    }
    writeU64le(data, offset, a);
    writeU64le(data, offset + 8, b);
  }
  return base64Encode(concatBytes(prefix, data));
}

function playerArgus(query, body, stamp, deviceId, nonce) {
  const key = hexToBytes(commentSignKeyHex);
  const bodyHashSource = body !== null && body !== undefined ? md5Bytes(body) : new Uint8Array(16);
  const bodyHash = sm3(bodyHashSource);
  const queryHash = sm3(utf8Bytes(query));

  let counters = [];
  counters = appendVarint(counters, 1, 1);
  counters = appendVarint(counters, 2, 1);
  counters = appendVarint(counters, 3, 1);
  counters = appendVarint(counters, 7, 3348294860);

  let environment = [];
  environment = appendBytesField(environment, 1, utf8Bytes("25053RT47C"));
  environment = appendBytesField(environment, 2, utf8Bytes("16"));
  environment = appendBytesField(environment, 3, utf8Bytes("update_64"));
  environment = appendVarint(environment, 4, 2147483648);

  let message = [];
  message = appendVarint(message, 1, 0x20200929 * 2);
  message = appendVarint(message, 2, 2);
  message = appendVarint(message, 3, readU32le(nonce, 6) & 0x7fffffff);
  message = appendBytesField(message, 4, utf8Bytes("8662"));
  message = appendBytesField(message, 5, utf8Bytes(deviceId));
  message = appendBytesField(message, 6, utf8Bytes("1611921764"));
  message = appendBytesField(message, 7, utf8Bytes("7.4.3.32"));
  message = appendBytesField(message, 8, utf8Bytes("v04.07.01-ml-android"));
  message = appendVarint(message, 9, 135135744);
  message = appendBytesField(message, 10, new Uint8Array(8));
  message = appendVarint(message, 11, 0);
  message = appendVarint(message, 12, stamp * 2);
  message = appendBytesField(message, 13, bodyHash.subarray(0, 6));
  message = appendBytesField(message, 14, queryHash.subarray(0, 6));
  message = appendBytesField(message, 15, counters);
  message = appendBytesField(message, 16, new Uint8Array(0));
  message = appendBytesField(message, 20, utf8Bytes("none"));
  message = appendVarint(message, 21, 738);
  message = appendBytesField(message, 23, environment);
  message = appendVarint(message, 25, 2);

  return argusSeal(new Uint8Array(message), key);
}

function playerLadon(aid, stamp, prefix) {
  return ladonSeal(stamp + "-1611921764-" + aid, aid, prefix);
}

function signPlayerRequest(url, query, body, nowMs) {
  const stamp = Math.floor(nowMs / 1000) >>> 0;
  const headers = {
    "X-Khronos": String(stamp),
    "X-Gorgon": gorgonSignature(query, body, stamp),
    "X-SS-Req-Ticket": String(nowMs),
  };
  if (body !== null && body !== undefined) {
    headers["X-SS-STUB"] = bytesToHex(md5Bytes(body)).toUpperCase();
  }
  const nonce = randomBytes(11);
  headers["X-Argus"] = playerArgus(query, body, stamp, deviceIdFromQuery(query), nonce);
  headers["X-Ladon"] = playerLadon(aidFromQuery(query), stamp, nonce.subarray(2, 6));
  return headers;
}

function deviceIdFromQuery(query) {
  const match = /(?:^|&)device_id=([^&]*)/.exec(query);
  return match ? decodeURIComponent(match[1].replace(/\+/g, " ")) : "";
}

function aidFromQuery(query) {
  const match = /(?:^|&)aid=([^&]*)/.exec(query);
  return match ? decodeURIComponent(match[1].replace(/\+/g, " ")) : "";
}

/* ------------------------------------------------------------------ 设备 */

function appQuery(deviceId, installId) {
  const values = {
    aid: "8662",
    app_name: "novelread",
    version_code: "74332",
    version_name: "7.4.3.32",
    manifest_version_code: "74332",
    update_version_code: "74332",
    channel: "update_64",
    device_platform: "android",
    os: "android",
    ssmix: "a",
    device_type: "25053RT47C",
    device_brand: "Redmi",
    language: "zh",
    os_api: "36",
    os_version: "16",
    resolution: "1280*2772",
    dpi: "520",
    ac: "wifi",
  };
  if (deviceId !== "") {
    values.device_id = deviceId;
  }
  if (installId !== "") {
    values.iid = installId;
  }
  return values;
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
  const [deviceId, installId] = registerDevice();
  if (helper) {
    state.helperDeviceId = deviceId;
    state.helperInstallId = installId;
    state.helperRegistered = true;
  } else {
    state.deviceId = deviceId;
    state.installId = installId;
    state.registered = true;
  }
  saveState();
  return null;
}

function registerDevice() {
  const header = {
    display_name: "红果免费短剧",
    aid: 8662,
    app_version: "7.4.3.32",
    version_code: 74332,
    manifest_version_code: 74332,
    update_version_code: 74332,
    channel: "update_64",
    package: "com.phoenix.read",
    app_language: "zh",
    os: "Android",
    os_version: "16",
    os_api: 36,
    device_model: "25053RT47C",
    device_brand: "Redmi",
    device_manufacturer: "Xiaomi",
    cpu_abi: "arm64-v8a",
    density_dpi: 520,
    display_density: "xxhdpi",
    resolution: "2772x1280",
    language: "zh",
    timezone: 8,
    access: "wifi",
    openudid: randomHex(8),
    clientudid: uuidLike(),
    cdid: uuidLike(),
    region: "CN",
    tz_name: "Asia/Shanghai",
    tz_offset: 28800,
    sim_region: "cn",
    device_platform: "android",
    not_request_sender: 0,
    is_system_app: 0,
    sdk_flavor: "china",
    rom: "OS2.0",
    rom_version: "BP2A.250605.031.A3",
  };
  const body = utf8Bytes(JSON.stringify({ magic_tag: "ss_app_log", header, _gen_time: Date.now() }));
  const query = appQuery("", "");
  query.req_id = uuidLike();
  query._rticket = String(Date.now());

  let response;
  try {
    response = host.fetch({
      method: "POST",
      url: registerUrl + "?" + queryString(query),
      headers: {
        "User-Agent": appUserAgent,
        Accept: "application/json",
        "Content-Type": "application/json; charset=utf-8",
      },
      body,
      limit: 64 * 1024,
      timeoutMs: 20000,
      followRedirects: true,
      anyStatus: true,
    });
  } catch (error) {
    throw new Error("红果设备注册失败：" + message(error));
  }

  if (response.status !== 200) {
    registerPausedUntil = Date.now() + registerPauseMs;
    registerPauseError = new Error("红果设备注册 HTTP " + response.status);
    throw registerPauseError;
  }

  let result;
  try {
    result = parseJson(typeof response.body === "string" ? response.body : utf8Text(response.body));
  } catch (error) {
    registerPausedUntil = Date.now() + registerPauseMs;
    registerPauseError = new Error("红果设备注册返回格式异常");
    throw registerPauseError;
  }

  const deviceId = mapString(result, "device_id_str", "device_id");
  const installId = mapString(result, "install_id_str", "install_id");
  if (!numericPattern.test(deviceId) || !numericPattern.test(installId) || deviceId === "0" || installId === "0") {
    registerPausedUntil = Date.now() + registerPauseMs;
    registerPauseError = new Error("红果设备注册未返回设备号");
    throw registerPauseError;
  }
  return [deviceId, installId];
}

/* ------------------------------------------------------------------ App 请求 */

function appRequest(method, path, extra, payload, options) {
  const opts = options || {};
  const comment = opts.comment === true;
  const helper = opts.helper === true;
  const signed = !comment && path !== paths.bookmallTab;

  let registerError = null;
  if (signed) {
    registerError = ensureDevice(helper, "");
  }

  const state = loadState();
  let [deviceId, installId] = deviceOf(state, helper);
  if (helper && (deviceId === "" || !signed)) {
    throw new Error("红果辅助设备不可用");
  }

  const query = appQuery(deviceId, installId);
  if (extra && typeof extra === "object") {
    for (const key of Object.keys(extra)) {
      if (extra[key] !== undefined && extra[key] !== null) {
        query[key] = String(extra[key]);
      }
    }
  }

  let body = null;
  if (payload !== null && payload !== undefined) {
    body = utf8Bytes(JSON.stringify(payload));
  }

  const attempts = Math.min(Math.max(host.retries(), 1), 3);
  let lastError = null;
  let rotations = 0;
  let sameDeviceAttempts = 0;

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) {
      host.sleep(attempt * 1000);
    }
    const nowMs = Date.now();
    query._rticket = String(nowMs);
    const encodedQuery = queryString(query);

    const headers = {
      "User-Agent": appUserAgent,
      Accept: "application/json",
      "X-XS-From-Web": "0",
      "Sdk-Version": "2",
    };
    if (payload !== null && payload !== undefined) {
      headers["Content-Type"] = "application/json; charset=utf-8";
    }
    let nonce = null;
    if (comment) {
      nonce = randomBytes(11);
      headers["Comment-Source"] = "601";
      headers["Server-Channel"] = "1000";
    }

    if (comment) {
      Object.assign(headers, commentHeaders(encodedQuery, nonce, nowMs));
    } else if (signed) {
      Object.assign(headers, signPlayerRequest(path, encodedQuery, body, nowMs));
    }

    let response;
    try {
      response = host.fetch({
        method,
        url: appBaseUrl + path + "?" + encodedQuery,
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
      if (signed) {
        // 刚注册的设备号会被服务端冷启动：先用同一设备号重试一次，再换设备。
        if (sameDeviceAttempts < 1) {
          sameDeviceAttempts++;
          host.sleep(800);
          attempt--;
          continue;
        }
        if (rotations < deviceRotations) {
          registerError = ensureDevice(helper, deviceId);
          if (registerError === null) {
            rotations++;
            sameDeviceAttempts = 0;
            [deviceId, installId] = deviceOf(loadState(), helper);
            query.device_id = deviceId;
            query.iid = installId;
            attempt--;
            continue;
          }
        }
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
    const code = firstNonEmpty(mapString(result, "code", "Code", "status_code"), mapString(nestedMap(result, "BaseResp"), "StatusCode"));
    if (code !== "" && code !== "0") {
      throw new Error("红果 App 接口暂不可用（" + truncate(code, 20) + "）");
    }
    return result;
  }

  throw lastError === null ? new Error("红果 App 接口暂不可用") : lastError;
}

function commentHeaders(query, nonce, nowMs) {
  const stamp = Math.floor(nowMs / 1000) >>> 0;
  const head2 = ((nonce[0] % 7) + 1) << 5;
  const head3 = 0xe0 | (nonce[1] & 15);
  const seed = new Uint8Array(20);
  const hash = md5Bytes(query);
  seed.set(hash.subarray(0, 4), 0);
  seed.set([0, 1, 7, 4], 12);
  seed.set(u32be(stamp), 16);
  const key = [0x4a, 0, 0x16, head3, 0x47, 0x6c, 0, head2];
  const box = new Uint8Array(256);
  for (let index = 0; index < 256; index++) {
    box[index] = index;
  }
  let j = 0;
  for (let index = 0; index < 256; index++) {
    j = (j + box[index] + key[index % 8]) & 255;
    box[index] = box[j];
  }
  j = 0;
  for (let offset = 0; offset < seed.length; offset++) {
    const i = (offset + 1) & 255;
    j = (j + box[i]) & 255;
    box[i] = box[j];
    seed[offset] = (seed[offset] ^ box[(box[i] + box[j]) & 255]) & 255;
  }
  for (let index = 0; index < seed.length; index++) {
    seed[index] = (reverse8((rotl8(seed[index], 4) ^ seed[(index + 1) % seed.length]) & 255) ^ 0xeb) & 255;
  }
  const keyBytes = hexToBytes(commentSignKeyHex);
  const bodyHash = sm3(new Uint8Array(16));
  const queryHash = sm3(utf8Bytes(query));

  let message = [];
  message = appendVarint(message, 1, 0x20200929 * 2);
  message = appendVarint(message, 2, 2);
  message = appendVarint(message, 3, readU32le(nonce, 6));
  message = appendBytesField(message, 4, utf8Bytes("3019"));
  message = appendBytesField(message, 6, utf8Bytes("1611921764"));
  message = appendBytesField(message, 7, utf8Bytes("6.8.1.32"));
  message = appendBytesField(message, 8, utf8Bytes("v04.07.01-ml-android"));
  message = appendVarint(message, 9, 135135744);
  message = appendBytesField(message, 10, new Uint8Array(8));
  message = appendVarint(message, 12, stamp * 2);
  message = appendBytesField(message, 13, bodyHash.subarray(0, 6));
  message = appendBytesField(message, 14, queryHash.subarray(0, 6));
  let nestedCounters = [8, 2 + (nonce[10] % 49) * 2];
  for (const field of [2, 3, 4]) {
    appendUvarint(nestedCounters, field * 8);
    appendUvarint(nestedCounters, 1388734);
  }
  message = appendBytesField(message, 15, nestedCounters);
  message = appendBytesField(message, 20, utf8Bytes("none"));
  message = appendVarint(message, 21, 738);

  return {
    "X-Gorgon": bytesToHex(concatBytes([0x84, 4, head2, head3, 0, 0], seed)),
    "X-Khronos": String(stamp),
    "X-SS-Req-Ticket": String(nowMs),
    "X-SS-STUB": "",
    "X-Argus": argusSeal(new Uint8Array(message), keyBytes),
    "X-Ladon": ladonSeal(stamp + "-1611921764-3019", aidFromQuery(query), nonce.subarray(2, 6)),
  };
}

/* ------------------------------------------------------------------ V5 常量与算法 */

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

function v5AppendUvarint(out, value) {
  return appendUvarint(out, value);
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

/* konglong-core 2026-12-02: medusa 的 8 字节设备风险标记位必须清零 */
const v5CleanDeviceFlags = new Uint8Array(8);
const v5MedusaSdkCode = 0x040a0300;
const v5PassportSdkCode = 67503104;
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

  const flags = v5CleanDeviceFlags;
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

/*
 * X-Gorgon 的可变部分: sdkCode 与 2 字节设备标记位。
 * 播放 V5 用 0x040a0300 + [0,0]（风险位必须清零）；设备注册用 67503104 + [0,0]。
 */
function v5Gorgon(query, body, ts, rnd, sdkCode, flag0, flag1) {
  const bodyHead = new Uint8Array(4);
  if (body !== null && body !== undefined) {
    bodyHead.set(md5Bytes(body).subarray(0, 4));
  }
  const queryHash = md5Bytes(utf8Bytes(query));

  const payload = concatBytes(queryHash.subarray(0, 4), bodyHead, [0, 0, 0, 0], u32le(sdkCode), u32be(ts));

  const key = [0x4a, flag0, 0x16, (rnd >>> 8) & 255, 0x47, 0x6c, flag1, rnd & 255];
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

  return "8404" + bytesToHex([rnd & 255, (rnd >>> 8) & 255, flag0, flag1]) + bytesToHex(mixed);
}

/* ------------------------------------------------------------------ 播放 Argus/Ladon */

/*
 * konglong-core sign/argus.rs 的 playback_argus / playback_ladon：
 * V5 取流接口会校验真实 Argus（protobuf + Simon-128/256 + 固定 AES 信封）
 * 与 Ladon（Speck 变体），旧实现填 base64(时间戳) 会被服务端以 200 空包拒绝。
 */
const playbackArgusKeyHex = "fc78e0a9657a0c748ce51559903ccf03510e51d3cff232d71343e88a321c5304";
const playbackArgusAesKey = hexToBytes("d31e3718288a1027baab59f146a09a9c");
const playbackArgusAesIv = hexToBytes("ea180a0336ed352fcd24e4d50018ae54");
let playbackArgusRounds = null;

function playQueryValue(params, key) {
  for (const param of params) {
    if (param.key === key) {
      return param.value;
    }
  }
  return "";
}

function playbackSimonKeys() {
  if (playbackArgusRounds !== null) {
    return playbackArgusRounds;
  }
  const raw = hexToBytes(playbackArgusKeyHex);
  const rounds = [];
  for (let index = 0; index < 4; index++) {
    rounds.push(readU64le(raw, index * 8));
  }
  const seq = 0x3dc94c3a046d678bn;
  for (let index = 4; index < 72; index++) {
    const mixed = (rotl64(rounds[index - 1], -3) ^ rounds[index - 3]) & mask64;
    const bit = (seq >> BigInt((index - 4) % 62)) & 1n;
    rounds.push(((~rounds[index - 4] & mask64) ^ mixed ^ rotl64(mixed, -1) ^ bit ^ 3n) & mask64);
  }
  playbackArgusRounds = rounds;
  return rounds;
}

function playbackArgus(encoded, params, body, ts, nonce) {
  const aid = firstNonEmpty(playQueryValue(params, "aid"), "1967");
  const bodyMd5 = body !== null && body !== undefined && body.length > 0 ? md5Bytes(body) : new Uint8Array(16);
  const bodyHash = sm3(bodyMd5);
  const queryHash = encoded === "" ? sm3(new Uint8Array(16)) : sm3(utf8Bytes(encoded));

  let counters = [];
  counters = appendVarint(counters, 1, 1);
  counters = appendVarint(counters, 2, 1);
  counters = appendVarint(counters, 3, 1);
  counters = appendVarint(counters, 7, 3348294860);

  let device = [];
  device = appendBytesField(device, 1, utf8Bytes("NX551J"));
  device = appendVarint(device, 2, 8196);
  device = appendVarint(device, 4, 0x80e0d800);

  let message = [];
  message = appendVarint(message, 1, 1077940818);
  message = appendVarint(message, 2, 2);
  message = appendVarint(message, 3, nonce);
  message = appendBytesField(message, 4, utf8Bytes(aid));
  message = appendBytesField(message, 5, utf8Bytes(playQueryValue(params, "device_id")));
  message = appendBytesField(message, 6, utf8Bytes("1611921764"));
  message = appendBytesField(message, 7, utf8Bytes(playQueryValue(params, "version_name")));
  message = appendBytesField(message, 8, utf8Bytes("v04.04.05-ov-android"));
  message = appendVarint(message, 9, 134744640);
  message = appendBytesField(message, 10, new Uint8Array(8));
  message = appendVarint(message, 11, 0);
  message = appendVarint(message, 12, (ts << 1) >>> 0);
  message = appendBytesField(message, 13, bodyHash.subarray(0, 6));
  message = appendBytesField(message, 14, queryHash.subarray(0, 6));
  message = appendBytesField(message, 15, counters);
  message = appendBytesField(message, 16, utf8Bytes(playQueryValue(params, "iid")));
  message = appendBytesField(message, 20, utf8Bytes("none"));
  message = appendVarint(message, 21, 738);
  message = appendBytesField(message, 23, device);
  message = appendVarint(message, 25, 2);

  const plain = padPkcs7(new Uint8Array(message));
  const rounds = playbackSimonKeys();
  for (let offset = 0; offset < plain.length; offset += 16) {
    let left = readU64le(plain, offset);
    let right = readU64le(plain, offset + 8);
    for (const round of rounds) {
      const next = (left ^ (rotl64(right, 1) & rotl64(right, 8)) ^ rotl64(right, 2) ^ round) & mask64;
      left = right;
      right = next;
    }
    writeU64le(plain, offset, left);
    writeU64le(plain, offset + 8, right);
  }

  const mask = [0xf2, 0xf7, 0xfc, 0xff, 0xf2, 0xf7, 0xfc, 0xff];
  const tail = [0xea, 0xfb, 0x2c, 0xfe, 0x85, 0x68, 0x51, 0x91, 0x54];
  const frame = concatBytes(mask, plain, tail);
  for (let index = mask.length; index < frame.length; index++) {
    frame[index] = (frame[index] ^ mask[index % mask.length]) & 255;
  }
  const reversed = copyBytes(frame);
  reversed.reverse();
  const container = padPkcs7(concatBytes(reversed, [0x61, 0x6f]));
  const sealed = copyBytes(host.aesCbcEncrypt(playbackArgusAesKey, playbackArgusAesIv, container));
  return base64Encode(concatBytes([0xf2, 0x81], sealed));
}

function playbackLadon(ts, params, nonce) {
  const aid = firstNonEmpty(playQueryValue(params, "aid"), "1967");
  return playerLadon(aid, ts, u32le(nonce));
}

function v5SignPlayback(base, params, body, nowMs) {
  const ts = Math.floor(nowMs / 1000) >>> 0;
  const hasBody = body !== null && body !== undefined;
  const bodyMd5 = hasBody ? md5Bytes(body) : new Uint8Array(16);
  /* konglong 每次请求都新建 PlaybackSigner：进程 nonce 与启动时间按单次请求生成 */
  processNonce.value = base64UrlNoPad(randomBytes(18));
  processNonce.started = nowMs;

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
      "X-Gorgon": v5Gorgon(encoded, body, ts, (rnd[0] | (rnd[1] << 8)) & 0xffff, v5MedusaSdkCode, v5CleanDeviceFlags[0], v5CleanDeviceFlags[1]),
      "X-Argus": playbackArgus(encoded, query, body, ts, readU32le(randomBytes(4), 0)),
      "X-Ladon": playbackLadon(ts, query, readU32le(randomBytes(4), 0)),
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

function feedKeyOf(category, key) {
  return category === "" ? key : "category:" + key;
}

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

function fetchAppCatalogCategory(category, now) {
  let list = genres;
  if (category !== "") {
    list = genres.filter((genre) => genre.key === category);
    if (list.length === 0) {
      throw new Error("红果分类无效");
    }
  }

  const context = host.catalogContext() || {};
  const more = context.more === true;
  const background = context.background === true;

  let pageLimit = Math.min(Math.max(host.maxPages(), 1), 200);
  const headLimit = Math.min(pageLimit, 3);
  if (!background) {
    pageLimit = Math.min(pageLimit, Math.max(1, Math.floor(3 / list.length)));
  }
  const roundLimit = Math.max(pageLimit, headLimit);

  const scans = list.map((genre) => {
    const cursor = cursorOf(feedKeyOf(category, genre.key));
    const scan = { genre, cursor, tail: cursor, head: false, done: false, pages: 0 };
    if (!more && cursor.initialized) {
      scan.head = true;
      scan.tail = cursor;
    } else {
      scan.done = cursor.exhausted;
    }
    return scan;
  });

  const seen = new Map();
  const dramas = [];
  const failures = [];

  for (let round = 0; round < roundLimit; round++) {
    let active = false;
    for (const scan of scans) {
      if (scan.done || (!scan.head && scan.pages >= pageLimit)) {
        continue;
      }
      active = true;
      let cursor = Object.assign({}, scan.cursor);
      const age = now - cursor.updatedAt;
      if (!(age >= 0 && age <= sessionTtlMs)) {
        cursor.sessionId = "";
      }
      const payload = {
        req_scene: scan.genre.scene,
        offset: cursor.offset,
        limit: 54,
        req_type: "only_content",
        need_selector_panel: false,
        client_req_type: cursor.offset > 0 ? 2 : 3,
        session_id: cursor.sessionId,
        filter_ids: "",
        select_items: {
          genre: [scan.genre.key],
          sort: ["online_time"],
          gender: [],
          category_dim_theme: [],
          category_dim_role: [],
          category_dim_epoch: [],
          online_time: [],
          creation_status: [],
        },
      };

      let items = null;
      let nextCursor = cursor;
      let pageError = null;
      let newItems = 0;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const result = appRequest("POST", paths.landpage, null, payload);
          const page = parseCatalogPage(result, cursor, scan.genre.name);
          items = page.items;
          nextCursor = page.cursor;
          pageError = null;
        } catch (error) {
          items = [];
          pageError = error;
        }
        newItems = 0;
        for (const drama of items || []) {
          if (!host.isKnown(drama.id)) {
            newItems++;
          }
          if (seen.has(drama.id)) {
            dramas[seen.get(drama.id)] = mergeDrama(drama, dramas[seen.get(drama.id)]);
          } else {
            seen.set(drama.id, dramas.length);
            dramas.push(drama);
          }
        }
        if (pageError === null) {
          break;
        }
        try {
          host.reportProgress(items || []);
        } catch (error) {
          /* 进度上报失败不影响目录 */
        }
        if (attempt > 0 || cursor.sessionId === "") {
          break;
        }
        payload.session_id = "";
      }

      if (pageError !== null) {
        failures.push(scan.genre.name + ": " + message(pageError));
        scan.done = true;
        continue;
      }

      cursor = nextCursor;
      scan.pages++;
      scan.cursor = cursor;
      scan.done = cursor.exhausted;
      let checkpoint = cursor;
      if (scan.head && newItems === 0 && !cursor.exhausted) {
        scan.done = true;
        if (scan.tail.exhausted || scan.tail.offset >= cursor.offset) {
          checkpoint = scan.tail;
        }
      }
      if (scan.head && (scan.done || scan.pages >= headLimit)) {
        scan.done = true;
      }
      saveCursor(feedKeyOf(category, scan.genre.key), checkpoint);
      try {
        host.reportProgress(items || []);
      } catch (error) {
        /* 进度上报失败不影响目录 */
      }
    }
    if (!active) {
      break;
    }
  }

  dramas.sort((left, right) => (displayTitle(left) < displayTitle(right) ? -1 : displayTitle(left) > displayTitle(right) ? 1 : 0));
  return { items: dramas, errors: failures };
}

function parseCatalogPage(result, cursor, category) {
  const data = nestedMap(result, "data");
  const rows = data === null ? null : data.video_data;
  if (!Array.isArray(rows)) {
    throw new Error("App 分类数据格式异常");
  }
  const items = [];
  const ids = [];
  const seen = new Set();
  for (const row of rows) {
    const drama = dramaFromAny(row, category, Date.now());
    if (drama !== null) {
      items.push(drama);
      if (!seen.has(drama.id)) {
        seen.add(drama.id);
        ids.push(drama.id);
      }
    }
  }
  if (rows.length > 0 && items.length === 0) {
    throw new Error("App 分类未返回可识别的剧集");
  }
  const nextValue = parseInteger(mapString(data, "next_offset"));
  const hasMore = data.has_more === true;
  if (typeof data.has_more !== "boolean" || (hasMore && Number.isNaN(nextValue))) {
    throw new Error("App 分页标记无效，已保留上次位置");
  }
  let next = Number.isNaN(nextValue) ? cursor.offset + rows.length : nextValue;
  let lastId = "";
  let signature = "";
  if (items.length > 0) {
    lastId = items[items.length - 1].id;
    ids.sort();
    signature = bytesToHex(host.sha256(utf8Bytes(ids.join("\n"))));
  }
  if (hasMore && (items.length === 0 || next <= cursor.offset || next > 1000000 || signature === cursor.pageSignature)) {
    throw new Error("App 分页未前进，已保留上次位置");
  }
  if (!hasMore && (next < cursor.offset || next > 1000000)) {
    next = cursor.offset;
  }
  const session = mapString(data, "session_id");
  if (session.length > 4096 || /[\r\n\u0000]/.test(session)) {
    throw new Error("App 分页会话无效，已保留上次位置");
  }
  return {
    items,
    cursor: {
      offset: next,
      sessionId: session,
      lastId,
      pageSignature: signature,
      initialized: true,
      exhausted: !hasMore,
      updatedAt: Date.now(),
    },
  };
}

function catalogHasMore(state) {
  return genres.some((genre) => {
    const cursor = state && state.feeds ? state.feeds[genre.key] : null;
    return !(cursor && cursor.exhausted);
  });
}

/* ------------------------------------------------------------------ 网页目录 */

const webRoutes = [
  { path: "real-drama", name: "真人剧" },
  { path: "comic-drama", name: "漫剧" },
  { path: "ai-drama", name: "AI剧" },
  { path: "comic", name: "动漫" },
];

function fetchWebCategoryPage(route, category, now) {
  const body = fetchProviderText(siteBaseUrl + "/category/" + route, siteBaseUrl + "/");
  const page = routerLoaderMap(parseRouterData(body), "category_page", "category_$");
  if (page === null || page.isSuccess === false) {
    throw new Error("红果分类数据不可用，可能是页面结构或访问权限变化");
  }
  const out = [];
  for (const item of anyList(page.recommendList)) {
    const drama = dramaFromAny(item, category, now);
    if (drama !== null) {
      out.push(drama);
    }
  }
  const pages = parseInteger(mapString(nestedMap(page, "pagination"), "totalPages"));
  return { items: out, totalPages: Number.isNaN(pages) ? 0 : pages };
}

function fetchWebDramas(now) {
  const seen = new Set();
  const out = [];
  const failures = [];
  for (const route of webRoutes) {
    let pages = Math.max(host.maxPages(), 1);
    const routeSeen = new Set();
    try {
      for (let page = 1; page <= pages; page++) {
        const result = fetchWebCategoryPage(route.path + "?page=" + page, route.name, now);
        if (result.totalPages > pages) {
          pages = Math.min(result.totalPages, 500);
        }
        let added = 0;
        for (const drama of result.items) {
          if (!routeSeen.has(drama.id)) {
            routeSeen.add(drama.id);
            added++;
            if (!seen.has(drama.id)) {
              seen.add(drama.id);
              out.push(drama);
            }
          }
        }
        if (added === 0 || result.items.length < 24) {
          break;
        }
      }
    } catch (error) {
      failures.push(route.name + ": " + message(error));
    }
  }
  out.sort((left, right) => (displayTitle(left) < displayTitle(right) ? -1 : displayTitle(left) > displayTitle(right) ? 1 : 0));
  return { items: out, errors: failures };
}

/* ------------------------------------------------------------------ 详情 */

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

function appDetail(seriesID, now) {
  if (!numericPattern.test(seriesID)) {
    throw new Error("红果剧集 ID 无效");
  }
  const cached = detailCache.get(seriesID);
  if (cached && now < cached.expiresAt) {
    return cached;
  }
  const result = appRequest("POST", paths.videoDetail, null, { series_id: seriesID });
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

/* 播放备用源（fallback_api）密钥盐，与设备注册 KDF 常量一致 */
const playSeedSaltHex = "4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58";
const playRegisterUrl = "https://log5-applog-lq.fqnovel.com/service/2/device_register/";
const playAlertUrl = "https://log5-applog-lf.fqnovel.com/service/2/app_alert_check/";
/* 统一设备画像：设备注册 / 取流 / video_tab 共用同一 UA（konglong DeviceProfile） */
const playRegisterUserAgent = playUserAgent;
const videoTabUserAgent = playUserAgent;
const fallbackUserAgent = "com.phoenix.read/71932 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3;tt-ok/3.12.13.20)";
const playDeviceTtlMs = 2 * 60 * minuteMs;
const playRegisterPauseMs = 10 * minuteMs;
/* 设备画像变更后必须重新注册：旧缓存身份(如 7.3.9.32/Xiaomi)会被上游判为异常 */
const playDeviceProfileTag = "74332-pgt-an10";
const playEmptyMessage = "红果播放接口未返回数据";

function pkcs7Unpad(data) {
  if (!data || data.length === 0) {
    return data;
  }
  const padding = data[data.length - 1];
  if (padding < 1 || padding > 16 || padding > data.length) {
    return data;
  }
  for (let index = data.length - padding; index < data.length; index++) {
    if (data[index] !== padding) {
      return data;
    }
  }
  return data.subarray(0, data.length - padding);
}

/* 兼容标准 / URL-safe base64，并在缺省填充时补齐 */
function decodePlayBase64(value) {
  const text = String(value === null || value === undefined ? "" : value).trim();
  if (text === "" || text.length > 8 * 1024 * 1024) {
    return null;
  }
  const candidates = [text];
  if (/[-_]/.test(text)) {
    candidates.push(text.replace(/-/g, "+").replace(/_/g, "/"));
  }
  for (const candidate of candidates) {
    let padded = candidate;
    const remainder = padded.length % 4;
    if (remainder === 2) {
      padded += "==";
    } else if (remainder === 3) {
      padded += "=";
    } else if (remainder === 1) {
      continue;
    }
    const decoded = base64Decode(padded);
    if (decoded !== null && decoded.length > 0) {
      return decoded;
    }
  }
  return null;
}

/* fallback_api 下发的加密地址：sha512(seed + salt) 派生出 AES-128-CBC 密钥 */
function decryptPlayAddress(decoded, seed) {
  const cipherLength = Math.floor((decoded.length - 4) / 16) * 16;
  if (cipherLength <= 0) {
    return null;
  }
  let derived;
  try {
    derived = host.sha512(concatBytes(host.sha512(seed), hexToBytes(playSeedSaltHex)));
  } catch (error) {
    return null;
  }
  let plain;
  try {
    plain = copyBytes(
      host.aesCbcDecrypt(
        copyBytes(derived.subarray(0, 16)),
        copyBytes(derived.subarray(16, 32)),
        copyBytes(decoded.subarray(4, 4 + cipherLength)),
      ),
    );
  } catch (error) {
    return null;
  }
  const text = utf8Text(pkcs7Unpad(plain))
    .replace(/\u0000/g, "")
    .trim();
  return isHttpAddress(text) ? text : null;
}

function playAddress(value, seed) {
  let raw = "";
  if (typeof value === "string") {
    raw = value.trim();
  } else if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string" && item.trim() !== "") {
        raw = item.trim();
        break;
      }
    }
  }
  if (raw === "") {
    return "";
  }
  if (isHttpAddress(raw)) {
    return raw;
  }
  const decoded = decodePlayBase64(raw);
  if (decoded === null) {
    return "";
  }
  if (seed && seed.length > 0 && decoded.length >= 5 && decoded[0] === 0xa8 && decoded[2] === 1 && decoded[3] === 0) {
    const plain = decryptPlayAddress(decoded, seed);
    if (plain !== null) {
      return plain;
    }
  }
  const text = utf8Text(decoded)
    .replace(/\u0000/g, "")
    .trim();
  return isHttpAddress(text) ? text : "";
}

function playAddresses(value, seed) {
  const out = [];
  const collect = (item) => {
    if (typeof item === "string") {
      const address = playAddress(item, seed);
      if (address !== "" && out.indexOf(address) < 0) {
        out.push(address);
      }
      return;
    }
    if (Array.isArray(item)) {
      for (const child of item) {
        collect(child);
      }
      return;
    }
    if (isRecord(item)) {
      for (const key of Object.keys(item).sort()) {
        collect(item[key]);
      }
    }
  };
  collect(value);
  return out;
}

function mediaAddresses(info) {
  const out = [];
  const seen = new Set();
  const add = (value) => {
    for (const address of playAddresses(value, new Uint8Array(0))) {
      if (!seen.has(address)) {
        seen.add(address);
        out.push(address);
      }
    }
  };
  for (const key of ["main_url", "backup_url", "backup_url_1", "backup_url_2", "backup_urls", "url_list"]) {
    add(info[key]);
  }
  return out;
}

/* 播放模型可能是对象、JSON 字符串或 base64 包裹的 JSON 字符串 */
function playJsonValue(value) {
  if (isRecord(value)) {
    return value;
  }
  if (typeof value !== "string") {
    return null;
  }
  const text = value.trim();
  if (text === "" || text.length > 8 * 1024 * 1024) {
    return null;
  }
  try {
    const parsed = parseJson(text);
    if (isRecord(parsed)) {
      return parsed;
    }
  } catch (error) {
    /* 继续尝试 base64 */
  }
  const decoded = decodePlayBase64(text);
  if (decoded !== null && decoded.length > 0) {
    try {
      const parsed = parseJson(utf8Text(decoded));
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch (error) {
      return null;
    }
  }
  return null;
}

/* video_list 可能是数组、以序号为键的对象，或 JSON 字符串 */
function playRowsOf(value) {
  if (Array.isArray(value)) {
    return value.filter((row) => isRecord(row));
  }
  if (isRecord(value)) {
    return Object.keys(value)
      .sort()
      .map((key) => value[key])
      .filter((row) => isRecord(row));
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (text === "") {
      return [];
    }
    try {
      return playRowsOf(parseJson(text));
    } catch (error) {
      return [];
    }
  }
  return [];
}

function mapFlag(value) {
  if (value === true) {
    return true;
  }
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    return text === "true" || text === "1";
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  return false;
}

function playGearRows(model, seed) {
  const rows = playRowsOf(model.video_list);
  const out = [];
  for (const row of rows) {
    const meta = playJsonValue(row.video_meta);
    const metaRow = meta === null ? row : meta;
    const encryption = playJsonValue(row.encrypt_info);
    const enc = encryption === null ? {} : encryption;
    const definition = firstNonEmpty(mapString(metaRow, "definition"), mapString(row, "quality_desc"));
    const codec = firstNonEmpty(mapString(metaRow, "codec_type"), mapString(row, "codec_type"));
    let width = parseInteger(mapString(metaRow, "vwidth"));
    if (Number.isNaN(width) || width === 0) {
      width = parseInteger(mapString(row, "width"));
    }
    if (Number.isNaN(width) || width === 0) {
      width = parseInteger(mapString(row, "vwidth"));
    }
    if (Number.isNaN(width)) {
      width = 0;
    }
    let height = parseInteger(mapString(metaRow, "vheight"));
    if (Number.isNaN(height) || height === 0) {
      height = parseInteger(mapString(row, "height"));
    }
    if (Number.isNaN(height) || height === 0) {
      height = parseInteger(mapString(row, "vheight"));
    }
    if (Number.isNaN(height)) {
      height = 0;
    }
    let size = parseInteger(mapString(metaRow, "size"));
    if (Number.isNaN(size)) {
      size = 0;
    }
    const mainUrl = playAddress(row.main_url, seed);
    if (mainUrl === "") {
      continue;
    }
    const backups = [];
    for (const key of ["backup_url", "backup_url_1", "backup_url_2", "backup_url_3", "BackupPlayUrl", "backup_url_list"]) {
      for (const address of playAddresses(row[key], seed)) {
        if (address !== mainUrl && backups.indexOf(address) < 0) {
          backups.push(address);
        }
      }
    }
    const spadeA = firstNonEmpty(mapString(enc, "spade_a"), mapString(row, "spade_a"));
    const encrypted = mapFlag(enc.encrypt) || mapFlag(row.encrypt);
    out.push({ definition, codec, width, height, size, mainUrl, backupUrls: backups, encrypted, spadeA });
  }
  return out;
}

function isH264Codec(codec) {
  const text = String(codec || "").toLowerCase().trim();
  return text === "h264" || text === "avc" || text === "avc1" || text.includes("h.264");
}

function isH265Codec(codec) {
  const text = String(codec || "").toLowerCase().trim();
  return text === "h265" || text === "hevc" || text.includes("h.265");
}

function isBytevc2Codec(codec) {
  const text = String(codec || "").toLowerCase().trim();
  return text.includes("bytevc") || text.includes("bvc") || text.includes("vvc");
}

function codecRank(codec) {
  if (isH264Codec(codec)) {
    return 0;
  }
  if (isH265Codec(codec)) {
    return 1;
  }
  if (isBytevc2Codec(codec)) {
    return 3;
  }
  return 2;
}

function gearShortSide(gear) {
  if (gear.width === 0) {
    return gear.height;
  }
  if (gear.height === 0) {
    return gear.width;
  }
  return Math.min(gear.width, gear.height);
}

function gearQuality(gear) {
  const definition = parseInteger((String(gear.definition || "").match(/[0-9]+/) || [""])[0]);
  if (!Number.isNaN(definition) && definition > 0) {
    return definition;
  }
  return gearShortSide(gear);
}

function betterGear(candidate, current) {
  if (current === null) {
    return true;
  }
  const left = gearShortSide(candidate);
  const right = gearShortSide(current);
  if (left !== right) {
    return left > right;
  }
  return codecRank(candidate.codec) < codecRank(current.codec);
}

/* 与 konglong-core pick_gear 一致：优先 1080 以内的 H.264，其次同档最优 */
function pickGear(gears, limit) {
  const maxSide = limit > 0 ? limit : 1080;
  let h264 = null;
  let best = null;
  for (const gear of gears) {
    if (isBytevc2Codec(gear.codec)) {
      continue;
    }
    const side = gearShortSide(gear);
    if (side <= 0 || side > maxSide) {
      continue;
    }
    if (isH264Codec(gear.codec) && betterGear(gear, h264)) {
      h264 = gear;
    }
    if (betterGear(gear, best)) {
      best = gear;
    }
  }
  return h264 !== null ? h264 : best;
}

function mergePlayGears(primary, secondary) {
  const index = {};
  const out = [];
  for (const gear of primary.concat(secondary)) {
    let key = gear.definition;
    if (key === "") {
      key = gear.width + "x" + gear.height;
    }
    if (key === "" || key === "0x0") {
      key = gear.mainUrl;
    }
    if (Object.prototype.hasOwnProperty.call(index, key)) {
      const at = index[key];
      if (codecRank(gear.codec) < codecRank(out[at].codec)) {
        out[at] = gear;
      }
    } else {
      index[key] = out.length;
      out.push(gear);
    }
  }
  return out;
}

function selectAppMedia(gears, durationMs) {
  let keyError = null;
  const choices = [];
  for (const gear of gears) {
    if (isBytevc2Codec(gear.codec)) {
      continue;
    }
    if (!isHttpAddress(gear.mainUrl)) {
      continue;
    }
    const media = {
      referer: mediaReferer,
      durationMs: Number.isNaN(durationMs) || durationMs < 0 ? 0 : durationMs,
    };
    if (gear.encrypted || gear.spadeA !== "") {
      try {
        media.cencKey = base64Encode(contentKey(gear.spadeA));
      } catch (error) {
        keyError = error;
        continue;
      }
    }
    media.quality = gearQuality(gear);
    const score = media.quality * 10 + (isH264Codec(gear.codec) ? 1 : 0);
    choices.push({ media: Object.assign({}, media, { url: gear.mainUrl }), score });
  }
  if (choices.length === 0) {
    if (keyError !== null) {
      throw new Error("红果 App 媒体密钥不可用: " + message(keyError));
    }
    throw new Error("红果 App 未返回兼容的媒体，已跳过不支持的编码");
  }
  const sorted = stableSort(choices, (left, right) => right.score - left.score);
  const preferred = pickGear(gears, 1080);
  let selectedChoice = sorted[0];
  if (preferred !== null) {
    for (const choice of sorted) {
      if (choice.media.url === preferred.mainUrl) {
        selectedChoice = choice;
        break;
      }
    }
  }
  const selected = Object.assign({}, selectedChoice.media);
  selected.variants = sorted.map((choice) => choice.media);
  return selected;
}

function playModelOf(envelope, videoID) {
  const data = nestedMap(envelope, "data");
  if (data === null) {
    throw new Error("红果播放接口未返回数据");
  }
  /* 与 konglong 对齐：video_model_data[vid] → data["1"][vid] → data["1004"][vid] → data[vid] → data 本身 */
  const candidates = [];
  const modelData = playJsonValue(data.video_model_data);
  if (modelData !== null && isRecord(modelData[videoID])) {
    candidates.push(modelData[videoID]);
  }
  for (const key of ["1", "1004"]) {
    const group = nestedMap(data, key);
    if (group !== null && isRecord(group[videoID])) {
      candidates.push(group[videoID]);
    }
  }
  if (isRecord(data[videoID])) {
    candidates.push(data[videoID]);
  }
  candidates.push(data);
  for (const node of candidates) {
    let model = playJsonValue(node.video_model);
    if (model === null && node.video_list !== undefined && node.video_list !== null) {
      model = node;
    }
    if (model === null) {
      continue;
    }
    const duration = parseFloatValue(mapString(model, "video_duration", "duration"));
    return { model, durationMs: Number.isNaN(duration) ? 0 : Math.round(duration * 1000) };
  }
  throw new Error("红果未返回该集的播放模型");
}

function extractFallbackApi(value) {
  if (typeof value === "string") {
    const text = value.trim();
    if (text === "") {
      return "";
    }
    if (text[0] === "{" || text[0] === "[") {
      try {
        const parsed = parseJson(text);
        const inner = extractFallbackApi(parsed);
        if (inner !== "") {
          return inner;
        }
      } catch (error) {
        /* 当作普通地址 */
      }
    }
    return text;
  }
  if (Array.isArray(value)) {
    return value.length > 0 ? extractFallbackApi(value[0]) : "";
  }
  if (isRecord(value)) {
    return value.fallback_api === undefined ? "" : extractFallbackApi(value.fallback_api);
  }
  return "";
}

function fallbackCodecUrl(raw, codec) {
  const parts = String(raw).split("?");
  const base = parts[0];
  const query = parts.length > 1 ? parts[1] : "";
  const kept = [];
  for (const part of query.split("&")) {
    if (part === "") {
      continue;
    }
    const name = part.split("=")[0];
    if (name === "codec_type" || name === "force_codec") {
      continue;
    }
    kept.push(part);
  }
  kept.push(codec);
  return base + "?" + kept.join("&");
}

function fetchPlayFallback(raw) {
  const address = String(raw === null || raw === undefined ? "" : raw).trim();
  if (address === "") {
    throw new Error("红果播放备用源地址为空");
  }
  if (!/^https:\/\//i.test(address)) {
    throw new Error("红果播放备用源地址无效");
  }
  const parsed = host.parseUrl(address);
  const hostname = String(parsed.hostname || "").toLowerCase();
  if (!(hostname.endsWith(".fqnovel.com") || hostname.endsWith(".snssdk.com"))) {
    throw new Error("红果播放备用源域名不受支持");
  }
  const response = host.fetch({
    method: "GET",
    url: address,
    headers: { "User-Agent": fallbackUserAgent, Accept: "application/json" },
    limit: 8 * 1024 * 1024,
    timeoutMs: 20000,
    followRedirects: true,
    anyStatus: true,
  });
  if (response.status !== 200) {
    throw new Error("红果播放备用源 HTTP " + response.status);
  }
  const text = typeof response.body === "string" ? response.body : utf8Text(response.body);
  if (text.replace(/\s+/g, "") === "") {
    throw new Error("红果播放备用源未返回数据");
  }
  let outer;
  try {
    outer = parseJson(text);
  } catch (error) {
    throw new Error("红果播放备用源返回格式异常");
  }
  let model = nestedMap(outer, "video_info", "data");
  if (model === null) {
    model = nestedMap(outer, "data");
  }
  if (model === null) {
    throw new Error("红果播放备用源缺少视频信息");
  }
  let seed = new Uint8Array(0);
  const seedText = mapString(model, "key_seed");
  if (seedText !== "") {
    const decoded = decodePlayBase64(seedText);
    if (decoded === null) {
      throw new Error("红果播放备用源密钥无效");
    }
    seed = decoded;
  }
  return { model, seed };
}

function onlyBytevc2Rows(rows) {
  if (rows.length === 0) {
    return false;
  }
  for (const row of rows) {
    const meta = playJsonValue(row.video_meta);
    const codec = firstNonEmpty(mapString(meta, "codec_type"), mapString(row, "codec_type"));
    if (!isBytevc2Codec(codec)) {
      return false;
    }
  }
  return true;
}

function fetchCompatibleFallback(raw) {
  const codecs = ["codec_type=1&force_codec=h264", "codec_type=1", "codec_type=3", "codec_type=0&force_codec=h264"];
  let fallback = null;
  let lastError = null;
  for (const codec of codecs) {
    try {
      const source = fetchPlayFallback(fallbackCodecUrl(raw, codec));
      const rows = playRowsOf(source.model.video_list);
      if (rows.length > 0 && !onlyBytevc2Rows(rows)) {
        return source;
      }
      if (rows.length > 0) {
        fallback = source;
      }
    } catch (error) {
      lastError = error;
    }
  }
  try {
    const source = fetchPlayFallback(raw);
    if (playRowsOf(source.model.video_list).length > 0) {
      return source;
    }
  } catch (error) {
    lastError = error;
  }
  if (fallback !== null) {
    return fallback;
  }
  throw lastError === null ? new Error("红果播放备用源不可用") : lastError;
}

function parsePlayGears(envelope, videoID) {
  const entry = playModelOf(envelope, videoID);
  const direct = playGearRows(entry.model, new Uint8Array(0));
  let fallbackRows = [];
  const fallbackApi = extractFallbackApi(entry.model.fallback_api);
  if (fallbackApi !== "") {
    try {
      const source = fetchCompatibleFallback(fallbackApi);
      fallbackRows = playGearRows(source.model, source.seed);
    } catch (error) {
      if (direct.length === 0) {
        throw new Error("红果播放备用源不可用：" + message(error));
      }
    }
  }
  let gears = mergePlayGears(direct, fallbackRows);
  if (gears.some((gear) => !isBytevc2Codec(gear.codec) && gear.mainUrl !== "")) {
    gears = gears.filter((gear) => !isBytevc2Codec(gear.codec));
  }
  if (gears.length === 0) {
    throw new Error("红果播放模型没有可用视频源");
  }
  return { gears, durationMs: entry.durationMs };
}

function playPayloadSingle(videoID) {
  return JSON.stringify({
    biz_param: {
      detail_page_version: 0,
      device_level: 1,
      need_all_video_definition: true,
      need_mp4_align: false,
      use_os_player: false,
      use_server_dns: false,
      video_platform: 3,
    },
    video_id: videoID,
  });
}

/* dynamic 走 MGetVideoModelV2Request：无 video_id/content_type，带 caller_scene */
function playPayloadDynamic(videoID) {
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
      caller_scene: "player",
    },
    dr_scene: "player",
    mixed_video_id_map: { 1: [videoID] },
  });
}

/* legacy 走 GetVideoModelRequest：无 dr_scene，带 video_id/content_type */
function playPayloadLegacy(videoID) {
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
    mixed_video_id_map: { 1: [videoID] },
    video_id: videoID,
    content_type: 1,
  });
}

function playQueryOf(device) {
  const params = [
    { key: "device_platform", value: "android" },
    { key: "os", value: "android" },
    { key: "ssmix", value: "a" },
    { key: "cdid", value: device.cdid },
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
  if (device.egdi !== "") {
    params.push({ key: "klink_egdi", value: device.egdi });
  }
  return params;
}

function playRouteEndpoint(route) {
  if (route === "single") {
    return playBaseUrl + "/novel/player/video_model/v1/";
  }
  if (route === "dynamic") {
    return playBaseUrl + paths.playModel;
  }
  if (route === "legacy") {
    return playBaseUrl + "/novel/player/multi_video_model/v1/";
  }
  /* video_tab 新端点：video_model/v1（旧 multi_video_model/v1 已失效） */
  return playBaseUrl + "/reading/bookapi/video_tab/video_model/v1/";
}

function playRoutePayload(route, videoID) {
  if (route === "single") {
    return playPayloadSingle(videoID);
  }
  if (route === "legacy") {
    return playPayloadLegacy(videoID);
  }
  return playPayloadDynamic(videoID);
}

/* ------------------------------------------------ 播放设备身份（独立于目录设备） */

const playbackDeviceCache = { loaded: false, value: null };
const playbackFallbackCdid = { value: "" };
let playbackRegisterPausedUntil = 0;
let playbackRegisterPauseError = null;

function loadPlaybackDevice() {
  if (!playbackDeviceCache.loaded) {
    playbackDeviceCache.loaded = true;
    let saved = null;
    try {
      saved = host.cacheGet("hongguo:play-device");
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
    if (
      isRecord(saved) &&
      numericPattern.test(String(saved.deviceId || "")) &&
      numericPattern.test(String(saved.installId || ""))
    ) {
      playbackDeviceCache.value = {
        deviceId: String(saved.deviceId),
        installId: String(saved.installId),
        cdid: String(saved.cdid || ""),
        openudid: String(saved.openudid || ""),
        egdi: String(saved.egdi || ""),
        profile: String(saved.profile || ""),
        expiresAt: parseInteger(saved.expiresAt) || 0,
      };
    }
  }
  return playbackDeviceCache.value;
}

function savePlaybackDevice(device) {
  playbackDeviceCache.loaded = true;
  playbackDeviceCache.value = device;
  try {
    host.cacheSet("hongguo:play-device", JSON.stringify(device), 0);
  } catch (error) {
    /* 缓存写不进去只影响下次是否重新注册 */
  }
}

function playbackDerivedKey(seed) {
  return host.sha512(concatBytes(host.sha512(seed), hexToBytes(playSeedSaltHex)));
}

/* 移植 konglong-core passport_tt_encrypt：gzip + sha512 校验 + AES-128-CBC */
function sealPlaybackBody(plain, seed) {
  const packed = copyBytes(host.gzip(plain));
  const gzipHeader = [0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0];
  for (let index = 0; index < gzipHeader.length && index < packed.length; index++) {
    packed[index] = gzipHeader[index];
  }
  const derived = playbackDerivedKey(seed);
  const sealed = copyBytes(
    host.aesCbcEncrypt(
      copyBytes(derived.subarray(0, 16)),
      copyBytes(derived.subarray(16, 32)),
      padPkcs7(concatBytes(host.sha512(packed), packed)),
    ),
  );
  return concatBytes([0x74, 0x63, 5, 0x10, 0, 0], seed, sealed);
}

function openPlaybackBody(raw) {
  if (raw.length < 118 || (raw.length - 38) % 16 !== 0) {
    throw new Error("红果播放设备注册响应无效");
  }
  const seed = copyBytes(raw.subarray(6, 38));
  const derived = playbackDerivedKey(seed);
  let plain;
  try {
    plain = copyBytes(
      host.aesCbcDecrypt(
        copyBytes(derived.subarray(0, 16)),
        copyBytes(derived.subarray(16, 32)),
        copyBytes(raw.subarray(38)),
      ),
    );
  } catch (error) {
    throw new Error("红果播放设备注册响应无法解密");
  }
  const body = pkcs7Unpad(plain);
  if (body.length < 64) {
    throw new Error("红果播放设备注册响应无效");
  }
  if (bytesToHex(copyBytes(host.sha512(copyBytes(body.subarray(64))))) !== bytesToHex(body.subarray(0, 64))) {
    throw new Error("红果播放设备注册响应校验失败");
  }
  try {
    return copyBytes(host.gunzip(copyBytes(body.subarray(64))));
  } catch (error) {
    throw new Error("红果播放设备注册响应解压失败");
  }
}

function registerPlaybackDevice() {
  const cdid = uuidLike();
  const clientudid = uuidLike();
  const openudid = randomHex(8);
  const stamp = Date.now();
  const header = {
    aid: 8662,
    access: "wifi",
    app_version: "7.4.3.32",
    app_version_minor: "7.4.3.32",
    channel: "vivo_8662_64",
    device_brand: "HONOR",
    device_manufacturer: "HONOR",
    device_model: "PGT-AN10",
    device_category: "phone",
    device_platform: "android",
    os: "Android",
    os_api: 31,
    os_version: "12",
    density_dpi: 280,
    display_density: "xhdpi",
    resolution: "1920x1080",
    language: "zh",
    timezone: 8,
    tz_name: "Asia/Shanghai",
    tz_offset: 28800,
    region: "CN",
    package: "com.phoenix.read",
    version_code: 74332,
    manifest_version_code: 74332,
    update_version_code: 74332,
    apk_first_install_time: stamp,
    cdid: cdid,
    clientudid: clientudid,
    openudid: openudid,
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
      time: String(stamp - 200),
    },
    custom: { is_android_fold: 0, filter_warn: 0, web_ua: "", is_android_pad: 0, client_ipv4: "" },
  };
  const payload = JSON.stringify({ magic_tag: "ss_app_log", header: header, _gen_time: stamp });
  const body = sealPlaybackBody(utf8Bytes(payload), randomBytes(32));
  const ts = Math.floor(stamp / 1000) >>> 0;
  const query = {
    channel: "vivo_8662_64",
    cdid: cdid,
    openudid: openudid,
    version_code: "74332",
    version_name: "7.4.3.32",
    device_platform: "android",
    os: "android",
    ssmix: "a",
    device_type: "PGT-AN10",
    device_brand: "HONOR",
    language: "zh",
    os_api: "31",
    os_version: "12",
    manifest_version_code: "74332",
    resolution: "1920*1080",
    dpi: "280",
    update_version_code: "74332",
    host_abi: "arm64-v8a",
    dragon_device_type: "phone",
    pv_player: "74332",
    compliance_status: "0",
    need_personal_recommend: "1",
    player_so_load: "1",
    is_android_pad_screen: "0",
    tt_data: "a",
    ts: String(ts),
    _rticket: String(stamp),
    package: "com.phoenix.read",
  };
  const encoded = queryString(query);
  const nonceBytes = randomBytes(2);
  const nonce = (nonceBytes[0] | (nonceBytes[1] << 8)) & 0xffff;
  const headers = {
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
    "X-SS-Req-Ticket": String(stamp),
    "X-SS-STUB": bytesToHex(md5Bytes(body)),
    "X-Gorgon": v5Gorgon(encoded, body, ts, nonce, v5PassportSdkCode, 0, 0),
  };
  let response;
  try {
    response = host.fetch({
      method: "POST",
      url: playRegisterUrl + "?" + encoded,
      headers: headers,
      body: body,
      binary: true,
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
  if (raw.length >= 6 && raw[0] === 0x74 && raw[1] === 0x63 && raw[2] === 5 && raw[3] === 0x10) {
    raw = openPlaybackBody(raw);
  }
  let result;
  try {
    result = parseJson(utf8Text(raw));
  } catch (error) {
    throw new Error("红果播放设备注册返回格式异常");
  }
  if (!isRecord(result)) {
    throw new Error("红果播放设备注册返回格式异常");
  }
  const deviceId = mapString(result, "device_id_str", "device_id");
  const installId = mapString(result, "install_id_str", "install_id");
  if (!numericPattern.test(deviceId) || !numericPattern.test(installId) || deviceId === "0" || installId === "0") {
    throw new Error("红果播放设备注册未返回有效身份");
  }
  const device = {
    deviceId: deviceId,
    installId: installId,
    cdid: cdid,
    openudid: openudid,
    egdi: firstNonEmpty(mapString(result, "klink_egdi"), mapString(result, "egdi")),
    profile: playDeviceProfileTag,
    expiresAt: Date.now() + playDeviceTtlMs,
  };
  try {
    host.fetch({
      method: "GET",
      url:
        playAlertUrl +
        "?aid=8662&app_name=novelread&channel=vivo_8662_64&device_id=" +
        encodeURIComponent(deviceId) +
        "&iid=" +
        encodeURIComponent(installId) +
        "&device_platform=android&os=android&version_code=74332&version_name=7.4.3.32&_rticket=" +
        Date.now(),
      headers: { "User-Agent": playRegisterUserAgent },
      limit: 64 * 1024,
      timeoutMs: 8000,
      followRedirects: true,
      anyStatus: true,
    });
  } catch (error) {
    /* 激活失败不影响注册结果 */
  }
  return device;
}

function playbackFallbackDevice() {
  try {
    ensureDevice(false, "");
  } catch (error) {
    /* 目录设备注册失败时仍尝试已保存的设备号 */
  }
  const state = loadState();
  if (!numericPattern.test(String(state.deviceId || "")) || !numericPattern.test(String(state.installId || ""))) {
    return null;
  }
  if (playbackFallbackCdid.value === "") {
    playbackFallbackCdid.value = uuidLike();
  }
  return {
    deviceId: String(state.deviceId),
    installId: String(state.installId),
    cdid: playbackFallbackCdid.value,
    openudid: "",
    egdi: "",
    expiresAt: Date.now() + 5 * minuteMs,
  };
}

function playbackIdentity(force) {
  const now = Date.now();
  const cached = loadPlaybackDevice();
  if (!force && cached !== null && cached.expiresAt > now && cached.profile === playDeviceProfileTag) {
    return cached;
  }
  if (now >= playbackRegisterPausedUntil) {
    try {
      const device = registerPlaybackDevice();
      savePlaybackDevice(device);
      playbackRegisterPausedUntil = 0;
      playbackRegisterPauseError = null;
      return device;
    } catch (error) {
      playbackRegisterPausedUntil = Date.now() + playRegisterPauseMs;
      playbackRegisterPauseError = error;
    }
  }
  const fallback = playbackFallbackDevice();
  if (fallback !== null) {
    return fallback;
  }
  throw new Error("红果播放设备不可用：" + message(playbackRegisterPauseError));
}

function playbackErrorCode(value) {
  const text = String(value === null || value === undefined ? "" : value).trim();
  return /^-?[0-9]{1,12}$/.test(text) ? text : "非数值";
}

function emptyPlaybackError(response, text) {
  /* 带上响应体字节数，便于区分"签名被拒"与"接口真的没数据" */
  return new Error(playEmptyMessage + " (HTTP " + response.status + ", " + text.length + " 字节)");
}

function playRequest(device, endpoint, payloadText) {
  const body = new Uint8Array(host.gzip(utf8Bytes(payloadText)));
  const signed = v5SignPlayback(endpoint, playQueryOf(device), body, Date.now());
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
    body: body,
    limit: 8 * 1024 * 1024,
    timeoutMs: 20000,
    followRedirects: true,
    anyStatus: true,
  });
  if (response.status !== 200) {
    throw new Error("红果播放接口 HTTP " + response.status);
  }
  const text = typeof response.body === "string" ? response.body : utf8Text(response.body);
  if (text.replace(/\s+/g, "") === "") {
    throw emptyPlaybackError(response, text);
  }
  let result;
  try {
    result = parseJson(text);
  } catch (error) {
    throw new Error("红果播放接口返回格式异常");
  }
  if (!isRecord(result)) {
    throw new Error("红果播放接口返回格式异常");
  }
  const code = mapString(result, "code", "Code");
  if (code !== "" && code !== "0") {
    throw new Error("红果播放接口错误码 " + playbackErrorCode(code));
  }
  return result;
}

function playVideoTabRequest(device, videoID) {
  const params = playQueryOf(device).concat([
    { key: "video_id", value: videoID },
    { key: "video_id_type", value: "0" },
    { key: "device_level", value: "1" },
    { key: "need_all_video_definition", value: "true" },
    { key: "need_mp4_align", value: "false" },
    { key: "use_os_player", value: "false" },
    { key: "video_platform", value: "1024" },
    { key: "source", value: "0" },
    { key: "from_video_id", value: "" },
  ]);
  const signed = v5SignPlayback(playRouteEndpoint("videotab"), params, null, Date.now());
  const headers = { "User-Agent": videoTabUserAgent, Accept: "application/json" };
  for (const name of Object.keys(signed.headers)) {
    const lower = name.toLowerCase();
    if (lower === "content-type" || lower === "x-ss-stub") {
      continue;
    }
    headers[name] = signed.headers[name];
  }
  const response = host.fetch({
    method: "GET",
    url: signed.url,
    headers: headers,
    limit: 8 * 1024 * 1024,
    timeoutMs: 20000,
    followRedirects: true,
    anyStatus: true,
  });
  if (response.status !== 200) {
    throw new Error("红果播放接口 HTTP " + response.status);
  }
  const text = typeof response.body === "string" ? response.body : utf8Text(response.body);
  if (text.replace(/\s+/g, "") === "") {
    throw emptyPlaybackError(response, text);
  }
  let result;
  try {
    result = parseJson(text);
  } catch (error) {
    throw new Error("红果播放接口返回格式异常");
  }
  if (!isRecord(result)) {
    throw new Error("红果播放接口返回格式异常");
  }
  const code = mapString(result, "code", "Code");
  if (code !== "" && code !== "0") {
    throw new Error("红果播放接口错误码 " + playbackErrorCode(code));
  }
  return result;
}

function fetchPlayRoute(route, videoID) {
  let device = playbackIdentity(false);
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (route === "videotab") {
        return playVideoTabRequest(device, videoID);
      }
      const result = playRequest(device, playRouteEndpoint(route), playRoutePayload(route, videoID));
      if (route === "single") {
        /* single 直接把本集模型放在 data 下，这里补成 {data:{vid:model}} 统一解析 */
        const data = nestedMap(result, "data");
        if (data === null) {
          throw new Error("红果播放接口未返回数据");
        }
        if (
          (data.video_model === undefined || data.video_model === null) &&
          (data.video_list === undefined || data.video_list === null)
        ) {
          throw new Error("红果播放接口未返回本集播放模型");
        }
        const wrapped = { code: 0, data: {} };
        wrapped.data[videoID] = data;
        return wrapped;
      }
      return result;
    } catch (error) {
      lastError = error;
      /* 服务端对刚注册的设备可能返回空包：强制换一个播放身份再试一次 */
      if (attempt === 0 && message(error).indexOf(playEmptyMessage) === 0) {
        try {
          device = playbackIdentity(true);
          continue;
        } catch (refreshError) {
          throw error;
        }
      }
      throw error;
    }
  }
  throw lastError === null ? new Error("红果播放接口暂不可用") : lastError;
}

const playRouteOrder = ["videotab", "single", "dynamic", "legacy"];
const lastPlayRoute = { route: "", at: 0 };

/* 记住最近一次成功的路由，10 分钟内优先复用（与 konglong-core 一致） */
function orderedPlayRoutes() {
  const routes = playRouteOrder.slice();
  if (lastPlayRoute.route !== "" && Date.now() - lastPlayRoute.at < 10 * minuteMs) {
    const index = routes.indexOf(lastPlayRoute.route);
    if (index > 0) {
      routes.splice(index, 1);
      routes.unshift(lastPlayRoute.route);
    }
  }
  return routes;
}

function resolveAppMedia(videoID, now) {
  if (!numericPattern.test(videoID)) {
    throw new Error("红果视频 ID 无效");
  }
  const failures = [];
  for (const route of orderedPlayRoutes()) {
    try {
      const envelope = fetchPlayRoute(route, videoID);
      const parsed = parsePlayGears(envelope, videoID);
      if (!parsed.gears.some((gear) => !isBytevc2Codec(gear.codec) && isHttpAddress(gear.mainUrl))) {
        throw new Error("没有兼容的直连视频");
      }
      const media = selectAppMedia(parsed.gears, parsed.durationMs);
      lastPlayRoute.route = route;
      lastPlayRoute.at = Date.now();
      return media;
    } catch (error) {
      failures.push(route + "：" + message(error));
    }
  }
  const detail = truncate(failures.join("；"), 160);
  if (playbackRegisterPauseError !== null) {
    /* 播放设备注册失败时签名身份会退回目录设备，服务端通常只回空包 */
    throw new Error("红果播放接口不可用（" + detail + "；播放设备注册失败：" + message(playbackRegisterPauseError) + "）");
  }
  throw new Error("红果播放接口不可用（" + detail + "）");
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
  const offset = String((pageNumber - 1) * 10);
  const extra = { query: keyword, offset, count: "10", tab_type: "29" };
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
    if (isRecord(item) && mapString(item, "tab_type") === "29") {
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

function suggestions(query) {
  const keyword = normalizeSearchKeyword(query);
  const cached = suggestionCache.get(keyword);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.items;
  }
  const items = [];
  const seen = new Set();
  for (const record of suggestionRecords(keyword, 10)) {
    let name;
    try {
      name = normalizeSearchKeyword(record.name);
    } catch (error) {
      continue;
    }
    const key = name.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const allowed = ["short_play_name", "short_play_category", "common_query", "actor_name", "short_play_actor"];
    const kind = allowed.indexOf(record.wordType) >= 0 ? record.wordType : "";
    items.push({ name, type: kind });
    if (items.length === 10) {
      break;
    }
  }
  if (suggestionCache.size >= 128) {
    suggestionCache.clear();
  }
  suggestionCache.set(keyword, { items, expiresAt: Date.now() + suggestionTtlMs });
  /* 宿主契约：suggestions 返回纯名称数组 */
  return items.map((item) => item.name);
}

/* ------------------------------------------------------------------ 题材分类 */

function tagQuery(offset, session) {
  const query = {
    genre_type: "130",
    query_gender: "1",
    category_type: "5",
    page_version: "2",
    source: "detail",
    limit: "12",
    offset: String(offset),
    client_req_type: offset > 0 ? "2" : "3",
  };
  if (session !== "") {
    query.session_id = session;
  }
  return query;
}

function fetchTagCategories() {
  const query = tagQuery(0, "");
  query.category_id = "5000";
  query.selected_item_from_front_page = "5000";
  query.is_merged_landing_page = "true";
  query.category_new_page_715 = "1";
  const result = appRequest("GET", paths.tagLanding, query, null);
  const categories = [];
  const seen = new Set();
  const selector = nestedMap(result, "data", "selector");
  for (const value of anyList(selector === null ? null : selector.rows)) {
    if (!isRecord(value) || mapString(value, "type") !== "dialog_bottom") {
      continue;
    }
    for (const entry of anyList(value.items)) {
      const item = isRecord(entry) ? entry : null;
      const id = tagPrefix + mapString(item, "selector_item_id");
      const name = mapString(item, "show_name");
      if (item === null || name === "" || seen.has(id) || !tagPattern.test(id)) {
        continue;
      }
      seen.add(id);
      categories.push({ id, name });
    }
  }
  if (categories.length === 0) {
    throw new Error("红果题材列表为空");
  }
  return categories;
}

function fetchTagPage(category, page) {
  let cursor = tagCursors[category];
  if (!cursor || cursor.page !== page - 1) {
    cursor = { page: page - 1, offset: (page - 1) * 12, session: "" };
  }
  const query = tagQuery(cursor.offset, cursor.session);
  query.category_id = "0";
  query.selected_items = category.replace(tagPrefix, "");
  query.selected_order = "new_sort_hot";
  const result = appRequest("GET", paths.tagLanding, query, null);
  const data = nestedMap(result, "data");
  const rows = anyList(data === null ? null : data.video_info);
  const dramas = [];
  for (const row of rows) {
    const drama = dramaFromAny(row, "真人剧", Date.now());
    if (drama !== null) {
      dramas.push(drama);
    }
  }
  if (rows.length > 0 && dramas.length === 0) {
    throw new Error("红果题材未返回可识别的剧集");
  }
  let more = data !== null && data.has_more === true;
  let next = parseInteger(mapString(data, "offset"));
  if (Number.isNaN(next) || next <= cursor.offset) {
    next = cursor.offset + rows.length;
    more = more && rows.length > 0;
  }
  tagCursors[category] = { page, offset: next, session: mapString(data, "session_id") };
  return { items: dramas, hasMore: more };
}

/* ------------------------------------------------------------------ 推荐 */

const recommendationFeeds = [
  { key: "home_feed", tabType: "16", bottomTab: "7" },
  { key: "find_drama", tabType: "8", bottomTab: "" },
];

function recommendationQuery(genre, cursor, seen) {
  const query = { genre, offset: 0, sessionId: "", cellId: "", showType: "", seen: [] };
  if (typeof cursor === "string" && cursor.trim() !== "") {
    let parsed;
    try {
      parsed = parseJson(cursor);
    } catch (error) {
      throw new Error("推荐位置已失效，请刷新推荐");
    }
    if (isRecord(parsed)) {
      query.offset = parseInteger(parsed.offset) || 0;
      query.sessionId = String(parsed.sessionId === undefined ? "" : parsed.sessionId);
      query.cellId = String(parsed.cellId === undefined ? "" : parsed.cellId);
      query.showType = String(parsed.showType === undefined ? "" : parsed.showType);
    }
  }
  query.genre = genre;
  query.seen = Array.isArray(seen) ? seen.map((item) => String(item)) : [];
  return query;
}

function validateRecommendation(query) {
  const known =
    genres.some((genre) => genre.key === query.genre) ||
    recommendationFeeds.some((feed) => feed.key === query.genre);
  if (
    !known ||
    query.offset < 0 ||
    query.offset > 1000000 ||
    query.sessionId.length > 4096 ||
    /[\r\n\u0000]/.test(query.sessionId) ||
    query.seen.length > 540 ||
    (query.cellId !== "" && !numericPattern.test(query.cellId)) ||
    (query.showType !== "" && !numericPattern.test(query.showType))
  ) {
    throw new Error("推荐分类或分页参数无效，请重新获取");
  }
  for (const id of query.seen) {
    if (!numericPattern.test(id.replace(/^hongguo:/, ""))) {
      throw new Error("推荐分页含无效剧集 ID");
    }
  }
  return query;
}

function cellPage(page, tabType, offset) {
  const extra = {
    cell_id: page.cellId,
    change_type: "0",
    offset: String(offset),
    limit: "10",
    session_id: page.sessionId,
    tab_type: tabType,
    client_req_type: "2",
    show_type: page.showType,
  };
  const result = appRequest("GET", paths.cellChange, extra, null);
  const data = nestedMap(result, "data");
  const hasMore = data !== null && data.has_more === true;
  const next = parseInteger(mapString(data, "next_offset"));
  if (data === null || typeof data.has_more !== "boolean" || (hasMore && (Number.isNaN(next) || next <= offset))) {
    throw new Error("红果推荐数据格式异常，已保留上次位置");
  }
  const view = nestedMap(data, "cell_view");
  return {
    cards: anyList(view === null ? null : view.cell_data),
    next: Number.isNaN(next) ? offset : next,
    hasMore,
    session: mapString(data, "session_id"),
  };
}

function feedRecommendations(query, tabType, bottomTab) {
  const seen = new Set(query.seen.map((id) => id.replace(/^hongguo:/, "")));
  const page = {
    items: [],
    nextOffset: query.offset,
    sessionId: query.sessionId,
    cellId: query.cellId,
    showType: query.showType,
    hasMore: true,
  };
  let validRows = 0;
  for (let attempt = 0; attempt < 3 && page.items.length === 0 && page.hasMore; attempt++) {
    let cards = [];
    if (page.cellId !== "") {
      const helperOffset = page.nextOffset + 6;
      const primary = cellPage(page, tabType, page.nextOffset);
      let helper = null;
      try {
        helper = cellPage(Object.assign({}, page, { sessionId: page.sessionId }), tabType, helperOffset);
      } catch (error) {
        helper = null;
      }
      cards = primary.cards;
      page.hasMore = primary.hasMore;
      page.sessionId = firstNonEmpty(primary.session, page.sessionId);
      if (primary.hasMore) {
        page.nextOffset = primary.next;
      }
      if (helper !== null && primary.hasMore && primary.next === helperOffset) {
        cards = cards.concat(helper.cards);
        page.hasMore = helper.hasMore;
        if (helper.hasMore) {
          page.nextOffset = helper.next;
        }
      }
    } else {
      const extra = { tab_type: tabType, offset: String(page.nextOffset), client_req_type: "1" };
      if (bottomTab !== "") {
        extra.bottom_tab_type = bottomTab;
        extra.landing_bottom_tab_type = bottomTab;
      }
      if (page.sessionId !== "") {
        extra.session_id = page.sessionId;
        extra.client_req_type = "2";
      }
      const result = appRequest("GET", paths.bookmallTab, extra, null);
      let tab = null;
      const data = nestedMap(result, "data");
      for (const item of anyList(data === null ? null : data.tab_item)) {
        if (isRecord(item) && mapString(item, "tab_type") === tabType) {
          tab = item;
        }
      }
      if (tab === null) {
        throw new Error("红果推荐数据格式异常，已保留上次位置");
      }
      if (page.sessionId === "") {
        page.sessionId = mapString(tab, "session_id");
      }
      page.nextOffset++;
      for (const cell of anyList(tab.cell_data)) {
        const cellMap = isRecord(cell) ? cell : null;
        if (cellMap === null) {
          continue;
        }
        cards = cards.concat(anyList(cellMap.cell_data));
        const id = mapString(cellMap, "cell_id");
        const next = parseInteger(mapString(cellMap, "next_offset"));
        if (!Number.isNaN(next) && next > 0 && mapString(cellMap, "show_type") === "506" && numericPattern.test(id)) {
          page.cellId = id;
          page.showType = "506";
          page.nextOffset = next;
        }
      }
    }
    for (const card of cards) {
      const cardMap = isRecord(card) ? card : null;
      if (cardMap === null) {
        continue;
      }
      for (const video of anyList(cardMap.video_data)) {
        let row = isRecord(video) ? video : null;
        if (row === null) {
          continue;
        }
        if (isRecord(row.video_detail) && Object.keys(row.video_detail).length > 0) {
          row = row.video_detail;
        }
        const drama = dramaFromAny(row, "", Date.now());
        if (drama === null) {
          continue;
        }
        validRows++;
        const id = drama.id.replace(/^hongguo:/, "");
        if (!seen.has(id)) {
          seen.add(id);
          page.items.push(drama);
        }
      }
    }
  }
  if (page.sessionId.length > 4096 || /[\r\n\u0000]/.test(page.sessionId)) {
    throw new Error("红果推荐分页标记无效");
  }
  if (!page.hasMore) {
    return page;
  }
  if (validRows === 0) {
    throw new Error("红果推荐未返回可识别的剧集");
  }
  if (page.items.length === 0 || page.nextOffset > 1000000) {
    throw new Error("红果推荐分页未前进，可重试或重新获取");
  }
  return page;
}

function categoryRecommendations(query) {
  const genre = genres.find((item) => item.key === query.genre);
  const scene = genre ? genre.scene : "";
  const category = genre ? genre.name : "";
  const seen = new Set();
  const filterIds = [];
  for (const id of query.seen) {
    const value = id.replace(/^hongguo:/, "");
    if (!seen.has(value)) {
      seen.add(value);
      filterIds.push(value);
    }
  }
  const payload = {
    req_scene: scene,
    offset: query.offset,
    limit: 54,
    req_type: "only_content",
    need_selector_panel: false,
    client_req_type: query.offset > 0 ? 2 : 3,
    session_id: query.sessionId,
    filter_ids: filterIds.join(","),
    select_items: {
      genre: [query.genre],
      sort: [],
      gender: [],
      category_dim_theme: [],
      category_dim_role: [],
      category_dim_epoch: [],
      online_time: [],
      creation_status: [],
    },
  };
  const result = appRequest("POST", paths.landpage, null, payload);
  const data = nestedMap(result, "data");
  const rows = data === null ? null : data.video_data;
  const hasMore = data !== null && data.has_more === true;
  const next = parseInteger(mapString(data, "next_offset"));
  if (!Array.isArray(rows) || data === null || typeof data.has_more !== "boolean" || (hasMore && Number.isNaN(next))) {
    throw new Error("红果推荐数据格式异常，已保留上次位置");
  }
  const page = { items: [], nextOffset: Number.isNaN(next) ? query.offset : next, sessionId: mapString(data, "session_id"), hasMore };
  let validRows = 0;
  for (const row of rows) {
    const drama = dramaFromAny(row, category, Date.now());
    if (drama !== null) {
      validRows++;
    }
    const id = drama === null ? "" : drama.id.replace(/^hongguo:/, "");
    if (drama === null || seen.has(id)) {
      continue;
    }
    seen.add(id);
    page.items.push(drama);
  }
  if (rows.length > 0 && validRows === 0) {
    throw new Error("红果推荐未返回可识别的剧集");
  }
  if (hasMore && (page.nextOffset <= query.offset || page.nextOffset > 1000000 || page.items.length === 0)) {
    throw new Error("红果推荐分页未前进，可重试或重新获取");
  }
  if (!hasMore && (page.nextOffset < query.offset || page.nextOffset > 1000000)) {
    page.nextOffset = query.offset;
  }
  if (page.sessionId.length > 4096 || /[\r\n\u0000]/.test(page.sessionId)) {
    throw new Error("红果推荐分页标记无效");
  }
  return page;
}

/* ------------------------------------------------------------------ 榜单 */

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

function startOfEpisode(chapter) {
  const number = chapterIndexOf(chapter, 1);
  return number > 0 ? number : 1;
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
    const result = appRequest("POST", paths.commentList + video + "/v1/", null, payload, { comment: true, background: true });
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
  return (
    genres.some((genre) => genre.key === text) ||
    audioCategories.some((item) => item.key === text) ||
    tagPattern.test(text)
  );
}

function categories(force) {
  const out = genres
    .map((genre) => ({ id: genre.key, name: genre.name }))
    .concat(audioCategories.map((item) => ({ id: item.key, name: item.name })));
  try {
    const tags = fetchTagCategories();
    return out.concat(tags);
  } catch (error) {
    if (out.length > 0) {
      return { items: out, incomplete: true };
    }
    throw error;
  }
}

function catalogPage(page, category) {
  const text = String(category === null || category === undefined ? "" : category).trim();
  if (audioCategories.some((item) => item.key === text)) {
    return audioCatalogPage(page, text);
  }
  const now = Date.now();
  if (text.startsWith(tagPrefix)) {
    const result = fetchTagPage(text, Math.max(1, page));
    return { items: result.items, hasMore: result.hasMore, warning: "" };
  }
  let items = [];
  let catalogError = null;
  try {
    const fetched = fetchAppCatalogCategory(text, now);
    items = fetched.items;
    if (fetched.errors.length > 0) {
      catalogError = new Error(fetched.errors.join("；"));
    }
  } catch (error) {
    catalogError = error;
  }
  let hasMore = catalogHasMore(loadState());
  if (text !== "") {
    const cursor = loadState().feeds["category:" + text];
    hasMore = !(cursor && cursor.exhausted);
  }
  if (items.length === 0 && catalogError !== null && (text === "" || text === "short_play")) {
    try {
      const web = fetchWebCategoryPage("real-drama?page=" + Math.max(1, page), "真人剧", now);
      items = web.items;
      hasMore = Math.max(1, page) < web.totalPages;
      catalogError = null;
    } catch (error) {
      /* 保留 App 侧错误 */
    }
  }
  return {
    items,
    hasMore,
    warning: catalogError === null ? "" : message(catalogError),
  };
}

/* ------------------------------------------------------------------ 听书 / 小说 */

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
function audioBooks(value) {
  const books = [];
  const walk = (node, depth) => {
    if (depth > 8) {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, depth + 1);
      }
      return;
    }
    if (!isRecord(node)) {
      return;
    }
    if (Array.isArray(node.book_data)) {
      for (const item of node.book_data) {
        if (isRecord(item)) {
          books.push(item);
        }
      }
    }
    for (const key of Object.keys(node)) {
      if (key !== "book_data" && (Array.isArray(node[key]) || isRecord(node[key]))) {
        walk(node[key], depth + 1);
      }
    }
  };
  walk(value, 0);
  return books;
}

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

function audioTab(category) {
  const found = audioCategories.find((item) => item.key === category);
  return found ? found.tab : audioCategories[0].tab;
}

function audioFeed(tab, first) {
  const extra = { tab_type: tab, offset: "0", client_req_type: first ? "1" : "2" };
  const result = appRequest("GET", paths.bookmallTab, extra, null);
  for (const item of anyList(nestedMap(result, "data") === null ? null : nestedMap(result, "data").tab_item)) {
    if (isRecord(item) && mapString(item, "tab_type") === tab) {
      return audioBooks(item);
    }
  }
  throw new Error("红果听书频道数据格式异常");
}

function audioCatalogPage(page, category) {
  const pageNumber = Math.max(1, page);
  /* 书城 tab 不认页码，翻页时多试几次直到拿到未入库的新书 */
  const attempts = pageNumber > 1 ? 3 : 1;
  const items = [];
  const seen = new Set();
  for (let attempt = 0; attempt < attempts && items.length === 0; attempt++) {
    for (const book of audioFeed(audioTab(category), pageNumber === 1)) {
      const drama = audioDrama(book, category === "listen" ? "听书" : "小说");
      if (drama === null || seen.has(drama.id) || (pageNumber > 1 && host.isKnown(drama.id))) {
        continue;
      }
      seen.add(drama.id);
      items.push(drama);
    }
  }
  return { items, hasMore: items.length > 0 && pageNumber < 200, warning: "" };
}

function searchAudio(page, query) {
  const pageNumber = Math.max(1, page);
  const offset = String((pageNumber - 1) * audioSearchSize);
  const extra = { query, offset, count: String(audioSearchSize), tab_type: audioSearchTab };
  if (pageNumber > 1) {
    extra.passback = offset;
    try {
      const stored = host.cacheGet("hongguo:audioSearch:" + query);
      if (typeof stored === "string" && stored !== "") {
        extra.search_id = stored;
      }
    } catch (error) {
      /* 没有 search_id 也能翻页 */
    }
  }
  const result = appRequest("GET", paths.audioSearch, extra, null);
  let tab = null;
  for (const item of anyList(result.search_tabs)) {
    if (isRecord(item) && mapString(item, "tab_type") === audioSearchTab) {
      tab = item;
    }
  }
  if (tab === null) {
    throw new Error("红果听书搜索未返回有效结果");
  }
  const searchID = mapString(tab, "search_id");
  if (pageNumber === 1 && searchID !== "") {
    try {
      host.cacheSet("hongguo:audioSearch:" + query, searchID, 30 * 60 * 1000);
    } catch (error) {
      /* 忽略缓存失败 */
    }
  }
  const items = [];
  const seen = new Set();
  for (const cell of anyList(tab.data)) {
    for (const book of anyList(isRecord(cell) ? cell.book_data : null)) {
      const drama = audioDrama(book, "听书");
      if (drama !== null && !seen.has(drama.sourceId)) {
        seen.add(drama.sourceId);
        items.push(drama);
      }
    }
  }
  return { items, hasMore: tab.has_more === true };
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

function search(page, query) {
  const keyword = normalizeSearchKeyword(query);
  const pageNumber = Math.max(1, page);
  /* 听书与短剧并行搜：一侧失败只降级成提示，不影响另一侧结果 */
  let audio = null;
  let audioError = null;
  try {
    audio = searchAudio(pageNumber, keyword);
  } catch (error) {
    audioError = error;
  }
  const audioItems = audio === null ? [] : audio.items;
  let video = null;
  let videoError = null;
  try {
    video = pageNumber <= 1 ? searchDramas(keyword) : searchPageCached(keyword, pageNumber);
  } catch (error) {
    videoError = error;
  }
  if (video === null && audioItems.length === 0) {
    throw videoError;
  }
  const warnings = [];
  if (video !== null && typeof video.warning === "string" && video.warning !== "") {
    warnings.push(video.warning);
  }
  if (videoError !== null) {
    warnings.push("红果短剧搜索暂不可用：" + message(videoError));
  }
  if (audioError !== null) {
    warnings.push("红果听书搜索暂不可用：" + message(audioError));
  }
  return {
    items: (video === null ? [] : video.items).concat(audioItems),
    hasMore: (video !== null && video.hasMore) || (audio !== null && audio.hasMore),
    warning: warnings.join("；"),
  };
}

function recommendations(genre, cursor, seen) {
  const query = validateRecommendation(recommendationQuery(String(genre || ""), cursor, seen));
  let page = null;
  const feed = recommendationFeeds.find((item) => item.key === query.genre);
  if (feed) {
    page = feedRecommendations(query, feed.tabType, feed.bottomTab);
  } else {
    page = categoryRecommendations(query);
  }
  const next = JSON.stringify({
    genre: query.genre,
    offset: page.nextOffset,
    sessionId: page.sessionId,
    cellId: page.cellId || "",
    showType: page.showType || "",
    seen: query.seen,
  });
  return { items: page.items, cursor: next, hasMore: page.hasMore };
}

function validRecommendation(genre, cursor) {
  try {
    validateRecommendation(recommendationQuery(String(genre || ""), cursor, []));
    return true;
  } catch (error) {
    return false;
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
  if (!isRecord(state) || state.version !== 1) {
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
    const known = genres.some((genre) => name === genre.key || name === "category:" + genre.key);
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
  const result = appRequest("POST", paths.videoDetail, null, { series_id: String(sourceID) });
  const row = nestedMap(result, "data", "video_data");
  if (mapString(row, "series_id_str", "series_id") !== String(sourceID)) {
    throw new Error("红果详情与请求剧集不符");
  }
  return coverAddress(mapString(row, "series_cover", "cover"));
}

function seasons() {
  return [];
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

