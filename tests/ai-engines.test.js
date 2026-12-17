/**
 * tests/ai-engines.test.js — think, RulesEngine, WebLLMEngine e
 * OllamaEngine com mocks, e FallbackManager.execute.
 * Roda com: node --test tests/ai-engines.test.js
 * Nenhum modelo real é baixado: lib WebLLM e fetch são fakes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { validateEngine } from '../src/ai/engine/index.js';
import { stripThink, ThinkStreamFilter } from '../src/ai/engine/think.js';
import { RulesEngine } from '../src/ai/engine/rules-engine.js';
import { WebLLMEngine } from '../src/ai/engine/webllm-engine.js';
import { OllamaEngine } from '../src/ai/engine/ollama-engine.js';
import { getModel } from '../src/ai/router/model_registry.js';
import { planDowngrade, FallbackManager } from '../src/ai/router/fallback_manager.js';

/* ---------------- think ---------------- */

test('stripThink remove blocos fechados, abertos e tags soltas', () => {
  assert.equal(stripThink('<think>segredo</think>\n\nResposta'), 'Resposta');
  assert.equal(stripThink('antes <think>x</think> depois'), 'antes  depois');
  assert.equal(stripThink('visível <think> cortado no meio'), 'visível');
  assert.equal(stripThink('</think>oi'), 'oi');
  assert.equal(stripThink('sem think'), 'sem think');
  assert.equal(stripThink(null), '');
});

test('ThinkStreamFilter nunca vaza think, nem com tag partida', () => {
  const filter = new ThinkStreamFilter();
  const chunks = ['<thi', 'nk>segredo', ' interno</thi', 'nk>Olá', ' mundo'];
  const visible = chunks.map((chunk) => filter.push(chunk)).join('') + filter.flush();
  assert.equal(visible, 'Olá mundo');

  const aberto = new ThinkStreamFilter();
  assert.equal(aberto.push('oi <think>pensando'), 'oi ');
  assert.equal(aberto.flush(), ''); // resto dentro do think some

  const parcial = new ThinkStreamFilter();
  assert.equal(parcial.push('texto <thi'), 'texto ');
  assert.equal(parcial.flush(), ''); // tag parcial no fim não vaza
});

/* ---------------- regras ---------------- */

test('RulesEngine responde pela answerFn com streaming de 1 token', async () => {
  const engine = new RulesEngine((text) => `regras: ${text}`);
  const tokens = [];
  const reply = await engine.chat(
    [
      { role: 'user', content: 'primeira' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'segunda' },
    ],
    [],
    { stream: true, onToken: (token) => tokens.push(token) },
  );
  assert.equal(reply.content, 'regras: segunda');
  assert.deepEqual(reply.toolCalls, []);
  assert.deepEqual(tokens, ['regras: segunda']);
  assert.equal(await engine.isInstalled(getModel('qwen3-4b')), true);
  assert.deepEqual(engine.capabilities(), {
    engine: 'regras',
    implemented: true,
    streaming: true,
    toolCalling: false,
    offline: true,
    requiresWebGPU: false,
  });
  assert.equal(validateEngine(engine).ok, true);
});

/* ---------------- WebLLM (lib fake) ---------------- */

function fakeWebLLM(chatImpl) {
  const cache = new Set();
  const created = [];
  const lib = {
    CreateMLCEngine: async (modelId, { initProgressCallback }) => {
      initProgressCallback({ progress: 0.5, text: 'baixando pesos' });
      initProgressCallback({ progress: 1, text: 'pronto' });
      cache.add(modelId);
      const engine = {
        modelId,
        unloaded: false,
        interrupted: false,
        unload: async () => {
          engine.unloaded = true;
        },
        interruptGenerate: () => {
          engine.interrupted = true;
        },
        chat: { completions: { create: chatImpl } },
      };
      created.push(engine);
      return engine;
    },
    hasModelInCache: async (modelId) => cache.has(modelId),
    deleteModelInCache: async (modelId) => cache.delete(modelId),
    deleteModelAllInfoInCache: async (modelId) => cache.delete(modelId),
  };
  return { lib, cache, created };
}

test('WebLLMEngine load/download/isInstalled/deleteModel com lib fake', async () => {
  const { lib, created } = fakeWebLLM(async () => ({}));
  const engine = new WebLLMEngine({ loadLibrary: async () => lib });
  const model = getModel('qwen3-1.7b');

  assert.equal(await engine.isInstalled(model), false);
  const progress = [];
  await engine.download(model, { onProgress: (p) => progress.push(p) });
  assert.deepEqual(
    progress.map((p) => p.progress).filter((value) => value != null),
    [0.5, 1],
  );
  assert.equal(progress[0].cancelMode, 'main'); // lib injetada sem worker: fallback
  assert.equal(created[0].modelId, 'Qwen3-1.7B-q4f16_1-MLC');
  assert.equal(created[0].unloaded, true); // download não mantém carregado
  assert.equal(engine.loadedModelId, null);
  assert.equal(await engine.isInstalled(model), true);

  await engine.load(model);
  assert.equal(engine.loadedModelId, 'qwen3-1.7b');
  engine.interrupt();
  assert.equal(created[1].interrupted, true);
  await engine.unload();
  assert.equal(created[1].unloaded, true);

  await engine.deleteModel(model);
  assert.equal(await engine.isInstalled(model), false);
  assert.equal(engine.capabilities().requiresWebGPU, true);
  assert.equal(validateEngine(engine).ok, true);
});

test('WebLLMEngine sem WebGPU e modelo sem build dão erro claro', async () => {
  const { lib } = fakeWebLLM(async () => ({}));
  const semGpu = new WebLLMEngine({ loadLibrary: async () => lib, hasWebGPU: false });
  await assert.rejects(semGpu.load(getModel('qwen3-1.7b')), /WebGPU não disponível/);

  const engine = new WebLLMEngine({ loadLibrary: async () => lib });
  await assert.rejects(engine.load(getModel('qwen3-14b')), /não tem build WebLLM/);
  await assert.rejects(
    engine.chat([{ role: 'user', content: 'oi' }], []),
    /nenhum modelo carregado/,
  );
});

test('WebLLMEngine chat streaming filtra think e manda /no_think', async () => {
  const requests = [];
  const { lib } = fakeWebLLM(async (request) => {
    requests.push(request);
    return (async function* () {
      yield { choices: [{ delta: { content: '<thi' } }] };
      yield { choices: [{ delta: { content: 'nk>segredo</think>Olá' } }] };
      yield {
        choices: [{ delta: { content: ' mundo' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      };
    })();
  });
  const engine = new WebLLMEngine({ loadLibrary: async () => lib });
  await engine.load(getModel('qwen3-1.7b'));

  const tokens = [];
  const reply = await engine.chat(
    [{ role: 'user', content: 'diz oi' }],
    [{ name: 'consultar_missoes', description: 'lista', parameters: { type: 'object' } }],
    { stream: true, onToken: (token) => tokens.push(token) },
  );
  assert.equal(reply.content, 'Olá mundo');
  assert.equal(tokens.join(''), 'Olá mundo');
  assert.equal(reply.finishReason, 'stop');
  assert.deepEqual(reply.usage, { promptTokens: 10, completionTokens: 2, totalTokens: 12 });

  const [request] = requests;
  assert.equal(request.messages[0].content, 'diz oi /no_think');
  assert.deepEqual(request.extra_body, { enable_thinking: false });
  assert.equal(request.tools[0].type, 'function');
  assert.equal(request.tools[0].function.name, 'consultar_missoes');
});

test('WebLLMEngine chat sem streaming normaliza toolCalls e retry sem tools', async () => {
  const requests = [];
  const { lib } = fakeWebLLM(async (request) => {
    requests.push(request);
    if (request.tools) throw new Error('tools não suportado neste build');
    return {
      choices: [
        {
          message: {
            content: '<think>x</think>Vou consultar.',
            tool_calls: [
              {
                function: {
                  name: 'consultar_missoes',
                  arguments: '{"filtro":"hoje"}',
                },
              },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
    };
  });
  const engine = new WebLLMEngine({ loadLibrary: async () => lib });
  await engine.load(getModel('qwen3-4b'));

  const reply = await engine.chat([{ role: 'user', content: 'missões?' }], [
    { name: 'consultar_missoes', parameters: { type: 'object' } },
  ]);
  assert.equal(requests.length, 2); // tentou com tools, repetiu sem
  assert.equal(requests[1].tools, undefined);
  assert.equal(reply.content, 'Vou consultar.');
  assert.deepEqual(reply.toolCalls, [
    { name: 'consultar_missoes', arguments: { filtro: 'hoje' } },
  ]);
});

test('WebLLMEngine cancelar download encerra o worker na hora e limpa o parcial', async () => {
  const cache = new Set();
  const deleted = [];
  let release;
  let creates = 0;
  const lib = {
    CreateMLCEngine: async () => { throw new Error('não deveria usar thread principal'); },
    CreateWebWorkerMLCEngine: async (worker, modelId, { initProgressCallback }) => {
      creates += 1;
      initProgressCallback({ progress: 0.6, text: 'baixando' });
      if (creates === 1) await new Promise((resolve) => { release = resolve; });
      if (worker.terminated) throw new Error('worker encerrado');
      cache.add(modelId);
      return {
        unload: async () => {},
        interruptGenerate: () => {},
        chat: { completions: { create: async () => ({ choices: [{ message: { content: 'ok' } }] }) } },
      };
    },
    hasModelInCache: async (modelId) => cache.has(modelId),
    deleteModelAllInfoInCache: async (modelId) => { deleted.push(modelId); cache.delete(modelId); },
  };
  const workers = [];
  const engine = new WebLLMEngine({
    loadLibrary: async () => lib,
    createWorker: () => {
      const worker = { terminated: false, terminate() { this.terminated = true; } };
      workers.push(worker);
      return worker;
    },
  });
  const controller = new AbortController();
  const pending = engine.download(getModel('qwen3-1.7b'), { signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 20));
  controller.abort();
  /* Rejeita sem esperar o fundo liberar: o worker morreu. */
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(workers[0].terminated, true);
  assert.deepEqual(deleted, ['Qwen3-1.7B-q4f16_1-MLC']); // parcial apagado
  assert.equal(cache.size, 0);
  release(); // conclusão tardia do fundo não repovoa o cache
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(cache.size, 0);
  assert.equal(await engine.isInstalled(getModel('qwen3-1.7b')), false);

  /* Tentar de novo depois de cancelar funciona (worker novo). */
  await engine.download(getModel('qwen3-1.7b'));
  assert.equal(creates, 2);
  assert.equal(workers.length, 2);
  assert.equal(await engine.isInstalled(getModel('qwen3-1.7b')), true);
});

test('WebLLMEngine sem worker: cancelar abandona, descarta o tardio e limpa', async () => {
  const cache = new Set();
  const deleted = [];
  let release;
  let lateEngine = null;
  let creates = 0;
  const lib = {
    CreateMLCEngine: async (modelId, { initProgressCallback }) => {
      creates += 1;
      initProgressCallback({ progress: 0.6, text: 'baixando' });
      if (creates === 1) await new Promise((resolve) => { release = resolve; });
      cache.add(modelId);
      lateEngine = {
        unloaded: false,
        unload: async () => { lateEngine.unloaded = true; },
        interruptGenerate: () => {},
        chat: { completions: { create: async () => ({ choices: [{ message: { content: 'ok' } }] }) } },
      };
      return lateEngine;
    },
    hasModelInCache: async (modelId) => cache.has(modelId),
    deleteModelAllInfoInCache: async (modelId) => { deleted.push(modelId); cache.delete(modelId); },
  };
  const engine = new WebLLMEngine({ loadLibrary: async () => lib });
  const controller = new AbortController();
  const pending = engine.download(getModel('qwen3-1.7b'), { signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 20));
  controller.abort();
  /* Sem worker os bytes podem continuar: a promise só rejeita depois
     que o fundo termina e é descartado (a UI já saiu do "baixando"). */
  const settledEarly = await Promise.race([
    pending.then(() => true, () => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 40)),
  ]);
  assert.equal(settledEarly, false);
  release();
  await assert.rejects(pending, (error) => error.name === 'AbortError'
    && error.backgroundDownload === true && error.cleanupFailed === false);
  assert.equal(lateEngine.unloaded, true); // engine tardio descartado
  assert.deepEqual(deleted, ['Qwen3-1.7B-q4f16_1-MLC']);
  assert.equal(cache.size, 0); // parcial não fica como instalado

  await engine.download(getModel('qwen3-1.7b')); // retry funciona
  assert.equal(creates, 2);
  assert.equal(await engine.isInstalled(getModel('qwen3-1.7b')), true);
});

test('WebLLMEngine chat sem streaming aborta e interrompe a geração', async () => {
  let interrupted = false;
  const { lib } = fakeWebLLM(async () => new Promise(() => {}));
  const engine = new WebLLMEngine({ loadLibrary: async () => lib });
  await engine.load(getModel('qwen3-1.7b'));
  engine.engine.interruptGenerate = () => { interrupted = true; };
  const controller = new AbortController();
  const pending = engine.chat(
    [{ role: 'user', content: 'Responda só: ok' }], [], { signal: controller.signal },
  );
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(interrupted, true);
});

/* ---------------- Ollama (fetch fake) ---------------- */

function ndjsonResponse(lines) {
  return {
    ok: true,
    status: 200,
    body: (async function* () {
      for (const line of lines) yield `${JSON.stringify(line)}\n`;
    })(),
    json: async () => ({}),
    text: async () => '',
  };
}

function fakeOllamaFetch(handlers) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const path = url.replace('http://localhost:11434', '');
    calls.push({ path, method: init.method ?? 'GET', body: init.body, signal: init.signal });
    const handler = handlers[path];
    if (!handler) return { ok: false, status: 404, text: async () => 'not found' };
    return handler(init);
  };
  return { fetchFn, calls };
}

const tagsCom4b = () => ({
  ok: true,
  status: 200,
  json: async () => ({ models: [{ name: 'qwen3:4b' }] }),
  text: async () => '',
});

test('OllamaEngine tags/isInstalled/load sem baixar', async () => {
  const { fetchFn, calls } = fakeOllamaFetch({ '/api/tags': tagsCom4b });
  const engine = new OllamaEngine({ fetchFn });

  assert.equal(await engine.isAvailable(), true);
  assert.equal(await engine.isInstalled(getModel('qwen3-4b')), true);
  assert.equal(await engine.isInstalled(getModel('qwen3-8b')), false);

  // load NÃO baixa: modelo ausente é erro, nenhum /api/pull é chamado
  await assert.rejects(engine.load(getModel('qwen3-8b')), /modelo não instalado/);
  assert.equal(calls.some((call) => call.path === '/api/pull'), false);

  await engine.load(getModel('qwen3-4b'));
  assert.equal(engine.activeModel.id, 'qwen3-4b');
  assert.equal(engine.capabilities().engine, 'ollama');
  assert.equal(validateEngine(engine).ok, true);
});

test('OllamaEngine download reporta progresso do /api/pull', async () => {
  const { fetchFn, calls } = fakeOllamaFetch({
    '/api/pull': () =>
      ndjsonResponse([
        { status: 'pulling manifest' },
        { status: 'downloading', total: 1000, completed: 250 },
        { status: 'downloading', total: 1000, completed: 1000 },
        { status: 'success' },
      ]),
  });
  const engine = new OllamaEngine({ fetchFn });
  const progress = [];
  await engine.download(getModel('qwen3-8b'), {
    onProgress: (p) => progress.push(p),
  });
  assert.deepEqual(JSON.parse(calls[0].body), { model: 'qwen3:8b', stream: true });
  assert.deepEqual(
    progress.map((p) => p.progress),
    [null, 0.25, 1, 1, 1],
  );
});

test('OllamaEngine chat streaming NDJSON filtra think e traz tool_calls', async () => {
  const { fetchFn, calls } = fakeOllamaFetch({
    '/api/tags': tagsCom4b,
    '/api/chat': () =>
      ndjsonResponse([
        { message: { role: 'assistant', content: '<think>segredo</think>Oi' } },
        {
          message: {
            role: 'assistant',
            content: '!',
            tool_calls: [
              { function: { name: 'consultar_missoes', arguments: { filtro: 'hoje' } } },
            ],
          },
        },
        { done: true, done_reason: 'stop', prompt_eval_count: 20, eval_count: 3 },
      ]),
  });
  const engine = new OllamaEngine({ fetchFn });
  await engine.load(getModel('qwen3-4b'));

  const tokens = [];
  const reply = await engine.chat(
    [{ role: 'user', content: 'oi' }],
    [{ name: 'consultar_missoes', parameters: { type: 'object' } }],
    { stream: true, onToken: (token) => tokens.push(token) },
  );
  assert.equal(reply.content, 'Oi!');
  assert.equal(tokens.join(''), 'Oi!');
  assert.deepEqual(reply.toolCalls, [
    { name: 'consultar_missoes', arguments: { filtro: 'hoje' } },
  ]);
  assert.deepEqual(reply.usage, { promptTokens: 20, completionTokens: 3, totalTokens: 23 });

  const chatCall = calls.find((call) => call.path === '/api/chat');
  const body = JSON.parse(chatCall.body);
  assert.equal(body.model, 'qwen3:4b');
  assert.equal(body.stream, true);
  assert.equal(body.think, false);
  assert.equal(body.tools[0].function.name, 'consultar_missoes');
});

test('OllamaEngine chat sem streaming, deleteModel e interrupt', async () => {
  const { fetchFn, calls } = fakeOllamaFetch({
    '/api/tags': tagsCom4b,
    '/api/chat': () =>
      ndjsonResponse([
        {
          message: { role: 'assistant', content: '<think>x</think>Pronto.' },
          done: true,
          done_reason: 'stop',
        },
      ]),
    '/api/delete': () => ({ ok: true, status: 200, text: async () => '' }),
  });
  const engine = new OllamaEngine({ fetchFn });
  await engine.load(getModel('qwen3-4b'));
  const reply = await engine.chat([{ role: 'user', content: 'oi' }], []);
  assert.equal(reply.content, 'Pronto.');

  await engine.deleteModel(getModel('qwen3-4b'));
  const deleteCall = calls.find((call) => call.path === '/api/delete');
  assert.equal(deleteCall.method, 'DELETE');
  assert.deepEqual(JSON.parse(deleteCall.body), { model: 'qwen3:4b' });
  assert.equal(engine.activeModel, null);

  // interrupt aborta o fetch do chat em andamento
  const travado = new OllamaEngine({
    fetchFn: async (url, init = {}) => {
      if (url.endsWith('/api/tags')) return tagsCom4b();
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
    },
  });
  await travado.load(getModel('qwen3-4b'));
  const pending = travado.chat([{ role: 'user', content: 'oi' }], []);
  travado.interrupt();
  await assert.rejects(pending, { name: 'AbortError' });
});

/* ---------------- FallbackManager.execute ---------------- */

test('FallbackManager.execute carrega alvo instalado, senão regras', async () => {
  const rules = new RulesEngine(() => 'básico');
  const events = [];
  const webllm = {
    unload: async () => events.push('unload'),
    isInstalled: async (model) => model.id === 'qwen3-1.7b',
    load: async (model) => events.push(`load:${model.id}`),
  };
  const manager = new FallbackManager();

  const plan = planDowngrade({
    currentModelId: 'qwen3-4b',
    installedModels: ['qwen3-1.7b'],
  });
  const loaded = await manager.execute(plan, {
    engines: { webllm },
    rulesEngine: rules,
  });
  assert.equal(loaded.engine, webllm);
  assert.equal(loaded.engineName, 'webllm');
  assert.equal(loaded.modelId, 'qwen3-1.7b');
  assert.equal(loaded.mode, 'fallback');
  assert.deepEqual(events, ['unload', 'load:qwen3-1.7b']);

  // Alvo não instalado: nunca baixa, cai para regras
  events.length = 0;
  const semAlvo = await manager.execute(
    { from: 'qwen3-4b', to: 'qwen3-0.6b' },
    { engines: { webllm }, rulesEngine: rules },
  );
  assert.equal(semAlvo.engine, rules);
  assert.equal(semAlvo.modelId, null);
  assert.equal(semAlvo.mode, 'regras');
  assert.deepEqual(events, ['unload']); // load do alvo nunca foi chamado

  // Sem alvo nenhum: regras direto
  const direto = await manager.execute(
    { from: 'qwen3-0.6b', to: null },
    { engines: { webllm }, rulesEngine: rules },
  );
  assert.equal(direto.mode, 'regras');
});
