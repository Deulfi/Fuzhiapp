export const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Read JSON from localStorage. Missing, corrupt or blocked storage reads as null. */
export function loadJson<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

/** Write JSON to localStorage; null removes the key. */
export function saveJson(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage blocked or full: the value lasts for this page only */
  }
}
