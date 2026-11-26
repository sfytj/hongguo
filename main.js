const BASE_URL = "https://api5-normal-sinfonlineb.fqnovel.com";
const REGISTER_URL = "https://log.snssdk.com/service/2/device_register/";
const LANDING_PATH = "/reading/distribution/category/landpage/v/";
const DETAIL_PATH = "/novel/player/video_detail/v1/";
const APP_UA =
  "com.phoenix.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)";

const GENRES = [
  { key: "short_play", scene: "default", name: "真人剧" },
  { key: "comic_series", scene: "comic_series", name: "漫剧" },
  { key: "ai_series", scene: "ai_series", name: "AI剧" },
];

const PAGE_LIMIT = 54;
const SESSION_TTL_MS = 30 * 60 * 1000;

const GORGON_KEY = [
  0x44, 0xb9, 0xb9, 0xd9, 0xa4, 0xae, 0xf9, 0xfc, 0xa4, 0x93,
  0xaa, 0x75, 0x7c, 0xa3, 0xc2, 0xc4, 0xa4, 0x96, 0x93, 0x8f,
];
const ARGUS_KEY = hexToBytes(
  "ac1adaae95a7af94a5114ab3b3a97dd80050aa0a39314c40528caec95256c28c"
);
const ARGUS_XOR = [0xd0, 0x4f, 0xfd, 0xff, 0xd0, 0x4f, 0xfd, 0xff];
const MASK64 = (1n << 64n) - 1n;

function hexToBytes(text) {
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(text.substr(i * 2, 2), 16);
  }
  return out;
}

function toBytes(value) {
  if (typeof value === "string") return host.utf8Encode(value);
  return value;
}

function concat(parts) {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function padPkcs7(data) {
  const padding = 16 - (data.length % 16);
  const out = new Uint8Array(data.length + padding);
  out.set(data, 0);
  for (let i = 0; i < padding; i++) out[data.length + i] = padding;
  return out;
}

function readU32BE(bytes, offset) {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readU32LE(bytes, offset) {
  return (
    ((bytes[offset + 3] << 24) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 1] << 8) |
      bytes[offset]) >>>
    0
  );
}

function readU64LE(bytes, offset) {
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(bytes[offset + i]);
  return value;
}

function writeU64LE(bytes, offset, value) {
  let rest = value & MASK64;
  for (let i = 0; i < 8; i++) {
    bytes[offset + i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
}

function rotl32(value, shift) {
  const n = shift & 31;
  return ((value << n) | (value >>> (32 - n))) >>> 0;
}

function rotl64(value, shift) {
  const n = shift & 63n;
  if (n === 0n) return value & MASK64;
  return ((value << n) | (value >> (64n - n))) & MASK64;
}

function rotl8(value, shift) {
  return ((value << shift) | (value >>> (8 - shift))) & 0xff;
}

function reverseBits8(value) {
  let out = 0;
  for (let i = 0; i < 8; i++) out = (out << 1) | ((value >> i) & 1);
  return out & 0xff;
}

function appendUvarint(out, value) {
  let rest = typeof value === "bigint" ? value : BigInt(value);
  while (rest >= 0x80n) {
    out.push(Number((rest & 0x7fn) | 0x80n));
    rest >>= 7n;
  }
  out.push(Number(rest));
}

function fieldVarint(out, field, value) {
  appendUvarint(out, BigInt(field) * 8n);
  appendUvarint(out, value);
}

function fieldBytes(out, field, bytes) {
  appendUvarint(out, BigInt(field) * 8n + 2n);
  appendUvarint(out, BigInt(bytes.length));
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i]);
}

function sm3(value) {
  const input = toBytes(value);
  const bitLength = input.length * 8;
  const data = new Uint8Array(input.length + 1 + 8 + ((64 - ((input.length + 9) % 64)) % 64));
  data.set(input, 0);
  data[input.length] = 0x80;
  const fill = data.length - 8;
  for (let i = 0; i < 8; i++) {
    data[fill + i] = Number((BigInt(bitLength) >> BigInt((7 - i) * 8)) & 0xffn);
  }

  const state = [
    0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600,
    0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e,
  ];

  for (let offset = 0; offset < data.length; offset += 64) {
    const words = new Array(68);
    for (let i = 0; i < 16; i++) words[i] = readU32BE(data, offset + i * 4);
    for (let i = 16; i < 68; i++) {
      const v = (words[i - 16] ^ words[i - 9] ^ rotl32(words[i - 3], 15)) >>> 0;
      words[i] =
        (v ^ rotl32(v, 15) ^ rotl32(v, 23) ^ rotl32(words[i - 13], 7) ^ words[i - 6]) >>> 0;
    }

    let a = state[0], b = state[1], c = state[2], d = state[3];
    let e = state[4], f = state[5], g = state[6], h = state[7];

    for (let i = 0; i < 64; i++) {
      let t = 0x79cc4519;
      let ff = (a ^ b ^ c) >>> 0;
      let gg = (e ^ f ^ g) >>> 0;
      if (i >= 16) {
        t = 0x7a879d8a;
        ff = ((a & b) | (a & c) | (b & c)) >>> 0;
        gg = ((e & f) | (~e & g)) >>> 0;
      }
      const ss1 = rotl32((rotl32(a, 12) + e + rotl32(t, i)) >>> 0, 7);
      const tt1 = (ff + d + (ss1 ^ rotl32(a, 12)) + ((words[i] ^ words[i + 4]) >>> 0)) >>> 0;
      const tt2 = (gg + h + ss1 + words[i]) >>> 0;
      const na = tt1, nb = a, nc = rotl32(b, 9), nd = c;
      const ne = (tt2 ^ rotl32(tt2, 9) ^ rotl32(tt2, 17)) >>> 0;
      const nf = e, ng = rotl32(f, 19), nh = g;
      a = na; b = nb; c = nc; d = nd; e = ne; f = nf; g = ng; h = nh;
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
  for (let i = 0; i < 8; i++) {
    const v = state[i];
    out[i * 4] = (v >>> 24) & 0xff;
    out[i * 4 + 1] = (v >>> 16) & 0xff;
    out[i * 4 + 2] = (v >>> 8) & 0xff;
    out[i * 4 + 3] = v & 0xff;
  }
  return out;
}

function gorgon(query, bodyBytes, stamp) {
  const payload = new Uint8Array(20);
  payload.set(host.md5(toBytes(query)).slice(0, 4), 0);
  if (bodyBytes) payload.set(host.md5(bodyBytes).slice(0, 4), 4);
  payload[12] = 0;
  payload[13] = 6;
  payload[14] = 11;
  payload[15] = 28;
  payload[16] = (stamp >>> 24) & 0xff;
  payload[17] = (stamp >>> 16) & 0xff;
  payload[18] = (stamp >>> 8) & 0xff;
  payload[19] = stamp & 0xff;

  for (let i = 0; i < 20; i++) payload[i] ^= GORGON_KEY[i];
  for (let i = 0; i < 20; i++) {
    const mixed = rotl8(payload[i], 4) ^ payload[(i + 1) % 20];
    payload[i] = reverseBits8(mixed) ^ 0xff ^ 20;
  }

  const signature = new Uint8Array(26);
  signature.set([0x84, 0x04, 0x40, 0x1c, 0x00, 0x00], 0);
  signature.set(payload, 6);
  return host.hexEncode(signature);
}

function argus(query, bodyBytes, stamp, deviceId, nonce) {
  const message = [];
  const counters = [];
  fieldVarint(counters, 1, 1);
  fieldVarint(counters, 2, 1);
  fieldVarint(counters, 3, 1);
  fieldVarint(counters, 7, 3348294860);

  const environment = [];
  fieldBytes(environment, 1, toBytes("25053RT47C"));
  fieldBytes(environment, 2, toBytes("16"));
  fieldBytes(environment, 3, toBytes("update_64"));
  fieldVarint(environment, 4, 2147483648);

  const bodyHash = bodyBytes ? sm3(host.md5(bodyBytes)) : sm3(new Uint8Array(16));
  const queryHash = sm3(toBytes(query));

  fieldVarint(message, 1, 0x20200929 * 2);
  fieldVarint(message, 2, 2);
  fieldVarint(message, 3, BigInt(readU32LE(nonce, 6) & 0x7fffffff));
  fieldBytes(message, 4, toBytes("8662"));
  fieldBytes(message, 5, toBytes(deviceId));
  fieldBytes(message, 6, toBytes("1611921764"));
  fieldBytes(message, 7, toBytes("7.3.5.32"));
  fieldBytes(message, 8, toBytes("v04.07.01-ml-android"));
  fieldVarint(message, 9, 135135744);
  fieldBytes(message, 10, new Uint8Array(8));
  fieldVarint(message, 11, 0);
  fieldVarint(message, 12, BigInt(stamp) * 2n);
  fieldBytes(message, 13, bodyHash.slice(0, 6));
  fieldBytes(message, 14, queryHash.slice(0, 6));
  fieldBytes(message, 15, counters);
  fieldBytes(message, 16, new Uint8Array(0));
  fieldBytes(message, 20, toBytes("none"));
  fieldVarint(message, 21, 738);
  fieldBytes(message, 23, environment);
  fieldVarint(message, 25, 2);

  let data = padPkcs7(new Uint8Array(message));
  const seed = concat([ARGUS_KEY, new Uint8Array([0x3c, 0xcc, 0x56, 0x7b]), ARGUS_KEY]);
  const derived = sm3(seed);

  const rounds = new Array(72).fill(0n);
  for (let i = 0; i < 4; i++) rounds[i] = readU64LE(derived, i * 8);
  for (let i = 4; i < 72; i++) {
    let mixed = rotl64(rounds[i - 1], 61n) ^ rounds[i - 3];
    mixed = mixed ^ rotl64(mixed, 63n);
    const shifted = (0x3dc94c3a046d678bn >> BigInt((i - 4) % 62)) & 1n;
    rounds[i] = (~rounds[i - 4] & MASK64) ^ mixed ^ shifted ^ 3n;
  }

  for (let offset = 0; offset < data.length; offset += 16) {
    let left = readU64LE(data, offset);
    let right = readU64LE(data, offset + 8);
    for (const round of rounds) {
      const nextLeft = right;
      const nextRight =
        left ^ ((rotl64(right, 1n) & rotl64(right, 8n)) & MASK64) ^ rotl64(right, 2n) ^ round;
      left = nextLeft;
      right = nextRight & MASK64;
    }
    writeU64LE(data, offset, left);
    writeU64LE(data, offset + 8, right);
  }

  for (let i = 0; i < data.length; i++) data[i] ^= ARGUS_XOR[i % 8];
  data = concat([new Uint8Array(ARGUS_XOR), data]);
  data.reverse();

  let container = concat([
    new Uint8Array([0xa6, 0xe7, 0x83, 0xee, 0x70, 0x01, 0x10, 0x09, 0x18]),
    data,
    new Uint8Array([0x56, 0x7b]),
  ]);
  container = padPkcs7(container);

  const aesKey = host.md5(ARGUS_KEY.slice(0, 16));
  const aesIv = host.md5(ARGUS_KEY.slice(16, 32));
  const encrypted = host.aesCbcEncrypt(aesKey, aesIv, container);
  return host.base64Encode(concat([new Uint8Array([0x3c, 0xcc]), encrypted]));
}

function ladon(aid, stamp, prefix) {
  const hash = host.md5(concat([prefix, toBytes(aid)]));
  const digest = host.utf8Encode(host.hexEncode(hash));
  let left = readU64LE(digest, 0);
  let right = readU64LE(digest, 8);
  const queue = [readU64LE(digest, 16), readU64LE(digest, 24)];
  const keys = [];
  for (let i = 0; i < 34; i++) {
    keys.push(left);
    const mixed = ((rotl64(right, 56n) + left) & MASK64) ^ BigInt(i);
    queue.push(mixed);
    left = mixed ^ rotl64(left, 3n);
    right = queue.shift();
  }

  const payload = toBytes(String(stamp) + "-1611921764-" + aid);
  let data = padPkcs7(payload);
  for (let offset = 0; offset < data.length; offset += 16) {
    let l = readU64LE(data, offset);
    let r = readU64LE(data, offset + 8);
    for (const key of keys) {
      r = key ^ ((l + rotl64(r, 56n)) & MASK64);
      l = r ^ rotl64(l, 3n);
    }
    writeU64LE(data, offset, l);
    writeU64LE(data, offset + 8, r);
  }
  return host.base64Encode(concat([prefix, data]));
}

function encodeQuery(params) {
  const keys = Object.keys(params).sort();
  const parts = [];
  for (const key of keys) {
    const value = params[key];
    if (value === undefined || value === null) continue;
    parts.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(value)));
  }
  return parts.join("&");
}

function randomNumericId() {
  const bytes = host.randomBytes(8);
  let tail = 0n;
  for (let i = 0; i < 8; i++) tail = (tail << 8n) | BigInt(bytes[i]);
  const value = 1000000000000000000n + (tail % 8000000000000000000n);
  return value.toString();
}

function uuidLike() {
  const bytes = host.randomBytes(16);
  const hex = host.hexEncode(bytes);
  return (
    hex.substr(0, 8) + "-" + hex.substr(8, 4) + "-" + hex.substr(12, 4) + "-" +
    hex.substr(16, 4) + "-" + hex.substr(20, 12)
  );
}

function deviceState() {
  let state = host.loadState("device");
  if (!state || typeof state.deviceId !== "string" || !/^[0-9]{1,32}$/.test(state.deviceId)) {
    state = { deviceId: randomNumericId(), installId: randomNumericId(), registered: false };
    host.saveState("device", state);
  }
  return state;
}

function appQuery(state, withDevice) {
  const query = {
    aid: "8662",
    app_name: "novelread",
    version_code: "73532",
    version_name: "7.3.5.32",
    manifest_version_code: "73532",
    update_version_code: "73532",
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
  if (withDevice) {
    query.device_id = state.deviceId;
    query.iid = state.installId;
  }
  return query;
}

function registerDevice() {
  const state = deviceState();
  if (state.registered) return state;

  const query = appQuery(state, false);
  query.req_id = uuidLike();
  query._rticket = String(Date.now());

  const body = {
    magic_tag: "ss_app_log",
    header: {
      display_name: "红果免费短剧",
      aid: 8662,
      app_version: "7.3.5.32",
      version_code: 73532,
      manifest_version_code: 73532,
      update_version_code: 73532,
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
      openudid: host.hexEncode(host.randomBytes(8)),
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
    },
    _gen_time: Date.now(),
  };

  const response = host.fetch({
    method: "POST",
    url: REGISTER_URL + "?" + encodeQuery(query),
    headers: {
      "User-Agent": APP_UA,
      Accept: "application/json",
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(body),
    timeoutMs: 20000,
  });
  if (response.status !== 200) throw new Error("红果设备注册返回 " + response.status);

  const data = JSON.parse(response.body);
  const deviceId = String(data.device_id_str || data.device_id || "");
  const installId = String(data.install_id_str || data.install_id || "");
  if (!/^[0-9]{1,32}$/.test(deviceId) || deviceId === "0") {
    throw new Error("红果设备注册失败：没有拿到 device_id");
  }

  state.deviceId = deviceId;
  state.installId = installId;
  state.registered = true;
  host.saveState("device", state);
  return state;
}

function signedPost(path, bodyObject) {
  const state = registerDevice();
  const query = appQuery(state, true);
  query._rticket = String(Date.now());
  const queryString = encodeQuery(query);

  const bodyText = bodyObject === null || bodyObject === undefined ? "" : JSON.stringify(bodyObject);
  const bodyBytes = bodyText === "" ? null : host.utf8Encode(bodyText);
  const stamp = Math.floor(Date.now() / 1000) >>> 0;
  const nonce = host.randomBytes(11);

  const headers = {
    "User-Agent": APP_UA,
    Accept: "application/json",
    "X-XS-From-Web": "0",
    "Sdk-Version": "2",
  };
  if (bodyBytes) headers["Content-Type"] = "application/json; charset=utf-8";
  headers["X-SS-STUB"] = bodyBytes ? host.hexEncode(host.md5(bodyBytes)).toUpperCase() : "";
  headers["X-Khronos"] = String(stamp);
  headers["X-Gorgon"] = gorgon(queryString, bodyBytes, stamp);
  headers["X-SS-Req-Ticket"] = String(Date.now());
  headers["X-Argus"] = argus(queryString, bodyBytes, stamp, state.deviceId, nonce);
  headers["X-Ladon"] = ladon("8662", stamp, nonce.slice(2, 6));

  const response = host.fetch({
    method: "POST",
    url: BASE_URL + path + "?" + queryString,
    headers: headers,
    body: bodyText === "" ? undefined : bodyText,
    timeoutMs: 20000,
  });
  if (response.status !== 200) throw new Error("红果接口返回 " + response.status);
  return JSON.parse(response.body);
}

function responseCode(payload) {
  if (!payload) return "";
  if (payload.code !== undefined) return String(payload.code);
  if (payload.Code !== undefined) return String(payload.Code);
  if (payload.status_code !== undefined) return String(payload.status_code);
  if (payload.BaseResp && payload.BaseResp.StatusCode !== undefined) {
    return String(payload.BaseResp.StatusCode);
  }
  return "";
}

function ensureSuccess(payload, action) {
  const code = responseCode(payload);
  if (code !== "" && code !== "0") {
    throw new Error("红果" + action + "失败，code=" + code);
  }
  return payload;
}

function firstValue(source, keys) {
  if (!source) return "";
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return "";
}

function dramaFromRow(row, fallbackCategory) {
  const view = row && row.video_data ? row.video_data : row;
  if (!view) return null;
  const sourceId = String(
    firstValue(view, ["series_id_str", "series_id", "keyword"]) ||
      firstValue(row, ["series_id_str", "series_id", "keyword"])
  );
  if (!/^[0-9]{1,32}$/.test(sourceId)) return null;

  const title =
    String(firstValue(view, ["series_title", "series_name", "title"]) ||
      firstValue(row, ["series_name", "name"]) || sourceId);
  const cover = String(firstValue(view, ["series_cover", "cover"]) || firstValue(row, ["series_cover"]));
  const intro = String(
    firstValue(view, ["series_intro", "video_desc"]) || firstValue(row, ["series_intro"])
  );
  const totalEpisode = String(
    firstValue(view, ["episode_cnt"]) || firstValue(row, ["episode_cnt"]) || ""
  );

  const item = {
    id: host.dramaId(sourceId),
    source: host.source,
    sourceId: sourceId,
    title: title,
    name: title,
    desc: intro,
    intro: intro,
    cover: cover,
    totalEpisode: totalEpisode === "" ? 0 : Number(totalEpisode),
  };
  const score = firstValue(view, ["score"]);
  if (score !== "") item.score = String(score);
  const category = String(firstValue(view, ["category_name", "categoryName", "category"]));
  if (category !== "") item.category = category;
  if (!item.category && fallbackCategory) item.category = fallbackCategory;
  return item;
}

function collectDramas(rows, fallbackCategory) {
  const items = [];
  if (!Array.isArray(rows)) return items;
  for (const row of rows) {
    const item = dramaFromRow(row, fallbackCategory);
    if (item) items.push(item);
  }
  return items;
}

function genreFor(category) {
  for (const genre of GENRES) {
    if (genre.key === category) return genre;
  }
  return GENRES[0];
}

function validCategory(category) {
  if (category === "" || category === undefined || category === null) return true;
  for (const genre of GENRES) {
    if (genre.key === category) return true;
  }
  return false;
}

function cursorFor(category) {
  const key = category || "default";
  const cursors = host.loadState("cursors") || {};
  const cursor = cursors[key];
  if (!cursor || typeof cursor.offset !== "number") return { offset: 0, sessionId: "", updatedAt: 0 };
  if (Date.now() - Number(cursor.updatedAt || 0) > SESSION_TTL_MS) {
    return { offset: 0, sessionId: "", updatedAt: 0 };
  }
  return cursor;
}

function saveCursor(category, cursor) {
  const key = category || "default";
  const cursors = host.loadState("cursors") || {};
  cursors[key] = cursor;
  host.saveState("cursors", cursors);
}

function catalogPage(page, category) {
  const genre = genreFor(category);
  const index = Math.max(1, Number(page) || 1);
  let cursor = cursorFor(category);

  const requestBody = (offset, sessionId) => ({
    req_scene: genre.scene,
    offset: offset,
    limit: PAGE_LIMIT,
    req_type: "only_content",
    need_selector_panel: false,
    client_req_type: offset === 0 ? 3 : 2,
    session_id: sessionId || "",
    filter_ids: "",
    select_items: {
      genre: [genre.key],
      sort: ["online_time"],
      gender: [],
      category_dim_theme: [],
      category_dim_role: [],
      category_dim_epoch: [],
      online_time: [],
      creation_status: [],
    },
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    let payload;
    try {
      payload = signedPost(LANDING_PATH, requestBody(cursor.offset, cursor.sessionId));
    } catch (error) {
      if (attempt === 0 && cursor.sessionId) {
        cursor = { offset: 0, sessionId: "", updatedAt: 0 };
        continue;
      }
      throw error;
    }
    ensureSuccess(payload, "目录");
    const data = payload.data;
    if (!data || !Array.isArray(data.video_data)) {
      if (attempt === 0 && cursor.sessionId) {
        cursor = { offset: 0, sessionId: "", updatedAt: 0 };
        continue;
      }
      throw new Error("红果目录响应缺少 video_data");
    }

    const items = collectDramas(data.video_data, genre.name);
    const hasMore = data.has_more === true;
    const advance = Number(data.next_offset);
    const nextOffset =
      Number.isFinite(advance) && advance > cursor.offset ? advance : cursor.offset + data.video_data.length;
    const nextSession = typeof data.session_id === "string" ? data.session_id : cursor.sessionId;

    if (hasMore && (nextOffset <= cursor.offset || nextOffset > 1000000)) {
      return { items: items, hasMore: false, warning: "红果目录没有继续前进，已停止翻页" };
    }

    saveCursor(category, { offset: nextOffset, sessionId: nextSession, updatedAt: Date.now() });
    return { items: items, hasMore: hasMore };
  }
  throw new Error("红果目录加载失败");
}

function detail(sourceId) {
  const id = String(sourceId || "").trim();
  if (!/^[0-9]{1,32}$/.test(id)) throw new Error("红果剧集 ID 无效：" + id);

  const payload = ensureSuccess(
    signedPost(DETAIL_PATH, { series_id: id }),
    "详情"
  );
  const data = payload.data;
  const video = data && data.video_data;
  if (!video) throw new Error("红果详情缺少 video_data");

  const returnedId = String(video.series_id_str || video.series_id || "");
  if (returnedId && returnedId !== id) throw new Error("红果返回了别的剧集：" + returnedId);

  const drama = dramaFromRow(video, "短剧") || {
    id: host.dramaId(id),
    source: host.source,
    sourceId: id,
    title: id,
    name: id,
  };

  const chapters = [];
  const list = Array.isArray(video.video_list) ? video.video_list : [];
  for (const entry of list) {
    const vid = String(entry.vid || "");
    const index = Number(entry.vid_index || 0);
    if (vid === "" || !(index >= 1)) continue;
    const seriesId = String(entry.series_id || "");
    if (seriesId !== "" && seriesId !== id) continue;
    chapters.push({
      id: host.chapterId(id, vid),
      source: host.source,
      title: "第 " + index + " 集",
      currentEpisode: index,
      videoUrl: "hongguo-cenc://" + vid,
    });
  }
  chapters.sort((left, right) => left.currentEpisode - right.currentEpisode);
  if (chapters.length === 0) throw new Error("红果详情没有分集");
  return { drama: drama, chapters: chapters };
}

function categories() {
  return GENRES.map((genre) => ({ id: genre.key, name: genre.name }));
}

function resolveMedia() {
  throw new Error("红果播放尚未接入：需要 red 果 v5 播放接口与 cenc 解密");
}

module.exports = {
  validCategory: validCategory,
  categories: categories,
  catalogPage: catalogPage,
  detail: detail,
  resolveMedia: resolveMedia,
};
