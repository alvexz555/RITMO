/**
 * src/ai/router/ai_router.js — AI Router: escolhe modelo/motor por tarefa.
 *
 * Responsabilidade:
 *   Juntar classificação da tarefa + hardware + modelos instalados e
 *   recomendar o modelo certo: leve (1.7B) para conversa/consulta/ação,
 *   maior (4B+) para análise/planejamento, respeitando RAM/WebGPU/
 *   Ollama (compatibleModels) e caindo para um instalado quando o ideal
 *   não estiver no aparelho.
 *
 *   Níveis de fallback (level/mode):
 *     1 'modelo'   modelo principal instalado (ou recomendado)
 *     2 'fallback' outro modelo instalado, ou download a autorizar
 *     3 'regras'   nenhum compatível/instalado e sem download possível
 *                  (offline ou aparelho sem modelo compatível):
 *                  responde o modo básico por regras
 *
 *   Regra um-modelo: com exatamente 1 modelo instalado compatível, ele
 *   é usado para qualquer tarefa (status 'pronto'), sem sugerir baixar
 *   outro — a limitação, se houver, vai explicada no reason.
 *   manualModelId compatível vence a recomendação automática;
 *   incompatível/desconhecido é ignorado e explicado no reason.
 *   measuredPerformance lento (< 3 tok/s) recomenda um menor, mas usa
 *   o instalado: nunca força download.
 *
 * O que NÃO faz:
 *   Não baixa nem carrega modelo, não chama o engine e não executa
 *   tarefa. Só recomenda — e quando não há modelo, diz isso
 *   explicitamente em vez de fingir.
 */
import {
  getModel,
  compatibleModels,
  isModelCompatible,
  viableEngines,
} from './model_registry.js';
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

/** Abaixo disto, o modelo medido é lento demais p/ conversar bem. */
const SLOW_TOKENS_PER_SECOND = 3;

function pickEngine(model, hardware, preferEngine) {
  const viable = viableEngines(model, hardware);
  if (preferEngine && viable.includes(preferEngine)) return preferEngine;
  if (viable.includes(model.engine)) return model.engine;
  return viable[0] ?? model.engine;
}

/** Maior instalado que não passa do alvo; se só houver maior, o menor. */
function chooseInstalled(installed, targetParamsB) {
  const atOrBelow = installed
    .filter((model) => model.paramsB <= targetParamsB)
    .sort((a, b) => b.paramsB - a.paramsB);
  return atOrBelow[0] ?? [...installed].sort((a, b) => a.paramsB - b.paramsB)[0];
}

/**
 * Roteia uma tarefa para um modelo.
 *
 * @param {object} input
 * @param {string} [input.text] texto do usuário (classificado aqui)
 * @param {string} [input.type] tipo já classificado (vence o texto)
 * @param {object} [input.hardware] retrato de hardware (real ou fake)
 * @param {string[]|undefined} [input.installedModels]
 *   ids instalados; undefined = inventário desconhecido, [] = nenhum
 * @param {string} [input.preferEngine] 'webllm' | 'ollama'
 * @param {string|null} [input.manualModelId] escolha manual do usuário
 * @param {object} [input.measuredPerformance]
 *   {modelId: {tokensPerSecond}} medido no aparelho (benchmark)
 * @param {boolean|null} [input.online] sem rede, download é impossível
 * @returns {{taskType: string, model: object|null,
 *   recommendedModel: object|null, engine: string|null, status: string,
 *   needsDownload: boolean, fallback: object|null, reason: string,
 *   level: 1|2|3, mode: 'modelo'|'fallback'|'regras',
 *   compatibleModels: string[], performance: object|null}}
 *   status: 'pronto' | 'recomendado' | 'fallback-modelo-instalado' |
 *           'sem-modelo-instalado'
 */
export function routeTask(input = {}) {
  const taskType = input.type ?? classifyTask(input.text ?? '').type;
  const hardware = normalizeHardware(input.hardware ?? {});
  const tier = classifyHardware(hardware);
  const online =
    typeof input.online === 'boolean' ? input.online : hardware.online;
  const notes = [];

  let desired = DESIRED_PARAMS[taskType] ?? 1.7;
  if (tier === 'fraco') desired = Math.min(desired, 0.6);
  if (tier === 'forte' && (taskType === 'analise' || taskType === 'planejamento')) {
    desired = Math.max(desired, 4); // 8B+ seguem opcionais, nunca padrão
  }

  const compatible = compatibleModels(hardware);
  const ideal =
    [...compatible].reverse().find((model) => model.paramsB <= desired) ??
    compatible[0] ??
    null;

  // Escolha manual: vence se compatível; senão é ignorada com explicação.
  let manual = null;
  if (input.manualModelId) {
    const candidate = getModel(input.manualModelId);
    if (!candidate) {
      notes.push(`modelo manual "${input.manualModelId}" desconhecido: ignorado`);
    } else if (!isModelCompatible(candidate, hardware)) {
      notes.push(
        `modelo manual ${candidate.id} incompatível com este aparelho: ignorado`,
      );
    } else {
      manual = candidate;
      notes.push(`modelo manual ${candidate.id} escolhido pelo usuário`);
    }
  }
  let recommended = manual ?? ideal;

  const result = (fields) => ({
    taskType,
    recommendedModel: recommended,
    compatibleModels: compatible.map((model) => model.id),
    performance: null,
    ...fields,
    reason: [
      `tarefa "${taskType}" em hardware "${tier}" -> ${recommended?.id ?? 'nenhum modelo compatível'}`,
      ...notes,
      ...(fields.reason ? [fields.reason] : []),
    ].join('; '),
  });

  const rulesResult = (reason, fallbackMessage) =>
    result({
      model: null,
      engine: 'regras',
      status: 'sem-modelo-instalado',
      needsDownload: false,
      level: 3,
      mode: 'regras',
      fallback: {
        type: 'regras',
        modelId: recommended?.id ?? null,
        downloadMB: recommended?.downloadMB ?? null,
        preserveConversation: true,
        message: fallbackMessage,
      },
      reason,
    });

  const downloadResult = (model, reason) =>
    result({
      model: null,
      engine: null,
      status: 'sem-modelo-instalado',
      needsDownload: true,
      level: 2,
      mode: 'fallback',
      fallback: {
        type: 'baixar-modelo',
        modelId: model.id,
        downloadMB: model.downloadMB,
        preserveConversation: true,
        message:
          `Nenhum modelo compatível instalado. Baixar ${model.name} ` +
          `(~${model.downloadMB} MB) para usar a IA local.`,
      },
      reason,
    });

  // Performance medida: lento recomenda menor, mas usa o instalado.
  const applyMeasured = (fields, chosen) => {
    if (manual || !chosen) return result(fields);
    const measured = input.measuredPerformance?.[chosen.id];
    const tokensPerSecond = measured?.tokensPerSecond;
    if (typeof tokensPerSecond !== 'number' || tokensPerSecond >= SLOW_TOKENS_PER_SECOND) {
      return result(fields);
    }
    const smaller =
      [...compatible]
        .reverse()
        .find((model) => model.paramsB < chosen.paramsB) ?? null;
    if (smaller) {
      recommended = smaller;
      notes.push(
        `${chosen.id} medido a ${tokensPerSecond} tok/s (< ${SLOW_TOKENS_PER_SECOND}): ` +
          `recomenda ${smaller.id}, mas usa o instalado sem baixar outro agora`,
      );
    } else {
      notes.push(
        `${chosen.id} medido a ${tokensPerSecond} tok/s (< ${SLOW_TOKENS_PER_SECOND}) ` +
          'e não há modelo menor compatível: mantém o instalado',
      );
    }
    return result({
      ...fields,
      performance: {
        modelId: chosen.id,
        tokensPerSecond,
        slow: true,
        recommendedSmallerModelId: smaller?.id ?? null,
      },
    });
  };

  // Inventário desconhecido: só recomenda, sem afirmar instalação.
  if (input.installedModels === undefined) {
    if (!recommended) {
      return rulesResult(
        'nenhum modelo compatível com este aparelho',
        'Nenhum modelo é compatível com este aparelho. Modo básico por regras ativo.',
      );
    }
    return result({
      model: recommended,
      engine: pickEngine(recommended, hardware, input.preferEngine),
      status: 'recomendado',
      needsDownload: false,
      fallback: null,
      level: 1,
      mode: 'modelo',
    });
  }

  const installedAll = [...new Set(input.installedModels ?? [])]
    .map((id) => getModel(id))
    .filter(Boolean);
  const installed = installedAll.filter((model) =>
    isModelCompatible(model, hardware),
  );
  if (installedAll.length > installed.length) {
    notes.push('modelo(s) instalado(s) incompatível(is) com este aparelho: ignorado(s)');
  }
  const installedIds = new Set(installed.map((model) => model.id));

  // Manual compatível, mas não instalado: usa o que há (fallback) ou
  // pede o download dele — nunca substitui a escolha em silêncio.
  if (manual && !installedIds.has(manual.id)) {
    if (installed.length > 0) {
      const chosen = chooseInstalled(installed, manual.paramsB);
      return result({
        model: chosen,
        engine: pickEngine(chosen, hardware, input.preferEngine),
        status: 'fallback-modelo-instalado',
        needsDownload: true,
        level: 2,
        mode: 'fallback',
        fallback: {
          type: 'manual-nao-instalado',
          modelId: chosen.id,
          idealModelId: manual.id,
          downloadMB: manual.downloadMB,
          preserveConversation: true,
          message:
            `${manual.name} (escolha manual) não está instalado; usando ` +
            `${chosen.name} e mantendo a conversa. Baixar ${manual.name} ` +
            `(~${manual.downloadMB} MB) quando autorizar.`,
        },
        reason: `${manual.id} não instalado, fallback para ${chosen.id}`,
      });
    }
    if (online === false) {
      return rulesResult(
        `${manual.id} não instalado e sem rede para baixar`,
        `Sem rede para baixar ${manual.name}. Modo básico por regras ativo.`,
      );
    }
    return downloadResult(manual, `${manual.id} não instalado no aparelho`);
  }

  if (installed.length === 0) {
    if (!recommended) {
      return rulesResult(
        'nenhum modelo compatível com este aparelho',
        'Nenhum modelo é compatível com este aparelho. Modo básico por regras ativo.',
      );
    }
    if (online === false) {
      return rulesResult(
        'nenhum modelo instalado e sem rede para baixar',
        `Sem rede para baixar ${recommended.name}. Modo básico por regras ativo.`,
      );
    }
    return downloadResult(recommended, 'nenhum modelo instalado no aparelho');
  }

  // Regra um-modelo: o único instalado compatível atende tudo, sem
  // sugerir baixar outro; limitação explicada no reason.
  if (installed.length === 1 && !manual) {
    const chosen = installed[0];
    recommended = chosen;
    const limitation =
      chosen.paramsB < desired
        ? `único modelo instalado; tarefa pediria ~${desired}B e ele tem ` +
          `${chosen.paramsB}B, então a qualidade pode ser menor — sem baixar outro`
        : 'único modelo instalado, usado para esta tarefa';
    return applyMeasured(
      {
        model: chosen,
        engine: pickEngine(chosen, hardware, input.preferEngine),
        status: 'pronto',
        needsDownload: false,
        fallback: null,
        level: 1,
        mode: 'modelo',
        reason: limitation,
      },
      chosen,
    );
  }

  if (recommended && installedIds.has(recommended.id)) {
    return applyMeasured(
      {
        model: recommended,
        engine: pickEngine(recommended, hardware, input.preferEngine),
        status: 'pronto',
        needsDownload: false,
        fallback: null,
        level: 1,
        mode: 'modelo',
      },
      recommended,
    );
  }

  // Ideal não instalado (há 2+ instalados): maior que não passa do
  // desejado; se só houver maior, o menor instalado. Nunca trava.
  const chosen = chooseInstalled(installed, desired);
  return applyMeasured(
    {
      model: chosen,
      engine: pickEngine(chosen, hardware, input.preferEngine),
      status: 'fallback-modelo-instalado',
      needsDownload: false,
      level: 2,
      mode: 'fallback',
      fallback: {
        type: 'modelo-menor-instalado',
        modelId: chosen.id,
        idealModelId: recommended?.id ?? null,
        preserveConversation: true,
        message:
          `${recommended?.name ?? 'O modelo ideal'} não está instalado; ` +
          `usando ${chosen.name} e mantendo a conversa.`,
      },
      reason: `${recommended?.id} não instalado, fallback para ${chosen.id}`,
    },
    chosen,
  );
}

/**
 * Melhor modelo PADRÃO para este aparelho — o que o botão
 * "Aprimorar a IA para o seu dispositivo" baixa num clique, sem a
 * pessoa escolher nada.
 *
 * Política (decisões já aprovadas, não chute novo):
 *   - celular/web: teto 1.7B (padrão web-celular); aparelho fraco: 0.6B
 *   - desktop: teto 4B (padrão desktop)
 *   - faixas 'opcional' (8B/14B/30B-A3B) NUNCA entram no automático:
 *     só pela seleção manual nas opções avançadas
 *   - motor: celular = WebLLM; desktop com Ollama acessível = Ollama
 *     (não ocupa a aba); senão WebLLM se viável
 *
 * @param {object} [hardwareInput] retrato de hardware (real ou fake)
 * @returns {{model: object|null, engine: string|null, tier: string,
 *   compatibleModels: string[]}} model null = nenhum compatível
 */
export function bestModelForDevice(hardwareInput = {}) {
  const hardware = normalizeHardware(hardwareInput ?? {});
  const tier = classifyHardware(hardware);
  const compatible = compatibleModels(hardware)
    .filter((model) => model.tier !== 'opcional' && !model.tagUnvalidated);
  const capParamsB = tier === 'fraco' ? 0.6 : hardware.isMobile ? 1.7 : 4;
  const model =
    [...compatible].reverse().find((m) => m.paramsB <= capParamsB) ??
    compatible[0] ??
    null;
  if (!model) {
    return { model: null, engine: null, tier, compatibleModels: [] };
  }
  const viable = viableEngines(model, hardware);
  const engine =
    !hardware.isMobile && hardware.ollamaAvailable === true && viable.includes('ollama')
      ? 'ollama'
      : viable.includes('webllm')
        ? 'webllm'
        : (viable[0] ?? model.engine);
  return {
    model,
    engine,
    tier,
    compatibleModels: compatible.map((m) => m.id),
  };
}

/** Alias curto de routeTask. */
export const chooseModel = routeTask;
