/**
 * src/ai/memory/index.js — AI Memory: memória da IA, SÓ local (IndexedDB).
 *
 * Responsabilidade:
 *   Guardar no aparelho, via IndexedDB nativo (sem dependência externa):
 *   histórico de conversa (history), preferências da IA (prefs), resumos
 *   de conversa (summaries) e metadados internos (meta — ex.: modelo
 *   escolhido, versão do prompt). Banco 'ritmo-ai-memory', versão 2.
 *   A migração v1 -> v2 só ADICIONA stores; o history da v1 é preservado.
 *
 * Regra dura (decisão aprovada):
 *   Esta memória NUNCA entra no sync do Supabase e nunca sai do aparelho.
 *   Não é a fonte da verdade do RITMO (missões/XP/saldo vivem no app);
 *   é só contexto de conversa, apagável pelo usuário a qualquer momento
 *   (clearMemory apaga TUDO da IA — e nada do app).
 *
 * Backend injetável (testes): createMemory({ indexedDB }) devolve um objeto
 * com os mesmos métodos usando aquele backend; os exports globais usam o
 * indexedDB do ambiente. Sem IndexedDB, os métodos lançam/rejeitam com
 * erro claro — nunca fingem persistência.
 *
 * O que NÃO faz:
 *   Não sincroniza, não faz rede, não guarda XP/saldo como verdade.
 */

export const MEMORY_DB_NAME = 'ritmo-ai-memory';
export const MEMORY_DB_VERSION = 2;

/** Stores da v2: nome -> opções de criação. */
const STORES = {
  history: { keyPath: 'id', autoIncrement: true },
  prefs: { keyPath: 'key' },
  summaries: { keyPath: 'id', autoIncrement: true },
  meta: { keyPath: 'key' },
};
const STORE_NAMES = Object.keys(STORES);

function unavailableError() {
  return new Error(
    'AI Memory: IndexedDB indisponível neste ambiente (memória da IA é só local, no navegador/PWA)',
  );
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('AI Memory: erro no IndexedDB'));
  });
}

function clone(value) {
  if (value === undefined) return undefined;
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

/**
 * Cria uma instância da memória da IA.
 * @param {{indexedDB?: object, dbName?: string}} [options]
 *   indexedDB: backend injetado (testes). Omitido = indexedDB global.
 *   Passar null/undefined explicitamente = sem backend (erro claro ao usar).
 */
export function createMemory(options = {}) {
  const backend =
    'indexedDB' in options
      ? options.indexedDB
      : typeof indexedDB !== 'undefined'
        ? indexedDB
        : undefined;
  const defaultDbName = options.dbName ?? MEMORY_DB_NAME;
  const connections = new Map(); // dbName -> Promise<IDBDatabase>

  function isMemoryAvailable() {
    return !!backend && typeof backend.open === 'function';
  }

  function requireBackend() {
    if (!isMemoryAvailable()) throw unavailableError();
  }

  /**
   * Abre (e cria/migra, se preciso) o banco local da memória da IA.
   * @param {string} [dbName]
   * @returns {Promise<IDBDatabase>}
   */
  function open(dbName = defaultDbName) {
    requireBackend();
    if (connections.has(dbName)) return connections.get(dbName);
    const promise = new Promise((resolve, reject) => {
      const request = backend.open(dbName, MEMORY_DB_VERSION);
      /* IDB pode pendurar sem erro nem bloqueio (outra aba/versão,
         aparelho sob pressão): sem prazo, init/painel/chat esperavam
         pra sempre. Estourou = erro claro e a próxima chamada tenta
         abrir de novo (a conexão não fica envenenada no cache). */
      const timer = setTimeout(() => {
        connections.delete(dbName);
        reject(new Error('AI Memory: abertura do IndexedDB demorou demais neste aparelho'));
      }, 2500);
      const settle = (fn) => (value) => { clearTimeout(timer); fn(value); };
      const resolveOnce = settle(resolve);
      const rejectOnce = settle(reject);
      request.onupgradeneeded = () => {
        const db = request.result;
        // v1 -> v2: cria só as stores que faltam; history existente fica intacto.
        for (const name of STORE_NAMES) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name, STORES[name]);
          }
        }
      };
      request.onsuccess = () => resolveOnce(request.result);
      request.onerror = () => {
        connections.delete(dbName);
        rejectOnce(request.error ?? new Error('AI Memory: falha ao abrir o IndexedDB'));
      };
      request.onblocked = () => {
        connections.delete(dbName);
        rejectOnce(new Error('AI Memory: abertura do IndexedDB bloqueada por outra aba/versão'));
      };
    });
    connections.set(dbName, promise);
    return promise;
  }

  /** Roda `run(stores)` numa transação e espera o commit. */
  async function withStores(names, mode, run) {
    const db = await open();
    const tx = db.transaction(names, mode);
    const completed = new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('AI Memory: erro na transação'));
      tx.onabort = () => reject(tx.error ?? new Error('AI Memory: transação abortada'));
    });
    // Evita unhandled rejection se `run` falhar antes de esperarmos o commit.
    completed.catch(() => {});
    const stores = {};
    for (const name of names) stores[name] = tx.objectStore(name);
    const result = await run(stores);
    await completed;
    return result;
  }

  const withStore = (name, mode, run) => withStores([name], mode, (stores) => run(stores[name]));

  // --- history -----------------------------------------------------------

  /**
   * Acrescenta uma entrada ao histórico local.
   * @param {{role: string, content: string, meta?: object}} entry
   * @returns {Promise<number>} id local da entrada
   */
  async function appendHistory(entry) {
    requireBackend();
    const record = {
      role: String(entry?.role ?? 'user'),
      content: String(entry?.content ?? ''),
      at: new Date().toISOString(),
    };
    if (entry?.meta !== undefined) record.meta = clone(entry.meta);
    return withStore('history', 'readwrite', (store) => requestToPromise(store.add(record)));
  }

  /**
   * Lista o histórico local (mais recentes por último).
   * @param {number} [limit] 0 = tudo (padrão 50)
   */
  async function listHistory(limit = 50) {
    requireBackend();
    const all = await withStore('history', 'readonly', (store) =>
      requestToPromise(store.getAll()),
    );
    return limit > 0 ? all.slice(-limit) : all;
  }

  // --- prefs / meta (chave -> valor) --------------------------------------

  async function getKeyed(storeName, key, fallback) {
    requireBackend();
    const record = await withStore(storeName, 'readonly', (store) =>
      requestToPromise(store.get(String(key))),
    );
    return record ? clone(record.value) : fallback;
  }

  async function setKeyed(storeName, key, value) {
    requireBackend();
    const record = { key: String(key), value: clone(value), updatedAt: new Date().toISOString() };
    await withStore(storeName, 'readwrite', (store) => requestToPromise(store.put(record)));
  }

  async function deleteKeyed(storeName, key) {
    requireBackend();
    await withStore(storeName, 'readwrite', (store) =>
      requestToPromise(store.delete(String(key))),
    );
  }

  const getPref = (key, fallback = null) => getKeyed('prefs', key, fallback);
  const setPref = (key, value) => setKeyed('prefs', key, value);
  const deletePref = (key) => deleteKeyed('prefs', key);
  const getMeta = (key, fallback = null) => getKeyed('meta', key, fallback);
  const setMeta = (key, value) => setKeyed('meta', key, value);
  const deleteMeta = (key) => deleteKeyed('meta', key);

  // --- summaries ----------------------------------------------------------

  /** Acrescenta um resumo de conversa. @returns {Promise<number>} id */
  async function appendSummary(text) {
    requireBackend();
    const record = {
      text: String(typeof text === 'object' && text !== null ? (text.text ?? '') : (text ?? '')),
      at: new Date().toISOString(),
    };
    return withStore('summaries', 'readwrite', (store) => requestToPromise(store.add(record)));
  }

  /** Lista os resumos (mais recentes por último). */
  async function listSummaries(limit = 50) {
    requireBackend();
    const all = await withStore('summaries', 'readonly', (store) =>
      requestToPromise(store.getAll()),
    );
    return limit > 0 ? all.slice(-limit) : all;
  }

  // --- export / stats / clear ---------------------------------------------

  /**
   * Exporta toda a memória da IA (para o usuário ver/baixar).
   * prefs e meta vêm como mapa chave -> valor.
   * @returns {Promise<{history: object[], prefs: object, summaries: object[], meta: object}>}
   */
  async function exportMemory() {
    requireBackend();
    const [history, prefRecords, summaries, metaRecords] = await withStores(
      STORE_NAMES,
      'readonly',
      (stores) =>
        Promise.all(STORE_NAMES.map((name) => requestToPromise(stores[name].getAll()))),
    );
    const toMap = (records) => Object.fromEntries(records.map((r) => [r.key, clone(r.value)]));
    return { history, prefs: toMap(prefRecords), summaries, meta: toMap(metaRecords) };
  }

  /** @returns {Promise<{historyCount: number, approxBytes: number}>} */
  async function memoryStats() {
    requireBackend();
    const exported = await exportMemory();
    const json = JSON.stringify(exported);
    const approxBytes =
      typeof TextEncoder === 'function' ? new TextEncoder().encode(json).length : json.length;
    return { historyCount: exported.history.length, approxBytes };
  }

  /** Apaga TODA a memória da IA (history/prefs/summaries/meta). Nada do app. */
  async function clearMemory() {
    requireBackend();
    await withStores(STORE_NAMES, 'readwrite', (stores) =>
      Promise.all(STORE_NAMES.map((name) => requestToPromise(stores[name].clear()))),
    );
  }

  return {
    isMemoryAvailable,
    open,
    appendHistory,
    listHistory,
    getPref,
    setPref,
    deletePref,
    getMeta,
    setMeta,
    deleteMeta,
    appendSummary,
    listSummaries,
    exportMemory,
    memoryStats,
    clearMemory,
  };
}

// Instância padrão (backend global), criada sob demanda para respeitar
// ambientes onde o indexedDB só aparece depois (e para não quebrar no Node).
let defaultMemory = null;
function defaults() {
  if (!defaultMemory) defaultMemory = createMemory();
  return defaultMemory;
}

/** @returns {boolean} true se IndexedDB existe neste ambiente */
export function isMemoryAvailable() {
  return typeof indexedDB !== 'undefined' && !!indexedDB;
}

export function open(dbName) {
  return defaults().open(dbName);
}
export function appendHistory(entry) {
  return defaults().appendHistory(entry);
}
export function listHistory(limit) {
  return defaults().listHistory(limit);
}
export function getPref(key, fallback) {
  return defaults().getPref(key, fallback);
}
export function setPref(key, value) {
  return defaults().setPref(key, value);
}
export function deletePref(key) {
  return defaults().deletePref(key);
}
export function getMeta(key, fallback) {
  return defaults().getMeta(key, fallback);
}
export function setMeta(key, value) {
  return defaults().setMeta(key, value);
}
export function deleteMeta(key) {
  return defaults().deleteMeta(key);
}
export function appendSummary(text) {
  return defaults().appendSummary(text);
}
export function listSummaries(limit) {
  return defaults().listSummaries(limit);
}
export function exportMemory() {
  return defaults().exportMemory();
}
export function memoryStats() {
  return defaults().memoryStats();
}
export function clearMemory() {
  return defaults().clearMemory();
}
