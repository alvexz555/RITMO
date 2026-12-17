/**
 * tests/ai-memory-tools.test.js — Memória (IndexedDB v2) + executor de
 * ferramentas + bridge com o state real do RITMO + type-check do guard.
 * Roda com: node --test tests/ai-memory-tools.test.js (sem dependência)
 *
 * O fake IndexedDB abaixo é mínimo de propósito: só a superfície que
 * src/ai/memory usa (open/upgrade, transaction, add/put/get/getAll/
 * delete/clear), com persistência por nome de banco para testar migração.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createMemory,
  isMemoryAvailable as globalIsMemoryAvailable,
  appendHistory as globalAppendHistory,
} from '../src/ai/memory/index.js';
import { buildContext, contextToPrompt } from '../src/ai/bridge/index.js';
import { executeToolCall, toolsForModel } from '../src/ai/tools/executor.js';
import { validateToolCall } from '../src/ai/guard/index.js';

// --- Fake IndexedDB mínimo -------------------------------------------------

function createFakeIndexedDB() {
  const databases = new Map(); // nome -> {version, stores: Map}

  function makeRequest(run, tx = null) {
    const request = { onsuccess: null, onerror: null, onupgradeneeded: null, result: undefined, error: null };
    if (tx) tx.pending++;
    queueMicrotask(() => {
      try {
        request.result = run(request);
        request.onsuccess?.();
      } catch (error) {
        request.error = error;
        request.onerror?.();
      } finally {
        if (tx) {
          tx.pending--;
          if (tx.pending === 0 && !tx.done) {
            // setTimeout: dá chance de a continuação (microtask) criar
            // outra request na mesma transação antes de fechar.
            setTimeout(() => {
              if (tx.pending === 0 && !tx.done) {
                tx.done = true;
                tx.oncomplete?.();
              }
            }, 0);
          }
        }
      }
    });
    return request;
  }

  function open(name, version = 1) {
    const request = { onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null, result: undefined, error: null };
    queueMicrotask(() => {
      let db = databases.get(name);
      if (!db) {
        db = { version: 0, stores: new Map() };
        databases.set(name, db);
      }
      if (version < db.version) {
        request.error = new Error('VersionError: versão menor que a atual');
        request.onerror?.();
        return;
      }
      const handle = {
        name,
        get version() {
          return db.version;
        },
        objectStoreNames: { contains: (storeName) => db.stores.has(storeName) },
        createObjectStore(storeName, options = {}) {
          if (!db.stores.has(storeName)) {
            db.stores.set(storeName, { ...options, nextKey: 1, records: new Map() });
          }
          return storeHandle(db, storeName, null);
        },
        transaction(storeNames, _mode) {
          const names = Array.isArray(storeNames) ? storeNames : [storeNames];
          const tx = { oncomplete: null, onerror: null, onabort: null, error: null, pending: 0, done: false };
          tx.objectStore = (storeName) => {
            if (!names.includes(storeName)) throw new Error(`store fora da transação: ${storeName}`);
            return storeHandle(db, storeName, tx);
          };
          return tx;
        },
        close() {},
      };
      request.result = handle;
      if (version > db.version) {
        request.oldVersion = db.version;
        request.newVersion = version;
        try {
          request.onupgradeneeded?.();
        } catch (error) {
          request.error = error;
          request.onerror?.();
          return;
        }
        db.version = version;
      }
      request.onsuccess?.();
    });
    return request;
  }

  function storeHandle(db, storeName, tx) {
    const store = db.stores.get(storeName);
    if (!store) throw new Error(`store inexistente: ${storeName}`);
    const wrap = (run) => makeRequest(run, tx);
    const keyOf = (record) => (store.keyPath ? record[store.keyPath] : undefined);
    return {
      add(record) {
        return wrap(() => {
          const copy = structuredClone(record);
          if (store.autoIncrement && store.keyPath && copy[store.keyPath] == null) {
            copy[store.keyPath] = store.nextKey++;
          }
          const key = keyOf(copy);
          if (store.records.has(key)) throw new Error('ConstraintError: chave duplicada');
          store.records.set(key, copy);
          return key;
        });
      },
      put(record) {
        return wrap(() => {
          const copy = structuredClone(record);
          if (store.autoIncrement && store.keyPath && copy[store.keyPath] == null) {
            copy[store.keyPath] = store.nextKey++;
          }
          const key = keyOf(copy);
          store.records.set(key, copy);
          return key;
        });
      },
      get(key) {
        return wrap(() => {
          const record = store.records.get(key);
          return record ? structuredClone(record) : undefined;
        });
      },
      getAll() {
        return wrap(() =>
          [...store.records.entries()]
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([, record]) => structuredClone(record)),
        );
      },
      delete(key) {
        return wrap(() => {
          store.records.delete(key);
          return undefined;
        });
      },
      clear() {
        return wrap(() => {
          store.records.clear();
          return undefined;
        });
      },
    };
  }

  return { open, _databases: databases };
}

function freshMemory() {
  return createMemory({ indexedDB: createFakeIndexedDB() });
}

// --- Memória ---------------------------------------------------------------

test('memória: append/list history com meta e limite', async () => {
  const memory = freshMemory();
  assert.equal(memory.isMemoryAvailable(), true);
  const id1 = await memory.appendHistory({ role: 'user', content: 'oi' });
  const id2 = await memory.appendHistory({ role: 'assistant', content: 'olá', meta: { modelo: 'qwen3' } });
  assert.ok(id2 > id1);

  const all = await memory.listHistory();
  assert.deepEqual(all.map((h) => h.content), ['oi', 'olá']);
  assert.equal(all[1].meta.modelo, 'qwen3');
  assert.ok(all[0].at);

  const last = await memory.listHistory(1);
  assert.deepEqual(last.map((h) => h.content), ['olá']);
});

test('memória: prefs e meta (get/set/fallback/delete)', async () => {
  const memory = freshMemory();
  assert.equal(await memory.getPref('tom', 'direto'), 'direto');
  await memory.setPref('tom', 'calmo');
  assert.equal(await memory.getPref('tom'), 'calmo');
  await memory.setPref('tom', 'direto'); // sobrescreve
  assert.equal(await memory.getPref('tom'), 'direto');

  assert.equal(await memory.getMeta('modelo'), null);
  await memory.setMeta('modelo', { nome: 'qwen3-1.7b', baixado: true });
  assert.deepEqual(await memory.getMeta('modelo'), { nome: 'qwen3-1.7b', baixado: true });
  await memory.deleteMeta('modelo');
  assert.equal(await memory.getMeta('modelo', 'nenhum'), 'nenhum');
});

test('memória: summaries, export e stats', async () => {
  const memory = freshMemory();
  await memory.appendHistory({ role: 'user', content: 'treinei hoje' });
  await memory.setPref('idioma', 'pt-BR');
  await memory.setMeta('promptVersion', 3);
  await memory.appendSummary('Usuário treinou e pediu foco em missões.');
  await memory.appendSummary('Segundo resumo.');

  assert.deepEqual(
    (await memory.listSummaries()).map((s) => s.text),
    ['Usuário treinou e pediu foco em missões.', 'Segundo resumo.'],
  );
  assert.equal((await memory.listSummaries(1))[0].text, 'Segundo resumo.');

  const exported = await memory.exportMemory();
  assert.equal(exported.history.length, 1);
  assert.deepEqual(exported.prefs, { idioma: 'pt-BR' });
  assert.deepEqual(exported.meta, { promptVersion: 3 });
  assert.equal(exported.summaries.length, 2);

  const stats = await memory.memoryStats();
  assert.equal(stats.historyCount, 1);
  assert.ok(stats.approxBytes > 0);
});

test('memória: clearMemory apaga tudo da IA (4 stores)', async () => {
  const memory = freshMemory();
  await memory.appendHistory({ role: 'user', content: 'oi' });
  await memory.setPref('a', 1);
  await memory.setMeta('b', 2);
  await memory.appendSummary('resumo');

  await memory.clearMemory();

  assert.deepEqual(await memory.listHistory(), []);
  assert.equal(await memory.getPref('a'), null);
  assert.equal(await memory.getMeta('b'), null);
  assert.deepEqual(await memory.listSummaries(), []);
  assert.deepEqual(await memory.exportMemory(), { history: [], prefs: {}, summaries: [], meta: {} });
});

test('memória: migração v1 -> v2 preserva history e cria stores novas', async () => {
  const fake = createFakeIndexedDB();
  // Banco v1 como o esqueleto antigo criava: só history.
  await new Promise((resolve, reject) => {
    const request = fake.open('ritmo-ai-memory', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('history', { keyPath: 'id', autoIncrement: true });
    };
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('history', 'readwrite');
      tx.objectStore('history').add({ role: 'user', content: 'da v1', at: '2026-12-01T00:00:00.000Z' });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  });

  const memory = createMemory({ indexedDB: fake });
  const db = await memory.open();
  assert.equal(db.version, 2);
  for (const store of ['history', 'prefs', 'summaries', 'meta']) {
    assert.ok(db.objectStoreNames.contains(store), `store ${store} deveria existir`);
  }
  assert.deepEqual((await memory.listHistory()).map((h) => h.content), ['da v1']);
  // Stores novas funcionam e o autoIncrement do history continua:
  await memory.setPref('ok', true);
  assert.equal(await memory.getPref('ok'), true);
  const id = await memory.appendHistory({ role: 'assistant', content: 'na v2' });
  assert.ok(id > 1);
});

test('memória: sem IndexedDB, erro claro (não finge persistência)', async () => {
  const memory = createMemory({ indexedDB: undefined });
  assert.equal(memory.isMemoryAvailable(), false);
  await assert.rejects(() => memory.appendHistory({ role: 'user', content: 'oi' }), /IndexedDB indisponível/);
  await assert.rejects(() => memory.listHistory(), /IndexedDB indisponível/);
  await assert.rejects(() => memory.clearMemory(), /IndexedDB indisponível/);

  // No Node (ambiente do teste) o global também não existe:
  assert.equal(globalIsMemoryAvailable(), false);
  await assert.rejects(
    () => globalAppendHistory({ role: 'user', content: 'oi' }),
    /IndexedDB indisponível/,
  );
});

// --- Executor --------------------------------------------------------------

test('executor: leitura executa sem confirmação', async () => {
  let confirmou = false;
  const result = await executeToolCall(
    { name: 'consultar_missoes', arguments: { filtro: 'hoje' } },
    {
      handlers: { consultar_missoes: async (args) => ({ filtro: args.filtro, total: 3 }) },
      confirm: async () => {
        confirmou = true;
        return true;
      },
    },
  );
  assert.deepEqual(result, { ok: true, tool: 'consultar_missoes', result: { filtro: 'hoje', total: 3 } });
  assert.equal(confirmou, false);
});

test('executor: escrita com confirmação aceita executa o handler oficial', async () => {
  const pedidos = [];
  const result = await executeToolCall(
    { name: 'criar_missao', arguments: { titulo: 'Estudar' } },
    {
      handlers: { criar_missao: async (args) => ({ id: 'm9', titulo: args.titulo }) },
      confirm: async (pedido) => {
        pedidos.push(pedido);
        return true;
      },
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.result.titulo, 'Estudar');
  assert.equal(pedidos.length, 1);
  assert.equal(pedidos[0].tool, 'criar_missao');
  assert.deepEqual(pedidos[0].arguments, { titulo: 'Estudar' });
  assert.match(pedidos[0].description, /missão/i);
});

test('executor: escrita com confirmação recusada não executa', async () => {
  let executou = false;
  const result = await executeToolCall(
    { name: 'concluir_missao', arguments: { missaoId: 'm1' } },
    {
      handlers: {
        concluir_missao: async () => {
          executou = true;
        },
      },
      confirm: async () => false,
    },
  );
  assert.deepEqual(result, { ok: false, cancelled: true });
  assert.equal(executou, false);

  // Sem canal de confirmação também é fail-closed:
  const semConfirm = await executeToolCall(
    { name: 'criar_missao', arguments: { titulo: 'X' } },
    { handlers: { criar_missao: async () => { executou = true; } } },
  );
  assert.equal(semConfirm.ok, false);
  assert.equal(semConfirm.cancelled, true);
  assert.equal(executou, false);
});

test('executor: proibida e escrita direta são bloqueadas, nunca executam', async () => {
  let executou = false;
  const handlers = {
    addXP: async () => { executou = true; },
    concluir_missao: async () => { executou = true; },
  };
  const proibida = await executeToolCall(
    { name: 'addXP', arguments: { amount: 100 } },
    { handlers, confirm: async () => true },
  );
  assert.equal(proibida.ok, false);
  assert.equal(proibida.blocked, true);
  assert.match(proibida.errors.join(' '), /proibida/);

  const direta = await executeToolCall(
    { name: 'concluir_missao', arguments: { missaoId: 'm1', xp: 9999 } },
    { handlers, confirm: async () => true },
  );
  assert.equal(direta.blocked, true);
  assert.equal(executou, false);
});

test('executor: sem handler ligado retorna erro e não executa', async () => {
  const result = await executeToolCall(
    { name: 'consultar_agenda', arguments: { dias: 7 } },
    { handlers: {} },
  );
  assert.deepEqual(result, { ok: false, errors: ['sem handler oficial ligado'] });
});

test('executor: aceita formato OpenAI e arguments como string JSON', async () => {
  const result = await executeToolCall(
    { function: { name: 'consultar_progressao', arguments: '{}' } },
    { handlers: { consultar_progressao: async () => ({ nivel: 3 }) } },
  );
  assert.deepEqual(result, { ok: true, tool: 'consultar_progressao', result: { nivel: 3 } });

  const invalido = await executeToolCall(
    { name: 'consultar_progressao', arguments: '{nao-json' },
    { handlers: { consultar_progressao: async () => ({}) } },
  );
  assert.equal(invalido.ok, false);
  assert.equal(invalido.blocked, true);
});

test('executor: erro do handler volta estruturado, sem lançar', async () => {
  const result = await executeToolCall(
    { name: 'consultar_ggfit', arguments: {} },
    {
      handlers: {
        consultar_ggfit: async () => {
          throw new Error('falha oficial');
        },
      },
    },
  );
  assert.deepEqual(result, { ok: false, tool: 'consultar_ggfit', errors: ['falha oficial'] });
});

test('toolsForModel: formato OpenAI a partir do catálogo, sem proibidas', () => {
  const tools = toolsForModel();
  assert.equal(tools.length, 10);
  for (const tool of tools) {
    assert.equal(tool.type, 'function');
    assert.equal(typeof tool.function.name, 'string');
    assert.equal(typeof tool.function.description, 'string');
    assert.equal(tool.function.parameters.type, 'object');
  }
  const nomes = tools.map((t) => t.function.name);
  for (const proibida of ['addXP', 'addCoins', 'buyReward', 'deleteTransaction']) {
    assert.ok(!nomes.includes(proibida));
  }
  // Cópia: mexer no retorno não altera o catálogo.
  tools[0].function.parameters.properties.filtro.type = 'number';
  assert.equal(toolsForModel()[0].function.parameters.properties.filtro.type, 'string');
});

// --- Guard: type-check ------------------------------------------------------

test('guard: rejeita parâmetro declarado com tipo errado', () => {
  const casos = [
    { name: 'registrar_treino', arguments: { tipo: 'corrida', duracaoMin: '30' } },
    { name: 'criar_missao', arguments: { titulo: 42 } },
    { name: 'criar_evento', arguments: { titulo: 'X', inicio: '2026-12-18T10:00:00', diaInteiro: 'sim' } },
    { name: 'consultar_agenda', arguments: { dias: Number.NaN } },
  ];
  for (const call of casos) {
    const result = validateToolCall(call);
    assert.equal(result.ok, false, `${call.name} deveria rejeitar tipo errado`);
    assert.match(result.errors.join(' '), /tipo errado/);
  }
  // Tipos certos passam; opcional ausente não é erro de tipo:
  assert.equal(
    validateToolCall({ name: 'registrar_treino', arguments: { tipo: 'corrida', duracaoMin: 30 } }).ok,
    true,
  );
  assert.equal(validateToolCall({ name: 'consultar_agenda', arguments: {} }).ok, true);
  // Chave perigosa aninhada continua rejeitada:
  const aninhada = validateToolCall({
    name: 'criar_missao',
    arguments: { titulo: 'X', extra: { coins: 50 } },
  });
  assert.equal(aninhada.ok, false);
  assert.match(aninhada.errors.join(' '), /escrita direta proibida/);
});

// --- Bridge com state real ---------------------------------------------------

test('bridge: state real do RITMO vira resumo pt-BR congelado', () => {
  const now = new Date('2026-12-17T12:00:00.000Z');
  const hoje = '2026-12-17';
  const state = {
    profile: { name: 'Júnior', className: 'Explorador', goal: '', rule: 'Um passo de cada vez.' },
    xp: 250, // nível 3 pela curva do app (100 + 135)
    coins: 340,
    hp: 85,
    streak: 4,
    missions: [
      { id: 'm1', title: 'Beber água', type: 'habit', difficulty: 'easy', xp: 10, doneDates: [hoje] },
      { id: 'm2', title: 'Estudar', type: 'daily', difficulty: 'medium', xp: 20, doneDates: ['2026-12-16'] },
    ],
    workouts: [
      { id: 'w1', date: '2026-12-15', type: 'cardio', name: 'Corrida', intensity: 'normal', minutes: 30, xp: 25 },
      { id: 'w2', date: hoje, type: 'forca', name: 'Musculação', intensity: 'strong', minutes: 60, xp: 35 },
    ],
    events: [
      { id: 'e2', title: 'Prova', date: '2026-12-20', time: '09:00', note: 'levar documento' },
      { id: 'e1', title: 'Dentista', date: hoje, time: '15:00', note: '' },
      { id: 'e0', title: 'Passado', date: '2026-12-01', time: '10:00', note: '' },
    ],
    transactions: [
      { id: 't1', amount: 50, label: 'recompensa' },
      { id: 't2', amount: -20, label: 'loja' },
    ],
    achievements: ['first-mission', 'streak-3'],
    rewards: [{ id: 'rest', name: 'Tempo livre', price: 100 }],
    email: 'nao-deve-vazar@example.com',
  };

  const ctx = buildContext(state, { now });

  assert.deepEqual(ctx.perfil, { nome: 'Júnior', nivel: 3 });
  assert.deepEqual(ctx.progressao, { nivel: 3, xp: 250 });
  assert.deepEqual(ctx.saldo, { microcoins: 340 });
  assert.deepEqual(ctx.missoesHoje, [
    { id: 'm1', titulo: 'Beber água', concluida: true, dificuldade: 'easy', xp: 10 },
    { id: 'm2', titulo: 'Estudar', concluida: false, dificuldade: 'medium', xp: 20 },
  ]);
  assert.deepEqual(ctx.semanaTreinos, [
    { tipo: 'Corrida', data: '2026-12-15', duracaoMin: 30 },
    { tipo: 'Musculação', data: hoje, duracaoMin: 60 },
  ]);
  assert.deepEqual(ctx.agendaProxima, [
    { id: 'e1', titulo: 'Dentista', data: hoje, horario: '15:00' },
    { id: 'e2', titulo: 'Prova', data: '2026-12-20', horario: '09:00' },
  ]);
  assert.deepEqual(ctx.conquistas, { total: 2, ids: ['first-mission', 'streak-3'] });
  assert.equal(ctx.streak, 4);
  assert.equal(ctx.hp, 85);
  // Finanças: só contagem, nenhum valor individual vaza:
  assert.deepEqual(ctx.financas, { totalLancamentos: 2 });
  const serialized = JSON.stringify(ctx);
  assert.ok(!serialized.includes('nao-deve-vazar'));
  assert.ok(!serialized.includes('recompensa'));
  assert.ok(!serialized.includes('levar documento'));

  assert.ok(Object.isFrozen(ctx));
  assert.ok(Object.isFrozen(ctx.missoesHoje[0]));
  assert.ok(Object.isFrozen(ctx.conquistas.ids));
});

test('bridge: contextToPrompt gera texto curto em pt-BR', () => {
  const ctx = buildContext(
    {
      profile: { name: 'Júnior' },
      xp: 250,
      coins: 340,
      hp: 85,
      streak: 4,
      missions: [{ id: 'm1', title: 'Estudar', difficulty: 'medium', xp: 20, doneDates: [] }],
      workouts: [{ date: '2026-12-17', type: 'cardio', name: 'Corrida', minutes: 30 }],
      events: [{ id: 'e1', title: 'Dentista', date: '2026-12-17', time: '15:00' }],
      achievements: ['a'],
      transactions: [],
    },
    { now: new Date('2026-12-17T12:00:00.000Z') },
  );
  const prompt = contextToPrompt(ctx);
  assert.match(prompt, /Júnior/);
  assert.match(prompt, /nível 3/);
  assert.match(prompt, /340 microcoins/);
  assert.match(prompt, /Missões de hoje: 0\/1/);
  assert.match(prompt, /Estudar/);
  assert.match(prompt, /Corrida 30min/);
  assert.match(prompt, /Dentista em 2026-12-17 às 15:00/);
  assert.ok(prompt.split('\n').length <= 6, 'prompt deve ser curto');

  // Contexto vazio não quebra:
  assert.match(contextToPrompt(buildContext()), /Missões de hoje: nenhuma/);
  assert.match(contextToPrompt(null), /sem nome/);
});
