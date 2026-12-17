/**
 * src/ai/interface/optin.js — Opt-in explícito de teste da IA neste
 * aparelho (?ai-teste=1 ou botão no painel). Sem dependências do app,
 * para src/ai/index.js poder importar em qualquer ambiente.
 * Nunca é ativação silenciosa: AI_ENABLED=false continua valendo.
 */
export const OPTIN_KEY = 'ritmo-ai-teste-optin';

export function aiTestOptIn() {
  try {
    return new URLSearchParams(location.search).get('ai-teste') === '1'
      || localStorage.getItem(OPTIN_KEY) === '1';
  } catch { return false; }
}
