/**
 * src/ai/router/hardware_detector.js — Detecção de hardware p/ o router.
 *
 * Responsabilidade:
 *   Ler sinais do aparelho (WebGPU, deviceMemory, núcleos, storage,
 *   plataforma, mobile/PWA, online, bateria) para o router escolher um
 *   modelo que caiba de verdade. Tudo com guarda: sem `navigator`
 *   (Node, teste, SSR) devolve um retrato "desconhecido", sem quebrar.
 *   Desconhecido é null — nunca inventar valor.
 *
 *   O Ollama local só é sondado (GET /api/tags) quando o chamador pede
 *   explicitamente com {checkOllama: true}; sem isso, ollamaAvailable
 *   fica null (não sondado), que o registry trata como "não exclui".
 *
 * O que NÃO faz:
 *   Não baixa modelo, não reserva GPU/memória, não identifica o usuário
 *   (nada de fingerprint) e não decide sozinho — quem decide é ai_router.
 */

const numberOrNull = (value) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const boolOrNull = (value) => (typeof value === 'boolean' ? value : null);

/**
 * Normaliza um retrato de hardware (real ou fake de teste) num formato único.
 * Campos desconhecidos viram null (webgpu/online/ollamaAvailable/
 * storagePersisted inclusive); isMobile/isPWA são booleanos (false =
 * sem sinal de mobile/PWA).
 *
 * @param {object} [raw]
 * @returns {{webgpu: boolean|null, deviceMemoryGB: number|null,
 *   hardwareConcurrency: number|null, storageAvailableMB: number|null,
 *   storageUsageMB: number|null, storagePersisted: boolean|null,
 *   platform: string|null, isMobile: boolean, isPWA: boolean,
 *   online: boolean|null, battery: {level: number, charging: boolean|null}|null,
 *   ollamaAvailable: boolean|null}}
 */
export function normalizeHardware(raw = {}) {
  const h = raw && typeof raw === 'object' ? raw : {};
  const battery =
    h.battery && typeof h.battery === 'object' && numberOrNull(h.battery.level) != null
      ? { level: h.battery.level, charging: boolOrNull(h.battery.charging) }
      : null;
  return {
    webgpu: boolOrNull(h.webgpu),
    deviceMemoryGB: numberOrNull(h.deviceMemoryGB) ?? numberOrNull(h.deviceMemory),
    hardwareConcurrency: numberOrNull(h.hardwareConcurrency),
    storageAvailableMB: numberOrNull(h.storageAvailableMB),
    storageUsageMB: numberOrNull(h.storageUsageMB),
    storagePersisted: boolOrNull(h.storagePersisted),
    platform:
      typeof h.platform === 'string' && h.platform.trim() ? h.platform : null,
    isMobile: h.isMobile === true,
    isPWA: h.isPWA === true,
    online: boolOrNull(h.online),
    battery,
    ollamaAvailable: boolOrNull(h.ollamaAvailable),
  };
}

/**
 * Classifica o aparelho numa faixa simples para o router.
 * @returns {'fraco'|'medio'|'forte'|'desconhecido'}
 */
export function classifyHardware(raw) {
  const h = normalizeHardware(raw);
  if (h.webgpu == null && h.deviceMemoryGB == null) return 'desconhecido';
  const ram = h.deviceMemoryGB ?? 0;
  // Sem WebGPU, um Ollama confirmado no desktop também sustenta modelo maior.
  const canRunBig = h.webgpu === true || h.ollamaAvailable === true;
  if (canRunBig && ram >= 8) return 'forte';
  if (canRunBig && ram >= 4) return 'medio';
  return 'fraco';
}

/** Sonda o Ollama local. Só é chamada com checkOllama explícito. */
async function probeOllama(fetchFn, ollamaUrl) {
  if (typeof fetchFn !== 'function') return null;
  const base = String(ollamaUrl ?? 'http://localhost:11434').replace(/\/+$/, '');
  const controller =
    typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), 1500)
    : null;
  try {
    const response = await fetchFn(`${base}/api/tags`, {
      method: 'GET',
      signal: controller?.signal,
    });
    return response?.ok === true;
  } catch {
    return false; // sondou e não respondeu: indisponível, não "desconhecido"
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Detecta o hardware do ambiente atual.
 *
 * @param {object} [env] ambiente injetável (testes); padrão: globalThis
 * @param {object} [options]
 * @param {boolean} [options.checkOllama] sondar o Ollama local (default false)
 * @param {Function} [options.fetchFn] fetch injetável p/ a sonda
 * @param {string} [options.ollamaUrl] base do Ollama (default localhost:11434)
 * @returns {Promise<object>} retrato normalizado + tier
 */
export async function detectHardware(env = globalThis, options = {}) {
  const nav = env?.navigator ?? null;
  const raw = {};

  if (nav) {
    // navigator presente sem gpu = navegador sem WebGPU (conhecido);
    // sem navigator nenhum, webgpu fica null (desconhecido).
    raw.webgpu = Boolean(nav.gpu);
    raw.deviceMemoryGB = numberOrNull(nav.deviceMemory);
    raw.hardwareConcurrency = numberOrNull(nav.hardwareConcurrency);
    raw.platform =
      (typeof nav.userAgentData?.platform === 'string' &&
        nav.userAgentData.platform) ||
      (typeof nav.platform === 'string' && nav.platform) ||
      null;
    raw.isMobile =
      nav.userAgentData?.mobile === true ||
      /Android|iPhone|iPad|Mobile/i.test(String(nav.userAgent ?? ''));
    raw.online = boolOrNull(nav.onLine);

    try {
      raw.isPWA =
        nav.standalone === true ||
        env.matchMedia?.('(display-mode: standalone)')?.matches === true;
    } catch {
      raw.isPWA = false;
    }

    try {
      if (typeof nav.storage?.estimate === 'function') {
        const estimate = await nav.storage.estimate();
        if (numberOrNull(estimate?.usage) != null) {
          raw.storageUsageMB = Math.round(estimate.usage / (1024 * 1024));
        }
        if (numberOrNull(estimate?.quota) != null) {
          const used = numberOrNull(estimate.usage) ?? 0;
          raw.storageAvailableMB = Math.max(
            0,
            Math.round((estimate.quota - used) / (1024 * 1024)),
          );
        }
      }
    } catch {
      // estimativa é opcional; nunca quebra a detecção
    }

    try {
      if (typeof nav.storage?.persisted === 'function') {
        raw.storagePersisted = boolOrNull(await nav.storage.persisted());
      }
    } catch {
      raw.storagePersisted = null;
    }

    try {
      if (typeof nav.getBattery === 'function') {
        const battery = await nav.getBattery();
        if (numberOrNull(battery?.level) != null) {
          raw.battery = {
            level: battery.level,
            charging: boolOrNull(battery.charging),
          };
        }
      }
    } catch {
      raw.battery = null; // getBattery nem existe em vários navegadores
    }
  }

  raw.ollamaAvailable = options?.checkOllama
    ? await probeOllama(
        options.fetchFn ?? env?.fetch ?? globalThis.fetch,
        options.ollamaUrl,
      )
    : null;

  const snapshot = normalizeHardware(raw);
  return { ...snapshot, tier: classifyHardware(snapshot) };
}
