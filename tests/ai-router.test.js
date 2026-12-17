/**
 * tests/ai-router.test.js — task_classifier, model_registry, ai_router,
 * hardware_detector e planDowngrade.
 * Roda com: node --test tests/ai-router.test.js (sem modelo, sem rede)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { classifyTask } from '../src/ai/router/task_classifier.js';
import {
  MODELS,
  getModel,
  compatibleModels,
  isModelCompatible,
} from '../src/ai/router/model_registry.js';
import { routeTask, bestModelForDevice } from '../src/ai/router/ai_router.js';
import { detectHardware, classifyHardware } from '../src/ai/router/hardware_detector.js';
import { planDowngrade } from '../src/ai/router/fallback_manager.js';

test('task_classifier classifica exemplos pt-BR', () => {
  assert.equal(classifyTask('oi, tudo bem?').type, 'conversa');
  assert.equal(classifyTask('quais missões eu tenho hoje?').type, 'consulta');
  assert.equal(classifyTask('quanto de XP eu tenho?').type, 'consulta');
  assert.equal(classifyTask('cria uma missão de estudar inglês').type, 'acao');
  assert.equal(classifyTask('conclui a missão de leitura').type, 'acao');
  assert.equal(classifyTask('registra um treino de musculação de 60 minutos').type, 'acao');
  assert.equal(classifyTask('analisa meu desempenho nos treinos').type, 'analise');
  assert.equal(classifyTask('por que meu XP caiu essa semana?').type, 'analise');
  assert.equal(classifyTask('monta um plano de treino para a semana').type, 'planejamento');
  assert.equal(classifyTask('planeja minha rotina de estudos').type, 'planejamento');
  assert.equal(classifyTask('').type, 'conversa');
});

test('model_registry tem as 6 faixas Qwen3 com ids dos motores', () => {
  assert.equal(MODELS.length, 6);
  assert.deepEqual(
    MODELS.map((m) => m.paramsB),
    [0.6, 1.7, 4, 8, 14, 30],
  );
  assert.deepEqual(
    MODELS.map((m) => m.downloadMB),
    [400, 1100, 2500, 5200, 9300, 19000],
  );
  assert.deepEqual(
    MODELS.map((m) => m.webllmId),
    [
      'Qwen3-0.6B-q4f16_1-MLC',
      'Qwen3-1.7B-q4f16_1-MLC',
      'Qwen3-4B-q4f16_1-MLC',
      'Qwen3-8B-q4f16_1-MLC',
      null,
      null,
    ],
  );
  assert.deepEqual(
    MODELS.map((m) => m.ollamaTag),
    ['qwen3:0.6b', 'qwen3:1.7b', 'qwen3:4b', 'qwen3:8b', 'qwen3:14b', 'qwen3:30b'],
  );
  for (const model of MODELS) {
    assert.equal(model.family, 'Qwen3');
    assert.ok(model.ramMB > 0, `${model.id}: ramMB`);
    assert.ok(['webllm', 'ollama'].includes(model.engine));
    assert.equal(typeof model.toolCalling, 'boolean');
  }
  // Decisão aprovada: 1.7B web/celular, 4B desktop, 30B-A3B opcional
  assert.equal(getModel('qwen3-1.7b').engine, 'webllm');
  assert.equal(getModel('qwen3-1.7b').tier, 'web-celular');
  assert.equal(getModel('qwen3-4b').tier, 'desktop');
  const moe = getModel('qwen3-30b-a3b');
  assert.equal(moe.activeParamsB, 3);
  assert.equal(moe.ramMB, 20480);
  assert.deepEqual(moe.engines, ['ollama']);
  assert.equal(moe.tagUnvalidated, true);
  assert.equal(moe.tier, 'opcional');
});

test('compatibleModels filtra RAM, WebGPU, mobile e Ollama', () => {
  const ids = (hardware) => compatibleModels(hardware).map((m) => m.id);

  // Celular com WebGPU e 4 GB: 75% da RAM só deixa 0.6B/1.7B (só webllm)
  assert.deepEqual(ids({ isMobile: true, webgpu: true, deviceMemoryGB: 4 }), [
    'qwen3-0.6b',
    'qwen3-1.7b',
  ]);
  // Celular sem WebGPU: nenhum modelo (mobile não tem Ollama)
  assert.deepEqual(ids({ isMobile: true, webgpu: false, deviceMemoryGB: 8 }), []);
  // Desktop sem WebGPU, com Ollama e RAM de sobra: todos via Ollama
  assert.equal(
    ids({ webgpu: false, ollamaAvailable: true, deviceMemoryGB: 32 }).length,
    6,
  );
  // Desktop com WebGPU e Ollama confirmado ausente: só builds WebLLM
  assert.deepEqual(ids({ webgpu: true, ollamaAvailable: false, deviceMemoryGB: 32 }), [
    'qwen3-0.6b',
    'qwen3-1.7b',
    'qwen3-4b',
    'qwen3-8b',
  ]);
  // Desconhecido não exclui: sem RAM/WebGPU conhecidos, tudo é compatível
  assert.equal(ids({}).length, 6);
  assert.equal(
    isModelCompatible(getModel('qwen3-14b'), { isMobile: true, webgpu: true }),
    false,
  );
});

const hardwareForte = { webgpu: true, deviceMemoryGB: 8, hardwareConcurrency: 8 };
const instalados = ['qwen3-1.7b', 'qwen3-4b'];

test('ai_router escolhe modelo leve para consulta e maior para análise', () => {
  const consulta = routeTask({
    text: 'quais missões eu tenho hoje?',
    hardware: hardwareForte,
    installedModels: instalados,
  });
  assert.equal(consulta.taskType, 'consulta');
  assert.equal(consulta.model.id, 'qwen3-1.7b');
  assert.equal(consulta.status, 'pronto');
  assert.equal(consulta.level, 1);
  assert.equal(consulta.mode, 'modelo');
  assert.deepEqual(consulta.compatibleModels, [
    'qwen3-0.6b',
    'qwen3-1.7b',
    'qwen3-4b',
  ]);

  const analise = routeTask({
    text: 'analisa meu desempenho nos treinos',
    hardware: hardwareForte,
    installedModels: instalados,
  });
  assert.equal(analise.taskType, 'analise');
  assert.equal(analise.model.id, 'qwen3-4b');
  assert.ok(analise.model.paramsB > consulta.model.paramsB);
});

test('ai_router sem modelo instalado devolve fallback explícito', () => {
  const result = routeTask({
    text: 'quais missões eu tenho hoje?',
    hardware: hardwareForte,
    installedModels: [],
  });
  assert.equal(result.model, null);
  assert.equal(result.status, 'sem-modelo-instalado');
  assert.equal(result.needsDownload, true);
  assert.equal(result.level, 2);
  assert.equal(result.mode, 'fallback');
  assert.equal(result.fallback.type, 'baixar-modelo');
  assert.equal(result.fallback.modelId, 'qwen3-1.7b');
  assert.equal(result.recommendedModel.id, 'qwen3-1.7b');
});

test('ai_router usa modelo menor instalado como fallback, mantendo a conversa', () => {
  const result = routeTask({
    text: 'analisa meu desempenho nos treinos',
    hardware: hardwareForte,
    installedModels: ['qwen3-0.6b', 'qwen3-1.7b'], // 4B ideal não instalado
  });
  assert.equal(result.model.id, 'qwen3-1.7b');
  assert.equal(result.status, 'fallback-modelo-instalado');
  assert.equal(result.level, 2);
  assert.equal(result.mode, 'fallback');
  assert.equal(result.fallback.preserveConversation, true);
});

test('ai_router regra um-modelo: único instalado atende tarefa complexa', () => {
  const result = routeTask({
    text: 'analisa meu desempenho nos treinos',
    hardware: hardwareForte,
    installedModels: ['qwen3-1.7b'],
  });
  assert.equal(result.model.id, 'qwen3-1.7b');
  assert.equal(result.status, 'pronto');
  assert.equal(result.level, 1);
  assert.equal(result.mode, 'modelo');
  assert.equal(result.needsDownload, false);
  assert.equal(result.fallback, null);
  assert.equal(result.recommendedModel.id, 'qwen3-1.7b');
  assert.match(result.reason, /único modelo instalado/);
  assert.match(result.reason, /qualidade pode ser menor/);
});

test('ai_router manual compatível vence; incompatível é ignorado e explicado', () => {
  const manual = routeTask({
    text: 'quais missões eu tenho hoje?', // automático seria o 1.7B
    hardware: hardwareForte,
    installedModels: instalados,
    manualModelId: 'qwen3-4b',
  });
  assert.equal(manual.model.id, 'qwen3-4b');
  assert.equal(manual.status, 'pronto');
  assert.match(manual.reason, /modelo manual qwen3-4b/);

  const incompativel = routeTask({
    text: 'quais missões eu tenho hoje?',
    hardware: hardwareForte, // 14B não cabe na RAM
    installedModels: ['qwen3-1.7b'],
    manualModelId: 'qwen3-14b',
  });
  assert.equal(incompativel.model.id, 'qwen3-1.7b');
  assert.match(incompativel.reason, /incompatível com este aparelho: ignorado/);
});

test('ai_router cai para regras sem download possível (offline/sem compatível)', () => {
  const offline = routeTask({
    text: 'quais missões eu tenho hoje?',
    hardware: hardwareForte,
    installedModels: [],
    online: false,
  });
  assert.equal(offline.model, null);
  assert.equal(offline.engine, 'regras');
  assert.equal(offline.level, 3);
  assert.equal(offline.mode, 'regras');
  assert.equal(offline.needsDownload, false);
  assert.equal(offline.fallback.type, 'regras');
  assert.equal(offline.recommendedModel.id, 'qwen3-1.7b');

  const semCompativel = routeTask({
    text: 'oi',
    hardware: { webgpu: false, ollamaAvailable: false, deviceMemoryGB: 8 },
    installedModels: [],
  });
  assert.equal(semCompativel.level, 3);
  assert.equal(semCompativel.mode, 'regras');
  assert.equal(semCompativel.recommendedModel, null);
  assert.deepEqual(semCompativel.compatibleModels, []);
});

test('ai_router modelo medido lento recomenda menor, mas usa o instalado', () => {
  const result = routeTask({
    text: 'analisa meu desempenho nos treinos',
    hardware: hardwareForte,
    installedModels: instalados,
    measuredPerformance: { 'qwen3-4b': { tokensPerSecond: 2 } },
  });
  assert.equal(result.model.id, 'qwen3-4b');
  assert.equal(result.status, 'pronto');
  assert.equal(result.needsDownload, false);
  assert.equal(result.recommendedModel.id, 'qwen3-1.7b');
  assert.equal(result.performance.slow, true);
  assert.match(result.reason, /2 tok\/s/);
});

test('ai_router em hardware fraco cai para o modelo leve', () => {
  const result = routeTask({
    text: 'analisa meu desempenho',
    hardware: { webgpu: true, deviceMemoryGB: 2, hardwareConcurrency: 4 },
    installedModels: ['qwen3-0.6b', 'qwen3-1.7b', 'qwen3-4b'],
  });
  assert.equal(result.model.id, 'qwen3-0.6b');
});

test('hardware_detector não quebra sem navigator (ambiente Node)', async () => {
  const snapshot = await detectHardware({});
  assert.equal(snapshot.webgpu, null); // desconhecido, não inventado
  assert.equal(snapshot.ollamaAvailable, null); // não sondado
  assert.equal(snapshot.online, null);
  assert.equal(snapshot.tier, 'desconhecido');
  assert.equal(classifyHardware(hardwareForte), 'forte');
});

test('hardware_detector lê navigator fake e só sonda Ollama se pedido', async () => {
  const env = {
    navigator: {
      gpu: {},
      deviceMemory: 8,
      hardwareConcurrency: 8,
      userAgent: 'Mozilla/5.0 (Linux; Android 14) Mobile',
      userAgentData: { platform: 'Android', mobile: true },
      onLine: false,
      storage: {
        estimate: async () => ({
          quota: 10 * 1024 * 1024 * 1024,
          usage: 2 * 1024 * 1024 * 1024,
        }),
        persisted: async () => true,
      },
      getBattery: async () => ({ level: 0.5, charging: true }),
    },
    matchMedia: () => ({ matches: true }),
  };

  const semSonda = await detectHardware(env);
  assert.equal(semSonda.webgpu, true);
  assert.equal(semSonda.deviceMemoryGB, 8);
  assert.equal(semSonda.platform, 'Android');
  assert.equal(semSonda.isMobile, true);
  assert.equal(semSonda.isPWA, true);
  assert.equal(semSonda.online, false);
  assert.equal(semSonda.storageAvailableMB, 8192);
  assert.equal(semSonda.storageUsageMB, 2048);
  assert.equal(semSonda.storagePersisted, true);
  assert.deepEqual(semSonda.battery, { level: 0.5, charging: true });
  assert.equal(semSonda.ollamaAvailable, null);

  const urls = [];
  const comSonda = await detectHardware(env, {
    checkOllama: true,
    fetchFn: async (url) => {
      urls.push(url);
      return { ok: true };
    },
  });
  assert.equal(comSonda.ollamaAvailable, true);
  assert.deepEqual(urls, ['http://localhost:11434/api/tags']);

  const ollamaFora = await detectHardware(env, {
    checkOllama: true,
    fetchFn: async () => {
      throw new Error('connection refused');
    },
  });
  assert.equal(ollamaFora.ollamaAvailable, false);
});

test('fallback_manager planeja downgrade preservando a conversa', () => {
  const plan = planDowngrade({
    currentModelId: 'qwen3-4b',
    reason: 'memoria',
    installedModels: ['qwen3-1.7b'],
  });
  assert.equal(plan.from, 'qwen3-4b');
  assert.equal(plan.to, 'qwen3-1.7b');
  assert.equal(plan.preserveConversation, true);
});

test('hardware_detector não pendura com sondas travadas', async () => {
  const hang = () => new Promise(() => {});
  const env = {
    navigator: {
      gpu: {}, deviceMemory: 8, hardwareConcurrency: 8,
      userAgent: 'Mozilla/5.0 (Linux; Android 14) Mobile',
      onLine: true,
      storage: { estimate: hang, persisted: hang },
      getBattery: hang,
    },
  };
  const t0 = Date.now();
  const snapshot = await detectHardware(env, { checkOllama: true, fetchFn: hang });
  assert.ok(Date.now() - t0 < 3000, `demorou ${Date.now() - t0}ms`);
  assert.equal(snapshot.storageAvailableMB, null); // desconhecido, não inventado
  assert.equal(snapshot.battery, null);
  assert.equal(snapshot.ollamaAvailable, false);
});

test('bestModelForDevice: celular forte pega 1.7B via WebLLM (teto mobile)', () => {
  const best = bestModelForDevice({
    webgpu: true, deviceMemoryGB: 8, isMobile: true, online: true,
  });
  assert.equal(best.model.id, 'qwen3-1.7b');
  assert.equal(best.engine, 'webllm');
});

test('bestModelForDevice: aparelho fraco pega 0.6B', () => {
  const best = bestModelForDevice({
    webgpu: true, deviceMemoryGB: 2, isMobile: true, online: true,
  });
  assert.equal(best.model.id, 'qwen3-0.6b');
  assert.equal(best.engine, 'webllm');
});

test('bestModelForDevice: desktop com Ollama pega 4B via Ollama; sem Ollama, WebLLM', () => {
  const comOllama = bestModelForDevice({
    webgpu: true, deviceMemoryGB: 8, isMobile: false,
    ollamaAvailable: true, online: true,
  });
  assert.equal(comOllama.model.id, 'qwen3-4b');
  assert.equal(comOllama.engine, 'ollama');
  const semOllama = bestModelForDevice({
    webgpu: true, deviceMemoryGB: 8, isMobile: false,
    ollamaAvailable: false, online: true,
  });
  assert.equal(semOllama.model.id, 'qwen3-4b');
  assert.equal(semOllama.engine, 'webllm');
});

test('bestModelForDevice: sem WebGPU e sem Ollama = nenhum compatível', () => {
  const desktop = bestModelForDevice({
    webgpu: false, deviceMemoryGB: 8, isMobile: false,
    ollamaAvailable: false, online: true,
  });
  assert.equal(desktop.model, null);
  const celular = bestModelForDevice({
    webgpu: false, deviceMemoryGB: 8, isMobile: true, online: true,
  });
  assert.equal(celular.model, null);
});

test('bestModelForDevice: faixa opcional (8B+) nunca entra no automático', () => {
  const best = bestModelForDevice({
    webgpu: true, deviceMemoryGB: 32, isMobile: false,
    ollamaAvailable: true, online: true,
  });
  assert.equal(best.model.id, 'qwen3-4b');
  assert.ok(!best.compatibleModels.includes('qwen3-8b'));
});
