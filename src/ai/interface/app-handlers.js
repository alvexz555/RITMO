/**
 * src/ai/interface/app-handlers.js — Liga as ferramentas do Wattson às
 * FUNÇÕES OFICIAIS do RITMO. É o único lugar onde a IA encosta no app,
 * e só depois de Guard + confirmação (tools/executor.js).
 *
 * Nenhum handler altera XP/microcoins/saldo direto: concluir missão e
 * registrar treino chamam completeMission/registerWorkout, que são as
 * funções oficiais que concedem recompensa pelas regras do app.
 */
import { state } from '../../core/context.js';
import { levelData } from '../../core/progressao.js';
import { createMission, completeMission, isDone } from '../../modules/missoes.js';
import { registerWorkout, workoutsThisWeek } from '../../modules/ggfit.js';
import { createEvent } from '../../modules/agenda.js';
import { walletBalance } from '../../modules/financas.js';
import { achievementList } from '../../modules/revisao.js';
import { DAY } from '../../utils/index.js';

const WORKOUT_TYPES = ['full', 'upper', 'lower', 'core', 'cardio', 'mobility'];
const INTENSITIES = ['light', 'normal', 'strong'];

function guessWorkoutType(raw) {
  const t = String(raw ?? '').toLowerCase();
  if (WORKOUT_TYPES.includes(t)) return t;
  if (/perna|inferior|agach/.test(t)) return 'lower';
  if (/bra[çc]o|peito|costa|superior|muscula/.test(t)) return 'upper';
  if (/abd|core|prancha/.test(t)) return 'core';
  if (/corr|cardio|hiit|polichinelo/.test(t)) return 'cardio';
  if (/along|mobilidade|yoga/.test(t)) return 'mobility';
  return 'full';
}

/** @returns {object} handlers por nome de ferramenta do catálogo */
export function createAppHandlers() {
  return {
    consultar_missoes({ filtro = 'todas' } = {}) {
      const today = DAY();
      let missions = state.missions ?? [];
      if (filtro === 'hoje' || filtro === 'pendentes') {
        missions = missions.filter((m) => !isDone(m, today));
      } else if (filtro === 'concluidas') {
        missions = missions.filter((m) => isDone(m, today));
      }
      return missions.slice(0, 20).map((m) => ({
        id: m.id, titulo: m.title, dificuldade: m.difficulty,
        xp: m.xp, concluidaHoje: isDone(m, today),
      }));
    },

    criar_missao({ titulo, descricao } = {}) {
      const mission = createMission({ title: titulo });
      if (!mission) return { ok: false, erro: 'título vazio' };
      return { ok: true, id: mission.id, titulo: mission.title, descricao: descricao ?? null };
    },

    concluir_missao({ missaoId } = {}) {
      const mission = (state.missions ?? []).find((m) => m.id === missaoId)
        ?? (state.missions ?? []).find(
          (m) => m.title.toLowerCase() === String(missaoId ?? '').toLowerCase(),
        );
      if (!mission) return { ok: false, erro: 'missão não encontrada' };
      if (isDone(mission)) return { ok: false, erro: 'missão já concluída hoje' };
      completeMission(mission.id); // função oficial: é ela que concede XP/MC
      return { ok: true, id: mission.id, titulo: mission.title };
    },

    consultar_ggfit({ periodo = 'semana' } = {}) {
      const workouts = state.workouts ?? [];
      const list = periodo === 'semana' ? workoutsThisWeek() : workouts.slice(-20);
      return {
        totalRegistrados: workouts.length,
        treinos: list.map((w) => ({
          nome: w.name, tipo: w.type, data: w.date, minutos: w.minutes,
        })),
      };
    },

    registrar_treino({ tipo, duracaoMin } = {}) {
      const minutes = Math.min(240, Math.max(1, Number(duracaoMin) || 20));
      registerWorkout({
        type: guessWorkoutType(tipo),
        intensity: INTENSITIES.includes(tipo) ? tipo : 'normal',
        minutes,
        name: String(tipo ?? 'Treino'),
      }); // função oficial: XP/MC pelas regras do GG FIT
      return { ok: true, tipo: guessWorkoutType(tipo), minutos: minutes };
    },

    consultar_agenda({ dias = 7 } = {}) {
      const today = DAY();
      const limit = new Date(Date.now() + Number(dias || 7) * 86400000)
        .toISOString().slice(0, 10);
      return (state.events ?? [])
        .filter((e) => e.date >= today && e.date <= limit)
        .sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`))
        .slice(0, 20)
        .map((e) => ({ id: e.id, titulo: e.title, data: e.date, horario: e.time || null }));
    },

    criar_evento({ titulo, inicio } = {}) {
      const raw = String(inicio ?? '');
      const date = raw.slice(0, 10);
      const time = raw.length > 10 ? raw.slice(11, 16) : '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return { ok: false, erro: 'data inválida (use AAAA-MM-DD)' };
      }
      const event = createEvent({ title: titulo, date, time });
      if (!event) return { ok: false, erro: 'não foi possível criar o evento' };
      return { ok: true, id: event.id, titulo: event.title, data: event.date };
    },

    consultar_progressao() {
      const level = levelData(state.xp);
      return {
        nivel: level.level, xp: state.xp,
        xpNoNivel: level.current, xpProximoNivel: level.needed,
        streak: state.streak, hp: state.hp,
      };
    },

    consultar_conquistas() {
      const unlocked = new Set(state.achievements ?? []);
      return achievementList.map((a) => ({
        id: a.id, nome: a.name, desbloqueada: unlocked.has(a.id),
      }));
    },

    consultar_financas() {
      // Somente leitura e resumido: saldo + contagem, sem expor lançamentos.
      return {
        saldoMicrocoins: walletBalance(),
        totalLancamentos: (state.transactions ?? []).length,
        compras: (state.purchases ?? []).length,
      };
    },
  };
}
