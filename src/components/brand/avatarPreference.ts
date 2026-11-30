import { useSyncExternalStore } from 'react';
import { avatarPresets, type AvatarPreset } from './avatarPresets';
import { avatarRoles, type AvatarRole } from './avatarRoles';

type AvatarPreferences = Readonly<Partial<Record<AvatarRole, AvatarPreset>>>;

const storageKey = 'podpond.brand.avatar-presets';
const defaults: AvatarPreferences = {};
const listeners = new Set<() => void>();
let preferences: AvatarPreferences | undefined;

function decodePreferences(raw: string | null): AvatarPreferences {
  if (!raw) return defaults;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return defaults;
    const result: Partial<Record<AvatarRole, AvatarPreset>> = {};
    for (const role of Object.keys(avatarRoles) as AvatarRole[]) {
      const value: unknown = (parsed as Record<string, unknown>)[role];
      if (typeof value === 'string' && Object.hasOwn(avatarPresets, value)) result[role] = value as AvatarPreset;
    }
    return result;
  } catch {
    return defaults;
  }
}

function getPreferences(): AvatarPreferences {
  if (preferences) return preferences;
  try {
    preferences = decodePreferences(window.localStorage.getItem(storageKey));
  } catch {
    preferences = defaults;
  }
  return preferences;
}

function syncStorage(event: StorageEvent) {
  if (event.key !== storageKey && event.key !== null) return;
  preferences = decodePreferences(event.newValue);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    // Recheck in case another tab updated the preference while this page was idle.
    preferences = undefined;
    window.addEventListener('storage', syncStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', syncStorage);
  };
}

export function setAvatarPreset(role: AvatarRole, preset: AvatarPreset): boolean {
  const next = { ...getPreferences() };
  if (preset === avatarRoles[role].defaultPreset) delete next[role];
  else next[role] = preset;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    return false;
  }
  preferences = next;
  for (const listener of listeners) listener();
  return true;
}

export function useAvatarPreferences() {
  return useSyncExternalStore(subscribe, getPreferences, () => defaults);
}
