// content.js —— 页面侧：TreeWalker 高效找段落、增量监听、双语样式、纯译文保链、
// 单段大模型精翻、输入框三连空格翻译、划词词典/朗读/固定/拖拽卡片。
// 注：内容脚本是普通脚本，不能 import，所以轻量工具内联维护。
(() => {
  if (window.__whaleTranslateLoaded) return;
  window.__whaleTranslateLoaded = true;

  const DEFAULTS = {
    provider: 'mymemory',
    target: 'zh-CN',
    mode: 'bilingual',
    trStyle: 'border',
    auto: false,
    visibleOnly: true,
    selectionBubble: true,
    inputTranslate: true,
    siteRules: {},
    siteModes: {}
  };

  // 这些标签整棵子树跳过
  const SKIP_SELECTOR = [
    'script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'embed',
    'textarea', 'input', 'select', 'option', 'pre', 'code', 'kbd', 'samp', 'var', 'math',
    '[translate="no"]', '.notranslate', '.ct-tr', '.ct-orig', '.ct-links',
    '[contenteditable="true"]', '[role="textbox"]'
  ].join(',');

  const MIN_LEN = 2;
  const MAX_BATCH_CHARS = 2400;
  const MAX_BATCH_ITEMS = 24;

  // ------------------------------------------------------------------ 轻量界面多语言

  const CT_DICT = {
    zh: {
      hudPrefix: '译',
      stopTitle: '停止',
      stoppedToast: '已停止，译文保留；再按 Alt+T 可还原',
      restoredToast: '已还原原文',
      bubbleText: '译',
      bubbleTitle: '翻译选中文字',
      cardTitle: '译文',
      cardDictTitle: '词典',
      copy: '复制',
      copied: '已复制',
      copyFail: '复制失败，手动选一下吧',
      translating: '翻译中…',
      alreadyTarget: '这段已经是目标语言了',
      noContent: '接口没返回内容，换个接口或重试',
      fail: '翻译失败',
      reloadedTip: '扩展刚更新过，这个页面里的脚本已经失效，刷新一下就好',
      reloadBtn: '刷新页面',
      backendDown: '扩展后台没响应，刷新一下页面再试',
      goSettings: '去设置',
      fallbackToast: '免费额度用完了，已自动切到大模型继续翻（设置里可以关掉）',
      llmFallbackToast: '已自动切换至备用：{name}',
      batchSkipToast: '有 {n} 段没翻成（{msg}），先跳过继续翻剩下的',
      refineText: '✨ 精翻',
      refineTitle: '用大模型精翻这一段',
      refineDone: '已用大模型精翻',
      pinTitle: '固定卡片（滚动和点击外部不收起）',
      speakTitle: '朗读原文',
      stopSpeakTitle: '停止朗读',
      noTts: '当前浏览器不支持语音朗读',
      inputTranslating: '正在翻译输入框…',
      inputDone: '已替换输入框内容',
      undo: '撤销',
      exampleLabel: '例句：'
    },
    en: {
      hudPrefix: 'Tr',
      stopTitle: 'Stop',
      stoppedToast: 'Stopped (translations kept; press Alt+T to restore)',
      restoredToast: 'Restored original text',
      bubbleText: '译',
      bubbleTitle: 'Translate selection',
      cardTitle: 'Translation',
      cardDictTitle: 'Dictionary',
      copy: 'Copy',
      copied: 'Copied',
      copyFail: 'Copy failed — select manually',
      translating: 'Translating…',
      alreadyTarget: 'Already in target language',
      noContent: 'Provider returned nothing — try again',
      fail: 'Translation failed',
      reloadedTip: 'Extension updated — reload this page to reconnect',
      reloadBtn: 'Reload',
      backendDown: 'Extension background did not respond — reload page',
      goSettings: 'Settings',
      fallbackToast: 'Free quota used up — switched to LLM automatically',
      llmFallbackToast: 'Auto-switched to fallback: {name}',
      batchSkipToast: 'Skipped {n} blocks ({msg}), continuing…',
      refineText: '✨ AI',
      refineTitle: 'Refine this block with LLM',
      refineDone: 'Refined with LLM',
      pinTitle: 'Pin card (keep open on scroll / click outside)',
      speakTitle: 'Read aloud',
      stopSpeakTitle: 'Stop reading',
      noTts: 'Speech synthesis is not supported here',
      inputTranslating: 'Translating input…',
      inputDone: 'Input translated',
      undo: 'Undo',
      exampleLabel: 'Example: '
    },
    fr: {
      hudPrefix: 'Tr',
      stopTitle: 'Arrêter',
      stoppedToast: 'Arrêté (traductions conservées ; Alt+T pour rétablir)',
      restoredToast: 'Texte original rétabli',
      bubbleText: '译',
      bubbleTitle: 'Traduire la sélection',
      cardTitle: 'Traduction',
      cardDictTitle: 'Dictionnaire',
      copy: 'Copier',
      copied: 'Copié',
      copyFail: 'Copie impossible — sélectionnez manuellement',
      translating: 'Traduction…',
      alreadyTarget: 'Déjà dans la langue cible',
      noContent: 'Aucune réponse du fournisseur',
      fail: 'Échec de la traduction',
      reloadedTip: 'Extension mise à jour — rechargez la page',
      reloadBtn: 'Recharger',
      backendDown: 'L’arrière-plan ne répond pas — rechargez la page',
      goSettings: 'Paramètres',
      fallbackToast: 'Quota gratuit épuisé — bascule automatique vers le LLM',
      llmFallbackToast: 'Bascule auto vers le secours : {name}',
      batchSkipToast: '{n} blocs ignorés ({msg}), suite en cours…',
      refineText: '✨ IA',
      refineTitle: 'Affiner ce paragraphe avec le LLM',
      refineDone: 'Affiné par le LLM',
      pinTitle: 'Épingler la carte',
      speakTitle: 'Lire à voix haute',
      stopSpeakTitle: 'Arrêter la lecture',
      noTts: 'Synthèse vocale non disponible',
      inputTranslating: 'Traduction du champ…',
      inputDone: 'Champ traduit',
      undo: 'Annuler',
      exampleLabel: 'Exemple : '
    }
  };

  function uiLang() {
    let raw = '';
    try { raw = (chrome && chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || ''; } catch { /* 忽略 */ }
    if (!raw) raw = (typeof navigator !== 'undefined' && navigator.language) || 'zh';
    if (/^zh/i.test(raw)) return 'zh';
    if (/^fr/i.test(raw)) return 'fr';
    return 'en';
  }

  function ct(key, vars) {
    const dict = CT_DICT[uiLang()] || CT_DICT.zh;
    let s = dict[key] ?? CT_DICT.zh[key] ?? key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
    }
    return s;
  }

  // ------------------------------------------------------------------ 状态

  let settings = { ...DEFAULTS };
  let active = false;
  let queue = [];
  const queued = new Set();
  let observed = new WeakSet();
  const texts = new WeakMap();
  const blockMeta = new WeakMap(); // trEl -> { el, origText, providerUsed, refined }
  let llmReadyState = false;
  let pumping = false;
  let pumpTimer = 0;
  let io = null;
  let mo = null;
  let moTimer = 0;
  const pendingRoots = new Set();
  let fallbackNoticed = false;
  let llmFallbackNoticed = false;
  let warnedBatch = false;
  let runToken = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const stats = { total: 0, done: 0, failed: 0 };

  const currentHost = () => (location.hostname || '').toLowerCase().replace(/\.+$/, '');

  function effectiveMode() {
    const h = currentHost();
    const sm = settings.siteModes && h ? settings.siteModes[h] : '';
    return sm === 'only' || sm === 'bilingual' ? sm : settings.mode;
  }

  function shouldAutoForPage() {
    const h = currentHost();
    const rule = settings.siteRules && h ? settings.siteRules[h] : '';
    if (rule === 'never') return false;
    if (rule === 'auto') return true;
    return !!settings.auto;
  }

  function syncStyleAttr() {
    const style = settings.trStyle || 'border';
    if (document.documentElement) {
      document.documentElement.dataset.ctStyle = style;
    }
  }

  // ------------------------------------------------------------------ 文本判断（与 lib.js 保持一致）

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

  function looksTranslated(text, target) {
    const s = String(text || '').trim();
    if (!s) return true;
    if (!LETTER_RE.test(s)) return true;

    const cjk = countOf(s, CJK_RE);
    const kana = countOf(s, KANA_RE);
    const hangul = countOf(s, HANGUL_RE);
    const cyrillic = countOf(s, CYRILLIC_RE);
    const latin = countOf(s, LATIN_RE);

    if (target === 'zh-CN' || target === 'zh-TW') {
      if (hangul > 0) return false;
      if (kana >= 2 || (kana >= 1 && cjk <= 30)) return false;
      return cjk >= 2 && cjk * 2 >= latin && cjk >= cyrillic * 2;
    }
    if (target === 'ja') return kana >= 2 && kana + cjk >= latin * 2 && hangul === 0;
    if (target === 'ko') return hangul >= 2 && hangul * 2 >= latin && hangul >= cjk;
    if (target === 'ru') return cyrillic >= 3 && cyrillic >= latin * 2;
    if (target === 'en') {
      if (cjk > 0 || kana > 0 || hangul > 0 || cyrillic > 0) {
        return latin >= 4 && latin >= (cjk + kana + hangul + cyrillic) * 3;
      }
      if (countOf(s, FR_MARK_RE) + countOf(s, DE_MARK_RE) + countOf(s, ES_MARK_RE) >= 2) return false;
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

  function isSingleWord(text) {
    const s = String(text || '').trim();
    return /^[A-Za-z\u00c0-\u024f](?:[A-Za-z\u00c0-\u024f'-]{0,34}[A-Za-z\u00c0-\u024f])?$/.test(s) && s.length >= 2;
  }

  function normalize(text) {
    return String(text || '')
      .replace(/[ \t\u00a0\u200b]+/g, ' ')
      .replace(/ ?\n ?/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // ------------------------------------------------------------------ 找段落（TreeWalker 优化）

  function isVisible(el) {
    if (!el.isConnected) return false;
    const rects = el.getClientRects();
    if (!rects.length) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false;
    return true;
  }

  function isInlineDisplay(display) {
    return display === 'inline' || display === 'contents';
  }

  /** 里面有没有带文字的块级子元素（<a> 包一排 div 这种要当块看） */
  function hasBlockChild(el) {
    for (const c of el.children) {
      if (c.classList.contains('ct-tr') || c.classList.contains('ct-orig') || c.classList.contains('ct-links')) continue;
      const d = getComputedStyle(c).display;
      if (!isInlineDisplay(d) && c.textContent.trim().length >= MIN_LEN) return true;
    }
    return false;
  }

  /** 元素是不是「最内层的文字块」：没有带文字的块级子元素 */
  function isLeafTextBlock(el) {
    if (!el.firstChild) return false;
    if (el.childElementCount === 0) return el.textContent.trim().length >= MIN_LEN;

    let sawInlineText = false;
    for (const node of el.childNodes) {
      if (node.nodeType === 3) {
        if (node.nodeValue.trim()) sawInlineText = true;
        continue;
      }
      if (node.nodeType !== 1) continue;
      const child = node;
      if (child.classList.contains('ct-tr') || child.classList.contains('ct-orig') || child.classList.contains('ct-links')) continue;
      const display = getComputedStyle(child).display;
      const inlineish = isInlineDisplay(display) && !hasBlockChild(child);
      if (inlineish) {
        if (child.textContent.trim()) sawInlineText = true;
      } else if (child.textContent.trim().length >= MIN_LEN) {
        return false;
      }
    }
    return sawInlineText;
  }

  function extractText(el) {
    const raw = el.innerText != null ? el.innerText : el.textContent;
    return normalize(raw);
  }

  function tryCollectElement(el, list) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return;
    if (el.hasAttribute('data-ct-done') || observed.has(el) || queued.has(el)) return;
    if (el.id === 'whale-translate-host') return;
    if (el.closest(SKIP_SELECTOR)) return;
    if (isInlineDisplay(getComputedStyle(el).display) && !hasBlockChild(el)) return;
    if (!isLeafTextBlock(el)) return;
    if (!isVisible(el)) return;
    const text = extractText(el);
    if (text.length < MIN_LEN || text.length > 12000) return;
    if (looksTranslated(text, settings.target)) return;
    list.push({ el, text });
  }

  function collectBlocks(root) {
    const base = root && root.nodeType === 1 ? root : document.body;
    if (!base || !base.isConnected) return [];
    if (base.id === 'whale-translate-host' || base.closest(SKIP_SELECTOR) || base.closest('[data-ct-done]')) {
      return [];
    }
    const list = [];

    // 根节点自身也可能是文字块
    if (base.matches && base.matches('body, main, article, section, div, p, li, h1, h2, h3, h4, h5, h6, td, th, dd, dt, blockquote, figcaption, span, a')) {
      tryCollectElement(base, list);
    }

    // 用 TreeWalker 整棵跳过 SKIP_SELECTOR / 已翻子树，避免 querySelectorAll('*') 遍历 svg/code 等大量节点
    const walker = document.createTreeWalker(base, NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        if (node.id === 'whale-translate-host') return NodeFilter.FILTER_REJECT;
        if (node.hasAttribute('data-ct-done')) return NodeFilter.FILTER_REJECT;
        if (node.matches && node.matches(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    let cur;
    while ((cur = walker.nextNode())) {
      if (observed.has(cur) || queued.has(cur)) continue;
      if (isInlineDisplay(getComputedStyle(cur).display) && !hasBlockChild(cur)) continue;
      if (!isLeafTextBlock(cur)) continue;
      if (!isVisible(cur)) continue;
      const text = extractText(cur);
      if (text.length < MIN_LEN || text.length > 12000) continue;
      if (looksTranslated(text, settings.target)) continue;
      list.push({ el: cur, text });
    }
    return list;
  }

  // ------------------------------------------------------------------ 渲染译文（含纯译文保链）

  function isInlineBox(el) {
    const d = getComputedStyle(el).display;
    return d.startsWith('inline');
  }

  function extractValidLinks(container) {
    const seen = new Set();
    const out = [];
    for (const a of container.querySelectorAll('a[href]')) {
      const href = (a.getAttribute('href') || '').trim();
      if (!href || /^javascript:/i.test(href)) continue;
      const label = normalize(a.textContent || '');
      if (!label) continue;
      const key = href + '|' + label;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        href: a.href || href,
        target: a.getAttribute('target') || '',
        rel: a.getAttribute('rel') || '',
        label
      });
    }
    return out;
  }

  function setTranslatedContent(tr, text) {
    const link = tr.querySelector(':scope > a.ct-tr-link');
    if (link) link.textContent = text;
    else tr.textContent = text;
  }

  function applyTranslation(el, text, origText, providerUsed) {
    if (!el.isConnected || el.hasAttribute('data-ct-done')) return;
    const inline = isInlineBox(el);
    const mode = effectiveMode();
    const tr = document.createElement('span');
    tr.className = 'ct-tr' + (inline ? ' ct-tr-inline' : '');
    tr.setAttribute('data-ct', 'tr');
    tr.lang = settings.target;

    let extraLinksEl = null;

    if (mode === 'only') {
      const orig = document.createElement('span');
      orig.className = 'ct-orig';
      while (el.firstChild) orig.appendChild(el.firstChild);
      el.appendChild(orig);
      el.classList.add('ct-only-mode');

      // 纯译文模式下保留原段落中的可点击链接
      const insideAnchor = el.tagName === 'A' || !!el.closest('a[href]');
      const links = insideAnchor ? [] : extractValidLinks(orig);
      const origPlain = normalize(orig.textContent || '');

      if (links.length === 1 && origPlain.length > 0 && links[0].label.length >= origPlain.length * 0.8) {
        // 整段基本就是一个链接（如新闻标题 / 列表卡片）→ 直接让译文本身可点击
        const a = document.createElement('a');
        a.className = 'ct-tr-link';
        a.href = links[0].href;
        if (links[0].target) a.target = links[0].target;
        if (links[0].rel) a.rel = links[0].rel;
        a.textContent = text;
        tr.appendChild(a);
      } else {
        tr.textContent = text;
        if (links.length > 0) {
          extraLinksEl = document.createElement('span');
          extraLinksEl.className = 'ct-links';
          extraLinksEl.setAttribute('data-ct', 'links');
          for (const lk of links.slice(0, 6)) {
            const pill = document.createElement('a');
            pill.className = 'ct-link-pill';
            pill.href = lk.href;
            if (lk.target) pill.target = lk.target;
            if (lk.rel) pill.rel = lk.rel;
            pill.title = lk.label + ' → ' + lk.href;
            pill.textContent = '↗ ' + (lk.label.length > 32 ? lk.label.slice(0, 32) + '…' : lk.label);
            extraLinksEl.appendChild(pill);
          }
        }
      }
    } else {
      tr.textContent = text;
    }

    el.appendChild(tr);
    if (extraLinksEl) el.appendChild(extraLinksEl);
    el.setAttribute('data-ct-done', '1');
    blockMeta.set(tr, {
      el,
      origText: origText || '',
      providerUsed: providerUsed || settings.provider,
      refined: providerUsed === 'llm'
    });
    stats.done++;
  }

  function restorePage() {
    hideRefinePill();
    document.querySelectorAll('[data-ct-done]').forEach((el) => {
      for (const orig of el.querySelectorAll(':scope > .ct-orig')) {
        while (orig.firstChild) el.insertBefore(orig.firstChild, orig);
        orig.remove();
      }
      for (const tr of el.querySelectorAll(':scope > .ct-tr')) tr.remove();
      for (const lk of el.querySelectorAll(':scope > .ct-links')) lk.remove();
      el.classList.remove('ct-only-mode');
      el.removeAttribute('data-ct-done');
    });
    document.querySelectorAll('.ct-tr, .ct-links').forEach((n) => n.remove());
    stats.total = 0;
    stats.done = 0;
    stats.failed = 0;
  }

  // ------------------------------------------------------------------ 队列

  function enqueue(el, text) {
    if (!active) return;
    if (el.hasAttribute('data-ct-done') || queued.has(el)) return;
    queued.add(el);
    queue.push({ el, text });
    stats.total++;
    renderHud();
    schedulePump();
  }

  function schedulePump() {
    if (pumpTimer) return;
    pumpTimer = setTimeout(() => {
      pumpTimer = 0;
      pump();
    }, 50);
  }

  async function pump() {
    if (pumping || !active) return;
    pumping = true;
    try {
      while (active && queue.length) {
        const batch = takeBatch();
        if (!batch.length) continue;
        const token = runToken;
        let r = await translateBatch(batch, token);
        if (!r.ok) {
          if (r.fatal) {
            showErrorToast(r.msg);
            stopTranslation();
            break;
          }
          await sleep(1200);
          if (!active || token !== runToken) break;
          r = await translateBatch(batch, token);
          if (!r.ok) {
            stats.failed += batch.length;
            stats.total = Math.max(stats.total, stats.done + stats.failed);
            if (!warnedBatch) {
              warnedBatch = true;
              toast(ct('batchSkipToast', { n: batch.length, msg: r.msg }), 6000);
            }
          }
        }
        renderHud();
      }
    } finally {
      pumping = false;
      if (!queue.length) stats.total = stats.done + stats.failed;
      renderHud();
    }
  }

  function showErrorToast(msg) {
    if (!msg) return;
    if (/API Key|添加大模型接口/i.test(msg)) {
      toast(msg, 9000, {
        label: ct('goSettings'),
        onClick: () => chrome.runtime.sendMessage({ type: 'open-options' })
      });
    } else {
      toast(msg, 6000);
    }
  }

  function takeBatch() {
    const items = [];
    let chars = 0;
    while (queue.length && items.length < MAX_BATCH_ITEMS) {
      const item = queue.shift();
      queued.delete(item.el);
      if (!item.el.isConnected || item.el.hasAttribute('data-ct-done')) continue;
      if (items.length && chars + item.text.length > MAX_BATCH_CHARS) {
        queued.add(item.el);
        queue.unshift(item);
        break;
      }
      items.push(item);
      chars += item.text.length;
    }
    return items;
  }

  /** 扩展被重载/更新后，老页面里的脚本会失联（chrome.runtime.id 消失） */
  function extensionGone() {
    try {
      return !(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
    } catch {
      return true;
    }
  }

  function promptReload() {
    toast(ct('reloadedTip'), 12000, {
      label: ct('reloadBtn'),
      onClick: () => location.reload()
    });
  }

  async function translateBatch(items, token) {
    const unique = [...new Set(items.map((i) => i.text))];
    if (extensionGone()) {
      promptReload();
      return { ok: false, fatal: true, msg: '' };
    }
    let res;
    try {
      res = await chrome.runtime.sendMessage({
        type: 'translate',
        texts: unique,
        pageTitle: (document.title || '').slice(0, 80)
      });
    } catch {
      if (extensionGone()) {
        promptReload();
        return { ok: false, fatal: true, msg: '' };
      }
      return { ok: false, fatal: true, msg: ct('backendDown') };
    }
    if (token !== undefined && token !== runToken) return { ok: true, dropped: true };
    if (!res || !res.ok) {
      const msg = (res && res.error) || ct('fail');
      const fatal = /API Key|添加大模型接口|网络连不上|后台没响应/i.test(msg);
      return { ok: false, fatal, msg };
    }
    if (typeof res.llmReady === 'boolean') llmReadyState = res.llmReady;
    if (res.fallback && !fallbackNoticed) {
      fallbackNoticed = true;
      toast(ct('fallbackToast'), 6000);
    }
    if (res.llmFallback && res.llmFallback.toName && !llmFallbackNoticed) {
      llmFallbackNoticed = true;
      toast(ct('llmFallbackToast', { name: res.llmFallback.toName }), 5000);
    }
    const providerUsed = res.providerUsed || settings.provider;
    const map = new Map();
    unique.forEach((t, i) => map.set(t, res.results[i] || ''));
    for (const item of items) {
      const text = map.get(item.text);
      if (!text) {
        stats.failed++;
        continue;
      }
      applyTranslation(item.el, text, item.text, providerUsed);
    }
    return { ok: true };
  }

  // ------------------------------------------------------------------ 自动化（增量 MutationObserver）

  function observe(el, text) {
    if (observed.has(el)) return;
    observed.add(el);
    texts.set(el, text);
    io.observe(el);
  }

  function isOwnNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.id === 'whale-translate-host') return true;
    const cl = node.classList;
    if (cl && (cl.contains('ct-tr') || cl.contains('ct-orig') || cl.contains('ct-links'))) return true;
    return false;
  }

  function startMutationObserver() {
    if (mo) return;
    mo = new MutationObserver((records) => {
      if (!active) return;
      let added = false;
      for (const rec of records) {
        if (!rec.addedNodes || !rec.addedNodes.length) continue;
        // 自己插入译文产生的变更直接忽略，杜绝自触发全页重扫
        if (rec.target && rec.target.nodeType === 1 && rec.target.hasAttribute('data-ct-done')) continue;
        for (const node of rec.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (isOwnNode(node)) continue;
          if (node.closest && (node.closest('[data-ct-done]') || node.closest(SKIP_SELECTOR))) continue;
          pendingRoots.add(node);
          added = true;
        }
      }
      if (!added) return;
      clearTimeout(moTimer);
      moTimer = setTimeout(scanPendingRoots, 500);
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  function scanPendingRoots() {
    if (!active || !pendingRoots.size) return;
    const roots = [...pendingRoots].filter((n) => n.isConnected);
    pendingRoots.clear();
    // 剔除已经被其它待扫祖先包含的子节点，避免重复扫描
    const topRoots = roots.filter((node) => !roots.some((other) => other !== node && other.contains(node)));
    for (const root of topRoots) {
      for (const { el, text } of collectBlocks(root)) {
        if (io) observe(el, text);
        else enqueue(el, text);
      }
    }
  }

  function startTranslation() {
    if (active) return;
    syncStyleAttr();
    runToken++;
    active = true;
    stats.total = 0;
    stats.done = 0;
    stats.failed = 0;
    const blocks = collectBlocks(document.body);
    if (settings.visibleOnly) {
      io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            io.unobserve(e.target);
            const t = texts.get(e.target);
            if (t) enqueue(e.target, t);
          }
        },
        { rootMargin: '600px 0px' }
      );
      for (const b of blocks) observe(b.el, b.text);
    } else {
      for (const b of blocks) enqueue(b.el, b.text);
    }
    startMutationObserver();
    document.documentElement.classList.add('ct-active');
    showHud();
    renderHud();
  }

  function stopTranslation() {
    active = false;
    runToken++;
    queue = [];
    queued.clear();
    observed = new WeakSet();
    pendingRoots.clear();
    if (io) {
      io.disconnect();
      io = null;
    }
    if (mo) {
      mo.disconnect();
      mo = null;
    }
    clearTimeout(pumpTimer);
    pumpTimer = 0;
    clearTimeout(moTimer);
    document.documentElement.classList.remove('ct-active');
    hideHud();
    hideRefinePill();
  }

  // ------------------------------------------------------------------ 界面（Shadow DOM 隔离）

  let shadow = null;
  let hudEl = null;
  let toastEl = null;
  let bubbleEl = null;
  let refineEl = null;
  let cardEl = null;
  let cardHeadEl = null;
  let cardTitleEl = null;
  let cardBody = null;
  let cardSpeakBtn = null;
  let cardRefineBtn = null;
  let cardPinBtn = null;
  let hideTimer = 0;
  let refineHideTimer = 0;
  let hoveredTr = null;
  let cardPinned = false;
  let currentCardSource = '';
  let currentCardCopyText = '';

  const UI_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .hud, .toast, .bubble, .card, .refine-pill {
      font: 13px/1.5 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
      color: #1f2933;
    }
    .hud {
      position: fixed; right: 16px; bottom: 16px; display: flex; align-items: center; gap: 8px;
      padding: 7px 10px; border-radius: 999px; background: rgba(255,255,255,.96);
      box-shadow: 0 4px 18px rgba(15,23,42,.18); border: 1px solid rgba(15,23,42,.08);
      z-index: 2147483647;
    }
    .hud .dot { width: 8px; height: 8px; border-radius: 50%; background: #2f7cf6; animation: ct-pulse 1.1s infinite; }
    .hud .txt { font-variant-numeric: tabular-nums; color: #475569; }
    .hud button {
      border: 0; background: transparent; cursor: pointer; color: #94a3b8; font-size: 15px;
      line-height: 1; padding: 0 2px;
    }
    .hud button:hover { color: #475569; }
    @keyframes ct-pulse { 0%,100% { opacity: 1; } 50% { opacity: .25; } }
    .toast {
      position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%);
      max-width: min(520px, calc(100vw - 48px)); padding: 12px 18px; border-radius: 12px;
      background: rgba(24,32,44,.94); color: #f8fafc; box-shadow: 0 18px 44px rgba(2,6,23,.4);
      align-items: center; gap: 10px; z-index: 2147483647;
      font-size: 14px;
    }
    .toast-action {
      flex: 0 0 auto; border: 0; cursor: pointer; font: inherit; font-size: 12px;
      padding: 3px 10px; border-radius: 7px; color: #fff; background: rgba(255,255,255,.18);
    }
    .toast-action:hover { background: rgba(255,255,255,.3); }
    .bubble {
      position: fixed; width: 34px; height: 34px; border-radius: 50%; border: 0; cursor: pointer;
      background: #2f7cf6; color: #fff; font-size: 15px; font-weight: 600;
      box-shadow: 0 6px 18px rgba(47,124,246,.45); z-index: 2147483647;
    }
    .bubble:hover { background: #2566d8; }
    .refine-pill {
      position: fixed; border: 1px solid rgba(47,124,246,.35); border-radius: 999px;
      background: rgba(255,255,255,.96); color: #2563eb; cursor: pointer;
      padding: 2px 9px; font-size: 11.5px; font-weight: 600; line-height: 1.5;
      box-shadow: 0 4px 12px rgba(15,23,42,.15); z-index: 2147483647;
      transition: background .15s, color .15s;
    }
    .refine-pill:hover { background: #2f7cf6; color: #fff; border-color: #2f7cf6; }
    .refine-pill:disabled { opacity: .65; cursor: wait; }
    .card {
      position: fixed; width: min(380px, calc(100vw - 32px)); border-radius: 14px; overflow: hidden;
      background: #fff; box-shadow: 0 18px 50px rgba(2,6,23,.28); border: 1px solid rgba(15,23,42,.08);
      z-index: 2147483647;
    }
    .card-head {
      display: flex; align-items: center; gap: 4px; padding: 7px 9px;
      background: #f5f7fa; border-bottom: 1px solid rgba(15,23,42,.06); color: #64748b; font-size: 12px;
      cursor: move; user-select: none;
    }
    .card-head .grow { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
    .card-head button {
      border: 0; background: transparent; color: #64748b; cursor: pointer; font-size: 12px;
      padding: 2px 6px; border-radius: 6px; line-height: 1.4;
    }
    .card-head button:hover { background: rgba(15,23,42,.06); color: #1f2933; }
    .card-head button.on { background: rgba(47,124,246,.14); color: #2563eb; }
    .card-head button.refine { color: #2563eb; font-weight: 600; }
    .card-body { padding: 12px; max-height: 46vh; overflow: auto; font-size: 14px; line-height: 1.7; white-space: pre-wrap; word-break: break-word; }
    .card-src { padding: 8px 12px 10px; color: #94a3b8; font-size: 12px; border-top: 1px dashed rgba(15,23,42,.08); max-height: 22vh; overflow: auto; white-space: pre-wrap; word-break: break-word; }
    .dict-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
    .dict-word { font-size: 16px; font-weight: 700; color: #0f172a; }
    .dict-phonetic { font-size: 12.5px; color: #64748b; font-family: "Segoe UI", Arial, sans-serif; }
    .dict-pos { font-size: 11px; padding: 1px 6px; border-radius: 999px; background: rgba(47,124,246,.12); color: #2563eb; font-weight: 600; }
    .dict-list { margin: 0; padding-left: 18px; font-size: 13.5px; line-height: 1.65; }
    .dict-list li { margin: 2px 0; }
    .dict-example { margin-top: 8px; padding: 6px 9px; border-radius: 8px; background: rgba(148,163,184,.12); font-size: 12.5px; line-height: 1.55; color: #475569; }
    @media (prefers-color-scheme: dark) {
      .hud { background: rgba(30,41,59,.96); border-color: rgba(148,163,184,.25); color: #e2e8f0; }
      .hud .txt { color: #94a3b8; }
      .refine-pill { background: rgba(30,41,59,.96); color: #60a5fa; border-color: rgba(96,165,250,.4); }
      .card { background: #1e293b; border-color: rgba(148,163,184,.18); color: #e2e8f0; }
      .card-head { background: #172033; border-color: rgba(148,163,184,.14); color: #94a3b8; }
      .card-head button:hover { background: rgba(148,163,184,.14); color: #f8fafc; }
      .card-head button.on { background: rgba(96,165,250,.22); color: #93c5fd; }
      .card-src { color: #94a3b8; border-color: rgba(148,163,184,.16); }
      .dict-word { color: #f8fafc; }
      .dict-pos { background: rgba(96,165,250,.2); color: #93c5fd; }
      .dict-example { background: rgba(148,163,184,.12); color: #cbd5e1; }
    }
  `;

  function buildUI() {
    const host = document.createElement('div');
    host.id = 'whale-translate-host';
    host.style.cssText = 'all:initial; position:fixed; inset:0; width:0; height:0; z-index:2147483647;';
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${UI_CSS}</style>`;

    hudEl = document.createElement('div');
    hudEl.className = 'hud';
    hudEl.innerHTML = `<span class="dot"></span><span class="txt"></span><button title="${ct('stopTitle')}">×</button>`;
    hudEl.style.display = 'none';
    hudEl.querySelector('button').addEventListener('click', () => {
      stopTranslation();
      toast(ct('stoppedToast'));
    });

    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    toastEl.style.display = 'none';

    bubbleEl = document.createElement('button');
    bubbleEl.className = 'bubble';
    bubbleEl.type = 'button';
    bubbleEl.title = ct('bubbleTitle');
    bubbleEl.textContent = ct('bubbleText');
    bubbleEl.style.display = 'none';
    bubbleEl.addEventListener('mousedown', (e) => e.preventDefault());
    bubbleEl.addEventListener('click', onBubbleClick);

    // 悬停在免费译文段上出现的「✨ 精翻」浮标（住在 Shadow DOM 里，不污染宿主页面）
    refineEl = document.createElement('button');
    refineEl.className = 'refine-pill';
    refineEl.type = 'button';
    refineEl.textContent = ct('refineText');
    refineEl.title = ct('refineTitle');
    refineEl.style.display = 'none';
    refineEl.addEventListener('mouseenter', () => clearTimeout(refineHideTimer));
    refineEl.addEventListener('mouseleave', () => scheduleHideRefine());
    refineEl.addEventListener('mousedown', (e) => e.preventDefault());
    refineEl.addEventListener('click', onRefineBlockClick);

    cardEl = document.createElement('div');
    cardEl.className = 'card';
    cardEl.style.display = 'none';
    cardEl.innerHTML =
      '<div class="card-head">' +
      `<span class="grow card-title">${ct('cardTitle')}</span>` +
      `<button class="speak" type="button" title="${ct('speakTitle')}">🔊</button>` +
      `<button class="refine" type="button" title="${ct('refineTitle')}" style="display:none">${ct('refineText')}</button>` +
      `<button class="pin" type="button" title="${ct('pinTitle')}">📌</button>` +
      `<button class="copy" type="button">${ct('copy')}</button>` +
      '<button class="close" type="button">×</button>' +
      '</div>' +
      '<div class="card-body"></div>' +
      '<div class="card-src"></div>';

    cardHeadEl = cardEl.querySelector('.card-head');
    cardTitleEl = cardEl.querySelector('.card-title');
    cardBody = cardEl.querySelector('.card-body');
    cardSpeakBtn = cardEl.querySelector('.speak');
    cardRefineBtn = cardEl.querySelector('.refine');
    cardPinBtn = cardEl.querySelector('.pin');

    cardEl.querySelector('.close').addEventListener('click', () => hideCard(true));
    cardPinBtn.addEventListener('click', () => {
      cardPinned = !cardPinned;
      cardPinBtn.classList.toggle('on', cardPinned);
    });
    cardSpeakBtn.addEventListener('click', onSpeakClick);
    cardRefineBtn.addEventListener('click', () => {
      if (currentCardSource) translateSelection(currentCardSource, { forceProvider: 'llm' });
    });
    cardEl.querySelector('.copy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(currentCardCopyText || cardBody.textContent || '');
        toast(ct('copied'));
      } catch {
        toast(ct('copyFail'));
      }
    });

    bindCardDrag();

    shadow.append(hudEl, toastEl, bubbleEl, refineEl, cardEl);
    (document.documentElement || document.body).appendChild(host);
  }

  // ---- 卡片拖拽 ----
  function bindCardDrag() {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    cardHeadEl.addEventListener('mousedown', (e) => {
      if (e.target && e.target.closest('button')) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const r = cardEl.getBoundingClientRect();
      origLeft = r.left;
      origTop = r.top;
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const w = cardEl.offsetWidth || 360;
      const h = cardEl.offsetHeight || 160;
      const nx = Math.min(Math.max(8, origLeft + (e.clientX - startX)), window.innerWidth - w - 8);
      const ny = Math.min(Math.max(8, origTop + (e.clientY - startY)), window.innerHeight - Math.min(h, 80) - 8);
      cardEl.style.left = `${nx}px`;
      cardEl.style.top = `${ny}px`;
    });

    window.addEventListener('mouseup', () => { dragging = false; });
  }

  // ---- 免费 TTS 朗读 ----
  function detectSpeechLang(text) {
    const s = String(text || '');
    if (countOf(s, KANA_RE) > 0) return 'ja-JP';
    if (countOf(s, HANGUL_RE) > 0) return 'ko-KR';
    if (countOf(s, CYRILLIC_RE) > 0) return 'ru-RU';
    if (countOf(s, CJK_RE) >= 2) return 'zh-CN';
    if (countOf(s, FR_MARK_RE) >= 1) return 'fr-FR';
    if (countOf(s, DE_MARK_RE) >= 1) return 'de-DE';
    if (countOf(s, ES_MARK_RE) >= 1) return 'es-ES';
    return 'en-US';
  }

  function stopSpeaking() {
    try {
      if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    } catch { /* 忽略 */ }
    if (cardSpeakBtn) {
      cardSpeakBtn.classList.remove('on');
      cardSpeakBtn.title = ct('speakTitle');
    }
  }

  function onSpeakClick() {
    if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') {
      toast(ct('noTts'));
      return;
    }
    if (speechSynthesis.speaking) {
      stopSpeaking();
      return;
    }
    const text = currentCardSource || cardBody.textContent || '';
    if (!text) return;
    try {
      speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text.slice(0, 600));
      utter.lang = detectSpeechLang(text);
      utter.onstart = () => {
        cardSpeakBtn.classList.add('on');
        cardSpeakBtn.title = ct('stopSpeakTitle');
      };
      utter.onend = () => stopSpeaking();
      utter.onerror = () => stopSpeaking();
      speechSynthesis.speak(utter);
    } catch {
      toast(ct('noTts'));
    }
  }

  // ---- 免费段悬停「✨ 精翻」 ----
  function hideRefinePill() {
    clearTimeout(refineHideTimer);
    hoveredTr = null;
    if (refineEl) {
      refineEl.style.display = 'none';
      refineEl.disabled = false;
      refineEl.textContent = ct('refineText');
    }
  }

  function scheduleHideRefine() {
    clearTimeout(refineHideTimer);
    refineHideTimer = setTimeout(() => {
      if (refineEl && !refineEl.disabled) hideRefinePill();
    }, 200);
  }

  function positionRefinePill(tr) {
    const r = tr.getBoundingClientRect();
    if (!r.width && !r.height) return;
    const pillW = 64;
    const x = Math.min(Math.max(8, r.right - pillW), window.innerWidth - pillW - 8);
    const y = Math.min(Math.max(8, r.top - 10), window.innerHeight - 32);
    refineEl.style.left = `${x}px`;
    refineEl.style.top = `${y}px`;
    refineEl.style.display = 'block';
  }

  async function onRefineBlockClick(e) {
    e.preventDefault();
    e.stopPropagation();
    const tr = hoveredTr;
    const meta = tr && blockMeta.get(tr);
    if (!tr || !meta || !meta.origText) return;
    if (extensionGone()) {
      promptReload();
      return;
    }
    refineEl.disabled = true;
    refineEl.textContent = '…';
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'translate',
        texts: [meta.origText],
        forceProvider: 'llm',
        pageTitle: (document.title || '').slice(0, 80)
      });
      if (!res || !res.ok) {
        showErrorToast((res && res.error) || ct('fail'));
        hideRefinePill();
        return;
      }
      const better = (res.results && res.results[0]) || '';
      if (better && tr.isConnected) {
        setTranslatedContent(tr, better);
        meta.refined = true;
        meta.providerUsed = 'llm';
        toast(ct('refineDone'), 1800);
      }
      hideRefinePill();
    } catch {
      hideRefinePill();
      toast(ct('backendDown'));
    }
  }

  function showHud() {
    if (hudEl) hudEl.style.display = 'flex';
  }
  function hideHud() {
    if (hudEl) hudEl.style.display = 'none';
  }
  function renderHud() {
    if (!hudEl || hudEl.style.display === 'none') return;
    const txt = hudEl.querySelector('.txt');
    txt.textContent = stats.total ? `${ct('hudPrefix')} ${stats.done}/${stats.total}` : `${ct('hudPrefix')} 0/0`;
    clearTimeout(renderHud.timer);
    if (stats.total > 0 && stats.done + stats.failed >= stats.total && !queue.length && !pumping) {
      renderHud.timer = setTimeout(() => {
        if (!queue.length) hideHud();
      }, 2400);
    }
  }
  function toast(msg, ms = 3200, action) {
    if (!toastEl) return;
    toastEl.textContent = '';
    const text = document.createElement('span');
    text.textContent = msg;
    toastEl.appendChild(text);
    if (action && action.label) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = action.label;
      btn.addEventListener('click', () => {
        try { action.onClick(); } catch { /* 忽略 */ }
        toastEl.style.display = 'none';
      });
      toastEl.appendChild(btn);
    }
    toastEl.style.display = 'flex';
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      toastEl.style.display = 'none';
    }, ms);
  }

  function hideBubble() {
    if (bubbleEl) bubbleEl.style.display = 'none';
  }
  function hideCard(force = false) {
    if (!cardEl) return;
    if (!force && cardPinned) return;
    stopSpeaking();
    cardPinned = false;
    if (cardPinBtn) cardPinBtn.classList.remove('on');
    cardEl.style.display = 'none';
  }

  // ------------------------------------------------------------------ 划词 + 词典渲染

  let selectionText = '';

  /** 选区里如果混进了自己插入的译文，先剔掉，别把译文再翻一遍 */
  function cleanSelectionText(sel) {
    try {
      const range = sel.getRangeAt(0);
      const frag = range.cloneContents();
      frag.querySelectorAll('.ct-tr, .ct-orig, .ct-links').forEach((n) => n.remove());
      const holder = document.createElement('div');
      holder.appendChild(frag);
      return normalize(holder.textContent || '');
    } catch {
      return normalize(sel.toString());
    }
  }

  function onMouseUp(e) {
    if (!settings.selectionBubble) return;
    if (e.target && e.target.id === 'whale-translate-host') return;
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        hideBubble();
        return;
      }
      const text = cleanSelectionText(sel);
      if (!text || text.length > 3000 || !LETTER_RE.test(text)) {
        hideBubble();
        return;
      }
      if (!isSingleWord(text) && looksTranslated(text, settings.target)) {
        hideBubble();
        return;
      }
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) {
        hideBubble();
        return;
      }
      selectionText = text;
      const size = 34;
      const x = Math.min(Math.max(8, rect.left + rect.width / 2 - size / 2), window.innerWidth - size - 8);
      const y = Math.min(Math.max(8, rect.top - size - 8), window.innerHeight - size - 8);
      bubbleEl.style.left = `${x}px`;
      bubbleEl.style.top = `${y}px`;
      bubbleEl.style.display = 'block';
      if (!cardPinned) cardEl.style.display = 'none';
    }, 10);
  }

  function renderDictCard(dict) {
    cardTitleEl.textContent = ct('cardDictTitle');
    cardBody.textContent = '';

    const head = document.createElement('div');
    head.className = 'dict-head';
    const w = document.createElement('span');
    w.className = 'dict-word';
    w.textContent = dict.word || currentCardSource;
    head.appendChild(w);
    if (dict.phonetic) {
      const ph = document.createElement('span');
      ph.className = 'dict-phonetic';
      ph.textContent = dict.phonetic;
      head.appendChild(ph);
    }
    if (dict.pos) {
      const pos = document.createElement('span');
      pos.className = 'dict-pos';
      pos.textContent = dict.pos;
      head.appendChild(pos);
    }
    cardBody.appendChild(head);

    const ul = document.createElement('ul');
    ul.className = 'dict-list';
    for (const m of dict.meanings || []) {
      const li = document.createElement('li');
      li.textContent = m;
      ul.appendChild(li);
    }
    cardBody.appendChild(ul);

    if (dict.example) {
      const ex = document.createElement('div');
      ex.className = 'dict-example';
      ex.textContent = ct('exampleLabel') + dict.example;
      cardBody.appendChild(ex);
    }

    currentCardCopyText = [
      [dict.word || currentCardSource, dict.phonetic, dict.pos].filter(Boolean).join(' '),
      ...(dict.meanings || []),
      dict.example ? ct('exampleLabel') + dict.example : ''
    ].filter(Boolean).join('\n');
  }

  async function translateSelection(text, opts = {}) {
    if (!text) return;
    hideBubble();
    stopSpeaking();
    if (cardEl.style.display === 'none' || !cardPinned) positionCard();
    currentCardSource = text;
    currentCardCopyText = '';
    const wordMode = isSingleWord(text);
    cardTitleEl.textContent = wordMode ? ct('cardDictTitle') : ct('cardTitle');
    cardRefineBtn.style.display = 'none';
    cardBody.textContent = ct('translating');
    cardEl.querySelector('.card-src').textContent = text.length > 400 ? text.slice(0, 400) + '…' : text;
    cardEl.style.display = 'block';

    try {
      let res;
      if (wordMode) {
        res = await chrome.runtime.sendMessage({
          type: 'translate-word',
          word: text,
          forceProvider: opts.forceProvider
        });
      } else {
        res = await chrome.runtime.sendMessage({
          type: 'translate',
          texts: [text],
          forceProvider: opts.forceProvider,
          pageTitle: (document.title || '').slice(0, 80)
        });
      }

      if (!res || !res.ok) {
        cardBody.textContent = (res && res.error) || ct('fail');
        return;
      }
      if (typeof res.llmReady === 'boolean') llmReadyState = res.llmReady;

      // 免费接口翻译时，如果配好了大模型，在卡片右上角提供一键「✨ 精翻」
      const showRefine = res.providerUsed !== 'llm' && llmReadyState;
      cardRefineBtn.style.display = showRefine ? 'inline-block' : 'none';

      if (wordMode && res.dict) {
        renderDictCard(res.dict);
        return;
      }

      const out = wordMode ? (res.text || '') : ((res.results && res.results[0]) || '');
      const wasSkipped = wordMode ? !!res.skipped : !!(res.skipped && res.skipped[0]);
      if (out) {
        cardTitleEl.textContent = ct('cardTitle');
        cardBody.textContent = out;
        currentCardCopyText = out;
      } else if (wasSkipped) {
        cardBody.textContent = ct('alreadyTarget');
      } else {
        cardBody.textContent = ct('noContent');
      }
    } catch {
      if (extensionGone()) {
        cardBody.textContent = ct('reloadedTip');
        promptReload();
      } else {
        cardBody.textContent = ct('backendDown');
      }
    }
  }

  function positionCard() {
    const top = parseFloat(bubbleEl.style.top || '0');
    const left = parseFloat(bubbleEl.style.left || '0');
    const width = Math.min(380, window.innerWidth - 32);
    const x = Math.min(Math.max(8, left + 17 - width / 2), window.innerWidth - width - 8);
    const y = Math.min(Math.max(8, top + 42), window.innerHeight - 240);
    cardEl.style.left = `${x}px`;
    cardEl.style.top = `${y}px`;
  }

  function onBubbleClick(e) {
    e.preventDefault();
    e.stopPropagation();
    const sel = window.getSelection();
    translateSelection(selectionText || (sel ? sel.toString() : ''));
  }

  // ------------------------------------------------------------------ 输入框三连空格就地翻译

  const EDITABLE_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'email']);
  let spaceTarget = null;
  let spaceTimes = [];
  let inputTranslating = false;

  function isTranslatableEditable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName === 'TEXTAREA') return !el.readOnly && !el.disabled;
    if (el.tagName === 'INPUT') {
      const type = String(el.type || '').toLowerCase();
      return EDITABLE_INPUT_TYPES.has(type) && !el.readOnly && !el.disabled;
    }
    return !!el.isContentEditable;
  }

  function pickInputTarget(text) {
    const cjk = countOf(text, CJK_RE);
    const latin = countOf(text, LATIN_RE);
    const curTarget = settings.target || 'zh-CN';
    // 中文用户在英文站点回复：打中文三连空格默认翻成英文；打英文则翻回当前目标语言
    if (curTarget === 'zh-CN' || curTarget === 'zh-TW') {
      return cjk >= 1 && cjk * 2 >= latin ? 'en' : curTarget;
    }
    return looksTranslated(text, curTarget) ? 'en' : curTarget;
  }

  function setInputValueWithUndo(el, prevText, startPos, endPos, newText) {
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      el.focus();
      try {
        el.setRangeText(newText, startPos, endPos, 'end');
      } catch {
        el.value = el.value.slice(0, startPos) + newText + el.value.slice(endPos);
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return () => {
        if (!el.isConnected) return;
        el.focus();
        el.value = prevText;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
    }

    // contenteditable（Gmail / X / GitHub / Slack 等富文本输入框）
    el.focus();
    const prevHtml = el.innerHTML;
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      if (!document.execCommand('insertText', false, newText)) {
        el.textContent = newText;
      }
    } catch {
      el.textContent = newText;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return () => {
      if (!el.isConnected) return;
      el.focus();
      el.innerHTML = prevHtml;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
  }

  async function triggerInputTranslate(el) {
    if (inputTranslating || !el || !el.isConnected) return;
    if (extensionGone()) {
      promptReload();
      return;
    }

    let prevText = '';
    let source = '';
    let startPos = 0;
    let endPos = 0;

    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      prevText = el.value;
      const pos = typeof el.selectionStart === 'number' ? el.selectionStart : prevText.length;
      if (el.selectionEnd !== pos) return;
      const before = prevText.slice(0, pos);
      if (!/[ \u00a0]{2}$/.test(before)) return;
      source = before.slice(0, -2).replace(/\u00a0/g, ' ').trim();
      startPos = 0;
      endPos = pos;
    } else {
      // Chrome 在 contenteditable 尾部会把空格写成 U+00A0（&nbsp;），需一并识别
      prevText = el.innerText || '';
      const normalized = prevText.replace(/\u00a0/g, ' ');
      if (!/ {2}$/.test(normalized)) return;
      source = normalized.slice(0, -2).trim();
    }

    if (!source || source.length < 2 || source.length > 3000 || !LETTER_RE.test(source)) return;

    inputTranslating = true;
    const targetLang = pickInputTarget(source);
    toast(ct('inputTranslating'), 4000);
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'translate',
        texts: [source],
        target: targetLang
      });
      if (!res || !res.ok) {
        showErrorToast((res && res.error) || ct('fail'));
        return;
      }
      const translated = (res.results && res.results[0]) || '';
      if (!translated) {
        toast(res.skipped && res.skipped[0] ? ct('alreadyTarget') : ct('noContent'), 2400);
        return;
      }
      const undo = setInputValueWithUndo(el, prevText, startPos, endPos, translated);
      toast(ct('inputDone'), 6000, { label: ct('undo'), onClick: undo });
    } catch {
      toast(ct('backendDown'));
    } finally {
      inputTranslating = false;
    }
  }

  function onInputSpaceKeyDown(e) {
    if (settings.inputTranslate === false) return;
    if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (e.key !== ' ' && e.code !== 'Space') {
      spaceTimes = [];
      return;
    }
    const target = e.target;
    if (!isTranslatableEditable(target)) return;

    const now = Date.now();
    if (spaceTarget !== target) {
      spaceTarget = target;
      spaceTimes = [];
    }
    spaceTimes = spaceTimes.filter((ts) => now - ts < 750);
    spaceTimes.push(now);
    if (spaceTimes.length >= 3) {
      spaceTimes = [];
      e.preventDefault();
      triggerInputTranslate(target);
    }
  }

  // ------------------------------------------------------------------ 消息

  function applySettings(next) {
    const prevMode = effectiveMode();
    settings = { ...settings, ...next };
    syncStyleAttr();
    const nextMode = effectiveMode();
    if (nextMode !== prevMode && active) {
      restorePage();
      stopTranslation();
      startTranslation();
      return;
    }
    if (shouldAutoForPage() && !active) startTranslation();
  }

  // 设置页改完设置时，让已经打开的页面也跟上（样式立即生效，不主动重翻免得花钱）
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings || !changes.settings.newValue) return;
    settings = { ...settings, ...changes.settings.newValue };
    syncStyleAttr();
  });

  // 快捷键：浏览器命令（Alt+T）和页面内监听可能同时触发，400ms 内只算一次
  let lastToggleAt = 0;

  function doToggle() {
    if (active) {
      restorePage();
      stopTranslation();
      toast(ct('restoredToast'));
    } else {
      startTranslation();
    }
  }

  function toggleOnce() {
    const now = Date.now();
    if (now - lastToggleAt < 400) return false;
    lastToggleAt = now;
    doToggle();
    return true;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'ui:toggle') {
      toggleOnce();
      sendResponse({ ok: true, active });
      return;
    }
    if (msg.type === 'ui:state') {
      sendResponse({
        ok: true,
        active,
        translated: document.querySelectorAll('[data-ct-done]').length,
        mode: effectiveMode(),
        target: settings.target,
        provider: settings.provider,
        host: currentHost()
      });
      return;
    }
    if (msg.type === 'ui:apply-settings') {
      applySettings(msg.settings || {});
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'ui:translate-selection') {
      translateSelection(String(msg.text || '').trim());
      sendResponse({ ok: true });
      return;
    }
  });

  // ------------------------------------------------------------------ 启动

  function bindGlobal() {
    document.addEventListener('mouseup', onMouseUp, true);
    document.addEventListener('mousedown', (e) => {
      if (e.target && e.target.id === 'whale-translate-host') return;
      hideBubble();
      hideCard(false);
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        hideBubble();
        hideCard(true);
      }
    }, true);
    // 兜底：浏览器命令没绑上时，页面里自己接住 Alt+T / Alt+Q
    document.addEventListener('keydown', (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const key = String(e.key || '').toLowerCase();
      const hit = e.code === 'KeyT' || e.code === 'KeyQ' || key === 't' || key === 'q';
      if (!hit) return;
      e.preventDefault();
      toggleOnce();
    }, true);
    // 输入框三连空格就地翻译
    document.addEventListener('keydown', onInputSpaceKeyDown, true);
    // 悬停在免费译文段上时，显示「✨ 精翻」浮标
    document.addEventListener('mouseover', (e) => {
      if (!llmReadyState || !refineEl) return;
      const t = e.target;
      if (t && t.id === 'whale-translate-host') return;
      const tr = t && t.closest ? t.closest('.ct-tr') : null;
      if (!tr) {
        if (hoveredTr) scheduleHideRefine();
        return;
      }
      const meta = blockMeta.get(tr);
      if (!meta || meta.refined || meta.providerUsed === 'llm' || !meta.origText) {
        if (hoveredTr) scheduleHideRefine();
        return;
      }
      clearTimeout(refineHideTimer);
      hoveredTr = tr;
      positionRefinePill(tr);
    }, { passive: true });
    // 页面一滚，收起未固定的卡片与气泡
    window.addEventListener('scroll', (e) => {
      hideBubble();
      hideRefinePill();
      const t = e.target;
      if (t === window || t === document || t === document.documentElement || t === document.body) hideCard(false);
    }, { passive: true, capture: true });
  }

  async function init() {
    buildUI();
    bindGlobal();
    try {
      const [sr, st] = await Promise.all([
        chrome.runtime.sendMessage({ type: 'settings:get' }),
        chrome.runtime.sendMessage({ type: 'stats' }).catch(() => null)
      ]);
      if (sr && sr.ok) settings = { ...DEFAULTS, ...sr.settings };
      if (st && st.ok && typeof st.llmReady === 'boolean') llmReadyState = st.llmReady;
    } catch { /* 用默认值继续 */ }
    syncStyleAttr();
    if (shouldAutoForPage()) setTimeout(() => { if (!active) startTranslation(); }, 900);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
