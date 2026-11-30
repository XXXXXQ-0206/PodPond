import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

interface DevControlPlaneFile {
  apiOrigin?: string;
  operatorToken?: string;
}

function loadDevControlPlane(): { apiOrigin: string; operatorToken: string } | null {
  const filePath = path.resolve(__dirname, '.dev-runtime/dev-control-plane.json');
  if (!existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as DevControlPlaneFile;
    if (typeof raw.apiOrigin === 'string' && raw.apiOrigin && typeof raw.operatorToken === 'string' && raw.operatorToken) {
      return { apiOrigin: raw.apiOrigin.replace(/\/$/, ''), operatorToken: raw.operatorToken };
    }
  } catch {
    return null;
  }
  return null;
}

export default defineConfig(({ command }) => {
  const devControlPlane = command === 'serve' ? loadDevControlPlane() : null;
  return {
    base: './',
    // The desktop inspector displays React component names in packaged builds.
    esbuild: { keepNames: true },
    plugins: [react(), tailwindcss()],
    define: {
      __POND_DEV_REAL_API__: JSON.stringify(Boolean(devControlPlane)),
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            react: ['react', 'react-dom'],
            markdown: ['react-markdown', 'remark-gfm'],
            icons: ['lucide-react'],
          },
        },
      },
    },
    server: {
      host: '127.0.0.1',
      strictPort: true,
      ...(devControlPlane && {
        proxy: {
          '/api/v1': {
            target: devControlPlane.apiOrigin,
            changeOrigin: false,
            configure(proxy) {
              proxy.on('proxyReq', (proxyReq) => {
                proxyReq.setHeader('Authorization', `Bearer ${devControlPlane.operatorToken}`);
              });
            },
          },
        },
      }),
    },
  };
});
