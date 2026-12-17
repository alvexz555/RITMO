/**
 * src/ai/engine/index.js — Contrato (interface) do AI Engine.
 *
 * Responsabilidade:
 *   Definir o contrato único que qualquer motor de IA do RITMO deve cumprir,
 *   para o resto do sistema não depender de WebLLM nem de Ollama diretamente.
 *
 * Contrato:
 *   chat(messages, tools) -> Promise<{content, toolCalls?}>
 *   load(model)           -> Promise<void>   (carrega/baixa o modelo)
 *   unload()              -> Promise<void>   (libera memória do modelo)
 *   capabilities()        -> {engine, implemented, streaming, toolCalling, offline}
 *
 * O que NÃO faz:
 *   Não executa modelo nenhum, não baixa pesos, não conhece o state do RITMO
 *   e não executa ferramentas — quem valida/executa tool call é guard/ + tools/,
 *   sempre via funções oficiais do app e com confirmação quando exigido.
 */

export const ENGINE_METHODS = ['chat', 'load', 'unload', 'capabilities'];

/**
 * Classe base: implementações concretas sobrescrevem os métodos.
 * Os métodos da base lançam erro claro em vez de falhar em silêncio.
 */
export class BaseAIEngine {
  /** @param {string} name nome do motor ('webllm' | 'ollama') */
  constructor(name = 'base') {
    this.name = name;
  }

  async chat(_messages, _tools) {
    throw new Error(`AI Engine "${this.name}": chat() não implementado nesta etapa`);
  }

  async load(_model) {
    throw new Error(`AI Engine "${this.name}": load() não implementado nesta etapa`);
  }

  async unload() {
    throw new Error(`AI Engine "${this.name}": unload() não implementado nesta etapa`);
  }

  capabilities() {
    return {
      engine: this.name,
      implemented: false,
      streaming: false,
      toolCalling: false,
      offline: false,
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
