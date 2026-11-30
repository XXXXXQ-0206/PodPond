import { useSyncExternalStore } from 'react';

const preferenceKey = 'super-aiops.inspect.enabled';
const changeEvent = 'super-aiops:inspect-change';
let fallback = false;
let storageWriteFailed = false;

export function inspectEnabled() {
  if (storageWriteFailed) return fallback;
  try {
    return window.localStorage.getItem(preferenceKey) === 'true';
  } catch {
    return fallback;
  }
}

export function setInspectEnabled(enabled: boolean) {
  fallback = enabled;
  try {
    window.localStorage.setItem(preferenceKey, String(enabled));
    storageWriteFailed = false;
  } catch {
    storageWriteFailed = true;
  }
  window.dispatchEvent(new Event(changeEvent));
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== preferenceKey && event.key !== null) return;
    storageWriteFailed = false;
    onChange();
  };
  window.addEventListener(changeEvent, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(changeEvent, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

export function useInspectEnabled() {
  return useSyncExternalStore(subscribe, inspectEnabled, () => false);
}
