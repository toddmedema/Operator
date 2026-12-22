// The access token and the key protecting the encryption database are stored
// encrypted under a non-extractable WebCrypto key, which prevents raw key export.
// Same-origin scripts can still use the stored key to decrypt the session.

export interface Session {
  baseUrl: string;
  userId: string;
  deviceId: string;
  accessToken: string;
  cryptoStorageKey: Uint8Array;
}

const DB = "tm-session";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction("kv", mode);
      const req = run(t.objectStore("kv"));
      t.oncomplete = () => resolve(req.result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

export async function saveSession(session: Session): Promise<void> {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = JSON.stringify({ ...session, cryptoStorageKey: Array.from(session.cryptoStorageKey) });
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain));
  await tx("readwrite", (s) => s.put({ key, iv, data }, "session"));
}

export async function loadSession(): Promise<Session | null> {
  const rec = await tx<any>("readonly", (s) => s.get("session"));
  if (!rec) return null;
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: rec.iv }, rec.key, rec.data);
  const parsed = JSON.parse(new TextDecoder().decode(plain));
  return { ...parsed, cryptoStorageKey: new Uint8Array(parsed.cryptoStorageKey) };
}

export async function clearSession(): Promise<void> {
  await tx("readwrite", (s) => s.clear());
}
