import { createServer } from 'node:net';
import { resolve } from 'node:path';

function parseWebPortArg(argv: string[]): number {
  const portFlagIndex = argv.findIndex((arg) => arg === '--port' || arg === '-p');
  if (portFlagIndex !== -1 && argv[portFlagIndex + 1]) {
    const parsed = Number(argv[portFlagIndex + 1]);
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
      return parsed;
    }
  }
  const inlineFlag = argv.find((arg) => arg.startsWith('--port='));
  if (inlineFlag) {
    const parsed = Number(inlineFlag.slice('--port='.length));
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
      return parsed;
    }
  }
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort <= 65535) {
    return envPort;
  }
  return 3000;
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      if (!address || typeof address === 'string') {
        srv.close(() => reject(new Error('Failed to allocate ephemeral API port')));
        return;
      }
      const { port } = address;
      srv.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
        } else {
          resolvePort(port);
        }
      });
    });
  });
}

async function main() {
  const rootDir = resolve(import.meta.dir, '..');
  const webPort = parseWebPortArg(process.argv.slice(2));
  const apiPort = await allocateFreePort();
  const apiOrigin = `http://127.0.0.1:${apiPort}`;
  const frontendUrl = `http://localhost:${webPort}`;

  console.log(`[PurpleFlow] Launching API on ${apiOrigin} and Web on ${frontendUrl}`);

  const apiProc = Bun.spawn(['bun', '--watch', 'src/main.ts'], {
    cwd: resolve(rootDir, 'apps/api'),
    env: {
      ...process.env,
      PORT: String(apiPort),
      FRONTEND_URL: frontendUrl,
    },
    stdout: 'inherit',
    stderr: 'inherit',
  });

  const webProc = Bun.spawn(
    ['bun', 'x', 'vite', '--port', String(webPort), '--strictPort'],
    {
      cwd: resolve(rootDir, 'apps/web'),
      env: {
        ...process.env,
        PORT: String(webPort),
        STRICT_PORT: 'true',
        VITE_API_ORIGIN: apiOrigin,
      },
      stdout: 'inherit',
      stderr: 'inherit',
    },
  );

  const shutdown = (code = 0) => {
    try {
      apiProc.kill();
    } catch {}
    try {
      webProc.kill();
    } catch {}
    process.exit(code);
  };

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));

  const exitCode = await Promise.race([
    apiProc.exited.then((code) => ({ source: 'api', code })),
    webProc.exited.then((code) => ({ source: 'web', code })),
  ]);

  console.error(`[PurpleFlow] Process ${exitCode.source} exited with code ${exitCode.code}`);
  shutdown(exitCode.code);
}

main().catch((err) => {
  console.error('[PurpleFlow] Launcher failed:', err);
  process.exit(1);
});
