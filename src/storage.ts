/** localStorage that never throws: falls back to memory when storage is blocked (sandboxed iframes, private mode). */
export interface KeyValue {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export function memoryStorage(): KeyValue {
  const map = new Map<string, string>();
  return { get: (key) => map.get(key) ?? null, set: (key, value) => void map.set(key, value) };
}

export function safeStorage(): KeyValue {
  const fallback = memoryStorage();
  return {
    get(key) {
      try {
        return globalThis.localStorage?.getItem(key) ?? fallback.get(key);
      } catch {
        return fallback.get(key);
      }
    },
    set(key, value) {
      fallback.set(key, value);
      try {
        globalThis.localStorage?.setItem(key, value);
      } catch {}
    },
  };
}

export function readJson<T>(storage: KeyValue, key: string): T | undefined {
  const raw = storage.get(key);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}
