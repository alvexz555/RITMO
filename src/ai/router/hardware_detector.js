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

/* Nenhuma sonda pode pendurar a detecção (e, por tabela, o painel e o
   chat): storage.estimate/getBattery/fetch pra localhost já travaram
   em aparelho real. Estourou o prazo = desconhecido (null), nunca espera. */
function withTimeout(promise, ms) {
  return Promise.race([
    Promise.resolve(promise),
    new Promise((resolve) => setTimeout(() => resolve(undefined), ms)),
  ]);
}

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
    const response = await withTimeout(fetchFn(`${base}/api/tags`, {
      method: 'GET',
      signal: controller?.signal,
    }), 1800);
    if (response === undefined) return false; // pendurou: indisponível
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
  // Sonda do Ollama em paralelo com as demais: prazos não somam.
  const ollamaPromise = options?.checkOllama
    ? probeOllama(options.fetchFn ?? env?.fetch ?? globalThis.fetch, options.ollamaUrl)
    : Promise.resolve(null);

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

    // Sondas assíncronas em paralelo, cada uma com prazo: o total da
    // detecção fica limitado mesmo se o aparelho pendurar numa delas.
    const [estimate, persisted, battery] = await Promise.all([
      typeof nav.storage?.estimate === 'function'
        ? withTimeout(Promise.resolve().then(() => nav.storage.estimate()).catch(() => undefined), 800)
        : undefined,
      typeof nav.storage?.persisted === 'function'
        ? withTimeout(Promise.resolve().then(() => nav.storage.persisted()).catch(() => undefined), 800)
        : undefined,
      typeof nav.getBattery === 'function'
        ? withTimeout(Promise.resolve().then(() => nav.getBattery()).catch(() => undefined), 800)
        : undefined,
    ]);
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
    raw.storagePersisted = boolOrNull(persisted);
    raw.battery = numberOrNull(battery?.level) != null
      ? { level: battery.level, charging: boolOrNull(battery.charging) }
      : null;
  }

  raw.ollamaAvailable = await ollamaPromise;

  const snapshot = normalizeHardware(raw);
  return { ...snapshot, tier: classifyHardware(snapshot) };
}
