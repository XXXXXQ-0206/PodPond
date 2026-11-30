// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MarkdownContent } from './MarkdownContent';

const hosts: HTMLDivElement[] = [];

afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
  vi.restoreAllMocks();
});

async function render(source: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  hosts.push(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(MarkdownContent, { source, variant: 'report' })));
  return { host };
}

it('renders GitHub tables, formatting, lists, quotes and fenced code without rendering raw HTML', async () => {
  const { host } = await render([
    '## Findings', '', '| Check | Result |', '| --- | --- |', '| Events | **2 warnings** |', '',
    '- `redis-store` reachable', '- ~~old target~~', '', '> Observe before changing.', '',
    '```yaml', 'replicas: 3', '```', '', '<script>bad()</script>', '<img src=x onerror=bad()>',
  ].join('\n'));

  expect(host.querySelector('h2')?.textContent).toBe('Findings');
  expect(host.querySelector('table tbody td strong')?.textContent).toBe('2 warnings');
  expect(host.querySelectorAll('li')).toHaveLength(2);
  expect(host.querySelector('blockquote')?.textContent).toContain('Observe before changing.');
  expect(host.querySelector('pre code')?.textContent).toContain('replicas: 3');
  expect(host.querySelector('script')).toBeNull();
  expect(host.querySelector('img')).toBeNull();
});

it('blocks unsafe link schemes and copies fenced code as plain text', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const { host } = await render('[unsafe](javascript:alert(1)) [guide](https://example.com)\n\n```json\n{"replicas":3}\n```');

  expect(host.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
  expect(host.querySelector('.markdown-content')?.textContent).toContain('unsafe');
  expect(host.querySelector('.markdown-content')?.textContent).not.toContain('javascript:');
  await act(async () => host.querySelector<HTMLButtonElement>('.markdown-copy-code')?.click());
  expect(writeText).toHaveBeenCalledWith('{"replicas":3}\n');
  expect(host.querySelector('.markdown-copy-code')?.getAttribute('aria-label')).toBe('代码已复制');
});
