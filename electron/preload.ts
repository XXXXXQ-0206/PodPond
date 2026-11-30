import { contextBridge, ipcRenderer } from "electron";
import type { ControlPlaneBridge, ControlPlaneStreamMessage, McpBridge } from "../src/types/controlPlane";
import "./model-preload";

interface DesktopRuntimeInfo {
  platform: string;
  trayAvailable: boolean;
}

interface OpenExternalResult {
  opened: boolean;
}

const prefix = "podpond:control-plane:";
const controlPlane: ControlPlaneBridge = {
  getStatus: () => ipcRenderer.invoke(prefix + "status"),
  configure: (config) => ipcRenderer.invoke(prefix + "configure", config),
  login: () => ipcRenderer.invoke(prefix + "login"),
  loginLocal: (token) => ipcRenderer.invoke(prefix + "login-local", token),
  logout: () => ipcRenderer.invoke(prefix + "logout"),
  getRelayStatus: () => ipcRenderer.invoke(prefix + "relay-status"),
  setRelayEnabled: (enabled) => ipcRenderer.invoke(prefix + "relay-enable", enabled),
  request: (operation, input) => ipcRenderer.invoke(prefix + "request", { operation, input }),
  subscribe(options, onMessage) {
    const id = crypto.randomUUID();
    const channel = prefix + "stream:" + id;
    let subscribed = true;
    const onIpcMessage = (_: unknown, message: ControlPlaneStreamMessage) => onMessage(message);
    ipcRenderer.on(channel, onIpcMessage);
    void ipcRenderer.invoke(prefix + "start-stream", { id, options }).catch(() => {
      if (subscribed) onMessage({ type: "status", status: "disconnected" });
    }).finally(() => {
      if (!subscribed) void ipcRenderer.invoke(prefix + "stop-stream", id).catch(() => undefined);
    });
    return () => {
      subscribed = false;
      ipcRenderer.removeListener(channel, onIpcMessage);
      void ipcRenderer.invoke(prefix + "stop-stream", id).catch(() => undefined);
    };
  },
};

const mcpPrefix = "podpond:mcp:";
const mcp: McpBridge = {
  listServers: () => ipcRenderer.invoke(mcpPrefix + "list-servers"),
  saveServer: (input) => ipcRenderer.invoke(mcpPrefix + "save-server", input),
  removeServer: (id) => ipcRenderer.invoke(mcpPrefix + "remove-server", id),
  refresh: () => ipcRenderer.invoke(mcpPrefix + "refresh"),
  callTool: (serverId, toolName, args) => ipcRenderer.invoke(mcpPrefix + "call-tool", { serverId, toolName, args }),
};

const desktop = Object.freeze({
  getRuntimeInfo: (): Promise<DesktopRuntimeInfo> => ipcRenderer.invoke("podpond:get-runtime-info"),
  openExternal: (url: string): Promise<OpenExternalResult> => ipcRenderer.invoke("podpond:open-external", url),
  controlPlane: Object.freeze(controlPlane),
  mcp: Object.freeze(mcp),
});

contextBridge.exposeInMainWorld("superAiopsDesktop", desktop);
contextBridge.exposeInMainWorld("podpondDesktop", desktop);
