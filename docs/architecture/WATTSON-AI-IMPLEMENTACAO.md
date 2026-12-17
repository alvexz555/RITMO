# Wattson AI no RITMO — implementação (17/12/2026)

Estado: implementado localmente em `~/workspace/ritmo-migracao/`, **sem push**,
`main` intacta, **`AI_ENABLED=false`**. Ativação é etapa separada, após
aprovação do Júnior. Para testar num aparelho: painel do Wattson →
"Ativar Wattson AI para teste neste aparelho" (opt-in explícito, local)
ou abrir com `?ai-teste=1`. Nada baixa sem autorização vendo o tamanho.

## Arquitetura implementada

- **Interface única** `src/ai/interface/wattson-ai.js` (`WattsonAI`): chat com
  streaming, mecanismo/modelo ativos, detecção, memória, contexto,
  ferramentas controladas, seleção auto/manual, download/substituição,
  offline e fallback. Independente de Ollama/WebLLM.
- **Adaptadores** `src/ai/engine/`: `webllm-engine.js` (real; import dinâmico
  preguiçoso de `https://esm.run/@mlc-ai/web-llm` só no download/load),
  `ollama-engine.js` (real; `localhost:11434`, `/api/tags|pull|chat|delete`),
  `rules-engine.js` (modo básico `localAnswer`, piso garantido),
  `think.js` (strip/stream-filter de `<think>`, nunca vaza nem vira tool call).
  Non-thinking padrão: `enable_thinking=false` + `/no_think` (WebLLM),
  `think:false` (Ollama).
- **Um modelo principal por aparelho** `src/ai/router/model_manager.js`:
  download só com `authorized:true`; substituição segura (baixa o novo,
  valida com chat curto, só então apaga o antigo; falha mantém o antigo);
  sem espaço p/ os dois, pede autorização p/ liberar. Registro em
  `meta.installedModel` da memória local.
- **Router** `ai_router.js` + `model_registry.js` (6 Qwen3: 0.6/1.7/4/8/14B e
  30B-A3B tag `qwen3:30b` a validar) + `hardware_detector.js` (WebGPU, RAM
  aprox., núcleos, storage/persistência, plataforma, PWA, rede, bateria,
  Ollama sondado só sob demanda; desconhecido = `null`, nada inventado,
  nada enviado ao Supabase) + `task_classifier.js` + `fallback_manager.js`
  (execução real de downgrade, nunca baixa). Três níveis: modelo principal
  → fallback compatível → regras. Tarefa complexa não baixa segundo modelo.
- **Memória** `src/ai/memory/index.js`: IndexedDB `ritmo-ai-memory` v2
  (history/prefs/summaries/meta), migração v1→v2 preservando histórico,
  fora do sync Supabase; apagar memória não apaga progresso nem desinstala
  o modelo; trocar de modelo não apaga conversa.
- **Bridge** somente-leitura adaptada ao state real + `contextToPrompt`.
- **Ferramentas**: catálogo autorizado preservado (sem addXP/addCoins/
  buyReward/deleteTransaction); `tools/executor.js` executa só via
  Guard (fail-closed, type-check) → confirmação → função oficial
  (`interface/app-handlers.js`: createMission/completeMission/
  registerWorkout/createEvent/consultas). Adaptador nunca executa ferramenta.
- **UI** `interface/ui.js` + painel na tela do companheiro: modo básico
  explícito, compatibilidade, só modelos compatíveis com tamanho,
  autorizar/cancelar download com progresso, parar geração, auto/manual,
  armazenamento ocupado, substituir/remover, ver/apagar memória,
  benchmark do modelo instalado.
- **Benchmark** `src/ai/benchmark/`: carga, TTFT, tokens/s, estabilidade,
  qualidade pt, tool calling, parâmetros, segurança, non-thinking
  (thinking medido separado se pedido); desempenho × inteligência
  operacional separados; suite sequencial um por vez, sem autorização não
  baixa, apaga após testar (salvo `keepModelId`). `peakMemoryMB: null`
  declarado (navegador não mede RAM do modelo).
- **HTML único preservado**: `tools/build-single-html.mjs` (sem
  dependências) gera `dist/ritmo-single.html` (280 KB, 35 módulos, CSS+JS
  embutidos). Externos de propósito: CDN Supabase (login/sync exigem rede)
  e WebLLM (só com autorização). PWA/SW é da versão hospedada (`sw.js`
  ritmo-v2).

## Testes executados

- `node --test "tests/*.test.js"`: **82/82 pass** (regras do app, router,
  engines com mocks WebLLM/Ollama, memória/bridge/executor/guard,
  benchmark/manager, fachada WattsonAI).
- Playwright/Chromium mobile 390×844, rede externa bloqueada (offline):
  versão modular e HTML único — painel em modo básico, chat respondendo
  por regras com selo "(modo básico por regras)", memória IndexedDB real
  gravando (2 mensagens), GG FIT com 14 treinos, sem page errors novos
  (só CDN Supabase bloqueada, pré-existente). Opt-in `?ai-teste=1`: painel
  lista só compatíveis (0.6B/1.7B/4B neste ambiente) com tamanhos e
  recomendado 1.7B, Ollama "não acessível (não é requisito)".

## Limitações honestas / pendente

- **Nenhum modelo real foi baixado nem inferência real executada** (sem
  autorização de download nesta etapa; ambiente sem Ollama e RAM livre
  mínima). WebLLM/Ollama estão implementados e testados com mocks —
  validação real é o benchmark nas duas trilhas.
- Cancelar download tem efeito imediato na UI em qualquer fase
  (detecção, download, validação, substituição): sai do estado
  "baixando", mostra "Download cancelado" + "Tentar de novo" e a
  conclusão tardia nunca instala nem vira "aprimorada". O engine
  WebLLM roda em Web Worker dedicado — cancelar encerra o worker
  (os bytes param com ele) e apaga o cache parcial
  (`deleteModelAllInfoInCache`); parcial nunca conta como instalado
  e retry espera a limpeza em fila, sem paralelo. Sem worker
  disponível, a criação na thread principal é abandonada: os bytes
  podem terminar em segundo plano, mas o engine tardio é descartado
  e o parcial limpo antes do retry — a UI avisa isso. Se a limpeza
  falhar, a UI avisa que arquivos temporários podem ter ficado sem
  bloquear novo download. O commit final (registrar o novo e apagar
  o antigo) desabilita o cancelar; antes dele, cancelar preserva o
  modelo antigo. Exceção: sem espaço, com autorização explícita p/
  liberar, o antigo sai antes do download (risco avisado na UI).
- Sonda Ollama de página HTTPS pode falhar por mixed-content/CORS
  (`OLLAMA_ORIGINS`) — validar no VAIO.
- RAM desconhecida (Safari) não exclui modelo grande na compatibilidade.
- Login Google/sync não exercitados aqui (sem rede/credenciais); código
  de auth não foi alterado.
- Ícones PWA 192/512 continuam pendentes (pré-existente).

## Próximas etapas (benchmark, com autorização de download)

1. **VAIO FE16 (Ollama)**: em etapas — 4B+8B (+1.7B) primeiro (~9 GB),
   14B/30B-A3B só se o 8B deixar dúvida. Non-thinking padrão.
2. **POCO X6 Pro (WebLLM)**: 0.6B → 1.7B no Wi-Fi; se o 0.6B travar a
   aba, não baixar o 1.7B.
3. Padrão por faixa só depois dos números; depois, decisão de ativação
   (`AI_ENABLED`) e publicação em branch → revisão → main.
