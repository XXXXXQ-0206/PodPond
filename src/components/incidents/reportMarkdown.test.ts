import { describe, expect, it } from 'vitest';
import { reportMarkdownForDisplay } from './reportMarkdown';

describe('report markdown presentation', () => {
  it('retains markdown structure while removing private identifiers and translating tool labels', () => {
    const source = [
      '# 诊断复盘',
      '',
      '- 检查 `tail_pod_logs`，详见 T-0123456789abcdef0123456789abcdef。',
      '',
      '| 项目 | 结果 |',
      '| --- | --- |',
      '| 就绪 | 1/1 |',
      '',
      '```text',
      'spill-ref T-0123456789abcdef0123456789abcdef',
      '```',
      '[关联记录](https://example.internal/T-0123456789abcdef0123456789abcdef)',
    ].join('\n');

    const markdown = reportMarkdownForDisplay(source);

    expect(markdown).toContain('# 诊断复盘');
    expect(markdown).toContain('- 检查 `容器日志`，详见 该会话。');
    expect(markdown).toContain('| 就绪 | 1/1 |');
    expect(markdown).toContain('spill-ref 该会话');
    expect(markdown).toContain('关联记录');
    expect(markdown).not.toContain('0123456789abcdef');
    expect(markdown).not.toContain('https://example.internal');
  });

  it('keeps code fences and filters proposal identifiers without removing neighbouring content', () => {
    const markdown = reportMarkdownForDisplay([
      '## 待审提案',
      '- 当前提案。',
      '- 提案：`proposal-0123456789abcdef0123456789abcdef`',
      '```yaml',
      'spec:',
      '  replicas: 3',
      '```',
    ].join('\n'));

    expect(markdown).toBe(['## 待审提案', '- 当前提案。', '```yaml', 'spec:', '  replicas: 3', '```'].join('\n'));
  });
});
