import { RestApiClient, type SuperAIOpsApi } from './apiClient';
import { MockApiClient } from './mockApi';
import { MockSseEngine } from './mockSseEngine';

export interface ConsoleRuntime {
  api: SuperAIOpsApi;
  mock: MockSseEngine | null;
}

export function createConsoleRuntime(
  baseUrl = import.meta.env.VITE_API_BASE_URL ||
    (typeof __POND_DEV_REAL_API__ !== 'undefined' && __POND_DEV_REAL_API__ ? '/api/v1' : undefined),
): ConsoleRuntime {
  if (baseUrl) return { api: new RestApiClient(baseUrl), mock: null };
  const mock = new MockSseEngine();
  return { api: new MockApiClient(mock), mock };
}

