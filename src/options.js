import {
  mergeSettings,
  sanitizeImported,
  preserveLocalKeysOnImport,
  buildExportPayload,
  parseGlossaryFile,
  mergeGlossaryText,
  parseGlossaryUrls,
  getActiveLlm,
  getFallbackLlm,
  getFallbackCandidates,
  deleteLlmProfile,
  detectProviderLabel,
  profileDisplayName,
  createProfileId,
  hostOf,
  normalizeHost,
  setSiteRule,
  formatCostCny,
  LANGS,
  PROVIDERS,
  providerMeta,
  providerDisplayName,
  targetForSystemLang,
  buildDiagnosticInfo,
  buildFeedbackIssueUrl
} from './lib.js';
import { t, applyI18n, uiLang } from './i18n.js';

const $ = (sel) => document.querySelector(sel);

const PROVIDER_NOTE_KEYS = {
  mymemory: 'noteMymemory',
  google: 'noteGoogle',
  llm: 'noteLlm'
};

let settings = mergeSettings();
let saveTimer = 0;
let localKeyHost = '';
let editingProfileId = null; // null = 新增模式；字符串 = 编辑现有 id
let editorJsonMode = true;
let glossaryCache = {};

function flashSaved() {
  const el = $('#saved');
  el.classList.add('on');
  clearTimeout(flashSaved.t);
  flashSaved.t = setTimeout(() => el.classList.remove('on'), 1500);
}

async function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeSettings, 250);
}

/** 真正落盘（关页面/点测试/保存模型时立即落盘，别让最后一次改动丢掉） */
async function writeSettings() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  settings = mergeSettings(settings);
  await chrome.storage.local.set({ settings });
  refreshFeedbackLink();
  flashSaved();
}

function currentDiagContext() {
  let version = '';
  try { version = (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || ''; } catch { /* 忽略 */ }
  let rawLang = '';
  try { rawLang = (chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || ''; } catch { /* 忽略 */ }
  const uiLanguage = rawLang || (typeof navigator !== 'undefined' && navigator.language) || uiLang();
  const userAgent = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  return { version, uiLanguage, userAgent, settings };
}

function refreshFeedbackLink() {
  const a = $('#feedback-issue');
  if (!a) return;
  a.href = buildFeedbackIssueUrl({ ...currentDiagContext(), title: t('feedbackIssueTitle') });
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand && document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('copy failed');
}

window.addEventListener('pagehide', () => { if (saveTimer) writeSettings(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && saveTimer) writeSettings();
});

function renderLang() {
  const select = $('#target');
  select.innerHTML = '';
  for (const l of LANGS) {
    const o = document.createElement('option');
    o.value = l.code;
    o.textContent = l.name;
    select.appendChild(o);
  }
  select.value = settings.target;
}

function renderProviders() {
  const box = $('#providers');
  box.innerHTML = '';
  const lang = uiLang();
  for (const p of PROVIDERS) {
    const label = document.createElement('label');
    label.className = 'provider' + (settings.provider === p.id ? ' on' : '');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'provider';
    input.value = p.id;
    input.checked = settings.provider === p.id;
    const text = document.createElement('div');
    const name = document.createElement('b');
    name.textContent = providerDisplayName(p, lang);
    const note = document.createElement('span');
    note.textContent = PROVIDER_NOTE_KEYS[p.id] ? t(PROVIDER_NOTE_KEYS[p.id]) : '';
    text.append(name, note);
    label.append(input, text);
    input.addEventListener('change', () => {
      settings.provider = p.id;
      renderProviders();
      renderLlmBox();
      persist();
    });
    box.appendChild(label);
  }
}

function updateLocalKeyNote(urlStr) {
  const note = $('#local-key-note');
  if (!note) return;
  const curHost = hostOf(urlStr);
  if (localKeyHost && curHost && localKeyHost === curHost) {
    note.textContent = t('localKeyNote', { host: localKeyHost });
    note.style.display = 'block';
  } else {
    note.style.display = 'none';
  }
}

function updateAutoAliasHint() {
  const baseUrl = $('#base-url').value.trim();
  const model = $('#model').value.trim();
  const aliasInput = $('#profile-label');
  if (!baseUrl) {
    aliasInput.placeholder = t('profileAliasPlaceholder');
    return;
  }
  const detected = detectProviderLabel(baseUrl, model, uiLang());
  aliasInput.placeholder = t('profileAliasAuto', { name: detected });
}

function renderLlmBox() {
  $('#llm-box').classList.toggle('show', settings.provider === 'llm');
  const select = $('#llm-profile-select');
  const fbSelect = $('#llm-fallback-select');
  select.innerHTML = '';
  fbSelect.innerHTML = '';
  const profiles = settings.llmProfiles || [];
  const lang = uiLang();

  const noneFbOpt = document.createElement('option');
  noneFbOpt.value = '';
  noneFbOpt.textContent = t('llmFallbackNone');
  fbSelect.appendChild(noneFbOpt);

  if (!profiles.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = t('llmProfileNone');
    select.appendChild(opt);
    select.value = '';
    fbSelect.value = '';
    fbSelect.disabled = true;
    $('#llm-edit').style.display = 'none';
    $('#llm-delete').style.display = 'none';
    return;
  }

  for (const p of profiles) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = profileDisplayName(p, profiles, lang);
    select.appendChild(opt);
  }
  const active = getActiveLlm(settings);
  select.value = active ? active.id : profiles[0].id;

  // 备用模型下拉：自动排除当前首选模型，避免自己回退自己
  const candidates = getFallbackCandidates(settings);
  for (const p of candidates) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = profileDisplayName(p, profiles, lang);
    fbSelect.appendChild(opt);
  }
  const fallback = getFallbackLlm(settings);
  fbSelect.value = fallback ? fallback.id : '';
  fbSelect.disabled = candidates.length === 0;

  $('#llm-edit').style.display = 'inline-block';
  $('#llm-delete').style.display = 'inline-block';
}

function openEditor(profile) {
  editingProfileId = profile ? profile.id : null;
  $('#base-url').value = profile ? (profile.baseUrl || '') : '';
  $('#model').value = profile ? (profile.model || '') : '';
  $('#api-key').value = profile ? (profile.apiKey || '') : '';
  // 若与自动识别名完全一致，留空方便换地址时继续自动识别
  const autoName = profile ? detectProviderLabel(profile.baseUrl, profile.model, uiLang()) : '';
  $('#profile-label').value = profile && profile.label && profile.label !== autoName ? profile.label : '';
  editorJsonMode = profile ? profile.jsonMode !== false : true;
  $('#json-mode').classList.toggle('on', editorJsonMode);
  $('#llm-editor-err').textContent = '';
  updateAutoAliasHint();
  updateLocalKeyNote($('#base-url').value);
  $('#llm-editor').style.display = 'grid';
  $('#base-url').focus();
}

function closeEditor() {
  editingProfileId = null;
  $('#llm-editor').style.display = 'none';
  $('#llm-editor-err').textContent = '';
}

function renderStylePreview() {
  const pv = $('#style-preview');
  if (pv) pv.dataset.pv = settings.trStyle || 'border';
}

function renderSwitches() {
  $('#auto').classList.toggle('on', !!settings.auto);
  $('#visible').classList.toggle('on', settings.visibleOnly !== false);
  $('#bubble').classList.toggle('on', settings.selectionBubble !== false);
  $('#input-translate').classList.toggle('on', settings.inputTranslate !== false);
  $('#currency').classList.toggle('on', settings.autoCurrency !== false);
  $('#auto-fallback').classList.toggle('on', settings.autoFallback !== false);
  $('#mode').value = settings.mode;
  $('#tr-style').value = settings.trStyle || 'border';
  $('#tone').value = settings.tone || 'default';
  $('#glossary').value = settings.glossary || '';
  renderStylePreview();
}

function fmtTimeShort(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

function renderGlossaryUrls() {
  const box = $('#glossary-url-list');
  if (!box) return;
  box.innerHTML = '';
  const urls = Array.isArray(settings.glossaryUrls) ? settings.glossaryUrls : [];
  if (!urls.length) {
    const p = document.createElement('p');
    p.className = 'note';
    p.textContent = t('glossaryUrlEmpty');
    box.appendChild(p);
    return;
  }
  for (const url of urls) {
    const info = glossaryCache[url] || {};
    const row = document.createElement('div');
    row.className = 'glossary-url-row';

    const left = document.createElement('div');
    left.className = 'glossary-url-info';
    const uEl = document.createElement('div');
    uEl.className = 'glossary-url-text';
    uEl.textContent = url;
    uEl.title = url;
    const metaEl = document.createElement('div');
    metaEl.className = 'glossary-url-meta';
    metaEl.textContent = info.updatedAt
      ? t('glossaryUrlMeta', { n: info.count || 0, t: fmtTimeShort(info.updatedAt) })
      : t('glossaryUrlNever');
    left.append(uEl, metaEl);
    if (info.error) {
      const errEl = document.createElement('div');
      errEl.className = 'glossary-url-err';
      errEl.textContent = t('glossaryUrlErr', { e: info.error });
      left.appendChild(errEl);
    }

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'btn';
    refreshBtn.textContent = t('glossaryUrlRefreshBtn');
    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      refreshBtn.textContent = t('glossaryUrlFetching');
      try {
        const r = await chrome.runtime.sendMessage({ type: 'glossary:fetch', url });
        if (r && r.cache) glossaryCache = r.cache;
      } catch { /* 忽略 */ }
      renderGlossaryUrls();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-danger-ghost';
    delBtn.textContent = t('glossaryUrlRemoveBtn');
    delBtn.addEventListener('click', async () => {
      settings.glossaryUrls = (settings.glossaryUrls || []).filter((u) => u !== url);
      await writeSettings();
      try {
        const r = await chrome.runtime.sendMessage({ type: 'glossary:remove-cache', url });
        if (r && r.cache) glossaryCache = r.cache;
      } catch { /* 忽略 */ }
      renderGlossaryUrls();
    });

    row.append(left, refreshBtn, delBtn);
    box.appendChild(row);
  }
}

async function refreshGlossaryCache() {
  try {
    const r = await chrome.runtime.sendMessage({ type: 'glossary:cache' });
    if (r && r.ok && r.cache) glossaryCache = r.cache;
  } catch { /* 忽略 */ }
  renderGlossaryUrls();
}

function renderSiteRules() {
  const box = $('#site-rules-list');
  if (!box) return;
  box.innerHTML = '';
  const entries = Object.entries(settings.siteRules || {}).sort((a, b) => a[0].localeCompare(b[0]));
  if (!entries.length) {
    const p = document.createElement('p');
    p.className = 'note';
    p.textContent = t('siteEmpty');
    box.appendChild(p);
    return;
  }
  for (const [host, rule] of entries) {
    const chip = document.createElement('span');
    chip.className = 'site-chip';
    const domain = document.createElement('span');
    domain.textContent = host;
    const tag = document.createElement('span');
    tag.className = 'tag ' + rule;
    tag.textContent = rule === 'auto' ? t('siteTagAuto') : t('siteTagNever');
    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '×';
    del.addEventListener('click', () => {
      settings.siteRules = setSiteRule(settings, host, '');
      renderSiteRules();
      persist();
    });
    chip.append(domain, tag, del);
    box.appendChild(chip);
  }
}

async function refreshQuota() {
  const box = $('#quota-note');
  try {
    const r = await chrome.runtime.sendMessage({ type: 'quota:get' });
    if (r && r.ok && r.cooling) {
      const when = new Date(r.until);
      const hhmm = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
      const meta = providerMeta(r.provider);
      const name = providerDisplayName(meta, uiLang());
      $('#quota-text').textContent = r.llmReady
        ? t('quotaLlmOpts', { name, t: hhmm })
        : t('quotaNoKeyOpts', { name, t: hhmm });
      box.style.display = 'flex';
    } else {
      box.style.display = 'none';
    }
  } catch {
    box.style.display = 'none';
  }
}

function fmtTokens(n) {
  const num = Number(n) || 0;
  if (num >= 1e6) return (num / 1e6).toFixed(2) + 'M';
  if (num >= 1e3) return (num / 1e3).toFixed(1) + 'K';
  return String(num);
}

async function refreshCacheNote() {
  try {
    const r = await chrome.runtime.sendMessage({ type: 'stats' });
    if (r && r.ok) {
      const u = r.usage || { today: {}, total: {} };
      const todayTokens = (u.today.promptTokens || 0) + (u.today.completionTokens || 0);
      const totalTokens = (u.total.promptTokens || 0) + (u.total.completionTokens || 0);
      const hits = u.total.cacheHits || 0;

      $('#stat-today-cost').textContent = formatCostCny(u.today.costCny || 0);
      $('#stat-today-sub').textContent = t('statTokensFmt', { t: fmtTokens(todayTokens), n: u.today.llmRequests || 0 });
      $('#stat-total-cost').textContent = formatCostCny(u.total.costCny || 0);
      $('#stat-total-sub').textContent = t('statTokensFmt', { t: fmtTokens(totalTokens), n: u.total.llmRequests || 0 });
      $('#stat-cache-hits').textContent = t('statHitsVal', { hits });
      $('#stat-cache-sub').textContent = t('statHitsFmt', { n: r.cached || 0 });
    }
  } catch {
    $('#cache-out').textContent = t('cacheNoteFail');
  }
}

function bind() {
  $('#target').addEventListener('change', (e) => {
    settings.target = e.target.value;
    persist();
  });
  $('#mode').addEventListener('change', (e) => {
    settings.mode = e.target.value;
    persist();
  });
  $('#tr-style').addEventListener('change', (e) => {
    settings.trStyle = e.target.value;
    renderStylePreview();
    persist();
  });
  $('#tone').addEventListener('change', (e) => {
    settings.tone = e.target.value;
    persist();
  });
  $('#glossary').addEventListener('input', (e) => {
    settings.glossary = e.target.value;
    persist();
  });

  // ---- 术语表本地文件导入（.txt / .csv / .tsv） ----
  $('#glossary-import').addEventListener('click', () => $('#glossary-file').click());
  $('#glossary-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    const out = $('#glossary-import-out');
    if (!file) return;
    try {
      const content = await file.text();
      const entries = parseGlossaryFile(content, file.name);
      if (!entries.length) {
        out.className = 'inline-out err';
        out.textContent = t('glossaryImportEmpty');
        return;
      }
      const merged = mergeGlossaryText(settings.glossary || '', entries);
      settings.glossary = merged.text;
      $('#glossary').value = merged.text;
      await writeSettings();
      out.className = 'inline-out ok';
      out.textContent = t('glossaryImportOk', { added: merged.addedCount, skipped: merged.skippedCount });
    } catch (err) {
      out.className = 'inline-out err';
      out.textContent = t('glossaryImportFail', { e: err && err.message });
    } finally {
      e.target.value = '';
    }
  });

  // ---- 术语表远程链接订阅（自动转换 GitHub/Gist 链接，支持逗号/换行批量添加） ----
  async function addGlossaryUrls() {
    const raw = $('#glossary-url-input').value;
    const out = $('#glossary-url-out');
    const parsed = parseGlossaryUrls(raw, uiLang());
    if (!parsed.urls.length) {
      out.className = 'inline-out err';
      out.textContent = (parsed.errors && parsed.errors[0] && parsed.errors[0].error) || t('glossaryUrlBad');
      return;
    }
    const existing = Array.isArray(settings.glossaryUrls) ? settings.glossaryUrls.slice() : [];
    for (const u of parsed.urls) {
      if (!existing.includes(u)) existing.push(u);
    }
    settings.glossaryUrls = existing.slice(0, 30);
    $('#glossary-url-input').value = '';
    await writeSettings();
    renderGlossaryUrls();

    const addBtn = $('#glossary-url-add');
    addBtn.disabled = true;
    addBtn.textContent = t('glossaryUrlFetching');
    out.className = 'inline-out';
    out.textContent = t('glossaryUrlFetching');
    try {
      const r = await chrome.runtime.sendMessage({ type: 'glossary:fetch', urls: parsed.urls });
      if (r && r.cache) glossaryCache = r.cache;
      const results = (r && r.results) || [];
      const okCount = results.filter((x) => x.ok).length;
      out.className = okCount === parsed.urls.length && !parsed.invalid.length ? 'inline-out ok' : 'inline-out err';
      const baseMsg = parsed.convertedCount > 0
        ? t('glossaryUrlAddedConverted', { ok: okCount, total: parsed.urls.length })
        : t('glossaryUrlAdded', { ok: okCount, total: parsed.urls.length });
      out.textContent = parsed.errors && parsed.errors.length
        ? `${baseMsg}（${parsed.errors[0].error}）`
        : baseMsg;
    } catch {
      out.className = 'inline-out err';
      out.textContent = t('backendDown');
    } finally {
      addBtn.disabled = false;
      addBtn.textContent = t('glossaryUrlAddBtn');
      renderGlossaryUrls();
    }
  }

  $('#glossary-url-add').addEventListener('click', addGlossaryUrls);
  $('#glossary-url-input').addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      addGlossaryUrls();
    }
  });
  $('#auto').addEventListener('click', () => {
    settings.auto = !settings.auto;
    renderSwitches();
    persist();
  });
  $('#visible').addEventListener('click', () => {
    settings.visibleOnly = !settings.visibleOnly;
    renderSwitches();
    persist();
  });
  $('#bubble').addEventListener('click', () => {
    settings.selectionBubble = !settings.selectionBubble;
    renderSwitches();
    persist();
  });
  $('#input-translate').addEventListener('click', () => {
    settings.inputTranslate = settings.inputTranslate === false;
    renderSwitches();
    persist();
  });
  $('#currency').addEventListener('click', () => {
    settings.autoCurrency = settings.autoCurrency === false;
    renderSwitches();
    persist();
    refreshRateNote();
  });

  // ---- 已配置大模型列表（首选模型 / 备用模型 / 添加 / 编辑 / 删除） ----
  $('#llm-profile-select').addEventListener('change', async (e) => {
    const id = e.target.value;
    if (!id) return;
    settings.activeLlmId = id;
    settings.activeLlmProfileId = id;
    if (settings.fallbackLlmProfileId === id) settings.fallbackLlmProfileId = '';
    closeEditor();
    await writeSettings();
    renderLlmBox();
    refreshQuota();
  });

  $('#llm-fallback-select').addEventListener('change', async (e) => {
    const id = e.target.value || '';
    settings.fallbackLlmProfileId = id && id !== settings.activeLlmId ? id : '';
    await writeSettings();
    renderLlmBox();
  });

  $('#llm-add').addEventListener('click', () => {
    openEditor(null);
  });

  $('#llm-edit').addEventListener('click', () => {
    const active = getActiveLlm(settings);
    if (active) openEditor(active);
  });

  $('#llm-delete').addEventListener('click', async () => {
    const active = getActiveLlm(settings);
    if (!active) return;
    const name = profileDisplayName(active, settings.llmProfiles, uiLang());
    settings = deleteLlmProfile(settings, active.id);
    closeEditor();
    await writeSettings();
    renderLlmBox();
    refreshQuota();
    $('#test-out').className = '';
    $('#test-out').textContent = t('llmDeletedProfile', { name });
  });

  $('#base-url').addEventListener('input', () => {
    updateAutoAliasHint();
    updateLocalKeyNote($('#base-url').value);
  });
  $('#model').addEventListener('input', () => {
    updateAutoAliasHint();
  });
  $('#json-mode').addEventListener('click', () => {
    editorJsonMode = !editorJsonMode;
    $('#json-mode').classList.toggle('on', editorJsonMode);
  });
  $('#llm-cancel').addEventListener('click', closeEditor);

  $('#llm-save').addEventListener('click', async () => {
    const baseUrl = $('#base-url').value.trim();
    const model = $('#model').value.trim();
    const apiKey = $('#api-key').value.trim();
    const customLabel = $('#profile-label').value.trim();
    const errEl = $('#llm-editor-err');

    if (!/^https?:\/\/.+/i.test(baseUrl) || !hostOf(baseUrl)) {
      errEl.textContent = t('llmNeedBaseUrl');
      $('#base-url').focus();
      return;
    }
    if (!model) {
      errEl.textContent = t('llmNeedModel');
      $('#model').focus();
      return;
    }
    errEl.textContent = '';

    const label = customLabel || detectProviderLabel(baseUrl, model, uiLang());
    const id = editingProfileId || createProfileId();
    const entry = { id, label, baseUrl, apiKey, model, jsonMode: editorJsonMode };

    const profiles = (settings.llmProfiles || []).slice();
    const idx = profiles.findIndex((p) => p.id === id);
    if (idx >= 0) profiles[idx] = entry;
    else profiles.push(entry);

    settings.llmProfiles = profiles;
    settings.activeLlmId = id;
    settings.activeLlmProfileId = id;
    if (settings.fallbackLlmProfileId === id) settings.fallbackLlmProfileId = '';
    settings.provider = 'llm';
    closeEditor();
    await writeSettings();
    renderProviders();
    renderLlmBox();
    refreshQuota();
    $('#test-out').className = 'ok';
    $('#test-out').textContent = t('llmSavedProfile', { name: profileDisplayName(entry, settings.llmProfiles, uiLang()) });
  });

  // ---- 站点规则 ----
  function addSiteRule() {
    const raw = $('#site-host-input').value;
    const host = normalizeHost(raw);
    const out = $('#site-out');
    if (!host) {
      out.className = 'err';
      out.textContent = t('siteBadHost');
      return;
    }
    const rule = $('#site-rule-select').value;
    settings.siteRules = setSiteRule(settings, host, rule);
    $('#site-host-input').value = '';
    out.textContent = '';
    renderSiteRules();
    persist();
  }
  $('#site-rule-add').addEventListener('click', addSiteRule);
  $('#site-host-input').addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      addSiteRule();
    }
  });

  $('#auto-fallback').addEventListener('click', () => {
    settings.autoFallback = settings.autoFallback === false;
    $('#auto-fallback').classList.toggle('on', settings.autoFallback !== false);
    persist();
    refreshQuota();
  });
  $('#quota-clear').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'quota:clear' });
    await refreshQuota();
    $('#test-out').className = 'ok';
    $('#test-out').textContent = t('switchedToFree');
  });

  $('#test').addEventListener('click', async () => {
    const out = $('#test-out');
    out.className = '';
    out.textContent = t('testing');
    await writeSettings();
    try {
      const r = await chrome.runtime.sendMessage({ type: 'test' });
      if (r && r.ok) {
        out.className = 'ok';
        const parts = [];
        if (r.fallback) parts.push(t('testFallbackExtra'));
        if (r.llmFallback && r.llmFallback.toName) parts.push(t('testLlmFallbackExtra', { name: r.llmFallback.toName }));
        out.textContent = t('testOk', { ms: r.ms, sample: r.sample, extra: parts.join('') });
        refreshCacheNote();
        refreshQuota();
      } else {
        out.className = 'err';
        out.textContent = (r && r.error) || t('testFailText');
      }
    } catch {
      out.className = 'err';
      out.textContent = t('backendDown');
    }
  });

  $('#clear-cache').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'cache:clear' });
    await refreshCacheNote();
    $('#cache-out').className = 'ok';
    $('#cache-out').textContent = t('cacheCleared');
  });

  $('#reset-usage').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'usage:reset' });
    await refreshCacheNote();
    $('#cache-out').className = 'ok';
    $('#cache-out').textContent = t('usageResetDone');
  });

  // ---- 备份 / 迁移 ----
  $('#export-settings').addEventListener('click', async () => {
    const out = $('#io-out');
    try {
      const includeKeys = !!($('#export-include-keys') && $('#export-include-keys').checked);
      const payload = buildExportPayload(settings, new Date(), { includeKeys });
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = uiLang() === 'zh' ? `鲸译设置-${stamp}.json` : `whale-translator-settings-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      out.className = 'ok';
      out.textContent = includeKeys ? t('exported') : t('exportedSafe');
    } catch (e) {
      out.className = 'err';
      out.textContent = t('exportFail', { e: e && e.message });
    }
  });

  $('#import-settings').addEventListener('click', () => $('#import-file').click());

  $('#import-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    const out = $('#io-out');
    if (!file) return;
    try {
      const text = await file.text();
      const imported = sanitizeImported(JSON.parse(text));
      const { settings: merged, keptCount } = preserveLocalKeysOnImport(imported, settings);
      settings = merged;
      await chrome.storage.local.set({ settings });
      closeEditor();
      renderLang();
      renderProviders();
      renderLlmBox();
      renderSwitches();
      renderSiteRules();
      renderGlossaryUrls();
      refreshFeedbackLink();
      flashSaved();
      out.className = 'ok';
      out.textContent = keptCount > 0 ? t('importedKeptKeys') : t('imported');
    } catch (err) {
      out.className = 'err';
      out.textContent = t('importFail', { e: err && err.message });
    } finally {
      e.target.value = '';
    }
  });

  // ---- 底部页脚：问题反馈与脱敏诊断信息 ----
  $('#feedback-issue').addEventListener('click', () => {
    refreshFeedbackLink();
  });

  $('#copy-diag').addEventListener('click', async () => {
    const out = $('#diag-out');
    const text = buildDiagnosticInfo(currentDiagContext());
    try {
      await copyTextToClipboard(text);
      out.className = 'inline-out ok';
      out.textContent = t('copyDiagOk');
    } catch {
      out.className = 'inline-out err';
      out.textContent = t('copyDiagFail');
    }
    clearTimeout(copyTextToClipboard.t);
    copyTextToClipboard.t = setTimeout(() => { out.textContent = ''; }, 3000);
  });
}

async function init() {
  applyI18n();
  try {
    const ver = chrome.runtime.getManifest().version;
    $('#ver').textContent = 'v' + ver;
    $('#ver').title = t('verTitle');
  } catch { /* 忽略 */ }
  const stored = await chrome.storage.local.get('settings');
  settings = mergeSettings(stored.settings);
  if (!stored.settings || !stored.settings.target) {
    settings.target = targetForSystemLang(chrome.i18n.getUILanguage());
  }
  renderLang();
  renderProviders();
  renderLlmBox();
  renderSwitches();
  renderSiteRules();
  renderGlossaryUrls();
  refreshFeedbackLink();
  bind();
  refreshCacheNote();
  refreshQuota();
  refreshGlossaryCache();
  checkLocalKey();
  refreshRateNote();
}

async function refreshRateNote() {
  const note = $('#rate-note');
  if (!note) return;
  if (settings.autoCurrency === false) {
    note.style.display = 'none';
    return;
  }
  try {
    const r = await chrome.runtime.sendMessage({ type: 'rates:info' });
    if (r && r.ok && r.okRate && r.at) {
      const d = new Date(r.at);
      const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      note.textContent = t('rateUpdated', { date: dateStr, source: r.source });
      note.style.display = 'block';
    } else {
      note.textContent = t('rateFail');
      note.style.display = 'block';
    }
  } catch {
    note.style.display = 'none';
  }
}

async function checkLocalKey() {
  try {
    const res = await fetch(chrome.runtime.getURL('key.local.json'), { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.apiKey) {
      localKeyHost = hostOf(data.baseUrl || 'https://api.deepseek.com/v1');
      if ($('#llm-editor').style.display !== 'none') {
        updateLocalKeyNote($('#base-url').value);
      }
    }
  } catch { /* 没有就没有 */ }
}

init().catch((e) => {
  $('#test-out').className = 'err';
  $('#test-out').textContent = t('initFail', { e: e && e.message });
});
