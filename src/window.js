import {
  mergeSettings,
  LANGS,
  langShortName,
  PROVIDERS,
  providerDisplayName,
  getActiveLlm,
  profileDisplayName,
  smartTargetFor,
  targetForSystemLang
} from './lib.js';
import { t, applyI18n, uiLang } from './i18n.js';

const $ = (sel) => document.querySelector(sel);
const setStatus = (msg) => { $('#status').textContent = msg || ''; };

let settings = mergeSettings();
let llmReady = false;
let resizeTimer = 0;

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
  const sel = $('#provider');
  sel.innerHTML = '';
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
    sel.appendChild(opt);
  }
  sel.value = settings.provider;
}

/** 根据内容高度自动向下延伸独立窗口（不超屏幕底边，也不压扁用户手动拉高的尺寸） */
function scheduleWindowGrow() {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(async () => {
    try {
      if (!chrome.windows || !chrome.windows.getCurrent) return;
      const win = await chrome.windows.getCurrent();
      if (!win || win.id == null || win.state === 'maximized' || win.state === 'fullscreen') return;
      const wrap = document.querySelector('.wrap');
      const contentH = wrap ? wrap.getBoundingClientRect().height + 28 : document.documentElement.scrollHeight;
      const frameDelta = Math.max(0, window.outerHeight - window.innerHeight);
      const needed = Math.ceil(contentH + frameDelta + 6);
      const availBottom = (typeof screen !== 'undefined' && screen.availHeight ? screen.availHeight : 900) - Math.max(0, win.top || 0) - 24;
      const maxH = Math.max(400, availBottom);
      const targetH = Math.min(maxH, Math.max(400, needed));
      if (targetH > (win.height || 0) + 6) {
        await chrome.windows.update(win.id, { height: targetH });
      }
    } catch { /* 忽略 */ }
  }, 40);
}

function autoGrowInput() {
  const el = $('#src-input');
  el.style.height = 'auto';
  el.style.height = Math.max(110, el.scrollHeight) + 'px';
  $('#chars').textContent = String(el.value.length);
  scheduleWindowGrow();
}

function detectSpeechLang(text) {
  const s = String(text || '');
  if (/[\u3040-\u30ff]/.test(s)) return 'ja-JP';
  if (/[\uac00-\ud7af]/.test(s)) return 'ko-KR';
  if (/[\u0400-\u04ff]/.test(s)) return 'ru-RU';
  if ((s.match(/[\u4e00-\u9fff]/g) || []).length >= 2) return 'zh-CN';
  if (/[àâçéèêëîïôùûüÿœæ]/i.test(s)) return 'fr-FR';
  if (/[äöüß]/i.test(s)) return 'de-DE';
  if (/[áéíóúüñ¿¡]/i.test(s)) return 'es-ES';
  return 'en-US';
}

async function runTranslate(forceLlm = false) {
  const text = $('#src-input').value.trim();
  const out = $('#out');
  if (!text) {
    out.textContent = '';
    $('#copy').style.display = 'none';
    $('#refine').style.display = 'none';
    setStatus(t('emptyInput'));
    return;
  }

  const explicitSource = settings.source && settings.source !== 'auto' ? settings.source : '';
  const auto = explicitSource
    ? { code: settings.target, auto: false, label: '' }
    : smartTargetFor(text, settings.target, uiLang());

  const btn = $('#go');
  btn.disabled = true;
  btn.textContent = t('translating');
  out.textContent = '…';
  setStatus('');

  const msg = { type: 'translate', texts: [text] };
  if (explicitSource) msg.source = explicitSource;
  if (auto.code) msg.target = auto.code;
  if (forceLlm) msg.forceProvider = 'llm';

  try {
    const r = await chrome.runtime.sendMessage(msg);
    if (!r || !r.ok) {
      out.textContent = (r && r.error) || t('noContent');
      $('#copy').style.display = 'none';
      $('#refine').style.display = 'none';
    } else {
      if (typeof r.llmReady === 'boolean') llmReady = r.llmReady;
      const outText = (r.results && r.results[0]) || '';
      const wasSkipped = !!(r.skipped && r.skipped[0]);
      if (outText) {
        out.textContent = outText;
        $('#copy').style.display = 'inline-block';
        $('#refine').style.display = r.providerUsed !== 'llm' && llmReady ? 'inline-block' : 'none';
        if (r.llmFallback && r.llmFallback.toName) setStatus(t('llmFallbackNotice', { name: r.llmFallback.toName }));
        else if (auto.auto && auto.label) setStatus(t('autoDirection', { label: auto.label }));
      } else if (wasSkipped) {
        out.textContent = t('alreadyTarget');
        $('#copy').style.display = 'none';
        $('#refine').style.display = 'none';
      } else {
        out.textContent = t('noContent');
        $('#copy').style.display = 'none';
        $('#refine').style.display = 'none';
      }
    }
    scheduleWindowGrow();
  } catch {
    out.textContent = t('noBackend');
    $('#copy').style.display = 'none';
  } finally {
    btn.disabled = false;
    btn.textContent = t('goTranslate');
  }
}

async function loadDraftIfAny() {
  try {
    const got = await chrome.storage.local.get('quickDraft');
    const d = got && got.quickDraft;
    if (d && (Date.now() - (d.at || 0)) < 30000) {
      if (d.text) $('#src-input').value = d.text;
      if (d.out) {
        $('#out').textContent = d.out;
        $('#copy').style.display = 'inline-block';
      }
      await chrome.storage.local.remove('quickDraft');
      autoGrowInput();
    }
  } catch { /* 忽略 */ }
}

function bind() {
  $('#open-options').addEventListener('click', () => chrome.runtime.openOptionsPage());

  $('#provider').addEventListener('change', async (e) => {
    await saveSettings({ provider: e.target.value });
    setStatus(t('providerSwitched'));
  });

  $('#source').addEventListener('change', async (e) => {
    const nextSource = e.target.value;
    let nextTarget = settings.target;
    if (nextSource !== 'auto' && nextSource === nextTarget) {
      nextTarget = settings.source && settings.source !== 'auto' && settings.source !== nextSource
        ? settings.source
        : (nextSource === 'zh-CN' || nextSource === 'zh-TW' ? 'en' : (uiLang() === 'zh' ? 'zh-CN' : 'en'));
    }
    await saveSettings({ source: nextSource, target: nextTarget });
    renderLangPair();
    const lang = uiLang();
    setStatus(t('langPairSwitched', { from: langShortName(nextSource, lang), to: langShortName(nextTarget, lang) }));
  });

  $('#target').addEventListener('change', async (e) => {
    const nextTarget = e.target.value;
    let nextSource = settings.source || 'auto';
    if (nextSource !== 'auto' && nextSource === nextTarget) nextSource = settings.target;
    await saveSettings({ source: nextSource, target: nextTarget });
    renderLangPair();
    setStatus(t('langSwitched'));
  });

  $('#swap-lang').addEventListener('click', async () => {
    const curSrc = settings.source || 'auto';
    const curTgt = settings.target;
    const nextSource = curSrc === 'auto' ? curTgt : curTgt;
    const nextTarget = curSrc === 'auto'
      ? (curTgt === 'zh-CN' || curTgt === 'zh-TW' ? 'en' : (uiLang() === 'zh' ? 'zh-CN' : 'en'))
      : curSrc;
    await saveSettings({ source: nextSource, target: nextTarget });
    renderLangPair();
    const lang = uiLang();
    setStatus(t('langPairSwitched', { from: langShortName(nextSource, lang), to: langShortName(nextTarget, lang) }));
  });

  $('#src-input').addEventListener('input', autoGrowInput);
  $('#src-input').addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      runTranslate(false);
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      runTranslate(false);
    }
  });

  $('#go').addEventListener('click', () => runTranslate(false));
  $('#refine').addEventListener('click', () => runTranslate(true));

  $('#clear').addEventListener('click', () => {
    $('#src-input').value = '';
    $('#out').textContent = '';
    $('#copy').style.display = 'none';
    $('#refine').style.display = 'none';
    setStatus('');
    autoGrowInput();
    $('#src-input').focus();
  });

  $('#copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#out').textContent || '');
      setStatus(t('copied'));
    } catch {
      setStatus(t('copyFail'));
    }
  });

  $('#speak').addEventListener('click', () => {
    const text = $('#src-input').value.trim() || $('#out').textContent.trim();
    if (!text || typeof speechSynthesis === 'undefined') return;
    if (speechSynthesis.speaking) {
      speechSynthesis.cancel();
      return;
    }
    const utter = new SpeechSynthesisUtterance(text.slice(0, 800));
    utter.lang = detectSpeechLang(text);
    speechSynthesis.speak(utter);
  });

  // 弹窗再次点「独立翻译窗」时，直接把新草稿同步进已打开的窗口
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings && changes.settings.newValue) {
      settings = mergeSettings(changes.settings.newValue);
      renderLangPair();
      renderProviders();
    }
    if (changes.quickDraft && changes.quickDraft.newValue) {
      loadDraftIfAny();
    }
  });
}

async function init() {
  applyI18n();
  await getSettings();
  renderLangPair();
  renderProviders();
  bind();
  try {
    const st = await chrome.runtime.sendMessage({ type: 'stats' });
    if (st && st.ok) llmReady = !!st.llmReady;
  } catch { /* 忽略 */ }
  await loadDraftIfAny();
  autoGrowInput();
  $('#src-input').focus();
}

init().catch((e) => setStatus(t('initFail', { e: e && e.message ? e.message : e })));
