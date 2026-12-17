/**
 * src/ai/engine/rules-engine.js — Motor básico por regras (fallback final).
 *
 * Responsabilidade:
 *   Responder sem modelo nenhum, via função de regras do app
 *   (answerFn), cumprindo o mesmo contrato dos motores de modelo.
 *   É o nível 3 do router: sem modelo compatível/instalado (ou com o
 *   modelo falhando), a conversa continua no modo básico.
 *
 * O que NÃO faz:
 *   Não baixa nada, não usa rede/GPU e não chama ferramenta: toolCalls
 *   é sempre []. Quem responde é a answerFn injetada pela fachada.
 */
import { BaseAIEngine } from './index.js';

export class RulesEngine extends BaseAIEngine {
  /**
   * @param {(text: string) => string|Promise<string>} answerFn
   *   recebe o texto da última mensagem do usuário e devolve a resposta
   */
  constructor(answerFn) {
    super('regras');
    this.answerFn =
      typeof answerFn === 'function' ? answerFn : () => 'Modo básico ativo.';
  }

  async chat(messages, _tools, options = {}) {
    const lastUser = [...(messages ?? [])]
      .reverse()
      .find((message) => message?.role === 'user');
    const content = String((await this.answerFn(lastUser?.content ?? '')) ?? '');
    // Streaming simulado: um único token com a resposta inteira.
    // onToken presente já indica streaming (stream só desliga se false).
    if (options?.stream !== false && typeof options?.onToken === 'function' && content) {
      options.onToken(content);
    }
    return { content, toolCalls: [], finishReason: 'stop' };
  }

  async load() {}

  async download() {}

  async unload() {}

  interrupt() {}

  async isInstalled() {
    return true; // regras não ocupam download: sempre disponíveis
  }

  async deleteModel() {}

  capabilities() {
    return {
      engine: 'regras',
      implemented: true,
      streaming: true, // simulado (1 token), p/ a UI não precisar de outro caminho
      toolCalling: false,
      offline: true,
      requiresWebGPU: false,
    };
  }
}
