/**
 * plugin/hooks/stop-hook.sh against a fake host: it must continue an active
 * loop, authenticate every request, and never put the token in a process argv,
 * where any local user can read it through ps.
 *
 * Run with: node --test tests/
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const HOOK = fileURLToPath(new URL('../plugin/hooks/stop-hook.sh', import.meta.url));
const TOKEN = 'a1'.repeat(32);

function which(name) {
  try {
    return execFileSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

const realJq = process.platform === 'win32' ? null : which('jq');
const skip = !realJq || !which('nc');

describe('plugin stop hook', { skip, timeout: 15000 }, () => {
  let dir;
  let server;
  const received = [];

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'clz-hook-'));
    writeFileSync(join(dir, 'claudezilla-auth.token'), TOKEN, { mode: 0o600 });

    mkdirSync(join(dir, 'bin'));
    const shim = join(dir, 'bin', 'jq');
    writeFileSync(shim, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${join(dir, 'jq-argv.log')}"\nexec "${realJq}" "$@"\n`);
    chmodSync(shim, 0o755);

    server = createServer((socket) => {
      let buffer = '';
      socket.on('error', () => {});
      socket.on('data', (data) => {
        buffer += data;
        if (!buffer.includes('\n')) return;
        const request = JSON.parse(buffer);
        received.push(request);
        const result = request.command === 'getLoopState'
          ? { active: true, prompt: 'keep going', iteration: 1, maxIterations: 5 }
          : { iteration: 2 };
        socket.end(JSON.stringify({ success: true, result }) + '\n');
      });
    });
    await new Promise((resolve) => server.listen(join(dir, 'claudezilla.sock'), resolve));
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  it('continues an active loop and keeps the token out of argv', async () => {
    const { stdout } = await promisify(execFile)('bash', [HOOK], {
      env: {
        ...process.env,
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        HOME: dir,
        CLAUDEZILLA_IPC_DIR: dir,
        CLAUDE_CODE_SESSION_ID: 'sess-1',
      },
    });

    assert.deepEqual(JSON.parse(stdout), {
      decision: 'block',
      reason: 'keep going',
      systemMessage: 'Claudezilla loop iteration 2/5',
    });
    assert.deepEqual(received, ['getLoopState', 'incrementLoopIteration'].map((command) => ({
      command,
      params: { sessionId: 'sess-1' },
      authToken: TOKEN,
    })));

    const argvLog = readFileSync(join(dir, 'jq-argv.log'), 'utf8');
    assert.match(argvLog, /incrementLoopIteration/);
    assert.ok(!argvLog.includes(TOKEN), 'the auth token was passed on a command line');
  });
});
