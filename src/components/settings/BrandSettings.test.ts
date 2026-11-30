// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrandSettings } from './BrandSettings';

const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;

describe('brand and avatar settings', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.clear();
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function render() {
    await act(async () => root.render(createElement(BrandSettings)));
  }

  it('shows every role and all nine presets', async () => {
    await render();
    expect(container.querySelectorAll('.brand-role-row')).toHaveLength(12);
    expect(container.querySelector('[aria-label="Router头像色系"] option[value="watchdogAlert"]')).not.toBeNull();
  });

  it('applies the selected palette to that role and stores only the local preference', async () => {
    await render();
    const select = container.querySelector<HTMLSelectElement>('[aria-label="Router头像色系"]');
    if (!select) throw new Error('Missing Router palette selector');

    await act(async () => {
      select.value = 'worker2';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(container.querySelector('.brand-role-row .brand-role-description')?.textContent).toContain('苏打晴空蓝');
    expect(container.querySelector('[data-avatar-preset="worker2"]')).not.toBeNull();
    expect(JSON.parse(localStorage.getItem('podpond.brand.avatar-presets') ?? '{}')).toEqual({ router: 'worker2' });

    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Router头像色系"]')?.value).toBe('worker2');
  });

  it('restores the default palette independently for one role', async () => {
    localStorage.setItem('podpond.brand.avatar-presets', JSON.stringify({ router: 'worker2', watchdog: 'guardrail' }));
    await render();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="重置“Router”色系"]')?.click());
    expect(JSON.parse(localStorage.getItem('podpond.brand.avatar-presets') ?? '{}')).toEqual({ watchdog: 'guardrail' });
  });

  it('displays all six thinking effort mascots and persists the selected thinking default', async () => {
    await render();
    const tiles = container.querySelectorAll<HTMLButtonElement>('[aria-label="思考强度形象矩阵"] [role="radio"]');
    expect(tiles).toHaveLength(6);
    expect(container.textContent).toContain('奶蛋');
    expect(container.textContent).toContain('奶豆');
    expect(container.textContent).toContain('小奶蛙');
    expect(container.textContent).toContain('奶蛙');
    expect(container.textContent).toContain('奶格玛');
    expect(container.textContent).toContain('奶神');

    const ultraTile = Array.from(tiles).find(tile => tile.textContent?.includes('ULTRA'));
    expect(ultraTile).toBeDefined();
    await act(async () => ultraTile!.click());
    expect(localStorage.getItem('podpond.agent.thinking-level')).toBe('ultra');
    expect(ultraTile!.getAttribute('aria-checked')).toBe('true');

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="重置默认思考强度"]')?.click());
    expect(localStorage.getItem('podpond.agent.thinking-level')).toBeNull();
    const midTile = Array.from(tiles).find(tile => tile.textContent?.includes('MID'));
    expect(midTile?.getAttribute('aria-checked')).toBe('true');
    expect(container.querySelector('.brand-thinking-tile-copy span')).toBeNull();
  });
});
