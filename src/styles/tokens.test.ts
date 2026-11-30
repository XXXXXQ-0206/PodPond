import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('uses the shared Electron font scale and palette', () => {
  const theme = readFileSync(new URL('./reference/theme.css', import.meta.url), 'utf8');
  const roles = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');
  expect(theme).toContain('--font-ui-size: 14px');
  expect(theme).toContain('--font-code-size: 12px');
  expect(roles).toContain('--accent: var(--app-color-text-accent)');
});
