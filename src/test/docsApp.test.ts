// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import indexHtml from '../../docs/index.html?raw';
import part1Js from '../../docs/wiki-data-part1.js?raw';
import part2Js from '../../docs/wiki-data-part2.js?raw';
import appJs from '../../docs/app.js?raw';

type RecordedListener = {
  target: EventTarget;
  type: string;
  listener: EventListenerOrEventListenerObject;
  options?: boolean | AddEventListenerOptions;
};

const activeListeners: RecordedListener[] = [];

afterEach(() => {
  while (activeListeners.length) {
    const item = activeListeners.pop()!;
    item.target.removeEventListener(item.type, item.listener, item.options);
  }
  localStorage.clear();
  window.history.replaceState(null, '', '/docs/');
  document.documentElement.innerHTML = '';
});

function bootDocsSite(initialHash = '') {
  const cleanHtml = indexHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  const bodyMatch = /<body[^>]*>([\s\S]*)<\/body>/i.exec(cleanHtml);
  window.history.replaceState(null, '', `/docs/${initialHash}`);
  document.body.innerHTML = bodyMatch ? bodyMatch[1] : cleanHtml;
  window.scrollTo = vi.fn();

  const origWinAdd = window.addEventListener.bind(window);
  const origDocAdd = document.addEventListener.bind(document);
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
    activeListeners.push({ target: window, type, listener, options });
    origWinAdd(type, listener, options);
  });
  vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
    activeListeners.push({ target: document, type, listener, options });
    origDocAdd(type, listener, options);
  });

  const origCreateElement = document.createElement.bind(document);
  const createdActiveDivs: HTMLElement[] = [];
  vi.spyOn(document, 'createElement').mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
    const el = origCreateElement(tagName, options);
    if (tagName.toLowerCase() === 'div') createdActiveDivs.push(el);
    return el;
  }) as typeof document.createElement);

  new Function(part1Js)();
  new Function(part2Js)();
  new Function(appJs)();
  document.dispatchEvent(new Event('DOMContentLoaded'));

  let activeDivImgCount = 0;
  for (const div of createdActiveDivs) {
    activeDivImgCount += div.querySelectorAll('img').length;
  }
  return { activeDivImgCount };
}

describe('docs/app.js wiki behavior', () => {
  it('uses DOMParser instead of active-document div.innerHTML and indexes deep page symbols beyond 220 chars', () => {
    const { activeDivImgCount } = bootDocsSite();
    expect(activeDivImgCount).toBe(0);

    const input = document.getElementById('globalSearchInput') as HTMLInputElement;
    const dropdown = document.getElementById('globalSearchResults') as HTMLElement;

    for (const deepSymbol of ['pg_advisory_xact_lock', 'PODPOND_ALERTMANAGER_TOKEN', '/webhooks/alertmanager']) {
      input.value = deepSymbol;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expect(dropdown.hidden).toBe(false);
      const results = Array.from(dropdown.querySelectorAll('.search-result-item'));
      expect(results.length).toBeGreaterThan(0);
      expect(dropdown.textContent?.toLowerCase()).toContain(deepSymbol.toLowerCase());
    }
  });

  it('re-synchronizes tools and Q&A filter chips when navigating away and back', () => {
    bootDocsSite('#2.4-observations-tools-and-spill-logs');

    const approvalChip = document.querySelector('#toolsRiskFilter [data-risk="approval"]') as HTMLButtonElement;
    expect(approvalChip).not.toBeNull();
    approvalChip.click();
    expect(approvalChip.classList.contains('is-active')).toBe(true);

    (document.querySelector('[data-page-id="1-overview"]') as HTMLButtonElement).click();
    (document.querySelector('[data-page-id="2.4-observations-tools-and-spill-logs"]') as HTMLButtonElement).click();

    const activeToolsChips = Array.from(document.querySelectorAll('#toolsRiskFilter .chip-btn.is-active'))
      .map(el => (el as HTMLElement).dataset.risk);
    expect(activeToolsChips).toEqual(['approval']);

    (document.querySelector('[data-page-id="8-review-qa"]') as HTMLButtonElement).click();
    const secChip = document.querySelector('#qaCategoryFilter [data-category="安全可控"]') as HTMLButtonElement;
    expect(secChip).not.toBeNull();
    secChip.click();
    (document.querySelector('[data-page-id="1-overview"]') as HTMLButtonElement).click();
    (document.querySelector('[data-page-id="8-review-qa"]') as HTMLButtonElement).click();

    const activeQaChips = Array.from(document.querySelectorAll('#qaCategoryFilter .chip-btn.is-active'))
      .map(el => (el as HTMLElement).dataset.category);
    expect(activeQaChips).toEqual(['安全可控']);
  });

  it('pushes browser history entries on user navigation and replaces only legacy initial hashes', () => {
    bootDocsSite('#overview');
    expect(window.location.hash).toBe('#1-overview');

    const pushSpy = vi.spyOn(window.history, 'pushState');
    const replaceSpy = vi.spyOn(window.history, 'replaceState');

    (document.querySelector('[data-page-id="2-backend-control-plane"]') as HTMLButtonElement).click();
    expect(pushSpy).toHaveBeenCalledWith({ pageId: '2-backend-control-plane' }, '', '#2-backend-control-plane');
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('#2-backend-control-plane');

    (document.querySelector('[data-page-id="8-review-qa"]') as HTMLButtonElement).click();
    expect(pushSpy).toHaveBeenCalledTimes(2);
    expect(window.location.hash).toBe('#8-review-qa');

    window.history.replaceState(null, '', '#2-backend-control-plane');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(document.querySelector('.wiki-h1')?.textContent).toContain('后端控制面');
  });
});
