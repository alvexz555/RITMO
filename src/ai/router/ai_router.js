/**
 * src/ai/router/ai_router.js — AI Router: escolhe modelo/motor por tarefa.
 *
 * Responsabilidade:
 *   Juntar classificação da tarefa + hardware + modelos instalados e
 *   recomendar o modelo certo: leve (1.7B) para conversa/consulta/ação,
 *   maior (4B+) para análise/planejamento, respeitando RAM/WebGPU e
 *   caindo para um menor instalado quando o ideal não estiver no aparelho.
 *
 * O que NÃO faz:
 *   Não baixa nem carrega modelo, não chama o engine, não executa tarefa
 *   e não liga a IA (AI_ENABLED continua false). Só recomenda — e quando
 *   não há modelo instalado, diz isso explicitamente em vez de fingir.
 */
import { MODELS, getModel } from './model_registry.js';
import { classifyTask } from './task_classifier.js';
import { normalizeHardware, classifyHardware } from './hardware_detector.js';

/** Tamanho desejado (paramsB) por tipo de tarefa, antes dos limites. */
const DESIRED_PARAMS = {
  conversa: 1.7,
  consulta: 1.7,
  acao: 1.7,
  analise: 4,
  planejamento: 4,
};

function ramLimitMB(hardware) {
  // deviceMemory é teto aproximado (e limitado) do aparelho; orçar 75%
  // dele para o modelo deixa folga para o app e o SO sem inviabilizar o 4B.
  if (hardware.deviceMemoryGB == null) return null;
  return Math.floor(hardware.deviceMemoryGB * 1024 * 0.75);
}

function fitsHardware(model, hardware) {
  const limit = ramLimitMB(hardware);
  if (limit != null && model.ramMB > limit) return false;
  if (model.engine === 'webllm' && hardware.webgpu === false && hardware.deviceMemoryGB != null) {
    // Sem WebGPU o WebLLM não é caminho; Ollama continua possível no desktop.
    return model.engines.includes('ollama');
  }
  return true;
}

function pickEngine(model, hardware, preferEngine) {
  if (preferEngine && model.engines.includes(preferEngine)) return preferEngine;
  if (!hardware.webgpu && model.engines.includes('ollama') && hardware.deviceMemoryGB != null) {
    return 'ollama';
  }
  return model.engine;
}

/**
 * Roteia uma tarefa para um modelo.
 *
 * @param {object} input
 * @param {string} [input.text] texto do usuário (classificado aqui)
 * @param {string} [input.type] tipo já classificado (vence o texto)
 * @param {object} [input.hardware] retrato de hardware (real ou fake)
 * @param {string[]|undefined} [input.installedModels]
 *   ids instalados; undefined = inventário desconhecido, [] = nenhum instalado
 * @param {string} [input.preferEngine] 'webllm' | 'ollama'
 * @returns {{taskType: string, model: object|null, recommendedModel: object,
 *            engine: string|null, status: string, needsDownload: boolean,
 *            fallback: object|null, reason: string}}
 */
export function routeTask(input = {}) {
  const taskType = input.type ?? classifyTask(input.text ?? '').type;
  const hardware = normalizeHardware(input.hardware ?? {});
  const tier = classifyHardware(hardware);

  let desired = DESIRED_PARAMS[taskType] ?? 1.7;
  if (tier === 'fraco') desired = Math.min(desired, 0.6);
  if (tier === 'forte' && (taskType === 'analise' || taskType === 'planejamento')) {
    desired = Math.max(desired, 4); // 8B/14B seguem opcionais, nunca padrão
  }

  const fitting = MODELS.filter((model) => fitsHardware(model, hardware));
  const pool = fitting.length ? fitting : [MODELS[0]];
  const recommended =
    [...pool].reverse().find((model) => model.paramsB <= desired) ?? pool[0];

  const base = {
    taskType,
    recommendedModel: recommended,
    reason: `tarefa "${taskType}" em hardware "${tier}" -> ${recommended.id}`,
  };

  // Inventário desconhecido: só recomenda, sem afirmar instalação.
  if (input.installedModels === undefined) {
    return {
      ...base,
      model: recommended,
      engine: pickEngine(recommended, hardware, input.preferEngine),
      status: 'recomendado',
      needsDownload: false,
      fallback: null,
    };
  }

  const installed = (input.installedModels ?? [])
    .map((id) => getModel(id))
    .filter(Boolean);

  if (installed.length === 0) {
    return {
      ...base,
      model: null,
      engine: null,
      status: 'sem-modelo-instalado',
      needsDownload: true,
      fallback: {
        type: 'baixar-modelo',
        modelId: recommended.id,
        downloadMB: recommended.downloadMB,
        preserveConversation: true,
        message: `Nenhum modelo instalado. Baixar ${recommended.name} (~${recommended.downloadMB} MB) para usar a IA local.`,
      },
      reason: `${base.reason}; nenhum modelo instalado no aparelho`,
    };
  }

  const installedIds = new Set(installed.map((model) => model.id));
  if (installedIds.has(recommended.id)) {
    return {
      ...base,
      model: recommended,
      engine: pickEngine(recommended, hardware, input.preferEngine),
      status: 'pronto',
      needsDownload: false,
      fallback: null,
    };
  }

  // Ideal não instalado: usa o maior instalado que não passe do desejado;
  // se só houver maior, usa o menor instalado (nunca trava a conversa).
  const atOrBelow = installed
    .filter((model) => model.paramsB <= desired)
    .sort((a, b) => b.paramsB - a.paramsB);
  const chosen = atOrBelow[0] ?? [...installed].sort((a, b) => a.paramsB - b.paramsB)[0];

  return {
    ...base,
    model: chosen,
    engine: pickEngine(chosen, hardware, input.preferEngine),
    status: 'fallback-modelo-instalado',
    needsDownload: false,
    fallback: {
      type: 'modelo-menor-instalado',
      modelId: chosen.id,
      idealModelId: recommended.id,
      preserveConversation: true,
      message: `${recommended.name} não está instalado; usando ${chosen.name} e mantendo a conversa.`,
    },
    reason: `${base.reason}; ${recommended.id} não instalado, fallback para ${chosen.id}`,
  };
}

/** Alias curto de routeTask. */
export const chooseModel = routeTask;
