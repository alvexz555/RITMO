/**
 * src/ai/router/model_registry.js — Catálogo de modelos Qwen3 do RITMO.
 *
 * Responsabilidade:
 *   Declarar as 5 faixas aprovadas (0.6B/1.7B/4B/8B/14B) com tamanho de
 *   download estimado, RAM estimada, motor e suporte a tool calling,
 *   para o router escolher sem chutar números soltos pelo código.
 *
 * Decisão aprovada:
 *   1.7B = web/celular (WebLLM), 4B = desktop, 8B/14B = opcionais,
 *   0.6B = fallback leve para aparelho fraco. Tudo gratuito/local.
 *
 * O que NÃO faz:
 *   Não baixa modelo, não verifica se está instalado e não garante os
 *   números: downloadMB/ramMB são ESTIMATIVAS de planejamento (quantização
 *   muda o tamanho real) — confirmar na etapa de implementação.
 */

export const MODELS = Object.freeze([
  {
    id: 'qwen3-0.6b',
    name: 'Qwen3 0.6B',
    family: 'Qwen3',
    paramsB: 0.6,
    downloadMB: 400,
    ramMB: 1024,
    engine: 'webllm',
    engines: ['webllm', 'ollama'],
    toolCalling: false, // pequeno demais p/ tool calling confiável
    tier: 'fallback-leve',
    recommendedFor: ['conversa', 'consulta'],
  },
  {
    id: 'qwen3-1.7b',
    name: 'Qwen3 1.7B',
    family: 'Qwen3',
    paramsB: 1.7,
    downloadMB: 1100,
    ramMB: 2048,
    engine: 'webllm',
    engines: ['webllm', 'ollama'],
    toolCalling: true,
    tier: 'web-celular',
    recommendedFor: ['conversa', 'consulta', 'acao'],
  },
  {
    id: 'qwen3-4b',
    name: 'Qwen3 4B',
    family: 'Qwen3',
    paramsB: 4,
    downloadMB: 2500,
    ramMB: 4096,
    engine: 'webllm',
    engines: ['webllm', 'ollama'],
    toolCalling: true,
    tier: 'desktop',
    recommendedFor: ['acao', 'analise', 'planejamento'],
  },
  {
    id: 'qwen3-8b',
    name: 'Qwen3 8B',
    family: 'Qwen3',
    paramsB: 8,
    downloadMB: 5000,
    ramMB: 8192,
    engine: 'ollama',
    engines: ['ollama', 'webllm'],
    toolCalling: true,
    tier: 'opcional',
    recommendedFor: ['analise', 'planejamento'],
  },
  {
    id: 'qwen3-14b',
    name: 'Qwen3 14B',
    family: 'Qwen3',
    paramsB: 14,
    downloadMB: 9000,
    ramMB: 16384,
    engine: 'ollama',
    engines: ['ollama'],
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
