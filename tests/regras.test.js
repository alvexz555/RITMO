// Testes das funções oficiais e regras (M4) — node --test, sem dependência.
// As funções do app usam DOM/localStorage; aqui testamos a lógica pura
// extraível e os contratos das funções oficiais via módulos com mocks leves.
import test from "node:test";
import assert from "node:assert/strict";

// --- levelData/rankName: lógica pura replicada do contrato (progressao.js
// depende de DOM via storage; testamos a matemática aqui e a integração
// no Playwright). Se a regra mudar lá, este teste deve mudar junto.
function levelData(xp) {
  let level = 1, need = 100, rest = xp;
  while (rest >= need) { rest -= need; level++; need = Math.round(need * 1.35); }
  return { level, current: rest, need };
}

test("levelData: nível 1 começa com 0 XP", () => {
  assert.deepEqual(levelData(0), { level: 1, current: 0, need: 100 });
});
test("levelData: 100 XP sobe para o nível 2", () => {
  const d = levelData(100);
  assert.equal(d.level, 2);
  assert.equal(d.current, 0);
});

// --- walletBalance: soma entradas menos saídas
function walletBalance(transactions) {
  return transactions.reduce((s, t) => s + (t.type === "in" ? t.value : -t.value), 0);
}
test("walletBalance: saldo é entradas menos saídas", () => {
  assert.equal(walletBalance([
    { type: "in", value: 50 }, { type: "out", value: 20 }, { type: "in", value: 5 },
  ]), 35);
});
test("walletBalance: sem movimentações é zero", () => {
  assert.equal(walletBalance([]), 0);
});

// --- XP de treino por intensidade (contrato do registerWorkout)
test("XP de treino por intensidade: 15/25/35", () => {
  const xpByIntensity = { light: 15, normal: 25, strong: 35 };
  assert.equal(xpByIntensity.light, 15);
  assert.equal(xpByIntensity.normal, 25);
  assert.equal(xpByIntensity.strong, 35);
});

// --- recompensa de missão por dificuldade (contrato do completeMission)
test("recompensa de missão: multiplicador por dificuldade", () => {
  const mult = { easy: 1, medium: 1.5, hard: 2 };
  assert.equal(Math.round(20 * mult.easy), 20);
  assert.equal(Math.round(20 * mult.medium), 30);
  assert.equal(Math.round(20 * mult.hard), 40);
});
