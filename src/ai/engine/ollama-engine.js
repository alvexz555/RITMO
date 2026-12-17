/**
 * src/ai/engine/ollama-engine.js — Stub do motor Ollama (opcional desktop).
 *
 * Responsabilidade (futura):
 *   Falar com um Ollama local do usuário no desktop (Qwen3 4B, 8B/14B
 *   opcionais), como alternativa ao WebLLM quando houver mais hardware.
 *
 * O que NÃO faz (nesta etapa):
 *   Não faz nenhuma requisição (nem localhost), não baixa modelo,
 *   não assume que o Ollama está instalado. chat/load/unload lançam
 *   erro claro "não implementado nesta etapa". capabilities() só
 *   devolve o descritor estático do stub.
 */
import { BaseAIEngine } from './index.js';

export class OllamaEngine extends BaseAIEngine {
  constructor() {
    super('ollama');
  }

  async chat(_messages, _tools) {
    throw new Error('OllamaEngine.chat: não implementado nesta etapa (IA desligada, nenhum modelo baixado)');
  }

  async load(_model) {
    throw new Error('OllamaEngine.load: não implementado nesta etapa (IA desligada, nenhum modelo baixado)');
  }

  async unload() {
    throw new Error('OllamaEngine.unload: não implementado nesta etapa (IA desligada, nenhum modelo baixado)');
  }

  capabilities() {
    return {
      engine: 'ollama',
      implemented: false,
      streaming: false,
      toolCalling: false,
      offline: true, // quando implementado: processo local do usuário
      requiresWebGPU: false,
    };
  }
}
