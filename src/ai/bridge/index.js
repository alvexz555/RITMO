/**
 * src/ai/bridge/index.js — AI Bridge: a ÚNICA porta entre a IA e o RITMO.
 *
 * Responsabilidade:
 *   Montar um RESUMO somente-leitura do estado do usuário para dar contexto
 *   ao modelo: perfil, missões de hoje, semana de treinos, agenda próxima,
 *   nível/XP e saldo. Recebe o state por parâmetro — nunca importa o state
 *   global do app.
 *
 * Regra dura:
 *   A IA nunca recebe o state inteiro para escrita. O resumo é uma cópia
 *   enxuta, com campos escolhidos um a um, sem funções e congelada
 *   (Object.freeze profundo). Qualquer ação da IA volta pela porta das
 *   ferramentas (tools/) + guard/, executada pela função oficial do app
 *   com confirmação — nunca escrevendo neste objeto nem no state.
 *
 * O que NÃO faz:
 *   Não escreve em nada, não importa state global, não lê Supabase/rede,
 *   não executa ferramenta e não expõe campos fora do resumo (ex.: tokens,
 *   e-mail, ids internos de sync ficam de fora por construção).
 */

const MAX_ITEMS = 10;

function pick(obj, keys) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const key of keys) {
    const value = obj[key];
    if (value === undefined || typeof value === 'function') continue;
    out[key] = value;
  }
  return out;
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object') return value;
  for (const inner of Object.values(value)) deepFreeze(inner);
  return Object.freeze(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function todayKey(now = new Date()) {
  return now.toISOString().slice(0, 10); // AAAA-MM-DD (UTC; suficiente p/ resumo)
}

function isToday(item, today) {
  const raw = item?.data ?? item?.date ?? item?.dia ?? null;
  if (raw == null) return item?.hoje === true; // sem data: só entra se marcado
  return String(raw).slice(0, 10) === today;
}

/**
 * Monta o resumo de contexto para a IA a partir de um state passado.
 * Aceita os nomes usuais do RITMO e alguns aliases, sempre copiando
 * só campos seguros de leitura.
 *
 * @param {object} [state] estado do app (somente leitura; nunca mutado)
 * @param {{now?: Date}} [options]
 * @returns {Readonly<object>} resumo congelado, sem nenhuma função de escrita
 */
export function buildContext(state = {}, options = {}) {
  const s = state && typeof state === 'object' ? state : {};
  const today = todayKey(options.now ?? new Date());

  const perfilBruto = s.perfil ?? s.profile ?? s.user ?? {};
  const progressaoBruta = s.progressao ?? s.progress ?? {};
  const financasBrutas = s.financas ?? s.finance ?? {};

  const nivel = progressaoBruta.nivel ?? s.nivel ?? s.level ?? perfilBruto.nivel ?? null;
  const xp = progressaoBruta.xp ?? s.xp ?? perfilBruto.xp ?? null;
  const saldo =
    financasBrutas.saldo ?? s.saldo ?? s.microcoins ?? s.coins ?? perfilBruto.saldo ?? null;

  const missoes = asArray(s.missoes ?? s.missions);
  const missoesHoje = missoes
    .filter((m) => isToday(m, today))
    .slice(0, MAX_ITEMS)
    .map((m) => pick(m, ['id', 'titulo', 'title', 'status', 'concluida', 'data', 'horario']));

  const treinos = asArray(s.treinos ?? s.ggfit?.treinos ?? s.workouts);
  const semanaTreinos = treinos
    .slice(-7)
    .map((t) => pick(t, ['tipo', 'type', 'data', 'date', 'duracaoMin', 'duracao']));

  const agenda = asArray(s.agenda ?? s.eventos ?? s.events);
  const agendaProxima = agenda
    .filter((e) => {
      const raw = e?.inicio ?? e?.start ?? e?.data ?? null;
      return raw == null || String(raw).slice(0, 10) >= today;
    })
    .slice(0, MAX_ITEMS)
    .map((e) => pick(e, ['id', 'titulo', 'title', 'inicio', 'start', 'data', 'horario']));

  return deepFreeze({
    perfil: {
      nome: perfilBruto.nome ?? perfilBruto.name ?? null,
      nivel,
    },
    missoesHoje,
    semanaTreinos,
    agendaProxima,
    progressao: { nivel, xp },
    saldo: { microcoins: saldo },
  });
}
