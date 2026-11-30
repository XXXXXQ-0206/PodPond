import { contextBridge, ipcRenderer } from 'electron';
import type { ModelApi, PromptOptimizeDelta } from '../src/types/model';

const modelApi: ModelApi = {
  list: () => ipcRenderer.invoke('model:list'),
  save: input => ipcRenderer.invoke('model:save', input),
  activate: id => ipcRenderer.invoke('model:activate', id),
  move: (id, direction) => ipcRenderer.invoke('model:move', { id, direction }),
  remove: id => ipcRenderer.invoke('model:remove', id),
  test: (id, keyId) => ipcRenderer.invoke('model:test', { id, ...(keyId ? { keyId } : {}) }),
  analyze: input => ipcRenderer.invoke('model:analyze', input),
  optimizePrompt: input => ipcRenderer.invoke('model:optimize-prompt', input),
  optimizePromptStream: input => ipcRenderer.invoke('model:optimize-prompt-stream', input),
  onOptimizePromptDelta: listener => {
    const handler = (_event: Electron.IpcRendererEvent, chunk: PromptOptimizeDelta) => {
      listener(chunk);
    };
    ipcRenderer.on('model:optimize-prompt-delta', handler);
    return () => {
      ipcRenderer.removeListener('model:optimize-prompt-delta', handler);
    };
  },
  cancelOptimizePrompt: requestId => ipcRenderer.invoke('model:optimize-prompt-cancel', requestId),
  addKeys: input => ipcRenderer.invoke('model:add-keys', input),
  activateKey: (profileId, keyId) => ipcRenderer.invoke('model:activate-key', { profileId, keyId }),
  setKeyEnabled: (profileId, keyId, enabled) => ipcRenderer.invoke('model:set-key-enabled', { profileId, keyId, enabled }),
  removeKey: (profileId, keyId) => ipcRenderer.invoke('model:remove-key', { profileId, keyId }),
  setFailover: (profileId, failoverEnabled) => ipcRenderer.invoke('model:set-failover', { profileId, failoverEnabled }),
  refreshBalances: target => ipcRenderer.invoke('model:refresh-balances', target ?? {}),
};
contextBridge.exposeInMainWorld('modelApi', Object.freeze(modelApi));
