/**
 * src/ai/interface/wattson-ai.js — Fachada única WattsonAI.
 *
 * O app enxerga SÓ esta interface: chat (streaming quando o motor
 * suporta), mecanismo/modelo ativos, detecção de capacidades, memória
 * local, contexto do RITMO, ferramentas controladas (Guard +
 * confirmação + função oficial), seleção automática/manual de UM
 * modelo principal, download/substituição com autorização e fallback
 * até o modo básico por regras. Nada aqui depende de Ollama ou
 * WebLLM especificamente — são adaptadores atrás do contrato de engine.
 *
 * Com enabled=false (AI_ENABLED=false e sem opt-in explícito de
 * teste neste aparelho): chat responde pelo modo básico, nenhum
 * download é oferecido/executado e nenhum motor é carregado.
 */
import { buildContext, contextToPrompt } from '../bridge/index.js';
import { executeToolCall, toolsForModel } from '../tools/executor.js';
import { detectHardware } from '../router/hardware_detector.js';
import { routeTask } from '../router/ai_router.js';
import { MODELS, getModel, compatibleModels } from '../router/model_registry.js';
import { ModelManager } from '../router/model_manager.js';
import { WebLLMEngine } from '../engine/webllm-engine.js';
import { OllamaEngine } from '../engine/ollama-engine.js';
import { RulesEngine } from '../engine/rules-engine.js';
import * as memoryModule from '../memory/index.js';

/* Prazo pra qualquer espera auxiliar (init, memória): estourou,
   segue sem ela — conversa nunca espera sonda/IDB pendurado. */
function withTimeout(promise, ms, fallback) {
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

const SYSTEM_PROMPT = [
  'Você é o Wattson, assistente local do RITMO. Responda em português, direto e útil.',
  'Use as ferramentas quando precisar consultar ou agir no RITMO; nunca invente dados do usuário.',
  'Você nunca altera XP, microcoins, saldo, compras ou recompensas diretamente:',
  'isso só acontece pelas funções oficiais do app, com confirmação do usuário.',
  'Não mostre raciocínio interno. Se não souber, diga que não sabe.',
].join(' ');

export class WattsonAI {
  /**
   * @param {object} deps
   * @param {boolean} [deps.enabled] IA de modelo liberada neste aparelho
   * @param {() => object} deps.getState estado atual do RITMO (leitura)
   * @param {object} [deps.handlers] funções oficiais por nome de ferramenta
   * @param {(req:object)=>Promise<boolean>} [deps.confirm] confirmação do usuário
   * @param {(text:string)=>string} [deps.answerFn] modo básico por regras
   * @param {object} [deps.engines] adaptadores injetáveis (testes)
   * @param {object} [deps.memory] memória injetável (testes)
   * @param {(p:object)=>void} [deps.onProgress] progresso de download
   */
  constructor(deps = {}) {
    this.enabled = deps.enabled === true;
    this.getState = deps.getState ?? (() => ({}));
    this.handlers = deps.handlers ?? {};
    this.confirm = deps.confirm ?? (async () => false); // fail-closed
    this.onProgress = deps.onProgress ?? (() => {});
    this.memory = deps.memory ?? memoryModule;
    this.engines = deps.engines ?? {
      webllm: new WebLLMEngine(),
      ollama: new OllamaEngine(),
      regras: new RulesEngine(deps.answerFn ?? (() => 'Modo básico ativo.')),
    };
    this.manager = new ModelManager({
      memory: this.memory,
      engines: this.engines,
      confirm: this.confirm,
      onProgress: this.onProgress,
    });
    this.hardware = null;
    this.installed = null; // {modelId, engine, sizeMB, installedAt} | null
    this.mode = 'auto'; // 'auto' | 'manual'
    this.manualModelId = null;
    this.activeEngine = null;
    this.activeModelId = null;
    this.loadedKey = null;
    this.abortController = null;
    this.ready = false;
  }

  /** Detecta hardware, lê preferências e o modelo instalado. Não baixa nada.
      Chamadas concorrentes (painel + chat) compartilham a MESMA init. */
  init() {
    if (!this._initPromise) {
      this._initPromise = (async () => {
        const [hardware, mode, manualModelId, installed] = await Promise.all([
          detectHardware(globalThis, { checkOllama: this.enabled }).catch(() => null),
          withTimeout(this.memory.getPref('selectionMode', 'auto'), 2500, 'auto'),
          withTimeout(this.memory.getPref('manualModelId', null), 2500, null),
          withTimeout(this.manager.getInstalled(), 2500, null),
        ]);
        this.hardware = hardware;
        this.mode = mode || 'auto';
        this.manualModelId = manualModelId;
        // Sem IndexedDB (ex.: Node): segue sem memória persistente, sem fingir.
        this.installed = installed ?? null;
        this.ready = true;
        return this.status();
      })();
    }
    return this._initPromise;
  }

  /** Estado atual p/ UI: mecanismo, modelo, modo, hardware, armazenamento. */
  status() {
    const basic = !this.enabled || !this.installed;
    return {
      enabled: this.enabled,
      ready: this.ready,
      basicMode: basic,
      engine: basic ? 'regras' : (this.activeEngine ?? this.installed.engine),
      model: basic ? null : getModel(this.activeModelId ?? this.installed.modelId),
      installed: this.installed,
      selectionMode: this.mode,
      manualModelId: this.manualModelId,
      hardware: this.hardware,
      occupiedMB: this.installed?.sizeMB ?? 0,
    };
  }

  /** Modelos compatíveis com este aparelho (incompatíveis nem aparecem). */
  compatibleModels() {
    if (!this.hardware) return [];
    return compatibleModels(this.hardware);
  }

  /** Recomendação do router para o aparelho (sem baixar nada). */
  recommend(text = '') {
    return routeTask({
      text,
      hardware: this.hardware ?? {},
      installedModels: this.installed ? [this.installed.modelId] : [],
      manualModelId: this.mode === 'manual' ? this.manualModelId : null,
      online: this.hardware?.online ?? null,
    });
  }

  async setSelectionMode(mode, manualModelId = null) {
    this.mode = mode === 'manual' ? 'manual' : 'auto';
    this.manualModelId = this.mode === 'manual' ? manualModelId : null;
    try {
      await this.memory.setPref('selectionMode', this.mode);
      await this.memory.setPref('manualModelId', this.manualModelId);
    } catch { /* memória indisponível: preferência vale na sessão */ }
    return this.status();
  }

  /**
   * Baixa/instala UM modelo principal. Exige authorized=true explícito
   * (a UI só passa depois do usuário confirmar vendo o tamanho).
   * Se já houver modelo, faz a substituição segura do ModelManager.
   */
  async installModel(modelId, { authorized = false, signal } = {}) {
    if (!this.enabled) throw new Error('IA desligada neste aparelho: download não permitido.');
    const model = getModel(modelId);
    if (!model) throw new Error(`Modelo desconhecido: ${modelId}`);
    if (!this.compatibleModels().some((m) => m.id === modelId)) {
      throw new Error(`${model.name} não é compatível com este aparelho.`);
    }
    const result = await this.manager.install(model, {
      authorized,
      hardware: this.hardware,
      signal,
    });
    this.installed = await this.manager.getInstalled();
    this.loadedKey = null;
    return result;
  }

  async removeModel({ authorized = false } = {}) {
    if (!authorized) throw new Error('Remoção de modelo exige autorização explícita.');
    await this.unloadActive();
    const result = await this.manager.removeInstalled({ authorized });
    this.installed = null;
    return result;
  }

  async unloadActive() {
    if (this.activeEngine && this.engines[this.activeEngine]) {
      await this.engines[this.activeEngine].unload().catch(() => {});
    }
    this.activeEngine = null;
    this.activeModelId = null;
    this.loadedKey = null;
  }

  /** Interrompe a geração em andamento, se houver. */
  interrupt() {
    this.abortController?.abort();
    if (this.activeEngine) this.engines[this.activeEngine]?.interrupt?.();
  }

  async #ensureLoaded(route) {
    const engineName = route.engine ?? this.installed?.engine;
    const model = route.model ?? getModel(this.installed?.modelId);
    if (!engineName || !model) return null;
    const key = `${engineName}:${model.id}`;
    if (this.loadedKey === key) return this.engines[engineName];
    await this.unloadActive();
    const engine = this.engines[engineName];
    await engine.load(model, { onProgress: this.onProgress });
    this.activeEngine = engineName;
    this.activeModelId = model.id;
    this.loadedKey = key;
    return engine;
  }

  async #historyMessages(limit = 12) {
    try {
      const history = await withTimeout(this.memory.listHistory(limit), 800, []);
      return history.map((h) => ({
        role: h.role === 'bot' || h.role === 'assistant' ? 'assistant' : 'user',
        content: h.content,
      }));
    } catch {
      return [];
    }
  }

  #saveHistory(role, content) {
    /* Nunca aguardado no caminho da resposta: IDB pendurado não pode
       segurar a bolha. Falhou, a conversa do app (state.chat) já tem. */
    try {
      Promise.resolve(this.memory.appendHistory({ role, content })).catch(() => {});
    } catch { /* sem IDB */ }
  }

  /**
   * Conversa com o Wattson. Sem modelo instalado (ou IA desligada),
   * responde pelo modo básico por regras — sempre deixando isso claro
   * no retorno (mode:'regras'). Com modelo: streaming via onToken,
   * ferramentas só via Guard+confirmação+função oficial.
   *
   * @returns {Promise<{content:string, mode:string, engine:string,
   *   modelId:string|null, toolResults:object[], route:object}>}
   */
  async chat(text, { onToken, signal } = {}) {
    const message = String(text ?? '').trim();
    if (!message) throw new Error('Mensagem vazia.');
    /* Init ainda rodando: espera no máximo 1,2s pra saber se há modelo.
       Não ficou pronta, responde pelo modo básico AGORA — nunca deixa
       a mensagem numa espera sem prazo (bug do POCO). */
    if (!this.ready) await withTimeout(this.init(), 1200, null);
    this.#saveHistory('user', message);

    const route = this.recommend(message);
    const useModel = this.enabled && this.installed && route.model;

    if (!useModel) {
      const reply = await this.engines.regras.chat(
        [{ role: 'user', content: message }], [], { onToken },
      );
      this.#saveHistory('assistant', reply.content);
      return {
        content: reply.content, mode: 'regras', engine: 'regras',
        modelId: null, toolResults: [], route,
      };
    }

    this.abortController = new AbortController();
    const effectiveSignal = signal ?? this.abortController.signal;
    try {
      const engine = await this.#ensureLoaded(route);
      const context = buildContext(this.getState());
      const messages = [
        { role: 'system', content: `${SYSTEM_PROMPT}\n${contextToPrompt(context)}` },
        ...(await this.#historyMessages()),
      ];
      // A mensagem atual já entrou no histórico; garante que é a última.
      if (messages[messages.length - 1]?.content !== message) {
        messages.push({ role: 'user', content: message });
      }

      const toolResults = [];
      let reply = await engine.chat(messages, toolsForModel(), {
        stream: Boolean(onToken), onToken, signal: effectiveSignal, thinking: false,
      });

      // No máximo 2 rodadas de ferramenta por mensagem.
      for (let round = 0; round < 2 && reply.toolCalls?.length; round += 1) {
        for (const call of reply.toolCalls) {
          const result = await executeToolCall(call, {
            handlers: this.handlers,
            confirm: this.confirm,
          });
          toolResults.push(result);
          messages.push({
            role: 'tool',
            content: JSON.stringify(result),
            name: call.name,
          });
        }
        reply = await engine.chat(messages, toolsForModel(), {
          stream: Boolean(onToken), onToken, signal: effectiveSignal, thinking: false,
        });
      }

      const content = reply.content || 'Pronto.';
      this.#saveHistory('assistant', content);
      return {
        content,
        mode: route.level === 2 ? 'fallback' : 'modelo',
        engine: this.activeEngine,
        modelId: this.activeModelId,
        toolResults,
        route,
      };
    } catch (error) {
      if (effectiveSignal.aborted) {
        return {
          content: '', mode: 'interrompido', engine: this.activeEngine ?? 'regras',
          modelId: this.activeModelId, toolResults: [], route,
        };
      }
      // Fallback seguro: modelo falhou -> modo básico, conversa preservada.
      const reply = await this.engines.regras.chat(
        [{ role: 'user', content: message }], [], { onToken },
      );
      this.#saveHistory('assistant', reply.content);
      return {
        content: reply.content, mode: 'regras', engine: 'regras',
        modelId: null, toolResults: [], route,
        fallbackReason: String(error?.message ?? error),
      };
    } finally {
      this.abortController = null;
    }
  }

  /** Memória local da IA (histórico/preferências) — nunca toca no progresso. */
  async memoryInfo() {
    const info = await withTimeout((async () => {
      const stats = await this.memory.memoryStats();
      const history = await this.memory.listHistory(50);
      return { available: true, ...stats, history };
    })(), 2000, null);
    return info ?? { available: false, historyCount: 0, approxBytes: 0, history: [] };
  }

  async clearMemory() {
    const installed = this.installed;
    await this.memory.clearMemory();
    // Apagar a conversa não desinstala o modelo: o registro do modelo
    // principal é restaurado (o arquivo continua no aparelho).
    if (installed) {
      try { await this.memory.setMeta('installedModel', installed); } catch { /* sem IDB */ }
    }
    this.installed = installed;
    return this.status();
  }
}

export { MODELS, getModel };
