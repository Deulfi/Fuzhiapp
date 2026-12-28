import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadJson, saveJson } from '../src/util';

describe('localStorage helpers', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('round-trips values, and null removes the key', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    saveJson('cap', 30);
    expect(loadJson('cap')).toBe(30);
    saveJson('cap', null);
    expect(store.has('cap')).toBe(false);
    expect(loadJson('cap')).toBeNull();
    store.set('cap', '{broken');
    expect(loadJson('cap')).toBeNull();
  });

  it('survives blocked storage', () => {
    const blocked = () => {
      throw new Error('denied');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(loadJson('cap')).toBeNull();
    expect(() => saveJson('cap', 1)).not.toThrow();
  });
});
