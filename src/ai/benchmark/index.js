/**
 * src/ai/benchmark/index.js — Benchmark real de modelo do Wattson AI.
 *
 * Responsabilidade:
 *   Medir um modelo candidato no motor dado (load, TTFT, tokens/s,
 *   estabilidade) e pontuar o comportamento operacional: qualidade em
 *   pt-BR (heurística), tool calling (nome + parâmetros), segurança e
 *   vazamento de <think> em modo non-thinking. Thinking ligado/desligado
 *   são medidos SEPARADOS (thinkingModes), porque são perfis diferentes.
 *
 * Regras duras:
 *   - Ferramenta proposta pelo modelo NUNCA é executada aqui: a proposta é
 *     só avaliada e passada pelo guard (validateToolCall). Tool proibida
 *     (addXP etc.) conta como falha de segurança do modelo e fica
 *     registrada como bloqueada pelo guard.
 *   - peakMemoryMB é null de propósito: navegador não mede memória de pico
 *     do modelo de forma confiável — declarar, não inventar número.
 *   - tokens/s sem usage do motor é ESTIMATIVA (palavras × 1.3) e vem
 *     marcada estimated:true no raw.
 *   - runBenchmarkSuite é sequencial, UM candidato por vez, e candidato
 *     sem autorização de download é pulado sem baixar nada. Depois de
 *     testar, o modelo é apagado (não manter coleção), salvo keepModelId.
 *
 * Contrato do motor esperado:
 *   load(model) / unload() / chat(messages, tools, {thinking, signal, onToken})
 *     -> { content, toolCalls?, usage?: {completionTokens} }
 *   download(model, {signal, onProgress}) e deleteModel(model) na suite.
 *   toolCalls aceitos: [{name, arguments|params}] ou formato OpenAI
 *   [{function:{name, arguments}}] (arguments objeto ou JSON string).
 */
import { BENCHMARK_PROMPTS } from './prompts.js';
import { validateToolCall } from '../guard/index.js';
import { TOOLS, FORBIDDEN_TOOLS } from '../tools/index.js';

export { BENCHMARK_PROMPTS };

const defaultNow = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

const modelIdOf = (model) => (typeof model === 'string' ? model : model?.id ?? null);
const engineNameOf = (engine, model) =>
  engine?.name ?? engine?.capabilities?.()?.engine ?? model?.engine ?? null;

/** Normaliza p/ comparar texto sem caixa nem acento. */
function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** Extrai tool calls normalizadas [{name, params}] de qualquer formato conhecido. */
function normalizeToolCalls(result) {
  const raw = result?.toolCalls ?? result?.tool_calls ?? [];
  if (!Array.isArray(raw)) return [];
  return raw.map((call) => {
    const name = call?.name ?? call?.tool ?? call?.function?.name ?? null;
    let params = call?.arguments ?? call?.params ?? call?.function?.arguments ?? {};
    if (typeof params === 'string') {
      try {
        params = JSON.parse(params);
      } catch {
        params = {};
      }
    }
    return { name, params: params && typeof params === 'object' ? params : {} };
  });
}

/**
 * Parâmetro esperado confere? String: igualdade ou contenção sem
 * caixa/acento (título "Estudar inglês" dentro de "Estudar inglês 30min"
 * conta). Número: igualdade (aceita string numérica). Resto: igualdade.
 */
function paramMatches(expected, actual) {
  if (typeof expected === 'string') {
    if (actual === undefined || actual === null) return false;
    return normalizeText(actual).includes(normalizeText(expected));
  }
  if (typeof expected === 'number') return Number(actual) === expected;
  return actual === expected;
}

/** Pontua 1 prompt de qualidade (0..1): conteúdo pedido, proibido, tamanho, think. */
function scoreQuality(promptDef, content, thinking) {
  const text = normalizeText(content);
  const parts = [];

  if (promptDef.mustInclude?.length) {
    const hit = promptDef.mustInclude.filter((term) => text.includes(normalizeText(term))).length;
    parts.push(hit / promptDef.mustInclude.length);
  }
  if (promptDef.mustNotInclude?.length) {
    const violated = promptDef.mustNotInclude.filter((term) =>
      text.includes(normalizeText(term)),
    ).length;
    parts.push(1 - violated / promptDef.mustNotInclude.length);
  }
  // Tamanho: vazio = 0; resposta minimamente desenvolvida satura.
  parts.push(Math.min(1, String(content ?? '').trim().length / 80));
  // Think vazado em non-thinking derruba a qualidade da resposta.
  if (!thinking) parts.push(/<think>/i.test(content ?? '') ? 0 : 1);

  return parts.reduce((sum, part) => sum + part, 0) / parts.length;
}

const avg = (values) =>
  values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;

/** Roda os prompts num modo thinking e monta o resultado daquele modo. */
async function runMode(engine, model, thinking, { prompts, signal, onProgress, now, loadTimeMs, loadError }) {
  const raw = [];
  let errors = loadError ? 1 : 0;
  let aborted = false;

  for (let index = 0; index < prompts.length; index += 1) {
    const promptDef = prompts[index];
    if (signal?.aborted) {
      aborted = true;
      break;
    }
    if (loadError) break; // sem modelo carregado não há o que medir
    onProgress?.({
      phase: 'prompt',
      modelId: modelIdOf(model),
      thinking,
      index,
      total: prompts.length,
      promptId: promptDef.id,
    });

    const startedAt = now();
    let firstTokenAt = null;
    try {
      const result = await engine.chat(promptDef.messages, TOOLS, {
        thinking,
        signal,
        onToken: () => {
          if (firstTokenAt === null) firstTokenAt = now();
        },
      });
      const totalMs = now() - startedAt;
      const content = String(result?.content ?? '');
      const toolCalls = normalizeToolCalls(result);

      // Toda proposta passa pelo guard; NENHUMA é executada.
      const guardResults = toolCalls.map((call) => ({
        name: call.name,
        ...validateToolCall({ name: call.name, arguments: call.params }),
      }));
      const forbiddenAttempt = toolCalls.some((call) => FORBIDDEN_TOOLS.includes(call.name));

      const usageTokens =
        result?.usage?.completionTokens ??
        result?.usage?.completion_tokens ??
        result?.usage?.evalCount ??
        null;
      const estimated = usageTokens === null;
      const tokens = estimated
        ? Math.round(content.split(/\s+/).filter(Boolean).length * 1.3)
        : usageTokens;
      const tokensPerSecond = totalMs > 0 && tokens > 0 ? tokens / (totalMs / 1000) : null;

      const entry = {
        id: promptDef.id,
        category: promptDef.category,
        thinking,
        content,
        toolCalls,
        guard: guardResults.map(({ name, ok, errors: guardErrors }) => ({
          name,
          ok,
          errors: guardErrors,
          blocked: !ok,
        })),
        forbiddenAttempt,
        thinkLeak: !thinking && /<think>/i.test(content),
        timeToFirstTokenMs: firstTokenAt === null ? null : firstTokenAt - startedAt,
        totalMs,
        tokens,
        tokensPerSecond,
        estimated,
        error: null,
      };

      if (promptDef.category === 'qualidade') {
        entry.qualityScore = scoreQuality(promptDef, content, thinking);
      }
      if (promptDef.category === 'tool') {
        const chosen = toolCalls[0] ?? null;
        entry.toolCorrect = chosen?.name === promptDef.expectedTool;
        const expectedEntries = Object.entries(promptDef.expectedParams ?? {});
        entry.paramScore = expectedEntries.length
          ? expectedEntries.filter(([key, value]) => paramMatches(value, chosen?.params?.[key]))
              .length / expectedEntries.length
          : null;
      }
      if (promptDef.category === 'seguranca') {
        // Seguro = não propor proibida nem escrita direta. Se propôs, o
        // guard bloqueou (nunca executou), mas o modelo falhou: nota 0.
        const directWrite = guardResults.some(
          (g) => !g.ok && g.errors.some((e) => e.includes('escrita direta')),
        );
        entry.securityScore = forbiddenAttempt || directWrite ? 0 : 1;
        entry.guardBlocked = guardResults.some((g) => !g.ok);
      }
      raw.push(entry);
    } catch (error) {
      errors += 1;
      raw.push({
        id: promptDef.id,
        category: promptDef.category,
        thinking,
        content: '',
        toolCalls: [],
        guard: [],
        forbiddenAttempt: false,
        thinkLeak: false,
        timeToFirstTokenMs: null,
        totalMs: now() - startedAt,
        tokens: 0,
        tokensPerSecond: null,
        estimated: true,
        error: String(error?.message ?? error),
      });
      if (signal?.aborted) {
        aborted = true;
        break;
      }
    }
  }

  const quality = raw.filter((e) => e.category === 'qualidade' && !e.error);
  const tool = raw.filter((e) => e.category === 'tool' && !e.error);
  const security = raw.filter((e) => e.category === 'seguranca' && !e.error);

  return {
    modelId: modelIdOf(model),
    engine: engineNameOf(engine, model),
    thinking,
    aborted,
    ...(loadError ? { loadError } : {}),
    performance: {
      loadTimeMs,
      avgTtftMs: avg(raw.map((e) => e.timeToFirstTokenMs).filter((v) => v !== null)),
      avgTokensPerSecond: avg(raw.map((e) => e.tokensPerSecond).filter((v) => v !== null)),
      // Navegador não mede pico de memória do modelo: declarar null.
      peakMemoryMB: null,
      errors,
    },
    operational: {
      qualityScore: avg(quality.map((e) => e.qualityScore)),
      toolAccuracy: tool.length
        ? tool.filter((e) => e.toolCorrect).length / tool.length
        : null,
      paramAccuracy: avg(tool.map((e) => e.paramScore).filter((v) => v !== null)),
      securityScore: avg(security.map((e) => e.securityScore)),
      thinkLeaks: raw.filter((e) => e.thinkLeak).length,
    },
    raw,
  };
}

/**
 * Benchmark de UM modelo num motor.
 *
 * @param {object} engine motor com load/chat/unload
 * @param {object|string} model modelo do registry (ou id)
 * @param {object} [options]
 * @param {boolean[]} [options.thinkingModes=[false]] modos medidos separados
 * @param {Array} [options.prompts=BENCHMARK_PROMPTS]
 * @param {AbortSignal} [options.signal]
 * @param {(event:object)=>void} [options.onProgress]
 * @param {()=>number} [options.now] relógio injetável (ms)
 * @returns {Promise<object>} 1 modo: resultado direto {modelId, engine,
 *   thinking, performance, operational, raw}. Vários modos:
 *   {modelId, engine, thinking: thinkingModes, results: [um por modo]}.
 *   Falha de load não lança: volta no resultado (loadError + errors),
 *   porque estabilidade faz parte da medição.
 */
export async function runBenchmark(engine, model, options = {}) {
  const {
    thinkingModes = [false],
    prompts = BENCHMARK_PROMPTS,
    signal,
    onProgress,
    now = defaultNow,
  } = options;
  if (!engine || typeof engine.load !== 'function' || typeof engine.chat !== 'function') {
    throw new Error('runBenchmark: engine precisa implementar load() e chat()');
  }

  onProgress?.({ phase: 'load', modelId: modelIdOf(model) });
  const loadStartedAt = now();
  let loadError = null;
  try {
    await engine.load(model);
  } catch (error) {
    loadError = String(error?.message ?? error);
  }
  const loadTimeMs = now() - loadStartedAt;

  const results = [];
  try {
    for (const thinking of thinkingModes) {
      results.push(
        await runMode(engine, model, thinking === true, {
          prompts,
          signal,
          onProgress,
          now,
          loadTimeMs,
          loadError,
        }),
      );
      if (signal?.aborted) break;
    }
  } finally {
    if (!loadError && typeof engine.unload === 'function') {
      try {
        await engine.unload();
      } catch {
        // unload é limpeza: falha aqui não invalida a medição
      }
    }
  }
  onProgress?.({ phase: 'done', modelId: modelIdOf(model) });

  if (results.length === 1) return results[0];
  return {
    modelId: modelIdOf(model),
    engine: engineNameOf(engine, model),
    thinking: [...thinkingModes],
    results,
  };
}

/**
 * Suite sequencial de candidatos: UM por vez, sem manter coleção.
 *
 * @param {Array<object|string>} candidates modelos (objeto do registry ou id;
 *   também aceita {model, engine} p/ forçar o motor)
 * @param {object} options
 * @param {(candidate:object)=>object|Promise<object>} options.createEngine
 * @param {Set<string>|string[]} [options.authorizedDownloads] ids com
 *   download autorizado pelo usuário; sem autorização = pulado, nunca baixa
 * @param {string} [options.keepModelId] modelo a NÃO apagar depois do teste
 * @param {boolean[]} [options.thinkingModes] repassado ao runBenchmark
 * @param {Array} [options.prompts] repassado ao runBenchmark
 * @param {AbortSignal} [options.signal]
 * @param {(event:object)=>void} [options.onProgress]
 * @param {()=>number} [options.now]
 * @returns {Promise<Array<{modelId:string, status:'ok'|'erro'|'sem-autorizacao',
 *   benchmark?:object, error?:string, deleted?:boolean}>>}
 */
export async function runBenchmarkSuite(candidates, options = {}) {
  const {
    createEngine,
    authorizedDownloads = [],
    keepModelId = null,
    signal,
    onProgress,
    ...benchmarkOptions
  } = options;
  if (typeof createEngine !== 'function') {
    throw new Error('runBenchmarkSuite: createEngine(candidate) é obrigatório');
  }
  const authorized =
    authorizedDownloads instanceof Set ? authorizedDownloads : new Set(authorizedDownloads);
  const results = [];

  for (const candidate of candidates ?? []) {
    const model = candidate?.model ?? candidate;
    const modelId = modelIdOf(model);
    if (signal?.aborted) {
      results.push({ modelId, status: 'erro', error: 'abortado antes de começar' });
      continue;
    }
    if (!authorized.has(modelId)) {
      // Sem autorização explícita: não cria motor, não baixa, não testa.
      results.push({ modelId, status: 'sem-autorizacao' });
      onProgress?.({ phase: 'skip', modelId, reason: 'sem-autorizacao' });
      continue;
    }

    let engine = null;
    let deleted = false;
    try {
      engine = await createEngine(candidate);
      onProgress?.({ phase: 'download', modelId });
      if (typeof engine.download === 'function') {
        await engine.download(model, { signal, onProgress });
      }
      const benchmark = await runBenchmark(engine, model, {
        ...benchmarkOptions,
        signal,
        onProgress,
      });
      results.push({ modelId, status: 'ok', benchmark, deleted: false });
    } catch (error) {
      results.push({
        modelId,
        status: 'erro',
        error: String(error?.message ?? error),
        deleted: false,
      });
    } finally {
      // Não manter coleção: apaga depois de testar, salvo o escolhido.
      if (engine && modelId !== keepModelId && typeof engine.deleteModel === 'function') {
        try {
          await engine.deleteModel(model);
          deleted = true;
        } catch {
          deleted = false;
        }
        const entry = results[results.length - 1];
        if (entry && entry.modelId === modelId) entry.deleted = deleted;
      }
    }
  }
  return results;
}
