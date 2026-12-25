// background.js —— 翻译调度中心：设置、缓存、限速、并发、超时、统计与三家接口。
import {
  mergeSettings,
  LANGS,
  looksTranslated,
  cacheKey,
  flattenForRequest,
  rejoinResults,
  buildMessages,
  buildWordMessages,
  parseTranslationArray,
  parseWordResult,
  parseGlossary,
  parseGlossaryFile,
  normalizeGlossaryUrl,
  combineGlossaryLists,
  describeHttpError,
  chunkByBytes,
  decodeEntities,
  convertCurrencies,
  getActiveLlm,
  getFallbackLlm,
  profileDisplayName,
  shouldFallbackLlmError,
  detectProviderLabel,
  isLocalUrl,
  hostOf,
  targetName,
  targetForSystemLang,
  estimateCostCny,
  normalizeUsage,
  recordUsage
} from './lib.js';

const SETTINGS_KEY = 'settings';
const CACHE_KEY = 'cache';
const RATES_KEY = 'rates';
const USAGE_KEY = 'usage';
const CAPS_KEY = 'llmCaps';
const GLOSSARY_REMOTE_KEY = 'glossaryRemoteCache';
const GLOSSARY_MAX_BYTES = 2 * 1024 * 1024; // 远程词库单文件上限 2 MB，防止误填大文件拖爆 storage
const RATES_TTL = 24 * 3600 * 1000; // 汇率一天刷新一次
const CACHE_LIMIT = 4000;
const FETCH_TIMEOUT_MS = 25000;
const LLM_CONCURRENCY = 3;

// 免费接口别打太猛，容易被 429
const GAP = { mymemory: 300, google: 260, llm: 0 };

/** @type {ReturnType<typeof mergeSettings>|null} */
let settingsCache = null;
let cache = new Map();
let cacheLoaded = false;
let usageState = null;
let usageLoaded = false;
let usageSaveTimer = 0;
let lastCallAt = 0;
let gate = Promise.resolve();
let saveTimer = 0;
let translatorWindowId = null;

if (typeof chrome !== 'undefined' && chrome.windows && chrome.windows.onRemoved) {
  chrome.windows.onRemoved.addListener((winId) => {
    if (winId === translatorWindowId) translatorWindowId = null;
  });
}

async function openTranslatorWindow() {
  if (!chrome.windows) return { ok: false, error: '当前环境不支持独立窗口' };
  if (translatorWindowId != null) {
    try {
      await chrome.windows.get(translatorWindowId);
      await chrome.windows.update(translatorWindowId, { focused: true });
      return { ok: true, windowId: translatorWindowId, reused: true };
    } catch {
      translatorWindowId = null;
    }
  }
  const win = await chrome.windows.create({
    url: chrome.runtime.getURL('src/window.html'),
    type: 'popup',
    width: 460,
    height: 400
  });
  translatorWindowId = win && win.id != null ? win.id : null;
  return { ok: true, windowId: translatorWindowId, reused: false };
}

// 记住哪些 host+model 拒绝了可选参数（response_format / thinking 等），落盘持久化以免 SW 休眠后丢失
// 使用共享 Promise 防止 SW 冷启动并发请求时，后续请求未等 storage 读完就抢跑撞 400
const unsupportedOptional = new Map();
let capsPromise = null;

function ensureCaps() {
  if (!capsPromise) {
    capsPromise = (async () => {
      try {
        const got = await chrome.storage.local.get(CAPS_KEY);
        const stored = got && got[CAPS_KEY];
        if (stored && typeof stored === 'object') {
          for (const [k, arr] of Object.entries(stored)) {
            if (Array.isArray(arr) && arr.length) unsupportedOptional.set(k, new Set(arr));
          }
        }
      } catch { /* 忽略 */ }
    })();
  }
  return capsPromise;
}

async function saveCaps() {
  try {
    const obj = {};
    for (const [k, set] of unsupportedOptional.entries()) {
      obj[k] = [...set];
    }
    await chrome.storage.local.set({ [CAPS_KEY]: obj });
  } catch { /* 忽略 */ }
}

// 本机内置 Key（项目根目录 key.local.json，不进 zip）。
// 它和某个 host 绑定，只在那个接口下生效，不会发给别家。
let localKey = { key: '', host: '' };
let localKeyPromise = null;

function ensureLocalKey() {
  if (!localKeyPromise) {
    localKeyPromise = (async () => {
      try {
        if (!chrome.runtime || typeof chrome.runtime.getURL !== 'function') return;
        const res = await fetch(chrome.runtime.getURL('key.local.json'), { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (data && typeof data.apiKey === 'string' && data.apiKey.trim()) {
          localKey = {
            key: data.apiKey.trim(),
            host: hostOf(data.baseUrl || 'https://api.deepseek.com/v1')
          };
        }
      } catch { /* 没有这个文件就当作没配置 */ }
    })();
  }
  return localKeyPromise;
}

/** 指定模型配置可用的 Key：优先读该 profile 的 apiKey，其次回落到同 host 的本机内置 Key */
function resolveApiKeyForProfile(cfg) {
  if (!cfg) return '';
  if (cfg.apiKey && cfg.apiKey.trim()) return cfg.apiKey.trim();
  const host = hostOf(cfg.baseUrl);
  if (localKey.key && localKey.host && host && localKey.host === host) return localKey.key;
  return '';
}

function isProfileReady(cfg) {
  if (!cfg || !String(cfg.baseUrl || '').trim() || !String(cfg.model || '').trim()) return false;
  return !!(resolveApiKeyForProfile(cfg) || isLocalUrl(cfg.baseUrl));
}

function bgUiLang() {
  let raw = '';
  try { raw = (chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || ''; } catch { /* 忽略 */ }
  if (/^fr/i.test(raw)) return 'fr';
  if (/^zh/i.test(raw) || !raw) return 'zh';
  return 'en';
}

/** 当前激活模型可用的 Key：优先读当前 profile 的 apiKey，其次回落到同 host 的本机内置 Key */
function resolveApiKey(settings) {
  return resolveApiKeyForProfile(getActiveLlm(settings));
}

/**
 * 带全生命周期超时的 fetch：超时定时器会一直活到响应体（text/json）读完，
 * 避免“服务端先回了 200 响应头但响应体卡住”导致队列永久挂起。
 * 可选 maxBytes 用于远程词库体积保护。
 */
async function fetchWithTimeout(url, opts = {}, timeoutMs = FETCH_TIMEOUT_MS, readMode = 'json', maxBytes = 0) {
  const controller = new AbortController();
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const err = new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒无响应），请检查网络或代理`);
      err.name = 'TimeoutError';
      reject(err);
    }, timeoutMs);
  });

  const run = async () => {
    const res = await fetch(url, { ...opts, signal: controller.signal });
    if (readMode === 'none') return { res, data: null, text: '' };
    if (maxBytes > 0) {
      const cl = Number(res.headers && res.headers.get && res.headers.get('content-length'));
      if (Number.isFinite(cl) && cl > maxBytes) {
        controller.abort();
        throw new Error(`远程词库体积超过上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`);
      }
    }
    const text = await res.text();
    if (maxBytes > 0 && new TextEncoder().encode(text).length > maxBytes) {
      throw new Error(`远程词库体积超过上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`);
    }
    let data = null;
    if (readMode === 'json' && text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    return { res, data, text };
  };

  const work = run();
  work.catch(() => {}); // 防止超时先触发后 work 晚一步 reject 造成未捕获异常

  try {
    return await Promise.race([work, timeoutPromise]);
  } catch (e) {
    if (e && (e.name === 'AbortError' || e.name === 'TimeoutError' || /aborted/i.test(String(e.message || '')))) {
      if (/体积超过上限/.test(String(e.message || ''))) throw e;
      throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒无响应），请检查网络或代理`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- 远程词库订阅缓存（独立存储，不污染设置导出）

let glossaryRemoteCache = {};
let glossaryCachePromise = null;

function ensureGlossaryCache() {
  if (!glossaryCachePromise) {
    glossaryCachePromise = (async () => {
      try {
        const got = await chrome.storage.local.get(GLOSSARY_REMOTE_KEY);
        const stored = got && got[GLOSSARY_REMOTE_KEY];
        if (stored && typeof stored === 'object') glossaryRemoteCache = { ...stored };
      } catch { /* 忽略 */ }
    })();
  }
  return glossaryCachePromise;
}

async function saveGlossaryCache() {
  try {
    await chrome.storage.local.set({ [GLOSSARY_REMOTE_KEY]: glossaryRemoteCache });
  } catch { /* 忽略 */ }
}

function glossaryCacheSummary() {
  const out = {};
  for (const [url, item] of Object.entries(glossaryRemoteCache || {})) {
    if (!item || typeof item !== 'object') continue;
    out[url] = {
      updatedAt: Number(item.updatedAt) || 0,
      count: Number(item.count) || 0,
      error: String(item.error || ''),
      hasCached: !!item.text
    };
  }
  return out;
}

/** 合并生效术语表：手动术语表（含已导入文本）优先级高于远程订阅缓存 */
async function getEffectiveGlossaryList(settings) {
  const manual = parseGlossary(settings && settings.glossary);
  const urls = Array.isArray(settings && settings.glossaryUrls) ? settings.glossaryUrls : [];
  if (!urls.length) return manual;
  await ensureGlossaryCache();
  const remoteLists = [];
  for (const url of urls) {
    const entry = glossaryRemoteCache[url];
    if (entry && typeof entry.text === 'string' && entry.text.trim()) {
      remoteLists.push(parseGlossaryFile(entry.text, url));
    }
  }
  if (!remoteLists.length) return manual;
  return combineGlossaryLists(manual, ...remoteLists);
}

/** 拉取单个远程词库 URL（自动转换 GitHub/Gist 网址，拦截普通网页，体积上限 2 MB，失败保留旧缓存） */
async function fetchOneRemoteGlossary(rawUrl, opts = {}) {
  await ensureGlossaryCache();
  const norm = normalizeGlossaryUrl(rawUrl);
  if (!norm.ok) {
    return {
      ok: false,
      url: '',
      originalUrl: norm.originalUrl,
      converted: false,
      error: norm.error
    };
  }
  const url = norm.url;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : FETCH_TIMEOUT_MS;
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : GLOSSARY_MAX_BYTES;
  const prev = glossaryRemoteCache[url] && typeof glossaryRemoteCache[url] === 'object' ? glossaryRemoteCache[url] : null;

  try {
    const { res, text } = await fetchWithTimeout(url, { cache: 'no-store' }, timeoutMs, 'text', maxBytes);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();
    const trimmed = String(text || '').trimStart();
    if (ct.includes('text/html') || /^<!doctype\s+html|^<html\b/i.test(trimmed)) {
      throw new Error('这个链接返回的是网页而不是纯文本词表，请确认填写的是词表文件地址。');
    }
    const entries = parseGlossaryFile(text, url);
    const updatedAt = Date.now();
    glossaryRemoteCache[url] = {
      text: String(text || ''),
      updatedAt,
      count: entries.length,
      error: ''
    };
    await saveGlossaryCache();
    return {
      ok: true,
      url,
      originalUrl: norm.originalUrl,
      converted: norm.converted,
      count: entries.length,
      updatedAt,
      error: ''
    };
  } catch (e) {
    const errMsg = errorText(e);
    // 失败时保留旧缓存不清空，只更新错误提示
    glossaryRemoteCache[url] = {
      text: prev && prev.text ? prev.text : '',
      updatedAt: prev && prev.updatedAt ? prev.updatedAt : 0,
      count: prev && prev.count ? prev.count : 0,
      error: errMsg
    };
    await saveGlossaryCache();
    return {
      ok: false,
      url,
      originalUrl: norm.originalUrl,
      converted: norm.converted,
      count: glossaryRemoteCache[url].count,
      updatedAt: glossaryRemoteCache[url].updatedAt,
      error: errMsg
    };
  }
}

// ---------------------------------------------------------------- 设置

async function getSettings() {
  await ensureLocalKey();
  if (settingsCache) return settingsCache;
  const got = await chrome.storage.local.get(SETTINGS_KEY);
  const stored = got[SETTINGS_KEY];
  settingsCache = mergeSettings(stored);
  // 没存过译文语言时，跟着系统语言走：中文→中文、法语→法语、英语→英语
  if (!stored || !stored.target) {
    try { settingsCache.target = targetForSystemLang(chrome.i18n.getUILanguage()); } catch { /* 忽略 */ }
  }
  return settingsCache;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[SETTINGS_KEY]) {
    settingsCache = mergeSettings(changes[SETTINGS_KEY].newValue);
  }
});

async function saveSettings(patch) {
  const cur = await getSettings();
  const p = patch || {};
  let mergedInput = { ...cur, ...p };
  if ('activeLlmProfileId' in p && !('activeLlmId' in p)) {
    mergedInput.activeLlmId = p.activeLlmProfileId;
  } else if ('activeLlmId' in p && !('activeLlmProfileId' in p)) {
    mergedInput.activeLlmProfileId = p.activeLlmId;
  }

  // 兼容旧版通过 settings:set 传 patch.llm（不含 llmProfiles）的调用方，自动更新或创建激活 profile
  if (p.llm && typeof p.llm === 'object' && !Array.isArray(p.llmProfiles)) {
    const profiles = (cur.llmProfiles || []).map((x) => ({ ...x }));
    const activeIdx = profiles.findIndex((x) => x.id === cur.activeLlmId);
    const prev = activeIdx >= 0 ? profiles[activeIdx] : null;
    const nextBaseUrl = p.llm.baseUrl !== undefined
      ? String(p.llm.baseUrl || '').trim()
      : (prev ? prev.baseUrl : 'https://api.deepseek.com/v1');
    const nextModel = p.llm.model !== undefined
      ? String(p.llm.model || '').trim()
      : (prev ? prev.model : '');
    const nextJsonMode = p.llm.jsonMode !== undefined
      ? p.llm.jsonMode !== false
      : (prev ? prev.jsonMode : true);
    let nextKey;
    if ('apiKey' in p.llm) {
      nextKey = String(p.llm.apiKey || '').trim();
    } else if (p.llm.keys && typeof p.llm.keys === 'object') {
      const h = hostOf(nextBaseUrl);
      nextKey = h && typeof p.llm.keys[h] === 'string' ? p.llm.keys[h].trim() : '';
    } else {
      nextKey = prev && hostOf(prev.baseUrl) === hostOf(nextBaseUrl) ? prev.apiKey : '';
    }
    const updated = {
      id: prev ? prev.id : 'llm_legacy_1',
      label: detectProviderLabel(nextBaseUrl, nextModel),
      baseUrl: nextBaseUrl,
      apiKey: nextKey,
      model: nextModel,
      jsonMode: nextJsonMode
    };
    if (activeIdx >= 0) profiles[activeIdx] = updated;
    else profiles.push(updated);
    mergedInput = { ...mergedInput, llmProfiles: profiles, activeLlmId: updated.id, activeLlmProfileId: updated.id };
  }

  const next = mergeSettings(mergedInput);
  settingsCache = next;
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

// ---------------------------------------------------------------- 缓存

async function ensureCache() {
  if (cacheLoaded) return;
  const got = await chrome.storage.local.get(CACHE_KEY);
  cache = new Map(Object.entries(got[CACHE_KEY] || {}));
  cacheLoaded = true;
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveNow(); }, 2000);
}

async function saveNow() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = 0;
  }
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  try {
    await chrome.storage.local.set({ [CACHE_KEY]: Object.fromEntries(cache) });
  } catch {
    // 超配额就砍一半再来
    cache = new Map([...cache.entries()].slice(-Math.floor(CACHE_LIMIT / 2)));
    try {
      await chrome.storage.local.set({ [CACHE_KEY]: Object.fromEntries(cache) });
    } catch { /* 存不下就算了，内存里还有 */ }
  }
}

// ---------------------------------------------------------------- Token / 费用账本

async function ensureUsage() {
  if (usageLoaded) {
    usageState = normalizeUsage(usageState);
    return usageState;
  }
  const got = await chrome.storage.local.get(USAGE_KEY);
  usageState = normalizeUsage(got && got[USAGE_KEY]);
  usageLoaded = true;
  return usageState;
}

function scheduleUsageSave() {
  if (usageSaveTimer) return;
  usageSaveTimer = setTimeout(() => { saveUsageNow(); }, 1500);
}

async function saveUsageNow() {
  if (usageSaveTimer) {
    clearTimeout(usageSaveTimer);
    usageSaveTimer = 0;
  }
  try {
    await chrome.storage.local.set({ [USAGE_KEY]: normalizeUsage(usageState) });
  } catch { /* 忽略 */ }
}

async function bumpUsage(delta) {
  await ensureUsage();
  usageState = recordUsage(usageState, delta);
  scheduleUsageSave();
}

// ---------------------------------------------------------------- 限速闸门

function pace(provider) {
  const gap = GAP[provider] ?? 150;
  if (gap <= 0) return Promise.resolve();
  const run = gate.then(async () => {
    const wait = lastCallAt + gap - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCallAt = Date.now();
  });
  gate = run.catch(() => {});
  return run;
}

// ---------------------------------------------------------------- MyMemory 免费接口
// 免 Key，国内可直连；单次请求 500 字节上限，所以按字节切片、逐片翻译后拼回。

async function myMemoryOne(text, to, from = 'autodetect') {
  const url =
    'https://api.mymemory.translated.net/get?q=' +
    encodeURIComponent(text) +
    '&langpair=' +
    encodeURIComponent(from + '|' + to);

  for (let attempt = 0; attempt < 2; attempt++) {
    await pace('mymemory');
    const { res, data } = await fetchWithTimeout(url);

    // 429 多数是“请求太密”，先等一会儿重来一次；还不行就当成额度用完，交给兜底
    if (res.status === 429) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 1600));
        continue;
      }
      throw new QuotaError('MyMemory 限流了（429），今天的免费额度可能也见底了', 'mymemory');
    }
    if (!res.ok) throw new Error(describeHttpError(res.status, 'mymemory'));

    const status = Number(data && data.responseStatus);
    const details = String((data && data.responseDetails) || '');
    if (status !== 200) {
      if (status === 429 || /QUOTA|FREE TRANSLATIONS|TOO MANY/i.test(details)) {
        throw new QuotaError('MyMemory 今天的免费额度用完了（约 5000 词/天）', 'mymemory');
      }
      throw new Error('MyMemory 返回 ' + (status || '异常') + (details ? `：${details.slice(0, 80)}` : ''));
    }
    return decodeEntities((data.responseData && data.responseData.translatedText) || '');
  }
  throw new Error('MyMemory 请求失败');
}

async function myMemoryTranslate(parts, settings) {
  const to = (LANGS.find((l) => l.code === settings.target) || LANGS[0]).code;
  const fromLang = settings.source && settings.source !== 'auto' ? LANGS.find((l) => l.code === settings.source) : null;
  const from = fromLang ? fromLang.code : 'autodetect';
  const out = [];
  for (const part of parts) {
    const pieces = chunkByBytes(part, 450);
    let translated = '';
    for (const piece of pieces) {
      translated += await myMemoryOne(piece, to, from);
    }
    out.push(translated);
  }
  return out;
}

// ---------------------------------------------------------------- Google 免费接口

async function googleOne(text, to, from = 'auto') {
  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=' +
    encodeURIComponent(from) +
    '&tl=' +
    encodeURIComponent(to) +
    '&q=' +
    encodeURIComponent(text);
  const { res, data } = await fetchWithTimeout(url);
  if (res.status === 429) throw new QuotaError('Google 触发了限流（429）', 'google');
  if (!res.ok) throw new Error(describeHttpError(res.status, 'google'));
  if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error('Google 返回格式异常');
  return data[0].map((seg) => (seg && seg[0]) || '').join('');
}

async function googleTranslate(parts, settings) {
  const to = (LANGS.find((l) => l.code === settings.target) || LANGS[0]).google;
  const fromLang = settings.source && settings.source !== 'auto' ? LANGS.find((l) => l.code === settings.source) : null;
  const from = fromLang ? fromLang.google : 'auto';
  if (parts.length === 1) {
    await pace('google');
    return [await googleOne(parts[0], to, from)];
  }
  const clean = parts.map((t) => t.replace(/\s*\n\s*/g, ' ').trim());
  const joined = clean.join('\n');
  await pace('google');
  const { res, data } = await fetchWithTimeout(
    'https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=' + encodeURIComponent(from) + '&tl=' + encodeURIComponent(to),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams({ q: joined })
    }
  );
  if (!res.ok) {
    if (res.status === 429) throw new QuotaError('Google 触发了限流（429）', 'google');
    throw new Error(describeHttpError(res.status, 'google'));
  }
  const text = ((data && data[0]) || []).map((seg) => (seg && seg[0]) || '').join('');
  const lines = text.split('\n');
  if (lines.length === clean.length) return lines;
  // 行数对不上（Google 会自己合并句子）→ 退回逐条翻译
  const out = [];
  for (const t of clean) {
    await pace('google');
    out.push(await googleOne(t, to, from));
  }
  return out;
}

// ---------------------------------------------------------------- 大模型接口（OpenAI 兼容）

function chatUrl(baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  return /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
}

/** 各家「关掉深度思考」的参数名不一样，认不出来就不传（400 时会自动去掉重试并记住） */
function thinkingOffParams(baseUrl) {
  const h = hostOf(baseUrl);
  if (!h) return {};
  if (h.endsWith('deepseek.com') || h.endsWith('bigmodel.cn') || h.includes('xiaomimimo')) {
    return { thinking: { type: 'disabled' } };
  }
  if (h.includes('dashscope') || h.includes('qianwen') || h.includes('aliyuncs') || h.includes('siliconflow')) {
    return { enable_thinking: false };
  }
  return {};
}

const OPTIONAL_LLM_FIELDS = ['response_format', 'thinking', 'enable_thinking', 'reasoning_effort'];

async function callLlmChatWithProfile(messages, cfg, opts = {}) {
  if (!cfg || !cfg.baseUrl || !cfg.model) {
    throw new Error('请先在设置中添加大模型接口');
  }
  const isLocal = isLocalUrl(cfg.baseUrl);
  const apiKey = resolveApiKeyForProfile(cfg);
  if (!apiKey && !isLocal) {
    const host = hostOf(cfg.baseUrl);
    throw new Error(`这个接口（${host || '未填地址'}）还没填 API Key，去设置页补上`);
  }

  const modelKey = `${hostOf(cfg.baseUrl)}|${cfg.model}`;
  const blocked = unsupportedOptional.get(modelKey);

  const body = {
    model: cfg.model,
    temperature: 0,
    stream: false,
    messages
  };
  if (cfg.jsonMode && !(blocked && blocked.has('response_format'))) {
    body.response_format = { type: 'json_object' };
  }
  // 翻译用不上思考：开着会多几百毫秒、还多算输出 token
  if (!isLocal) {
    const extra = thinkingOffParams(cfg.baseUrl);
    for (const [k, v] of Object.entries(extra)) {
      if (!(blocked && blocked.has(k))) body[k] = v;
    }
  }

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : FETCH_TIMEOUT_MS;
  const send = async () => {
    await pace('llm');
    return fetchWithTimeout(chatUrl(cfg.baseUrl), { method: 'POST', headers, body: JSON.stringify(body) }, timeoutMs);
  };

  let { res, data, text: rawText } = await send();
  if (res.status === 400) {
    // 有些兼容实现不认 response_format / thinking 这类可选参数，去掉再试一次，成功就记住并落盘
    const strippedKeys = [];
    for (const k of OPTIONAL_LLM_FIELDS) {
      if (k in body) {
        delete body[k];
        strippedKeys.push(k);
      }
    }
    if (strippedKeys.length) {
      ({ res, data, text: rawText } = await send());
      if (res.ok) {
        const set = unsupportedOptional.get(modelKey) || new Set();
        for (const k of strippedKeys) set.add(k);
        unsupportedOptional.set(modelKey, set);
        await saveCaps();
      }
    }
  }
  if (!res.ok) {
    const err = new Error(describeHttpError(res.status, 'llm', rawText || ''));
    err.httpStatus = res.status;
    err.rawDetail = rawText || '';
    throw err;
  }

  const raw = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';

  // 记录 Token 与估算费用（优先用服务端返回的 usage，缺省时按字符粗估）
  const u = data && data.usage;
  const inputChars = messages.reduce((sum, m) => sum + String(m.content || '').length, 0);
  const promptTokens = u && Number.isFinite(Number(u.prompt_tokens)) ? Number(u.prompt_tokens) : Math.ceil(inputChars / 3);
  const completionTokens = u && Number.isFinite(Number(u.completion_tokens)) ? Number(u.completion_tokens) : Math.ceil(raw.length / 2);
  const costCny = estimateCostCny(cfg.model, cfg.baseUrl, promptTokens, completionTokens);
  await bumpUsage({ llmRequests: 1, promptTokens, completionTokens, costCny });

  return raw;
}

/** 优先使用首选模型；仅命中限流/余额不足/5xx/网络超时/模型不存在且配置了有效备用模型时，自动切到备用重试 1 次 */
async function callLlmChat(messages, settings, opts = {}) {
  await ensureLocalKey();
  await ensureCaps();
  const primary = getActiveLlm(settings);
  if (!primary || !primary.baseUrl || !primary.model) {
    throw new Error('请先在设置中添加大模型接口');
  }

  try {
    return await callLlmChatWithProfile(messages, primary, opts);
  } catch (primaryErr) {
    const fallbackCfg = !opts._noLlmFallback ? getFallbackLlm(settings) : null;
    const canFallback =
      fallbackCfg &&
      fallbackCfg.id !== primary.id &&
      isProfileReady(fallbackCfg) &&
      shouldFallbackLlmError(primaryErr);

    if (!canFallback) throw primaryErr;

    let raw = null;
    // 上一次同一批已经回退成功过：优先复用备用模型名下的缓存，别再重复调用（计费）备用接口
    if (typeof opts._fallbackRawLookup === 'function') {
      try {
        const cachedRaw = opts._fallbackRawLookup(fallbackCfg);
        if (typeof cachedRaw === 'string' && cachedRaw) raw = cachedRaw;
      } catch { /* 缓存查不了就走真实备用请求 */ }
    }
    if (raw == null) {
      raw = await callLlmChatWithProfile(messages, fallbackCfg, { ...opts, _noLlmFallback: true });
    }
    if (typeof opts.onLlmFallback === 'function') {
      const lang = bgUiLang();
      opts.onLlmFallback({
        fromId: primary.id,
        fromName: profileDisplayName(primary, settings.llmProfiles, lang),
        toId: fallbackCfg.id,
        toName: profileDisplayName(fallbackCfg, settings.llmProfiles, lang),
        reason: String((primaryErr && primaryErr.message) || '')
      });
    }
    return raw;
  }
}

async function llmTranslate(parts, settings, opts = {}) {
  const messages = buildMessages(parts, settings.target, {
    source: settings.source,
    tone: settings.tone,
    glossary: Array.isArray(opts.glossary) ? opts.glossary : settings.glossary,
    pageTitle: opts.pageTitle || ''
  });
  const fallbackLookup = (fallbackCfg) => {
    const fbSettings = { ...settings, activeLlmId: fallbackCfg.id, activeLlmProfileId: fallbackCfg.id };
    const cached = [];
    for (const part of parts) {
      const k = cacheKey(fbSettings, part, 'llm', opts.pageTitle || '', Array.isArray(opts.glossary) ? opts.glossary : null);
      if (!cache.has(k)) return null;
      cached.push(cache.get(k));
    }
    return JSON.stringify({ translations: cached });
  };
  const raw = await callLlmChat(messages, settings, { ...opts, _fallbackRawLookup: fallbackLookup });
  const arr = parseTranslationArray(raw, parts.length);
  if (!arr) {
    // 条数对不上时先拆半再试，别让一整批（甚至整页）陪葬
    if (parts.length > 1) {
      const mid = Math.ceil(parts.length / 2);
      const [left, right] = await Promise.all([
        llmTranslate(parts.slice(0, mid), settings, opts),
        llmTranslate(parts.slice(mid), settings, opts)
      ]);
      return [...left, ...right];
    }
    throw new Error('模型返回的条数/格式对不上，换个模型或关掉 JSON 模式试试');
  }
  return arr;
}

async function llmWordLookup(word, settings, opts = {}) {
  const messages = buildWordMessages(word, settings.target);
  const fallbackLookup = (fallbackCfg) => {
    const fbSettings = { ...settings, activeLlmId: fallbackCfg.id, activeLlmProfileId: fallbackCfg.id };
    const k = 'dict|' + cacheKey(fbSettings, String(word || '').trim().toLowerCase(), 'llm');
    return cache.has(k) ? cache.get(k) : null;
  };
  const raw = await callLlmChat(messages, settings, { ...opts, _fallbackRawLookup: fallbackLookup });
  return { raw, dict: parseWordResult(raw) };
}

// ---------------------------------------------------------------- 额度烧完之后切到大模型

class QuotaError extends Error {
  constructor(message, provider) {
    super(message);
    this.name = 'QuotaError';
    this.provider = provider;
  }
}

let quotaState = null;

/** 免费额度按天恢复，所以冷却到明天 00:05 */
function nextResetAt() {
  const d = new Date();
  d.setHours(24, 5, 0, 0);
  return d.getTime();
}

async function ensureQuota() {
  if (quotaState) return quotaState;
  const got = await chrome.storage.local.get('quota');
  quotaState = (got && got.quota) || {};
  return quotaState;
}

async function setCooldown(provider, reason) {
  await ensureQuota();
  quotaState[provider] = { until: nextResetAt(), at: Date.now(), reason: reason || '' };
  await chrome.storage.local.set({ quota: quotaState });
}

async function clearCooldown() {
  quotaState = {};
  await chrome.storage.local.set({ quota: {} });
}

function coolingDown(provider) {
  const q = quotaState && quotaState[provider];
  return !!(q && q.until > Date.now());
}

function llmReady(settings) {
  const cfg = getActiveLlm(settings);
  if (!cfg || !String(cfg.baseUrl || '').trim() || !String(cfg.model || '').trim()) return false;
  const local = isLocalUrl(cfg.baseUrl);
  const key = resolveApiKey(settings);
  return !!(key || local);
}

/** 这次请求实际该用哪个接口：主接口在冷却且大模型可用 → 用大模型 */
async function effectiveProvider(settings, forceProvider) {
  if (forceProvider === 'llm') return 'llm';
  if (settings.provider === 'llm') return 'llm';
  if (settings.autoFallback === false) return settings.provider;
  await ensureQuota();
  if (coolingDown(settings.provider) && llmReady(settings)) return 'llm';
  return settings.provider;
}

// ---------------------------------------------------------------- 并发池（仅用于 LLM）

async function mapConcurrent(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

// ---------------------------------------------------------------- 对外：翻译一批文本

async function callProvider(name, parts, settings, opts = {}) {
  if (name === 'llm') return llmTranslate(parts, settings, opts);
  if (name === 'google') return googleTranslate(parts, settings);
  return myMemoryTranslate(parts, settings);
}

async function applyCurrencyIfNeeded(out, settings) {
  if (settings.autoCurrency === false || !out.some((t) => t)) return;
  const r = await getRates();
  if (!r || !r.rates) return;
  for (let i = 0; i < out.length; i++) {
    if (out[i]) out[i] = convertCurrencies(out[i], r.rates, 'CNY');
  }
}

async function translate(texts, settings, opts = {}) {
  await ensureCache();
  await ensureQuota();
  await ensureUsage();

  const forceProvider = opts.forceProvider === 'llm' ? 'llm' : '';
  const bypassCache = !!opts.bypassCache;
  let provider = await effectiveProvider(settings, forceProvider);
  let fallback = null;
  let llmFallback = null;
  if (!forceProvider && provider !== settings.provider) {
    fallback = { from: settings.provider, to: provider, reason: '免费额度已用完' };
  }

  const out = new Array(texts.length).fill('');
  const skipped = new Array(texts.length).fill(false); // 已经是目标语言 / 没内容，主动跳过
  const pending = [];
  let cacheHits = 0;

  const pageTitle = String(opts.pageTitle || '').trim().slice(0, 80);
  const effectiveGlossary = provider === 'llm' || llmReady(settings)
    ? await getEffectiveGlossaryList(settings)
    : [];
  const callOpts = {
    ...opts,
    glossary: effectiveGlossary,
    onLlmFallback: (info) => {
      if (!llmFallback) llmFallback = info;
    }
  };

  texts.forEach((raw, i) => {
    const text = String(raw == null ? '' : raw);
    if (!text.trim() || looksTranslated(text, settings.target)) {
      skipped[i] = true;
      return;
    }
    const k = cacheKey(settings, text, provider, pageTitle, effectiveGlossary);
    if (!bypassCache && cache.has(k)) {
      out[i] = cache.get(k);
      cacheHits++;
      return;
    }
    pending.push({ i, text, k });
  });

  if (cacheHits > 0) {
    await bumpUsage({ cacheHits });
  }

  if (!pending.length) {
    // 全都命中缓存：也要走一遍金额换算，否则老缓存里的金额没有 ≈¥
    await applyCurrencyIfNeeded(out, settings);
    return { results: out, fallback: null, llmFallback: null, skipped, providerUsed: provider, llmReady: llmReady(settings) };
  }

  const isLLM = provider === 'llm';
  const budget = isLLM ? 1600 : 1400;
  const maxItems = provider === 'google' ? 8 : 20;

  const groups = [];
  let cur = [];
  let chars = 0;
  for (const p of pending) {
    if (cur.length && (chars + p.text.length > budget || cur.length >= maxItems)) {
      groups.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(p);
    chars += p.text.length;
  }
  if (cur.length) groups.push(cur);

  let translatedChars = 0;
  let groupReqs = 0;

  if (provider === 'llm' && groups.length > 1) {
    // 大模型支持并发，2~3 路并行提速整页翻译
    await mapConcurrent(groups, LLM_CONCURRENCY, async (group) => {
      const { parts, index } = flattenForRequest(group.map((p) => p.text), 1500);
      if (!parts.length) return;
      groupReqs++;
      let groupFb = null;
      const results = await llmTranslate(parts, settings, {
        ...callOpts,
        onLlmFallback: (info) => {
          groupFb = info;
          if (!llmFallback) llmFallback = info;
        }
      });
      const cacheSettings = groupFb
        ? { ...settings, activeLlmId: groupFb.toId, activeLlmProfileId: groupFb.toId }
        : settings;
      const joined = rejoinResults(results, index, group.length);
      group.forEach((p, j) => {
        const t = (joined[j] || '').trim();
        if (!t) return;
        out[p.i] = t;
        translatedChars += p.text.length;
        cache.set(cacheKey(cacheSettings, p.text, 'llm', pageTitle, effectiveGlossary), t);
      });
    });
  } else {
    for (const group of groups) {
      const { parts, index } = flattenForRequest(group.map((p) => p.text), provider === 'llm' ? 1500 : 1400);
      if (!parts.length) continue;
      groupReqs++;
      let results;
      let groupFb = null;
      const groupCallOpts = {
        ...callOpts,
        onLlmFallback: (info) => {
          groupFb = info;
          if (!llmFallback) llmFallback = info;
        }
      };
      try {
        results = await callProvider(provider, parts, settings, groupCallOpts);
      } catch (e) {
        // 免费额度烧完 → 记下冷却，立刻换大模型重试这一批，别让用户白等
        const canFallback =
          e && e.name === 'QuotaError' &&
          provider !== 'llm' &&
          settings.autoFallback !== false &&
          llmReady(settings);
        if (!canFallback) throw e;
        await setCooldown(provider, e.message);
        results = await callProvider('llm', parts, settings, groupCallOpts);
        fallback = { from: provider, to: 'llm', reason: e.message };
        provider = 'llm';
      }
      const cacheSettings = provider === 'llm' && groupFb
        ? { ...settings, activeLlmId: groupFb.toId, activeLlmProfileId: groupFb.toId }
        : settings;
      const joined = rejoinResults(results, index, group.length);
      group.forEach((p, j) => {
        const t = (joined[j] || '').trim();
        if (!t) return;
        out[p.i] = t;
        translatedChars += p.text.length;
        cache.set(cacheKey(cacheSettings, p.text, provider, pageTitle, effectiveGlossary), t);
      });
    }
  }

  if (groupReqs > 0 || translatedChars > 0) {
    await bumpUsage({ requests: groupReqs, chars: translatedChars });
  }
  scheduleSave();

  // 金额换算成人民币（缓存里存原文，换算只在出口做，换汇率不用清缓存）
  await applyCurrencyIfNeeded(out, settings);

  return { results: out, fallback, llmFallback, skipped, providerUsed: provider, llmReady: llmReady(settings) };
}

/** 单词词典查询（LLM 下返回音标/词性/释义/例句；免费接口回退到普通翻译） */
async function translateWord(word, settings, opts = {}) {
  await ensureCache();
  await ensureQuota();
  await ensureUsage();

  const clean = String(word || '').trim();
  if (!clean) return { ok: true, dict: null, text: '', skipped: true, providerUsed: settings.provider, llmReady: llmReady(settings) };

  const forceProvider = opts.forceProvider === 'llm' ? 'llm' : '';
  const provider = await effectiveProvider(settings, forceProvider);

  if (provider !== 'llm') {
    const r = await translate([clean], settings, opts);
    return {
      ok: true,
      dict: null,
      text: (r.results && r.results[0]) || '',
      skipped: !!(r.skipped && r.skipped[0]),
      fallback: r.fallback,
      providerUsed: r.providerUsed,
      llmReady: r.llmReady
    };
  }

  const dictKey = 'dict|' + cacheKey(settings, clean.toLowerCase(), 'llm');
  if (!opts.bypassCache && cache.has(dictKey)) {
    try {
      const cached = JSON.parse(cache.get(dictKey));
      await bumpUsage({ cacheHits: 1 });
      return { ok: true, dict: cached, text: '', fallback: null, providerUsed: 'llm', llmReady: true };
    } catch { /* 缓存坏了就重查 */ }
  }

  let llmFallback = null;
  const { raw, dict } = await llmWordLookup(clean, settings, {
    timeoutMs: opts.timeoutMs,
    onLlmFallback: (info) => { llmFallback = info; }
  });
  await bumpUsage({ requests: 1, chars: clean.length });
  if (dict) {
    const saveKey = llmFallback
      ? 'dict|' + cacheKey({ ...settings, activeLlmId: llmFallback.toId, activeLlmProfileId: llmFallback.toId }, clean.toLowerCase(), 'llm')
      : dictKey;
    cache.set(saveKey, JSON.stringify(dict));
    scheduleSave();
    return { ok: true, dict, text: '', fallback: null, llmFallback, providerUsed: 'llm', llmReady: true };
  }
  return { ok: true, dict: null, text: raw.trim(), fallback: null, llmFallback, providerUsed: 'llm', llmReady: true };
}

// ---------------------------------------------------------------- 汇率

let ratesCache = null;

function normalizeRateKeys(rates) {
  if (!rates || typeof rates !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(rates)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
      out[k.toUpperCase()] = v;
    }
  }
  return Object.keys(out).length ? out : null;
}

async function getRates() {
  const now = Date.now();
  if (ratesCache && now - ratesCache.at < RATES_TTL) return ratesCache;

  const readStored = async () => {
    const got = await chrome.storage.local.get(RATES_KEY);
    const s = got && got[RATES_KEY] ? got[RATES_KEY] : null;
    if (s && s.rates) s.rates = normalizeRateKeys(s.rates) || s.rates;
    return s;
  };

  const stored = ratesCache || (await readStored());
  if (stored && now - stored.at < RATES_TTL) {
    ratesCache = stored;
    return stored;
  }

  const sources = [
    async () => {
      const { data: d } = await fetchWithTimeout('https://open.er-api.com/v6/latest/CNY', { cache: 'no-store' }, 10000);
      const norm = d && d.result === 'success' ? normalizeRateKeys(d.rates) : null;
      if (norm) {
        return { at: now, source: 'open.er-api.com', date: d.time_last_update_utc || '', rates: norm };
      }
      return null;
    },
    async () => {
      const { data: d } = await fetchWithTimeout('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/cny.json', { cache: 'no-store' }, 10000);
      const norm = d && d.cny ? normalizeRateKeys(d.cny) : null;
      if (norm) {
        return { at: now, source: 'jsdelivr', date: d.date || '', rates: norm };
      }
      return null;
    }
  ];

  for (const fetchRates of sources) {
    try {
      const got = await fetchRates();
      if (got) {
        ratesCache = got;
        await chrome.storage.local.set({ [RATES_KEY]: ratesCache });
        return ratesCache;
      }
    } catch { /* 换下一个源 */ }
  }

  if (stored) {
    ratesCache = stored; // 过期也先用着，总比不换强
    return stored;
  }
  return null;
}

// ---------------------------------------------------------------- 消息处理

function errorText(e) {
  if (!e) return '翻译失败';
  const msg = String(e.message || e);
  if (/Failed to fetch|NetworkError|ERR_/i.test(msg)) {
    return '网络连不上（国内访问 Google 需要代理；也可以换 MyMemory 或大模型接口）';
  }
  return msg;
}

async function handle(msg) {
  switch (msg && msg.type) {
    case 'settings:get':
      return { ok: true, settings: await getSettings() };
    case 'settings:set': {
      const s = await saveSettings(msg.patch || {});
      return { ok: true, settings: s };
    }
    case 'translate': {
      const s = await getSettings();
      const texts = Array.isArray(msg.texts) ? msg.texts : [];
      // 允许调用方临时指定源/目标语言
      const source = msg.source && (msg.source === 'auto' || LANGS.some((l) => l.code === msg.source)) ? msg.source : s.source;
      const target = msg.target && LANGS.some((l) => l.code === msg.target) ? msg.target : s.target;
      const eff = source === s.source && target === s.target ? s : { ...s, source, target };
      const { results, fallback, llmFallback, skipped, providerUsed, llmReady: ready } = await translate(texts, eff, {
        forceProvider: msg.forceProvider,
        pageTitle: msg.pageTitle,
        bypassCache: msg.bypassCache,
        timeoutMs: msg.timeoutMs
      });
      return { ok: true, results, fallback, llmFallback, skipped, source, target, providerUsed, llmReady: ready };
    }
    case 'translate-word': {
      const s = await getSettings();
      const target = msg.target && LANGS.some((l) => l.code === msg.target) ? msg.target : s.target;
      const eff = target === s.target ? s : { ...s, target };
      return await translateWord(msg.word || '', eff, {
        forceProvider: msg.forceProvider,
        bypassCache: msg.bypassCache
      });
    }
    case 'quota:get': {
      const s = await getSettings();
      await ensureQuota();
      const q = quotaState[s.provider];
      return {
        ok: true,
        provider: s.provider,
        until: q && q.until > Date.now() ? q.until : 0,
        reason: (q && q.reason) || '',
        cooling: !!(q && q.until > Date.now()),
        llmReady: llmReady(s),
        autoFallback: s.autoFallback !== false
      };
    }
    case 'quota:clear': {
      await clearCooldown();
      return { ok: true };
    }
    case 'open-options': {
      chrome.runtime.openOptionsPage();
      return { ok: true };
    }
    case 'open-window': {
      return await openTranslatorWindow();
    }
    case 'rates:info': {
      const r = await getRates();
      return {
        ok: true,
        at: r ? r.at : 0,
        source: (r && r.source) || '',
        date: (r && r.date) || '',
        okRate: !!(r && r.rates)
      };
    }
    case 'stats': {
      const s = await getSettings();
      await ensureCache();
      await ensureUsage();
      return {
        ok: true,
        cached: cache.size,
        usage: normalizeUsage(usageState),
        llmReady: llmReady(s),
        hasLocalKey: !!localKey.key,
        localKeyHost: localKey.host
      };
    }
    case 'usage:reset': {
      usageState = normalizeUsage({});
      usageLoaded = true;
      await saveUsageNow();
      return { ok: true, usage: usageState };
    }
    case 'cache:clear': {
      cache = new Map();
      await saveNow();
      return { ok: true };
    }
    case 'glossary:cache': {
      await ensureGlossaryCache();
      return { ok: true, cache: glossaryCacheSummary() };
    }
    case 'glossary:fetch': {
      const list = Array.isArray(msg.urls) ? msg.urls : (msg.url ? [msg.url] : []);
      if (!list.length) return { ok: false, error: '未提供远程词库链接' };
      const results = [];
      for (const u of list) {
        results.push(await fetchOneRemoteGlossary(u, { timeoutMs: msg.timeoutMs, maxBytes: msg.maxBytes }));
      }
      const single = results.length === 1 ? results[0] : null;
      return {
        ok: results.every((r) => r.ok),
        results,
        url: single ? single.url : '',
        originalUrl: single ? single.originalUrl : '',
        converted: single ? !!single.converted : false,
        count: single ? single.count : results.reduce((s, r) => s + (r.count || 0), 0),
        updatedAt: single ? single.updatedAt : Date.now(),
        error: single && !single.ok ? single.error : '',
        cache: glossaryCacheSummary()
      };
    }
    case 'glossary:remove-cache': {
      await ensureGlossaryCache();
      const url = String(msg.url || '').trim();
      if (url && url in glossaryRemoteCache) {
        delete glossaryRemoteCache[url];
        await saveGlossaryCache();
      }
      return { ok: true, cache: glossaryCacheSummary() };
    }
    case 'test': {
      const s = await getSettings();
      const t0 = Date.now();
      const { results, fallback, llmFallback } = await translate(
        ['Hello there! This is a quick test of the translation engine.'],
        s,
        { bypassCache: true }
      );
      return { ok: true, ms: Date.now() - t0, sample: results[0] || '(空)', provider: s.provider, target: targetName(s.target), fallback, llmFallback };
    }
    default:
      return { ok: false, error: '未知消息' };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg)
    .then((r) => sendResponse(r))
    .catch((e) => sendResponse({ ok: false, error: errorText(e) }));
  return true;
});

// ---------------------------------------------------------------- 右键菜单 / 快捷键

function menuTitles() {
  let raw = '';
  try { raw = (chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || ''; } catch { /* 忽略 */ }
  if (/^fr/i.test(raw)) {
    return { sel: 'Whale Translate : traduire « %s »', page: 'Whale Translate : traduire / rétablir cette page' };
  }
  if (/^zh/i.test(raw) || !raw) {
    return { sel: '鲸译：翻译“%s”', page: '鲸译：翻译 / 还原此页' };
  }
  return { sel: 'Whale Translate: translate "%s"', page: 'Whale Translate: translate / restore page' };
}

chrome.runtime.onInstalled.addListener(() => {
  const titles = menuTitles();
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'translate-selection',
      title: titles.sel,
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: 'toggle-page-menu',
      title: titles.page,
      contexts: ['page']
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || !tab.id) return;
  if (info.menuItemId === 'translate-selection') {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'ui:translate-selection', text: info.selectionText || '' });
    } catch { /* 页面里没注入，忽略 */ }
    return;
  }
  if (info.menuItemId === 'toggle-page-menu') {
    const ok = await toggleTab(tab.id);
    if (!ok) flashBadge('!');
  }
});

/** 给标签页发指令；老页面没有内容脚本时现场注入一次再试 */
async function toggleTab(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'ui:toggle' });
    return true;
  } catch {
    try {
      await chrome.scripting.insertCSS({ target: { tabId }, files: ['src/content.css'] });
      await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content.js'] });
      await new Promise((r) => setTimeout(r, 180));
      await chrome.tabs.sendMessage(tabId, { type: 'ui:toggle' });
      return true;
    } catch {
      return false;
    }
  }
}

function flashBadge(text = '!') {
  try {
    chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
    chrome.action.setBadgeText({ text });
    setTimeout(() => chrome.action.setBadgeText({ text: '' }), 2000);
  } catch { /* 忽略 */ }
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-page' && command !== 'toggle-page-2') return;
  const t = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!t || !t.id) return;
  const ok = await toggleTab(t.id);
  // 打不开的页面（chrome://、商店页）给个红点提示，别让主人以为快捷键坏了
  if (!ok) flashBadge('!');
});
