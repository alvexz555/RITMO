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

function abortError() {
  const error = new Error('Operação cancelada.');
  error.name = 'AbortError';
  return error;
}

export class WebLLMEngine extends BaseAIEngine {
  /**
   * @param {object} [deps]
   * @param {() => Promise<object>} [deps.loadLibrary]
   *   importador da lib WebLLM (testes injetam uma fake; injetar assume
   *   ambiente capaz, sem a checagem de WebGPU do caminho real)
   * @param {boolean|(() => boolean)} [deps.hasWebGPU] força a checagem
   */
  constructor({ loadLibrary, hasWebGPU } = {}) {
    super('webllm');
    this.loadLibrary = loadLibrary ?? null;
    this.hasWebGPU = hasWebGPU;
    this.libraryPromise = null;
    this.engine = null;
    this.loadedModelId = null;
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

  async #createEngine(model, { onProgress, signal } = {}) {
    this.#assertWebGPU();
    if (signal?.aborted) throw abortError();
    const lib = await this.#library();
    if (typeof lib.CreateMLCEngine !== 'function') {
      throw new Error('Biblioteca WebLLM carregada sem CreateMLCEngine.');
    }
    const engine = await lib.CreateMLCEngine(model.webllmId, {
      initProgressCallback: (report) => {
        if (typeof onProgress !== 'function') return;
        const progress =
          typeof report?.progress === 'number'
            ? Math.min(1, Math.max(0, report.progress))
            : null;
        onProgress({ progress, text: String(report?.text ?? '') });
      },
    });
    if (signal?.aborted) {
      // CreateMLCEngine não aceita AbortSignal: cancela ao terminar,
      // liberando o que foi carregado. O download em cache permanece.
      await engine.unload?.().catch(() => {});
      throw abortError();
    }
    return engine;
  }

  /** Baixa (se preciso) e carrega o modelo na GPU. */
  async load(model, { onProgress, signal } = {}) {
    const resolved = this.#requireWebllmId(model);
    if (this.engine && this.loadedModelId === resolved.id) return;
    await this.unload();
    this.engine = await this.#createEngine(resolved, { onProgress, signal });
    this.loadedModelId = resolved.id;
  }

  /**
   * Só baixa: cria o engine (o que popula o cache), descarrega em
   * seguida e não mantém modelo carregado. Um modelo já carregado
   * neste motor não é tocado.
   */
  async download(model, { onProgress, signal } = {}) {
    const resolved = this.#requireWebllmId(model);
    if (this.engine && this.loadedModelId === resolved.id) {
      onProgress?.({ progress: 1, text: 'modelo já carregado' });
      return;
    }
    const temp = await this.#createEngine(resolved, { onProgress, signal });
    await temp.unload?.().catch(() => {});
  }

  async unload() {
    const engine = this.engine;
    this.engine = null;
    this.loadedModelId = null;
    if (engine) await engine.unload?.();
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
    if (this.loadedModelId === resolved.id) await this.unload();
    const lib = await this.#library();
    if (typeof lib.deleteModelInCache !== 'function') {
      throw new Error(
        'A biblioteca WebLLM carregada não expõe deleteModelInCache: ' +
          'não foi possível apagar o modelo do cache.',
      );
    }
    await lib.deleteModelInCache(resolved.webllmId);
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

    let emittedVisible = false;
    const attempt = async (withTools) => {
      const request = withTools ? { ...baseRequest, tools: engineTools } : baseRequest;
      const response = await this.engine.chat.completions.create(request);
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
