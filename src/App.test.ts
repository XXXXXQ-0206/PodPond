// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialSnapshot } from './services/mockData';
import type { Thread } from './types/domain';
import { getThreadStatusPresentation, threadDisplayStatus } from './types/presentation';
import { IncidentStatus } from './components/incidents/IncidentStatus';
import { ConsoleErrorBoundary } from './App';

describe('App ErrorBoundary and defensive enum fallbacks', () => {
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
    vi.restoreAllMocks();
  });

  it('catches uncaught render exceptions in ConsoleErrorBoundary and renders recovery UI', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let shouldThrow = true;

    function Bomb() {
      if (shouldThrow) throw new Error('boom render failure');
      return createElement('div', null, 'recovered ok');
    }

    await act(async () => {
      root.render(createElement(ConsoleErrorBoundary, null, createElement(Bomb)));
    });

    expect(container.textContent).toContain('界面渲染发生异常');
    shouldThrow = false;
    const retryBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('重试'))!;
    expect(retryBtn).toBeTruthy();

    await act(async () => {
      retryBtn.click();
    });
    expect(container.textContent).toContain('recovered ok');
    expect(errorSpy).toHaveBeenCalled();
  });

  it('safely handles unrecognized backend thread outcome values without throwing TypeError', async () => {
    const weirdThread: Thread = {
      ...structuredClone(initialSnapshot.threads[0]),
      status: 'resolved',
      outcome: 'brand_new_future_outcome' as unknown as Thread['outcome'],
    };

    const display = threadDisplayStatus(weirdThread);
    expect(getThreadStatusPresentation(display).label).toBeTruthy();

    await act(async () => {
      root.render(createElement(IncidentStatus, { status: 'unknown_future_status' as unknown as Thread['status'] }));
    });
    expect(container.textContent).toBeTruthy();
  });
});
