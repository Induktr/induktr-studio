import react from '@vitejs/plugin-react';
import { resolve } from 'path';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

function createApiProxyTarget(apiOrigin: string) {
  return {
    target: apiOrigin,
    changeOrigin: true,
    configure: (proxy: {
      on: (event: string, cb: (err: Error, req: unknown, res: unknown) => void) => void;
    }) => {
      proxy.on('error', (_err, _req, res) => {
        const httpRes = res as {
          headersSent?: boolean;
          writableEnded?: boolean;
          writeHead?: (status: number, headers: Record<string, string>) => void;
          end?: (body: string) => void;
        };
        if (
          !httpRes ||
          typeof httpRes.writeHead !== 'function' ||
          httpRes.headersSent ||
          httpRes.writableEnded
        ) {
          return;
        }
        httpRes.writeHead(503, { 'Content-Type': 'application/json' });
        httpRes.end?.(
          JSON.stringify({
            errors: [
              {
                message: `API server unreachable on ${apiOrigin}. Start @induktr/api (bun dev).`,
              },
            ],
          }),
        );
      });
    },
  };
}

const apiOrigin =
  process.env.VITE_API_ORIGIN?.trim() || `http://localhost:${process.env.API_PORT || '4000'}`;
const webPort = Number(process.env.PORT) || 3000;

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
  server: {
    port: webPort,
    strictPort: process.env.STRICT_PORT === 'true' || Boolean(process.env.PORT),
    proxy: {
      '/graphql': createApiProxyTarget(apiOrigin),
      '/api': createApiProxyTarget(apiOrigin),
    },
  },
  build: {
    target: 'esnext',
    sourcemap: true,
  },
});
