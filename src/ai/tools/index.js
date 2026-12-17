/**
 * src/ai/tools/index.js — Catálogo declarativo de ferramentas da IA.
 *
 * Responsabilidade:
 *   Declarar QUAIS ações a IA pode pedir (nome, descrição, schema de
 *   parâmetros e risco). É só declaração: handler é null nesta etapa e
 *   será ligado depois às funções oficiais do RITMO.
 *
 * Regra dura (decisão aprovada):
 *   A IA NUNCA altera XP, saldo ou compras diretamente.
 *   NÃO existem ferramentas addXP, addCoins, buyReward ou deleteTransaction
 *   — nem vão existir. XP/saldo só mudam como consequência de uma função
 *   oficial do app (ex.: concluir_missao), com confirmação do usuário.
 *
 * O que NÃO faz:
 *   Não executa nada, não importa state, não conhece o Supabase.
 *   Quem valida uma chamada é guard/; quem executa (futuro) é a função
 *   oficial do RITMO ligada ao handler.
 *
 * Risco:
 *   'leitura'  — só consulta, sem efeito colateral.
 *   'escrita'  — cria/altera algo do usuário; exige confirmação.
 *   'sensivel' — mexe com progressão/finanças; exige confirmação sempre.
 */

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const bool = (description) => ({ type: 'boolean', description });

/** @type {ReadonlyArray<object>} catálogo declarativo (handler ligado depois) */
export const TOOLS = Object.freeze([
  {
    name: 'consultar_missoes',
    description: 'Consulta as missões do usuário (hoje, pendentes ou concluídas).',
    parameters: {
      type: 'object',
      properties: {
        filtro: str('"hoje" | "pendentes" | "concluidas" | "todas"'),
      },
      required: [],
    },
    risk: 'leitura',
    handler: null,
  },
  {
    name: 'criar_missao',
    description: 'Cria uma missão nova via função oficial do RITMO.',
    parameters: {
      type: 'object',
      properties: {
        titulo: str('Título da missão'),
        descricao: str('Descrição opcional'),
        data: str('Data no formato AAAA-MM-DD (opcional)'),
      },
      required: ['titulo'],
    },
    risk: 'escrita',
    handler: null,
  },
  {
    name: 'concluir_missao',
    description:
      'Conclui uma missão pela função oficial (é ela que concede XP, nunca a IA direto).',
    parameters: {
      type: 'object',
      properties: {
        missaoId: str('Id da missão a concluir'),
      },
      required: ['missaoId'],
    },
    risk: 'sensivel',
    handler: null,
  },
  {
    name: 'consultar_ggfit',
    description: 'Consulta treinos e frequência do GG FIT.',
    parameters: {
      type: 'object',
      properties: {
        periodo: str('"semana" | "mes" | "tudo"'),
      },
      required: [],
    },
    risk: 'leitura',
    handler: null,
  },
  {
    name: 'registrar_treino',
    description: 'Registra um treino no GG FIT via função oficial do RITMO.',
    parameters: {
      type: 'object',
      properties: {
        tipo: str('Tipo do treino (ex.: musculação, corrida)'),
        duracaoMin: num('Duração em minutos'),
        data: str('Data no formato AAAA-MM-DD (opcional)'),
      },
      required: ['tipo'],
    },
    risk: 'escrita',
    handler: null,
  },
  {
    name: 'consultar_agenda',
    description: 'Consulta os próximos eventos da agenda.',
    parameters: {
      type: 'object',
      properties: {
        dias: num('Quantos dias à frente consultar'),
      },
      required: [],
    },
    risk: 'leitura',
    handler: null,
  },
  {
    name: 'criar_evento',
    description: 'Cria um evento na agenda via função oficial do RITMO.',
    parameters: {
      type: 'object',
      properties: {
        titulo: str('Título do evento'),
        inicio: str('Início em ISO 8601'),
        fim: str('Fim em ISO 8601 (opcional)'),
        diaInteiro: bool('Se é evento de dia inteiro'),
      },
      required: ['titulo', 'inicio'],
    },
    risk: 'escrita',
    handler: null,
  },
  {
    name: 'consultar_progressao',
    description: 'Consulta nível, XP atual e XP para o próximo nível (somente leitura).',
    parameters: { type: 'object', properties: {}, required: [] },
    risk: 'leitura',
    handler: null,
  },
  {
    name: 'consultar_conquistas',
    description: 'Consulta conquistas desbloqueadas e próximas.',
    parameters: { type: 'object', properties: {}, required: [] },
    risk: 'leitura',
    handler: null,
  },
  {
    name: 'consultar_financas',
    description:
      'Consulta resumo financeiro (saldo de microcoins e lançamentos recentes). Somente leitura.',
    parameters: {
      type: 'object',
      properties: {
        periodo: str('"semana" | "mes" | "tudo"'),
      },
      required: [],
    },
    risk: 'sensivel',
    handler: null,
  },
]);

/** Mapa nome -> ferramenta, para consulta O(1) pelo guard/router. */
export const TOOL_CATALOG = Object.freeze(
  Object.fromEntries(TOOLS.map((tool) => [tool.name, tool])),
);

/**
 * Ferramentas proibidas por design — nunca existirão neste catálogo.
 * Exportado para o guard rejeitar explicitamente e para os testes travarem
 * essa regra.
 */
export const FORBIDDEN_TOOLS = Object.freeze([
  'addXP',
  'addCoins',
  'buyReward',
  'deleteTransaction',
]);

/** @returns {object|null} a ferramenta declarada, ou null se desconhecida */
export function getTool(name) {
  return TOOL_CATALOG[name] ?? null;
}

/** @returns {string[]} nomes de todas as ferramentas declaradas */
export function listToolNames() {
  return TOOLS.map((tool) => tool.name);
}
