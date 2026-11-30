import type { CSSProperties } from 'react';
import type { ThinkingLevel } from '../../types/domain';
import { thinkingLevelMeta } from './thinkingLevels';

interface Props {
  level?: ThinkingLevel | null;
  size?: number;
  className?: string;
  decorative?: boolean;
}

export function ThinkingLogo({ level, size = 28, className, decorative = true }: Props) {
  const meta = thinkingLevelMeta(level);
  const style: CSSProperties = {
    width: size,
    height: size,
    ['--thinking-accent' as string]: meta.accent,
  };
  return (
    <span
      className={'thinking-logo-badge' + (className ? ' ' + className : '')}
      data-thinking-level={meta.id}
      style={style}
      aria-hidden={decorative ? true : undefined}
    >
      <img
        src={meta.logo}
        alt={decorative ? '' : `${meta.code} · ${meta.label}`}
        width={size}
        height={size}
        draggable={false}
      />
    </span>
  );
}
