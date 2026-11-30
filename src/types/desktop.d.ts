import type { ModelApi } from './model';
import type { ControlPlaneBridge, McpBridge } from './controlPlane';

export interface DesktopBridge {
  getRuntimeInfo(): Promise<{ platform: string; trayAvailable: boolean }>;
  openExternal(url: string): Promise<{ opened: boolean }>;
  controlPlane?: ControlPlaneBridge;
  mcp?: McpBridge;
}

declare global {
  interface Window {
    modelApi?: ModelApi;
    superAiopsDesktop?: DesktopBridge;
    podpondDesktop?: DesktopBridge;
  }
}
