/**
 * Profiles and settings, saved in this browser only. One profile can be applied automatically
 * on every connect, but only if the user turns that on.
 */
import { loadJson, saveJson } from '../util';
import type { Eq } from './state';

export interface Profile {
  id: string;
  name: string;
  gain?: number;
  eq?: Eq;
  source?: 'bluetooth' | 'aux';
}

export interface ProfileStore {
  profiles: Profile[];
  /** profile applied on connect; null = off (default) */
  autoApplyId: string | null;
}

const KEY = 'wuzhi.profiles.v1';
const SETTINGS_KEY = 'wuzhi.settings.v1';

export function loadProfiles(): ProfileStore {
  const v = loadJson<ProfileStore>(KEY);
  if (!Array.isArray(v?.profiles)) return { profiles: [], autoApplyId: null };
  return { profiles: v.profiles.filter(isProfile), autoApplyId: v.autoApplyId ?? null };
}

export const saveProfiles = (s: ProfileStore): void => saveJson(KEY, s);

function isProfile(p: unknown): p is Profile {
  return !!p && typeof (p as Profile).id === 'string' && typeof (p as Profile).name === 'string';
}

export const newId = () => Math.random().toString(36).slice(2, 10);

export interface Settings {
  gainLimit: number;
  dropPhoneOnAux: boolean;
  auxPriority: boolean;
}

export function loadSettings(): Settings {
  const d: Settings = { gainLimit: 40, dropPhoneOnAux: false, auxPriority: false };
  const v = loadJson<Partial<Settings>>(SETTINGS_KEY);
  if (v) {
    if (typeof v.gainLimit === 'number' && v.gainLimit >= 0 && v.gainLimit <= 255) d.gainLimit = v.gainLimit;
    if (typeof v.dropPhoneOnAux === 'boolean') d.dropPhoneOnAux = v.dropPhoneOnAux;
    if (typeof v.auxPriority === 'boolean') d.auxPriority = v.auxPriority;
  }
  return d;
}

export const saveSettings = (s: Settings): void => saveJson(SETTINGS_KEY, s);
