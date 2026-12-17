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
import { routeTask, bestModelForDevice } from '../router/ai_router.js';
import {
  MODELS, getModel, compatibleModels, viableEngines,
} from '../router/model_registry.js';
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

function abortError(details = {}) {
  const error = new Error('Operação cancelada.');
  error.name = 'AbortError';
  Object.assign(error, details);
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}

/** Espera com prazo E cancelamento: abortar rejeita na hora. */
function raceAbortTimeout(promise, signal, ms) {
  const tracked = Promise.resolve(promise);
  tracked.catch(() => {});
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener?.('abort', onAbort, { once: true });
    tracked.then(
      (value) => {
        clearTimeout(timer);
        signal?.removeEventListener?.('abort', onAbort);
        if (signal?.aborted) reject(abortError());
        else resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        signal?.removeEventListener?.('abort', onAbort);
        reject(signal?.aborted ? abortError() : error);
      },
    );
  });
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
      /* Trava extra do manager só se injetada de propósito
         (deps.managerConfirm). A confirmação de FERRAMENTA
         (this.confirm, trocada pela UI depois) NÃO serve aqui:
         reaproveitá-la fazia todo download nascer "cancelado"
         em produção, onde nenhum confirm é injetado. Quem autoriza
         download é o clique/confirmação da UI via authorized:true. */
      confirm: deps.managerConfirm ?? null,
      /* Delegação dinâmica: a UI troca wattson.onProgress depois da
         criação; capturar a função inicial deixava o progresso do
         download mudo na tela. */
      onProgress: (progress) => this.onProgress(progress),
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
    this.installing = 0; // downloads/validações em andamento (incl. limpeza)
    this.installSeq = 0; // só a instalação mais recente atualiza o estado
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
      installing: this.installing > 0,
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
  async installModel(modelId, { authorized = false, signal, engine, authorizedFreeSpace, onProgress } = {}) {
    if (!this.enabled) throw new Error('IA desligada neste aparelho: download não permitido.');
    throwIfAborted(signal);
    const model = getModel(modelId);
    if (!model) throw new Error(`Modelo desconhecido: ${modelId}`);
    if (!this.compatibleModels().some((m) => m.id === modelId)) {
      throw new Error(`${model.name} não é compatível com este aparelho.`);
    }
    /* Motor escolhido pelo router p/ este aparelho (ex.: Ollama no
       desktop, WebLLM no celular); inválido/inviável é erro claro,
       nunca troca silenciosa. */
    let chosen = model;
    if (engine && engine !== model.engine) {
      if (!viableEngines(model, this.hardware ?? {}).includes(engine)) {
        throw new Error(`Motor ${engine} não é viável para ${model.name} neste aparelho.`);
      }
      chosen = { ...model, engine };
    }
    throwIfAborted(signal);
    const seq = ++this.installSeq;
    this.installing += 1;
    try {
      const result = await this.manager.install(chosen, {
        authorized,
        hardware: this.hardware,
        signal,
        authorizedFreeSpace,
        onProgress,
      });
      /* Conclusão tardia de uma operação cancelada/substituída por um
         retry não atualiza o estado: só a mais recente manda. */
      if (seq === this.installSeq) {
        this.installed = await this.manager.getInstalled();
        this.loadedKey = null;
      }
      return result;
    } catch (error) {
      if (seq === this.installSeq) {
        /* Cancelou/falhou: relê o registro real (antigo preservado ou
           nenhum) sem deixar a UI fingir instalação. */
        this.installed = await withTimeout(this.manager.getInstalled(), 1500, this.installed);
      }
      throw error;
    } finally {
      this.installing -= 1;
    }
  }

  /**
   * Melhor modelo padrão p/ este aparelho (botão de um clique).
   * Sem hardware detectado ainda: model null + detected:false —
   * a UI mostra "detectando", nunca lista p/ a pessoa escolher.
   */
  bestForDevice() {
    if (!this.hardware) {
      return { model: null, engine: null, tier: null, detected: false, compatibleModels: [] };
    }
    return { ...bestModelForDevice(this.hardware), detected: true };
  }

  /** Refaz a detecção (botão "tentar de novo" do painel). */
  async redetect() {
    this._initPromise = null;
    this.ready = false;
    this.hardware = null;
    return this.init();
  }

  /**
   * "Aprimorar a IA para o seu dispositivo": um clique autoriza,
   * o sistema detecta, escolhe o melhor modelo padrão compatível
   * e baixa/instala (substituição segura se já houver um menor).
   * Já tendo o melhor (ou um maior manual): não baixa nada.
   * Nenhum compatível: retorna ok:false sem forçar — modo básico segue.
   *
   * @returns {Promise<object>} resultado do ModelManager ou
   *   {ok:true, alreadyBest:true} / {ok:false, reason:'sem-modelo-compativel'}
   */
  async improveForDevice(options = {}) {
    this.installing += 1;
    try {
      return await this.#improveForDevice(options);
    } finally {
      this.installing -= 1;
    }
  }

  async #improveForDevice({ signal, authorizedFreeSpace = false, onProgress } = {}) {
    if (!this.enabled) throw new Error('IA desligada neste aparelho: download não permitido.');
    throwIfAborted(signal);
    onProgress?.({ phase: 'detect', progress: null, text: 'Verificando seu dispositivo…' });
    if (!this.hardware) {
      // Init já terminou sem hardware (detecção falhou): tenta de
      // novo de verdade, em vez de reler o resultado velho. Cancelar
      // nesta fase rejeita na hora e nada é baixado.
      await raceAbortTimeout(this.ready ? this.redetect() : this.init(), signal, 4000);
    }
    throwIfAborted(signal);
    if (!this.hardware) {
      throw new Error('Não consegui detectar as capacidades deste aparelho agora. Tente de novo.');
    }
    const best = bestModelForDevice(this.hardware);
    if (!best.model) {
      return { ok: false, reason: 'sem-modelo-compativel', installed: this.installed };
    }
    const installedModel = this.installed ? getModel(this.installed.modelId) : null;
    if (installedModel && installedModel.paramsB >= best.model.paramsB) {
      throwIfAborted(signal);
      return { ok: true, alreadyBest: true, installed: this.installed, best };
    }
    await raceAbortTimeout(this.setSelectionMode('auto'), signal, 2500);
    throwIfAborted(signal);
    const result = await this.installModel(best.model.id, {
      authorized: true, // o clique no botão É a autorização
      signal,
      engine: best.engine,
      authorizedFreeSpace,
      onProgress,
    });
    return { ...result, best };
  }

  async removeModel({ authorized = false } = {}) {
    if (!authorized) throw new Error('Remoção de modelo exige autorização explícita.');
    if (this.installing > 0) {
      throw new Error('Download em andamento: cancele o download antes de remover o modelo.');
    }
    this.installSeq += 1; // conclusão tardia não ressuscita estado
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

  async #ensureLoaded(route, signal) {
    const engineName = route.engine ?? this.installed?.engine;
    const model = route.model ?? getModel(this.installed?.modelId);
    if (!engineName || !model) return null;
    const key = `${engineName}:${model.id}`;
    if (this.loadedKey === key) return this.engines[engineName];
    await this.unloadActive();
    throwIfAborted(signal);
    const engine = this.engines[engineName];
    await engine.load(model, { onProgress: this.onProgress, signal });
    throwIfAborted(signal);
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
    /* Durante download/validação/limpeza o motor está ocupado:
       conversa responde pelas regras, sem disputar o engine. */
    const useModel = this.enabled && this.installed && route.model && this.installing === 0;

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
      const engine = await this.#ensureLoaded(route, effectiveSignal);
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
    if (this.installing > 0) {
      throw new Error('Download em andamento: cancele o download antes de apagar a memória.');
    }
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
