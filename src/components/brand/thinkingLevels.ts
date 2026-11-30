import type { ThinkingLevel } from '../../types/domain';
import highLogo from '../../assets/thinking/high.png';
import lowLogo from '../../assets/thinking/low.png';
import maxLogo from '../../assets/thinking/max.png';
import midLogo from '../../assets/thinking/mid.png';
import noneLogo from '../../assets/thinking/none.png';
import ultraLogo from '../../assets/thinking/ultra.png';

export interface ThinkingLevelMeta {
  id: ThinkingLevel;
  code: string;
  label: string;
  mascot: string;
  note: string;
  accent: string;
  logo: string;
}

export const DEFAULT_THINKING_LEVEL: ThinkingLevel = 'mid';
export const MAX_THINKING_LEVEL: ThinkingLevel = 'ultra';
export const THINKING_LEVEL_IDS: readonly ThinkingLevel[] = ['none', 'low', 'mid', 'high', 'max', 'ultra'];

export const THINKING_LEVELS: readonly ThinkingLevelMeta[] = [
  {
    id: 'none',
    code: 'NONE',
    label: '关闭',
    mascot: '奶蛋',
    note: '仅执行单维状态核查',
    accent: '#94A3B8',
    logo: noneLogo,
  },
  {
    id: 'low',
    code: 'LOW',
    label: '低',
    mascot: '奶豆',
    note: '最多 2 步只读观测',
    accent: '#60A5FA',
    logo: lowLogo,
  },
  {
    id: 'mid',
    code: 'MID',
    label: '标准',
    mascot: '小奶蛙',
    note: '多维排查与复核（默认）',
    accent: '#22C55E',
    logo: midLogo,
  },
  {
    id: 'high',
    code: 'HIGH',
    label: '高',
    mascot: '奶蛙',
    note: '日志与事件交叉分析',
    accent: '#F59E0B',
    logo: highLogo,
  },
  {
    id: 'max',
    code: 'MAX',
    label: '深度',
    mascot: '奶格玛',
    note: '并发信号与依赖溯源',
    accent: '#F97316',
    logo: maxLogo,
  },
  {
    id: 'ultra',
    code: 'ULTRA',
    label: '最高',
    mascot: '奶神',
    note: '全量上下文与附件核查',
    accent: '#EAB308',
    logo: ultraLogo,
  },
] as const;

const META_BY_ID: Record<ThinkingLevel, ThinkingLevelMeta> = Object.fromEntries(
  THINKING_LEVELS.map(item => [item.id, item]),
) as Record<ThinkingLevel, ThinkingLevelMeta>;

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === 'string' && Object.hasOwn(META_BY_ID, value);
}

export function thinkingLevelMeta(level?: ThinkingLevel | null): ThinkingLevelMeta {
  return (level && isThinkingLevel(level) ? META_BY_ID[level] : undefined) ?? META_BY_ID[DEFAULT_THINKING_LEVEL];
}
