/**
 * src/ai/index.js — Ponto de entrada da IA do RITMO (Wattson AI).
 *
 * AI_ENABLED continua FALSE: em produção, nada baixa, nenhum motor de
 * modelo carrega e o Wattson responde pelo modo básico por regras.
 * A ativação é etapa separada, após aprovação — o único caminho hoje é
 * o opt-in explícito de teste neste aparelho (botão no painel ou
 * ?ai-teste=1), que nunca liga nada silenciosamente para outros.
 */
import { WattsonAI } from './interface/wattson-ai.js';
import { aiTestOptIn } from './interface/optin.js';

/** Flag mestra de produção. Só muda para true com aprovação do Júnior. */
export const AI_ENABLED = false;

/** IA de modelo liberada aqui? Flag de produção OU opt-in de teste local. */
export function isAIEnabled() {
  if (AI_ENABLED) return true;
  try { return aiTestOptIn(); } catch { return false; }
}

/**
 * Cria a fachada WattsonAI ligada ao app (estado, funções oficiais,
 * confirmação, modo básico). Não baixa nem carrega modelo: isso só
 * acontece com autorização explícita do usuário no painel.
 */
export function createWattson(deps = {}) {
  return new WattsonAI({ enabled: isAIEnabled(), ...deps });
}

/** Compat: inicialização antiga. Quem monta a UI é interface/ui.js. */
export function initAI() {
  return {
    enabled: AI_ENABLED,
    initialized: false,
    reason: AI_ENABLED
      ? 'WattsonAI criado via createWattson()'
      : 'AI_ENABLED=false: modo básico por regras; ativação é etapa separada.',
  };
}

export { WattsonAI };
