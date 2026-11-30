import { createContext, useContext } from 'react';
import type { SuperAIOpsApi } from '../services/apiClient';
import type { ConsoleState } from './consoleReducer';
import type { ControlPlaneStatus } from '../types/controlPlane';
import type { AuthorizationPolicy, ConsoleAvailability } from '../types/domain';

export type PageName = 'agent' | 'events' | 'workloads' | 'tools' | 'audit' | 'benchmark' | 'settings';
export type SettingsGroupId = 'models' | 'prompts' | 'agents' | 'policy' | 'integrations' | 'developer' | 'brand';
export type ConnectionState = 'connecting' | 'connected' | 'disconnected';
export interface ConsoleContextValue {
  state: ConsoleState;
  api: SuperAIOpsApi;
  isMock: boolean;
  connection: ConnectionState;
  availability?: ConsoleAvailability;
  controlPlane: ControlPlaneStatus | undefined;
  setControlPlane: (value: ControlPlaneStatus) => void;
  page: PageName;
  setPage: (page: PageName) => void;
  settingsGroup?: SettingsGroupId;
  setSettingsGroup?: (group: SettingsGroupId) => void;
  selectThread: (id: string) => void;
  runWatchdogDrill: () => Promise<void>;
  approve: (id: string, proposalId?: string) => Promise<void>;
  rejectAndReplan: (id: string, instruction: string, proposalId?: string) => Promise<void>;
  holdApproval?: (id: string, proposalId: string) => Promise<void>;
  setAuthorizationPolicy?: (policy: AuthorizationPolicy) => Promise<AuthorizationPolicy>;
}
export const ConsoleContext = createContext<ConsoleContextValue | null>(null);
export function useConsole() {
  const value = useContext(ConsoleContext);
  if (!value) throw new Error('ConsoleProvider is missing');
  return value;
}
