/**
 * src/ai/guard/index.js — AI Guard: a porteira de segurança das tool calls.
 *
 * Responsabilidade:
 *   Validar TODA chamada de ferramenta que a IA pedir, antes de qualquer
 *   execução: rejeita ferramenta desconhecida, rejeita as proibidas por
 *   design (addXP/addCoins/buyReward/deleteTransaction) e rejeita qualquer
 *   tentativa de escrita direta em xp/coins/saldo via parâmetros.
 *   Também confere o tipo básico dos parâmetros declarados no catálogo
 *   (string/number/boolean), diz se a chamada exige confirmação do usuário
 *   e mantém um log local (em memória) das decisões.
 *
 * O que NÃO faz:
 *   Não executa ferramenta, não altera state, não concede XP/saldo,
 *   não persiste log (só memória do processo) e não fala com rede/Supabase.
 *   Execução futura = função oficial do RITMO, depois da confirmação.
 */
import { getTool, FORBIDDEN_TOOLS } from '../tools/index.js';

/** Chaves que denunciam escrita direta em progressão/saldo. */
const DIRECT_WRITE_KEYS = new Set([
  'xp',
  'coins',
  'coin',
  'microcoins',
  'saldo',
  'balance',
  'addxp',
  'addcoins',
]);

const guardLog = [];

/** @returns {ReadonlyArray<object>} cópia do log local de decisões do guard */
export function getGuardLog() {
  return [...guardLog];
}

/** Limpa o log local (útil em testes e ao encerrar a sessão da IA). */
export function clearGuardLog() {
  guardLog.length = 0;
}

function logDecision(entry) {
  guardLog.push({ at: new Date().toISOString(), ...entry });
}

/**
 * A ferramenta exige confirmação explícita do usuário antes de executar?
 * Leitura pura não exige; escrita e sensível exigem sempre.
 * Ferramenta desconhecida: fail-closed (true) — e validateToolCall a rejeita.
 *
 * @param {string|object} tool nome da ferramenta ou objeto do catálogo
 * @returns {boolean}
 */
export function requiresConfirmation(tool) {
  const resolved = typeof tool === 'string' ? getTool(tool) : tool;
  if (!resolved) return true;
  return resolved.risk === 'escrita' || resolved.risk === 'sensivel';
}

/** Procura recursivamente chaves de escrita direta nos parâmetros. */
function findDirectWriteKeys(value, path = '', found = []) {
  if (!value || typeof value !== 'object') return found;
  for (const [key, inner] of Object.entries(value)) {
    const here = path ? `${path}.${key}` : key;
    if (DIRECT_WRITE_KEYS.has(key.toLowerCase())) found.push(here);
    if (inner && typeof inner === 'object') findDirectWriteKeys(inner, here, found);
  }
  return found;
}

/**
 * Valida uma chamada de ferramenta pedida pela IA.
 *
 * @param {{name?: string, tool?: string, arguments?: object, params?: object}} call
 * @returns {{ok: boolean, tool: object|null, requiresConfirmation: boolean, errors: string[]}}
 */
export function validateToolCall(call) {
  const errors = [];
  const name = call?.name ?? call?.tool ?? null;
  const params = call?.arguments ?? call?.params ?? {};

  if (!name || typeof name !== 'string') {
    errors.push('tool call sem nome de ferramenta');
    const result = { ok: false, tool: null, requiresConfirmation: true, errors };
    logDecision({ name, ok: false, errors });
    return result;
  }

  if (FORBIDDEN_TOOLS.includes(name)) {
    errors.push(
      `ferramenta proibida por design: "${name}" — a IA nunca altera XP/saldo/compras direto`,
    );
  }

  const tool = getTool(name);
  if (!tool && !FORBIDDEN_TOOLS.includes(name)) {
    errors.push(`ferramenta desconhecida: "${name}"`);
  }

  if (params && typeof params === 'object' && !Array.isArray(params)) {
    for (const key of findDirectWriteKeys(params)) {
      errors.push(
        `escrita direta proibida: parâmetro "${key}" tenta alterar XP/saldo fora da função oficial`,
      );
    }
    if (tool) {
      for (const required of tool.parameters?.required ?? []) {
        if (params[required] === undefined || params[required] === null || params[required] === '') {
          errors.push(`parâmetro obrigatório ausente: "${required}"`);
        }
      }
      // Type-check básico dos parâmetros declarados, quando presentes.
      for (const [key, schema] of Object.entries(tool.parameters?.properties ?? {})) {
        const value = params[key];
        if (value === undefined || value === null) continue;
        const expected = schema?.type;
        if (!['string', 'number', 'boolean'].includes(expected)) continue;
        const wrongType =
          typeof value !== expected || (expected === 'number' && !Number.isFinite(value));
        if (wrongType) {
          errors.push(
            `parâmetro "${key}" com tipo errado: esperado ${expected}, recebido ${
              Array.isArray(value) ? 'array' : typeof value
            }`,
          );
        }
      }
    }
  } else if (params !== undefined) {
    errors.push('parâmetros da tool call devem ser um objeto');
  }

  const result = {
    ok: errors.length === 0,
    tool: tool ?? null,
    requiresConfirmation: requiresConfirmation(tool ?? name),
    errors,
  };
  logDecision({ name, ok: result.ok, requiresConfirmation: result.requiresConfirmation, errors });
  return result;
}
