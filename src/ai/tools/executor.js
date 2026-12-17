/**
 * src/ai/tools/executor.js — Executor de ferramentas da IA.
 *
 * Responsabilidade:
 *   Executar uma tool call pedida pelo modelo SOMENTE pelo caminho oficial:
 *     1. guard valida (validateToolCall) — proibida/desconhecida/escrita
 *        direta em XP/saldo/tipo errado nunca executa;
 *     2. escrita/sensível exige confirmação explícita do usuário
 *        (confirm({tool, arguments, description}));
 *     3. quem executa é o handler injetado em `handlers` — que deve ser a
 *        função oficial do RITMO (ex.: concluir_missao concede XP lá dentro,
 *        nunca a IA direto). Sem handler ligado, nada executa.
 *
 * Aceita os formatos de chamada: {name, arguments}, {tool, params} e o
 * formato OpenAI {function: {name, arguments}} (arguments pode vir como
 * string JSON, como os modelos costumam emitir).
 *
 * O que NÃO faz:
 *   Não importa state, não conhece Supabase, não concede XP/saldo/compras
 *   e não decide sozinho: sem confirmação ou sem handler, fail-closed.
 */
import { TOOLS } from './index.js';
import { validateToolCall } from '../guard/index.js';

/** Normaliza a chamada para {name, arguments} (arguments sempre objeto). */
function normalizeCall(call) {
  const rawName = call?.name ?? call?.tool ?? call?.function?.name ?? null;
  let args = call?.arguments ?? call?.params ?? call?.function?.arguments ?? {};
  if (typeof args === 'string') {
    const text = args.trim();
    if (!text) {
      args = {};
    } else {
      try {
        args = JSON.parse(text);
      } catch {
        return { name: rawName, arguments: null, parseError: 'arguments não é JSON válido' };
      }
    }
  }
  return { name: rawName, arguments: args };
}

function isApproved(answer) {
  return (
    answer === true ||
    answer?.approved === true ||
    answer?.confirmed === true ||
    answer?.ok === true
  );
}

/**
 * Executa uma tool call pelo caminho guard -> confirmação -> handler oficial.
 *
 * @param {object} call chamada pedida pelo modelo
 * @param {{handlers?: Object<string, Function>, confirm?: Function}} [options]
 *   handlers: mapa nome da ferramenta -> função oficial do RITMO.
 *   confirm: async ({tool, arguments, description}) => boolean
 * @returns {Promise<
 *   | {ok: true, tool: string, result: any}
 *   | {ok: false, blocked: true, errors: string[]}
 *   | {ok: false, cancelled: true, errors?: string[]}
 *   | {ok: false, errors: string[]}
 *   | {ok: false, tool: string, errors: string[]}
 * >}
 */
export async function executeToolCall(call, { handlers = {}, confirm } = {}) {
  const { name, arguments: args, parseError } = normalizeCall(call);
  if (parseError) return { ok: false, blocked: true, errors: [parseError] };

  const validation = validateToolCall({ name, arguments: args });
  if (!validation.ok) {
    return { ok: false, blocked: true, errors: validation.errors };
  }

  if (validation.requiresConfirmation) {
    if (typeof confirm !== 'function') {
      // Fail-closed: escrita sem canal de confirmação nunca executa.
      return {
        ok: false,
        cancelled: true,
        errors: ['confirmação do usuário indisponível para ferramenta de escrita/sensível'],
      };
    }
    let answer;
    try {
      answer = await confirm({
        tool: name,
        arguments: args,
        description: validation.tool?.description ?? '',
      });
    } catch (error) {
      return {
        ok: false,
        cancelled: true,
        errors: [`confirmação falhou: ${error?.message ?? String(error)}`],
      };
    }
    if (!isApproved(answer)) return { ok: false, cancelled: true };
  }

  const handler = handlers?.[name];
  if (typeof handler !== 'function') {
    return { ok: false, errors: ['sem handler oficial ligado'] };
  }

  try {
    const result = await handler(args);
    return { ok: true, tool: name, result };
  } catch (error) {
    return { ok: false, tool: name, errors: [error?.message ?? String(error)] };
  }
}

/**
 * Catálogo no formato OpenAI (tools), para mandar ao modelo.
 * Cópia profunda dos parâmetros: mexer no retorno não altera o catálogo.
 * @returns {Array<{type: 'function', function: {name: string, description: string, parameters: object}}>}
 */
export function toolsForModel() {
  return TOOLS.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: JSON.parse(JSON.stringify(tool.parameters)),
    },
  }));
}
