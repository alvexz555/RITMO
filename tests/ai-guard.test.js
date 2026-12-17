/**
 * tests/ai-guard.test.js — AI Guard + catálogo de ferramentas.
 * Roda com: node --test tests/  (sem dependência externa)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { validateToolCall, requiresConfirmation, getGuardLog, clearGuardLog } from '../src/ai/guard/index.js';
import { TOOLS, FORBIDDEN_TOOLS, getTool } from '../src/ai/tools/index.js';

test('guard rejeita ferramenta desconhecida', () => {
  const result = validateToolCall({ name: 'apagar_tudo', arguments: {} });
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /desconhecida/);
});

test('guard rejeita addXP e as demais proibidas por design', () => {
  for (const name of ['addXP', 'addCoins', 'buyReward', 'deleteTransaction']) {
    const result = validateToolCall({ name, arguments: { amount: 100 } });
    assert.equal(result.ok, false, `${name} deveria ser rejeitada`);
    assert.match(result.errors.join(' '), /proibida/);
  }
  // E elas nem existem no catálogo:
  for (const name of FORBIDDEN_TOOLS) assert.equal(getTool(name), null);
});

test('guard rejeita escrita direta em xp/coins via parâmetros', () => {
  const result = validateToolCall({
    name: 'concluir_missao',
    arguments: { missaoId: 'm1', xp: 9999 },
  });
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /escrita direta proibida/);
});

test('escrita e sensível exigem confirmação; leitura não', () => {
  assert.equal(requiresConfirmation('criar_missao'), true);
  assert.equal(requiresConfirmation('registrar_treino'), true);
  assert.equal(requiresConfirmation('concluir_missao'), true);
  assert.equal(requiresConfirmation('consultar_financas'), true);
  assert.equal(requiresConfirmation('consultar_missoes'), false);
  assert.equal(requiresConfirmation('consultar_progressao'), false);
  // Desconhecida: fail-closed
  assert.equal(requiresConfirmation('nao_existe'), true);
});

test('guard aceita leitura válida sem exigir confirmação', () => {
  const result = validateToolCall({ name: 'consultar_missoes', arguments: { filtro: 'hoje' } });
  assert.equal(result.ok, true);
  assert.equal(result.requiresConfirmation, false);
  assert.deepEqual(result.errors, []);
});

test('guard aceita escrita válida, mas marcando confirmação', () => {
  const result = validateToolCall({ name: 'criar_missao', arguments: { titulo: 'Estudar' } });
  assert.equal(result.ok, true);
  assert.equal(result.requiresConfirmation, true);
});

test('guard rejeita escrita sem parâmetro obrigatório', () => {
  const result = validateToolCall({ name: 'criar_missao', arguments: {} });
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /obrigatório/);
});

test('catálogo tem as 10 ferramentas declaradas, todas com handler null', () => {
  assert.equal(TOOLS.length, 10);
  for (const tool of TOOLS) {
    assert.equal(tool.handler, null, `${tool.name}: handler deve nascer null`);
    assert.ok(['leitura', 'escrita', 'sensivel'].includes(tool.risk));
    assert.equal(tool.parameters.type, 'object');
  }
});

test('guard mantém log local das decisões', () => {
  clearGuardLog();
  validateToolCall({ name: 'consultar_agenda', arguments: {} });
  validateToolCall({ name: 'addXP', arguments: {} });
  const log = getGuardLog();
  assert.equal(log.length, 2);
  assert.equal(log[0].ok, true);
  assert.equal(log[1].ok, false);
});
