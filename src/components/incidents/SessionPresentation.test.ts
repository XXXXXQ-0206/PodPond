import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialSnapshot } from '../../services/mockData';
import { ToolEvidence } from '../tools/ToolEvidence';
import { PostMortemPanel } from './PostMortemPanel';

const sessionId = 'T-38dbde2dc82a4710aa58be2c447c23f2';
const podName = 'order-api-5bbcb54dc9-t7lxf';

describe('session references in visible evidence', () => {
  it('omits the archived session ID and session link from the report preview', () => {
    const html = renderToStaticMarkup(createElement(PostMortemPanel, {
      thread: {
        ...initialSnapshot.threads[0],
        status: 'resolved',
        postMortem: [
          '## 故障复盘（' + sessionId + '）',
          '',
          '- [复查记录](https://example.com/sessions/' + sessionId + ')',
          '- Pod ' + podName + ' 已恢复。',
        ].join('\n'),
      },
      relatedThreads: [],
      workerNames: new Map(),
      onOpenApproval: () => undefined,
    }));
    expect(html).toContain('order-api 实例 已恢复');
    expect(html).not.toContain(sessionId);
    expect(html).not.toContain('https://example.com/sessions/');
    expect(html).not.toContain(podName);
  });

  it('labels the instance in the readable table and hides session IDs in raw evidence', () => {
    const html = renderToStaticMarkup(createElement(ToolEvidence, {
      observation: 'readiness',
      run: {
        toolId: 'list_pod_readiness',
        target: 'order-api',
        summary: '检查完成',
        durationMs: 20,
        observedAt: '18:00:00',
        result: {
          pods: [{ name: podName, ready: '1/1', status: 'Running', restarts: 0 }],
          session: sessionId,
          [sessionId]: 'history metadata',
        },
      },
    }));
    expect(html).toContain('order-api 实例');
    expect(html).toContain('运行中');
    expect(html).not.toContain(sessionId);
    expect(html.slice(0, html.indexOf('<details'))).not.toContain(podName);
  });
});
