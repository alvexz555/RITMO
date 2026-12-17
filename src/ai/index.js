/**
 * src/ai/index.js — Ponto de entrada da IA do RITMO.
 *
 * Responsabilidade:
 *   Expor a flag mestra da IA e a inicialização. Nesta etapa a IA está
 *   DESLIGADA: nada é baixado, nenhum motor é carregado, nenhuma rede é usada.
 *
 * Decisões aprovadas que este esqueleto respeita:
 *   - WebLLM é o motor principal web/PWA; Ollama é opcional no desktop.
 *   - Qwen3 1.7B web/celular, 4B desktop, 8B/14B opcionais.
 *   - Memória da IA é só local (IndexedDB), fora do sync do Supabase.
 *   - IA é gratuita, fora do Premium.
 *   - IA nunca altera XP/saldo/compras direto — só via funções oficiais
 *     do RITMO, com confirmação do usuário (ver guard/ e tools/).
 *
 * O que NÃO faz:
 *   Não baixa modelo, não liga IA, não importa state global do app,
 *   não toca em XP, saldo, compras nem no Supabase.
 */

/** Flag mestra. Só muda para true numa etapa futura, aprovada. */
export const AI_ENABLED = false;

/**
 * Inicializa a IA. Com a flag desligada é um no-op explícito:
 * não carrega motor, não baixa modelo e não registra nada.
 *
 * @returns {{enabled: boolean, initialized: boolean, reason: string}}
 */
export function initAI() {
  if (!AI_ENABLED) {
    return {
      enabled: false,
      initialized: false,
      reason: 'AI_ENABLED=false: IA desligada nesta etapa (esqueleto estrutural).',
    };
  }
  // Etapa futura: aqui o router escolheria motor/modelo e o engine carregaria.
  // Não implementado de propósito — ligar a IA exige decisão separada.
  return {
    enabled: true,
    initialized: false,
    reason: 'não implementado nesta etapa',
  };
}
