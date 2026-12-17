/**
 * src/ai/engine/webllm-engine.js — Stub do motor WebLLM (principal web/PWA).
 *
 * Responsabilidade (futura):
 *   Rodar Qwen3 no navegador/PWA via WebGPU (1.7B web/celular, 4B desktop),
 *   100% local e gratuito, atrás da flag AI_ENABLED.
 *
 * O que NÃO faz (nesta etapa):
 *   Não importa WebLLM, não baixa modelo, não usa WebGPU, não faz rede.
 *   chat/load/unload lançam erro claro "não implementado nesta etapa".
 *   capabilities() só devolve o descritor estático do stub.
 */
import { BaseAIEngine } from './index.js';

export class WebLLMEngine extends BaseAIEngine {
  constructor() {
    super('webllm');
  }

  async chat(_messages, _tools) {
    throw new Error('WebLLMEngine.chat: não implementado nesta etapa (IA desligada, nenhum modelo baixado)');
  }

  async load(_model) {
    throw new Error('WebLLMEngine.load: não implementado nesta etapa (IA desligada, nenhum modelo baixado)');
  }

  async unload() {
    throw new Error('WebLLMEngine.unload: não implementado nesta etapa (IA desligada, nenhum modelo baixado)');
  }

  capabilities() {
    return {
      engine: 'webllm',
      implemented: false,
      streaming: false,
      toolCalling: false,
      offline: true, // quando implementado: roda local via WebGPU
      requiresWebGPU: true,
    };
  }
}
