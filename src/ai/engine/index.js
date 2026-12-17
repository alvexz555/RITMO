/**
 * src/ai/engine/index.js — Contrato (interface) do AI Engine.
 *
 * Responsabilidade:
 *   Definir o contrato único que qualquer motor de IA do RITMO cumpre
 *   (WebLLM, Ollama, regras), para a fachada WattsonAI não depender de
 *   nenhum motor diretamente.
 *
 * Contrato (a fachada consome exatamente isto):
 *   chat(messages, tools, options)
 *     -> Promise<{content, toolCalls: [{name, arguments}], usage?, finishReason?}>
 *     options: {stream, onToken(textoVisível), signal,
 *               thinking (default false), temperature}
 *     content/onToken nunca contêm bloco <think> (ver think.js).
 *   load(model, {onProgress, signal})     baixa (se preciso) + carrega
 *   download(model, {onProgress, signal}) só baixa, sem manter carregado
 *                                         quando o motor permite
 *   unload()                              libera o modelo da memória
 *   interrupt()                           interrompe a geração atual
 *   isInstalled(model) -> Promise<boolean>
 *   deleteModel(model)                    apaga o modelo do aparelho
 *   capabilities() -> {engine, implemented, streaming, toolCalling,
 *                      offline, requiresWebGPU}
 *
 *   model é um item do model_registry (id string também é aceito).
 *   onProgress recebe {progress: 0..1|null, text} — progress null quando
 *   o motor não sabe o total (não inventar percentual).
 *   usage, quando presente: {promptTokens, completionTokens, totalTokens}
 *   com null no que o motor não informou.
 *
 * O que NÃO faz:
 *   Não executa modelo nenhum e não executa ferramentas — quem valida/
 *   executa tool call é guard/ + tools/, sempre via funções oficiais
 *   do app e com confirmação quando exigido.
 */

export const ENGINE_METHODS = [
  'chat',
  'load',
  'unload',
  'interrupt',
  'capabilities',
  'isInstalled',
  'deleteModel',
  'download',
];

/**
 * Classe base: implementações concretas sobrescrevem os métodos.
 * Os métodos da base lançam erro claro em vez de falhar em silêncio.
 */
export class BaseAIEngine {
  /** @param {string} name nome do motor ('webllm' | 'ollama' | 'regras') */
  constructor(name = 'base') {
    this.name = name;
  }

  async chat(_messages, _tools, _options) {
    throw new Error(`AI Engine "${this.name}": chat() não implementado`);
  }

  async load(_model, _options) {
    throw new Error(`AI Engine "${this.name}": load() não implementado`);
  }

  async download(_model, _options) {
    throw new Error(`AI Engine "${this.name}": download() não implementado`);
  }

  async unload() {
    throw new Error(`AI Engine "${this.name}": unload() não implementado`);
  }

  interrupt() {}

  async isInstalled(_model) {
    return false;
  }

  async deleteModel(_model) {
    throw new Error(`AI Engine "${this.name}": deleteModel() não implementado`);
  }

  capabilities() {
    return {
      engine: this.name,
      implemented: false,
      streaming: false,
      toolCalling: false,
      offline: false,
      requiresWebGPU: false,
    };
  }
}

/**
 * Verifica se um objeto cumpre o contrato do AI Engine.
 * @param {unknown} engine
 * @returns {{ok: boolean, missing: string[]}}
 */
export function validateEngine(engine) {
  const missing = ENGINE_METHODS.filter(
    (method) => !engine || typeof engine[method] !== 'function',
  );
  return { ok: missing.length === 0, missing };
}

/**
 * Normaliza tool calls dos motores para [{name, arguments}] com
 * arguments sempre objeto. Aceita o formato OpenAI/WebLLM
 * ({function: {name, arguments: string|object}}), o do Ollama
 * ({function: {name, arguments: object}}) e o simples ({name, arguments}).
 * Argumentos que não são JSON válido viram {raw: string} — o guard
 * rejeita depois; aqui nada é executado nem descartado em silêncio.
 */
export function normalizeToolCalls(rawCalls) {
  if (!Array.isArray(rawCalls)) return [];
  const calls = [];
  for (const raw of rawCalls) {
    const fn = raw?.function ?? raw;
    const name = fn?.name;
    if (typeof name !== 'string' || !name) continue;
    let args = fn.arguments ?? {};
    if (typeof args === 'string') {
      try {
        args = args.trim() ? JSON.parse(args) : {};
      } catch {
        args = { raw: args };
      }
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      args = { value: args };
    }
    calls.push({ name, arguments: args });
  }
  return calls;
}

/**
 * Converte ferramentas do catálogo ({name, description, parameters})
 * para o formato que WebLLM e Ollama esperam
 * ({type: 'function', function: {name, description, parameters}}).
 * Ferramentas já nesse formato passam intactas.
 */
export function toEngineTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  return tools.map((tool) => {
    if (tool?.type === 'function' && tool.function?.name) return tool;
    return {
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description ?? '',
        parameters: tool.parameters ?? { type: 'object', properties: {} },
      },
    };
  });
}
