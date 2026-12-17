/**
 * tests/ai-router.test.js — task_classifier, model_registry e ai_router.
 * Roda com: node --test tests/  (sem dependência externa, sem modelo)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { classifyTask } from '../src/ai/router/task_classifier.js';
import { MODELS, getModel } from '../src/ai/router/model_registry.js';
import { routeTask } from '../src/ai/router/ai_router.js';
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

test('model_registry tem as 5 faixas Qwen3 aprovadas', () => {
  assert.equal(MODELS.length, 5);
  assert.deepEqual(
    MODELS.map((m) => m.paramsB),
    [0.6, 1.7, 4, 8, 14],
  );
  for (const model of MODELS) {
    assert.equal(model.family, 'Qwen3');
    assert.ok(model.downloadMB > 0, `${model.id}: downloadMB`);
    assert.ok(model.ramMB > 0, `${model.id}: ramMB`);
    assert.ok(['webllm', 'ollama'].includes(model.engine));
    assert.equal(typeof model.toolCalling, 'boolean');
  }
  // Decisão aprovada: 1.7B web/celular, 4B desktop
  assert.equal(getModel('qwen3-1.7b').engine, 'webllm');
  assert.equal(getModel('qwen3-1.7b').tier, 'web-celular');
  assert.equal(getModel('qwen3-4b').tier, 'desktop');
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
  assert.equal(result.fallback.type, 'baixar-modelo');
  assert.equal(result.fallback.modelId, 'qwen3-1.7b');
  assert.equal(result.recommendedModel.id, 'qwen3-1.7b');
});

test('ai_router usa modelo menor instalado como fallback, mantendo a conversa', () => {
  const result = routeTask({
    text: 'analisa meu desempenho nos treinos',
    hardware: hardwareForte,
    installedModels: ['qwen3-1.7b'], // 4B ideal não instalado
  });
  assert.equal(result.model.id, 'qwen3-1.7b');
  assert.equal(result.status, 'fallback-modelo-instalado');
  assert.equal(result.fallback.preserveConversation, true);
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
  assert.equal(snapshot.webgpu, false);
  assert.equal(snapshot.tier, 'desconhecido');
  assert.equal(classifyHardware(hardwareForte), 'forte');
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
