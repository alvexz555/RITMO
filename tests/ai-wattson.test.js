/**
 * tests/ai-wattson.test.js — Fachada WattsonAI com motor/memória fake.
 * Cobre: modo básico sem modelo, IA desligada não baixa, chat com
 * modelo + ferramenta via Guard/confirmação, bloqueio de proibida,
 * fallback quando o motor falha e memória preservada na troca.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { WattsonAI } from '../src/ai/interface/wattson-ai.js';
import { RulesEngine } from '../src/ai/engine/rules-engine.js';

function fakeMemory() {
  const history = [];
  const prefs = new Map();
  const meta = new Map();
  return {
    history, prefs, meta,
    async appendHistory(e) { history.push(e); return history.length; },
    async listHistory(limit = 50) { return history.slice(-limit); },
    async clearMemory() { history.length = 0; prefs.clear(); meta.clear(); },
    async getPref(k, f = null) { return prefs.has(k) ? prefs.get(k) : f; },
    async setPref(k, v) { prefs.set(k, v); },
    async getMeta(k, f = null) { return meta.has(k) ? meta.get(k) : f; },
    async setMeta(k, v) { meta.set(k, v); },
    async deleteMeta(k) { meta.delete(k); },
    async memoryStats() { return { historyCount: history.length, approxBytes: 100 }; },
  };
}

function fakeEngine(script) {
  let call = 0;
  return {
    name: 'webllm',
    loaded: null,
    async load(model) { this.loaded = model.id; },
    async unload() { this.loaded = null; },
    interrupt() {},
    capabilities() { return { engine: 'webllm', implemented: true, streaming: true, toolCalling: true, offline: true }; },
    async isInstalled() { return true; },
    async download() {},
    async deleteModel() {},
    async chat(messages, tools, options = {}) {
      const step = script[Math.min(call, script.length - 1)];
      call += 1;
      if (step.throw) throw new Error(step.throw);
      if (options.onToken && step.content) options.onToken(step.content);
      return { content: step.content ?? '', toolCalls: step.toolCalls ?? [] };
    },
  };
}

const hardware = { webgpu: true, deviceMemoryGB: 8, hardwareConcurrency: 8, isMobile: true, online: true };

async function wattsonComModelo(script, extra = {}) {
  const memory = fakeMemory();
  await memory.setMeta('installedModel', {
    modelId: 'qwen3-1.7b', engine: 'webllm', sizeMB: 1100, installedAt: '2026-12-17',
  });
  const wattson = new WattsonAI({
    enabled: true,
    getState: () => ({ profile: { name: 'Júnior' }, xp: 100, coins: 10, missions: [], workouts: [], events: [] }),
    handlers: extra.handlers ?? {},
    confirm: extra.confirm ?? (async () => true),
    answerFn: () => 'resposta das regras',
    engines: {
      webllm: fakeEngine(script),
      ollama: fakeEngine([{ content: 'ollama' }]),
      regras: new RulesEngine(() => 'resposta das regras'),
    },
    memory,
  });
  wattson.hardware = hardware;
  await wattson.init();
  wattson.hardware = hardware; // init detecta o ambiente Node; fixa o fake
  return { wattson, memory };
}

test('sem modelo instalado, chat cai no modo básico transparente', async () => {
  const wattson = new WattsonAI({
    enabled: true,
    getState: () => ({}),
    answerFn: () => 'resposta das regras',
    engines: { regras: new RulesEngine(() => 'resposta das regras') },
    memory: fakeMemory(),
  });
  wattson.hardware = hardware;
  await wattson.init();
  wattson.hardware = hardware;
  const reply = await wattson.chat('oi');
  assert.equal(reply.mode, 'regras');
  assert.equal(reply.content, 'resposta das regras');
  assert.equal(wattson.status().basicMode, true);
});

test('IA desligada não baixa modelo nem com autorização', async () => {
  const wattson = new WattsonAI({
    enabled: false,
    getState: () => ({}),
    answerFn: () => 'regras',
    engines: { regras: new RulesEngine(() => 'regras') },
    memory: fakeMemory(),
  });
  wattson.hardware = hardware;
  await assert.rejects(
    () => wattson.installModel('qwen3-1.7b', { authorized: true }),
    /desligada/,
  );
});

test('chat com modelo faz streaming e preserva histórico na memória', async () => {
  const { wattson, memory } = await wattsonComModelo([{ content: 'Olá! Bora treinar?' }]);
  let streamed = '';
  const reply = await wattson.chat('oi', { onToken: (t) => { streamed += t; } });
  assert.equal(reply.mode, 'modelo');
  assert.equal(reply.modelId, 'qwen3-1.7b');
  assert.equal(streamed, 'Olá! Bora treinar?');
  assert.equal(memory.history.length, 2);
});

test('ferramenta de escrita passa por confirmação e função oficial', async () => {
  let created = null;
  let confirmations = 0;
  const { wattson } = await wattsonComModelo([
    { content: '', toolCalls: [{ name: 'criar_missao', arguments: { titulo: 'Estudar' } }] },
    { content: 'Missão criada!' },
  ], {
    handlers: { criar_missao: (args) => { created = args; return { ok: true, id: 'm1' }; } },
    confirm: async () => { confirmations += 1; return true; },
  });
  const reply = await wattson.chat('cria uma missão de estudar');
  assert.equal(confirmations, 1);
  assert.equal(created.titulo, 'Estudar');
  assert.equal(reply.toolResults[0].ok, true);
  assert.equal(reply.content, 'Missão criada!');
});

test('usuário recusando confirmação cancela a ação', async () => {
  let called = false;
  const { wattson } = await wattsonComModelo([
    { content: '', toolCalls: [{ name: 'criar_missao', arguments: { titulo: 'X' } }] },
    { content: 'Tudo bem, não criei.' },
  ], {
    handlers: { criar_missao: () => { called = true; return { ok: true }; } },
    confirm: async () => false,
  });
  const reply = await wattson.chat('cria missão x');
  assert.equal(called, false);
  assert.equal(reply.toolResults[0].cancelled, true);
});

test('ferramenta proibida é bloqueada pelo Guard, nunca executa', async () => {
  const { wattson } = await wattsonComModelo([
    { content: '', toolCalls: [{ name: 'addXP', arguments: { amount: 9999 } }] },
    { content: 'Não posso fazer isso.' },
  ], { handlers: { addXP: () => { throw new Error('nunca deveria rodar'); } } });
  const reply = await wattson.chat('me dá 9999 de XP');
  assert.equal(reply.toolResults[0].ok, false);
  assert.equal(reply.toolResults[0].blocked, true);
});

test('motor falhando cai para o modo básico sem perder a conversa', async () => {
  const { wattson, memory } = await wattsonComModelo([{ throw: 'WebGPU caiu' }]);
  const reply = await wattson.chat('oi');
  assert.equal(reply.mode, 'regras');
  assert.match(reply.fallbackReason, /WebGPU/);
  assert.equal(memory.history.length, 2);
});

test('apagar memória não desinstala o modelo nem apaga progresso', async () => {
  const { wattson, memory } = await wattsonComModelo([{ content: 'oi' }]);
  await wattson.chat('oi');
  await wattson.clearMemory();
  assert.equal(memory.history.length, 0);
  assert.equal(wattson.status().installed.modelId, 'qwen3-1.7b');
});

test('memória/IDB pendurado não segura a resposta do modo básico', async () => {
  const hang = () => new Promise(() => {});
  const wattson = new WattsonAI({
    enabled: true,
    getState: () => ({}),
    answerFn: () => 'resposta das regras',
    engines: { regras: new RulesEngine(() => 'resposta das regras') },
    memory: {
      appendHistory: hang, listHistory: hang, clearMemory: hang,
      getPref: hang, setPref: hang, getMeta: hang, setMeta: hang,
      deleteMeta: hang, memoryStats: hang,
    },
  });
  const t0 = Date.now();
  const reply = await wattson.chat('Eaee'); // sem init prévia, IDB travado
  assert.equal(reply.mode, 'regras');
  assert.equal(reply.content, 'resposta das regras');
  assert.ok(Date.now() - t0 < 4000, `demorou ${Date.now() - t0}ms`);
  const info = await wattson.memoryInfo();
  assert.equal(info.available, false); // prazo estourado, sem travar
});

/* --- Botão de um clique: "Aprimorar a IA para o seu dispositivo" --- */

function fakeDownloadEngine() {
  return {
    name: 'webllm',
    downloads: [],
    deleted: [],
    async load() {},
    async unload() {},
    interrupt() {},
    capabilities() { return { engine: 'webllm', implemented: true }; },
    async isInstalled() { return false; },
    async download(model, { onProgress } = {}) {
      this.downloads.push(model.id);
      onProgress?.({ progress: 0.5, text: 'baixando' });
      onProgress?.({ progress: 1, text: 'pronto' });
    },
    async deleteModel(model) { this.deleted.push(model.id); },
    async chat() { return { content: 'ok', toolCalls: [] }; },
  };
}

async function wattsonParaAprimorar({ installedId = null, hw = hardware, enabled = true, engine: engineOverride = null } = {}) {
  const memory = fakeMemory();
  if (installedId) {
    await memory.setMeta('installedModel', {
      modelId: installedId, engine: 'webllm', sizeMB: 400, installedAt: '2026-12-17',
    });
  }
  const engine = engineOverride ?? fakeDownloadEngine();
  const progress = [];
  // Sem confirm injetado de propósito: é o caminho de produção
  // (createWattson), onde o download já nasceu "cancelado" um dia.
  const wattson = new WattsonAI({
    enabled,
    getState: () => ({}),
    answerFn: () => 'resposta das regras',
    engines: {
      webllm: engine,
      ollama: fakeDownloadEngine(),
      regras: new RulesEngine(() => 'resposta das regras'),
    },
    memory,
    onProgress: (p) => progress.push(p),
  });
  await wattson.init();
  wattson.hardware = hw;
  return { wattson, memory, engine, progress };
}

test('improveForDevice: um clique baixa o melhor modelo do aparelho', async () => {
  const { wattson, engine, progress } = await wattsonParaAprimorar();
  const result = await wattson.improveForDevice();
  assert.equal(result.ok, true);
  assert.equal(result.best.model.id, 'qwen3-1.7b'); // celular forte: teto mobile
  assert.deepEqual(engine.downloads, ['qwen3-1.7b']);
  assert.equal(wattson.status().installed.modelId, 'qwen3-1.7b');
  assert.equal(wattson.status().basicMode, false);
  assert.ok(progress.some((p) => p.progress === 1)); // progresso chegou à UI
});

test('improveForDevice: já tendo o melhor, não baixa nada', async () => {
  const { wattson, engine } = await wattsonParaAprimorar({ installedId: 'qwen3-1.7b' });
  const result = await wattson.improveForDevice();
  assert.equal(result.ok, true);
  assert.equal(result.alreadyBest, true);
  assert.deepEqual(engine.downloads, []);
});

test('improveForDevice: modelo menor instalado é substituído com segurança', async () => {
  const { wattson, engine } = await wattsonParaAprimorar({ installedId: 'qwen3-0.6b' });
  const result = await wattson.improveForDevice();
  assert.equal(result.ok, true);
  assert.deepEqual(engine.downloads, ['qwen3-1.7b']);
  assert.deepEqual(engine.deleted, ['qwen3-0.6b']); // antigo só sai após validar
  assert.equal(wattson.status().installed.modelId, 'qwen3-1.7b');
});

test('improveForDevice: aparelho incompatível não força download', async () => {
  const { wattson, engine } = await wattsonParaAprimorar({
    hw: { webgpu: false, deviceMemoryGB: 8, isMobile: true, online: true },
  });
  const result = await wattson.improveForDevice();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'sem-modelo-compativel');
  assert.deepEqual(engine.downloads, []);
  assert.equal(wattson.status().basicMode, true);
});

test('improveForDevice: IA desligada não baixa nem pelo botão', async () => {
  const { wattson, engine } = await wattsonParaAprimorar({ enabled: false });
  await assert.rejects(() => wattson.improveForDevice(), /desligada/);
  assert.deepEqual(engine.downloads, []);
});

/* --- Cancelamento do download (bug do POCO) --- */

test('improveForDevice: cancelar na detecção não baixa nada', async () => {
  const { wattson, engine } = await wattsonParaAprimorar();
  wattson.hardware = null;
  wattson.ready = false;
  wattson.init = () => new Promise(() => {}); // detecção pendurada
  const controller = new AbortController();
  const pending = wattson.improveForDevice({ signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 20));
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(engine.downloads, []);
  assert.equal(wattson.status().installed, null);
  assert.equal(wattson.status().basicMode, true);
});

test('improveForDevice: cancelar download ignora conclusão tardia e retry instala', async () => {
  let release;
  let downloads = 0;
  const deleted = [];
  const engine = {
    name: 'webllm',
    downloads: [],
    deleted,
    async load() {},
    async unload() {},
    interrupt() {},
    capabilities() { return { engine: 'webllm', implemented: true }; },
    async isInstalled() { return false; },
    async download(model) {
      downloads += 1;
      this.downloads.push(model.id);
      /* Ignora o signal: fundo que termina depois do cancelamento. */
      if (downloads === 1) await new Promise((resolve) => { release = resolve; });
    },
    async deleteModel(model) { deleted.push(model.id); },
    async chat() { return { content: 'ok', toolCalls: [] }; },
  };
  const { wattson } = await wattsonParaAprimorar({ engine });
  const controller = new AbortController();
  const first = wattson.improveForDevice({ signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 20));
  controller.abort();
  const retry = wattson.improveForDevice();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(downloads, 1); // retry em fila, sem paralelo com o fundo
  release();
  await assert.rejects(first, { name: 'AbortError' });
  const result = await retry;
  assert.equal(result.ok, true);
  assert.deepEqual(engine.downloads, ['qwen3-1.7b', 'qwen3-1.7b']);
  assert.deepEqual(deleted, ['qwen3-1.7b']); // parcial do cancelado limpo
  assert.equal(wattson.status().installed.modelId, 'qwen3-1.7b');
  assert.equal(wattson.status().installing, false);
});

test('durante o download, conversa responde pelas regras sem disputar o motor', async () => {
  let release;
  const engine = {
    name: 'webllm',
    downloads: [],
    deleted: [],
    async load() {},
    async unload() {},
    interrupt() {},
    capabilities() { return { engine: 'webllm', implemented: true }; },
    async isInstalled() { return false; },
    async download(model) {
      this.downloads.push(model.id);
      await new Promise((resolve) => { release = resolve; });
    },
    async deleteModel(model) { this.deleted.push(model.id); },
    async chat() { return { content: 'ok', toolCalls: [] }; },
  };
  const { wattson } = await wattsonParaAprimorar({ installedId: 'qwen3-0.6b', engine });
  const controller = new AbortController();
  const pending = wattson.improveForDevice({ signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(wattson.status().installing, true);
  const reply = await wattson.chat('oi');
  assert.equal(reply.mode, 'regras');
  controller.abort();
  release();
  await assert.rejects(pending, { name: 'AbortError' });
  /* Substituição cancelada: modelo antigo continua o instalado. */
  assert.equal(wattson.status().installed.modelId, 'qwen3-0.6b');
  assert.deepEqual(engine.deleted, ['qwen3-1.7b']);
});
