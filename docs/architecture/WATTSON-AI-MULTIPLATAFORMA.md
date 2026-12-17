# Wattson AI no RITMO — Arquitetura multiplataforma

> **Status:** arquitetura proposta para aprovação. **Nada foi implementado,
> baixado ou alterado** nesta etapa: nenhum código, nenhuma dependência,
> nenhuma mudança na estrutura modular atual nem na branch `main`.
>
> **Data:** 2026-12-17 · **Correção de arquitetura do Júnior (antes do
> benchmark):** o RITMO **nasce multiplataforma** — não é "desktop primeiro,
> celular depois". A mesma interface de IA roda em qualquer dispositivo; o
> que muda por plataforma é só o **adaptador de execução** por baixo dela.
>
> **Base:** `WATTSON-AI-PLANO.md` (auditoria + plano), `MIGRACAO.md`
> (migração M0–M6 concluída e promovida; login Google + sync validados no
> celular) e o esqueleto atual em `src/ai/` (IA desligada,
> `AI_ENABLED=false`, nenhum modelo baixado).
>
> **Regras permanentes (não negociáveis):** IA 100% local, gratuita, sem API
> paga nem cota, offline após o download do modelo; IA **nunca** altera XP,
> saldo, compras, recompensas ou registros financeiros diretamente — só
> pelas funções oficiais do RITMO, com confirmação nas ações sensíveis;
> memória da IA só local, fora do sync do Supabase; IA fora do Premium.

---

## 1. Princípio: nasce multiplataforma

O erro que esta correção evita: construir o Wattson AI pensando no desktop
(Ollama, modelo grande, RAM sobrando) e depois "adaptar" para o celular —
onde WebGPU pode não existir, a aba tem teto de memória, a bateria importa
e o download é em dados móveis. Adaptar depois significa reescrever
interface, roteamento e fallback sob pressão.

O desenho correto, desde o primeiro dia:

1. **Uma interface de IA só**, independente do dispositivo. A tela de chat,
   as ferramentas, a memória e o contexto são os mesmos no celular, no PWA
   instalado e no desktop. O usuário conversa com o mesmo Wattson.
2. **Adaptadores de execução separados** por baixo dessa interface:
   - **Mobile / web:** WebLLM sobre WebGPU, dentro do navegador/PWA.
   - **Desktop:** Ollama local do usuário, como conector.
   - **Sem modelo:** chat por regras atual (`localAnswer`), que continua
     existindo como piso garantido em qualquer aparelho.
3. **Detecção de capacidades** antes de prometer qualquer coisa: o app
   descobre o que o aparelho aguenta e só então oferece modelo.
4. **Roteador** que escolhe modelo e mecanismo por RAM, GPU, desempenho
   medido e compatibilidade — não por "plataforma" como rótulo fixo.
5. **Fallback em duas dimensões:** entre modelos (maior → menor) **e** entre
   mecanismos (Ollama → WebLLM → regras), sem perder a conversa.
6. **Memória e contexto independentes do provedor:** o histórico é do
   RITMO, num formato próprio, local. Trocar de modelo ou de mecanismo não
   troca de assistente.
7. **PWA e offline como requisito de nascimento**, não como fase tardia:
   app em cache, modelo baixado com consentimento, conversa funcionando sem
   internet depois do download.

Consequência prática: **nenhuma funcionalidade da IA pode depender de um
mecanismo específico.** Se um recurso só funciona via Ollama, ele ou ganha
equivalente no WebLLM/regras, ou entra como melhoria opcional claramente
sinalizada na UI — nunca como caminho único.

---

## 2. Interface única da IA e adaptadores de execução

### 2.1 O contrato que o app enxerga

O resto do RITMO (tela de chat, módulos, UI) conhece **uma** fachada, e
nada além dela:

```
WattsonAI
├── chat(mensagem)            → resposta em streaming + possíveis tool calls
├── capabilities()            → o que este aparelho/mecanismo consegue agora
├── status()                  → mecanismo ativo, modelo ativo, offline?, baixado?
├── memory                    → histórico, preferências, ver/apagar
└── settings                  → automático/manual, modelo fixado, baixar/apagar modelo
```

Por baixo da fachada, o fluxo de uma mensagem é sempre o mesmo, em qualquer
plataforma:

```
usuário → task_classifier → ai_router (modelo + mecanismo)
        → bridge.buildContext(state)  [resumo somente-leitura]
        → memory (histórico + preferências, formato próprio)
        → engine.chat(messages, tools)  [adaptador: WebLLM | Ollama | regras]
        → guard.validateToolCall(...)   [toda tool call passa aqui]
        → confirmação do usuário (escrita/sensível)
        → função oficial do RITMO (createMission, completeMission, ...)
        → resposta + registro na memória local
```

Ferramentas, Guard, Bridge e Memória são **idênticos** nas duas plataformas.
Só o `engine.chat(...)` muda de implementação.

### 2.2 O contrato do adaptador (engine)

Todo adaptador implementa o mesmo contrato — é o que já está esboçado em
`src/ai/engine/index.js` (`BaseAIEngine` + `validateEngine`):

| Método | Contrato |
|---|---|
| `chat(messages, tools)` | Recebe mensagens no formato próprio do RITMO (papel + texto) e o catálogo de ferramentas; devolve texto (streaming quando o mecanismo suporta) e/ou tool calls **propostas** — nunca executadas pelo adaptador. |
| `load(model)` | Prepara o modelo (baixar se preciso, com consentimento prévio da UI; carregar na memória). Reporta progresso. |
| `unload()` | Libera a memória do modelo sem apagar conversa nem pesos baixados. |
| `capabilities()` | Descritor honesto: mecanismo, streaming, tool calling, offline, requisitos (ex.: `requiresWebGPU`). |

Regras do contrato:

- O adaptador **não conhece o `state`** do RITMO, não executa ferramenta,
  não escreve em XP/saldo/compras. Ele só transforma mensagens em texto e
  propostas de tool call. Quem valida é o Guard; quem executa é a função
  oficial.
- Erros são **tipados e esperados** (sem WebGPU, OOM, Ollama fora do ar,
  timeout, modelo não baixado) para o `fallback_manager` reagir — nunca
  exceção genérica que derruba o chat.
- O formato de mensagens e de tool call é **do RITMO**; cada adaptador
  traduz para o formato do seu mecanismo (API estilo OpenAI do WebLLM,
  API HTTP do Ollama) e traduz a resposta de volta. Nenhum formato de
  fornecedor vaza para o resto do app.

### 2.3 Os três adaptadores

**a) Mobile/web — WebLLM/WebGPU** (`engine/webllm-engine.js`)
Roda dentro do navegador/PWA, em Web Worker para não travar a UI. Pesos do
modelo ficam no armazenamento do navegador (Cache API/IndexedDB, gerenciado
pelo WebLLM). É o caminho padrão no celular e também funciona no desktop
com navegador compatível. Modelos práticos: 0.6B e 1.7B (4B só como teto
em aparelho forte, sujeito ao benchmark).

**b) Desktop — Ollama** (`engine/ollama-engine.js`)
Conector para um Ollama **já instalado pelo usuário** na própria máquina
(`localhost:11434`). Permite modelos maiores (4B, 8B, 14B e, a avaliar,
30B-A3B) sem o teto de memória da aba. É **opcional e detectado em
runtime**: se não houver Ollama acessível, o app nem mostra a opção como
quebrada — simplesmente usa WebLLM ou regras. Nunca é pré-requisito para a
IA funcionar.

**c) Sem modelo — regras** (chat atual, `localAnswer`)
Não é um "engine" de IA, mas entra na arquitetura como adaptador de piso:
responde por regras/palavra-chave, sem download, sem GPU, em qualquer
aparelho, inclusive offline e em navegador antigo. A UI deixa claro quando
quem respondeu foi o modo básico — sem fingir que é o modelo.

Um quarto adaptador futuro (MLC/llama.cpp nativo, se um dia houver app
Android) entra pelo mesmo contrato, sem tocar na interface — é exatamente
para isso que o contrato existe. Não é escopo agora.

---

## 3. Detecção de capacidades do dispositivo

Antes de oferecer download ou prometer desempenho, o app monta um retrato
do aparelho (`router/hardware_detector.js`, já esboçado). O que dá para
detectar **de verdade** no navegador — e o que não dá:

| Capacidade | Como detectar | Confiabilidade / limitação honesta |
|---|---|---|
| WebGPU presente | `navigator.gpu` + `requestAdapter()` | Presença ≠ desempenho. Adapter pode existir e ser lento, ou falhar ao criar device. Só o benchmark local (§8) mede de verdade. |
| RAM do aparelho | `navigator.deviceMemory` | **Aproximado e com teto** (valores discretos, ex.: 0.5/1/2/4/8; acima disso reporta 8 mesmo com 32 GB). Não existe no Safari/Firefox. Serve como ordem de grandeza, nunca como número exato. |
| Núcleos de CPU | `navigator.hardwareConcurrency` | Existe na maioria; diz núcleos lógicos, não velocidade. |
| Armazenamento livre | `navigator.storage.estimate()` | Estimativa de quota do navegador, não do disco. Quota varia por navegador e pode encolher sob pressão. |
| Persistência | `navigator.storage.persist()` / `persisted()` | Pedir não garante conceder; sem persistência, o navegador pode despejar modelo e memória. |
| Plataforma / PWA | `matchMedia('(display-mode: standalone)')`, user agent | User agent é sinal fraco (pode mentir); usar só para adaptar texto da UI, nunca para decidir capacidade sozinho. |
| Rede | `navigator.onLine`, `navigator.connection` (tipo/efetivo, onde existe) | `onLine` diz "há rede", não "há internet boa". `connection` não existe no Safari. Download grande pede consentimento de qualquer forma. |
| Bateria | `navigator.getBattery()` (onde existe) | Suporte parcial (Chrome/Android); ausente no Safari/Firefox. Útil para adiar download/inferência pesada, nunca como trava dura. |
| Ollama acessível | Tentativa de conexão local com timeout curto | Só funciona se o usuário instalou, liberou a origem e o navegador permitir página HTTPS → `localhost` (ver §7). Falha de detecção = "não disponível", sem erro para o usuário. |

**O que não dá para detectar** (e a arquitetura assume isso em vez de
fingir): RAM livre real no momento, velocidade real da GPU, se a aba vai
ser descartada pelo sistema, temperatura do aparelho. Por isso a detecção
só **filtra o impossível** (sem WebGPU → sem WebLLM; quota menor que o
download → não oferece); a escolha fina vem do **desempenho medido**
(benchmark local, §4 e §8) e do fallback quando a realidade discordar da
estimativa.

O retrato é **local e efêmero**: serve para rotear, não é fingerprint, não
sai do aparelho e não vai para o Supabase.

---

## 4. AI Router: seleção por capacidade, não por rótulo

O roteador (`router/ai_router.js`, já esboçado com `routeTask`) decide, por
solicitação, **modelo + mecanismo**. Entradas:

1. **Tipo de tarefa** (`task_classifier`): conversa, consulta, ação,
   análise, planejamento. Tarefa simples pede modelo leve; análise e
   planejamento pedem o maior modelo viável.
2. **Capacidades detectadas** (§3): WebGPU, RAM aproximada, quota de
   armazenamento, plataforma.
3. **Desempenho medido** (`model_benchmark`): tokens/s, tempo até a
   primeira resposta e acerto de tool calling **neste aparelho**, guardados
   localmente. Estimativa de catálogo abre a porta; medição decide.
4. **Compatibilidade e disponibilidade:** modelo baixado? mecanismo
   acessível agora? (Ollama pode estar desligado hoje e ligado amanhã.)
5. **Preferência do usuário:** automático (padrão) ou modelo/mecanismo
   fixado manualmente nas configurações. Seleção manual sempre vence o
   automático — e se o fixado ficar indisponível, o fallback assume e a UI
   avisa, em vez de travar.

### 4.1 `model_registry` por faixa

Catálogo local e versionado (`router/model_registry.js`): cada modelo
declara id, família/tamanho, mecanismos que o executam, tamanho de
download, RAM estimada, suporte a tool calling, faixa e tarefas
recomendadas. Faixas de nascimento (sujeitas ao benchmark das duas trilhas,
§8):

| Faixa | Modelo | Mecanismo | Onde faz sentido |
|---|---|---|---|
| Piso | — (regras) | `localAnswer` | Qualquer aparelho, sem download |
| Leve | Qwen3 0.6B | WebLLM (Ollama também) | Celular fraco, respostas curtas/classificação; tool calling não confiável |
| Mobile padrão | Qwen3 1.7B | WebLLM | Celular/PWA com WebGPU |
| Desktop padrão | Qwen3 4B | Ollama ou WebLLM forte | Notebook/desktop; teto realista do navegador |
| Desktop forte | Qwen3 8B / 14B | Ollama | PC com RAM/GPU de sobra (ex.: VAIO 32 GB) |
| A avaliar | Qwen3 30B-A3B (MoE) | Ollama | Só trilha desktop do benchmark; entra no registry se o resultado justificar |

Os números de download/RAM do registry são **estimativas de planejamento**
(quantização muda o tamanho real) até o benchmark medir. O registry atual
já declara 0.6B–14B; o 30B-A3B ainda **não** está nele e só entra com dado
da trilha VAIO (§9).

### 4.2 Memória e contexto compartilhados, independentes do provedor

- **Histórico, preferências e resumos** vivem em IndexedDB local
  (`memory/`, banco `ritmo-ai-memory`), num **formato próprio do RITMO**
  (papel, texto, timestamp, metadados) — não no formato do WebLLM nem do
  Ollama. Qualquer adaptador recebe o mesmo histórico traduzido.
- **Contexto do app** não é memória: é o resumo somente-leitura que a
  Bridge monta a cada conversa a partir do estado atual (missões de hoje,
  semana de treinos, agenda próxima, nível/XP, saldo). O modelo lê o dado
  real em vez de "lembrar" — e esse resumo é idêntico nas duas plataformas.
- **Identidade única:** trocar de modelo ou de mecanismo no meio da
  conversa não troca de assistente nem perde o fio. A UI mostra quem
  respondeu (modelo/mecanismo), por transparência.
- **Fora do sync:** memória da IA não entra no blob `state` nem no
  Supabase. É dado sensível, grande e do aparelho. Apagar memória ≠ apagar
  progresso; são bancos separados, com tela de ver/apagar. Sincronizar
  memória entre aparelhos seria decisão futura explícita — não nasce
  sincronizando.

---

## 5. Fallback entre modelos e entre mecanismos

Fallback é comportamento normal, não tela de erro. Duas dimensões:

**Entre modelos (mesmo mecanismo):**
`4B → 1.7B → 0.6B` quando o maior não couber, der OOM, estourar timeout ou
errar ferramenta repetidamente. É o `planDowngrade` já esboçado em
`router/fallback_manager.js`, que preserva a conversa por construção
(histórico e contexto não dependem do modelo).

**Entre mecanismos:**
- **Desktop:** Ollama indisponível (desligado, sem modelo, origem não
  liberada) → WebLLM com o maior modelo que couber → regras.
- **Mobile/web:** WebLLM inviável (sem WebGPU, OOM de aba, modelo não
  baixado) → modelo menor → regras.
- **Qualquer plataforma:** nenhum modelo baixado → regras + convite claro
  para baixar, mostrando tamanho e o que muda. Nunca um chat morto.

Regras do fallback:

1. **A conversa nunca se perde** numa troca: histórico local + resumo da
   Bridge são remontados para o próximo adaptador.
2. **A troca é visível, não silenciosa:** a UI indica o mecanismo/modelo
   ativo e avisa quando caiu de nível ("Ollama não respondeu; usando o
   modelo do navegador"). Esconder degradação quebra confiança.
3. **Sem loop de tentativa:** cada degrau é tentado uma vez por solicitação;
   falha repetida desce o degrau e registra localmente para o roteador
   aprender (desempenho medido, §4).
4. **Tool call em andamento não executa pela metade:** se o mecanismo cair
   depois de propor uma ação e antes da confirmação, nada é executado; a
   proposta morre com a tentativa e o usuário pode repetir o pedido.
5. **Subir de nível também é fallback ao contrário:** se o Ollama voltar ou
   um modelo maior for baixado, o roteador pode voltar a usá-lo na próxima
   solicitação — sem reiniciar o app.

---

## 6. PWA e funcionamento offline

- **App offline:** manifest + service worker já nasceram na migração (M5:
  cache versionado, network-first no HTML, cache-first nos assets do
  domínio, CDN/API fora do cache). Falta ícone 192/512 para instalação
  completa — pendência conhecida, não bloqueia a arquitetura.
- **Modelo sob demanda, com consentimento:** nada baixa sozinho. A UI
  mostra modelo recomendado para o aparelho, tamanho do download, espaço
  necessário e o que ele habilita; o usuário confirma. Preferência por
  Wi-Fi quando a rede for detectável como móvel; download com progresso e
  retomada quando o mecanismo suportar.
- **Onde o peso fica:** no armazenamento do navegador/PWA (Cache
  API/IndexedDB gerenciados pelo WebLLM) no mobile/web; no disco do
  usuário, gerenciado pelo próprio Ollama, no desktop. O RITMO guarda só
  metadados locais (qual modelo, tamanho, quando baixou, benchmark).
- **Um modelo por padrão:** baixar outro libera o anterior, salvo o usuário
  escolher manter mais de um (espaço é dele; a UI mostra o custo).
- **Offline de verdade depois do download:** conversa, memória,
  ferramentas e regras do app funcionam sem internet. O que continua
  precisando de rede é o que já precisava: login/sync do Supabase. IA
  offline não finge sync feito.
- **Perda de armazenamento é tratada, não é desastre:** se o navegador
  despejar modelo/memória sob pressão de quota, o app volta ao modo regras
  e oferece re-download guiado. Pedir `storage.persist()` reduz a chance;
  não elimina.

---

## 7. Limitações honestas por plataforma

**Mobile / web (WebLLM/WebGPU)**
- **WebGPU não é universal.** Chrome/Android recentes são o caminho bom;
  Firefox e Safari têm suporte parcial ou atrás de flag, e parte dos
  celulares simplesmente não tem. Sem WebGPU, não há modelo no navegador —
  o piso é o modo regras, e a UI diz isso sem rodeio.
- **Teto de memória da aba.** O sistema pode descartar a aba/PWA com modelo
  grande + contexto longo. Contexto curto, modelo por faixa e fallback
  mitigam; não eliminam. 4B no navegador é teto otimista, não padrão.
- **Bateria e aquecimento.** Inferência local em celular esquenta e drena.
  Respostas curtas por padrão, botão de parar geração e modelo leve são
  parte do desenho, não enfeite.
- **Download grande em dados móveis** (0,5–1,4 GB nas faixas mobile) é
  inviável sem aviso: consentimento, tamanho na tela e preferência por
  Wi-Fi são obrigatórios.
- **Quota de armazenamento** do navegador pode despejar pesos e memória
  (§6). PWA instalado e persistência concedida ajudam; nada garante.
- **iOS/Safari é o caso mais fraco:** WebGPU limitado, `deviceMemory` e
  `connection` ausentes, quota mais apertada e despejo mais agressivo.
  Expectativa honesta para iPhone: modo regras ou modelo leve, conforme o
  benchmark — não prometer paridade com Android/Chrome.

**Desktop (Ollama)**
- **Exige instalação pelo usuário.** O RITMO não instala Ollama nem modelo
  por ele; no máximo detecta e orienta. Quem não instalar usa WebLLM.
- **CORS/origem:** página do RITMO (HTTPS, GitHub Pages) falando com
  `http://localhost:11434` esbarra em CORS (`OLLAMA_ORIGINS`) e nas regras
  de rede privada/mixed content do navegador. É configurável, mas é atrito
  real de setup — precisa ser validado na trilha VAIO do benchmark antes de
  virar promessa na UI.
- **Modelo grande em CPU pura é lento.** 14B/30B-A3B em VAIO sem GPU
  dedicada pode responder devagar demais para conversa; o benchmark mede
  antes de recomendar.
- **Versão e disponibilidade variam:** Ollama desligado, modelo não
  baixado nele, porta ocupada — tudo cai no fallback (§5), nunca em erro
  seco.

**Comuns às duas**
- **Português e tool calling de modelo pequeno são limitados.** 0.6B erra
  ferramenta com facilidade; 1.7B é usável com Guard forte e contexto com
  dados reais. Nenhum tamanho dispensa validação: quem garante regra é o
  código (Guard + função oficial + confirmação), não o modelo.
- **Detecção de hardware é estimativa** (§3): `deviceMemory` tem teto, GPU
  presente não é GPU rápida. Por isso medição local e fallback fazem parte
  da arquitetura, não são plano B.
- **Memória só local** significa: trocou de aparelho, a conversa não vai
  junto (progresso do app sincroniza; memória da IA, não). É decisão de
  privacidade registrada — e limitação assumida.

---

## 8. Benchmark em duas trilhas independentes

O benchmark **não** é um teste único adaptado: são duas trilhas com
hardware, mecanismo e candidatos próprios, medindo as **mesmas métricas**
para a escolha por faixa ser comparável. Nenhum download ou teste começa
sem autorização do Júnior.

### Trilha A — VAIO FE16 (desktop/Ollama)
- **Candidatos:** Qwen3 1.7B, 4B, 8B, 14B e 30B-A3B.
- **Perguntas que ela responde:** qual modelo é o padrão desktop? 8B/14B
  valem a espera em CPU? O 30B-A3B (MoE) entrega qualidade de modelo grande
  com velocidade aceitável nos 32 GB? A conexão página HTTPS → Ollama
  local funciona com que configuração de origem?

### Trilha B — Celular (mobile/WebLLM)
- **Candidatos:** Qwen3 0.6B e 1.7B (4B só se o aparelho e a detecção
  indicarem folga — como experimento, não como promessa).
- **Perguntas que ela responde:** o 1.7B roda com folga no aparelho real do
  Júnior (POCO X6 Pro 5G)? Tempo de carga e de primeira resposta são
  aceitáveis? Bateria/calor em conversa típica? O 0.6B serve para quê,
  exatamente?

### Métricas iguais nas duas trilhas
1. **Tempo de carga** do modelo (frio e quente).
2. **Tempo até a primeira resposta** (primeiro token).
3. **Tokens por segundo** sustentados em resposta típica.
4. **RAM** consumida (processo/aba) durante a inferência.
5. **Qualidade em português:** bateria fixa de perguntas reais do RITMO
   (missões, GG FIT, agenda, progressão), com critério de acerto definido
   antes de rodar — incluindo "dizer que não sabe" em vez de inventar dado
   que não está no contexto.
6. **Tool calling:** chamadas simuladas das ferramentas reais
   (`consultar_missoes`, `criar_missao`, `concluir_missao`,
   `registrar_treino`, `consultar_agenda`, `consultar_financas`...),
   medindo acerto de ferramenta, acerto de parâmetros e — crítico — zero
   tentativa de escrita direta em XP/saldo passando pelo Guard.

### Critérios de escolha por faixa
- **Mobile padrão** = maior modelo que, no celular real, carregar sem
  derrubar a aba, responder primeiro token em tempo de conversa e acertar
  tool calling no nível que o Guard + confirmação tornam seguro. Se o 1.7B
  falhar nisso, o padrão mobile é o 0.6B com tarefas estreitas — ou regras,
  se nem ele passar. O benchmark decide, não a torcida.
- **Desktop padrão** = melhor equilíbrio qualidade/velocidade no VAIO,
  esperado na casa do 4B; 8B/14B/30B-A3B viram opção "qualidade máxima"
  apenas se a velocidade sustentar conversa.
- **Resultado vira dado do produto:** os números medidos alimentam
  `model_registry` (download/RAM reais) e os limiares do roteador. Sem
  benchmark, nenhum modelo é declarado padrão de faixa.

---

## 9. Encaixe no `src/ai/` atual — sem reescrever

A estrutura modular promovida já nasceu com o esqueleto certo; esta
arquitetura **completa** o esqueleto, não o substitui.

**O que já existe e fica como está (conceito e lugar):**
- `src/ai/index.js` — flag mestra `AI_ENABLED=false` e `initAI()`. A fachada
  única (§2.1) nasce aqui, atrás da mesma flag.
- `engine/index.js` — contrato `BaseAIEngine` (`chat/load/unload/
  capabilities`) + `validateEngine`. É exatamente o contrato de adaptador
  da §2.2.
- `engine/webllm-engine.js` e `engine/ollama-engine.js` — stubs dos dois
  adaptadores, já declarando `requiresWebGPU` e offline. Implementar é
  preencher o stub, não criar módulo novo.
- `bridge/` — `buildContext(state)` somente-leitura e congelado: contexto
  idêntico nas duas plataformas, como pede a §4.2.
- `memory/` — IndexedDB local (`ritmo-ai-memory`), fora do sync: a memória
  independente de provedor da §4.2 já tem casa e formato.
- `tools/` + `guard/` — catálogo declarativo (sem `addXP`/`addCoins`/
  `buyReward`/`deleteTransaction`) e validação fail-closed com confirmação:
  idênticos nas duas plataformas, como pede a §2.1.
- `router/` completo: `ai_router` (`routeTask` com hardware + instalados +
  fallback), `model_registry` (0.6B–14B), `hardware_detector`,
  `task_classifier`, `model_benchmark` (interface + métricas),
  `fallback_manager` (`planDowngrade` preservando conversa).

**O que muda de lugar / ganha responsabilidade (sem reescrever):**
- O chat por regras (`localAnswer`, hoje em `src/modules/chat.js`) passa a
  ser tratado formalmente como **adaptador de piso** (§2.3c): mesma entrada
  e saída da fachada, para o fallback entre mecanismos ser troca de
  adaptador, não desvio especial na UI.
- `hardware_detector` ganha os sinais que faltam para a §3 (persistência,
  rede/bateria onde existirem, detecção de Ollama acessível) — acréscimo ao
  retrato atual, mantendo o formato normalizado.
- `ai_router` passa a receber **desempenho medido** (resultado do
  `model_benchmark` local) além de hardware e instalados, e a preferência
  manual do usuário como entrada de primeira classe.
- `model_registry` recebe os números reais do benchmark (download/RAM) e,
  se a trilha VAIO justificar, a entrada do 30B-A3B.

**O que nasce novo (quando autorizado, nesta ordem lógica):**
1. Implementação real dos dois adaptadores atrás da flag, com erros
   tipados para o fallback.
2. Fachada `WattsonAI` em `src/ai/index.js` ligando classifier → router →
   bridge/memory → engine → guard → função oficial.
3. UI de capacidades/download/configuração da IA (modelo recomendado,
   tamanho, consentimento, automático/manual, ver/apagar memória, quem
   respondeu).
4. Benchmark local no aparelho (`model_benchmark` executável) alimentando o
   roteador.
5. Ícones PWA 192/512 (pendência da migração) para instalação completa.

Nada disso toca auth/sync, regras de XP/microcoins ou a estrutura modular.
Com `AI_ENABLED=false`, o app continua exatamente o de hoje.

---

## 10. Decisões que precisam de aprovação do Júnior

Antes de implementar qualquer item da §9 ou baixar qualquer modelo:

1. **Arquitetura multiplataforma como desenhada:** interface única +
   adaptadores WebLLM (mobile/web), Ollama (desktop opcional) e regras
   (piso), com fallback entre modelos e mecanismos.
2. **Benchmark em duas trilhas** (VAIO: 1.7B/4B/8B/14B/30B-A3B via Ollama;
   celular: 0.6B/1.7B via WebLLM), com as métricas e critérios da §8 — e
   autorização explícita para os downloads de cada trilha.
3. **Modelo padrão por faixa só depois do benchmark** — nenhum padrão é
   declarado por estimativa.
4. **Memória da IA somente local** (não sincroniza entre aparelhos),
   reafirmando a decisão anterior com a limitação assumida na §7.
5. **Ollama como opcional detectado**, nunca pré-requisito — incluindo
   aceitar o atrito de setup (instalação + origem/CORS) como custo da faixa
   desktop forte.
6. **IA gratuita fora do Premium**, sem paywall de modelo local, em
   qualquer plataforma.
