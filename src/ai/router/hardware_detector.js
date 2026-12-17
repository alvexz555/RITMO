/**
 * src/ai/router/hardware_detector.js — Detecção de hardware p/ o router.
 *
 * Responsabilidade:
 *   Ler sinais do aparelho (WebGPU via navigator.gpu, deviceMemory,
 *   hardwareConcurrency, storage.estimate) para o router escolher um
 *   modelo que caiba de verdade. Tudo com guarda: sem `navigator`
 *   (Node, teste, SSR) devolve um retrato "desconhecido", sem quebrar.
 *
 * O que NÃO faz:
 *   Não baixa modelo, não reserva GPU/memória, não identifica o usuário
 *   (nada de fingerprint) e não decide sozinho — quem decide é ai_router.
 */

/**
 * Normaliza um retrato de hardware (real ou fake de teste) num formato único.
 * @param {object} [raw]
 */
export function normalizeHardware(raw = {}) {
  const h = raw && typeof raw === 'object' ? raw : {};
  return {
    webgpu: h.webgpu === true,
    deviceMemoryGB:
      typeof h.deviceMemoryGB === 'number'
        ? h.deviceMemoryGB
        : typeof h.deviceMemory === 'number'
          ? h.deviceMemory
          : null,
    hardwareConcurrency:
      typeof h.hardwareConcurrency === 'number' ? h.hardwareConcurrency : null,
    storageAvailableMB:
      typeof h.storageAvailableMB === 'number' ? h.storageAvailableMB : null,
    isMobile: h.isMobile === true,
  };
}

/**
 * Classifica o aparelho numa faixa simples para o router.
 * @returns {'fraco'|'medio'|'forte'|'desconhecido'}
 */
export function classifyHardware(raw) {
  const h = normalizeHardware(raw);
  if (!h.webgpu && h.deviceMemoryGB == null) return 'desconhecido';
  const ram = h.deviceMemoryGB ?? 0;
  if (h.webgpu && ram >= 8) return 'forte';
  if (h.webgpu && ram >= 4) return 'medio';
  return 'fraco';
}

/**
 * Detecta o hardware do ambiente atual.
 * @param {object} [env] ambiente injetável (testes); padrão: globalThis
 * @returns {Promise<object>} retrato normalizado + tier
 */
export async function detectHardware(env = globalThis) {
  const nav = env?.navigator ?? null;
  if (!nav) {
    return { ...normalizeHardware({}), tier: 'desconhecido' };
  }

  let storageAvailableMB = null;
  try {
    if (typeof nav.storage?.estimate === 'function') {
      const estimate = await nav.storage.estimate();
      if (typeof estimate?.quota === 'number') {
        const used = typeof estimate.usage === 'number' ? estimate.usage : 0;
        storageAvailableMB = Math.max(0, Math.round((estimate.quota - used) / (1024 * 1024)));
      }
    }
  } catch {
    storageAvailableMB = null; // estimativa é opcional; nunca quebra a detecção
  }

  const snapshot = normalizeHardware({
    webgpu: Boolean(nav.gpu),
    deviceMemoryGB: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    hardwareConcurrency:
      typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null,
    storageAvailableMB,
    isMobile: /Android|iPhone|iPad|Mobile/i.test(String(nav.userAgent ?? '')),
  });
  return { ...snapshot, tier: classifyHardware(snapshot) };
}
