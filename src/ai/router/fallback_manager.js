/**
 * src/ai/router/fallback_manager.js — Fallback de modelo (plano + execução).
 *
 * Responsabilidade:
 *   Planejar a troca para um modelo MENOR quando o atual não couber
 *   (memória, WebGPU ausente, lentidão) e executar esse plano:
 *   descarrega o atual, carrega o alvo SE ele já estiver instalado e,
 *   senão, cai para o modo básico por regras. A conversa é preservada:
 *   o histórico local (memory/) e o resumo (bridge/) não dependem do
 *   modelo.
 *
 * O que NÃO faz:
 *   Nunca baixa modelo (download exige autorização separada), não apaga
 *   conversa e não decide sozinho em produção — quem chama é a fachada.
 */
import { MODELS, getModel } from './model_registry.js';

/**
 * Monta o plano de downgrade a partir do modelo atual.
 *
 * @param {{currentModelId: string, reason?: string, installedModels?: string[]}} input
 * @returns {{from: string|null, to: string|null, fromEngine: string|null,
 *   toEngine: string|null, reason: string, preserveConversation: boolean,
 *   action: string}}
 */
export function planDowngrade({ currentModelId, reason = 'manual', installedModels } = {}) {
  const current = getModel(currentModelId);
  if (!current) {
    return {
      from: currentModelId ?? null,
      to: null,
      fromEngine: null,
      toEngine: null,
      reason,
      preserveConversation: true,
      action: 'sem-fallback: modelo atual desconhecido',
    };
  }

  const smaller = MODELS.filter((model) => model.paramsB < current.paramsB);
  const installed = Array.isArray(installedModels) ? new Set(installedModels) : null;
  const candidates = installed
    ? smaller.filter((model) => installed.has(model.id))
    : smaller;
  const target = candidates.length ? candidates[candidates.length - 1] : null;

  return {
    from: current.id,
    to: target?.id ?? null,
    fromEngine: current.engine,
    toEngine: target?.engine ?? null,
    reason,
    preserveConversation: true,
    action: target
      ? `trocar para ${target.id} mantendo o histórico local da conversa`
      : 'sem modelo menor disponível: manter conversa e avisar o usuário',
  };
}

/**
 * Executa planos de fallback com os motores injetados.
 * Nunca baixa: alvo não instalado (ou motor sem como confirmar a
 * instalação) cai direto para as regras.
 */
export class FallbackManager {
  /**
   * @param {object} [deps]
   * @param {object} [deps.engines] motores por nome ({webllm, ollama, regras})
   * @param {object} [deps.rulesEngine] motor de regras (default: engines.regras)
   */
  constructor({ engines, rulesEngine } = {}) {
    this.engines = engines ?? null;
    this.rulesEngine = rulesEngine ?? null;
  }

  plan(input) {
    return planDowngrade(input);
  }

  /**
   * Executa o plano: unload do atual, load do alvo se instalado,
   * senão regras. Aceita plano de planDowngrade ({from, to}) e também
   * resultado do router ({model/fallback.modelId, engine}).
   *
   * @param {object} plan
   * @param {object} [deps] sobrescreve os motores do construtor
   * @param {object} [deps.engines]
   * @param {object} [deps.rulesEngine]
   * @returns {Promise<{engine: object, engineName: string,
   *   modelId: string|null, mode: 'fallback'|'regras', reason: string}>}
   *   engine é a instância pronta para chat(); modelId null nas regras
   */
  async execute(plan, { engines, rulesEngine } = {}) {
    const allEngines = engines ?? this.engines ?? {};
    const rules = rulesEngine ?? this.rulesEngine ?? allEngines.regras ?? null;
    const notes = [];

    // 1) Descarrega o motor atual (o do modelo de origem, se conhecido;
    //    senão todos os de modelo — só um pode estar carregado).
    const fromModel = getModel(plan?.from);
    const fromEngineName = plan?.fromEngine ?? fromModel?.engine ?? null;
    const toUnload =
      fromEngineName && allEngines[fromEngineName]
        ? [fromEngineName]
        : Object.keys(allEngines).filter((name) => name !== 'regras');
    for (const name of toUnload) {
      try {
        await allEngines[name]?.unload?.();
      } catch (error) {
        notes.push(`unload de ${name} falhou: ${error?.message ?? error}`);
      }
    }

    // 2) Carrega o alvo somente se já estiver instalado. Sem como
    //    confirmar a instalação, não carrega (load poderia baixar).
    const targetId = plan?.to ?? plan?.modelId ?? plan?.fallback?.modelId ?? null;
    const target = getModel(targetId);
    if (target) {
      const engineName = [
        plan?.engine,
        plan?.toEngine,
        target.engine,
        ...target.engines,
      ].find((name) => name && allEngines[name] && target.engines.includes(name));
      const engine = engineName ? allEngines[engineName] : null;
      if (!engine) {
        notes.push(`sem motor disponível para ${target.id}`);
      } else {
        const installed =
          typeof engine.isInstalled === 'function'
            ? await engine.isInstalled(target).catch(() => false)
            : false;
        if (!installed) {
          notes.push(`${target.id} não está instalado: sem baixar, cai para regras`);
        } else {
          try {
            await engine.load(target);
            return {
              engine,
              engineName,
              modelId: target.id,
              mode: 'fallback',
              reason: notes.join('; ') || `fallback para ${target.id} (${engineName})`,
            };
          } catch (error) {
            notes.push(`load de ${target.id} falhou: ${error?.message ?? error}`);
          }
        }
      }
    } else if (targetId) {
      notes.push(`modelo alvo desconhecido: ${targetId}`);
    }

    // 3) Nível final: regras. A conversa continua, sem modelo.
    if (!rules) {
      throw new Error(
        'FallbackManager.execute: nenhum modelo alvo instalado e nenhum ' +
          'RulesEngine disponível para o modo básico.',
      );
    }
    await rules.load?.();
    return {
      engine: rules,
      engineName: 'regras',
      modelId: null,
      mode: 'regras',
      reason: notes.join('; ') || 'sem modelo alvo: modo básico por regras',
    };
  }
}
