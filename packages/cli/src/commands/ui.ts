import { existsSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { displayError } from '../utils/display.js';

interface UiOptions {
  port?: number;
}

const DEFAULT_PORT = 3000;
const STARTUP_PATTERNS = [/ready in/i, /local:\s+http:\/\/localhost:\d+/i, /started server/i];

function getRepoRoot(): string {
  const currentFile = fileURLToPath(import.meta.url);
  return resolve(dirname(currentFile), '../../../..');
}

function getUiPackageDir(): string {
  return join(getRepoRoot(), 'packages', 'ui');
}

function resolveNextBin(uiDir: string): string {
  const require = createRequire(import.meta.url);
  return require.resolve('next/dist/bin/next', { paths: [uiDir] });
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

function createOutputHandler(
  writer: NodeJS.WriteStream,
  onReady: () => void,
  onPortInUse: () => void,
): (chunk: Buffer | string) => void {
  return (chunk) => {
    const text = chunk.toString();
    writer.write(text);

    if (text.includes('EADDRINUSE') || text.includes('is already in use')) {
      onPortInUse();
    }

    if (STARTUP_PATTERNS.some((pattern) => pattern.test(text))) {
      onReady();
    }
  };
}

export async function runUi(options: UiOptions): Promise<void> {
  const port = options.port ?? DEFAULT_PORT;
  const cwd = process.cwd();
  const bluecodeDir = join(cwd, '.bluecode');

  if (!existsSync(bluecodeDir)) {
    displayError("Run 'bluecode init' first");
    process.exit(1);
    return;
  }

  if (!isValidPort(port)) {
    displayError(`Invalid port: ${String(options.port)}`);
    process.exit(1);
    return;
  }

  const uiDir = getUiPackageDir();
  const dashboardUrl = `http://localhost:${port}`;

  let nextBin: string;
  try {
    nextBin = resolveNextBin(uiDir);
  } catch {
    displayError("Run 'pnpm install' first");
    process.exit(1);
    return;
  }

  let child: ChildProcess;
  try {
    child = spawn(process.execPath, [nextBin, 'dev', '--port', String(port)], {
      cwd: uiDir,
      env: {
        ...process.env,
        BLUECODE_DIR: bluecodeDir,
        BLUECODE_STATE_DIR: join(bluecodeDir, '.state'),
      },
      stdio: ['inherit', 'pipe', 'pipe'],
    });
  } catch (error) {
    displayError(error instanceof Error ? error.message : 'Failed to start dashboard server');
    process.exit(1);
    return;
  }

  let ready = false;
  let portInUse = false;
  let interrupted = false;

  const markReady = (): void => {
    if (ready) {
      return;
    }

    ready = true;
    console.log(`Dashboard: ${dashboardUrl}`);
  };

  const markPortInUse = (): void => {
    portInUse = true;
  };

  child.stdout?.on('data', createOutputHandler(process.stdout, markReady, markPortInUse));
  child.stderr?.on('data', createOutputHandler(process.stderr, markReady, markPortInUse));

  const stopChild = (signal: NodeJS.Signals): void => {
    interrupted = true;
    if (!child.killed) {
      child.kill(signal);
    }
  };

  const handleSigint = (): void => {
    stopChild('SIGINT');
  };
  const handleSigterm = (): void => {
    stopChild('SIGTERM');
  };

  process.once('SIGINT', handleSigint);
  process.once('SIGTERM', handleSigterm);

  const cleanup = (): void => {
    process.removeListener('SIGINT', handleSigint);
    process.removeListener('SIGTERM', handleSigterm);
  };

  await new Promise<void>((resolvePromise, rejectPromise) => {
    child.once('error', (error) => {
      cleanup();
      rejectPromise(error);
    });

    child.once('exit', (code, signal) => {
      cleanup();

      if (interrupted || signal === 'SIGINT' || signal === 'SIGTERM') {
        resolvePromise();
        return;
      }

      if (code === 0) {
        resolvePromise();
        return;
      }

      if (portInUse) {
        rejectPromise(new Error(`Port ${port} is already in use`));
        return;
      }

      rejectPromise(new Error('Failed to start dashboard server'));
    });
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Failed to start dashboard server';
    displayError(message);
    process.exit(1);
  });
}
