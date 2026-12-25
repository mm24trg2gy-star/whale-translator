// lib.js —— 纯函数工具层。浏览器里被 background.js import，Node 里被单测 import。
// 这一层不碰 chrome.* / DOM，方便直接跑测试。

export const TR_STYLES = ['border', 'muted', 'underline', 'highlight'];
export const TONES = ['default', 'tech', 'academic', 'concise'];

export const DEFAULTS = {
  provider: 'mymemory', // mymemory | google | llm
  source: 'auto', // auto | LANGS[].code
  target: 'zh-CN',
  mode: 'bilingual', // bilingual | only
  trStyle: 'border', // border | muted | underline | highlight
  tone: 'default', // default | tech | academic | concise
  glossary: '',
  glossaryUrls: [], // 远程词库订阅 URL 列表（仅支持 http/https）
  auto: false,
  visibleOnly: true,
  selectionBubble: true,
  inputTranslate: true,
  autoFallback: true,
  autoCurrency: true,
  siteRules: {}, // { [hostname]: 'auto' | 'never' }
  siteModes: {}, // { [hostname]: 'bilingual' | 'only' }
  llmProfiles: [], // [{ id, label, baseUrl, apiKey, model, jsonMode }]
  activeLlmId: '',
  activeLlmProfileId: '',
  fallbackLlmProfileId: '',
  llm: {
    baseUrl: '',
    apiKey: '',
    keys: {},
    model: '',
    jsonMode: true
  }
};

export const LANGS = [
  { code: 'zh-CN', name: '简体中文 / Chinese', zh: '中文（简体）', en: 'Chinese (Simp.)', fr: 'Chinois (simp.)', native: 'Chinese', google: 'zh-CN' },
  { code: 'zh-TW', name: '繁體中文 / Traditional Chinese', zh: '中文（繁体）', en: 'Chinese (Trad.)', fr: 'Chinois (trad.)', native: 'Traditional Chinese', google: 'zh-TW' },
  { code: 'en', name: '英语 / English', zh: '英语', en: 'English', fr: 'Anglais', native: 'English', google: 'en' },
  { code: 'ja', name: '日语 / 日本語', zh: '日语', en: 'Japanese', fr: 'Japonais', native: '日本語', google: 'ja' },
  { code: 'ko', name: '韩语 / 한국어', zh: '韩语', en: 'Korean', fr: 'Coréen', native: '한국어', google: 'ko' },
  { code: 'ru', name: '俄语 / Русский', zh: '俄语', en: 'Russian', fr: 'Russe', native: 'Русский', google: 'ru' },
  { code: 'fr', name: '法语 / Français', zh: '法语', en: 'French', fr: 'Français', native: 'Français', google: 'fr' },
  { code: 'de', name: '德语 / Deutsch', zh: '德语', en: 'German', fr: 'Allemand', native: 'Deutsch', google: 'de' },
  { code: 'es', name: '西班牙语 / Español', zh: '西班牙语', en: 'Spanish', fr: 'Espagnol', native: 'Español', google: 'es' }
];

export const PROVIDERS = [
  { id: 'mymemory', name: 'MyMemory（免费）', nameEn: 'MyMemory (free)', nameFr: 'MyMemory (gratuit)', hint: '免 Key · 国内能直连 · 约 5000 词/天' },
  { id: 'google', name: 'Google 翻译（免费）', nameEn: 'Google Translate (free)', nameFr: 'Google Traduction (gratuit)', hint: '免 Key · 质量稳 · 国内需要代理' },
  { id: 'llm', name: '大模型 API（按量计费）', nameEn: 'LLM API (pay per use)', nameFr: 'API LLM (à l’usage)', hint: '译文最顺 · 按量计费，支持并发、术语表与译风' }
];

export function targetName(code) {
  return (LANGS.find((l) => l.code === code) || LANGS[0]).name;
}

export function langShortName(code, uiLanguage = 'zh') {
  if (code === 'auto') {
    if (uiLanguage === 'fr') return 'Détection auto';
    if (uiLanguage === 'en') return 'Auto-detect';
    return '自动检测语言';
  }
  const l = LANGS.find((x) => x.code === code) || LANGS[0];
  if (uiLanguage === 'fr') return l.fr || l.en || l.name;
  if (uiLanguage === 'en') return l.en || l.native || l.name;
  return l.zh || l.name;
}

export function providerMeta(id) {
  return PROVIDERS.find((p) => p.id === id) || PROVIDERS[0];
}

export function providerDisplayName(p, lang = 'zh') {
  if (!p) return '';
  if (lang === 'zh') return p.name;
  if (lang === 'fr' && p.nameFr) return p.nameFr;
  return p.nameEn || p.name;
}

/** 取 URL 的 host（用来按服务商区分接口与 Key） */
export function hostOf(url) {
  try {
    return new URL(String(url || '')).host.toLowerCase();
  } catch {
    return '';
  }
}

export function isLocalUrl(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(String(url || '').trim());
}

/**
 * 按接口地址自动识别服务商名称（不带具体版本号、不写死价格、不含绝对化标签）。
 */
export function detectProviderLabel(baseUrl, model = '', uiLanguage = 'zh') {
  const raw = String(baseUrl || '').trim();
  let hostname = '';
  try {
    hostname = new URL(raw).hostname.toLowerCase();
  } catch {
    hostname = '';
  }

  if (hostname) {
    if (hostname === 'api.deepseek.com' || hostname.endsWith('.deepseek.com') || hostname === 'deepseek.com') {
      return 'DeepSeek';
    }
    if (hostname === 'api.openai.com' || hostname.endsWith('.openai.com')) {
      return 'GPT';
    }
    if (hostname === 'generativelanguage.googleapis.com' || hostname.endsWith('.googleapis.com')) {
      return 'Gemini';
    }
    if (hostname.includes('dashscope') || hostname.includes('qianwen') || hostname.endsWith('aliyuncs.com')) {
      return uiLanguage === 'zh' ? '通义千问' : 'Qwen';
    }
    if (hostname.endsWith('bigmodel.cn')) {
      return uiLanguage === 'zh' ? '智谱 GLM' : 'Zhipu GLM';
    }
    if (hostname.endsWith('siliconflow.cn') || hostname.endsWith('siliconflow.com')) {
      return uiLanguage === 'zh' ? '硅基流动' : 'SiliconFlow';
    }
    if (hostname.includes('xiaomimimo')) {
      return uiLanguage === 'zh' ? '小米 MiMo' : 'Xiaomi MiMo';
    }
    if (hostname.endsWith('anthropic.com')) {
      return 'Claude';
    }
    if (hostname.endsWith('moonshot.cn') || hostname.endsWith('moonshot.ai')) {
      return 'Kimi';
    }
    if (hostname.endsWith('openrouter.ai')) {
      return 'OpenRouter';
    }
    if (hostname.endsWith('groq.com')) {
      return 'Groq';
    }
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '0.0.0.0') {
      if (uiLanguage === 'fr') return 'Modèle local';
      if (uiLanguage === 'en') return 'Local model';
      return '本地模型';
    }
    // 未命中常见域名的中转站/自建服务：去掉常见前缀（api./llm./v1.）保留主域
    const stripped = hostname.replace(/^(?:api|llm|openai|v1)\./i, '');
    return stripped || hostname;
  }

  const m = String(model || '').trim();
  if (m) return m;
  if (uiLanguage === 'fr') return 'Modèle personnalisé';
  if (uiLanguage === 'en') return 'Custom LLM';
  return '自定义模型';
}

/** 列表/下拉展示名：同服务商存在多个配置时自动补模型名消歧 */
export function profileDisplayName(profile, allProfiles = [], uiLanguage = 'zh') {
  if (!profile) {
    if (uiLanguage === 'fr') return 'Aucun';
    if (uiLanguage === 'en') return 'None';
    return '无';
  }
  const baseOf = (p) => (String(p.label || '').trim() || detectProviderLabel(p.baseUrl, p.model, uiLanguage));
  const base = baseOf(profile);
  const list = Array.isArray(allProfiles) ? allProfiles : [];
  const sameBase = list.filter((p) => p && baseOf(p) === base);
  if (sameBase.length <= 1) return base;

  const model = String(profile.model || '').trim();
  const withModel = model && !base.toLowerCase().includes(model.toLowerCase()) ? `${base} · ${model}` : base;
  const sameFull = sameBase.filter((p) => {
    const pm = String(p.model || '').trim();
    const candidate = pm && !base.toLowerCase().includes(pm.toLowerCase()) ? `${base} · ${pm}` : base;
    return candidate === withModel;
  });
  if (sameFull.length <= 1) return withModel;
  const idx = sameFull.findIndex((p) => p.id === profile.id);
  return `${withModel} #${(idx >= 0 ? idx : 0) + 1}`;
}

export function createProfileId() {
  return 'llm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
}

/** 归一化站点域名（可传完整 URL 或纯域名） */
export function normalizeHost(input) {
  const s = String(input || '').trim().toLowerCase();
  if (!s) return '';
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      const u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.hostname.replace(/\.+$/, '');
    }
  } catch {
    return '';
  }
  const clean = s.split('/')[0].split(':')[0].replace(/\.+$/, '');
  if (!clean || !/^[a-z0-9.-]+$/.test(clean)) return '';
  return clean;
}

export function getSiteRule(settings, host) {
  const h = normalizeHost(host);
  if (!h || !settings || !settings.siteRules) return '';
  const r = settings.siteRules[h];
  return r === 'auto' || r === 'never' ? r : '';
}

export function setSiteRule(settings, host, rule) {
  const h = normalizeHost(host);
  const rules = { ...((settings && settings.siteRules) || {}) };
  if (!h) return rules;
  if (rule === 'auto' || rule === 'never') rules[h] = rule;
  else delete rules[h];
  return rules;
}

export function getSiteMode(settings, host) {
  const h = normalizeHost(host);
  if (!h || !settings || !settings.siteModes) return '';
  const m = settings.siteModes[h];
  return m === 'bilingual' || m === 'only' ? m : '';
}

/** 当前站点是否应该打开即自动翻译（站点规则优先于全局 auto 开关） */
export function shouldAutoTranslate(settings, host) {
  const rule = getSiteRule(settings, host);
  if (rule === 'never') return false;
  if (rule === 'auto') return true;
  return !!(settings && settings.auto);
}

/**
 * 系统语言 → 默认译入语言。
 * 中文环境译成中文，法语环境译成法语……不认识的语言按英文算。
 */
export function targetForSystemLang(tag) {
  const s = String(tag || '').toLowerCase();
  if (s.startsWith('zh')) return /tw|hk|hant/.test(s) ? 'zh-TW' : 'zh-CN';
  const base = s.split(/[-_]/)[0];
  return ['en', 'ja', 'ko', 'ru', 'fr', 'de', 'es'].includes(base) ? base : 'en';
}

/** 取当前生效的首选大模型配置（来自 activeLlmId / activeLlmProfileId 对应的 llmProfiles 项；无配置时返回 null） */
export function getActiveLlm(settings) {
  if (!settings || !Array.isArray(settings.llmProfiles) || !settings.llmProfiles.length) return null;
  const activeId = String(settings.activeLlmProfileId || settings.activeLlmId || '').trim();
  if (activeId) {
    const found = settings.llmProfiles.find((p) => p && p.id === activeId);
    if (found) return found;
  }
  return settings.llmProfiles[0] || null;
}

/** 取当前配置的备用大模型（必须存在于 llmProfiles 且与首选模型不同；否则返回 null） */
export function getFallbackLlm(settings) {
  if (!settings || !Array.isArray(settings.llmProfiles) || settings.llmProfiles.length < 2) return null;
  const primary = getActiveLlm(settings);
  const primaryId = primary ? primary.id : '';
  const fbId = String(settings.fallbackLlmProfileId || '').trim();
  if (!fbId || fbId === primaryId) return null;
  return settings.llmProfiles.find((p) => p && p.id === fbId) || null;
}

/** 获取可选作备用模型的列表（自动排除当前首选模型） */
export function getFallbackCandidates(settings) {
  if (!settings || !Array.isArray(settings.llmProfiles)) return [];
  const primary = getActiveLlm(settings);
  const primaryId = primary ? primary.id : '';
  return settings.llmProfiles.filter((p) => p && p.id !== primaryId);
}

/** 删除指定模型配置：若删掉的是首选则顺延，若删掉的是当前备用（或新首选撞上原备用）则自动清空 fallbackLlmProfileId */
export function deleteLlmProfile(settings, profileId) {
  const cur = mergeSettings(settings);
  const targetId = String(profileId || '').trim();
  if (!targetId) return cur;
  const nextProfiles = (cur.llmProfiles || []).filter((p) => p.id !== targetId);
  const nextPrimary = cur.activeLlmId === targetId
    ? (nextProfiles.length ? nextProfiles[0].id : '')
    : cur.activeLlmId;
  const nextFallback =
    !cur.fallbackLlmProfileId ||
    cur.fallbackLlmProfileId === targetId ||
    cur.fallbackLlmProfileId === nextPrimary
      ? ''
      : cur.fallbackLlmProfileId;
  return mergeSettings({
    ...cur,
    llmProfiles: nextProfiles,
    activeLlmId: nextPrimary,
    activeLlmProfileId: nextPrimary,
    fallbackLlmProfileId: nextFallback
  });
}

/**
 * 判断大模型错误是否应触发「首选 → 备用」单次自动回退：
 * 仅命中以下 5 类：限流（429）、余额/额度不足、服务端错误（5xx）、网络/超时错误、模型不存在（如 400/1211）。
 * 401 无效 Key、一般参数/格式错误等不触发回退，保持原报错提示不变。
 */
export function shouldFallbackLlmError(err) {
  if (!err) return false;
  const status = Number(err.httpStatus || err.status || 0);
  const name = String(err.name || '');
  const detail = `${err.rawDetail || ''} ${err.message || ''}`;

  // 1. 限流（429）
  if (status === 429 || /\b429\b|rate[ _-]?limit|too many requests|请求太频繁|限流/i.test(detail)) {
    return true;
  }

  // 2. 服务端错误（5xx）
  if (status >= 500 && status <= 599) {
    return true;
  }

  // 3. 网络 / 超时错误
  if (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    /超时|timeout|timed out|Failed to fetch|NetworkError|fetch failed|socket hang up|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ERR_|网络连不上/i.test(detail)
  ) {
    return true;
  }

  // 4. 余额 / 额度不足（含 HTTP 402、智谱 1113、DeepSeek Insufficient Balance、OpenAI insufficient_quota、通义 Arrearage）
  if (
    status === 402 ||
    /\b1113\b|insufficient[_ ]?(?:balance|quota|funds|credit)|quota[_ ]?exceeded|exceeded your current quota|arrearage|overdue|billing|balance.*(?:low|not enough|zero)|余额不足|欠费|额度不足|额度用完|配额不足/i.test(detail)
  ) {
    return true;
  }

  // 5. 模型不存在（如智谱 400/1211、OpenAI model_not_found、DeepSeek Model Not Exist）
  if (
    (status === 0 || status === 400 || status === 404) &&
    /\b1211\b|model[_ ]?not[_ ]?(?:found|exist)|does not exist|no such model|invalid[_ ]?model|unknown model|unsupported model|模型不存在|找不到模型|不支持该模型/i.test(detail)
  ) {
    return true;
  }

  return false;
}

/** 当前接口对应的 Key：优先读当前生效 profile 的 apiKey，兼容旧结构按 host 取值 */
export function getKeyFor(settings) {
  const active = getActiveLlm(settings);
  if (active) return String(active.apiKey || '').trim();
  const llm = (settings && settings.llm) || {};
  const host = hostOf(llm.baseUrl);
  if (!host || !llm.keys || typeof llm.keys !== 'object') return '';
  const key = llm.keys[host];
  return typeof key === 'string' ? key.trim() : '';
}

/** 旧兼容辅助：把 Key 写进当前接口对应的槽位 */
export function setKeyFor(llm, key) {
  const host = hostOf(llm && llm.baseUrl);
  const keys = { ...((llm && llm.keys) || {}) };
  if (!host) return { ...llm, keys };
  if (String(key || '').trim()) keys[host] = String(key).trim();
  else delete keys[host];
  return { ...llm, keys };
}

function sanitizeSiteMap(raw, allowed) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const h = normalizeHost(k);
    if (h && allowed.includes(v)) out[h] = v;
  }
  return out;
}

function normalizeProfile(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const baseUrl = String(raw.baseUrl || '').trim();
  const model = String(raw.model || '').trim();
  const apiKey = String(raw.apiKey || '').trim();
  if (!baseUrl && !model) return null;
  const id = String(raw.id || '').trim() || `llm_m_${idx + 1}`;
  const label = String(raw.label || '').trim() || detectProviderLabel(baseUrl, model);
  return {
    id,
    label,
    baseUrl,
    apiKey,
    model,
    jsonMode: raw.jsonMode !== false
  };
}

/** 从旧版单配置 settings.llm 自动迁移生成 llmProfiles（老用户升级不丢配置、不丢 Key） */
function migrateLegacyLlm(rawLlm) {
  if (!rawLlm || typeof rawLlm !== 'object') return [];
  const baseUrl = String(rawLlm.baseUrl || '').trim();
  const model = String(rawLlm.model || '').trim();
  const singleKey = String(rawLlm.apiKey || '').trim();
  const keysMap = rawLlm.keys && typeof rawLlm.keys === 'object' ? rawLlm.keys : {};
  const hasAnyKeys = Object.values(keysMap).some((v) => typeof v === 'string' && v.trim());

  if (!baseUrl && !model && !singleKey && !hasAnyKeys) return [];

  const effBaseUrl = baseUrl || 'https://api.deepseek.com/v1';
  const effHost = hostOf(effBaseUrl);
  const activeKey = singleKey || (effHost && typeof keysMap[effHost] === 'string' ? keysMap[effHost].trim() : '');
  const profiles = [];
  const seenIds = new Set();

  const main = normalizeProfile({
    id: 'llm_migrated_1',
    label: detectProviderLabel(effBaseUrl, model),
    baseUrl: effBaseUrl,
    apiKey: activeKey,
    model,
    jsonMode: rawLlm.jsonMode !== false
  }, 0);
  if (main) {
    profiles.push(main);
    seenIds.add(main.id);
  }

  // 如果旧版 llm.keys 里还存了其他服务商的 Key，一并迁移保留，绝不丢失
  let extraIdx = 2;
  for (const [host, key] of Object.entries(keysMap)) {
    const cleanHost = String(host || '').trim().toLowerCase();
    const cleanKey = typeof key === 'string' ? key.trim() : '';
    if (!cleanHost || !cleanKey || cleanHost === effHost) continue;
    const guessedUrl = `https://${cleanHost}/v1`;
    let id = `llm_migrated_${extraIdx++}`;
    while (seenIds.has(id)) id += '_x';
    seenIds.add(id);
    const extra = normalizeProfile({
      id,
      label: detectProviderLabel(guessedUrl, ''),
      baseUrl: guessedUrl,
      apiKey: cleanKey,
      model: '',
      jsonMode: true
    }, extraIdx);
    if (extra) profiles.push(extra);
  }
  return profiles;
}

/** 把当前生效 profile 同步镜像到 settings.llm（供旧代码/外部检查平滑读取） */
function buildLlmMirror(profiles, activeId, rawLlm) {
  const active = (activeId && profiles.find((p) => p.id === activeId)) || profiles[0] || null;
  const keys = {};
  for (const p of profiles) {
    const h = hostOf(p.baseUrl);
    if (h && p.apiKey) keys[h] = p.apiKey;
  }
  if (!active) {
    // 兼容仅传入空壳 llm 对象的情况
    const baseUrl = rawLlm && typeof rawLlm.baseUrl === 'string' ? rawLlm.baseUrl.trim() : '';
    const model = rawLlm && typeof rawLlm.model === 'string' ? rawLlm.model.trim() : '';
    return { baseUrl, apiKey: '', keys, model, jsonMode: rawLlm ? rawLlm.jsonMode !== false : true };
  }
  return {
    baseUrl: active.baseUrl,
    apiKey: '',
    keys,
    model: active.model,
    jsonMode: active.jsonMode !== false
  };
}

/** 把存储里读出来的（可能残缺、可能多字段、可能是旧版单配置）设置补全成完整结构 */
export function mergeSettings(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const rawLlm = s.llm && typeof s.llm === 'object' ? s.llm : null;
  const merged = {
    ...DEFAULTS,
    ...s
  };
  if (!PROVIDERS.some((p) => p.id === merged.provider)) merged.provider = DEFAULTS.provider;
  if (merged.source !== 'auto' && !LANGS.some((l) => l.code === merged.source)) merged.source = 'auto';
  if (!LANGS.some((l) => l.code === merged.target)) merged.target = DEFAULTS.target;
  if (merged.mode !== 'only') merged.mode = 'bilingual';
  if (!TR_STYLES.includes(merged.trStyle)) merged.trStyle = DEFAULTS.trStyle;
  if (!TONES.includes(merged.tone)) merged.tone = DEFAULTS.tone;
  merged.glossary = typeof merged.glossary === 'string' ? merged.glossary.slice(0, 100000) : '';
  merged.glossaryUrls = sanitizeGlossaryUrls(merged.glossaryUrls);
  merged.auto = !!merged.auto;
  merged.visibleOnly = merged.visibleOnly !== false;
  merged.selectionBubble = merged.selectionBubble !== false;
  merged.inputTranslate = merged.inputTranslate !== false;
  merged.autoFallback = merged.autoFallback !== false;
  merged.autoCurrency = merged.autoCurrency !== false;
  merged.siteRules = sanitizeSiteMap(merged.siteRules, ['auto', 'never']);
  merged.siteModes = sanitizeSiteMap(merged.siteModes, ['bilingual', 'only']);

  // llmProfiles：有数组就按新结构归一化；没有数组但有旧版 llm 时自动无痛迁移
  let profiles = [];
  if (Array.isArray(s.llmProfiles)) {
    const seen = new Set();
    s.llmProfiles.forEach((item, idx) => {
      const p = normalizeProfile(item, idx);
      if (!p) return;
      while (seen.has(p.id)) p.id += '_' + idx;
      seen.add(p.id);
      profiles.push(p);
    });
  } else if (rawLlm) {
    profiles = migrateLegacyLlm(rawLlm);
  }

  merged.llmProfiles = profiles;
  const a1 = typeof s.activeLlmId === 'string' ? s.activeLlmId.trim() : '';
  const a2 = typeof s.activeLlmProfileId === 'string' ? s.activeLlmProfileId.trim() : '';
  let wantedId = '';
  if (a1 && a2 && a1 !== a2) {
    // 兼容调用方展开旧设置后只改了其中一个字段的场景：优先采用与旧 llm 镜像不同的那个新值
    const p1 = profiles.find((p) => p.id === a1);
    const p2 = profiles.find((p) => p.id === a2);
    const matchesMirror = (p) => !!(p && rawLlm && p.baseUrl === rawLlm.baseUrl && p.model === rawLlm.model);
    if (matchesMirror(p2) && !matchesMirror(p1)) wantedId = a1;
    else if (matchesMirror(p1) && !matchesMirror(p2)) wantedId = a2;
    else wantedId = p2 ? a2 : a1;
  } else {
    wantedId = a2 || a1;
  }

  if (wantedId && profiles.some((p) => p.id === wantedId)) {
    merged.activeLlmId = wantedId;
  } else {
    merged.activeLlmId = profiles.length ? profiles[0].id : '';
  }
  merged.activeLlmProfileId = merged.activeLlmId;

  const wantedFallback = typeof s.fallbackLlmProfileId === 'string' ? s.fallbackLlmProfileId.trim() : '';
  if (wantedFallback && wantedFallback !== merged.activeLlmId && profiles.some((p) => p.id === wantedFallback)) {
    merged.fallbackLlmProfileId = wantedFallback;
  } else {
    merged.fallbackLlmProfileId = '';
  }

  merged.llm = buildLlmMirror(merged.llmProfiles, merged.activeLlmId, rawLlm);
  return merged;
}

/** 轻量哈希，用于把命中的术语表与页面标题摘要拼进缓存键 */
function shortHash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * 缓存键：按实际引擎 + 目标语言隔离；大模型额外区分 host / model / 译风 / 命中术语 / 页面标题语境，
 * 与 buildMessages 提示词输入严格对齐，换模型、改译风或换语境时不会误命中老译文。
 */
export function cacheKey(settings, text, effectiveProvider, pageTitle = '', effectiveGlossary = null) {
  const prov = effectiveProvider || (settings && settings.provider) || 'mymemory';
  const source = (settings && settings.source && settings.source !== 'auto') ? settings.source : '';
  const target = (settings && settings.target) || 'zh-CN';
  const langPair = source ? `${source}>${target}` : target;
  if (prov === 'llm') {
    const active = getActiveLlm(settings) || (settings && settings.llm) || {};
    const host = hostOf(active.baseUrl) || 'llm';
    const model = String(active.model || '').trim();
    const tone = (settings && settings.tone) || 'default';
    const gList = Array.isArray(effectiveGlossary) ? effectiveGlossary : parseGlossary(settings && settings.glossary);
    const matched = matchGlossary([text], gList);
    const gTag = matched.length ? shortHash(matched.map((m) => `${m.src}=${m.dst}`).join('\n')) : '';
    const title = String(pageTitle || '').trim().slice(0, 80);
    const tTag = title ? 't' + shortHash(title) : '';
    const extra = [host, model, tone !== 'default' ? tone : '', gTag, tTag].filter(Boolean).join(':');
    return `llm(${extra})|${langPair}|${text}`;
  }
  return `${prov}|${langPair}|${text}`;
}

/** 导入用的白名单：只认这些字段，别的一概不落库 */
const IMPORTABLE_KEYS = [
  'provider', 'source', 'target', 'mode', 'trStyle', 'tone', 'glossary', 'glossaryUrls',
  'auto', 'visibleOnly', 'selectionBubble', 'inputTranslate',
  'autoFallback', 'autoCurrency', 'siteRules', 'siteModes',
  'llmProfiles', 'activeLlmId', 'activeLlmProfileId', 'fallbackLlmProfileId'
];
const IMPORTABLE_LLM_KEYS = ['baseUrl', 'apiKey', 'keys', 'model', 'jsonMode'];

/**
 * 把用户导入的 JSON 变成一份干净的设置。
 * 兼容三种格式：{ settings: {...} }、裸设置对象、以及旧版单配置 llm 格式（自动迁移为 llmProfiles）。
 */
export function sanitizeImported(raw) {
  let src = {};
  if (raw && typeof raw === 'object') {
    src = raw.settings && typeof raw.settings === 'object' ? raw.settings : raw;
  }
  const picked = {};
  for (const k of IMPORTABLE_KEYS) {
    if (src[k] !== undefined) picked[k] = src[k];
  }
  if (src.llm && typeof src.llm === 'object') {
    picked.llm = {};
    for (const k of IMPORTABLE_LLM_KEYS) {
      if (src.llm[k] !== undefined) picked.llm[k] = src.llm[k];
    }
  }
  return mergeSettings(picked);
}

/**
 * 导入脱敏文件（apiKey 为空）时，按 id → baseUrl+model → host 尽可能保留本机已有 Key，不把原 Key 清零。
 */
export function preserveLocalKeysOnImport(importedSettings, existingSettings) {
  const existing = Array.isArray(existingSettings && existingSettings.llmProfiles)
    ? existingSettings.llmProfiles
    : [];
  if (!existing.length || !Array.isArray(importedSettings && importedSettings.llmProfiles)) {
    return { settings: importedSettings, keptCount: 0 };
  }
  let keptCount = 0;
  const normUrl = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();

  const mergedProfiles = importedSettings.llmProfiles.map((p) => {
    if (p.apiKey) return p;
    const byId = existing.find((e) => e.id === p.id && e.apiKey);
    const byUrlModel = !byId && existing.find((e) => normUrl(e.baseUrl) === normUrl(p.baseUrl) && e.model === p.model && e.apiKey);
    const pHost = hostOf(p.baseUrl);
    const byHost = !byId && !byUrlModel && pHost && existing.find((e) => hostOf(e.baseUrl) === pHost && e.apiKey);
    const match = byId || byUrlModel || byHost;
    if (match) {
      keptCount++;
      return { ...p, apiKey: match.apiKey };
    }
    return p;
  });

  if (!keptCount) return { settings: importedSettings, keptCount: 0 };
  return {
    settings: mergeSettings({ ...importedSettings, llmProfiles: mergedProfiles }),
    keptCount
  };
}

/** 导出用的载荷（includeKeys=false 时脱敏移除 llmProfiles 每一项的 apiKey，便于安全分享） */
export function buildExportPayload(settings, now = new Date(), opts = {}) {
  const includeKeys = opts.includeKeys !== false;
  const profiles = Array.isArray(settings && settings.llmProfiles) ? settings.llmProfiles : [];
  const outProfiles = includeKeys ? profiles.map((p) => ({ ...p })) : profiles.map((p) => ({ ...p, apiKey: '' }));
  const outSettings = includeKeys
    ? { ...settings, llmProfiles: outProfiles }
    : {
        ...settings,
        llmProfiles: outProfiles,
        llm: { ...((settings && settings.llm) || {}), apiKey: '', keys: {} }
      };
  return {
    app: 'whale-translator',
    format: 2,
    includesKeys: includeKeys,
    exportedAt: now.toISOString(),
    note: includeKeys
      ? '这个文件里含 API Key，别发给别人'
      : '已脱敏导出（不含 API Key），可放心分享给朋友',
    settings: outSettings
  };
}

// ---------------------------------------------------------------- 语言判断

const LETTER_RE = /[A-Za-z\u00c0-\u024f\u0400-\u04ff\u3040-\u30ff\uac00-\ud7af\u4e00-\u9fff]/;
const CJK_RE = /[\u4e00-\u9fff]/g;
const LATIN_RE = /[A-Za-z\u00c0-\u024f]/g;
const KANA_RE = /[\u3040-\u30ff]/g;
const HANGUL_RE = /[\uac00-\ud7af]/g;
const CYRILLIC_RE = /[\u0400-\u04ff]/g;
const FR_MARK_RE = /[àâçéèêëîïôùûüÿœæÀÂÇÉÈÊËÎÏÔÙÛÜŸŒÆ]/g;
const DE_MARK_RE = /[äöüßÄÖÜ]/g;
const ES_MARK_RE = /[áéíóúüñ¿¡ÁÉÍÓÚÜÑ]/g;

const FR_STOP_RE = /\b(le|la|les|des|une|est|dans|pour|avec|sur|pas|plus|vous|nous|sont|cette|aux|qui|que|mais)\b/gi;
const DE_STOP_RE = /\b(der|die|das|und|ist|nicht|mit|auf|für|von|ein|eine|sich|den|dem|des|auch|werden|sind)\b/gi;
const ES_STOP_RE = /\b(el|la|los|las|una|que|para|con|por|del|como|pero|más|este|esta|son|está|desde|sobre)\b/gi;

const countOf = (s, re) => (s.match(re) || []).length;

/**
 * 判断这段文本是否「已经是目标语言 / 根本不需要翻译」。
 * 目的只有一个：别把已经是目标语言的段落再翻一遍浪费额度。
 */
export function looksTranslated(text, target) {
  const s = String(text || '').trim();
  if (!s) return true;
  if (!LETTER_RE.test(s)) return true; // 纯数字、符号、emoji

  const cjk = countOf(s, CJK_RE);
  const kana = countOf(s, KANA_RE);
  const hangul = countOf(s, HANGUL_RE);
  const cyrillic = countOf(s, CYRILLIC_RE);
  const latin = countOf(s, LATIN_RE);

  if (target === 'zh-CN' || target === 'zh-TW') {
    if (hangul > 0) return false;
    // 日文里汉字常常比假名多（如「東京大学人工知能研究所の発表」），只要有假名就不当成中文
    if (kana >= 2 || (kana >= 1 && cjk <= 30)) return false;
    return cjk >= 2 && cjk * 2 >= latin && cjk >= cyrillic * 2;
  }
  if (target === 'ja') {
    return kana >= 2 && kana + cjk >= latin * 2 && hangul === 0;
  }
  if (target === 'ko') {
    return hangul >= 2 && hangul * 2 >= latin && hangul >= cjk;
  }
  if (target === 'ru') {
    return cyrillic >= 3 && cyrillic >= latin * 2;
  }
  if (target === 'en') {
    if (cjk > 0 || kana > 0 || hangul > 0 || cyrillic > 0) {
      return latin >= 4 && latin >= (cjk + kana + hangul + cyrillic) * 3;
    }
    // 含有明显法/德/西重音符号时不误判为英文
    const nonEnMarks = countOf(s, FR_MARK_RE) + countOf(s, DE_MARK_RE) + countOf(s, ES_MARK_RE);
    if (nonEnMarks >= 2) return false;
    return latin >= 4;
  }
  if (target === 'fr') {
    if (latin < 6 || latin < (cjk + kana + hangul + cyrillic) * 3) return false;
    const marks = countOf(s, FR_MARK_RE);
    const stops = countOf(s, FR_STOP_RE);
    return (marks >= 1 && stops >= 1) || stops >= 3;
  }
  if (target === 'de') {
    if (latin < 6 || latin < (cjk + kana + hangul + cyrillic) * 3) return false;
    const marks = countOf(s, DE_MARK_RE);
    const stops = countOf(s, DE_STOP_RE);
    return (marks >= 1 && stops >= 1) || stops >= 3;
  }
  if (target === 'es') {
    if (latin < 6 || latin < (cjk + kana + hangul + cyrillic) * 3) return false;
    const marks = countOf(s, ES_MARK_RE);
    const stops = countOf(s, ES_STOP_RE);
    return (marks >= 1 && stops >= 1) || stops >= 3;
  }
  return false;
}

/** 弹窗/输入框快捷翻译的自动选向：尊重当前目标语言，不再写死翻成中文 */
export function smartTargetFor(text, currentTarget = 'zh-CN', uiLanguage = 'zh') {
  const s = String(text || '').trim();
  const target = LANGS.some((l) => l.code === currentTarget) ? currentTarget : 'zh-CN';
  if (!s) return { code: target, auto: false };

  const cjk = countOf(s, CJK_RE);
  const latin = countOf(s, LATIN_RE);
  const other = countOf(s, KANA_RE) + countOf(s, HANGUL_RE) + countOf(s, CYRILLIC_RE);

  // 如果用户当前目标语言就是中文：中→英，英→中文（保留原有顺手体验）
  if (target === 'zh-CN' || target === 'zh-TW') {
    if (!other && cjk >= 1 && cjk * 2 >= latin) return { code: 'en', auto: true, label: '中文 → English' };
    if (!other && latin >= 2 && latin > cjk * 2) return { code: target, auto: true, label: 'English → 中文' };
    return { code: target, auto: false, label: '' };
  }

  // 如果输入文本本身已经是当前目标语言（例如法语用户贴法语、英语用户贴英语）：反向翻成英文或中文
  if (looksTranslated(s, target)) {
    const fallbackCode = target === 'en' ? (uiLanguage === 'zh' ? 'zh-CN' : 'en') : 'en';
    if (fallbackCode !== target) {
      return { code: fallbackCode, auto: true, label: `${target} → ${fallbackCode}` };
    }
  }
  return { code: target, auto: false, label: '' };
}

// ---------------------------------------------------------------- 切片与重组

/** 超长段落按句子切成小块，尽量保留分隔符，拼回去不失真 */
export function chunkText(text, max) {
  const s = String(text || '');
  if (s.length <= max) return [s];
  const parts = [];
  let rest = s;
  const boundary = /[.!?。！？；;:：\n]/g;
  while (rest.length > max) {
    const head = rest.slice(0, max);
    let cut = -1;
    boundary.lastIndex = 0;
    let m;
    while ((m = boundary.exec(head))) cut = m.index + 1;
    if (cut < max * 0.35) cut = max; // 找不到句读就硬切
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) parts.push(rest);
  return parts;
}

/** 把一批长文本摊平成「可发送的片段」，index 记录每片属于第几条 */
export function flattenForRequest(texts, maxLen) {
  const parts = [];
  const index = [];
  texts.forEach((t, i) => {
    const chunks = String(t).length <= maxLen ? [String(t)] : chunkText(t, maxLen);
    for (const c of chunks) {
      if (!c.trim()) continue;
      parts.push(c);
      index.push(i);
    }
  });
  return { parts, index };
}

/** 与 flattenForRequest 配对，把片段结果拼回原条数 */
export function rejoinResults(results, index, count) {
  const out = new Array(count).fill('');
  results.forEach((r, k) => {
    const i = index[k];
    if (i === undefined) return;
    out[i] = (out[i] || '') + (r == null ? '' : String(r));
  });
  return out;
}

/**
 * 按 UTF-8 字节数切分（MyMemory 单次请求只有 500 字节），
 * 尽量在空格/标点处断开，别把单词劈两半。
 */
export function chunkByBytes(text, maxBytes = 450) {
  const s = String(text || '');
  if (!s) return [];
  const enc = new TextEncoder();
  if (enc.encode(s).length <= maxBytes) return [s];

  const isBoundary = (ch) => /[\s.,!?;:，。！？；：、)\]】」』]/.test(ch);
  const parts = [];
  let rest = s;
  while (rest) {
    let bytes = 0;
    let cut = 0;
    for (const ch of rest) {
      const b = enc.encode(ch).length;
      if (bytes + b > maxBytes) break;
      bytes += b;
      cut += ch.length;
    }
    if (cut <= 0) cut = 1;
    if (cut < rest.length) {
      const window = rest.slice(0, cut);
      const floor = Math.floor(window.length * 0.5);
      for (let i = window.length - 1; i >= floor; i--) {
        if (isBoundary(window[i])) {
          cut = i + 1;
          break;
        }
      }
    }
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  return parts;
}

/** 翻译接口偶尔返回 HTML 实体，转回来再插进页面 */
export function decodeEntities(s) {
  const safe = (n) => (Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
  return String(s == null ? '' : s)
    .replace(/&#(\d+);/g, (_, d) => safe(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safe(parseInt(h, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// ---------------------------------------------------------------- 术语表、远程订阅 URL、译风与大模型 Prompt

const KV_SEP_RE = /^(.+?)\s*(?:=>|->|=|：)\s*(.+)$/;
const HAS_KV_SEP_RE = /(?:=>|->|=|：)/;

const GITHUB_NON_FILE_SEGS = new Set(['tree', 'issues', 'pulls', 'wiki', 'actions', 'commits', 'branches', 'releases', 'discussions', 'projects', 'security', 'settings']);

function glossaryUrlMsg(kind, uiLanguage = 'zh') {
  if (kind === 'repo') {
    if (uiLanguage === 'fr') return 'Il s’agit d’une page de dépôt ou d’un dossier, pas d’un fichier de glossaire. Ouvrez d’abord le fichier .txt / .csv / .tsv puis copiez son URL.';
    if (uiLanguage === 'en') return 'This is a repository homepage or folder, not a glossary file. Open the .txt / .csv / .tsv file first and copy its URL.';
    return '这是一个仓库主页或文件夹，不是词表文件。请先点进里面的 .txt / .csv / .tsv 文件，再复制网址。';
  }
  if (uiLanguage === 'fr') return 'URL invalide : seuls les liens http:// ou https:// sont pris en charge.';
  if (uiLanguage === 'en') return 'Invalid URL: only http:// or https:// links are supported.';
  return '链接格式无效，仅支持 http:// 或 https:// 网址';
}

/**
 * 识别并规范化远程词库 URL：
 * - GitHub /blob/ 或 /raw/ 文件页 → https://raw.githubusercontent.com/<owner>/<repo>/<branch>/<path>
 * - Gist 网页链接 → https://gist.githubusercontent.com/<user>/<id>/raw（自动剥离 #file-... 锚点）
 * - 仓库主页或 /tree/ 目录页 → 返回 ok: false 与新手友好提示
 * - 已是直链或任意其他 http/https 链接 → 原样保留
 */
export function normalizeGlossaryUrl(inputUrl, uiLanguage = 'zh') {
  const originalUrl = String(inputUrl || '').trim();
  if (!originalUrl) {
    return { ok: false, url: '', originalUrl, converted: false, error: glossaryUrlMsg('bad', uiLanguage) };
  }
  let u;
  try {
    u = new URL(originalUrl);
  } catch {
    return { ok: false, url: '', originalUrl, converted: false, error: glossaryUrlMsg('bad', uiLanguage) };
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) {
    return { ok: false, url: '', originalUrl, converted: false, error: glossaryUrlMsg('bad', uiLanguage) };
  }

  const host = u.hostname.toLowerCase();
  const segs = u.pathname.split('/').filter(Boolean);

  // 1. GitHub 普通文件网页链接 / 仓库主页 / 目录页
  if (host === 'github.com' || host === 'www.github.com') {
    if (segs.length >= 5 && (segs[2] === 'blob' || segs[2] === 'raw')) {
      const rest = segs.slice(3).join('/');
      const rawUrl = `https://raw.githubusercontent.com/${segs[0]}/${segs[1]}/${rest}`;
      return { ok: true, url: rawUrl, originalUrl, converted: true, error: '' };
    }
    if (segs.length <= 2 || GITHUB_NON_FILE_SEGS.has(segs[2]) || (segs.length <= 4 && (segs[2] === 'blob' || segs[2] === 'raw'))) {
      return { ok: false, url: '', originalUrl, converted: false, error: glossaryUrlMsg('repo', uiLanguage) };
    }
  }

  // 2. Gist 网页链接 → gist.githubusercontent.com/<user>/<id>/raw（自动剥离 #file-... 锚点）
  if (host === 'gist.github.com') {
    const GIST_NON_REV = new Set(['revisions', 'stargazers', 'forks', 'download']);
    if (segs.length >= 2) {
      if (segs[2] === 'raw') {
        const rawUrl = `https://gist.githubusercontent.com/${segs.join('/')}`;
        return { ok: true, url: rawUrl, originalUrl, converted: true, error: '' };
      }
      if (segs.length === 2) {
        const rawUrl = `https://gist.githubusercontent.com/${segs[0]}/${segs[1]}/raw`;
        return { ok: true, url: rawUrl, originalUrl, converted: true, error: '' };
      }
      if (segs.length === 3 && !GIST_NON_REV.has(segs[2].toLowerCase())) {
        // 第三段是 Gist 修订号：保留，才能拿到该修订的内容而不是最新版
        const rawUrl = `https://gist.githubusercontent.com/${segs[0]}/${segs[1]}/raw/${segs[2]}`;
        return { ok: true, url: rawUrl, originalUrl, converted: true, error: '' };
      }
    }
    return { ok: false, url: '', originalUrl, converted: false, error: glossaryUrlMsg('repo', uiLanguage) };
  }

  // 3. 已是 raw.githubusercontent.com / gist.githubusercontent.com 或其他直链
  if (host === 'gist.githubusercontent.com' || host === 'raw.githubusercontent.com') {
    u.hash = '';
  }
  return { ok: true, url: u.href, originalUrl, converted: false, error: '' };
}

/** 拆分并规范化用户输入的远程词库订阅链接（支持逗号、中文逗号、换行、分号分隔，自动转换 GitHub / Gist） */
export function parseGlossaryUrls(input, uiLanguage = 'zh') {
  const raw = Array.isArray(input) ? input.join('\n') : String(input || '');
  const parts = raw.split(/[\r\n,，;]+/).map((s) => s.trim()).filter(Boolean);
  const urls = [];
  const invalid = [];
  const errors = [];
  let convertedCount = 0;
  const seen = new Set();
  for (const part of parts) {
    const res = normalizeGlossaryUrl(part, uiLanguage);
    if (res.ok) {
      if (!seen.has(res.url)) {
        seen.add(res.url);
        urls.push(res.url);
        if (res.converted) convertedCount++;
      }
    } else {
      invalid.push(part);
      errors.push({ input: part, error: res.error });
    }
  }
  return { urls: urls.slice(0, 30), invalid, errors, convertedCount };
}

function sanitizeGlossaryUrls(raw) {
  if (!Array.isArray(raw)) return [];
  return parseGlossaryUrls(raw).urls;
}

/** 支持双引号包裹与 "" 转义的逗号切分（同时兼容英文半角 , 和中文全角 ，） */
function splitDelimitedFields(line, delimiters = [',', '，']) {
  const fields = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"' && !cur.trim()) {
      inQuotes = true;
      cur = '';
    } else if (delimiters.includes(ch)) {
      fields.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

function unquoteCell(s) {
  const t = String(s || '').trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).replace(/""/g, '"').trim();
  }
  return t;
}

const HEADER_SRC_SET = new Set(['source', 'src', 'original', 'origin', 'term', 'word', 'key', 'en', 'english', 'from', '原文', '原词', '术语', '英文', '源语言']);
const HEADER_DST_SET = new Set(['target', 'dst', 'dest', 'translation', 'translated', 'trans', 'value', 'zh', 'zh-cn', 'chinese', 'to', '译文', '译名', '中文', '目标语言', '翻译']);

function isGlossaryHeader(src, dst) {
  return HEADER_SRC_SET.has(String(src || '').trim().toLowerCase()) &&
    HEADER_DST_SET.has(String(dst || '').trim().toLowerCase());
}

/**
 * 解析自定义术语表：
 * - 保留默认 `原文=译文` / `原文 => 译文` / `原文：译文`（忽略空行与 # / // 注释）
 * - 支持同一行用逗号分隔多组（如 `Agent=智能体, Prompt=提示词` / 中文逗号）
 * - 支持逗号两列写法（`原文,译文` / `原文，译文`，支持 CSV 双引号字段并自动跳过明显表头行）
 * - 支持 TSV（`原文\t译文`）
 */
export function parseGlossary(raw, opts = {}) {
  const s = String(raw || '').replace(/^\uFEFF/, '');
  if (!s.trim()) return [];
  const limit = Number(opts.limit) > 0 ? Number(opts.limit) : 5000;
  const ext = String(opts.filename || '').trim().toLowerCase().split(/[?#]/)[0];
  const isTsv = ext.endsWith('.tsv');
  const isCsv = ext.endsWith('.csv');

  const list = [];
  const seen = new Set();
  let sawAnyDataLine = false;

  const addPair = (rawSrc, rawDst, allowHeaderSkip) => {
    const src = unquoteCell(rawSrc);
    const dst = unquoteCell(rawDst);
    if (!src || !dst) return;
    if (allowHeaderSkip && !sawAnyDataLine && isGlossaryHeader(src, dst)) {
      sawAnyDataLine = true;
      return;
    }
    sawAnyDataLine = true;
    const key = src.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    if (list.length < limit) list.push({ src, dst });
  };

  for (const line of s.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;

    // 1. TSV 优先按制表符解析（或任意行包含制表符且非 CSV 文件）
    if ((isTsv || (!isCsv && trimmed.includes('\t'))) && trimmed.includes('\t')) {
      const cols = trimmed.split('\t');
      if (cols.length >= 2) {
        addPair(cols[0], cols[1], true);
        continue;
      }
    }

    // 2. 显式 CSV 先按列解析（引号感知），避免字段里的 = / => 被误当成键值分隔
    if (isCsv) {
      const csvCols = splitDelimitedFields(trimmed, [',', '，']);
      if (csvCols.length >= 2) {
        addPair(csvCols[0], csvCols[1], true);
        continue;
      }
    }

    // 3. 非显式 CSV 或行内含键值分隔符（=/=>/->/：）：按 = 判定，并兼容同行逗号分隔多组
    const hasKv = HAS_KV_SEP_RE.test(trimmed);
    if (hasKv && (!isCsv || !trimmed.startsWith('"'))) {
      const segments = splitDelimitedFields(trimmed, [',', '，']).filter(Boolean);
      if (segments.length > 1 && segments.every((seg) => KV_SEP_RE.test(seg))) {
        for (const seg of segments) {
          const m = seg.match(KV_SEP_RE);
          if (m) addPair(m[1], m[2], false);
        }
        continue;
      }
      const m = trimmed.match(KV_SEP_RE);
      if (m) {
        addPair(m[1], m[2], false);
        continue;
      }
    }

    // 3. 逗号分隔（CSV 两列 `原文,译文` / `原文，译文`，支持双引号字段与自动跳过表头）
    if (trimmed.includes(',') || trimmed.includes('，')) {
      const cols = splitDelimitedFields(trimmed, [',', '，']);
      if (cols.length >= 2) {
        addPair(cols[0], cols[1], true);
      }
    }
  }
  return list;
}

/** 解析导入或远程拉取的词库文件（支持 .txt / .csv / .tsv） */
export function parseGlossaryFile(text, filename = '') {
  return parseGlossary(text, { filename });
}

/**
 * 将导入的词条去重合并到现有手动术语表文本中：
 * - 按原文（忽略首尾空格与大小写）去重，保留已有手动词条优先级（不静默覆盖）
 * - 保留原有文本排版与注释，新词条以 `原文=译文` 形式追加在末尾
 */
export function mergeGlossaryText(existingText, incomingEntries) {
  const baseText = String(existingText || '');
  const existing = parseGlossary(baseText);
  const existingKeys = new Set(existing.map((e) => e.src.toLowerCase()));
  const incoming = Array.isArray(incomingEntries) ? incomingEntries : parseGlossary(incomingEntries);

  const appended = [];
  let addedCount = 0;
  let skippedCount = 0;

  for (const item of incoming) {
    if (!item || typeof item !== 'object') continue;
    const src = String(item.src || '').trim();
    const dst = String(item.dst || '').trim();
    if (!src || !dst) continue;
    const key = src.toLowerCase();
    if (existingKeys.has(key)) {
      skippedCount++;
      continue;
    }
    existingKeys.add(key);
    appended.push(`${src}=${dst}`);
    addedCount++;
  }

  if (!appended.length) {
    return { text: baseText, addedCount: 0, skippedCount };
  }
  const head = baseText.replace(/\s+$/, '');
  const text = head ? `${head}\n${appended.join('\n')}` : appended.join('\n');
  return { text, addedCount, skippedCount };
}

/** 合并多组术语列表（排在前面的优先级更高：手动术语表 > 远程订阅缓存） */
export function combineGlossaryLists(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || !item.src || !item.dst) continue;
      const key = String(item.src).trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ src: String(item.src).trim(), dst: String(item.dst).trim() });
    }
  }
  return out;
}

/** 只挑出在本批待翻文本里真正出现的术语（省 token，不塞无关词条） */
export function matchGlossary(texts, glossaryList) {
  if (!Array.isArray(glossaryList) || !glossaryList.length) return [];
  const joined = (Array.isArray(texts) ? texts : [String(texts || '')]).join('\n').toLowerCase();
  if (!joined) return [];
  return glossaryList.filter((item) => joined.includes(item.src.toLowerCase())).slice(0, 30);
}

const TONE_HINTS = {
  default: '',
  tech: '译文风格：技术文档风格，准确严谨，保留代码标识符、命令、API 名称与常见英文技术缩写。',
  academic: '译文风格：学术论文风格，措辞正式客观、逻辑连贯、符合学科惯例。',
  concise: '译文风格：精简直译，紧凑利落，不啰嗦、不随意意译扩写。'
};

export function buildMessages(texts, target, opts = {}) {
  const lang = targetName(target);
  const srcNote = opts.source && opts.source !== 'auto' ? `（原文语言：${targetName(opts.source)}）` : '';
  const rules = [
    '1. 逐条翻译，输出条数与输入完全相同、顺序不变，不得合并或拆分；',
    '2. 保留原文的换行、URL、代码、数字、专有名词；',
    '3. 不要解释、不要加注、不要输出 Markdown 代码块；',
    '4. 只输出一个 JSON 对象：{"translations": ["译文1", "译文2", ...]}'
  ];
  const extras = [];
  const toneHint = TONE_HINTS[opts.tone] || '';
  if (toneHint) extras.push(toneHint);
  const title = String(opts.pageTitle || '').trim().slice(0, 80);
  if (title) extras.push(`页面语境标题（仅供参考消歧，不要翻译它）：${title}`);
  const glossaryList = Array.isArray(opts.glossary) ? opts.glossary : parseGlossary(opts.glossary);
  const matched = matchGlossary(texts, glossaryList);
  if (matched.length) {
    extras.push('术语对照（严格遵守）：' + matched.map((m) => `${m.src}→${m.dst}`).join('；'));
  }

  return [
    {
      role: 'system',
      content:
        `你是专业翻译引擎。把用户给出的 JSON 数组里的每个字符串${srcNote}翻译成${lang}。\n` +
        '规则：\n' +
        rules.join('\n') +
        (extras.length ? '\n' + extras.join('\n') : '')
    },
    { role: 'user', content: JSON.stringify(texts) }
  ];
}

/** 单词词典模式判断：单个英文/拉丁单词，不含空格与数字 */
export function isSingleWord(text) {
  const s = String(text || '').trim();
  return /^[A-Za-z\u00c0-\u024f](?:[A-Za-z\u00c0-\u024f'-]{0,34}[A-Za-z\u00c0-\u024f])?$/.test(s) && s.length >= 2;
}

/** 单词词典 Prompt（仅在大模型模式下触发，返回音标/词性/释义/例句） */
export function buildWordMessages(word, target) {
  const lang = targetName(target);
  return [
    {
      role: 'system',
      content:
        `你是简洁双语词典。请用${lang}解释用户给出的单词。\n` +
        '只输出一个 JSON 对象，不要 Markdown 代码块：\n' +
        '{"word":"原词","phonetic":"音标(如 /.../，无则空字符串)","pos":"常见词性(如 n./v.)","meanings":["核心释义1","核心释义2"],"example":"一句简短例句及译文"}'
    },
    { role: 'user', content: String(word || '').trim() }
  ];
}

export function parseWordResult(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  let obj = null;
  try {
    obj = JSON.parse(s);
  } catch {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try { obj = JSON.parse(s.slice(a, b + 1)); } catch { obj = null; }
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const meanings = Array.isArray(obj.meanings)
    ? obj.meanings.map((m) => String(m || '').trim()).filter(Boolean).slice(0, 6)
    : (obj.meaning ? [String(obj.meaning).trim()] : []);
  if (!meanings.length) return null;
  return {
    word: String(obj.word || '').trim(),
    phonetic: String(obj.phonetic || '').trim(),
    pos: String(obj.pos || '').trim(),
    meanings,
    example: String(obj.example || '').trim()
  };
}

/** 从模型输出里抠出译文数组；条数不符就返回 null（交给上层重试/拆批） */
export function parseTranslationArray(raw, expected) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();

  let obj = null;
  try {
    obj = JSON.parse(s);
  } catch {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    const c = s.indexOf('[');
    const d = s.lastIndexOf(']');
    if (a >= 0 && b > a) {
      try { obj = JSON.parse(s.slice(a, b + 1)); } catch { obj = null; }
    }
    if (obj == null && c >= 0 && d > c) {
      try { obj = JSON.parse(s.slice(c, d + 1)); } catch { obj = null; }
    }
  }
  if (obj == null) return null;

  let arr = Array.isArray(obj) ? obj : obj.translations || obj.items || obj.result || obj.data;
  // 兼容 {"0":"译文1","1":"译文2"} 映射格式
  if (!Array.isArray(arr) && obj && typeof obj === 'object' && expected != null) {
    const mapped = [];
    let okMap = true;
    for (let i = 0; i < expected; i++) {
      if (obj[String(i)] == null) { okMap = false; break; }
      mapped.push(obj[String(i)]);
    }
    if (okMap && mapped.length === expected) arr = mapped;
  }
  if (!Array.isArray(arr)) return null;

  const out = arr.map((x) => {
    if (typeof x === 'string') return x;
    if (x && typeof x === 'object') return String(x.text ?? x.translation ?? x.zh ?? '');
    return '';
  });
  if (expected != null && out.length !== expected) return null;
  return out;
}

/** 构造主流「OpenAI 兼容」错误里的可读提示 */
export function describeHttpError(status, provider, detail) {
  const names = { llm: '模型接口', google: 'Google', mymemory: 'MyMemory' };
  const head = `${names[provider] || provider}返回 ${status}`;
  if (status === 401 || status === 403) return `${head}：Key 无效或没有权限`;
  if (status === 429) return `${head}：请求太频繁，歇几秒再试`;
  if (status >= 500) return `${head}：服务端出错，稍后再试`;
  const extra = detail ? `（${String(detail).slice(0, 120)}）` : '';
  return head + extra;
}

// ---------------------------------------------------------------- Token 与费用账本

/** 常见低价模型参考单价（人民币 / 百万 tokens） */
const MODEL_PRICE_RULES = [
  { match: /qwen.*flash|qwen-turbo/i, inPerM: 0.15, outPerM: 1.5 },
  { match: /mimo/i, inPerM: 1.0, outPerM: 2.0 },
  { match: /deepseek/i, inPerM: 1.5, outPerM: 6.0 },
  { match: /glm.*flash/i, inPerM: 0.1, outPerM: 0.1 },
  { match: /glm/i, inPerM: 1.0, outPerM: 4.0 },
  { match: /gemini.*flash/i, inPerM: 0.7, outPerM: 2.8 },
  { match: /gpt-4o-mini|gpt-4\.1-mini|gpt-4\.1-nano/i, inPerM: 1.0, outPerM: 4.0 }
];

export function estimateCostCny(model, baseUrl, promptTokens, completionTokens) {
  if (isLocalUrl(baseUrl)) return 0;
  const pt = Math.max(0, Number(promptTokens) || 0);
  const ct = Math.max(0, Number(completionTokens) || 0);
  if (!pt && !ct) return 0;
  const m = String(model || '');
  const rule = MODEL_PRICE_RULES.find((r) => r.match.test(m)) || { inPerM: 1.0, outPerM: 3.0 };
  return (pt * rule.inPerM + ct * rule.outPerM) / 1e6;
}

export function formatCostCny(v) {
  const n = Number(v) || 0;
  if (n <= 0) return '¥0';
  if (n < 0.001) return '<¥0.001';
  if (n < 0.1) return '¥' + n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  if (n < 10) return '¥' + n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  return '¥' + n.toFixed(2);
}

export function todayStamp(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function emptyBucket() {
  return {
    requests: 0,
    chars: 0,
    cacheHits: 0,
    llmRequests: 0,
    promptTokens: 0,
    completionTokens: 0,
    costCny: 0
  };
}

export function normalizeUsage(stored, day = todayStamp()) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const total = { ...emptyBucket(), ...(s.total || {}) };
  const sameDay = s.today && s.today.day === day;
  const today = sameDay ? { day, ...emptyBucket(), ...s.today } : { day, ...emptyBucket() };
  return { today, total };
}

export function recordUsage(stored, delta, day = todayStamp()) {
  const cur = normalizeUsage(stored, day);
  const d = delta || {};
  for (const bucket of [cur.today, cur.total]) {
    bucket.requests += Number(d.requests) || 0;
    bucket.chars += Number(d.chars) || 0;
    bucket.cacheHits += Number(d.cacheHits) || 0;
    bucket.llmRequests += Number(d.llmRequests) || 0;
    bucket.promptTokens += Number(d.promptTokens) || 0;
    bucket.completionTokens += Number(d.completionTokens) || 0;
    bucket.costCny = Number((bucket.costCny + (Number(d.costCny) || 0)).toFixed(6));
  }
  return cur;
}

// ---------------------------------------------------------------- 金额换算成人民币

/** 币种 → 中文/英文别名。值为 [ISO, 别名...] */
const CURRENCY_ALIASES = [
  ['ZAR', '南非兰特', '兰特'],
  ['HKD', 'HK$', '港元', '港币'],
  ['AUD', 'AU$', 'A$', '澳元', '澳大利亚元'],
  ['CAD', 'CA$', 'C$', '加元', '加拿大元'],
  ['SGD', 'SG$', 'S$', '新加坡元', '新币'],
  ['NZD', 'NZ$', '新西兰元', '纽币'],
  ['TWD', 'NT$', '新台币', '台币'],
  ['USD', 'US$', '美元', '美金'],
  ['EUR', '欧元'],
  ['GBP', '英镑'],
  ['JPY', '日元', '日币'],
  ['KRW', '韩元'],
  ['RUB', '卢布'],
  ['INR', '印度卢比', '卢比'],
  ['BRL', '雷亚尔'],
  ['AED', '迪拉姆'],
  ['CHF', '瑞士法郎', '瑞郎'],
  ['THB', '泰铢'],
  ['MYR', '林吉特', '马币'],
  ['TRY', '土耳其里拉'],
  ['MXN', 'MX$', '墨西哥比索'],
  ['VND', '越南盾'],
  ['PHP', '菲律宾比索'],
  ['IDR', '印尼盾']
];

const SYMBOL_CODES = { $: 'USD', '€': 'EUR', '£': 'GBP', '₽': 'RUB', '₩': 'KRW', '₹': 'INR' };

const aliasToCode = new Map();
for (const [code, ...aliases] of CURRENCY_ALIASES) {
  aliasToCode.set(code.toLowerCase(), code);
  for (const a of aliases) {
    aliasToCode.set(a, code);
    aliasToCode.set(a.toLowerCase(), code);
  }
}

const ALIAS_PATTERN = CURRENCY_ALIASES
  .flatMap(([code, ...aliases]) => [code, ...aliases])
  .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .sort((a, b) => b.length - a.length)
  .join('|');

// 数字 + 可选单位（K/M/B/万/亿）；金额里允许逗号
const NUM_PART = '([0-9][0-9,]*(?:\\.[0-9]+)?)\\s*([KkMmBb万亿])?';
const PRE_RE = new RegExp(`(^|[^A-Za-z0-9_\\\\])(${ALIAS_PATTERN})\\s*${NUM_PART}`, 'gi');
const POST_RE = new RegExp(`${NUM_PART}\\s*(${ALIAS_PATTERN})(?![A-Za-z])`, 'gi');
// 单符号前不能紧跟字母/数字/下划线/反斜杠，避免把 HK$100、A$50、\$1、foo$1 误判成美元
const SYMBOL_RE = new RegExp(`(^|[^A-Za-z0-9_\\\\])([$€£₽₩₹])\\s*${NUM_PART}`, 'g');

const MULTIPLIER = { k: 1e3, m: 1e6, b: 1e9, 万: 1e4, 亿: 1e8 };

function toNumber(numStr, unit) {
  const n = Number(String(numStr).replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const mult = unit ? MULTIPLIER[String(unit).toLowerCase()] || MULTIPLIER[unit] : 1;
  return n * (mult || 1);
}

/** 人民币金额的显示：1.2万 / 11.7万 / 1150 / 3.20 */
export function formatCny(v) {
  if (!Number.isFinite(v) || v <= 0) return '';
  if (v >= 1e8) return (v / 1e8).toFixed(2).replace(/\.?0+$/, '') + '亿';
  if (v >= 1e4) return (v / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
  if (v >= 100) return String(Math.round(v));
  if (v >= 1) return v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

/** 兼容大小写键名（open.er-api 用大写，jsdelivr 备用源用小写） */
export function lookupRate(rates, iso) {
  if (!rates || !iso) return null;
  const v = rates[iso] ?? rates[iso.toLowerCase()] ?? rates[iso.toUpperCase()];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function convertOne(match, code, numStr, unit, rates, to) {
  const iso = aliasToCode.get(String(code).toLowerCase()) || aliasToCode.get(code);
  if (!iso || iso === to) return match; // 人民币不用换
  const amount = toNumber(numStr, unit);
  const rate = lookupRate(rates, iso);
  if (!amount || !rate) return match;
  const cny = amount / rate; // rate = 1 CNY 兑多少 ISO
  const text = formatCny(cny);
  if (!text) return match;
  return `${match}（≈¥${text}）`;
}

/**
 * 把译文里的外币金额后面补一个人民币估价。
 * rates 形如 { ZAR: 2.5, USD: 0.14 }（也兼容小写键），含义是「1 元人民币 = 多少该币种」。
 */
export function convertCurrencies(text, rates, to = 'CNY') {
  if (!text || !rates || typeof text !== 'string') return text;
  const done = (whole, end) => whole.slice(end, end + 3) === '（≈¥';

  // 先匹配带前缀的币种（HK$ / AU$ / US$ / ZAR / 美元 等），再匹配裸符号（$ / € / £）
  let out = text.replace(PRE_RE, (m, lead, code, num, unit, offset, whole) => {
    if (done(whole, offset + m.length)) return m;
    return lead + convertOne(m.slice(lead.length), code, num, unit, rates, to);
  });

  out = out.replace(SYMBOL_RE, (m, lead, sym, num, unit, offset, whole) => {
    if (done(whole, offset + m.length)) return m;
    // 跳过明显像代码/Shell 占位符的 $1 / $2（无小数点、无逗号、无单位、且毗邻反引号/引号/路径符号）
    if (sym === '$' && !unit && !num.includes('.') && !num.includes(',') && Number(num) <= 9) {
      const nextCh = whole[offset + m.length] || '';
      if (/[`"'\/}\)=:,;\]]/.test(nextCh) || lead === '`' || lead === '"' || lead === "'") return m;
    }
    return lead + convertOne(m.slice(lead.length), SYMBOL_CODES[sym], num, unit, rates, to);
  });

  out = out.replace(POST_RE, (m, num, unit, code, offset, whole) => {
    if (done(whole, offset + m.length)) return m;
    return convertOne(m, code, num, unit, rates, to);
  });

  return out;
}

// ---------------------------------------------------------------- 问题反馈与脱敏诊断信息

export const FEEDBACK_ISSUE_URL = 'https://github.com/mm24trg2gy-star/whale-translator/issues/new';

const SAFE_DIAG_HOSTS = new Set([
  'api.deepseek.com',
  'api.openai.com',
  'generativelanguage.googleapis.com',
  'dashscope.aliyuncs.com',
  'open.bigmodel.cn',
  'api.siliconflow.cn',
  'localhost',
  '127.0.0.1',
  '::1'
]);

function diagLangBucket(uiLanguage = 'zh') {
  const s = String(uiLanguage || '');
  if (/^fr/i.test(s)) return 'fr';
  if (/^zh/i.test(s) || !s) return 'zh';
  return 'en';
}

/** 从 User-Agent 提炼浏览器与操作系统信息（纯环境特征，无个人隐私） */
export function describeEnvFromUA(userAgent = '') {
  const ua = String(userAgent || '').trim();
  if (!ua) return 'Unknown';

  let browser = '';
  const mEdg = ua.match(/Edg(?:A|iOS)?\/([\d.]+)/);
  const mOpr = ua.match(/OPR\/([\d.]+)/);
  const mFx = ua.match(/Firefox\/([\d.]+)/);
  const mChr = ua.match(/(?:Chrome|Chromium)\/([\d.]+)/);
  const mSaf = ua.match(/Version\/([\d.]+).*Safari/);
  if (mEdg) browser = `Edge ${mEdg[1]}`;
  else if (mOpr) browser = `Opera ${mOpr[1]}`;
  else if (mFx) browser = `Firefox ${mFx[1]}`;
  else if (mChr) browser = `Chrome ${mChr[1]}`;
  else if (mSaf) browser = `Safari ${mSaf[1]}`;

  let os = '';
  const mWin = ua.match(/Windows NT ([\d.]+)/);
  const mMac = ua.match(/Mac OS X ([\d_]+)/);
  const mAnd = ua.match(/Android ([\d.]+)/);
  if (mWin) os = mWin[1] === '10.0' ? 'Windows 10/11' : `Windows NT ${mWin[1]}`;
  else if (mMac) os = `macOS ${mMac[1].replace(/_/g, '.')}`;
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  else if (mAnd) os = `Android ${mAnd[1]}`;
  else if (/Linux/.test(ua)) os = 'Linux';

  if (browser && os) return `${browser} / ${os}`;
  if (browser || os) return browser || os;
  return ua.slice(0, 120);
}

/** 提取严格脱敏的当前模型配置名称：仅返回安全 label / 自动识别名，绝不暴露 Key、完整 baseUrl 或私密中转域名 */
function safeDiagnosticModelName(settings, bucket) {
  const noneText = bucket === 'fr' ? 'Aucun' : bucket === 'en' ? 'None' : '无';
  const customText = bucket === 'fr' ? 'Fournisseur personnalisé' : bucket === 'en' ? 'Custom endpoint' : '自定义接口';
  const active = getActiveLlm(settings || {});
  if (!active) return noneText;

  const host = hostOf(active.baseUrl);
  const knownHost = SAFE_DIAG_HOSTS.has(host);
  const detected = knownHost ? detectProviderLabel(active.baseUrl, '', bucket) : customText;

  const rawLabel = String(active.label || '').trim();
  if (!rawLabel) return detected;

  // 若 label 含 URL、路径、私密域名、IP 或疑似密钥前缀，统一脱敏
  const looksUnsafe =
    /:\/\/|[/?@\\]/.test(rawLabel) ||
    /\b(?:sk-|AIza|ghp_|gho_|github_pat_|Bearer\s)/i.test(rawLabel) ||
    /\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/i.test(rawLabel) ||
    /\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(rawLabel) ||
    (!knownHost && host && rawLabel.toLowerCase().includes(host));

  if (looksUnsafe) return detected;
  return rawLabel.slice(0, 40);
}

/**
 * 生成严格脱敏的纯文本诊断信息：
 * 仅包含扩展版本、界面语言、浏览器与系统环境、当前模型安全名称（label/自动识别名）、远程词库订阅数量。
 * 严禁包含 apiKey、完整 baseUrl、远程词库 URL、术语表内容、站点规则、浏览历史或翻译正文。
 */
export function buildDiagnosticInfo({ version = '', uiLanguage = 'zh', userAgent = '', settings = {} } = {}) {
  const bucket = diagLangBucket(uiLanguage);
  const cleanVer = String(version || '').trim();
  const verText = cleanVer ? (cleanVer.startsWith('v') ? cleanVer : `v${cleanVer}`) : 'unknown';
  const langText = String(uiLanguage || bucket).trim() || bucket;
  const envText = describeEnvFromUA(userAgent);
  const modelName = safeDiagnosticModelName(settings, bucket);
  const remoteCount = Array.isArray(settings && settings.glossaryUrls) ? settings.glossaryUrls.length : 0;

  if (bucket === 'fr') {
    const remoteText = remoteCount > 0 ? `Activé (${remoteCount})` : 'Désactivé (0)';
    return [
      'Diagnostics Whale Translate (nettoyés)',
      `- Version de l’extension : ${verText}`,
      `- Langue de l’interface : ${langText}`,
      `- Navigateur et système : ${envText}`,
      `- Profil LLM actif : ${modelName}`,
      `- Glossaires distants : ${remoteText}`
    ].join('\n');
  }
  if (bucket === 'en') {
    const remoteText = remoteCount > 0 ? `Enabled (${remoteCount})` : 'Disabled (0)';
    return [
      'Whale Translate Diagnostics (Sanitized)',
      `- Extension version: ${verText}`,
      `- UI language: ${langText}`,
      `- Browser & OS: ${envText}`,
      `- Active LLM profile: ${modelName}`,
      `- Remote glossaries: ${remoteText}`
    ].join('\n');
  }
  const remoteText = remoteCount > 0 ? `已启用（${remoteCount} 个）` : '未启用（0 个）';
  return [
    '鲸译诊断信息（已脱敏）',
    `- 扩展版本：${verText}`,
    `- 界面语言：${langText}`,
    `- 浏览器与系统：${envText}`,
    `- 当前模型配置：${modelName}`,
    `- 远程词库：${remoteText}`
  ].join('\n');
}

/**
 * 构造 GitHub Issues 新建问题跳转链接，动态携带版本号与脱敏基础环境模板。
 * 不包含任何密钥、Token、完整接口地址、术语表或词库链接。
 */
export function buildFeedbackIssueUrl({ version = '', uiLanguage = 'zh', userAgent = '', settings = {}, title = '' } = {}) {
  const bucket = diagLangBucket(uiLanguage);
  const defaultTitle =
    bucket === 'fr'
      ? '[Retour] Brève description du problème'
      : bucket === 'en'
        ? '[Feedback] Brief description of the issue'
        : '[问题反馈] 请简述遇到的问题';
  const resolvedTitle = String(title || '').trim() || defaultTitle;
  const diagLines = buildDiagnosticInfo({ version, uiLanguage, userAgent, settings }).split('\n').slice(1).join('\n');

  let body;
  if (bucket === 'fr') {
    body = [
      '### Environnement (nettoyé)',
      diagLines,
      '',
      '### Étapes de reproduction',
      '1. ',
      '2. ',
      '3. ',
      '',
      '### Résultat attendu et comportement observé',
      '',
      '',
      '### Captures d’écran (facultatif — masquez vos clés API ou informations privées)',
      '<!-- Collez ou glissez vos captures ici -->'
    ].join('\n');
  } else if (bucket === 'en') {
    body = [
      '### Environment (sanitized)',
      diagLines,
      '',
      '### Steps to reproduce',
      '1. ',
      '2. ',
      '3. ',
      '',
      '### Expected vs. actual behavior',
      '',
      '',
      '### Screenshots (optional — please mask any private info or API keys)',
      '<!-- Paste or drop screenshots here -->'
    ].join('\n');
  } else {
    body = [
      '### 基础环境（已自动脱敏）',
      diagLines,
      '',
      '### 复现步骤',
      '1. ',
      '2. ',
      '3. ',
      '',
      '### 预期结果与实际现象',
      '',
      '',
      '### 截图（可选，请先遮挡 API Key 或个人隐私信息）',
      '<!-- 可直接粘贴或拖入截图 -->'
    ].join('\n');
  }

  const u = new URL(FEEDBACK_ISSUE_URL);
  u.searchParams.set('title', resolvedTitle);
  u.searchParams.set('body', body);
  return u.toString();
}
