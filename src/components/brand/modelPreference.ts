import { useSyncExternalStore } from 'react';
import type { RelayModelOption } from '../../types/domain';

const MODEL_PREF_KEY = 'podpond.agent.model';

export const DEFAULT_MODEL_ID = 'deepseek-flash';

export const FALLBACK_MODEL_OPTIONS: readonly RelayModelOption[] = [
  { id: 'deepseek-flash', label: 'deepseek-flash' },
  { id: 'deepseek-pro', label: 'deepseek-pro' },
];

export function normalizeOfficialModelId(modelId: string): string {
  const clean = modelId.trim();
  const lower = clean.toLowerCase();
  if (lower === 'deepseek-chat' || lower === 'deepseek-v3' || lower === 'deepseek-v4.1' || lower === 'deepseek-flash') {
    return 'deepseek-flash';
  }
  if (lower === 'deepseek-reasoner' || lower === 'deepseek-r1' || lower === 'deepseek-pro') {
    return 'deepseek-pro';
  }
  return clean;
}

const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function isValidModelId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._:/-]{1,128}$/.test(value.trim());
}

export function readPreferredModel(): string | null {
  try {
    const raw = window.localStorage.getItem(MODEL_PREF_KEY)?.trim();
    return isValidModelId(raw) ? normalizeOfficialModelId(raw) : null;
  } catch {
    return null;
  }
}

export function setPreferredModel(model: string): boolean {
  const clean = normalizeOfficialModelId(model);
  if (!isValidModelId(clean)) return false;
  try {
    window.localStorage.setItem(MODEL_PREF_KEY, clean);
  } catch {
    return false;
  }
  notify();
  return true;
}

export function usePreferredModel(fallback = DEFAULT_MODEL_ID): string {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      const onStorage = (event: StorageEvent) => {
        if (event.key === MODEL_PREF_KEY || event.key === null) listener();
      };
      window.addEventListener('storage', onStorage);
      return () => {
        listeners.delete(listener);
        window.removeEventListener('storage', onStorage);
      };
    },
    () => readPreferredModel() ?? fallback,
    () => fallback,
  );
}

export function mergeModelCatalog(
  remoteModels?: readonly RelayModelOption[] | null,
  localProfileModels?: readonly RelayModelOption[] | null,
  selectedModel?: string | null,
): RelayModelOption[] {
  const seen = new Set<string>();
  const merged: RelayModelOption[] = [];

  const append = (item: RelayModelOption) => {
    const id = normalizeOfficialModelId(item.id);
    if (!id || seen.has(id)) return;
    seen.add(id);
    const labelRaw = item.label?.trim();
    const normalizedLabel = labelRaw && normalizeOfficialModelId(labelRaw) === id ? id : (labelRaw || id);
    merged.push({ ...item, id, label: normalizedLabel });
  };

  for (const item of remoteModels ?? []) append(item);
  for (const item of localProfileModels ?? []) append(item);
  for (const item of FALLBACK_MODEL_OPTIONS) append(item);
  if (selectedModel && isValidModelId(selectedModel)) {
    const normalizedSelected = normalizeOfficialModelId(selectedModel);
    if (!seen.has(normalizedSelected)) {
      append({ id: normalizedSelected, label: normalizedSelected });
    }
  }
  return merged;
}
