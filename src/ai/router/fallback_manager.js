/**
 * src/ai/router/fallback_manager.js — Interface de fallback de modelo.
 *
 * Responsabilidade:
 *   Planejar a troca para um modelo MENOR quando o atual não couber
 *   (memória, WebGPU ausente, lentidão), mantendo a conversa: o histórico
 *   local (memory/) e o resumo (bridge/) não dependem do modelo.
 *
 * O que NÃO faz (nesta etapa):
 *   Não carrega nem descarrega modelo, não apaga conversa e não decide
 *   sozinho em produção — só monta o plano; executar é etapa futura,
 *   atrás da flag AI_ENABLED.
 */
import { MODELS, getModel } from './model_registry.js';

/**
 * Monta o plano de downgrade a partir do modelo atual.
 *
 * @param {{currentModelId: string, reason?: string, installedModels?: string[]}} input
 * @returns {{from: string|null, to: string|null, reason: string,
 *            preserveConversation: boolean, action: string}}
 */
export function planDowngrade({ currentModelId, reason = 'manual', installedModels } = {}) {
  const current = getModel(currentModelId);
  if (!current) {
    return {
      from: currentModelId ?? null,
      to: null,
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
    reason,
    preserveConversation: true,
    action: target
      ? `trocar para ${target.id} mantendo o histórico local da conversa`
      : 'sem modelo menor disponível: manter conversa e avisar o usuário',
  };
}

/** Fachada orientada a objeto sobre planDowngrade (interface, sem execução). */
export class FallbackManager {
  plan(input) {
    return planDowngrade(input);
  }

  async execute(_plan) {
    throw new Error('FallbackManager.execute: não implementado nesta etapa (IA desligada)');
  }
}
