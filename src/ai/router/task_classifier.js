/**
 * src/ai/router/task_classifier.js — Classificação de tarefa por regras.
 *
 * Responsabilidade:
 *   Classificar o pedido do usuário (pt-BR) em conversa / consulta / ação /
 *   análise / planejamento, só com regras de texto — para o router escolher
 *   um modelo leve para o simples e um maior para o pesado, sem gastar
 *   inferência só para decidir.
 *
 * O que NÃO faz:
 *   Não chama modelo nenhum, não executa a tarefa, não valida ferramenta
 *   (isso é guard/) e não entende contexto além da frase: é heurística
 *   barata e assumida como tal.
 */

export const TASK_TYPES = Object.freeze([
  'conversa',
  'consulta',
  'acao',
  'analise',
  'planejamento',
]);

// Ordem importa: planejamento e análise antes de ação/consulta, porque
// "cria um plano" é planejamento (não ação) e "analisa quanto treinei"
// é análise (não consulta).
const RULES = [
  {
    type: 'planejamento',
    patterns: [
      /\bplanej\w*/,
      /\bplano\b/,
      /\bmonta\w*\s+(um\s+)?(plano|rotina|cronograma)/,
      /\borganiza\w*\s+(minha|a)\s+(semana|rotina|agenda)/,
      /\brotina\b.*\b(semana|treino)/,
      /\bcronograma\b/,
    ],
  },
  {
    type: 'analise',
    patterns: [
      /\banalis\w*/,
      /\bpor ?que\b/,
      /\bcompar\w*/,
      /\bdesempenho\b/,
      /\btend[êe]ncia\b/,
      /\bevolu[çc][ãa]o\b/,
      /\bo que (eu )?(posso )?melhorar\b/,
      /\bavalia\w*/,
    ],
  },
  {
    type: 'acao',
    patterns: [
      /\b(cria|criar|adiciona|adicionar|registra|registrar|marca|marcar|conclui|concluir|completa|completar|agenda|agendar|lan[çc]a|lan[çc]ar)\b/,
      /\btreinei\b/,
      /\bfiz o treino\b/,
    ],
  },
  {
    type: 'consulta',
    patterns: [
      /\b(quais|qual|quanto|quantas|quantos|quando|onde)\b/,
      /\b(mostra|mostrar|lista|listar|ver|veja)\b/,
      /\btenho\b.*\?/,
      /\bmeu (saldo|n[íi]vel|xp)\b/,
      /\bminhas? (miss[õo]es|conquistas|finan[çc]as)\b/,
      // Sem regra genérica de "?": "oi, tudo bem?" é conversa, não consulta.
    ],
  },
];

/**
 * Classifica um texto do usuário.
 * @param {string} text
 * @returns {{type: string, matched: string|null}} tipo + regra que casou
 */
export function classifyTask(text) {
  const normalized = String(text ?? '').trim().toLowerCase();
  if (!normalized) return { type: 'conversa', matched: null };
  for (const rule of RULES) {
    for (const pattern of rule.patterns) {
      if (pattern.test(normalized)) return { type: rule.type, matched: String(pattern) };
    }
  }
  return { type: 'conversa', matched: null };
}
