import { PodPondAvatar } from './PodPondAvatar';
import { useAvatarPreferences } from './avatarPreference';
import { avatarRoles, type AvatarRole } from './avatarRoles';
import type { AvatarState } from './avatarPresets';

export function RoleAvatar({ role, state, size, className }: {
  role: AvatarRole;
  state?: AvatarState;
  size?: number;
  className?: string;
}) {
  const preferences = useAvatarPreferences();
  const paletteRole = role === 'watchdog' && state === 'alert' ? 'watchdogAlert' : role;
  return <PodPondAvatar preset={preferences[paletteRole] ?? avatarRoles[paletteRole].defaultPreset}
    state={state ?? (role === 'watchdogAlert' ? 'alert' : 'idle')} size={size}
    className={className ? `role-avatar ${className}` : 'role-avatar'} />;
}
