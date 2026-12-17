/**
 * src/ai/engine/webllm-engine.js — Motor WebLLM (principal web/PWA).
 *
 * Responsabilidade:
 *   Rodar Qwen3 no navegador/PWA via WebGPU, 100% local e gratuito.
 *   A biblioteca (@mlc-ai/web-llm) só é importada preguiçosamente no
 *   primeiro load/download/isInstalled/deleteModel — importar este
 *   arquivo não faz rede nenhuma e não baixa modelo.
 *
 *   thinking=false (padrão): manda extra_body.enable_thinking=false,
 *   acrescenta "/no_think" na última mensagem do usuário e ainda filtra
 *   qualquer <think> da saída (think.js) — raciocínio nunca vai à tela.
 *
 *   Cancelamento: CreateMLCEngine não aceita AbortSignal. Por isso o
 *   caminho real cria o engine num Web Worker dedicado
 *   (CreateWebWorkerMLCEngine): cancelar encerra o worker na hora,
 *   rejeita a operação e apaga o cache parcial — conclusão tardia de
 *   um download cancelado nunca instala modelo. Sem worker disponível,
 *   cai p/ thread principal abandonando a criação: a UI sai do estado
 *   "baixando" na hora, mas os bytes podem terminar em segundo plano;
 *   quando terminam, o engine tardio é descartado e o cache parcial é
 *   apagado antes de qualquer novo download (fila de criação).
 *
 * O que NÃO faz:
 *   Não decide baixar modelo (quem autoriza é a fachada/usuário), não
 *   executa ferramenta e não guarda conversa. Sem WebGPU, erro claro.
 */
import { BaseAIEngine, normalizeToolCalls, toEngineTools } from './index.js';
import { stripThink, ThinkStreamFilter } from './think.js';
import { getModel } from '../router/model_registry.js';

const WEBLLM_CDN_URL = 'https://esm.run/@mlc-ai/web-llm';

function resolveModel(model) {
  if (typeof model === 'string') return getModel(model);
  if (model && typeof model === 'object') {
    // Registro parcial ({id}) ganha os campos do catálogo.
    const catalog = model.id ? getModel(model.id) : null;
    return catalog ? { ...catalog, ...model, webllmId: model.webllmId ?? catalog.webllmId } : model;
  }
  return null;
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

/**
 * Corre uma promise contra o AbortSignal. Ao abortar, chama onAbort
 * (ex.: encerrar o worker) e rejeita na hora — a promise de fundo pode
 * continuar (fallback sem worker), mas o resultado dela é ignorado por
 * quem chamou e nunca vira instalação.
 */
function raceWithAbort(promise, signal, onAbort) {
  const tracked = Promise.resolve(promise);
  tracked.catch(() => {}); // conclusão tardia nunca vira unhandled
  if (!signal) return tracked;
  if (signal.aborted) {
    try { onAbort?.(); } catch { /* best effort */ }
    return Promise.reject(abortError());
  }
  return new Promise((resolve, reject) => {
    const onSignalAbort = () => {
      try { onAbort?.(); } catch { /* best effort */ }
      reject(abortError());
    };
    signal.addEventListener('abort', onSignalAbort, { once: true });
    tracked.then(
      (value) => {
        signal.removeEventListener?.('abort', onSignalAbort);
        if (signal.aborted) reject(abortError());
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener?.('abort', onSignalAbort);
        reject(signal.aborted ? abortError() : error);
      },
    );
  });
}

export class WebLLMEngine extends BaseAIEngine {
  /**
   * @param {object} [deps]
   * @param {() => Promise<object>} [deps.loadLibrary]
   *   importador da lib WebLLM (testes injetam uma fake; injetar assume
   *   ambiente capaz, sem a checagem de WebGPU do caminho real)
   * @param {boolean|(() => boolean)} [deps.hasWebGPU] força a checagem
   * @param {() => object} [deps.createWorker] fábrica de Worker
   *   (testes injetam um fake; sem ela, cria um worker Blob real que
   *   importa o handler da lib — encerrar o worker é o cancelamento
   *   de verdade do download)
   */
  constructor({ loadLibrary, hasWebGPU, createWorker } = {}) {
    super('webllm');
    this.loadLibrary = loadLibrary ?? null;
    this.hasWebGPU = hasWebGPU;
    this.createWorker = createWorker ?? null;
    this.libraryPromise = null;
    this.engine = null;
    this.workerRecord = null; // {worker, url} do engine carregado
    this.loadedModelId = null;
    /* Fila de criação: um CreateMLCEngine por vez. Um download
       cancelado no fallback sem worker só libera a fila quando o
       fundo termina e é descartado — retry nunca roda em paralelo
       com o download abandonado nem disputa o mesmo cache. */
    this.createTail = Promise.resolve();
    this.pendingCreate = null; // {modelId, controller} em andamento
  }

  #assertWebGPU() {
    const available =
      typeof this.hasWebGPU === 'function'
        ? this.hasWebGPU()
        : typeof this.hasWebGPU === 'boolean'
          ? this.hasWebGPU
          : this.loadLibrary
            ? true // lib injetada (teste): ambiente assumido capaz
            : Boolean(globalThis.navigator?.gpu);
    if (!available) {
      throw new Error(
        'WebGPU não disponível neste navegador/aparelho: o WebLLM não pode ' +
          'rodar aqui. Use um navegador com WebGPU ou o Ollama no desktop.',
      );
    }
  }

  async #library() {
    if (!this.libraryPromise) {
      const load =
        this.loadLibrary ?? (() => import(/* @vite-ignore */ WEBLLM_CDN_URL));
      this.libraryPromise = Promise.resolve()
        .then(load)
        .catch((error) => {
          this.libraryPromise = null; // permite tentar de novo depois
          throw error;
        });
    }
    return this.libraryPromise;
  }

  #requireWebllmId(model) {
    const resolved = resolveModel(model);
    if (!resolved?.webllmId) {
      throw new Error(
        `${resolved?.name ?? model?.id ?? model} não tem build WebLLM: ` +
          'este modelo só roda via Ollama no desktop.',
      );
    }
    return resolved;
  }

  /** Worker dedicado do engine (Blob module importando o handler). */
  #makeWorker() {
    if (this.createWorker) {
      const worker = this.createWorker();
      return worker ? { worker, url: null } : null;
    }
    /* Lib injetada em teste sem fábrica de worker: thread principal,
       como antes — o cancelamento vira abandono + descarte tardio. */
    if (this.loadLibrary) return null;
    if (typeof Worker === 'undefined' || typeof Blob === 'undefined'
      || typeof URL?.createObjectURL !== 'function') return null;
    const source = [
      `import { WebWorkerMLCEngineHandler } from ${JSON.stringify(WEBLLM_CDN_URL)};`,
      'const handler = new WebWorkerMLCEngineHandler();',
      'self.onmessage = (msg) => handler.onmessage(msg);',
    ].join('\n');
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try {
      return { worker: new Worker(url, { type: 'module' }), url };
    } catch {
      URL.revokeObjectURL(url);
      return null;
    }
  }

  #terminateWorkerRecord(record) {
    if (!record || record.terminated) return;
    record.terminated = true;
    try { record.worker?.terminate?.(); } catch { /* já morto */ }
    if (record.url) {
      try { URL.revokeObjectURL(record.url); } catch { /* best effort */ }
    }
  }

  async #disposeCreated(created) {
    if (!created) return;
    try { await created.engine?.unload?.(); } catch { /* descarte */ }
    this.#terminateWorkerRecord(created.workerRecord);
  }

  /**
   * Cria um engine (download + carga). Cancelar encerra o worker na
   * hora e rejeita AbortError; no fallback sem worker, a criação de
   * fundo é abandonada, mas esta promise só rejeita depois que ela
   * termina e o engine tardio é descartado — quem chamou (UI) já saiu
   * do estado "baixando" pelo próprio AbortSignal, e a fila de
   * criação impede retry em paralelo com o fundo abandonado.
   * @returns {Promise<{engine:object, workerRecord:object|null, mode:string}>}
   */
  #createEngine(model, { onProgress, signal } = {}) {
    const run = async () => {
      this.#assertWebGPU();
      throwIfAborted(signal);
      const controller = new AbortController();
      const pending = { modelId: model.id, controller };
      this.pendingCreate = pending;
      const onExternalAbort = () => controller.abort();
      if (signal?.aborted) controller.abort();
      else signal?.addEventListener?.('abort', onExternalAbort, { once: true });
      const effectiveSignal = controller.signal;
      try {
        const lib = await raceWithAbort(this.#library(), effectiveSignal);
        throwIfAborted(effectiveSignal);
        let workerRecord = null;
        if (typeof lib.CreateWebWorkerMLCEngine === 'function') {
          try { workerRecord = this.#makeWorker(); } catch { workerRecord = null; }
        }
        const initProgressCallback = (report) => {
          if (effectiveSignal.aborted || typeof onProgress !== 'function') return;
          const progress = typeof report?.progress === 'number'
            ? Math.min(1, Math.max(0, report.progress))
            : null;
          onProgress({ progress, text: String(report?.text ?? '') });
        };
        let createPromise;
        let mode;
        if (workerRecord) {
          mode = 'worker';
          createPromise = Promise.resolve().then(() => lib.CreateWebWorkerMLCEngine(
            workerRecord.worker, model.webllmId, { initProgressCallback },
          ));
        } else if (typeof lib.CreateMLCEngine === 'function') {
          mode = 'main';
          createPromise = Promise.resolve().then(() => lib.CreateMLCEngine(
            model.webllmId, { initProgressCallback },
          ));
        } else {
          throw new Error('Biblioteca WebLLM carregada sem CreateMLCEngine.');
        }
        /* Sem phase aqui: quem manda na fase (download/validate/commit)
           é o ModelManager; o motor só informa como cancela. */
        onProgress?.({
          progress: null, cancelMode: mode,
          text: mode === 'worker'
            ? 'Baixando a IA…'
            : 'Baixando a IA… (neste navegador, cancelar descarta o download ao terminar em segundo plano)',
        });
        try {
          const engine = await raceWithAbort(createPromise, effectiveSignal, () => {
            if (workerRecord) this.#terminateWorkerRecord(workerRecord);
          });
          if (effectiveSignal.aborted) {
            await this.#disposeCreated({ engine, workerRecord });
            throw abortError();
          }
          return { engine, workerRecord, mode };
        } catch (error) {
          if (effectiveSignal.aborted) {
            if (workerRecord) {
              /* Worker encerrado: os bytes param com ele. A promise de
                 criação pode nunca resolver — não esperar por ela. */
              this.#terminateWorkerRecord(workerRecord);
              throw abortError({ backgroundDownload: false });
            }
            /* Sem worker não há como parar os bytes na hora: espera o
               fundo terminar, descarta o engine tardio e só então
               rejeita — o cache parcial é apagado por quem chamou
               (download/manager) antes de qualquer retry. */
            const late = await createPromise.catch(() => null);
            if (late) await this.#disposeCreated({ engine: late, workerRecord: null });
            throw abortError({ backgroundDownload: true });
          }
          this.#terminateWorkerRecord(workerRecord);
          throw error;
        }
      } finally {
        signal?.removeEventListener?.('abort', onExternalAbort);
        if (this.pendingCreate === pending) this.pendingCreate = null;
      }
    };
    const queued = this.createTail.then(run, run);
    this.createTail = queued.catch(() => {});
    return queued;
  }

  /** Apaga TODOS os arquivos do modelo do cache (parcial ou completo). */
  async #deleteFromCache(model) {
    const lib = await this.#library();
    const deleteFn = lib.deleteModelAllInfoInCache ?? lib.deleteModelInCache;
    if (typeof deleteFn !== 'function') {
      throw new Error(
        'A biblioteca WebLLM carregada não expõe deleteModelAllInfoInCache: '
          + 'não foi possível apagar os arquivos do modelo do cache.',
      );
    }
    await deleteFn.call(lib, model.webllmId);
  }

  /** Baixa (se preciso) e carrega o modelo na GPU. */
  async load(model, { onProgress, signal } = {}) {
    const resolved = this.#requireWebllmId(model);
    throwIfAborted(signal);
    if (this.engine && this.loadedModelId === resolved.id) return;
    await this.unload();
    throwIfAborted(signal);
    const created = await this.#createEngine(resolved, { onProgress, signal });
    if (signal?.aborted) {
      await this.#disposeCreated(created);
      throw abortError();
    }
    this.engine = created.engine;
    this.workerRecord = created.workerRecord;
    this.loadedModelId = resolved.id;
  }

  /**
   * Só baixa: cria o engine (o que popula o cache), descarrega em
   * seguida e não mantém modelo carregado. Um modelo já carregado
   * neste motor não é tocado. Cancelar apaga o cache parcial antes
   * de rejeitar — parcial nunca conta como instalado nem bloqueia
   * um novo download; se a limpeza falhar, o AbortError carrega
   * cleanupFailed p/ a UI avisar sem travar.
   */
  async download(model, { onProgress, signal } = {}) {
    const resolved = this.#requireWebllmId(model);
    throwIfAborted(signal);
    if (this.engine && this.loadedModelId === resolved.id) {
      onProgress?.({ progress: 1, text: 'modelo já carregado' });
      return;
    }
    try {
      const created = await this.#createEngine(resolved, { onProgress, signal });
      await this.#disposeCreated(created);
      throwIfAborted(signal);
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') {
        let cleanupFailed = false;
        try {
          await this.#deleteFromCache(resolved);
        } catch {
          cleanupFailed = true;
        }
        throw abortError({
          backgroundDownload: error?.backgroundDownload ?? false,
          cleanupFailed,
          partialCleaned: !cleanupFailed,
        });
      }
      throw error;
    }
  }

  async unload() {
    /* Criação em andamento: abortar encerra o worker dela também. */
    if (this.pendingCreate) {
      this.pendingCreate.controller.abort();
      await this.createTail.catch(() => {});
    }
    const engine = this.engine;
    const workerRecord = this.workerRecord;
    this.engine = null;
    this.workerRecord = null;
    this.loadedModelId = null;
    if (engine) {
      try { await engine.unload?.(); } catch { /* worker morre abaixo */ }
    }
    this.#terminateWorkerRecord(workerRecord);
  }

  interrupt() {
    try {
      this.engine?.interruptGenerate?.();
    } catch {
      // interromper é best-effort; a geração termina pelo signal/stream
    }
  }

  async isInstalled(model) {
    const resolved = resolveModel(model);
    if (!resolved?.webllmId) return false;
    if (this.loadedModelId === resolved.id) return true;
    /* Download em andamento (ou cancelado em limpeza) não é instalação. */
    if (this.pendingCreate?.modelId === resolved.id) return false;
    try {
      const lib = await this.#library();
      if (typeof lib.hasModelInCache !== 'function') return false;
      return (await lib.hasModelInCache(resolved.webllmId)) === true;
    } catch {
      // Sem lib (offline/CDN fora) não dá para afirmar: não instalado
      // é a resposta segura — o registro da fachada continua valendo.
      return false;
    }
  }

  async deleteModel(model) {
    const resolved = this.#requireWebllmId(model);
    if (this.loadedModelId === resolved.id || this.pendingCreate?.modelId === resolved.id) {
      await this.unload();
    } else {
      /* Espera criação abandonada de outro modelo terminar/descartar
         antes de mexer no cache — nunca em paralelo com o fundo. */
      await this.createTail.catch(() => {});
    }
    await this.#deleteFromCache(resolved);
  }

  capabilities() {
    return {
      engine: 'webllm',
      implemented: true,
      streaming: true,
      toolCalling: true,
      offline: true, // depois do download, roda local via WebGPU
      requiresWebGPU: true,
    };
  }

  async chat(messages, tools, options = {}) {
    if (!this.engine) {
      throw new Error('WebLLM: nenhum modelo carregado. Chame load() antes do chat().');
    }
    const thinking = options?.thinking === true;
    const stream = options?.stream ?? typeof options?.onToken === 'function';
    const prepared = (messages ?? []).map((message) => ({ ...message }));
    if (!thinking) {
      const lastUser = [...prepared].reverse().find((m) => m.role === 'user');
      if (
        lastUser &&
        typeof lastUser.content === 'string' &&
        !lastUser.content.includes('/no_think')
      ) {
        lastUser.content = `${lastUser.content} /no_think`;
      }
    }

    const engineTools = toEngineTools(tools);
    const baseRequest = {
      messages: prepared,
      stream: Boolean(stream),
      extra_body: { enable_thinking: thinking },
    };
    if (typeof options?.temperature === 'number') {
      baseRequest.temperature = options.temperature;
    }

    throwIfAborted(options?.signal);
    let emittedVisible = false;
    const attempt = async (withTools) => {
      const request = withTools ? { ...baseRequest, tools: engineTools } : baseRequest;
      /* Cancelar a validação/geração interrompe o engine e rejeita na
         hora, mesmo sem streaming — nunca espera a geração terminar. */
      const response = await raceWithAbort(
        Promise.resolve().then(() => this.engine.chat.completions.create(request)),
        options?.signal,
        () => this.interrupt(),
      );
      throwIfAborted(options?.signal);
      return stream
        ? this.#consumeStream(response, options, () => {
            emittedVisible = true;
          })
        : this.#consumeOnce(response);
    };

    try {
      return await attempt(Boolean(engineTools));
    } catch (error) {
      // Alguns modelos/builds rejeitam tools: tenta uma vez sem elas,
      // mas nunca depois de já ter emitido texto (duplicaria a tela).
      if (!engineTools || emittedVisible || options?.signal?.aborted) throw error;
      return attempt(false);
    }
  }

  #consumeOnce(response) {
    const choice = response?.choices?.[0] ?? {};
    const message = choice.message ?? {};
    return {
      content: stripThink(message.content ?? ''),
      toolCalls: normalizeToolCalls(message.tool_calls),
      usage: response?.usage
        ? {
            promptTokens: response.usage.prompt_tokens ?? null,
            completionTokens: response.usage.completion_tokens ?? null,
            totalTokens: response.usage.total_tokens ?? null,
          }
        : undefined,
      finishReason: choice.finish_reason ?? undefined,
    };
  }

  async #consumeStream(chunks, options, markEmitted) {
    const filter = new ThinkStreamFilter();
    const toolFragments = new Map(); // index -> {name, arguments}
    let content = '';
    let usage;
    let finishReason;

    const emit = (visible) => {
      if (!visible) return;
      content += visible;
      markEmitted();
      options?.onToken?.(visible);
    };
    const onAbort = () => this.interrupt();
    options?.signal?.addEventListener?.('abort', onAbort, { once: true });
    try {
      for await (const chunk of chunks) {
        if (options?.signal?.aborted) {
          this.interrupt();
          throw abortError();
        }
        const choice = chunk?.choices?.[0] ?? {};
        const delta = choice.delta ?? {};
        if (typeof delta.content === 'string' && delta.content) {
          emit(filter.push(delta.content));
        }
        for (const fragment of delta.tool_calls ?? []) {
          const index = fragment.index ?? toolFragments.size;
          const current = toolFragments.get(index) ?? { name: '', arguments: '' };
          if (fragment.function?.name) current.name += fragment.function.name;
          if (fragment.function?.arguments) {
            current.arguments += fragment.function.arguments;
          }
          toolFragments.set(index, current);
        }
        if (chunk?.usage) {
          usage = {
            promptTokens: chunk.usage.prompt_tokens ?? null,
            completionTokens: chunk.usage.completion_tokens ?? null,
            totalTokens: chunk.usage.total_tokens ?? null,
          };
        }
        if (choice.finish_reason) finishReason = choice.finish_reason;
      }
      emit(filter.flush());
    } finally {
      options?.signal?.removeEventListener?.('abort', onAbort);
    }

    return {
      // Exatamente o que foi emitido via onToken, sem retoque.
      content,
      toolCalls: normalizeToolCalls(
        [...toolFragments.entries()]
          .sort(([a], [b]) => a - b)
          .map(([, call]) => ({ function: call })),
      ),
      usage,
      finishReason,
    };
  }
}
