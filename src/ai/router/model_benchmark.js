/**
 * src/ai/router/model_benchmark.js — Benchmark de modelo (compat).
 *
 * A implementação real mora em src/ai/benchmark/ (prompts reais do RITMO,
 * medição de load/TTFT/tokens-s, qualidade pt-BR, tool calling, segurança
 * via guard e suite sequencial com autorização de download). Este arquivo
 * mantém a superfície antiga (BENCHMARK_METRICS/createBenchmarkPlan) e
 * re-exporta runBenchmark/runBenchmarkSuite p/ quem já importava daqui.
 *
 * Regras que continuam valendo: benchmark não executa ferramenta proposta
 * pelo modelo, não baixa nada sem autorização e não inventa número
 * (peakMemoryMB é null — navegador não mede).
 */
export { runBenchmark, runBenchmarkSuite, BENCHMARK_PROMPTS } from '../benchmark/index.js';

export const BENCHMARK_METRICS = Object.freeze([
  'timeToFirstTokenMs',
  'tokensPerSecond',
  'peakMemoryMB',
  'toolCallAccuracy',
  'loadTimeMs',
]);

/**
 * Plano de benchmark (o que é medido), sem executar nada.
 * @param {string} modelId
 */
export function createBenchmarkPlan(modelId) {
  return {
    modelId: modelId ?? null,
    metrics: [...BENCHMARK_METRICS],
    implemented: true,
    note: 'implementado em src/ai/benchmark/; executar exige motor real e autorização de download',
  };
}
