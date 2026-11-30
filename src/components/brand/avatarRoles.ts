import type { AgentTeamMember, ThreadStatus } from '../../types/domain';
import type { AvatarPreset, AvatarState } from './avatarPresets';

type RoleDefinition = { label: string; defaultPreset: AvatarPreset };

export const avatarRoles = {
  router: { label: 'Router', defaultPreset: 'router' },
  worker1: { label: '主排障助手', defaultPreset: 'worker1' },
  worker2: { label: '并行排障助手', defaultPreset: 'worker2' },
  worker3: { label: '协作助手', defaultPreset: 'worker3' },
  lead: { label: '事务协调', defaultPreset: 'worker1' },
  diagnostician: { label: '现象诊断', defaultPreset: 'worker2' },
  recovery_reviewer: { label: '恢复方案复核', defaultPreset: 'worker3' },
  guardrail: { label: '审批护栏', defaultPreset: 'guardrail' },
  watchdog: { label: 'Watchdog', defaultPreset: 'watchdog' },
  watchdogAlert: { label: 'Watchdog 告警', defaultPreset: 'watchdogAlert' },
  fastpath: { label: 'Fast Path', defaultPreset: 'fastpath' },
  human: { label: '值班人员', defaultPreset: 'human' },
} as const satisfies Record<string, RoleDefinition>;

export type AvatarRole = keyof typeof avatarRoles;
const workerRoles = ['worker1', 'worker2', 'worker3'] as const;

export function workerAvatarRole(workerId: string) {
  const numbered = /^worker[-_ ]?0?([1-3])$/i.exec(workerId);
  if (numbered) return workerRoles[Number(numbered[1]) - 1];

  // Runtime worker IDs are opaque. Keep reused workers on the same preset slot.
  let slot = 0;
  for (const character of workerId) {
    slot = (slot * 31 + character.codePointAt(0)!) % 2147483647;
  }
  return workerRoles[slot % workerRoles.length];
}

export function avatarStateFor(status: ThreadStatus | AgentTeamMember['status']): AvatarState {
  if (status === 'running') return 'thinking';
  if (status === 'pending_approval' || status === 'failed') return 'alert';
  return 'idle';
}
