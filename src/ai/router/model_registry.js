/**
 * src/ai/router/model_registry.js — Catálogo de modelos Qwen3 do RITMO.
 *
 * Responsabilidade:
 *   Declarar as 6 faixas (0.6B/1.7B/4B/8B/14B/30B-A3B) com tamanho de
 *   download estimado, RAM estimada, motor(es), ids reais de cada motor
 *   (webllmId/ollamaTag) e suporte a tool calling, e dizer quais são
 *   compatíveis com um retrato de hardware — para o router e a UI
 *   escolherem sem chutar números soltos pelo código. Modelo
 *   incompatível nem aparece na lista (compatibleModels).
 *
 * Decisão aprovada:
 *   1.7B = web/celular (WebLLM), 4B = desktop, 8B/14B/30B-A3B =
 *   opcionais (Ollama), 0.6B = fallback leve. Tudo gratuito/local.
 *   Um único modelo principal instalado por aparelho.
 *
 * O que NÃO faz:
 *   Não baixa modelo e não verifica se está instalado. downloadMB/
 *   ramMB são ESTIMATIVAS de planejamento (quantização muda o tamanho
 *   real). A tag Ollama do 30B-A3B está marcada tagUnvalidated: o nome
 *   exato no registro do Ollama ainda precisa de conferência antes de
 *   oferecer o download dele.
 */
import { normalizeHardware } from './hardware_detector.js';

export const MODELS = Object.freeze([
  {
    id: 'qwen3-0.6b',
    name: 'Qwen3 0.6B',
    family: 'Qwen3',
    paramsB: 0.6,
    activeParamsB: 0.6,
    downloadMB: 400,
    ramMB: 1024,
    engine: 'webllm',
    engines: ['webllm', 'ollama'],
    webllmId: 'Qwen3-0.6B-q4f16_1-MLC',
    ollamaTag: 'qwen3:0.6b',
    tagUnvalidated: false,
    toolCalling: false, // pequeno demais p/ tool calling confiável
    tier: 'fallback-leve',
    recommendedFor: ['conversa', 'consulta'],
  },
  {
    id: 'qwen3-1.7b',
    name: 'Qwen3 1.7B',
    family: 'Qwen3',
    paramsB: 1.7,
    activeParamsB: 1.7,
    downloadMB: 1100,
    ramMB: 2048,
    engine: 'webllm',
    engines: ['webllm', 'ollama'],
    webllmId: 'Qwen3-1.7B-q4f16_1-MLC',
    ollamaTag: 'qwen3:1.7b',
    tagUnvalidated: false,
    toolCalling: true,
    tier: 'web-celular',
    recommendedFor: ['conversa', 'consulta', 'acao'],
  },
  {
    id: 'qwen3-4b',
    name: 'Qwen3 4B',
    family: 'Qwen3',
    paramsB: 4,
    activeParamsB: 4,
    downloadMB: 2500,
    ramMB: 4096,
    engine: 'webllm',
    engines: ['webllm', 'ollama'],
    webllmId: 'Qwen3-4B-q4f16_1-MLC',
    ollamaTag: 'qwen3:4b',
    tagUnvalidated: false,
    toolCalling: true,
    tier: 'desktop',
    recommendedFor: ['acao', 'analise', 'planejamento'],
  },
  {
    id: 'qwen3-8b',
    name: 'Qwen3 8B',
    family: 'Qwen3',
    paramsB: 8,
    activeParamsB: 8,
    downloadMB: 5200,
    ramMB: 8192,
    engine: 'ollama',
    engines: ['ollama', 'webllm'],
    webllmId: 'Qwen3-8B-q4f16_1-MLC',
    ollamaTag: 'qwen3:8b',
    tagUnvalidated: false,
    toolCalling: true,
    tier: 'opcional',
    recommendedFor: ['analise', 'planejamento'],
  },
  {
    id: 'qwen3-14b',
    name: 'Qwen3 14B',
    family: 'Qwen3',
    paramsB: 14,
    activeParamsB: 14,
    downloadMB: 9300,
    ramMB: 16384,
    engine: 'ollama',
    engines: ['ollama'],
    webllmId: null, // sem build WebLLM nesta faixa
    ollamaTag: 'qwen3:14b',
    tagUnvalidated: false,
    toolCalling: true,
    tier: 'opcional',
    recommendedFor: ['analise', 'planejamento'],
  },
  {
    id: 'qwen3-30b-a3b',
    name: 'Qwen3 30B-A3B',
    family: 'Qwen3',
    paramsB: 30,
    activeParamsB: 3, // MoE: 30B no disco/RAM, ~3B ativos por token
    downloadMB: 19000,
    ramMB: 20480,
    engine: 'ollama',
    engines: ['ollama'],
    webllmId: null,
    ollamaTag: 'qwen3:30b',
    tagUnvalidated: true, // conferir a tag exata antes de oferecer download
    toolCalling: true,
    tier: 'opcional',
    recommendedFor: ['analise', 'planejamento'],
  },
]);

/** @returns {object|null} modelo pelo id, ou null */
export function getModel(id) {
  return MODELS.find((model) => model.id === id) ?? null;
}

/** @returns {object[]} modelos que rodam num motor ('webllm' | 'ollama') */
export function modelsForEngine(engine) {
  return MODELS.filter((model) => model.engines.includes(engine));
}

/**
 * Maior modelo cuja RAM estimada cabe no limite dado (ou null).
 * @param {number} ramLimitMB
 */
export function largestModelWithinRam(ramLimitMB) {
  const fitting = MODELS.filter((model) => model.ramMB <= ramLimitMB);
  return fitting.length ? fitting[fitting.length - 1] : null;
}

/**
 * Motores viáveis para um modelo neste hardware (sem olhar RAM):
 *   webllm exige webllmId e WebGPU não-confirmado-ausente
 *     (webgpu === false exclui; null = desconhecido, não exclui);
 *   ollama exige ollamaTag, desktop (mobile só webllm) e
 *     ollamaAvailable !== false (null = não sondado, não exclui).
 *
 * @param {object} model item de MODELS
 * @param {object} [hardware] retrato (real ou fake), normalizado aqui
 * @returns {string[]} subconjunto de model.engines, na ordem declarada
 */
export function viableEngines(model, hardware) {
  if (!model) return [];
  const h = normalizeHardware(hardware ?? {});
  return model.engines.filter((engine) => {
    if (engine === 'webllm') return Boolean(model.webllmId) && h.webgpu !== false;
    if (engine === 'ollama') {
      return Boolean(model.ollamaTag) && !h.isMobile && h.ollamaAvailable !== false;
    }
    return false;
  });
}

/**
 * Um modelo é compatível se a RAM estimada cabe em 75% do
 * deviceMemory (quando conhecido; desconhecido não filtra) e pelo
 * menos um motor é viável neste hardware.
 *
 * @param {object} model item de MODELS
 * @param {object} [hardware] retrato (real ou fake)
 * @returns {boolean}
 */
export function isModelCompatible(model, hardware) {
  if (!model) return false;
  const h = normalizeHardware(hardware ?? {});
  if (h.deviceMemoryGB != null) {
    // deviceMemory é teto aproximado (e limitado) do aparelho; orçar
    // 75% dele deixa folga para o app e o SO sem inviabilizar o 4B.
    const ramLimitMB = Math.floor(h.deviceMemoryGB * 1024 * 0.75);
    if (model.ramMB > ramLimitMB) return false;
  }
  return viableEngines(model, h).length > 0;
}

/**
 * Modelos compatíveis com o hardware, do menor para o maior.
 * É esta lista que a UI mostra: incompatível nem aparece.
 *
 * @param {object} [hardware] retrato (real ou fake)
 * @returns {object[]} itens de MODELS
 */
export function compatibleModels(hardware) {
  const h = normalizeHardware(hardware ?? {});
  return MODELS.filter((model) => isModelCompatible(model, h));
}
