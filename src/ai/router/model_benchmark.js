/**
 * src/ai/router/model_benchmark.js — Interface de benchmark de modelo.
 *
 * Responsabilidade:
 *   Definir COMO um modelo será medido no aparelho do usuário numa etapa
 *   futura (tempo até o 1º token, tokens/s, memória, acerto de tool
 *   calling), para o router decidir com dado real e não com estimativa.
 *
 * O que NÃO faz (nesta etapa):
 *   Não roda modelo nenhum, não baixa nada e não inventa resultado:
 *   runBenchmark lança erro claro "não implementado nesta etapa".
 */

export const BENCHMARK_METRICS = Object.freeze([
  'timeToFirstTokenMs',
  'tokensPerSecond',
  'peakMemoryMB',
  'toolCallAccuracy',
  'loadTimeMs',
]);

/**
 * Plano de benchmark (o que seria medido), sem executar nada.
 * @param {string} modelId
 */
export function createBenchmarkPlan(modelId) {
  return {
    modelId: modelId ?? null,
    metrics: [...BENCHMARK_METRICS],
    implemented: false,
    note: 'interface apenas: nenhum modelo é executado nesta etapa',
  };
}

/**
 * Executaria o benchmark num motor real. Não implementado de propósito.
 * @throws {Error} sempre, nesta etapa
 */
export async function runBenchmark(_engine, _model) {
  throw new Error('model_benchmark.runBenchmark: não implementado nesta etapa (nenhum modelo é executado)');
}
