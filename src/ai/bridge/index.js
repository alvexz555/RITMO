/**
 * src/ai/bridge/index.js — AI Bridge: a ÚNICA porta entre a IA e o RITMO.
 *
 * Responsabilidade:
 *   Montar um RESUMO somente-leitura do estado do usuário para dar contexto
 *   ao modelo: perfil, missões de hoje, semana de treinos, agenda próxima,
 *   nível/XP, saldo, conquistas, sequência (streak), HP e só a CONTAGEM de
 *   lançamentos financeiros (nunca valores individuais). Recebe o state por
 *   parâmetro — nunca importa o state global do app.
 *
 * State real do RITMO (src/storage/state.js):
 *   profile.name, xp, coins, hp, streak,
 *   missions[{id,title,difficulty,xp,doneDates}] — missões são diárias:
 *     missoesHoje = todas, concluida = doneDates inclui hoje;
 *   workouts[{date,type,name,minutes,intensity}] — últimos 7;
 *   events[{id,title,date,time}] — próximos (>= hoje), ordenados;
 *   achievements[ids], transactions[] (só a contagem).
 *   Aliases antigos (perfil/missoes/treinos/agenda/saldo...) seguem aceitos.
 *
 * Regra dura:
 *   A IA nunca recebe o state inteiro para escrita. O resumo é uma cópia
 *   enxuta, com campos escolhidos um a um (só escalares seguros), sem
 *   funções e congelada (Object.freeze profundo). Qualquer ação da IA volta
 *   pela porta das ferramentas (tools/) + guard/ + executor, executada pela
 *   função oficial do app com confirmação — nunca escrevendo neste objeto.
 *
 * O que NÃO faz:
 *   Não escreve em nada, não importa state global, não lê Supabase/rede,
 *   não executa ferramenta e não expõe campos fora do resumo (ex.: tokens,
 *   e-mail, ids internos de sync ficam de fora por construção).
 */

const MAX_MISSOES = 30;
const MAX_AGENDA = 10;
const MAX_TREINOS = 7;

function deepFreeze(value) {
  if (!value || typeof value !== 'object') return value;
  for (const inner of Object.values(value)) deepFreeze(inner);
  return Object.freeze(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/** Só escalares seguros entram no resumo (nada de objeto/função aninhado). */
function scalar(value) {
  if (value === null || value === undefined) return null;
  const type = typeof value;
  return type === 'string' || type === 'number' || type === 'boolean' ? value : null;
}

function todayKey(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  return date.toISOString().slice(0, 10); // AAAA-MM-DD (UTC; suficiente p/ resumo)
}

/**
 * Nível a partir do XP total, mesma curva do app (src/core/progressao.js
 * levelData: próximo nível custa 100 + (nível-1)*35). Duplicado de propósito:
 * a bridge não importa módulos do app.
 */
function nivelFromXp(xp) {
  if (typeof xp !== 'number' || !Number.isFinite(xp)) return null;
  let level = 1;
  let remaining = Math.max(0, xp);
  let needed = 100;
  while (remaining >= needed) {
    remaining -= needed;
    level++;
    needed = Math.floor(100 + (level - 1) * 35);
  }
  return level;
}

function normalizeMissao(m, today) {
  const doneDates = asArray(m?.doneDates);
  const out = {
    id: scalar(m?.id),
    titulo: scalar(m?.titulo ?? m?.title),
    concluida:
      typeof m?.concluida === 'boolean'
        ? m.concluida
        : doneDates.some((d) => String(d).slice(0, 10) === today),
  };
  const dificuldade = scalar(m?.dificuldade ?? m?.difficulty);
  if (dificuldade !== null) out.dificuldade = dificuldade;
  if (typeof m?.xp === 'number') out.xp = m.xp;
  return out;
}

function normalizeTreino(t) {
  return {
    tipo: scalar(t?.nome ?? t?.name ?? t?.tipo ?? t?.type),
    data: scalar(t?.data ?? t?.date),
    duracaoMin: scalar(t?.duracaoMin ?? t?.minutes ?? t?.duracao),
  };
}

function normalizeEvento(e) {
  const inicio = e?.inicio ?? e?.start ?? null;
  const data = e?.data ?? e?.date ?? (inicio ? String(inicio).slice(0, 10) : null);
  let horario = e?.horario ?? e?.time ?? null;
  if (!horario && inicio && String(inicio).length > 10) {
    horario = String(inicio).slice(11, 16) || null;
  }
  return {
    id: scalar(e?.id),
    titulo: scalar(e?.titulo ?? e?.title),
    data: scalar(data),
    horario: scalar(horario),
  };
}

/**
 * Monta o resumo de contexto para a IA a partir de um state passado.
 * Aceita o state real do RITMO e os aliases antigos, sempre copiando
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

  const xp = scalar(progressaoBruta.xp ?? s.xp ?? perfilBruto.xp);
  const nivel =
    scalar(progressaoBruta.nivel ?? s.nivel ?? s.level ?? perfilBruto.nivel) ?? nivelFromXp(xp);
  const saldo = scalar(
    financasBrutas.saldo ?? s.saldo ?? s.microcoins ?? s.coins ?? perfilBruto.saldo,
  );

  // Missões: no state real são diárias (doneDates) — entram todas.
  // Alias antigo com data explícita: só as de hoje (comportamento anterior).
  const missoesReais = Array.isArray(s.missions);
  const missoesBrutas = asArray(s.missoes ?? s.missions);
  const missoesHoje = missoesBrutas
    .filter((m) => {
      if (missoesReais || Array.isArray(m?.doneDates)) return true;
      const raw = m?.data ?? m?.date ?? m?.dia ?? null;
      if (raw == null) return m?.hoje === true;
      return String(raw).slice(0, 10) === today;
    })
    .slice(0, MAX_MISSOES)
    .map((m) => normalizeMissao(m, today));

  const treinos = asArray(s.treinos ?? s.ggfit?.treinos ?? s.workouts);
  const semanaTreinos = treinos.slice(-MAX_TREINOS).map(normalizeTreino);

  const agenda = asArray(s.agenda ?? s.eventos ?? s.events);
  const agendaProxima = agenda
    .map(normalizeEvento)
    .filter((e) => e.data === null || String(e.data).slice(0, 10) >= today)
    .sort((a, b) => {
      const ka = `${a.data ?? '9999-12-31'}T${a.horario ?? '99:99'}`;
      const kb = `${b.data ?? '9999-12-31'}T${b.horario ?? '99:99'}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    })
    .slice(0, MAX_AGENDA);

  const conquistasIds = asArray(s.achievements ?? s.conquistas)
    .map((a) => scalar(typeof a === 'object' && a !== null ? a.id : a))
    .filter((id) => id !== null);

  const lancamentos = asArray(s.transactions ?? s.lancamentos ?? financasBrutas.transactions);

  return deepFreeze({
    perfil: {
      nome: scalar(perfilBruto.nome ?? perfilBruto.name),
      nivel,
    },
    missoesHoje,
    semanaTreinos,
    agendaProxima,
    progressao: { nivel, xp },
    saldo: { microcoins: saldo },
    conquistas: { total: conquistasIds.length, ids: conquistasIds },
    streak: scalar(s.streak ?? s.sequencia),
    hp: scalar(s.hp),
    // Só a contagem: valores individuais de lançamento nunca vão pro modelo.
    financas: { totalLancamentos: lancamentos.length },
  });
}

/**
 * Texto curto em pt-BR do contexto, para o system prompt do modelo.
 * @param {object} ctx resultado de buildContext
 * @returns {string}
 */
export function contextToPrompt(ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const linhas = [];

  const nome = c.perfil?.nome;
  const nivel = c.progressao?.nivel ?? c.perfil?.nivel;
  const xp = c.progressao?.xp;
  linhas.push(
    `Usuário: ${nome ?? 'sem nome'}${nivel != null ? `, nível ${nivel}` : ''}${
      xp != null ? ` (${xp} XP)` : ''
    }.`,
  );

  const extras = [];
  if (c.saldo?.microcoins != null) extras.push(`saldo ${c.saldo.microcoins} microcoins`);
  if (c.hp != null) extras.push(`HP ${c.hp}`);
  if (c.streak != null) extras.push(`sequência de ${c.streak} dia(s)`);
  if (c.conquistas?.total != null) extras.push(`${c.conquistas.total} conquista(s)`);
  if (extras.length) linhas.push(`Progresso: ${extras.join(', ')}.`);

  const missoes = asArray(c.missoesHoje);
  if (missoes.length) {
    const feitas = missoes.filter((m) => m.concluida).length;
    const pendentes = missoes.filter((m) => !m.concluida).map((m) => m.titulo).filter(Boolean);
    linhas.push(
      `Missões de hoje: ${feitas}/${missoes.length} concluídas${
        pendentes.length ? `; pendentes: ${pendentes.slice(0, 5).join('; ')}` : ''
      }.`,
    );
  } else {
    linhas.push('Missões de hoje: nenhuma.');
  }

  const treinos = asArray(c.semanaTreinos);
  linhas.push(
    treinos.length
      ? `Treinos recentes: ${treinos
          .map((t) => `${t.tipo ?? 'treino'}${t.duracaoMin != null ? ` ${t.duracaoMin}min` : ''}`)
          .join('; ')}.`
      : 'Treinos recentes: nenhum.',
  );

  const agenda = asArray(c.agendaProxima);
  linhas.push(
    agenda.length
      ? `Agenda próxima: ${agenda
          .slice(0, 5)
          .map(
            (e) =>
              `${e.titulo ?? 'evento'}${e.data ? ` em ${e.data}` : ''}${
                e.horario ? ` às ${e.horario}` : ''
              }`,
          )
          .join('; ')}.`
      : 'Agenda próxima: vazia.',
  );

  return linhas.join('\n');
}
