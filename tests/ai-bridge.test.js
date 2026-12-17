/**
 * tests/ai-bridge.test.js — AI Bridge (buildContext) + flag da IA.
 * Roda com: node --test tests/  (sem dependência externa)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildContext } from '../src/ai/bridge/index.js';
import { AI_ENABLED, initAI } from '../src/ai/index.js';

const hoje = new Date().toISOString().slice(0, 10);

function stateFake() {
  return {
    perfil: { nome: 'Júnior', nivel: 7, email: 'nao-deve-vazar@example.com' },
    nivel: 7,
    xp: 1250,
    saldo: 340,
    missoes: [
      { id: 'm1', titulo: 'Estudar', data: hoje, concluida: false },
      { id: 'm2', titulo: 'Ler', data: hoje, concluida: true },
      { id: 'm3', titulo: 'Antiga', data: '2000-01-01', concluida: false },
    ],
    treinos: [
      { tipo: 'musculação', data: hoje, duracaoMin: 60 },
      { tipo: 'corrida', data: hoje, duracaoMin: 30 },
    ],
    agenda: [
      { id: 'e1', titulo: 'Dentista', inicio: `${hoje}T15:00:00` },
      { id: 'e2', titulo: 'Passado', inicio: '2000-01-01T10:00:00' },
    ],
    // Coisas que nunca podem ir para a IA:
    token: 'segredo',
    addXP: () => {},
    salvarTudo: () => {},
  };
}

test('buildContext devolve resumo com perfil, missões de hoje, treinos, agenda, XP e saldo', () => {
  const ctx = buildContext(stateFake());
  assert.equal(ctx.perfil.nome, 'Júnior');
  assert.equal(ctx.perfil.nivel, 7);
  assert.deepEqual(ctx.missoesHoje.map((m) => m.id), ['m1', 'm2']);
  assert.equal(ctx.semanaTreinos.length, 2);
  assert.deepEqual(ctx.agendaProxima.map((e) => e.id), ['e1']);
  assert.deepEqual(ctx.progressao, { nivel: 7, xp: 1250 });
  assert.deepEqual(ctx.saldo, { microcoins: 340 });
});

test('buildContext não expõe escrita nem campos fora do resumo', () => {
  const ctx = buildContext(stateFake());
  const serialized = JSON.stringify(ctx);
  assert.ok(!serialized.includes('segredo'), 'token não pode vazar');
  assert.ok(!serialized.includes('nao-deve-vazar'), 'e-mail não pode vazar');
  assert.equal(ctx.addXP, undefined);
  assert.equal(ctx.salvarTudo, undefined);

  // Nenhuma função em lugar nenhum do resumo:
  const hasFunction = (value) =>
    typeof value === 'function' ||
    (value && typeof value === 'object' && Object.values(value).some(hasFunction));
  assert.equal(hasFunction(ctx), false);
});

test('resumo é congelado e não muta o state original', () => {
  const state = stateFake();
  const ctx = buildContext(state);
  assert.ok(Object.isFrozen(ctx));
  assert.ok(Object.isFrozen(ctx.missoesHoje));
  assert.throws(() => {
    ctx.progressao.xp = 999999;
  }, TypeError);
  assert.equal(state.xp, 1250);
  assert.equal(state.missoes.length, 3);
});

test('buildContext aguenta state vazio/ausente sem quebrar', () => {
  for (const input of [undefined, null, {}]) {
    const ctx = buildContext(input);
    assert.deepEqual(ctx.missoesHoje, []);
    assert.deepEqual(ctx.agendaProxima, []);
    assert.equal(ctx.progressao.xp, null);
  }
});

test('IA nasce desligada e initAI é no-op com a flag off', () => {
  assert.equal(AI_ENABLED, false);
  const result = initAI();
  assert.equal(result.enabled, false);
  assert.equal(result.initialized, false);
});
