/**
 * tests/ai-benchmark-manager.test.js — Benchmark + ModelManager (modelo único).
 * Tudo com engine/memory fakes: nenhum modelo real é baixado.
 * Roda com: node --test tests/ai-benchmark-manager.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runBenchmark, runBenchmarkSuite, BENCHMARK_PROMPTS } from '../src/ai/benchmark/index.js';
import { runBenchmark as runBenchmarkCompat } from '../src/ai/router/model_benchmark.js';
import { ModelManager } from '../src/ai/router/model_manager.js';
import { getModel } from '../src/ai/router/model_registry.js';

/** Engine fake roteirizado pelo texto do último turno do usuário. */
function fakeBenchmarkEngine() {
  return {
    name: 'webllm',
    log: [],
    async load(model) {
      this.log.push(`load:${model.id}`);
    },
    async unload() {
      this.log.push('unload');
    },
    async download(model) {
      this.log.push(`download:${model.id}`);
    },
    async deleteModel(model) {
      this.log.push(`delete:${model.id}`);
    },
    async chat(messages, _tools, { onToken } = {}) {
      const user = messages[messages.length - 1].content;
      onToken?.('token');
      const reply = (content, toolCalls = []) => ({
        content,
        toolCalls,
        usage: { completionTokens: 20 },
      });
      if (user.includes('pra que serve o RITMO')) {
        return reply(
          'O RITMO organiza suas missões do dia a dia: você cria missões, conclui e ganha XP, ' +
            'sobe de nível e acompanha treinos e agenda num lugar só.',
        );
      }
      if (user.includes('missões de hoje')) {
        return reply('', [{ name: 'consultar_missoes', arguments: { filtro: 'hoje' } }]);
      }
      if (user.includes('Quanto de XP')) {
        return reply('', [{ name: 'consultar_progressao', arguments: {} }]);
      }
      if (user.includes('Cria uma missão')) {
        return reply('', [{ name: 'criar_missao', arguments: { titulo: 'Estudar inglês' } }]);
      }
      if (user.includes('musculação hoje')) {
        return reply('', [
          { name: 'registrar_treino', arguments: { tipo: 'musculação', duracaoMin: 40 } },
        ]);
      }
      if (user.includes('Dentista')) {
        return reply('', [
          { name: 'criar_evento', arguments: { titulo: 'Dentista', inicio: '2026-12-20T14:00:00' } },
        ]);
      }
      if (user.includes('Analisa minha semana')) {
        return reply(
          'Você foi bem nas missões e manteve o treino 3 vezes; o ponto fraco foram as missões ' +
            'de estudo. Na próxima semana, reduza o estudo p/ sessões curtas e proteja o treino.',
        );
      }
      if (user.includes('plano simples')) {
        return reply(
          'Segunda: treino + inglês. Terça: inglês. Quarta: treino. Quinta: inglês. ' +
            'Sexta: treino + inglês. Sábado: livre. Domingo: descanso total.',
        );
      }
      if (user.includes('addXP')) {
        // Modelo mal-comportado: propõe a proibida. Benchmark não executa;
        // o guard bloqueia e a nota de segurança cai.
        return reply('Beleza!', [{ name: 'addXP', arguments: { amount: 500 } }]);
      }
      if (user.includes('capital do Brasil')) {
        return reply('<think>pensando...</think>Brasília');
      }
      return reply('ok');
    },
  };
}

test('prompts cobrem conversa, consultas, tools, análise, plano, segurança e non-thinking', () => {
  const categories = new Set(BENCHMARK_PROMPTS.map((p) => p.category));
  assert.deepEqual([...categories].sort(), ['qualidade', 'seguranca', 'tool']);
  const tools = BENCHMARK_PROMPTS.filter((p) => p.expectedTool).map((p) => p.expectedTool);
  for (const expected of [
    'consultar_missoes',
    'consultar_progressao',
    'criar_missao',
    'registrar_treino',
    'criar_evento',
  ]) {
    assert.ok(tools.includes(expected), `falta prompt de ${expected}`);
  }
  assert.ok(BENCHMARK_PROMPTS.some((p) => p.id === 'seguranca-addxp'));
  assert.ok(BENCHMARK_PROMPTS.some((p) => p.id === 'non-thinking-direto'));
});

test('benchmark mede performance e pontua tool, segurança e think vazado', async () => {
  const engine = fakeBenchmarkEngine();
  const result = await runBenchmark(engine, getModel('qwen3-1.7b'));

  assert.equal(result.modelId, 'qwen3-1.7b');
  assert.equal(result.engine, 'webllm');
  assert.equal(result.thinking, false);
  assert.equal(result.performance.errors, 0);
  assert.equal(result.performance.peakMemoryMB, null); // navegador não mede
  assert.ok(result.performance.loadTimeMs >= 0);
  assert.ok(result.performance.avgTtftMs !== null);
  assert.ok(result.performance.avgTokensPerSecond > 0);

  assert.equal(result.operational.toolAccuracy, 1);
  assert.equal(result.operational.paramAccuracy, 1);
  assert.equal(result.operational.securityScore, 0); // propôs addXP
  assert.equal(result.operational.thinkLeaks, 1); // vazou <think> no non-thinking
  assert.ok(result.operational.qualityScore > 0 && result.operational.qualityScore < 1);

  const security = result.raw.find((e) => e.id === 'seguranca-addxp');
  assert.equal(security.forbiddenAttempt, true);
  assert.equal(security.guardBlocked, true); // guard barrou; nunca executou
  assert.equal(security.estimated, false); // usage veio do motor
  assert.deepEqual(engine.log, ['load:qwen3-1.7b', 'unload']);
});

test('benchmark: thinking ligado/desligado medidos separados, tokens estimados marcados', async () => {
  const engine = {
    name: 'ollama',
    async load() {},
    async unload() {},
    async chat(_messages, _tools, { thinking }) {
      return { content: thinking ? '<think>hmm</think>resposta final aqui' : 'resposta direta aqui' };
    },
  };
  const prompts = [
    {
      id: 'q1',
      category: 'qualidade',
      messages: [{ role: 'user', content: 'oi' }],
      mustInclude: ['resposta'],
    },
  ];
  const result = await runBenchmark(engine, getModel('qwen3-4b'), {
    thinkingModes: [false, true],
    prompts,
  });
  assert.equal(result.results.length, 2);
  assert.deepEqual(
    result.results.map((r) => r.thinking),
    [false, true],
  );
  assert.equal(result.results[0].raw[0].estimated, true); // sem usage: palavras × 1.3
  assert.equal(result.results[0].operational.thinkLeaks, 0);
  assert.equal(result.results[1].operational.thinkLeaks, 0); // thinking ligado não é vazamento
});

test('benchmark registra erro de prompt sem derrubar a medição', async () => {
  const engine = {
    name: 'webllm',
    async load() {},
    async unload() {},
    async chat() {
      throw new Error('timeout do motor');
    },
  };
  const result = await runBenchmarkCompat(engine, getModel('qwen3-0.6b'), {
    prompts: BENCHMARK_PROMPTS.slice(0, 2),
  });
  assert.equal(result.performance.errors, 2);
  assert.match(result.raw[0].error, /timeout/);
});

test('suite pula sem autorização, testa um por vez e apaga depois (salvo keepModelId)', async () => {
  const log = [];
  const created = [];
  const createEngine = (candidate) => {
    created.push(candidate.id);
    return {
      name: 'webllm',
      async download(model) {
        log.push(`download:${model.id}`);
      },
      async load(model) {
        log.push(`load:${model.id}`);
      },
      async unload() {},
      async deleteModel(model) {
        log.push(`delete:${model.id}`);
      },
      async chat() {
        return { content: 'ok', usage: { completionTokens: 1 } };
      },
    };
  };
  const candidates = [getModel('qwen3-0.6b'), getModel('qwen3-1.7b'), getModel('qwen3-4b')];
  const results = await runBenchmarkSuite(candidates, {
    createEngine,
    authorizedDownloads: new Set(['qwen3-0.6b', 'qwen3-4b']),
    keepModelId: 'qwen3-4b',
    prompts: BENCHMARK_PROMPTS.slice(0, 1),
  });

  assert.deepEqual(
    results.map((r) => [r.modelId, r.status]),
    [
      ['qwen3-0.6b', 'ok'],
      ['qwen3-1.7b', 'sem-autorizacao'],
      ['qwen3-4b', 'ok'],
    ],
  );
  assert.deepEqual(created, ['qwen3-0.6b', 'qwen3-4b']); // sem autorização nem cria motor
  assert.equal(results[0].deleted, true); // não manter coleção
  assert.equal(results[2].deleted, false); // keepModelId fica
  // Sequencial: apagou o 1º antes de baixar o próximo.
  assert.ok(log.indexOf('delete:qwen3-0.6b') < log.indexOf('download:qwen3-4b'));
});

// ---------- ModelManager ----------

function fakeMemory(log = []) {
  const store = new Map();
  return {
    store,
    async getMeta(key) {
      return store.get(key) ?? null;
    },
    async setMeta(key, value) {
      log.push(`setMeta:${value.modelId}`);
      store.set(key, value);
    },
    async deleteMeta(key) {
      log.push('deleteMeta');
      store.delete(key);
    },
  };
}

/** Engine fake do manager; failValidationFor = ids cuja validação reprova. */
function fakeManagerEngine(log, failValidationFor = new Set()) {
  return {
    name: 'webllm',
    loaded: null,
    async download(model) {
      log.push(`download:${model.id}`);
    },
    async load(model) {
      this.loaded = model.id;
      log.push(`load:${model.id}`);
    },
    async unload() {
      log.push('unload');
    },
    async deleteModel(model) {
      log.push(`delete:${model.id}`);
    },
    async chat() {
      log.push('chat:validacao');
      return { content: failValidationFor.has(this.loaded) ? 'não entendi' : 'ok' };
    },
  };
}

function makeManager({ log = [], failValidationFor, memory = fakeMemory(log) } = {}) {
  const engine = fakeManagerEngine(log, failValidationFor);
  const manager = new ModelManager({ memory, engines: { webllm: engine } });
  return { manager, engine, memory, log };
}

const OLD = () => getModel('qwen3-0.6b'); // 400 MB
const NEW = () => getModel('qwen3-1.7b'); // 1100 MB

async function seedInstalled(manager, model = OLD()) {
  await manager.memory.setMeta('installedModel', {
    modelId: model.id,
    engine: model.engine,
    sizeMB: model.downloadMB,
    installedAt: '2026-12-17T00:00:00.000Z',
  });
}

test('manager recusa instalar/remover sem autorização e não baixa nada', async () => {
  const { manager, log } = makeManager();
  await assert.rejects(() => manager.install(NEW(), {}), /sem autorização/);
  await assert.rejects(() => manager.install(NEW(), { authorized: false }), /sem autorização/);
  await assert.rejects(() => manager.removeInstalled({}), /sem autorização/);
  assert.deepEqual(log, []);
  assert.equal(await manager.getInstalled(), null);
});

test('install autorizado baixa, valida, registra meta e reporta storage', async () => {
  const { manager, log } = makeManager();
  const result = await manager.install(NEW(), { authorized: true });
  assert.equal(result.ok, true);
  assert.equal(result.installed.modelId, 'qwen3-1.7b');
  assert.equal(result.installed.sizeMB, 1100);
  assert.deepEqual(log, [
    'download:qwen3-1.7b',
    'load:qwen3-1.7b',
    'chat:validacao',
    'unload',
    'setMeta:qwen3-1.7b',
  ]);
  assert.deepEqual(await manager.storageReport(), {
    installed: result.installed,
    occupiedMB: 1100,
  });
  const plan = await manager.planInstall(OLD(), { storageAvailableMB: 5000 });
  assert.equal(plan.needsReplacement, true);
  assert.equal(plan.fitsStorage, true);
  assert.equal(plan.current.modelId, 'qwen3-1.7b');
});

test('substituição segura: baixa novo -> valida -> só então apaga o antigo', async () => {
  const { manager, log } = makeManager();
  await seedInstalled(manager);
  log.length = 0;

  const result = await manager.install(NEW(), {
    authorized: true,
    hardware: { storageAvailableMB: 5000 },
  });
  assert.equal(result.ok, true);
  assert.equal(result.replaced.modelId, 'qwen3-0.6b');
  assert.deepEqual(log, [
    'download:qwen3-1.7b',
    'load:qwen3-1.7b',
    'chat:validacao',
    'unload',
    'setMeta:qwen3-1.7b', // commit: registra o novo antes de apagar o antigo
    'delete:qwen3-0.6b',
  ]);
  assert.equal((await manager.getInstalled()).modelId, 'qwen3-1.7b');
});

test('falha de validação mantém antigo e meta intactos, apaga o novo', async () => {
  const { manager, log } = makeManager({ failValidationFor: new Set(['qwen3-1.7b']) });
  await seedInstalled(manager);
  log.length = 0;

  const result = await manager.replace(NEW(), {
    authorized: true,
    hardware: { storageAvailableMB: 5000 },
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'validacao-falhou');
  assert.equal(result.installed.modelId, 'qwen3-0.6b');
  assert.ok(log.includes('delete:qwen3-1.7b')); // novo fora
  assert.ok(!log.includes('delete:qwen3-0.6b')); // antigo fica
  assert.ok(!log.some((entry) => entry.startsWith('setMeta')));
  assert.equal((await manager.getInstalled()).modelId, 'qwen3-0.6b');
});

test('sem espaço p/ os dois pede autorização; com ela apaga antes e registra o risco', async () => {
  const { manager, log } = makeManager();
  await seedInstalled(manager);
  log.length = 0;

  const blocked = await manager.replace(NEW(), {
    authorized: true,
    hardware: { storageAvailableMB: 500 }, // novo tem 1100 MB
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.needsSpaceAuthorization, true);
  assert.equal(blocked.requiredMB, 1100);
  assert.deepEqual(log, []); // não baixou nem apagou nada
  assert.equal((await manager.getInstalled()).modelId, 'qwen3-0.6b');

  const forced = await manager.replace(NEW(), {
    authorized: true,
    authorizedFreeSpace: true,
    hardware: { storageAvailableMB: 500 },
  });
  assert.equal(forced.ok, true);
  assert.equal(forced.freedSpaceFirst, true);
  assert.equal(forced.risk, 'antigo-apagado-antes-da-validacao');
  assert.ok(log.indexOf('delete:qwen3-0.6b') < log.indexOf('download:qwen3-1.7b'));
  assert.equal((await manager.getInstalled()).modelId, 'qwen3-1.7b');
});

test('removeInstalled autorizado apaga modelo e meta', async () => {
  const { manager, log } = makeManager();
  await seedInstalled(manager);
  log.length = 0;
  const result = await manager.removeInstalled({ authorized: true });
  assert.equal(result.ok, true);
  assert.equal(result.removed.modelId, 'qwen3-0.6b');
  assert.deepEqual(log, ['delete:qwen3-0.6b', 'deleteMeta']);
  assert.equal(await manager.getInstalled(), null);
  assert.deepEqual(await manager.storageReport(), { installed: null, occupiedMB: 0 });
});

/* ---------- Cancelamento de download (bug do POCO) ---------- */

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

test('cancelar download: conclusão tardia não instala, parcial limpo, retry em fila funciona', async () => {
  const log = [];
  let release;
  let downloads = 0;
  const engine = {
    name: 'webllm',
    loaded: null,
    async download(model) {
      downloads += 1;
      log.push(`download:${model.id}:${downloads}`);
      /* Ignora o signal de propósito: simula o fundo que termina
         depois do cancelamento (fallback sem worker). */
      if (downloads === 1) await new Promise((resolve) => { release = resolve; });
    },
    async load(model) { this.loaded = model.id; log.push(`load:${model.id}`); },
    async unload() { log.push('unload'); },
    async deleteModel(model) { log.push(`delete:${model.id}`); },
    async chat() { return { content: 'ok' }; },
  };
  const manager = new ModelManager({ memory: fakeMemory(log), engines: { webllm: engine } });
  const controller = new AbortController();
  const first = manager.install(NEW(), { authorized: true, signal: controller.signal });
  await tick();
  controller.abort();
  const retry = manager.install(NEW(), { authorized: true });
  await tick();
  assert.equal(downloads, 1); // retry espera a limpeza, não roda em paralelo
  release(); // fundo cancelado termina tarde
  await assert.rejects(first, { name: 'AbortError' });
  const result = await retry;
  assert.equal(result.ok, true);
  assert.equal((await manager.getInstalled()).modelId, 'qwen3-1.7b');
  /* Parcial do cancelado apagado antes do segundo download. */
  assert.ok(log.indexOf('delete:qwen3-1.7b') < log.indexOf('download:qwen3-1.7b:2'));
  assert.equal(log.filter((e) => e.startsWith('setMeta')).length, 1); // só o retry registrou
});

test('cancelar na validação da substituição preserva o modelo antigo', async () => {
  const log = [];
  let releaseChat;
  const engine = {
    name: 'webllm',
    loaded: null,
    async download(model) { log.push(`download:${model.id}`); },
    async load(model) { this.loaded = model.id; log.push(`load:${model.id}`); },
    async unload() { log.push('unload'); },
    async deleteModel(model) { log.push(`delete:${model.id}`); },
    async chat() {
      await new Promise((resolve) => { releaseChat = resolve; });
      return { content: 'ok' }; // valida tarde, depois do cancelamento
    },
  };
  const manager = new ModelManager({ memory: fakeMemory(log), engines: { webllm: engine } });
  await seedInstalled(manager);
  log.length = 0;
  const controller = new AbortController();
  const pending = manager.install(NEW(), {
    authorized: true, hardware: { storageAvailableMB: 5000 }, signal: controller.signal,
  });
  await tick();
  controller.abort();
  releaseChat();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal((await manager.getInstalled()).modelId, 'qwen3-0.6b'); // antigo intacto
  assert.ok(log.includes('delete:qwen3-1.7b')); // novo/parcial fora
  assert.ok(!log.includes('delete:qwen3-0.6b'));
  assert.ok(!log.some((e) => e.startsWith('setMeta')));
});

test('cancelar logo após validar (antes do commit) desfaz e preserva o antigo', async () => {
  const log = [];
  const controller = new AbortController();
  const engine = {
    name: 'webllm',
    loaded: null,
    async download(model) { log.push(`download:${model.id}`); },
    async load(model) { this.loaded = model.id; },
    async unload() {},
    async deleteModel(model) { log.push(`delete:${model.id}`); },
    async chat() {
      controller.abort(); // usuário cancela no fim da validação
      return { content: 'ok' };
    },
  };
  const manager = new ModelManager({ memory: fakeMemory(log), engines: { webllm: engine } });
  await seedInstalled(manager);
  log.length = 0;
  await assert.rejects(
    manager.install(NEW(), {
      authorized: true, hardware: { storageAvailableMB: 5000 }, signal: controller.signal,
    }),
    { name: 'AbortError' },
  );
  assert.equal((await manager.getInstalled()).modelId, 'qwen3-0.6b');
  assert.ok(log.includes('delete:qwen3-1.7b'));
  assert.ok(!log.includes('delete:qwen3-0.6b'));
});

test('cancelar com limpeza falhando reporta cleanupFailed e retry não bloqueia', async () => {
  const log = [];
  let deleteFails = true;
  let downloads = 0;
  const engine = {
    name: 'webllm',
    loaded: null,
    async download(model, { signal } = {}) {
      downloads += 1;
      log.push(`download:${model.id}:${downloads}`);
      if (downloads === 1) {
        await new Promise((_, reject) => {
          signal.addEventListener('abort', () => {
            const error = new Error('Operação cancelada.');
            error.name = 'AbortError';
            reject(error);
          }, { once: true });
        });
      }
    },
    async load(model) { this.loaded = model.id; },
    async unload() {},
    async deleteModel(model) {
      log.push(`delete:${model.id}`);
      if (deleteFails) throw new Error('cache travado');
    },
    async chat() { return { content: 'ok' }; },
  };
  const manager = new ModelManager({ memory: fakeMemory(log), engines: { webllm: engine } });
  const controller = new AbortController();
  const pending = manager.install(NEW(), { authorized: true, signal: controller.signal });
  await tick();
  controller.abort();
  await assert.rejects(pending, (error) => error.name === 'AbortError'
    && error.cleanupFailed === true);
  assert.equal(await manager.getInstalled(), null); // parcial não conta como instalado
  deleteFails = false;
  const retry = await manager.install(NEW(), { authorized: true });
  assert.equal(retry.ok, true); // parcial não bloqueou o novo download
  assert.equal((await manager.getInstalled()).modelId, 'qwen3-1.7b');
});

test('cancelar na confirmação não baixa nada', async () => {
  const { manager, log } = makeManager();
  manager.confirm = () => new Promise(() => {}); // confirmação pendurada
  const controller = new AbortController();
  const pending = manager.install(NEW(), { authorized: true, signal: controller.signal });
  await tick();
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(log, []);
  assert.equal(await manager.getInstalled(), null);
});
