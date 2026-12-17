# RITMO · Migração estrutural M0–M6 — registro

Data: 2026-12-17 · Origem: `~/workspace/ritmo-saas/index.html` (2.819 linhas,
versão publicada, **não alterada**) · Destino: `~/workspace/ritmo-migracao/`
(branch/cópia separada; **nada publicado na main**).
Plano: `WATTSON-AI-PLANO.md` §2. Decisões aprovadas pelo Júnior: WebLLM motor
principal web/PWA + Ollama opcional desktop; Qwen3 1.7B web/celular, 4B
desktop, 8B/14B opcionais; memória da IA só local; migração antes de
ferramentas; IA gratuita fora do Premium.

Princípio: **mover sem reescrever**. O código movido é idêntico ao monolito;
só ganhou imports/exports e as substituições pontuais listadas abaixo.

## O que foi feito por etapa

- **M0 — Snapshot/checklist:** monolito preservado intacto em
  `ritmo-saas/`; checklist de regressão abaixo.
- **M1 — CSS:** `<style>` (linhas 10–322) fatiado por âncoras na ordem exata
  da cascata: `assets/css/themes.css` (`:root`), `base.css` (reset),
  `layout.css` (app/sidebar/topbar/nav/views), `components.css` (resto,
  incl. blocos GG FIT e login na ordem original). Concatenação dos 4
  arquivos = CSS original byte a byte (sha256 conferido).
- **M2 — JS em módulos ES:** `src/utils/` (helpers), `src/storage/state.js`
  (estado inicial/carga/save/toast), `src/services/supabase.js` (conta,
  login e-mail/Google, sync — lógica **não alterada**, só movida),
  `src/core/context.js` (estado compartilhado + runtime), 
  `src/core/progressao.js` (dia/XP/nível/microcoins), `src/core/ui.js`
  (navegação/modal/render/backup/settings), `src/modules/` (`missoes.js`,
  `ggfit.js`, `agenda.js`, `financas.js`, `revisao.js`, `chat.js`),
  `src/main.js` (entrada: registra runtime, expõe handlers de `onclick`
  inline em `window`, inicializa igual ao monolito).
  - Estado global virou live binding: módulos importam `{ state }` de
    `context.js`; trocas de objeto (nuvem/import/reset) via `setState()`.
  - Chamadas cruzadas que criariam ciclo (render↔módulos, save, confirm,
    go, queueCloudSave, syncDay, checkAchievements) passam por
    `runtime.*`, registrado no `main.js`.
- **M3 — Funções oficiais nomeadas:** `createMission`, `createEvent`,
  `createTransaction`, `createReward` extraídas dos handlers inline com a
  mesma regra/validação; formulários chamam as funções. Prontas para a IA
  usar depois (com confirmação via Guard).
- **M4 — Testes:** `tests/` com `node --test` (sem dependência):
  `regras.test.js` (nível, saldo, XP de treino, recompensa de missão),
  `ai-guard.test.js`, `ai-router.test.js`, `ai-bridge.test.js`.
  Rodar: `node --test "tests/*.test.js"`.
- **M5 — PWA:** `manifest.webmanifest` + `sw.js` (cache versionado
  `ritmo-v1`, network-first no HTML, cache-first nos assets do domínio,
  CDN/API fora do cache; registro no `main.js`). Sem ícones ainda —
  Chrome não oferece instalação completa até existirem 192/512.
- **M6 — `src/ai/` esqueleto:** `engine/` (contrato + stubs WebLLM/Ollama),
  `bridge/` (resumo de contexto, única porta IA↔RITMO), `memory/`
  (IndexedDB local), `tools/` (catálogo declarativo; **não existem**
  ferramentas addXP/addCoins/buyReward/deleteTransaction), `guard/`
  (validação/confirmação reais sobre o catálogo), `router/`
  (`ai_router`, `model_registry`, `hardware_detector`, `task_classifier`,
  `model_benchmark`, `fallback_manager`). `AI_ENABLED=false`; nenhum modelo
  baixado, nenhuma IA ligada.

## Substituições pontuais no código movido (auditáveis)

1. `let state=loadState();` → `setState(loadState());`
2. `state = X` (nuvem ×2, import, reset) → `setState(X)`
3. `confirmCallback = ...` → `setConfirmCallback(...)`
4. Chamadas cruzadas → `runtime.*` (lista acima)
5. Handlers de criação → chamam as funções oficiais M3
Nenhuma regra de negócio, valor de XP/microcoin ou lógica de auth/sync mudou.

## Checklist de regressão

Testado localmente (http.server + Chromium headless, viewport 390×844):
- [x] App carrega, título e estado inicial corretos
- [x] GG FIT lista os 14 treinos; detalhe abre; concluir registra
      (+15 XP, +3 MC no treino leve) e entra no histórico
- [x] Criar missão pelo formulário (createMission) e concluir
      (XP/microcoins pela regra oficial)
- [x] Navegação por todas as 10 telas sem erro novo de console
      (erros vistos: CDN Supabase sem rede neste ambiente — pré-existente;
      favicon 404)
- [x] `node --test`: 28/28 testes passando
- [ ] Login e-mail/senha, login Google, vinculação e sync na nuvem —
      **não exercitáveis aqui** (sem rede/credenciais); código de auth só
      foi movido, não alterado. Validar no celular real antes de publicar.
- [ ] PWA instalável (faltam ícones) e offline total após 1ª visita

## Rollback

A versão publicada continua sendo o monolito em `ritmo-saas/` (main).
Rollback = simplesmente não publicar a migração; se publicada um dia,
rollback é voltar o commit anterior (o monolito fica no histórico).

## O que falta para publicar

1. Aprovação do Júnior.
2. Validação de login Google + sync no celular real com a estrutura nova.
3. Ícones PWA 192/512 (opcional para publicar, necessário p/ instalar).
4. Push da estrutura para o repo (branch separada → revisão → main),
   mantendo o monolito no histórico para rollback.
