/**
 * src/ai/engine/ollama-engine.js — Motor Ollama (opcional desktop).
 *
 * Responsabilidade:
 *   Falar com um Ollama local do usuário (http://localhost:11434) via
 *   fetch: listar instalados (/api/tags), baixar com progresso
 *   (/api/pull), apagar (/api/delete) e conversar em streaming NDJSON
 *   (/api/chat), cumprindo o mesmo contrato do WebLLM.
 *
 *   load() NÃO baixa: se o modelo não estiver instalado no Ollama,
 *   erro "modelo não instalado" — download é passo separado e
 *   autorizado (download()).
 *
 * O que NÃO faz:
 *   Não instala o Ollama, não assume que ele existe (isAvailable
 *   sonda), não executa ferramenta e não guarda conversa.
 */
import { BaseAIEngine, normalizeToolCalls, toEngineTools } from './index.js';
import { stripThink, ThinkStreamFilter } from './think.js';
import { getModel } from '../router/model_registry.js';

function resolveModel(model) {
  if (typeof model === 'string') return getModel(model);
  if (model && typeof model === 'object') {
    const catalog = model.id ? getModel(model.id) : null;
    return catalog ? { ...catalog, ...model, ollamaTag: model.ollamaTag ?? catalog.ollamaTag } : model;
  }
  return null;
}

/**
 * Lê um corpo NDJSON (uma linha JSON por evento) chamando onEvent por
 * linha. Aceita ReadableStream, async iterable ou texto puro — o fetch
 * real entrega stream; os testes injetam fakes simples.
 */
function abortError() {
  const error = new Error('Operação cancelada.');
  error.name = 'AbortError';
  return error;
}

async function readNdjson(response, onEvent, signal) {
  if (signal?.aborted) throw abortError();
  let buffer = '';
  const feed = (text) => {
    buffer += text;
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) onEvent(JSON.parse(line));
    }
  };
  const body = response?.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const onAbort = () => { reader.cancel?.().catch(() => {}); };
    signal?.addEventListener?.('abort', onAbort, { once: true });
    try {
      for (;;) {
        if (signal?.aborted) throw abortError();
        const { done, value } = await reader.read();
        if (signal?.aborted) throw abortError();
        if (done) break;
        feed(decoder.decode(value, { stream: true }));
      }
      feed(decoder.decode());
    } finally {
      signal?.removeEventListener?.('abort', onAbort);
    }
  } else if (body && typeof body[Symbol.asyncIterator] === 'function') {
    const decoder = new TextDecoder();
    for await (const chunk of body) {
      if (signal?.aborted) throw abortError();
      feed(typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true }));
    }
  } else if (typeof response?.text === 'function') {
    feed(await response.text());
  }
  if (signal?.aborted) throw abortError();
  const rest = buffer.trim();
  if (rest) onEvent(JSON.parse(rest));
}

export class OllamaEngine extends BaseAIEngine {
  /**
   * @param {object} [deps]
   * @param {Function} [deps.fetchFn] fetch injetável (testes)
   * @param {string} [deps.baseUrl] base do Ollama local
   * @param {number} [deps.timeoutMs] timeout das sondas (tags)
   */
  constructor({ fetchFn, baseUrl = 'http://localhost:11434', timeoutMs = 2000 } = {}) {
    super('ollama');
    this.fetchFn = fetchFn ?? ((...args) => globalThis.fetch(...args));
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.activeModel = null;
    this.chatController = null;
  }

  #requireTag(model) {
    const resolved = resolveModel(model);
    if (!resolved?.ollamaTag) {
      throw new Error(
        `${resolved?.name ?? model?.id ?? model} não tem tag Ollama no catálogo.`,
      );
    }
    return resolved;
  }

  async #fetch(path, init = {}, { timeout = false } = {}) {
    let controller = null;
    let timer = null;
    let signal = init.signal;
    if (timeout && typeof AbortController === 'function') {
      controller = new AbortController();
      timer = setTimeout(() => controller.abort(), this.timeoutMs);
      if (signal?.aborted) controller.abort();
      else signal?.addEventListener?.('abort', () => controller.abort(), { once: true });
      signal = controller.signal;
    }
    try {
      return await this.fetchFn(`${this.baseUrl}${path}`, { ...init, signal });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async #json(path, init, options) {
    const response = await this.#fetch(path, init, options);
    if (!response?.ok) {
      const detail =
        typeof response?.text === 'function'
          ? (await response.text().catch(() => '')).slice(0, 200)
          : '';
      throw new Error(
        `Ollama ${path} falhou (HTTP ${response?.status ?? '?'}). ${detail}`.trim(),
      );
    }
    return response;
  }

  /** O Ollama local está respondendo? Sonda curta em /api/tags. */
  async isAvailable() {
    try {
      const response = await this.#fetch('/api/tags', { method: 'GET' }, { timeout: true });
      return response?.ok === true;
    } catch {
      return false;
    }
  }

  /** Tags instaladas no Ollama ([] se ele não responder). */
  async #installedTags() {
    const response = await this.#json('/api/tags', { method: 'GET' }, { timeout: true });
    const data = await response.json();
    return (data?.models ?? [])
      .map((entry) => entry?.name ?? entry?.model)
      .filter((name) => typeof name === 'string');
  }

  async isInstalled(model) {
    const resolved = resolveModel(model);
    if (!resolved?.ollamaTag) return false;
    try {
      const tags = await this.#installedTags();
      return tags.includes(resolved.ollamaTag);
    } catch {
      return false; // Ollama fora do ar: não dá para afirmar instalação
    }
  }

  /**
   * Baixa o modelo no Ollama (POST /api/pull), com progresso
   * completed/total por camada. Só chamar após autorização do usuário.
   */
  async download(model, { onProgress, signal } = {}) {
    const resolved = this.#requireTag(model);
    if (signal?.aborted) throw abortError();
    const response = await this.#json('/api/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: resolved.ollamaTag, stream: true }),
      signal,
    });
    let bestProgress = 0;
    await readNdjson(response, (event) => {
      if (event?.error) throw new Error(`Ollama /api/pull: ${event.error}`);
      if (typeof onProgress !== 'function') return;
      // Evento sem total: null só antes de qualquer byte; depois,
      // mantém o melhor progresso já visto (nunca anda para trás).
      let progress = bestProgress > 0 ? bestProgress : null;
      if (typeof event?.total === 'number' && event.total > 0) {
        const completed = typeof event.completed === 'number' ? event.completed : 0;
        // O pull baixa várias camadas; o progresso não anda para trás.
        bestProgress = Math.max(bestProgress, Math.min(1, completed / event.total));
        progress = bestProgress;
      }
      onProgress({ progress, text: String(event?.status ?? '') });
    }, signal);
    if (signal?.aborted) throw abortError();
    onProgress?.({ progress: 1, text: 'download concluído' });
  }

  async deleteModel(model) {
    const resolved = this.#requireTag(model);
    const response = await this.#fetch('/api/delete', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: resolved.ollamaTag }),
    });
    if (response?.status === 404) return; // já não estava lá
    if (!response?.ok) {
      throw new Error(`Ollama /api/delete falhou (HTTP ${response?.status ?? '?'}).`);
    }
    if (this.activeModel?.id === resolved.id) this.activeModel = null;
  }

  /**
   * Marca o modelo como ativo. NÃO baixa nada: sem o modelo instalado
   * no Ollama, erro claro — download() é o passo autorizado separado.
   */
  async load(model, { onProgress, signal } = {}) {
    const resolved = this.#requireTag(model);
    if (signal?.aborted) throw abortError();
    if (!(await this.isInstalled(resolved))) {
      throw new Error(
        `modelo não instalado no Ollama: ${resolved.ollamaTag}. ` +
          'O download é um passo separado, com autorização do usuário.',
      );
    }
    if (signal?.aborted) throw abortError();
    this.activeModel = resolved;
    onProgress?.({ progress: 1, text: 'modelo pronto' });
  }

  async unload() {
    const model = this.activeModel;
    this.activeModel = null;
    if (!model?.ollamaTag) return;
    // keep_alive: 0 pede ao Ollama para liberar o modelo da RAM.
    // Best-effort: se ele já caiu, não há o que liberar.
    await this.#fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: model.ollamaTag, keep_alive: 0 }),
    }).catch(() => {});
  }

  interrupt() {
    this.chatController?.abort();
  }

  capabilities() {
    return {
      engine: 'ollama',
      implemented: true,
      streaming: true,
      toolCalling: true,
      offline: true, // processo local do usuário
      requiresWebGPU: false,
    };
  }

  async chat(messages, tools, options = {}) {
    if (!this.activeModel) {
      throw new Error('Ollama: nenhum modelo ativo. Chame load() antes do chat().');
    }
    const thinking = options?.thinking === true;
    const stream = Boolean(options?.stream ?? typeof options?.onToken === 'function');
    const body = {
      model: this.activeModel.ollamaTag,
      messages: messages ?? [],
      stream,
      think: thinking,
    };
    const engineTools = toEngineTools(tools);
    if (engineTools) body.tools = engineTools;
    if (typeof options?.temperature === 'number') {
      body.options = { temperature: options.temperature };
    }

    this.chatController =
      typeof AbortController === 'function' ? new AbortController() : null;
    const onAbort = () => this.chatController?.abort();
    if (options?.signal?.aborted) onAbort();
    else options?.signal?.addEventListener?.('abort', onAbort, { once: true });

    try {
      const response = await this.#json('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: this.chatController?.signal ?? options?.signal,
      });

      const filter = new ThinkStreamFilter();
      let content = '';
      const toolCalls = [];
      let usage;
      let finishReason;
      const emit = (visible) => {
        if (!visible) return;
        content += visible;
        if (stream) options?.onToken?.(visible);
      };

      await readNdjson(response, (event) => {
        if (event?.error) throw new Error(`Ollama /api/chat: ${event.error}`);
        const message = event?.message ?? {};
        if (typeof message.content === 'string' && message.content) {
          if (stream) emit(filter.push(message.content));
          else content += message.content;
        }
        if (Array.isArray(message.tool_calls)) toolCalls.push(...message.tool_calls);
        if (event?.done) {
          finishReason = event.done_reason ?? 'stop';
          if (
            typeof event.prompt_eval_count === 'number' ||
            typeof event.eval_count === 'number'
          ) {
            const promptTokens = event.prompt_eval_count ?? null;
            const completionTokens = event.eval_count ?? null;
            usage = {
              promptTokens,
              completionTokens,
              totalTokens:
                promptTokens != null && completionTokens != null
                  ? promptTokens + completionTokens
                  : null,
            };
          }
        }
      }, this.chatController?.signal ?? options?.signal);
      if (stream) emit(filter.flush());

      return {
        content: stream ? content : stripThink(content),
        toolCalls: normalizeToolCalls(toolCalls),
        usage,
        finishReason,
      };
    } finally {
      options?.signal?.removeEventListener?.('abort', onAbort);
      this.chatController = null;
    }
  }
}
