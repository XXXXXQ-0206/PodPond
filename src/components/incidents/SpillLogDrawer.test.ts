// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SuperAIOpsApi } from '../../services/apiClient';
import { SpillLogDrawer } from './SpillLogDrawer';

describe('SpillLogDrawer pagination reset', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('resets pagination cursor trail immediately when refId changes', async () => {
    const getSpillLog = vi.fn<SuperAIOpsApi['getSpillLog']>()
      .mockResolvedValueOnce({
        refId: 'spill-a',
        podName: 'order-api-1',
        namespace: 'demo-app',
        totalLines: 120,
        compressedTokens: 100,
        compressionRatio: '50%',
        lines: [{ number: 1, timestamp: '12:00:00', level: 'INFO', text: 'page 1' }],
        nextCursor: '50',
      })
      .mockResolvedValueOnce({
        refId: 'spill-a',
        podName: 'order-api-1',
        namespace: 'demo-app',
        totalLines: 120,
        compressedTokens: 100,
        compressionRatio: '50%',
        lines: [{ number: 51, timestamp: '12:00:01', level: 'INFO', text: 'page 2' }],
        nextCursor: '100',
      })
      .mockResolvedValueOnce({
        refId: 'spill-b',
        podName: 'redis-store-1',
        namespace: 'demo-app',
        totalLines: 20,
        compressedTokens: 40,
        compressionRatio: '50%',
        lines: [{ number: 1, timestamp: '12:00:02', level: 'WARN', text: 'other log' }],
      });
    const api = { getSpillLog } as unknown as SuperAIOpsApi;

    await act(async () => {
      root.render(createElement(SpillLogDrawer, { refId: 'spill-a', api, onClose: vi.fn() }));
      await Promise.resolve();
    });
    expect(getSpillLog).toHaveBeenNthCalledWith(1, 'spill-a', undefined);

    const nextBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent === '下一页')!;
    await act(async () => {
      nextBtn.click();
      await Promise.resolve();
    });
    expect(getSpillLog).toHaveBeenNthCalledWith(2, 'spill-a', '50');
    expect(container.textContent).toContain('第 2 页');

    // Switch refId directly without unmounting -> MUST request with cursor=undefined and show 第 1 页
    await act(async () => {
      root.render(createElement(SpillLogDrawer, { refId: 'spill-b', api, onClose: vi.fn() }));
      await Promise.resolve();
    });

    expect(getSpillLog).toHaveBeenNthCalledWith(3, 'spill-b', undefined);
    expect(getSpillLog).toHaveBeenCalledTimes(3);
    expect(container.textContent).toContain('第 1 页');
  });
});
