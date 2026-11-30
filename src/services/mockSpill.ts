import type { SpillLogLine, SpillLogPage } from '../types/domain';
import { spillLogs } from './mockData';

// Deterministic full fixtures are generated on demand. Start at the tail where the diagnostic evidence lives.
export function readMockSpill(refId: string, cursor?: string, podName?: string): SpillLogPage | undefined {
  const template = spillLogs[refId.split(':')[0]];
  if (!template) return undefined;
  if (cursor !== undefined && !/^[1-9]\d*$/.test(cursor)) throw new Error('无效的日志游标');
  const end = cursor === undefined ? template.totalLines : Number(cursor);
  if (!Number.isSafeInteger(end) || end > template.totalLines) throw new Error('日志游标超出范围');
  const start = Math.max(1, end - 127);
  const anchor = template.lines[0];
  const origin = Date.parse('2000-01-01T' + anchor.timestamp + 'Z');
  const evidence = new Map(template.lines.map(line => [line.number, line]));
  const lines: SpillLogLine[] = [];
  for (let number = start; number <= end; number++) {
    lines.push(evidence.get(number) ?? {
      number, timestamp: new Date(origin + (number - anchor.number) * 250).toISOString().slice(11, 23),
      level: 'INFO', text: `request_id=${number.toString(16)} GET /healthz · probe completed`,
    });
  }
  return structuredClone({ ...template, refId, podName: podName ?? template.podName, lines, nextCursor: start > 1 ? String(start - 1) : undefined });
}

