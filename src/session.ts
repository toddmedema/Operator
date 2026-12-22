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

// Other private things kept through a reload are sealed the same way and share the store,
// so whatever clears the sign-in clears them too.
export async function keepSealed(name: string, parts: BufferSource[], instead?: string): Promise<void> {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const sealed = await Promise.all(
    parts.map(async (part) => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      return { iv, data: await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, part) };
    }),
  );
  await tx("readwrite", (s) => {
    const signedIn = s.count("session");
    // A write still on its way at sign-out must not put anything back.
    signedIn.onsuccess = () => {
      if (!signedIn.result) return;
      // Whatever this takes the place of goes in the same step, so there is never neither.
      if (instead) s.delete(under(instead));
      s.put({ key, parts: sealed }, name);
    };
    return signedIn;
  });
}

export async function dropSealed(name: string): Promise<void> {
  await tx("readwrite", (s) => s.delete(name));
}

const under = (prefix: string) => IDBKeyRange.bound(prefix, prefix + "\uffff");

export async function dropSealedUnder(prefix: string): Promise<void> {
  await tx("readwrite", (s) => s.delete(under(prefix)));
}

export async function sealedNames(prefix: string): Promise<string[]> {
  return (await tx("readonly", (s) => s.getAllKeys(under(prefix)))).map(String);
}

/** Everything sealed under a name starting with `prefix`. What can't be opened is left out. */
export async function readSealed(prefix: string): Promise<{ name: string; parts: ArrayBuffer[] }[]> {
  const range = under(prefix);
  let names!: IDBRequest<IDBValidKey[]>;
  const records = await tx<any[]>("readonly", (s) => {
    names = s.getAllKeys(range);
    return s.getAll(range);
  });
  const opened = await Promise.allSettled(
    records.map(async ({ key, parts }, i) => ({
      name: String(names.result[i]),
      parts: await Promise.all(
        parts.map((part: any) => crypto.subtle.decrypt({ name: "AES-GCM", iv: part.iv }, key, part.data)),
      ) as ArrayBuffer[],
    })),
  );
  return opened.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
}
