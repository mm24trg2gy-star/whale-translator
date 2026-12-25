import {
  mergeSettings,
  LANGS,
  langShortName,
  PROVIDERS,
  providerDisplayName,
  getActiveLlm,
  profileDisplayName,
  isLocalUrl,
  hostOf,
  normalizeHost,
  getSiteRule,
  setSiteRule,
  smartTargetFor,
  formatCostCny,
  targetForSystemLang
} from './lib.js';
import { t, applyI18n, uiLang } from './i18n.js';

const $ = (sel) => document.querySelector(sel);
const setStatus = (msg) => { $('#status').textContent = msg || ''; };

let settings = mergeSettings();
let tabId = null;
let tabHost = '';
let tabState = null;
let localKeyInfo = { has: false, host: '' };

async function getSettings() {
  const stored = await chrome.storage.local.get('settings');
  settings = mergeSettings(stored.settings);
  if (!stored.settings || !stored.settings.target) {
    settings.target = targetForSystemLang(chrome.i18n.getUILanguage());
  }
  return settings;
}

async function saveSettings(patch) {
  settings = mergeSettings({ ...settings, ...patch, llm: { ...settings.llm, ...(patch.llm || {}) } });
  await chrome.storage.local.set({ settings });
  await sendToTab({ type: 'ui:apply-settings', settings });
}

async function sendToTab(msg) {
  if (!tabId) return null;
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    return null;
  }
}

/** 老页面（扩展安装前就打开的）没有内容脚本，现场注入一次 */
async function ensureContent() {
  const state = await sendToTab({ type: 'ui:state' });
  if (state) return state;
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['src/content.css'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content.js'] });
    return await sendToTab({ type: 'ui:state' });
  } catch {
    return null;
  }
}

function renderLangPair() {
  const lang = uiLang();
  const srcSel = $('#source');
  srcSel.innerHTML = '';
  const autoOpt = document.createElement('option');
  autoOpt.value = 'auto';
  autoOpt.textContent = langShortName('auto', lang);
  srcSel.appendChild(autoOpt);
  for (const l of LANGS) {
    const opt = document.createElement('option');
    opt.value = l.code;
    opt.textContent = langShortName(l.code, lang);
    srcSel.appendChild(opt);
  }
  srcSel.value = settings.source || 'auto';

  const tgtSel = $('#target');
  tgtSel.innerHTML = '';
  for (const l of LANGS) {
    const opt = document.createElement('option');
    opt.value = l.code;
    opt.textContent = langShortName(l.code, lang);
    tgtSel.appendChild(opt);
  }
  tgtSel.value = settings.target;
}

function renderProviders() {
  const select = $('#provider');
  select.innerHTML = '';
  const lang = uiLang();
  const activeLlm = getActiveLlm(settings);
  const llmLabel = activeLlm
    ? profileDisplayName(activeLlm, settings.llmProfiles, lang)
    : t('llmProviderNone');
  for (const p of PROVIDERS) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.id === 'llm'
      ? t('llmProviderOption', { name: llmLabel })
      : providerDisplayName(p, lang);
    select.appendChild(opt);
  }
  select.value = settings.provider;
}

function renderSiteBar() {
  const bar = $('#site-bar');
  if (!tabHost) {
    bar.style.display = 'none';
    return;
  }
  bar.style.display = 'flex';
  $('#site-host').textContent = tabHost;
  $('#site-host').title = tabHost;
  const rule = getSiteRule(settings, tabHost);
  $('#site-auto').classList.toggle('on-auto', rule === 'auto');
  $('#site-never').classList.toggle('on-never', rule === 'never');
}

function render() {
  renderLangPair();
  renderProviders();
  renderSiteBar();
  document.querySelectorAll('#mode button').forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === settings.mode);
  });
  $('#auto').classList.toggle('on', !!settings.auto);
  $('#visible').classList.toggle('on', settings.visibleOnly !== false);
  $('#bubble').classList.toggle('on', settings.selectionBubble !== false);
  $('#fallback').classList.toggle('on', settings.autoFallback !== false);

  const active = !!(tabState && tabState.active);
  const translated = (tabState && tabState.translated) || 0;
  const btn = $('#toggle');
  btn.classList.toggle('is-on', active || translated > 0);
  btn.textContent = active || translated > 0 ? t('toggleRestore') : t('toggleTranslate');
}

async function refreshState() {
  tabState = await ensureContent();
  if (!tabState) setStatus(t('pageNotTranslatable'));
  else setStatus('');
  render();
}

async function refreshQuota() {
  const hint = $('#quota');
  try {
    const r = await chrome.runtime.sendMessage({ type: 'quota:get' });
    if (r && r.ok && r.cooling && r.llmReady) {
      const when = new Date(r.until);
      const t2 = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
      hint.textContent = t('quotaLlm', { t: t2 });
      hint.style.display = 'block';
    } else if (r && r.ok && r.cooling && !r.llmReady) {
      hint.textContent = t('quotaNoKey');
      hint.style.display = 'block';
    } else {
      hint.style.display = 'none';
    }
  } catch {
    hint.style.display = 'none';
  }
}

async function refreshCache() {
  try {
    const r = await chrome.runtime.sendMessage({ type: 'stats' });
    if (r && r.ok) {
      localKeyInfo = { has: !!r.hasLocalKey, host: r.localKeyHost || '' };
      const u = r.usage;
      if (u && (u.total.cacheHits > 0 || u.today.costCny > 0)) {
        $('#cache').textContent = t('cachedWithUsage', {
          n: r.cached,
          hits: u.total.cacheHits || 0,
          cost: formatCostCny(u.today.costCny || 0)
        });
      } else {
        $('#cache').textContent = t('cached', { n: r.cached });
      }
    }
  } catch { /* 忽略 */ }
}

async function togglePage() {
  const state = await ensureContent();
  if (!state) {
    setStatus(t('pageNotTranslatable'));
    return;
  }
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'ui:toggle' });
  } catch {
    setStatus(t('injectFail'));
    return;
  }
  setTimeout(refreshState, 120);
}

function llmConfigState() {
  const active = getActiveLlm(settings);
  if (!active || !active.baseUrl || !active.model) return 'no-profile';
  if (active.apiKey) return 'ready';
  if (isLocalUrl(active.baseUrl)) return 'ready';
  const h = hostOf(active.baseUrl);
  if (localKeyInfo.has && localKeyInfo.host && h && localKeyInfo.host === h) return 'ready';
  return 'no-key';
}

function bind() {
  $('#toggle').addEventListener('click', togglePage);

  async function toggleSiteRule(rule) {
    if (!tabHost) return;
    const cur = getSiteRule(settings, tabHost);
    const nextRule = cur === rule ? '' : rule;
    const siteRules = setSiteRule(settings, tabHost, nextRule);
    await saveSettings({ siteRules });
    renderSiteBar();
    if (nextRule === 'auto') setStatus(t('siteRuleAutoSet', { host: tabHost }));
    else if (nextRule === 'never') setStatus(t('siteRuleNeverSet', { host: tabHost }));
    else setStatus(t('siteRuleCleared', { host: tabHost }));
  }

  $('#site-auto').addEventListener('click', () => toggleSiteRule('auto'));
  $('#site-never').addEventListener('click', () => toggleSiteRule('never'));

  $('#source').addEventListener('change', async (e) => {
    const nextSource = e.target.value;
    let nextTarget = settings.target;
    // 选的源语言和目标语言撞车时，自动把目标语言换成原来的源语言（或中/英）
    if (nextSource !== 'auto' && nextSource === nextTarget) {
      if (settings.source && settings.source !== 'auto' && settings.source !== nextSource) {
        nextTarget = settings.source;
      } else {
        nextTarget = nextSource === 'zh-CN' || nextSource === 'zh-TW' ? 'en' : (uiLang() === 'zh' ? 'zh-CN' : 'en');
      }
    }
    await saveSettings({ source: nextSource, target: nextTarget });
    renderLangPair();
    const lang = uiLang();
    setStatus(t('langPairSwitched', { from: langShortName(nextSource, lang), to: langShortName(nextTarget, lang) }));
  });

  $('#target').addEventListener('change', async (e) => {
    const nextTarget = e.target.value;
    let nextSource = settings.source || 'auto';
    if (nextSource !== 'auto' && nextSource === nextTarget) {
      nextSource = settings.target;
    }
    await saveSettings({ source: nextSource, target: nextTarget });
    renderLangPair();
    setStatus(t('langSwitched'));
  });

  $('#swap-lang').addEventListener('click', async () => {
    const curSrc = settings.source || 'auto';
    const curTgt = settings.target;
    let nextSource;
    let nextTarget;
    if (curSrc === 'auto') {
      nextSource = curTgt;
      nextTarget = curTgt === 'zh-CN' || curTgt === 'zh-TW' ? 'en' : (uiLang() === 'zh' ? 'zh-CN' : 'en');
    } else {
      nextSource = curTgt;
      nextTarget = curSrc;
    }
    await saveSettings({ source: nextSource, target: nextTarget });
    renderLangPair();
    const lang = uiLang();
    setStatus(t('langPairSwitched', { from: langShortName(nextSource, lang), to: langShortName(nextTarget, lang) }));
  });

  document.querySelectorAll('#mode button').forEach((b) => {
    b.addEventListener('click', async () => {
      await saveSettings({ mode: b.dataset.mode });
      render();
      setStatus(t('modeSwitched'));
    });
  });

  $('#auto').addEventListener('click', async () => {
    await saveSettings({ auto: !settings.auto });
    render();
    setStatus(settings.auto ? t('autoOn') : t('autoOff'));
  });

  $('#visible').addEventListener('click', async () => {
    await saveSettings({ visibleOnly: !settings.visibleOnly });
    render();
    setStatus(settings.visibleOnly ? t('visibleOn') : t('visibleOff'));
  });

  $('#bubble').addEventListener('click', async () => {
    await saveSettings({ selectionBubble: !settings.selectionBubble });
    render();
  });

  $('#provider').addEventListener('change', async (e) => {
    const provider = e.target.value;
    await saveSettings({ provider });
    await refreshQuota();
    if (provider === 'llm') {
      const state = llmConfigState();
      if (state === 'no-profile') setStatus(t('needLlmProfile'));
      else if (state === 'no-key') setStatus(t('needKey'));
      else setStatus(t('providerSwitched'));
    } else if (settings.autoFallback === false) {
      setStatus(t('noFallback'));
    } else {
      setStatus(t('providerSwitched'));
    }
  });

  $('#fallback').addEventListener('click', async () => {
    await saveSettings({ autoFallback: settings.autoFallback === false });
    render();
    setStatus(settings.autoFallback !== false ? t('fallbackOn') : t('fallbackOff'));
  });

  $('#open-options').addEventListener('click', () => chrome.runtime.openOptionsPage());

  $('#open-window').addEventListener('click', async () => {
    const draft = {
      text: ($('#quick-input') && $('#quick-input').value) || '',
      out: ($('#quick-out') && $('#quick-out').textContent) || '',
      at: Date.now()
    };
    try {
      await chrome.storage.local.set({ quickDraft: draft });
      await chrome.runtime.sendMessage({ type: 'open-window' });
      window.close();
    } catch {
      setStatus(t('noBackend'));
    }
  });

  // ---- 文本框翻译（自动向下增高 + 译文整块展开，看完整字） ----
  function autoGrowQuickInput(keepVisible = false) {
    const el = $('#quick-input');
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.max(44, el.scrollHeight) + 'px';
    if (keepVisible) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }

  $('#quick-input').addEventListener('input', () => autoGrowQuickInput(true));

  async function quickTranslate() {
    const input = $('#quick-input');
    const out = $('#quick-out');
    const text = input.value.trim();
    if (!text) {
      out.textContent = t('emptyInput');
      return;
    }
    const explicitSource = settings.source && settings.source !== 'auto' ? settings.source : '';
    const auto = explicitSource
      ? { code: settings.target, auto: false, label: '' }
      : smartTargetFor(text, settings.target, uiLang());
    const btn = $('#quick-go');
    btn.disabled = true;
    btn.textContent = t('translating');
    out.textContent = '…';
    const msg = { type: 'translate', texts: [text] };
    if (explicitSource) msg.source = explicitSource;
    if (auto.code) msg.target = auto.code;
    try {
      const r = await chrome.runtime.sendMessage(msg);
      if (!r || !r.ok) {
        out.textContent = (r && r.error) || t('noContent');
        $('#quick-copy').style.display = 'none';
      } else {
        const outText = (r.results && r.results[0]) || '';
        const wasSkipped = !!(r.skipped && r.skipped[0]);
        if (outText) {
          out.textContent = outText;
          $('#quick-copy').style.display = 'inline-block';
          if (r.llmFallback && r.llmFallback.toName) setStatus(t('llmFallbackNotice', { name: r.llmFallback.toName }));
          else if (auto.auto && auto.label) setStatus(t('autoDirection', { label: auto.label }));
          refreshCache();
        } else if (wasSkipped) {
          out.textContent = t('alreadyTarget');
          $('#quick-copy').style.display = 'none';
        } else {
          out.textContent = t('noContent');
          $('#quick-copy').style.display = 'none';
        }
      }
      // 译文展开后顺带把底部滚进视野，长段落也能一眼看到
      out.scrollIntoView({ block: 'nearest' });
    } catch {
      out.textContent = t('noBackend');
      $('#quick-copy').style.display = 'none';
    } finally {
      btn.disabled = false;
      btn.textContent = t('goTranslate');
    }
  }

  $('#quick-go').addEventListener('click', quickTranslate);
  $('#quick-input').addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      quickTranslate();
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      quickTranslate();
    }
  });
  $('#quick-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#quick-out').textContent || '');
      setStatus(t('copied'));
    } catch {
      setStatus(t('copyFail'));
    }
  });
}

async function init() {
  applyI18n();
  bind();
  try { $('#ver').textContent = 'v' + chrome.runtime.getManifest().version; } catch { /* 忽略 */ }
  await getSettings();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab && tab.id;
  tabHost = tab && tab.url ? normalizeHost(tab.url) : '';
  render();
  await Promise.all([refreshState(), refreshCache(), refreshQuota()]);
}

init().catch((e) => setStatus(t('initFail', { e: e && e.message ? e.message : e })));
