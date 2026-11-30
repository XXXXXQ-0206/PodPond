import { threadStatusPresentation, type ThreadDisplayStatus } from '../../types/presentation';
import { StatusBadge } from '../shared/StatusBadge';

export function IncidentStatus({ status }: { status: ThreadDisplayStatus }) {
  const { label, tone } = threadStatusPresentation[status];
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}
