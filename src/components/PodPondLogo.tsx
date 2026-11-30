const statusLabels = {
  healthy: '正常',
  diagnosing: '诊断中',
  pending: '待审批',
} as const;

export function PodPondLogo({ status }: { status: keyof typeof statusLabels }) {
  return (
    <span className="podpond-brand">
      <svg className="podpond-logo" width="22" height="22" viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="60" height="60" rx="14" fill="#F6CE18" stroke="#E5BC00" strokeWidth="1.5" />
        <circle cx="34" cy="28" r="17.5" fill="#6DA63B" />
        <circle cx="34" cy="28" r="10.5" fill="#0F172A" />
        <circle cx="38.2" cy="23.8" r="2.4" fill="#FFFFFF" />
        <circle cx="40.3" cy="27.5" r="1.15" fill="#FFFFFF" />
        <rect x="8.5" y="49.5" width="15" height="4.8" rx="2.4" fill="#0F172A" />
      </svg>
      <span className="brand-title-status" data-status={status}>
        <span className="brand-title">PodPond</span>
        <span className="sr-only">· {statusLabels[status]}</span>
      </span>
    </span>
  );
}
