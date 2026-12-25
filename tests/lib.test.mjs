import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LANGS,
  langShortName,
  mergeSettings,
  DEFAULTS,
  looksTranslated,
  chunkText,
  flattenForRequest,
  rejoinResults,
  parseTranslationArray,
  buildMessages,
  describeHttpError,
  chunkByBytes,
  decodeEntities,
  sanitizeImported,
  preserveLocalKeysOnImport,
  buildExportPayload,
  convertCurrencies,
  formatCny,
  PROVIDERS,
  getActiveLlm,
  getFallbackLlm,
  getFallbackCandidates,
  deleteLlmProfile,
  shouldFallbackLlmError,
  detectProviderLabel,
  profileDisplayName,
  getKeyFor,
  setKeyFor,
  hostOf,
  normalizeHost,
  getSiteRule,
  setSiteRule,
  shouldAutoTranslate,
  smartTargetFor,
  parseGlossary,
  parseGlossaryFile,
  mergeGlossaryText,
  normalizeGlossaryUrl,
  parseGlossaryUrls,
  combineGlossaryLists,
  matchGlossary,
  isSingleWord,
  buildWordMessages,
  parseWordResult,
  estimateCostCny,
  formatCostCny,
  normalizeUsage,
  recordUsage,
  cacheKey,
  targetForSystemLang,
  FEEDBACK_ISSUE_URL,
  describeEnvFromUA,
  buildDiagnosticInfo,
  buildFeedbackIssueUrl
} from '../src/lib.js';

test('targetForSystemLang：默认译入语言跟着系统语言走', () => {
  assert.equal(targetForSystemLang('zh-CN'), 'zh-CN');
  assert.equal(targetForSystemLang('zh-TW'), 'zh-TW');
  assert.equal(targetForSystemLang('en-US'), 'en');
  assert.equal(targetForSystemLang('fr-FR'), 'fr');
  assert.equal(targetForSystemLang('de-DE'), 'de');
  assert.equal(targetForSystemLang('pt-BR'), 'en', '不支持的语言回落到英文');
  assert.equal(targetForSystemLang(''), 'en');
});

test('Key 按配置/服务商隔离：切到别家模型时拿不到 DeepSeek 的 Key', () => {
  const s = mergeSettings({ llm: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-deep', model: 'deepseek-chat' } });
  assert.equal(getKeyFor(s), 'sk-deep', '旧的单字段 Key 要自动迁移进 llmProfiles');
  assert.equal(s.llm.apiKey, '', '旧单字段应清空');
  assert.equal(s.llmProfiles.length, 1);
  assert.equal(s.llmProfiles[0].label, 'DeepSeek');

  const multi = mergeSettings({
    llmProfiles: [
      { id: 'p1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-deep', model: 'deepseek-chat', jsonMode: true },
      { id: 'p2', label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: '', model: 'qwen-plus', jsonMode: true }
    ],
    activeLlmId: 'p2'
  });
  assert.equal(getKeyFor(multi), '', '切到未配 Key 的通义模型时不该拿到 DeepSeek 的 Key');

  const withQwen = mergeSettings({
    ...multi,
    llmProfiles: multi.llmProfiles.map((p) => (p.id === 'p2' ? { ...p, apiKey: 'sk-qwen' } : p))
  });
  assert.equal(getKeyFor(withQwen), 'sk-qwen');
  assert.equal(withQwen.llmProfiles[0].apiKey, 'sk-deep', '两家模型的 Key 各自保留');

  const back = mergeSettings({ ...withQwen, activeLlmId: 'p1' });
  assert.equal(getKeyFor(back), 'sk-deep', '切回 DeepSeek 还能用回原 Key');
});

test('hostOf：坏地址不炸', () => {
  assert.equal(hostOf('https://api.deepseek.com/v1'), 'api.deepseek.com');
  assert.equal(hostOf('not a url'), '');
  assert.equal(hostOf(null), '');
});

test('convertCurrencies：常见写法都能补上人民币估价', () => {
  const rates = { ZAR: 2.5, USD: 0.14, EUR: 0.13 };
  // 30 万兰特 ÷ 2.5 = 12 万
  assert.equal(convertCurrencies('ZAR 300K', rates), 'ZAR 300K（≈¥12万）');
  assert.equal(convertCurrencies('300K南非兰特', rates), '300K南非兰特（≈¥12万）');
  assert.equal(convertCurrencies('预算 20M ZAR', rates), '预算 20M ZAR（≈¥800万）');
  assert.equal(convertCurrencies('$1,200', rates), '$1,200（≈¥8571）');
  assert.equal(convertCurrencies('报价 €500', rates), '报价 €500（≈¥3846）');
});

test('convertCurrencies：不重复加、不碰人民币、没汇率就原样返回', () => {
  const rates = { ZAR: 2.5, USD: 0.14 };
  const once = convertCurrencies('ZAR 300K', rates);
  assert.equal(convertCurrencies(once, rates), once, '已经换算过的不该再加一层');
  assert.equal(convertCurrencies('人民币 300 元', rates), '人民币 300 元');
  assert.equal(convertCurrencies('ZAR 300K', null), 'ZAR 300K');
  assert.equal(convertCurrencies('ZAR 300K', { EUR: 0.13 }), 'ZAR 300K', '没有该币种汇率就跳过');
  assert.equal(convertCurrencies('no money here', rates), 'no money here');
});

test('formatCny：大数用万/亿，小数保留两位', () => {
  assert.equal(formatCny(120000), '12万');
  assert.equal(formatCny(1150), '1150');
  assert.equal(formatCny(3.2), '3.2');
  assert.equal(formatCny(120000000), '1.2亿');
});

test('sanitizeImported：只收白名单字段，兼容包装格式，脏值被纠正', () => {
  const wrapped = sanitizeImported({ settings: { provider: 'llm', llm: { apiKey: 'sk-a' }, evil: 'x' } });
  assert.equal(wrapped.provider, 'llm');
  assert.equal(getKeyFor(wrapped), 'sk-a');
  assert.equal(wrapped.evil, undefined, '未知字段不该进设置');
  assert.equal(wrapped.target, 'zh-CN', '缺字段回落到默认');

  const bare = sanitizeImported({ provider: 'nope', target: 'xx', llm: { baseUrl: 'http://127.0.0.1:1/v1' } });
  assert.equal(bare.provider, 'mymemory');
  assert.equal(bare.target, 'zh-CN');
  assert.equal(bare.llm.baseUrl, 'http://127.0.0.1:1/v1');

  assert.equal(sanitizeImported(null).provider, 'mymemory');
  assert.equal(sanitizeImported('不是对象').provider, 'mymemory');
});

test('buildExportPayload：带应用标记、时间和设置', () => {
  const p = buildExportPayload({ provider: 'llm', target: 'ja', llmProfiles: [] }, new Date('2026-10-22T00:00:00Z'));
  assert.equal(p.app, 'whale-translator');
  assert.equal(p.format, 2);
  assert.equal(p.exportedAt, '2026-10-22T00:00:00.000Z');
  assert.equal(p.settings.provider, 'llm');
  assert.match(p.note, /Key/);
});

test('导入/导出：金额换算开关也要能带过去', () => {
  const s = sanitizeImported({ settings: { autoCurrency: false, provider: 'llm' } });
  assert.equal(s.autoCurrency, false, '关掉的换算开关不该被重置成开');
});

test('decodeEntities：坏实体不炸', () => {
  assert.equal(decodeEntities('&#99999999; ok'), ' ok');
  assert.equal(decodeEntities('&#x110000;'), '');
});

test('mergeSettings：空值补默认（无硬编码模型），脏值被纠正', () => {
  const s = mergeSettings(undefined);
  assert.equal(s.provider, 'mymemory');
  assert.equal(s.target, 'zh-CN');
  assert.equal(s.mode, 'bilingual');
  assert.equal(s.visibleOnly, true);
  assert.deepEqual(s.llmProfiles, []);
  assert.equal(s.activeLlmId, '');
  assert.equal(getActiveLlm(s), null);

  const bad = mergeSettings({ provider: 'baidu', target: 'klingon', mode: 'weird', auto: 1 });
  assert.equal(bad.provider, 'mymemory');
  assert.equal(bad.target, 'zh-CN');
  assert.equal(bad.mode, 'bilingual');
  assert.equal(bad.auto, true);
});

test('mergeSettings：旧版单配置 llm 自动迁移为 llmProfiles（含多 host Key 保留）', () => {
  const s = mergeSettings({
    provider: 'llm',
    llm: {
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      keys: {
        'api.deepseek.com': 'sk-deep',
        'api.openai.com': 'sk-openai'
      }
    }
  });
  assert.equal(s.provider, 'llm');
  assert.equal(s.llmProfiles.length, 2);
  assert.equal(getActiveLlm(s).baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(getActiveLlm(s).apiKey, 'sk-deep');
  assert.equal(getActiveLlm(s).label, 'DeepSeek');
  assert.ok(s.llmProfiles.some((p) => p.label === 'GPT' && p.apiKey === 'sk-openai'));
});

test('detectProviderLabel 与 profileDisplayName：按域名自动识别、同商多模型自动消歧', () => {
  assert.equal(detectProviderLabel('https://api.deepseek.com/v1'), 'DeepSeek');
  assert.equal(detectProviderLabel('https://api.openai.com/v1'), 'GPT');
  assert.equal(detectProviderLabel('https://generativelanguage.googleapis.com/v1beta/openai'), 'Gemini');
  assert.equal(detectProviderLabel('https://dashscope.aliyuncs.com/compatible-mode/v1', '', 'zh'), '通义千问');
  assert.equal(detectProviderLabel('https://dashscope.aliyuncs.com/compatible-mode/v1', '', 'en'), 'Qwen');
  assert.equal(detectProviderLabel('https://open.bigmodel.cn/api/paas/v4', '', 'zh'), '智谱 GLM');
  assert.equal(detectProviderLabel('https://api.siliconflow.cn/v1', '', 'zh'), '硅基流动');
  assert.equal(detectProviderLabel('http://localhost:11434/v1', '', 'zh'), '本地模型');
  assert.equal(detectProviderLabel('http://127.0.0.1:8080/v1', '', 'en'), 'Local model');
  assert.equal(detectProviderLabel('https://api.myrelay.example.com/v1'), 'myrelay.example.com');

  const list = [
    { id: '1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    { id: '2', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-reasoner' },
    { id: '3', label: 'GPT', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' }
  ];
  assert.equal(profileDisplayName(list[0], list), 'DeepSeek · deepseek-chat');
  assert.equal(profileDisplayName(list[1], list), 'DeepSeek · deepseek-reasoner');
  assert.equal(profileDisplayName(list[2], list), 'GPT');
});

test('looksTranslated：中文不再翻，英文要翻', () => {
  assert.equal(looksTranslated('今天天气很好，我们去海边吧。', 'zh-CN'), true);
  assert.equal(looksTranslated('The quick brown fox jumps over the lazy dog.', 'zh-CN'), false);
  assert.equal(looksTranslated('12345 !!! 😀', 'zh-CN'), true);
  assert.equal(looksTranslated('', 'zh-CN'), true);
  assert.equal(looksTranslated('Hello world', 'en'), true);
  assert.equal(looksTranslated('你好世界', 'en'), false);
  // 中英混排，主体是中文
  assert.equal(looksTranslated('DeepSeek 发布了新的 V3 模型，速度很快。', 'zh-CN'), true);
});

test('chunkText：按句切分，不超长，拼回原文', () => {
  const text = 'First sentence here. Second sentence is a bit longer! Third one? And a fourth.';
  const parts = chunkText(text, 25);
  assert.ok(parts.length > 1);
  assert.equal(parts.join(''), text);
  for (const p of parts) assert.ok(p.length <= 25, `chunk too long: ${p.length}`);
});

test('chunkText：没有标点的长文本也能硬切', () => {
  const text = 'a'.repeat(100);
  const parts = chunkText(text, 30);
  assert.equal(parts.join(''), text);
  assert.ok(parts.every((p) => p.length <= 30));
});

test('flattenForRequest + rejoinResults：长文拆分后能拼回', () => {
  const texts = ['Short one.', 'x'.repeat(50) + '. ' + 'y'.repeat(50) + '.'];
  const { parts, index } = flattenForRequest(texts, 40);
  assert.ok(parts.length >= 3);
  assert.equal(index.length, parts.length);
  const results = parts.map((p) => p.toUpperCase());
  const joined = rejoinResults(results, index, texts.length);
  assert.equal(joined[0], 'SHORT ONE.');
  assert.equal(joined[1], texts[1].toUpperCase());
});

test('parseTranslationArray：各种脏格式', () => {
  assert.deepEqual(parseTranslationArray('{"translations":["甲","乙"]}', 2), ['甲', '乙']);
  assert.deepEqual(parseTranslationArray('```json\n{"translations":["甲","乙"]}\n```', 2), ['甲', '乙']);
  assert.deepEqual(parseTranslationArray('好的，结果如下：{"translations":["甲"]}', 1), ['甲']);
  assert.deepEqual(parseTranslationArray('["甲","乙"]', 2), ['甲', '乙']);
  assert.deepEqual(parseTranslationArray('{"translations":[{"text":"甲"}]}', 1), ['甲']);
  // 条数不符 → null，让上层重试
  assert.equal(parseTranslationArray('{"translations":["甲"]}', 2), null);
  assert.equal(parseTranslationArray('这不是 JSON', 1), null);
  assert.equal(parseTranslationArray('', 1), null);
});

test('buildMessages：系统提示带目标语言，用户消息是 JSON 数组', () => {
  const msgs = buildMessages(['Hello', 'World'], 'ja');
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].role, 'system');
  assert.match(msgs[0].content, /日本語/);
  assert.match(msgs[0].content, /translations/);
  assert.deepEqual(JSON.parse(msgs[1].content), ['Hello', 'World']);
});

test('describeHttpError：常见状态码给人话', () => {
  assert.match(describeHttpError(401, 'llm'), /Key 无效/);
  assert.match(describeHttpError(429, 'edge'), /频繁/);
  assert.match(describeHttpError(503, 'google'), /服务端/);
});

test('cacheKey：按接口 + 目标语言隔离', () => {
  const a = cacheKey({ provider: 'edge', target: 'zh-CN' }, 'hi');
  const b = cacheKey({ provider: 'llm', target: 'zh-CN' }, 'hi');
  const c = cacheKey({ provider: 'edge', target: 'ja' }, 'hi');
  assert.notEqual(a, b);
  assert.notEqual(a, c);
});

test('chunkByBytes：按字节切，不超限，拼回原文', () => {
  const text = 'Whales sing in the deep ocean and travel for miles every single day.';
  const parts = chunkByBytes(text, 30);
  assert.equal(parts.join(''), text);
  for (const p of parts) assert.ok(new TextEncoder().encode(p).length <= 30);
  // 中文：3 字节一个字，不能按字符数算
  const zh = '鲸鱼在深海里唱歌，声音可以传到很远很远的地方。'.repeat(3);
  const zhParts = chunkByBytes(zh, 30);
  assert.equal(zhParts.join(''), zh);
  for (const p of zhParts) assert.ok(new TextEncoder().encode(p).length <= 30, p);
});

test('decodeEntities：把 HTML 实体还原', () => {
  assert.equal(decodeEntities('Tom &amp; Jerry &#39;quote&#39; &quot;x&quot; &lt;b&gt;'), `Tom & Jerry 'quote' "x" <b>`);
  assert.equal(decodeEntities('中文 &#20320;'), '中文 你');
});

test('looksTranslated：日文里的汉字不该被当成中文', () => {
  assert.equal(looksTranslated('これは日本語のテストです', 'zh-CN'), false);
  assert.equal(looksTranslated('東京大学人工知能研究所の発表', 'zh-CN'), false, '汉字多于假名的日文也不能误判成中文');
  assert.equal(looksTranslated('東京大学人工知能研究所の発表', 'ja'), false, '仅 1 个假名仍保守判断');
  assert.equal(looksTranslated('これは日本語のテストです', 'ja'), true);
  assert.equal(looksTranslated('안녕하세요 반갑습니다', 'ko'), true);
  assert.equal(looksTranslated('Привет, как дела сегодня?', 'ru'), true);
  assert.equal(looksTranslated("Bonjour, c'est une page en français pour vous.", 'fr'), true);
  assert.equal(looksTranslated('This is a simple English sentence for testing.', 'fr'), false);
});

test('convertCurrencies：兼容小写汇率键、识别港币/澳元、不误伤代码变量', () => {
  const lowerRates = { zar: 2.5, usd: 0.14, hkd: 1.08, aud: 0.21 };
  assert.equal(convertCurrencies('ZAR 300K', lowerRates), 'ZAR 300K（≈¥12万）');
  assert.equal(convertCurrencies('价格 HK$108', lowerRates), '价格 HK$108（≈¥100）');
  assert.equal(convertCurrencies('预算 A$210', lowerRates), '预算 A$210（≈¥1000）');
  assert.equal(convertCurrencies('命令 `echo $1` 和 $2/foo 不该换算', lowerRates), '命令 `echo $1` 和 $2/foo 不该换算');
});

test('站点规则：优先级高于全局 auto 开关', () => {
  assert.equal(normalizeHost('https://GitHub.com/user/repo'), 'github.com');
  assert.equal(normalizeHost('chrome://extensions'), '');
  const s = mergeSettings({ auto: false, siteRules: { 'github.com': 'auto', 'example.cn': 'never' } });
  assert.equal(shouldAutoTranslate(s, 'github.com'), true);
  assert.equal(shouldAutoTranslate(s, 'other.com'), false);
  const s2 = mergeSettings({ auto: true, siteRules: setSiteRule(s, 'example.cn', 'never') });
  assert.equal(shouldAutoTranslate(s2, 'example.cn'), false);
  assert.equal(getSiteRule(s2, 'https://example.cn/a'), 'never');
});

test('术语表与译风：只注入本批命中的词条以省 token', () => {
  const list = parseGlossary('# 注释\nAgent=智能体\nWhale => 鲸译\nUnusedTerm=不该出现');
  assert.equal(list.length, 2 + 1);
  const matched = matchGlossary(['Build an Agent with Whale today.'], list);
  assert.equal(matched.length, 2);
  const msgs = buildMessages(['Build an Agent today.'], 'zh-CN', {
    tone: 'tech',
    pageTitle: 'AI Agent Docs',
    glossary: list
  });
  assert.match(msgs[0].content, /技术文档/);
  assert.match(msgs[0].content, /AI Agent Docs/);
  assert.match(msgs[0].content, /Agent→智能体/);
  assert.doesNotMatch(msgs[0].content, /UnusedTerm/);
});

test('cacheKey：大模型按模型/译风/命中术语/页面标题语境隔离', () => {
  const s1 = mergeSettings({
    provider: 'llm',
    target: 'zh-CN',
    tone: 'default',
    llmProfiles: [
      { id: 'p1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'm1', jsonMode: true },
      { id: 'p2', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'm2', jsonMode: true }
    ],
    activeLlmId: 'p1'
  });
  const s2 = mergeSettings({ ...s1, activeLlmId: 'p2' });
  const s3 = mergeSettings({ ...s1, tone: 'tech' });
  const s4 = mergeSettings({ ...s1, glossary: 'Agent=智能体' });
  assert.notEqual(cacheKey(s1, 'Agent test', 'llm'), cacheKey(s2, 'Agent test', 'llm'));
  assert.notEqual(cacheKey(s1, 'Agent test', 'llm'), cacheKey(s3, 'Agent test', 'llm'));
  assert.notEqual(cacheKey(s1, 'Agent test', 'llm'), cacheKey(s4, 'Agent test', 'llm'));
  assert.notEqual(
    cacheKey(s1, 'Apple', 'llm', 'Fruit Guide'),
    cacheKey(s1, 'Apple', 'llm', 'Tech Stock News'),
    '不同页面标题语境不应混用大模型缓存'
  );
  assert.equal(
    cacheKey(s1, 'Apple', 'llm', 'Fruit Guide'),
    cacheKey(s1, 'Apple', 'llm', 'Fruit Guide'),
    '相同页面标题语境应命中缓存'
  );
});

test('buildExportPayload 与 preserveLocalKeysOnImport：脱敏剥离全部 profile Key 且导入保留本机 Key', () => {
  const s = mergeSettings({
    provider: 'llm',
    glossary: 'Agent=智能体',
    siteRules: { 'github.com': 'auto' },
    llmProfiles: [
      { id: 'p1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-secret-1', model: 'deepseek-chat', jsonMode: true },
      { id: 'p2', label: 'GPT', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-secret-2', model: 'gpt-4o-mini', jsonMode: true }
    ],
    activeLlmId: 'p1'
  });
  const safe = buildExportPayload(s, new Date('2026-12-26T00:00:00Z'), { includeKeys: false });
  assert.equal(safe.includesKeys, false);
  assert.equal(safe.settings.llmProfiles.length, 2);
  assert.ok(safe.settings.llmProfiles.every((p) => p.apiKey === ''), '脱敏导出必须清空每条 profile 的 apiKey');
  assert.deepEqual(safe.settings.llm.keys, {});
  assert.equal(safe.settings.glossary, 'Agent=智能体');

  // 导入脱敏文件到已有本机 Key 的环境时，应按 id / baseUrl+model 保留原 Key
  const imported = sanitizeImported(safe);
  const { settings: restored, keptCount } = preserveLocalKeysOnImport(imported, s);
  assert.equal(keptCount, 2);
  assert.equal(restored.llmProfiles[0].apiKey, 'sk-secret-1');
  assert.equal(restored.llmProfiles[1].apiKey, 'sk-secret-2');

  const full = buildExportPayload(s, new Date('2026-12-26T00:00:00Z'), { includeKeys: true });
  assert.equal(full.includesKeys, true);
  assert.equal(full.settings.llmProfiles[0].apiKey, 'sk-secret-1');
});

test('smartTargetFor：法语/日语用户贴英文时不强行翻成中文', () => {
  assert.equal(smartTargetFor('你好世界', 'zh-CN', 'zh').code, 'en');
  assert.equal(smartTargetFor('Hello world', 'zh-CN', 'zh').code, 'zh-CN');
  assert.equal(smartTargetFor('Hello world', 'fr', 'fr').code, 'fr');
  assert.equal(smartTargetFor("Bonjour, c'est une page en français pour vous.", 'fr', 'fr').code, 'en');
});

test('单词词典：判断单词与解析词典 JSON', () => {
  assert.equal(isSingleWord('magnificent'), true);
  assert.equal(isSingleWord('blue whales'), false);
  assert.equal(isSingleWord('你好'), false);
  const msgs = buildWordMessages('whale', 'zh-CN');
  assert.equal(msgs[1].content, 'whale');
  const parsed = parseWordResult('```json\n{"word":"whale","phonetic":"/weɪl/","pos":"n.","meanings":["鲸鱼"],"example":"A blue whale."}\n```');
  assert.equal(parsed.phonetic, '/weɪl/');
  assert.deepEqual(parsed.meanings, ['鲸鱼']);
});

test('Token 费用估算与按天滚动账本', () => {
  assert.equal(estimateCostCny('qwen-flash', 'http://localhost:11434/v1', 10000, 10000), 0);
  const c = estimateCostCny('qwen-flash', 'https://dashscope.aliyuncs.com/v1', 1_000_000, 1_000_000);
  assert.ok(Math.abs(c - 1.65) < 1e-6);
  assert.equal(formatCostCny(0), '¥0');
  assert.equal(formatCostCny(0.0004), '<¥0.001');
  const u1 = recordUsage(null, { llmRequests: 1, promptTokens: 500, completionTokens: 200, costCny: 0.002, cacheHits: 3 }, '2026-12-25');
  assert.equal(u1.today.cacheHits, 3);
  assert.equal(u1.total.promptTokens, 500);
  // 跨天后 today 归零，total 保留
  const u2 = normalizeUsage(u1, '2026-12-26');
  assert.equal(u2.today.promptTokens, 0);
  assert.equal(u2.total.promptTokens, 500);
  assert.equal(u2.total.cacheHits, 3);
});

test('源语言设置：默认值 auto、缓存键隔离与精简语言名', () => {
  const s = mergeSettings({ source: 'ja', target: 'zh-CN' });
  assert.equal(s.source, 'ja');
  assert.equal(mergeSettings({ source: 'invalid' }).source, 'auto');
  assert.notEqual(cacheKey({ provider: 'mymemory', source: 'ja', target: 'zh-CN' }, 'hi'), cacheKey({ provider: 'mymemory', source: 'auto', target: 'zh-CN' }, 'hi'));
  assert.equal(langShortName('auto', 'zh'), '自动检测语言');
  assert.equal(langShortName('zh-CN', 'zh'), '中文（简体）');
  assert.equal(langShortName('auto', 'fr'), 'Détection auto');
  const msgs = buildMessages(['テスト'], 'zh-CN', { source: 'ja' });
  assert.match(msgs[0].content, /原文语言：日语/);
});

test('parseGlossary / parseGlossaryFile：兼容 =、英文/中文逗号、同行多组、CSV 引号与表头、TSV', () => {
  const mixed = [
    '# 注释行',
    'Agent=智能体, Prompt=提示词',
    'Token=词元，Context=上下文',
    'Hello, world=你好，世界',
    'Latency,延迟',
    'Throughput，吞吐量'
  ].join('\n');
  const entries = parseGlossary(mixed);
  const map = Object.fromEntries(entries.map((e) => [e.src, e.dst]));
  assert.equal(map.Agent, '智能体');
  assert.equal(map.Prompt, '提示词');
  assert.equal(map.Token, '词元');
  assert.equal(map.Context, '上下文');
  assert.equal(map['Hello, world'], '你好，世界', '含逗号的原文=译文不应被拆坏');
  assert.equal(map.Latency, '延迟');
  assert.equal(map.Throughput, '吞吐量');

  // CSV：跳过表头 + 支持引号内逗号与 "" 转义
  const csv = '\uFEFFsource,target\n"Alpha, Inc.","阿尔法 ""科技"" 公司"\nBeta,贝塔\n';
  const csvEntries = parseGlossaryFile(csv, 'terms.csv');
  assert.equal(csvEntries.length, 2);
  assert.deepEqual(csvEntries[0], { src: 'Alpha, Inc.', dst: '阿尔法 "科技" 公司' });
  assert.deepEqual(csvEntries[1], { src: 'Beta', dst: '贝塔' });

  // TSV：跳过表头 + Tab 分隔
  const tsv = 'en\tzh\nWhale\t鲸鱼\nKrill\t磷虾\n';
  const tsvEntries = parseGlossaryFile(tsv, 'terms.tsv');
  assert.equal(tsvEntries.length, 2);
  assert.deepEqual(tsvEntries[0], { src: 'Whale', dst: '鲸鱼' });

  // CSV 字段里带等号时，不能误走 KV 解析（引号可选）；带查询串的 URL 仍要按文件类型识别
  const csvEq = 'source,target\nFormula,a=b\nC=C,C语言\n';
  assert.deepEqual(parseGlossaryFile(csvEq, 'terms.csv'), [
    { src: 'Formula', dst: 'a=b' },
    { src: 'C=C', dst: 'C语言' }
  ]);
  assert.deepEqual(parseGlossaryFile(csvEq, 'https://example.com/terms.csv?ref=main'), [
    { src: 'Formula', dst: 'a=b' },
    { src: 'C=C', dst: 'C语言' }
  ]);
});

test('mergeGlossaryText 与 combineGlossaryLists：去重保留手动词条优先级', () => {
  const existing = '# 我的词库\nAgent=我的智能体\n';
  const incoming = [
    { src: '  agent ', dst: '被忽略的覆盖译文' },
    { src: 'Prompt', dst: '提示词' },
    { src: 'Prompt', dst: '重复项' }
  ];
  const merged = mergeGlossaryText(existing, incoming);
  assert.equal(merged.addedCount, 1);
  assert.equal(merged.skippedCount, 2);
  assert.match(merged.text, /Agent=我的智能体/);
  assert.match(merged.text, /Prompt=提示词/);
  assert.doesNotMatch(merged.text, /被忽略的覆盖译文/);

  const combined = combineGlossaryLists(
    [{ src: 'Agent', dst: '手动优先' }],
    [{ src: 'agent', dst: '远程低优' }, { src: 'Vector', dst: '向量' }]
  );
  assert.deepEqual(combined, [
    { src: 'Agent', dst: '手动优先' },
    { src: 'Vector', dst: '向量' }
  ]);
});

test('normalizeGlossaryUrl：GitHub /blob/、/raw/、Gist 自动转直链，拦截仓库主页与目录页', () => {
  // 1. GitHub /blob/ 网页链接 → raw.githubusercontent.com
  const ghBlob = normalizeGlossaryUrl(
    'https://github.com/wangyifan411/ML-English-Chinese-Cheat-Sheet/blob/main/word_list.csv'
  );
  assert.equal(ghBlob.ok, true);
  assert.equal(ghBlob.converted, true);
  assert.equal(
    ghBlob.url,
    'https://raw.githubusercontent.com/wangyifan411/ML-English-Chinese-Cheat-Sheet/main/word_list.csv'
  );
  assert.equal(
    ghBlob.originalUrl,
    'https://github.com/wangyifan411/ML-English-Chinese-Cheat-Sheet/blob/main/word_list.csv'
  );

  // 2. GitHub /raw/ 与已是 raw.githubusercontent.com
  const ghRaw = normalizeGlossaryUrl('https://github.com/owner/repo/raw/main/sub/terms.txt');
  assert.equal(ghRaw.ok, true);
  assert.equal(ghRaw.converted, true);
  assert.equal(ghRaw.url, 'https://raw.githubusercontent.com/owner/repo/main/sub/terms.txt');

  const alreadyRaw = normalizeGlossaryUrl('https://raw.githubusercontent.com/owner/repo/main/terms.tsv');
  assert.equal(alreadyRaw.ok, true);
  assert.equal(alreadyRaw.converted, false);
  assert.equal(alreadyRaw.url, 'https://raw.githubusercontent.com/owner/repo/main/terms.tsv');

  // 3. Gist 网页链接（含带 #file-... 锚点与带 rev）→ gist.githubusercontent.com/.../raw
  const gistBase = normalizeGlossaryUrl('https://gist.github.com/alice/0123456789abcdef');
  assert.equal(gistBase.ok, true);
  assert.equal(gistBase.converted, true);
  assert.equal(gistBase.url, 'https://gist.githubusercontent.com/alice/0123456789abcdef/raw');

  const gistHash = normalizeGlossaryUrl('https://gist.github.com/alice/0123456789abcdef#file-glossary-csv');
  assert.equal(gistHash.ok, true);
  assert.equal(gistHash.converted, true);
  assert.equal(gistHash.url, 'https://gist.githubusercontent.com/alice/0123456789abcdef/raw');

  const gistRev = normalizeGlossaryUrl('https://gist.github.com/alice/0123456789abcdef/a1b2c3d4e5f6');
  assert.equal(gistRev.ok, true);
  assert.equal(gistRev.converted, true);
  assert.equal(gistRev.url, 'https://gist.githubusercontent.com/alice/0123456789abcdef/raw/a1b2c3d4e5f6');

  const alreadyGistRaw = normalizeGlossaryUrl('https://gist.githubusercontent.com/alice/0123456789abcdef/raw');
  assert.equal(alreadyGistRaw.ok, true);
  assert.equal(alreadyGistRaw.converted, false);
  assert.equal(alreadyGistRaw.url, 'https://gist.githubusercontent.com/alice/0123456789abcdef/raw');

  // 4. 误填 GitHub 仓库主页或 /tree/ 目录页 → 拦截并给出新手友好中文提示
  const repoHome = normalizeGlossaryUrl('https://github.com/wangyifan411/ML-English-Chinese-Cheat-Sheet');
  assert.equal(repoHome.ok, false);
  assert.match(repoHome.error, /仓库主页或文件夹/);

  const treeDir = normalizeGlossaryUrl('https://github.com/wangyifan411/ML-English-Chinese-Cheat-Sheet/tree/main/docs');
  assert.equal(treeDir.ok, false);
  assert.match(treeDir.error, /仓库主页或文件夹/);

  // 5. 普通外部 .txt / .csv 直链原样通过；非法协议或格式拦截
  const direct = normalizeGlossaryUrl('https://example.com/dict/terms.csv');
  assert.equal(direct.ok, true);
  assert.equal(direct.converted, false);
  assert.equal(direct.url, 'https://example.com/dict/terms.csv');

  const badProto = normalizeGlossaryUrl('javascript:alert(1)');
  assert.equal(badProto.ok, false);
  assert.match(badProto.error, /http:\/\/ 或 https:\/\//);

  const badFile = normalizeGlossaryUrl('file:///etc/passwd');
  assert.equal(badFile.ok, false);
});

test('parseGlossaryUrls：支持逗号/中文逗号/换行批量拆分、自动转换 GitHub 网址并过滤非法协议', () => {
  const r = parseGlossaryUrls(
    'https://github.com/a/b/blob/main/g1.txt, https://example.com/g2.csv，\nhttp://127.0.0.1:8080/g3.tsv\nhttps://github.com/a/b\njavascript:alert(1)\nnot-a-url\nhttps://example.com/g2.csv'
  );
  assert.deepEqual(r.urls, [
    'https://raw.githubusercontent.com/a/b/main/g1.txt',
    'https://example.com/g2.csv',
    'http://127.0.0.1:8080/g3.tsv'
  ]);
  assert.equal(r.convertedCount, 1);
  assert.deepEqual(r.invalid, ['https://github.com/a/b', 'javascript:alert(1)', 'not-a-url']);
  assert.match(r.errors[0].error, /仓库主页或文件夹/);

  const imported = sanitizeImported({ settings: { glossaryUrls: ['https://example.com/g.txt', 'file:///etc/passwd'] } });
  assert.deepEqual(imported.glossaryUrls, ['https://example.com/g.txt']);
});

test('导入/导出：保留样式、译风、术语表、输入框翻译和站点规则', () => {
  const s = sanitizeImported({
    settings: {
      trStyle: 'highlight',
      tone: 'tech',
      glossary: 'Agent=智能体',
      inputTranslate: false,
      siteRules: { 'github.com': 'auto', 'bad': 'hack' }
    }
  });
  assert.equal(s.trStyle, 'highlight');
  assert.equal(s.tone, 'tech');
  assert.equal(s.glossary, 'Agent=智能体');
  assert.equal(s.inputTranslate, false);
  assert.deepEqual(s.siteRules, { 'github.com': 'auto' });
});

test('buildDiagnosticInfo：严格脱敏，绝不包含 API Key、完整 baseUrl、私密中转域名、术语表正文与词库 URL', () => {
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36 Edg/145.0.3800.97';
  assert.equal(describeEnvFromUA(ua), 'Edge 145.0.3800.97 / Windows 10/11');

  // 1. 常见官方服务商：展示自动识别名 DeepSeek 与远程词库数量
  const officialSettings = mergeSettings({
    provider: 'llm',
    llmProfiles: [
      {
        id: 'p1',
        label: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-deep-secret-99999',
        model: 'deepseek-chat',
        jsonMode: true
      }
    ],
    activeLlmId: 'p1',
    glossary: 'ProjectOmega=绝密代号\nSecretClient=内部客户',
    glossaryUrls: [
      'https://raw.githubusercontent.com/private-org/secret-repo/main/internal.csv',
      'https://my-corp.example.net/terms.txt'
    ],
    siteRules: { 'intranet.company.local': 'never' }
  });
  const diagOfficial = buildDiagnosticInfo({
    version: '1.9.2',
    uiLanguage: 'zh-CN',
    userAgent: ua,
    settings: officialSettings
  });
  assert.match(diagOfficial, /v1\.9\.2/);
  assert.match(diagOfficial, /zh-CN/);
  assert.match(diagOfficial, /Edge 145\.0\.3800\.97 \/ Windows 10\/11/);
  assert.match(diagOfficial, /当前模型配置：DeepSeek/);
  assert.match(diagOfficial, /远程词库：已启用（2 个）/);
  for (const forbidden of [
    'sk-deep-secret-99999',
    'https://api.deepseek.com/v1',
    'ProjectOmega',
    '绝密代号',
    'SecretClient',
    'private-org',
    'secret-repo',
    'my-corp.example.net',
    'internal.csv',
    'intranet.company.local'
  ]) {
    assert.equal(diagOfficial.includes(forbidden), false, `诊断信息不应泄露敏感内容：${forbidden}`);
  }

  // 2. 自定义中转站：即使 label 存的是私密域名或误填了 URL/Key，也强制脱敏为「自定义接口」
  const relaySettings = mergeSettings({
    provider: 'llm',
    llmProfiles: [
      {
        id: 'p2',
        label: 'private-relay.internal.corp',
        baseUrl: 'https://private-relay.internal.corp:8443/secret/v1',
        apiKey: 'sk-relay-super-secret',
        model: 'internal-model-x',
        jsonMode: true
      }
    ],
    activeLlmId: 'p2',
    glossaryUrls: []
  });
  const diagRelay = buildDiagnosticInfo({
    version: '2.0.1',
    uiLanguage: 'zh',
    userAgent: ua,
    settings: relaySettings
  });
  assert.match(diagRelay, /当前模型配置：自定义接口/);
  assert.match(diagRelay, /远程词库：未启用（0 个）/);
  assert.equal(diagRelay.includes('private-relay.internal.corp'), false);
  assert.equal(diagRelay.includes('8443'), false);
  assert.equal(diagRelay.includes('/secret/v1'), false);
  assert.equal(diagRelay.includes('sk-relay-super-secret'), false);
  assert.equal(diagRelay.includes('internal-model-x'), false);

  // 3. 无模型配置时显示「无」（en 为 None，fr 为 Aucun）
  const emptySettings = mergeSettings({ llmProfiles: [], activeLlmId: '', glossaryUrls: [] });
  assert.match(buildDiagnosticInfo({ version: '1.8.0', uiLanguage: 'zh', userAgent: ua, settings: emptySettings }), /当前模型配置：无/);
  assert.match(buildDiagnosticInfo({ version: '1.8.0', uiLanguage: 'en-US', userAgent: ua, settings: emptySettings }), /Active LLM profile: None/);
  assert.match(buildDiagnosticInfo({ version: '1.8.0', uiLanguage: 'fr-FR', userAgent: ua, settings: emptySettings }), /Profil LLM actif : Aucun/);
});

test('buildFeedbackIssueUrl：正确 URL 编码并动态携带版本号与脱敏环境模板', () => {
  const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
  const s = mergeSettings({
    llmProfiles: [
      {
        id: 'p1',
        label: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-never-in-issue-url',
        model: 'deepseek-chat',
        jsonMode: true
      }
    ],
    activeLlmId: 'p1',
    glossary: 'ConfidentialTerm=机密译文',
    glossaryUrls: ['https://example.com/private-glossary.csv']
  });

  const href = buildFeedbackIssueUrl({
    version: '3.4.5',
    uiLanguage: 'zh-CN',
    userAgent: ua,
    settings: s,
    title: '[问题反馈] 划词弹窗测试'
  });
  assert.ok(href.startsWith(FEEDBACK_ISSUE_URL + '?'));
  const parsed = new URL(href);
  assert.equal(`${parsed.origin}${parsed.pathname}`, 'https://github.com/mm24trg2gy-star/whale-translator/issues/new');
  assert.equal(parsed.searchParams.get('title'), '[问题反馈] 划词弹窗测试');
  const body = parsed.searchParams.get('body') || '';
  assert.match(body, /v3\.4\.5/, '应动态携带传入的版本号');
  assert.match(body, /Chrome 131\.0\.0\.0 \/ macOS 14\.5/);
  assert.match(body, /复现步骤/);
  assert.match(body, /截图/);
  assert.equal(body.includes('sk-never-in-issue-url'), false);
  assert.equal(body.includes('https://api.deepseek.com/v1'), false);
  assert.equal(body.includes('ConfidentialTerm'), false);
  assert.equal(body.includes('private-glossary.csv'), false);

  // 英文 / 法文模板回归
  const enUrl = new URL(buildFeedbackIssueUrl({ version: '3.4.6', uiLanguage: 'en-US', userAgent: ua, settings: s }));
  assert.match(enUrl.searchParams.get('body') || '', /v3\.4\.6/);
  assert.match(enUrl.searchParams.get('body') || '', /Steps to reproduce/);

  const frUrl = new URL(buildFeedbackIssueUrl({ version: '3.4.7', uiLanguage: 'fr-FR', userAgent: ua, settings: s }));
  assert.match(frUrl.searchParams.get('body') || '', /v3\.4\.7/);
  assert.match(frUrl.searchParams.get('body') || '', /Étapes de reproduction/);
});

test('首选 + 备用模型管理：候选排除首选、删除备用自动清空、弹窗保持单大模型槽位', () => {
  const base = mergeSettings({
    provider: 'llm',
    llmProfiles: [
      { id: 'p1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-1', model: 'deepseek-chat', jsonMode: true },
      { id: 'p2', label: 'GPT', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-2', model: 'gpt-4o-mini', jsonMode: true },
      { id: 'p3', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'sk-3', model: 'glm-4-flash', jsonMode: true }
    ],
    activeLlmProfileId: 'p1',
    fallbackLlmProfileId: 'p2'
  });

  // activeLlmId 与 activeLlmProfileId 保持同步
  assert.equal(base.activeLlmId, 'p1');
  assert.equal(base.activeLlmProfileId, 'p1');
  assert.equal(base.fallbackLlmProfileId, 'p2');
  assert.equal(getActiveLlm(base).id, 'p1');
  assert.equal(getFallbackLlm(base).id, 'p2');

  // 备用候选自动排除当前首选，避免自己回退自己
  const candidates = getFallbackCandidates(base);
  assert.deepEqual(candidates.map((p) => p.id), ['p2', 'p3']);

  // 试图把备用设为当前首选自身 → 自动清空为 ''
  const selfFb = mergeSettings({ ...base, fallbackLlmProfileId: 'p1' });
  assert.equal(selfFb.fallbackLlmProfileId, '');
  assert.equal(getFallbackLlm(selfFb), null);

  // 首选切到原备用 p2 → 原备用自动清空
  const switched = mergeSettings({ ...base, activeLlmProfileId: 'p2' });
  assert.equal(switched.activeLlmId, 'p2');
  assert.equal(switched.activeLlmProfileId, 'p2');
  assert.equal(switched.fallbackLlmProfileId, '');

  // 删除当前备用模型 p2 → fallbackLlmProfileId 自动清空为 ''
  const afterDelFb = deleteLlmProfile(base, 'p2');
  assert.equal(afterDelFb.llmProfiles.length, 2);
  assert.equal(afterDelFb.activeLlmProfileId, 'p1');
  assert.equal(afterDelFb.fallbackLlmProfileId, '');
  assert.equal(getFallbackLlm(afterDelFb), null);

  // 仅有 p1(首选) + p2(备用) 时删掉 p1 → p2 升为首选，原备用自动清空不自指
  const twoOnly = mergeSettings({
    llmProfiles: base.llmProfiles.slice(0, 2),
    activeLlmProfileId: 'p1',
    fallbackLlmProfileId: 'p2'
  });
  const afterDelPrimary = deleteLlmProfile(twoOnly, 'p1');
  assert.equal(afterDelPrimary.activeLlmProfileId, 'p2');
  assert.equal(afterDelPrimary.fallbackLlmProfileId, '');

  // 导入导出保留 fallbackLlmProfileId
  const imported = sanitizeImported(buildExportPayload(base, new Date('2026-12-26T00:00:00Z'), { includeKeys: false }));
  assert.equal(imported.activeLlmProfileId, 'p1');
  assert.equal(imported.fallbackLlmProfileId, 'p2');

  // 弹窗服务商列表保持精简：仅 3 项（mymemory / google / 单个 llm 首选槽位）
  assert.deepEqual(PROVIDERS.map((p) => p.id), ['mymemory', 'google', 'llm']);
});

test('shouldFallbackLlmError：仅命中 429/余额不足/5xx/网络超时/模型不存在(1211)，401 等不回退', () => {
  assert.equal(shouldFallbackLlmError({ httpStatus: 429, message: '模型接口返回 429' }), true);
  assert.equal(shouldFallbackLlmError({ httpStatus: 402, rawDetail: 'Insufficient Balance' }), true);
  assert.equal(shouldFallbackLlmError({ httpStatus: 400, rawDetail: '{"error":{"code":"1113","message":"余额不足"}}' }), true);
  assert.equal(shouldFallbackLlmError({ httpStatus: 500, message: 'Internal Server Error' }), true);
  assert.equal(shouldFallbackLlmError({ httpStatus: 503, message: 'Service Unavailable' }), true);
  assert.equal(shouldFallbackLlmError({ name: 'TimeoutError', message: '请求超时（25 秒无响应）' }), true);
  assert.equal(shouldFallbackLlmError({ message: 'Failed to fetch' }), true);
  assert.equal(shouldFallbackLlmError({ httpStatus: 400, rawDetail: '{"error":{"code":"1211","message":"模型不存在"}}' }), true);
  assert.equal(shouldFallbackLlmError({ httpStatus: 404, rawDetail: '{"error":{"code":"model_not_found"}}' }), true);

  // 非回退错误：401 Key 无效、一般 400 请求格式错、解析失败 → 保持原报错
  assert.equal(shouldFallbackLlmError({ httpStatus: 401, message: 'Key 无效或没有权限' }), false);
  assert.equal(shouldFallbackLlmError({ httpStatus: 400, rawDetail: '{"error":{"message":"invalid temperature"}}' }), false);
  assert.equal(shouldFallbackLlmError({ message: '模型返回的条数/格式对不上' }), false);
});
