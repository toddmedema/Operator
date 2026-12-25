// The app was called The Matrix until it became Operator. What a browser saved under the old names is
// copied to the new ones before anything reads it, and deleted once the app has started on the copies.
// All of this, and the old lock in App.tsx, can go once no browser still has the old names.

export const OLD_DATABASES = [
  "tm-session",
  "matrix-js-sdk:tm-sync",
  "tm-crypto::matrix-sdk-crypto",
  "tm-crypto::matrix-sdk-crypto-meta",
];
export const OLD_AVATARS = "tm-avatars";
const MOVED = "op-moved";

const newName = (old: string) => old.replace("tm-", "op-");
const oldKeys = (storage: Storage) => Object.keys(storage).filter((key) => key.startsWith("tm-"));

const answer = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const written = (transaction: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  });

/** The database called `name`, or null if there is none. Looking doesn't create one. */
function openExisting(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    // With no version asked for, only a database that wasn't there needs an upgrade.
    request.onupgradeneeded = () => request.transaction!.abort();
    request.onsuccess = () => resolve(request.result);
    request.onerror = (event) => {
      event.preventDefault();
      if (request.error?.name === "AbortError") resolve(null);
      else reject(request.error);
    };
  });
}

/** Makes `name` a copy of `from`: the same version, stores, indexes and records. */
async function copy(from: IDBDatabase, name: string) {
  // Whatever an interrupted copy left.
  await answer(indexedDB.deleteDatabase(name));
  const stores = Array.from(from.objectStoreNames);
  const request = indexedDB.open(name, from.version);
  request.onupgradeneeded = () => {
    for (const store of stores) {
      const { keyPath, autoIncrement, indexNames, ...source } = describe(from, store);
      const target = request.result.createObjectStore(store, { keyPath, autoIncrement });
      for (const index of indexNames) {
        const { keyPath, unique, multiEntry } = source.index(index);
        target.createIndex(index, keyPath, { unique, multiEntry });
      }
    }
  };
  const to = await answer(request);
  try {
    for (const store of stores) {
      const source = from.transaction(store).objectStore(store);
      const [keys, values] = await Promise.all([answer(source.getAllKeys()), answer(source.getAll())]);
      const transaction = to.transaction(store, "readwrite");
      const target = transaction.objectStore(store);
      values.forEach((value, i) => (target.keyPath === null ? target.put(value, keys[i]) : target.put(value)));
      await written(transaction);
    }
  } finally {
    to.close();
  }
}

function describe(db: IDBDatabase, name: string) {
  const store = db.transaction(name).objectStore(name);
  return {
    keyPath: store.keyPath,
    autoIncrement: store.autoIncrement,
    indexNames: Array.from(store.indexNames),
    index: (index: string) => store.index(index),
  };
}

/**
 * Copies what's under the old names to the new ones, once. To be run by the one tab that holds the app,
 * before anything reads storage. If it fails, the old data is untouched and the next load tries again.
 */
export async function moveOldStorage() {
  if (localStorage.getItem(MOVED)) return;
  for (const name of OLD_DATABASES) {
    const from = await openExisting(name);
    if (!from) continue;
    try {
      await copy(from, newName(name));
    } finally {
      from.close();
    }
  }
  for (const storage of [localStorage, sessionStorage])
    for (const key of oldKeys(storage)) storage.setItem(newName(key), storage.getItem(key)!);
  localStorage.setItem(MOVED, "1");
}

/** Deletes what's left under the old names. Not before the app has started on the copies. */
export async function dropOldStorage() {
  for (const storage of [localStorage, sessionStorage])
    for (const key of oldKeys(storage)) storage.removeItem(key);
  for (const name of OLD_DATABASES) indexedDB.deleteDatabase(name);
  await globalThis.caches?.delete(OLD_AVATARS);
}
