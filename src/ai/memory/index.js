/**
 * src/ai/memory/index.js — AI Memory: memória da IA, SÓ local (IndexedDB).
 *
 * Responsabilidade:
 *   Guardar o histórico de conversa da IA no aparelho, via IndexedDB
 *   nativo (sem dependência externa): open/appendHistory/listHistory/
 *   clearMemory.
 *
 * Regra dura (decisão aprovada):
 *   Esta memória NUNCA entra no sync do Supabase e nunca sai do aparelho.
 *   Não é a fonte da verdade do RITMO (missões/XP/saldo vivem no app);
 *   é só contexto de conversa, apagável pelo usuário a qualquer momento.
 *
 * O que NÃO faz:
 *   Não sincroniza, não faz rede, não guarda XP/saldo como verdade,
 *   não roda fora do navegador (sem IndexedDB, lança erro claro).
 */

const DB_NAME = 'ritmo-ai-memory';
const DB_VERSION = 1;
const STORE = 'history';

let dbPromise = null;

/** @returns {boolean} true se IndexedDB existe neste ambiente */
export function isMemoryAvailable() {
  return typeof indexedDB !== 'undefined';
}

function requireIndexedDB() {
  if (!isMemoryAvailable()) {
    throw new Error(
      'AI Memory: IndexedDB indisponível neste ambiente (memória da IA é só local, no navegador/PWA)',
    );
  }
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Abre (e cria, na primeira vez) o banco local da memória da IA.
 * @param {string} [dbName]
 * @returns {Promise<IDBDatabase>}
 */
export function open(dbName = DB_NAME) {
  requireIndexedDB();
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
  });
  return dbPromise;
}

async function withStore(mode, run) {
  const db = await open();
  const tx = db.transaction(STORE, mode);
  const store = tx.objectStore(STORE);
  const result = await run(store);
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  return result;
}

/**
 * Acrescenta uma entrada ao histórico local.
 * @param {{role: string, content: string}} entry
 * @returns {Promise<number>} id local da entrada
 */
export async function appendHistory(entry) {
  requireIndexedDB();
  const record = {
    role: String(entry?.role ?? 'user'),
    content: String(entry?.content ?? ''),
    at: new Date().toISOString(),
  };
  return withStore('readwrite', (store) => requestToPromise(store.add(record)));
}

/**
 * Lista o histórico local (mais recentes por último).
 * @param {number} [limit]
 * @returns {Promise<Array<{id:number, role:string, content:string, at:string}>>}
 */
export async function listHistory(limit = 50) {
  requireIndexedDB();
  const all = await withStore('readonly', (store) => requestToPromise(store.getAll()));
  return limit > 0 ? all.slice(-limit) : all;
}

/** Apaga toda a memória local da IA neste aparelho. */
export async function clearMemory() {
  requireIndexedDB();
  await withStore('readwrite', (store) => requestToPromise(store.clear()));
}
