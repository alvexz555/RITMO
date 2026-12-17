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
