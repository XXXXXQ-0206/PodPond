import type { ReactNode } from 'react';

export function StatusBadge({ tone, children }: { tone: 'critical' | 'warning' | 'healthy' | 'info' | 'pending' | 'error' | 'resolved'; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}
