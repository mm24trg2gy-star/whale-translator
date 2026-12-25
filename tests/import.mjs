// 备份/迁移的端到端验证：导出下载的 JSON 能被自己重新导入
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { resolveBrowser } from './browser-path.mjs';

const EXT_DIR = path.resolve(import.meta.dirname, '..');
const BROWSER = resolveBrowser();
const PORT = 9345;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = async (u) => (await fetch(u)).json();
const fail = (m) => { console.error('✖ ' + m); process.exitCode = 1; };

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (!m.id || !this.pending.has(m.id)) return;
      const s = this.pending.get(m.id); this.pending.delete(m.id);
      m.error ? s.reject(new Error(JSON.stringify(m.error))) : s.resolve(m.result);
    };
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
}

const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-dl-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-io-'));
const child = spawn(BROWSER, ['--headless=new', `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*',
  `--user-data-dir=${profile}`, `--load-extension=${EXT_DIR}`, '--no-first-run', '--disable-gpu', 'about:blank'],
  { stdio: 'ignore' });

try {
  await sleep(4500);
  const targets = await getJson(`http://127.0.0.1:${PORT}/json/list`);
  const sw = targets.find((t) => t.type === 'service_worker' && t.url.endsWith('/src/background.js'));
  const extId = new URL(sw.url).host;
  const v = await getJson(`http://127.0.0.1:${PORT}/json/version`);
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  const cdp = new CDP(ws);

  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir });

  // 先写一份已知设置（页面初始化时读它）
  const { sessionId: swSession } = await cdp.send('Target.attachToTarget', { targetId: sw.id, flatten: true });
  await cdp.send('Runtime.evaluate', {
    expression: `chrome.storage.local.set({ settings: { provider: 'llm', target: 'ja', mode: 'bilingual', auto: false, visibleOnly: true, selectionBubble: true, autoFallback: true, llm: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-e2e-export', model: 'deepseek-chat', jsonMode: true } } }).then(() => 1)`,
    awaitPromise: true
  }, swSession);

  const { targetId } = await cdp.send('Target.createTarget', { url: `chrome-extension://${extId}/src/options.html` });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const evalIn = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 200));
    return r.result.value;
  };
  await sleep(1200);

  // ---- 默认导出应为脱敏配置（不含 API Key） ----
  const defaultChecked = await evalIn(`document.querySelector('#export-include-keys').checked`);
  if (defaultChecked !== false) fail('「导出时包含 API Key」默认应该不勾选');
  await evalIn(`document.querySelector('#export-settings').click()`);
  let safeFile = null;
  for (let i = 0; i < 20; i++) {
    const files = fs.readdirSync(dlDir).filter((f) => f.endsWith('.json'));
    if (files.length) { safeFile = path.join(dlDir, files[0]); break; }
    await sleep(300);
  }
  if (!safeFile) throw new Error('没等到脱敏导出的 JSON 文件');
  const safeExported = JSON.parse(fs.readFileSync(safeFile, 'utf8'));
  console.log('脱敏导出文件:', path.basename(safeFile), 'includesKeys=' + safeExported.includesKeys, 'profiles=' + safeExported.settings.llmProfiles.length);
  if (
    safeExported.includesKeys !== false ||
    !Array.isArray(safeExported.settings.llmProfiles) ||
    safeExported.settings.llmProfiles.length !== 1 ||
    safeExported.settings.llmProfiles[0].apiKey !== ''
  ) {
    fail('默认脱敏导出竟然带出了 API Key 或缺失 llmProfiles');
  }

  // 把脱敏文件导入回已有 Key 的环境 → 应保留原 Key
  const safeInputObj = await cdp.send('Runtime.evaluate', { expression: `document.querySelector('#import-file')` }, sessionId);
  await cdp.send('DOM.setFileInputFiles', { files: [safeFile], objectId: safeInputObj.result.objectId }, sessionId);
  await evalIn(`document.querySelector('#import-file').dispatchEvent(new Event('change'))`);
  await sleep(700);
  const afterSafeImport = await evalIn(`chrome.storage.local.get('settings').then((r) => r.settings)`);
  if (!afterSafeImport.llmProfiles[0] || afterSafeImport.llmProfiles[0].apiKey !== 'sk-e2e-export') {
    fail('导入脱敏文件把本机原有 API Key 清零了');
  }
  fs.unlinkSync(safeFile);

  // ---- 勾选「导出时包含 API Key」后再导出 ----
  await evalIn(`document.querySelector('#export-include-keys').click()`);
  await evalIn(`document.querySelector('#export-settings').click()`);
  let file = null;
  for (let i = 0; i < 20; i++) {
    const files = fs.readdirSync(dlDir).filter((f) => f.endsWith('.json'));
    if (files.length) { file = path.join(dlDir, files[0]); break; }
    await sleep(300);
  }
  if (!file) throw new Error('没等到含 Key 导出的 JSON 文件');
  const exported = JSON.parse(fs.readFileSync(file, 'utf8'));
  console.log('含 Key 导出文件:', path.basename(file));
  const exportedKey = exported.settings.llmProfiles && exported.settings.llmProfiles[0] && exported.settings.llmProfiles[0].apiKey;
  console.log('导出内容:', exported.app, 'provider=' + exported.settings.provider, 'label=' + exported.settings.llmProfiles[0].label, 'key=' + exportedKey);
  if (exported.settings.provider !== 'llm' || exportedKey !== 'sk-e2e-export') fail('含 Key 导出的设置不对');

  // ---- 清空，再导入 ----
  await cdp.send('Runtime.evaluate', { expression: `chrome.storage.local.set({ settings: {} }).then(() => 1)`, awaitPromise: true }, swSession);
  const inputObj = await cdp.send('Runtime.evaluate', { expression: `document.querySelector('#import-file')` }, sessionId);
  await cdp.send('DOM.setFileInputFiles', { files: [file], objectId: inputObj.result.objectId }, sessionId);
  await evalIn(`document.querySelector('#import-file').dispatchEvent(new Event('change'))`);
  await sleep(900);

  const after = await evalIn(`chrome.storage.local.get('settings').then((r) => r.settings)`);
  const out = await evalIn(`document.querySelector('#io-out').textContent`);
  const afterKey = after.llmProfiles && after.llmProfiles[0] && after.llmProfiles[0].apiKey;
  console.log('导入后 provider:', after.provider, '| label:', after.llmProfiles[0] && after.llmProfiles[0].label, '| key:', afterKey, '| 提示:', out);
  if (after.provider !== 'llm' || afterKey !== 'sk-e2e-export' || after.target !== 'ja') fail('导入没有还原设置');
  if (!String(out).includes('导入成功')) fail('导入成功后没有提示');

  // ---- 旧格式 v1.6 JSON 导入自动迁移为 llmProfiles ----
  const legacyFile = path.join(dlDir, 'legacy-v16.json');
  fs.writeFileSync(legacyFile, JSON.stringify({
    app: 'whale-translator',
    format: 1,
    settings: {
      provider: 'llm',
      target: 'fr',
      llm: { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-legacy-gpt', model: 'gpt-4o-mini', jsonMode: true }
    }
  }));
  const legacyInputObj = await cdp.send('Runtime.evaluate', { expression: `document.querySelector('#import-file')` }, sessionId);
  await cdp.send('DOM.setFileInputFiles', { files: [legacyFile], objectId: legacyInputObj.result.objectId }, sessionId);
  await evalIn(`document.querySelector('#import-file').dispatchEvent(new Event('change'))`);
  await sleep(700);
  const afterLegacy = await evalIn(`chrome.storage.local.get('settings').then((r) => r.settings)`);
  console.log('旧格式迁移:', JSON.stringify(afterLegacy.llmProfiles));
  if (!afterLegacy.llmProfiles[0] || afterLegacy.llmProfiles[0].label !== 'GPT' || afterLegacy.llmProfiles[0].apiKey !== 'sk-legacy-gpt') {
    fail('旧版单配置 JSON 导入没有正确迁移到 llmProfiles');
  }

  // 坏文件要报错而不是崩
  const badFile = path.join(dlDir, 'bad.json');
  fs.writeFileSync(badFile, '{ this is not json');
  const inputObj2 = await cdp.send('Runtime.evaluate', { expression: `document.querySelector('#import-file')` }, sessionId);
  await cdp.send('DOM.setFileInputFiles', { files: [badFile], objectId: inputObj2.result.objectId }, sessionId);
  await evalIn(`document.querySelector('#import-file').dispatchEvent(new Event('change'))`);
  await sleep(600);
  const badOut = await evalIn(`document.querySelector('#io-out').textContent`);
  console.log('坏文件的提示:', badOut);
  if (!String(badOut).includes('导入失败')) fail('坏文件没有给出错误提示');

  if (!process.exitCode) console.log('✔ 导出 / 导入全部通过');
} catch (e) {
  fail(e && e.message ? e.message : String(e));
} finally {
  child.kill();
  await sleep(400);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(dlDir, { recursive: true, force: true }); } catch {}
}
