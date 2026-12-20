import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { environment: 'node', restoreMocks: true, include: ['src/**/*.test.{ts,tsx}', 'electron/**/*.test.{ts,tsx}'] } });
