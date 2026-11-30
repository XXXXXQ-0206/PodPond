import { useSyncExternalStore } from 'react';
import type { ThinkingLevel } from '../../types/domain';
import { DEFAULT_THINKING_LEVEL, isThinkingLevel } from './thinkingLevels';

const storageKey = 'podpond.agent.thinking-level';
const listeners = new Set<() => void>();
let currentLevel: ThinkingLevel | undefined;

function decodeLevel(raw: string | null): ThinkingLevel {
  return isThinkingLevel(raw) ? raw : DEFAULT_THINKING_LEVEL;
}

export function getThinkingLevel(): ThinkingLevel {
  if (currentLevel) return currentLevel;
  try {
    currentLevel = decodeLevel(window.localStorage.getItem(storageKey));
  } catch {
    currentLevel = DEFAULT_THINKING_LEVEL;
  }
  return currentLevel;
}

function syncStorage(event: StorageEvent) {
  if (event.key !== storageKey && event.key !== null) return;
  currentLevel = decodeLevel(event.newValue);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    currentLevel = undefined;
    window.addEventListener('storage', syncStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', syncStorage);
  };
}

export function setThinkingLevel(level: ThinkingLevel): boolean {
  const next = isThinkingLevel(level) ? level : DEFAULT_THINKING_LEVEL;
  try {
    if (next === DEFAULT_THINKING_LEVEL) window.localStorage.removeItem(storageKey);
    else window.localStorage.setItem(storageKey, next);
  } catch {
    return false;
  }
  currentLevel = next;
  for (const listener of listeners) listener();
  return true;
}

export function useThinkingLevel(): ThinkingLevel {
  return useSyncExternalStore(subscribe, getThinkingLevel, () => DEFAULT_THINKING_LEVEL);
}
