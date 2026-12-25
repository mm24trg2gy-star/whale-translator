// 用本地假接口跑一遍后台真实链路：设置 → 请求 → 解析 → 缓存 → 400 回退。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const store = {};
const listeners = { message: [], changed: [] };

globalThis.chrome = {
  storage: {
    local: {
      get: async (key) => {
        if (typeof key === 'string') return { [key]: store[key] };
        return { ...store };
      },
      set: async (obj) => { Object.assign(store, obj); }
    },
    onChanged: { addListener: (fn) => listeners.changed.push(fn) }
  },
  runtime: {
    onMessage: { addListener: (fn) => listeners.message.push(fn) },
    onInstalled: { addListener: () => {} },
    onStartup: { addListener: () => {} }
  },
  contextMenus: {
    removeAll: (cb) => cb && cb(),
    create: () => {},
    onClicked: { addListener: () => {} }
  },
  commands: { onCommand: { addListener: () => {} } },
  tabs: { query: async () => [], sendMessage: async () => ({}) }
};

await import('../src/background.js');

function send(msg) {
  return new Promise((resolve) => {
    const fn = listeners.message[0];
    fn(msg, {}, resolve);
  });
}

function startMockServer() {
  const state = { requests: [], rejectJsonMode: false };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      state.requests.push({ url: req.url, body: body ? JSON.parse(body) : null });
      const payload = body ? JSON.parse(body) : {};
      if (state.rejectJsonMode && payload.response_format) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'response_format unsupported' } }));
        return;
      }
      const texts = JSON.parse(payload.messages[1].content);
      const translations = texts.map((t) => '【译】' + t);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify({ translations }) } }] }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port }));
  });
}

test('大模型链路：设置 → 翻译 → 缓存命中 → 400 回退', async (t) => {
  const { server, state, port } = await startMockServer();
  t.after(() => server.close());

  const setRes = await send({
    type: 'settings:set',
    patch: {
      provider: 'llm',
      target: 'zh-CN',
      llm: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-test', model: 'mock', jsonMode: true }
    }
  });
  assert.equal(setRes.ok, true);
  assert.equal(setRes.settings.provider, 'llm');

  const r1 = await send({ type: 'translate', texts: ['Hello world.', '这句话已经是中文了，不需要再翻译。'] });
  assert.equal(r1.ok, true, r1.error);
  assert.equal(r1.results[0], '【译】Hello world.');
  assert.equal(r1.results[1], '', '中文段落应被跳过，不花钱');
  assert.equal(state.requests.length, 1);
  assert.equal(state.requests[0].body.model, 'mock');
  assert.equal(state.requests[0].body.temperature, 0);
  assert.deepEqual(state.requests[0].body.response_format, { type: 'json_object' });

  // 第二次同样的文本 → 缓存命中，不再打接口
  const r2 = await send({ type: 'translate', texts: ['Hello world.'] });
  assert.equal(r2.results[0], '【译】Hello world.');
  assert.equal(state.requests.length, 1, '命中缓存不该发请求');

  // 服务端不支持 response_format → 自动去掉重试
  state.rejectJsonMode = true;
  const r3 = await send({ type: 'translate', texts: ['A brand new sentence.'] });
  assert.equal(r3.ok, true, r3.error);
  assert.equal(r3.results[0], '【译】A brand new sentence.');
  assert.equal(state.requests.length, 3);
  assert.equal(state.requests[2].body.response_format, undefined);
});

test('大模型链路：返回条数不对时报错而不是乱贴', async (t) => {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '{"translations":["只有一条"]}' } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(() => server.close());

  await send({
    type: 'settings:set',
    patch: { provider: 'llm', target: 'zh-CN', llm: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'm' } }
  });

  // 返回条数不够时会自动拆半重试：两条拆成两次单条，各自都能对上
  const r = await send({ type: 'translate', texts: ['One long sentence here.', 'Another totally different one.'] });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.results.length, 2);
  assert.ok(r.results.every((t) => t.includes('只有一条')));
});

test('大模型链路：单条也解析不出来，才老实报错', async (t) => {
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '{"translations":[]}' } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(() => server.close());

  await send({
    type: 'settings:set',
    patch: { provider: 'llm', target: 'zh-CN', llm: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'm' } }
  });
  const r = await send({ type: 'translate', texts: ['A sentence that no one can translate.'] });
  assert.equal(r.ok, false);
  assert.match(r.error, /条数|格式/);
});

test('大模型链路：没填 Key 时给出人话提示', async () => {
  await send({ type: 'settings:set', patch: { provider: 'llm', llm: { baseUrl: 'https://api.deepseek.com/v1', apiKey: '' } } });
  const r = await send({ type: 'translate', texts: ['Needs a key here.'] });
  assert.equal(r.ok, false);
  assert.match(r.error, /API Key/);
});

test('已经是目标语言的文本：返回空结果，但打上 skipped 标记', async () => {
  await send({
    type: 'settings:set',
    patch: { provider: 'mymemory', target: 'zh-CN' }
  });
  const r = await send({ type: 'translate', texts: ['这是一句中文，不需要再翻译。'] });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.results[0], '', '跳过的不该有译文');
  assert.equal(r.skipped[0], true, '要标记成 skipped，前端才能给出准确提示');
});

test('translate 可以临时指定目标语言（弹窗文本框的中→英）', async (t) => {
  const { server, port } = await startMockServer();
  t.after(() => server.close());

  await send({
    type: 'settings:set',
    patch: { provider: 'llm', target: 'zh-CN', llm: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-t', model: 'mock', jsonMode: true } }
  });
  const r = await send({ type: 'translate', texts: ['这是一句中文。'], target: 'en' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.target, 'en', '应该按传入的目标语言翻');
  assert.ok(String(r.results[0]).startsWith('【译】'), '中文不该被跳过，要真的翻成英文');
  assert.equal(r.skipped[0], false);
});

test('翻译请求默认关掉深度思考，接口不认这个参数时自动去掉重试', async (t) => {
  const realFetch = globalThis.fetch;
  const seen = [];
  let rejectThinking = false;
  globalThis.fetch = async (url, opts) => {
    if (!String(url).includes('api.deepseek.com')) return realFetch(url, opts);
    const body = JSON.parse(opts.body);
    seen.push(body);
    if (rejectThinking && 'thinking' in body) {
      return new Response(JSON.stringify({ error: { message: 'unknown field thinking' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translations: ['你好'] }) } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  t.after(() => { globalThis.fetch = realFetch; });

  await send({
    type: 'settings:set',
    patch: { provider: 'llm', llm: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-unit', model: 'deepseek-flash', jsonMode: true } }
  });

  const r1 = await send({ type: 'translate', texts: ['Hello there, friend.'] });
  assert.equal(r1.ok, true, r1.error);
  assert.deepEqual(seen[0].thinking, { type: 'disabled' }, '默认应该关掉思考');

  // 换一段没缓存过的文本，这次让接口拒绝 thinking 参数
  rejectThinking = true;
  const r2 = await send({ type: 'translate', texts: ['A different sentence for the retry path.'] });
  assert.equal(r2.ok, true, r2.error);
  const last = seen[seen.length - 1];
  assert.equal('thinking' in last, false, '重试时应把 thinking 去掉');

  // 别把这份假 Key 留给后面的用例
  await send({ type: 'settings:set', patch: { llm: { keys: {} } } });
});

test('金额换算：命中缓存的译文也要补 ≈¥', async (t) => {
  const { server, port } = await startMockServer();
  t.after(() => server.close());

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('open.er-api.com') || String(url).includes('currency-api')) {
      return new Response(JSON.stringify({ result: 'success', rates: { ZAR: 2.5, USD: 0.14 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return realFetch(url, opts);
  };
  t.after(() => { globalThis.fetch = realFetch; });

  await send({ type: 'cache:clear' });
  await send({
    type: 'settings:set',
    patch: {
      provider: 'llm',
      autoCurrency: true,
      llm: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-cur', model: 'mock', jsonMode: true }
    }
  });

  const first = await send({ type: 'translate', texts: ['Design budget: ZAR 300K'] });
  assert.equal(first.ok, true, first.error);
  assert.ok(first.results[0].includes('≈¥'), '第一次翻译就该换算');

  // 第二次全部命中缓存，仍然要带 ≈¥
  const second = await send({ type: 'translate', texts: ['Design budget: ZAR 300K'] });
  assert.equal(second.ok, true, second.error);
  assert.ok(second.results[0].includes('≈¥'), '缓存命中的结果也要换算');
});

test('stats / cache:clear', async () => {
  const s = await send({ type: 'stats' });
  assert.equal(s.ok, true);
  assert.ok(s.cached >= 1);
  const c = await send({ type: 'cache:clear' });
  assert.equal(c.ok, true);
  const s2 = await send({ type: 'stats' });
  assert.equal(s2.cached, 0);
});

test('免费额度用完：自动切到大模型，并且当天不再打免费接口', async (t) => {
  const { server, port } = await startMockServer();
  t.after(() => server.close());

  const realFetch = globalThis.fetch;
  let myMemoryCalls = 0;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('mymemory')) {
      myMemoryCalls++;
      return new Response(
        JSON.stringify({
          responseStatus: 429,
          responseDetails: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(url, opts);
  };
  t.after(() => { globalThis.fetch = realFetch; });

  await send({ type: 'quota:clear' });
  const set = await send({
    type: 'settings:set',
    patch: {
      provider: 'mymemory',
      autoFallback: true,
      llm: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-fallback', model: 'mock', jsonMode: true }
    }
  });
  assert.equal(set.ok, true);

  const r1 = await send({ type: 'translate', texts: ['The first sentence of the day.'] });
  assert.equal(r1.ok, true, r1.error);
  assert.equal(r1.results[0], '【译】The first sentence of the day.');
  assert.ok(r1.fallback, '应该告诉页面的用户已经切到大模型了');
  assert.equal(r1.fallback.from, 'mymemory');
  assert.equal(r1.fallback.to, 'llm');
  assert.equal(myMemoryCalls, 1);

  // 冷却期内：直接走大模型，不该再浪费一次免费接口请求
  const r2 = await send({ type: 'translate', texts: ['A completely different second sentence.'] });
  assert.equal(r2.ok, true);
  assert.equal(r2.results[0], '【译】A completely different second sentence.');
  assert.equal(myMemoryCalls, 1, '冷却期内不该再打 MyMemory');
  assert.ok(r2.fallback);

  const q = await send({ type: 'quota:get' });
  assert.equal(q.cooling, true);
  assert.equal(q.llmReady, true);
  assert.ok(q.until > Date.now());

  await send({ type: 'quota:clear' });
  const q2 = await send({ type: 'quota:get' });
  assert.equal(q2.cooling, false);
});

test('关掉兜底开关 / 没配 Key 时，额度用完就老实报错', async (t) => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('mymemory')) {
      return new Response(JSON.stringify({ responseStatus: 429, responseDetails: 'QUOTA EXCEEDED' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return realFetch(url, opts);
  };
  t.after(() => { globalThis.fetch = realFetch; });

  await send({ type: 'quota:clear' });
  await send({
    type: 'settings:set',
    patch: { provider: 'mymemory', autoFallback: false, llm: { apiKey: 'sk-x', model: 'mock' } }
  });
  const off = await send({ type: 'translate', texts: ['Sentence with fallback disabled.'] });
  assert.equal(off.ok, false);
  assert.match(off.error, /额度/);

  // 开着兜底但没有 Key → 也不该偷偷用大模型
  await send({ type: 'quota:clear' });
  await send({
    type: 'settings:set',
    patch: { provider: 'mymemory', autoFallback: true, llm: { apiKey: '', model: 'mock', baseUrl: 'https://api.deepseek.com/v1' } }
  });
  const noKey = await send({ type: 'translate', texts: ['Sentence without any key at all.'] });
  assert.equal(noKey.ok, false);
  assert.match(noKey.error, /额度/);
});

test('免费浏览 + 单句一键大模型精翻（forceProvider=llm）与用量账本', async (t) => {
  const { server, state, port } = await startMockServer();
  t.after(() => server.close());

  await send({ type: 'quota:clear' });
  await send({ type: 'cache:clear' });
  await send({ type: 'usage:reset' });
  await send({
    type: 'settings:set',
    patch: {
      provider: 'mymemory',
      llm: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-ref', model: 'mock-ref', jsonMode: true }
    }
  });

  const r = await send({ type: 'translate', texts: ['Refine this tricky sentence.'], forceProvider: 'llm' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.providerUsed, 'llm');
  assert.equal(r.results[0], '【译】Refine this tricky sentence.');
  assert.equal(state.requests.length, 1);

  // 再查同一句 forceProvider=llm 命中缓存
  const r2 = await send({ type: 'translate', texts: ['Refine this tricky sentence.'], forceProvider: 'llm' });
  assert.equal(r2.ok, true);
  assert.equal(state.requests.length, 1);

  const st = await send({ type: 'stats' });
  assert.equal(st.ok, true);
  assert.equal(st.usage.today.llmRequests, 1);
  assert.equal(st.usage.today.cacheHits, 1);
  assert.ok(st.usage.today.promptTokens > 0);
});

test('400 拒绝可选参数后按模型记住，后续批次不再重复撞 400', async (t) => {
  const { server, state, port } = await startMockServer();
  t.after(() => server.close());
  state.rejectJsonMode = true;

  await send({ type: 'cache:clear' });
  await send({
    type: 'settings:set',
    patch: {
      provider: 'llm',
      llm: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-mem', model: 'mock-mem', jsonMode: true }
    }
  });

  // 第一句：先发 1 次带 response_format 撞 400，再重试 1 次成功（共 2 次请求）
  const r1 = await send({ type: 'translate', texts: ['First batch for capability memory.'] });
  assert.equal(r1.ok, true, r1.error);
  assert.equal(state.requests.length, 2);

  // 第二句：已经记住了该模型不支持 response_format，直接 1 次成功（总共 3 次），且已持久化到 storage
  const r2 = await send({ type: 'translate', texts: ['Second batch should skip 400.'] });
  assert.equal(r2.ok, true, r2.error);
  assert.equal(state.requests.length, 3);
  assert.equal(state.requests[2].body.response_format, undefined);
  assert.ok(store.llmCaps && Array.isArray(store.llmCaps[`127.0.0.1:${port}|mock-mem`]), '400 能力记忆应持久化到 chrome.storage.local');
  assert.ok(store.llmCaps[`127.0.0.1:${port}|mock-mem`].includes('response_format'));
});

test('单词词典模式（translate-word）：返回结构化词典并缓存', async (t) => {
  let hits = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      hits++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              word: 'whale',
              phonetic: '/weɪl/',
              pos: 'n.',
              meanings: ['鲸鱼'],
              example: 'Whales live in the ocean. 鲸鱼生活在海洋里。'
            })
          }
        }],
        usage: { prompt_tokens: 40, completion_tokens: 30 }
      }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(() => server.close());

  await send({ type: 'cache:clear' });
  await send({
    type: 'settings:set',
    patch: {
      provider: 'llm',
      llm: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-dict', model: 'mock-dict', jsonMode: true }
    }
  });

  const d1 = await send({ type: 'translate-word', word: 'whale' });
  assert.equal(d1.ok, true, d1.error);
  assert.equal(d1.dict.phonetic, '/weɪl/');
  assert.deepEqual(d1.dict.meanings, ['鲸鱼']);
  assert.equal(hits, 1);

  const d2 = await send({ type: 'translate-word', word: 'whale' });
  assert.equal(d2.ok, true);
  assert.equal(d2.dict.phonetic, '/weɪl/');
  assert.equal(hits, 1, '词典结果也应命中缓存');
});

test('Google 单句 429 同样触发大模型自动兜底', async (t) => {
  const { server, port } = await startMockServer();
  t.after(() => server.close());

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('translate.googleapis.com')) {
      return new Response('Too Many Requests', { status: 429 });
    }
    return realFetch(url, opts);
  };
  t.after(() => { globalThis.fetch = realFetch; });

  await send({ type: 'quota:clear' });
  await send({ type: 'cache:clear' });
  await send({
    type: 'settings:set',
    patch: {
      provider: 'google',
      autoFallback: true,
      llm: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-g', model: 'mock-g', jsonMode: true }
    }
  });

  const r = await send({ type: 'translate', texts: ['Single sentence hitting Google 429.'] });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.results[0], '【译】Single sentence hitting Google 429.');
  assert.equal(r.fallback.from, 'google');
  assert.equal(r.fallback.to, 'llm');
  await send({ type: 'quota:clear' });
});

test('LLM 多分组 3 路并发：真实并发上限 <= 3 且 >= 2，返回顺序与原输入完全一致', async (t) => {
  let active = 0;
  let maxInFlight = 0;
  let totalReqs = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      totalReqs++;
      active++;
      maxInFlight = Math.max(maxInFlight, active);
      const payload = JSON.parse(body);
      const texts = JSON.parse(payload.messages[1].content);
      setTimeout(() => {
        active--;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ translations: texts.map((x) => '【译】' + x) }) } }]
        }));
      }, 80);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(() => server.close());

  await send({ type: 'cache:clear' });
  await send({
    type: 'settings:set',
    patch: {
      provider: 'llm',
      llm: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-conc', model: 'mock-conc', jsonMode: true }
    }
  });

  // 制造 9 条长段落（每条 ~600 字符），会被切成至少 4 组以充分验证 3 路并发上限
  const inputs = Array.from({ length: 9 }, (_, i) => (`Paragraph #${i}: ` + 'Whales swim across deep blue oceans. '.repeat(15)).trim());
  const r = await send({ type: 'translate', texts: inputs });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.results.length, 9);
  inputs.forEach((txt, i) => {
    assert.equal(r.results[i], '【译】' + txt);
  });
  assert.ok(totalReqs >= 3, '应拆成多组发送');
  assert.equal(maxInFlight, 3, `最大并发在途应等于 3（实际 ${maxInFlight}）`);
});

test('全生命周期超时：响应头卡住与响应体卡住（已回 200 头但 body 挂起）均能超时返回', async (t) => {
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      if (req.url.includes('/stall-body/')) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '1000' });
        res.write('{"choices":');
        return; // 故意不结束响应体
      }
      // /stall-head/：完全不回响应头
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  await send({ type: 'cache:clear' });
  await send({
    type: 'settings:set',
    patch: {
      provider: 'llm',
      llm: { baseUrl: `http://127.0.0.1:${port}/stall-head/v1`, apiKey: 'sk-to', model: 'mock-to-head', jsonMode: false }
    }
  });
  const t0 = Date.now();
  const rHead = await send({ type: 'translate', texts: ['Headers never arrive.'], timeoutMs: 250 });
  assert.equal(rHead.ok, false);
  assert.match(rHead.error, /超时/);
  assert.ok(Date.now() - t0 < 2000);

  await send({
    type: 'settings:set',
    patch: {
      provider: 'llm',
      llm: { baseUrl: `http://127.0.0.1:${port}/stall-body/v1`, apiKey: 'sk-to', model: 'mock-to-body', jsonMode: false }
    }
  });
  const t1 = Date.now();
  const rBody = await send({ type: 'translate', texts: ['Body stalls after 200 header.'], timeoutMs: 250 });
  assert.equal(rBody.ok, false);
  assert.match(rBody.error, /超时/);
  assert.ok(Date.now() - t1 < 2000);
});

test('多模型列表（llmProfiles）：无模型时明确报错，切换 activeLlmId 立即走新模型且缓存隔离', async (t) => {
  const mkServer = (prefix) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const p = JSON.parse(body);
        const texts = JSON.parse(p.messages[1].content);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translations: texts.map((x) => prefix + x) }) } }] }));
      });
    });
    return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port })));
  };
  const a = await mkServer('【模型A】');
  const b = await mkServer('【模型B】');
  t.after(() => { a.srv.close(); b.srv.close(); });

  await send({ type: 'cache:clear' });
  await send({ type: 'settings:set', patch: { provider: 'llm', llmProfiles: [], activeLlmId: '' } });
  const emptyRes = await send({ type: 'translate', texts: ['No profile yet.'] });
  assert.equal(emptyRes.ok, false);
  assert.match(emptyRes.error, /添加大模型/);
  const st0 = await send({ type: 'stats' });
  assert.equal(st0.llmReady, false);

  await send({
    type: 'settings:set',
    patch: {
      provider: 'llm',
      llmProfiles: [
        { id: 'pa', label: '本地A', baseUrl: `http://127.0.0.1:${a.port}/v1`, apiKey: 'sk-a', model: 'model-a', jsonMode: true },
        { id: 'pb', label: '本地B', baseUrl: `http://127.0.0.1:${b.port}/v1`, apiKey: 'sk-b', model: 'model-b', jsonMode: true }
      ],
      activeLlmId: 'pa'
    }
  });
  const ra = await send({ type: 'translate', texts: ['Same sentence across models.'] });
  assert.equal(ra.ok, true, ra.error);
  assert.equal(ra.results[0], '【模型A】Same sentence across models.');

  await send({ type: 'settings:set', patch: { activeLlmId: 'pb' } });
  const rb = await send({ type: 'translate', texts: ['Same sentence across models.'] });
  assert.equal(rb.ok, true, rb.error);
  assert.equal(rb.results[0], '【模型B】Same sentence across models.', '切换模型后不应误命中旧模型缓存');
});

test('ensureCaps 冷启动并发首读 llmCaps：并发首轮 rejectedWithOptional 为 0', async (t) => {
  let withOptional = 0;
  let withoutOptional = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const p = JSON.parse(body);
      if (p.response_format) {
        withOptional++;
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'response_format unsupported' } }));
        return;
      }
      withoutOptional++;
      const texts = JSON.parse(p.messages[1].content);
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translations: texts.map((x) => '【冷】' + x) }) } }] }));
      }, 40);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(() => server.close());

  // 模拟全新冷启动 SW 实例，且读取 llmCaps 存在 30ms 异步延迟
  const prevGet = globalThis.chrome.storage.local.get;
  const prevListenersLen = listeners.message.length;
  const modelKey = `127.0.0.1:${port}|mock-cold-cap`;
  store.llmCaps = { ...(store.llmCaps || {}), [modelKey]: ['response_format'] };
  globalThis.chrome.storage.local.get = async (key) => {
    if (key === 'llmCaps') await new Promise((r) => setTimeout(r, 30));
    return prevGet(key);
  };
  t.after(() => { globalThis.chrome.storage.local.get = prevGet; });

  await import(`../src/background.js?cold=${Date.now()}`);
  const coldHandler = listeners.message[listeners.message.length - 1];
  assert.ok(listeners.message.length > prevListenersLen);
  const coldSend = (msg) => new Promise((resolve) => coldHandler(msg, {}, resolve));

  await coldSend({
    type: 'settings:set',
    patch: {
      provider: 'llm',
      target: 'zh-CN',
      llmProfiles: [{ id: 'pcold', label: '本地模型', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk', model: 'mock-cold-cap', jsonMode: true }],
      activeLlmId: 'pcold'
    }
  });
  await coldSend({ type: 'cache:clear' });

  const inputs = Array.from({ length: 9 }, (_, i) => (`Cold batch #${i}: ` + 'Whales swim across deep blue oceans. '.repeat(15)).trim());
  const r = await coldSend({ type: 'translate', texts: inputs });
  assert.equal(r.ok, true, r.error);
  assert.equal(withOptional, 0, '冷启动并发首轮不应带着已禁用的 response_format 撞 400');
  assert.ok(withoutOptional >= 3);
});

test('远程词库订阅（glossary:fetch）：成功缓存、优先级合并、超限拦截、失败保留旧缓存', async (t) => {
  let mode = 'ok';
  let lastSystemPrompt = '';
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/g.csv') {
        if (mode === 'ok') {
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
          res.end('source,target\nAgent,远程智能体\nVector,向量\n');
          return;
        }
        if (mode === 'huge') {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('A=B\n'.repeat(2000)); // 测试用小上限触发超限
          return;
        }
        if (mode === 'html') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><html><body>Not raw text</body></html>');
          return;
        }
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('server boom');
        return;
      }
      if (req.url.endsWith('/chat/completions')) {
        const p = JSON.parse(body);
        lastSystemPrompt = String((p.messages && p.messages[0] && p.messages[0].content) || '');
        const texts = JSON.parse(p.messages[1].content);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translations: texts.map((x) => '【译】' + x) }) } }] }));
        return;
      }
      res.writeHead(404).end('nope');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(() => server.close());

  const url = `http://127.0.0.1:${port}/g.csv`;

  // 1. 成功拉取并缓存到独立的 glossaryRemoteCache
  const rOk = await send({ type: 'glossary:fetch', url });
  assert.equal(rOk.ok, true, rOk.error);
  assert.equal(rOk.count, 2);
  assert.ok(store.glossaryRemoteCache && store.glossaryRemoteCache[url]);
  assert.equal(store.glossaryRemoteCache[url].count, 2);
  assert.equal(store.glossaryRemoteCache[url].error, '');

  // 2. 翻译时生效优先级：手动术语表 > 远程订阅缓存
  await send({ type: 'cache:clear' });
  await send({
    type: 'settings:set',
    patch: {
      provider: 'llm',
      target: 'zh-CN',
      glossary: 'Agent=手动智能体',
      glossaryUrls: [url],
      llmProfiles: [{ id: 'pg', label: '本地模型', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-g', model: 'mock-g', jsonMode: true }],
      activeLlmId: 'pg'
    }
  });
  const tr1 = await send({ type: 'translate', texts: ['Agent uses Vector search.'] });
  assert.equal(tr1.ok, true, tr1.error);
  assert.match(lastSystemPrompt, /Agent→手动智能体/, '手动词条应优先于远程词库');
  assert.match(lastSystemPrompt, /Vector→向量/, '远程词库词条应自动注入');
  assert.doesNotMatch(lastSystemPrompt, /远程智能体/);

  // 3. 体积超限拦截（不清空已有旧缓存）
  mode = 'huge';
  const rHuge = await send({ type: 'glossary:fetch', url, maxBytes: 512 });
  assert.equal(rHuge.ok, false);
  assert.match(rHuge.error, /体积超过上限/);
  assert.equal(store.glossaryRemoteCache[url].count, 2, '超限失败时必须保留旧缓存条数');
  assert.ok(store.glossaryRemoteCache[url].text.includes('Vector,向量'), '超限失败时必须保留旧缓存文本');

  // 4. HTML 页面拦截 + 500 报错均保留旧缓存
  mode = 'html';
  const rHtml = await send({ type: 'glossary:fetch', url });
  assert.equal(rHtml.ok, false);
  assert.match(rHtml.error, /返回的是网页而不是纯文本词表/);
  assert.ok(store.glossaryRemoteCache[url].text.includes('Vector,向量'));

  mode = 'fail';
  const rFail = await send({ type: 'glossary:fetch', url });
  assert.equal(rFail.ok, false);
  assert.match(rFail.error, /HTTP 500/);
  assert.equal(store.glossaryRemoteCache[url].count, 2);

  // 5. 失败后依然能依靠旧缓存完成远程术语注入
  await send({ type: 'cache:clear' });
  lastSystemPrompt = '';
  const tr2 = await send({ type: 'translate', texts: ['Vector index matters.'] });
  assert.equal(tr2.ok, true);
  assert.match(lastSystemPrompt, /Vector→向量/, '拉取失败后仍应保留并命中旧缓存');

  // 6. 移除缓存
  const rm = await send({ type: 'glossary:remove-cache', url });
  assert.equal(rm.ok, true);
  assert.equal(store.glossaryRemoteCache[url], undefined);
});

test('远程词库订阅自动转换：GitHub /blob/ 转直链拉取、仓库主页直接拦截不发请求、text/html 网页拦截', async (t) => {
  const realFetch = globalThis.fetch;
  const fetchedUrls = [];
  let htmlMode = false;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    fetchedUrls.push(s);
    if (s === 'https://raw.githubusercontent.com/wangyifan411/ML-English-Chinese-Cheat-Sheet/main/word_list.csv') {
      if (htmlMode) {
        return new Response('<html><body>Oops login page</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
      }
      return new Response('source,target\nTransformer,变换器\nAttention,注意力机制\n', {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }
    return realFetch(url, opts);
  };
  t.after(() => { globalThis.fetch = realFetch; });

  // 1. 传入普通 GitHub /blob/ 网址：自动转为 raw.githubusercontent.com 发起请求并缓存
  const blobUrl = 'https://github.com/wangyifan411/ML-English-Chinese-Cheat-Sheet/blob/main/word_list.csv';
  const expectedRaw = 'https://raw.githubusercontent.com/wangyifan411/ML-English-Chinese-Cheat-Sheet/main/word_list.csv';
  const rOk = await send({ type: 'glossary:fetch', url: blobUrl });
  assert.equal(rOk.ok, true, rOk.error);
  assert.equal(rOk.converted, true);
  assert.equal(rOk.url, expectedRaw);
  assert.equal(rOk.count, 2);
  assert.deepEqual(fetchedUrls, [expectedRaw], '后台应直接请求转换后的 raw 直链');
  assert.ok(store.glossaryRemoteCache && store.glossaryRemoteCache[expectedRaw]);
  assert.equal(store.glossaryRemoteCache[expectedRaw].count, 2);

  // 2. 误填仓库主页或 /tree/ 目录页：直接报错且不发出任何网络请求
  const beforeCalls = fetchedUrls.length;
  const rRepo = await send({ type: 'glossary:fetch', url: 'https://github.com/wangyifan411/ML-English-Chinese-Cheat-Sheet' });
  assert.equal(rRepo.ok, false);
  assert.match(rRepo.error, /仓库主页或文件夹/);
  assert.equal(fetchedUrls.length, beforeCalls, '仓库主页应在校验阶段拦截，不发起网络请求');

  const rTree = await send({ type: 'glossary:fetch', url: 'https://github.com/wangyifan411/ML-English-Chinese-Cheat-Sheet/tree/main' });
  assert.equal(rTree.ok, false);
  assert.match(rTree.error, /仓库主页或文件夹/);
  assert.equal(fetchedUrls.length, beforeCalls);

  // 3. 响应为 text/html 网页：正确拦截报错并保留已有旧缓存
  htmlMode = true;
  const rHtml = await send({ type: 'glossary:fetch', url: blobUrl });
  assert.equal(rHtml.ok, false);
  assert.match(rHtml.error, /返回的是网页而不是纯文本词表/);
  assert.equal(store.glossaryRemoteCache[expectedRaw].count, 2, '网页拦截报错时应保留上次成功缓存');

  await send({ type: 'glossary:remove-cache', url: expectedRaw });
});

test('首选 + 备用大模型自动切换：首选成功不打备用；429/超时/1211/5xx/余额不足回退 1 次；401 与无备用不回退', async (t) => {
  let primaryMode = 'ok';
  let fallbackMode = 'ok';
  let primaryHits = 0;
  let fallbackHits = 0;

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const p = JSON.parse(body);
      const texts = JSON.parse(p.messages[1].content);
      if (req.url.startsWith('/primary/')) {
        primaryHits++;
        if (primaryMode === 'ok') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translations: texts.map((x) => '【首选】' + x) }) } }] }));
          return;
        }
        if (primaryMode === '429') {
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'rate limit exceeded' } }));
          return;
        }
        if (primaryMode === '1211') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: '1211', message: '模型不存在' } }));
          return;
        }
        if (primaryMode === '503') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end('service unavailable');
          return;
        }
        if (primaryMode === 'balance') {
          res.writeHead(402, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Insufficient Balance' } }));
          return;
        }
        if (primaryMode === '401') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
          return;
        }
        if (primaryMode === 'timeout') {
          // 故意挂起触发超时
          return;
        }
      }
      if (req.url.startsWith('/fallback/')) {
        fallbackHits++;
        if (fallbackMode === '500') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end('fallback down');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translations: texts.map((x) => '【备用】' + x) }) } }] }));
        return;
      }
      res.writeHead(404).end('not found');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const profiles = [
    { id: 'prim', label: '主用 GLM', baseUrl: `http://127.0.0.1:${port}/primary/v1`, apiKey: 'sk-p', model: 'glm-primary', jsonMode: false },
    { id: 'back', label: 'DeepSeek', baseUrl: `http://127.0.0.1:${port}/fallback/v1`, apiKey: 'sk-b', model: 'deepseek-chat', jsonMode: false }
  ];

  await send({
    type: 'settings:set',
    patch: {
      provider: 'llm',
      target: 'zh-CN',
      llmProfiles: profiles,
      activeLlmProfileId: 'prim',
      fallbackLlmProfileId: 'back'
    }
  });

  // 1. 首选成功 → 不触发备用
  await send({ type: 'cache:clear' });
  primaryMode = 'ok';
  primaryHits = 0; fallbackHits = 0;
  const rOk = await send({ type: 'translate', texts: ['Primary succeeds cleanly.'] });
  assert.equal(rOk.ok, true, rOk.error);
  assert.equal(rOk.results[0], '【首选】Primary succeeds cleanly.');
  assert.equal(rOk.llmFallback, null);
  assert.equal(primaryHits, 1);
  assert.equal(fallbackHits, 0, '首选成功时绝不能触发备用');

  // 2. 首选 429 限流 → 自动切备用重试 1 次并携带 llmFallback 提示信息
  await send({ type: 'cache:clear' });
  primaryMode = '429';
  primaryHits = 0; fallbackHits = 0;
  const r429 = await send({ type: 'translate', texts: ['Primary hits 429 rate limit.'] });
  assert.equal(r429.ok, true, r429.error);
  assert.equal(r429.results[0], '【备用】Primary hits 429 rate limit.');
    assert.equal(r429.llmFallback && r429.llmFallback.toName, 'DeepSeek');
    assert.equal(primaryHits, 1);
    assert.equal(fallbackHits, 1);

    // 2b. 首选仍 429 时再翻同一句：备用缓存命中，只多打一次首选（失败），不再打备用
    const r429again = await send({ type: 'translate', texts: ['Primary hits 429 rate limit.'] });
    assert.equal(r429again.ok, true, r429again.error);
    assert.equal(r429again.results[0], r429.results[0]);
    assert.equal(r429again.llmFallback && r429again.llmFallback.toName, 'DeepSeek');
    assert.equal(primaryHits, 2);
    assert.equal(fallbackHits, 1, '回退成功后同句重翻应命中备用缓存，不再请求备用');

    // 3. 首选模型不存在（400/1211）→ 自动切备用重试 1 次
  await send({ type: 'cache:clear' });
  primaryMode = '1211';
  primaryHits = 0; fallbackHits = 0;
  const r1211 = await send({ type: 'translate', texts: ['Primary returns 1211 model missing.'] });
  assert.equal(r1211.ok, true, r1211.error);
  assert.equal(r1211.results[0], '【备用】Primary returns 1211 model missing.');
  assert.equal(r1211.llmFallback && r1211.llmFallback.toName, 'DeepSeek');
  assert.equal(fallbackHits, 1);

  // 4. 首选超时 → 自动切备用重试 1 次
  await send({ type: 'cache:clear' });
  primaryMode = 'timeout';
  primaryHits = 0; fallbackHits = 0;
  const rTo = await send({ type: 'translate', texts: ['Primary times out quickly.'], timeoutMs: 220 });
  assert.equal(rTo.ok, true, rTo.error);
  assert.equal(rTo.results[0], '【备用】Primary times out quickly.');
  assert.equal(rTo.llmFallback && rTo.llmFallback.toName, 'DeepSeek');
  assert.equal(primaryHits, 1);
  assert.equal(fallbackHits, 1);

  // 5. 首选 5xx 与 402 余额不足 → 同样自动回退备用 1 次
  await send({ type: 'cache:clear' });
  primaryMode = '503';
  fallbackHits = 0;
  const r503 = await send({ type: 'translate', texts: ['Primary returns 503 server error.'] });
  assert.equal(r503.ok, true, r503.error);
  assert.equal(r503.results[0], '【备用】Primary returns 503 server error.');
  assert.equal(fallbackHits, 1);

  await send({ type: 'cache:clear' });
  primaryMode = 'balance';
  fallbackHits = 0;
  const rBal = await send({ type: 'translate', texts: ['Primary has insufficient balance.'] });
  assert.equal(rBal.ok, true, rBal.error);
  assert.equal(rBal.results[0], '【备用】Primary has insufficient balance.');
  assert.equal(fallbackHits, 1);

  // 6. 备用也失败时 → 只重试 1 次、绝不循环
  await send({ type: 'cache:clear' });
  primaryMode = '429';
  fallbackMode = '500';
  primaryHits = 0; fallbackHits = 0;
  const rBoth = await send({ type: 'translate', texts: ['Both primary and fallback fail.'] });
  assert.equal(rBoth.ok, false);
  assert.equal(primaryHits, 1);
  assert.equal(fallbackHits, 1, '备用失败时不得循环重试');
  fallbackMode = 'ok';

  // 7. 401 无效 Key 不在回退触发清单内 → 不切备用，保留原报错
  await send({ type: 'cache:clear' });
  primaryMode = '401';
  primaryHits = 0; fallbackHits = 0;
  const r401 = await send({ type: 'translate', texts: ['Primary returns 401 unauthorized.'] });
  assert.equal(r401.ok, false);
  assert.match(r401.error, /401/);
  assert.equal(fallbackHits, 0, '401 错误不应静默切备用');

  // 8. 未配置备用模型（fallbackLlmProfileId = ''）→ 保持原 429 报错不变
  await send({ type: 'cache:clear' });
  await send({ type: 'settings:set', patch: { fallbackLlmProfileId: '' } });
  primaryMode = '429';
  primaryHits = 0; fallbackHits = 0;
  const rNoFb = await send({ type: 'translate', texts: ['No fallback configured on 429.'] });
  assert.equal(rNoFb.ok, false);
  assert.match(rNoFb.error, /429/);
  assert.equal(fallbackHits, 0);
});
