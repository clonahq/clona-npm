import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

import {
  BUNDLED_SKILL_PATH,
  MANUAL_SETUP_URL,
  installBinary,
  installBundledSkill,
  parseChecksums,
  releaseDownloadUrl,
  resolvePlatform,
  runInit,
  runSmokeCheck,
} from '../lib/installer.mjs';

function makeFakeReleaseServer(files) {
  const server = http.createServer((req, res) => {
    const key = req.url || '/';
    if (!Object.prototype.hasOwnProperty.call(files, key)) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    const body = files[key];
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.end(body);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function buildFakeClonaArchive(tmpDir, scriptBody) {
  const srcDir = path.join(tmpDir, 'pkg');
  fs.mkdirSync(srcDir, { recursive: true });
  const binPath = path.join(srcDir, 'clona');
  fs.writeFileSync(binPath, scriptBody, { mode: 0o755 });
  const archivePath = path.join(tmpDir, 'clona.tar.gz');
  execFileSync('tar', ['-czf', archivePath, '-C', srcDir, 'clona']);
  const buf = fs.readFileSync(archivePath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { buf, sha256 };
}

test('resolvePlatform maps macOS and Linux arches and refuses Windows cleanly', () => {
  assert.deepEqual(resolvePlatform('darwin', 'arm64'), {
    os: 'darwin',
    arch: 'arm64',
    asset: 'clona-darwin-arm64.tar.gz',
  });
  assert.deepEqual(resolvePlatform('darwin', 'x64'), {
    os: 'darwin',
    arch: 'amd64',
    asset: 'clona-darwin-amd64.tar.gz',
  });
  assert.deepEqual(resolvePlatform('linux', 'x64'), {
    os: 'linux',
    arch: 'amd64',
    asset: 'clona-linux-amd64.tar.gz',
  });
  assert.deepEqual(resolvePlatform('linux', 'arm64'), {
    os: 'linux',
    arch: 'arm64',
    asset: 'clona-linux-arm64.tar.gz',
  });

  assert.throws(
    () => resolvePlatform('win32', 'x64'),
    (err) => err.message.includes('Windows') && err.message.includes(MANUAL_SETUP_URL),
  );
});

test('releaseDownloadUrl validates schemes and version tags', () => {
  assert.equal(
    releaseDownloadUrl('https://github.com/clonahq/clona-cli/releases', ''),
    'https://github.com/clonahq/clona-cli/releases/latest/download',
  );
  assert.equal(
    releaseDownloadUrl('https://github.com/clonahq/clona-cli/releases', '0.1.0'),
    'https://github.com/clonahq/clona-cli/releases/download/v0.1.0',
  );
  assert.throws(() => releaseDownloadUrl('http://httpbin.dev/releases'), /https:\/\//);
  assert.throws(() => releaseDownloadUrl('https://user@github.com/clonahq/clona-cli/releases'), /credentials/);
});

test('parseChecksums parses standard sha256sum output', () => {
  const hash = 'a'.repeat(64);
  const map = parseChecksums(`${hash}  clona-linux-amd64.tar.gz\n# comment\n${'b'.repeat(64)} *dist/clona-darwin-arm64.tar.gz\n`);
  assert.equal(map.get('clona-linux-amd64.tar.gz'), hash);
  assert.equal(map.get('clona-darwin-arm64.tar.gz'), 'b'.repeat(64));
});

test('installBinary refuses missing checksums.txt', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clona-test-'));
  const destPath = path.join(tmpDir, 'bin', 'clona');
  const srv = await makeFakeReleaseServer({});
  try {
    await assert.rejects(
      () => installBinary({ baseUrl: srv.baseUrl, destPath, platform: 'linux', arch: 'x64' }),
      /checksums\.txt/,
    );
    assert.equal(fs.existsSync(destPath), false);
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('installBinary refuses SHA-256 mismatch and leaves destination untouched', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clona-test-'));
  const destPath = path.join(tmpDir, 'bin', 'clona');
  const { buf } = buildFakeClonaArchive(tmpDir, '#!/bin/sh\necho "clona 0.1.0"\n');
  const wrongHash = '0'.repeat(64);
  const srv = await makeFakeReleaseServer({
    '/latest/download/checksums.txt': `${wrongHash}  clona-linux-amd64.tar.gz\n`,
    '/latest/download/clona-linux-amd64.tar.gz': buf,
  });
  try {
    await assert.rejects(
      () => installBinary({ baseUrl: srv.baseUrl, destPath, platform: 'linux', arch: 'x64' }),
      /SHA-256 mismatch/,
    );
    assert.equal(fs.existsSync(destPath), false);
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runInit verifies archive, installs bundled skill, runs clona init without leaking API key, and runs smoke check', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clona-test-'));
  const homeDir = path.join(tmpDir, 'home');
  const projectDir = path.join(tmpDir, 'project');
  const destPath = path.join(tmpDir, 'out', 'clona');
  fs.mkdirSync(path.join(homeDir, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });

  const secretKey = 'sk-test-never-write-to-repo-99999';
  const fakeScript = `#!/bin/sh
set -eu
case "$1" in
  --version) echo "clona 0.1.0" ;;
  init)
    printf '[sandbox]\\nimage = "ci-runner"\\nsize = "s"\\n' > clona.toml
    ;;
  doctor)
    test "$CLONA_API_KEY" = "${secretKey}"
    echo "Clona Doctor OK"
    ;;
  run)
    test "$CLONA_API_KEY" = "${secretKey}"
    echo "ok"
    ;;
  *) exit 1 ;;
esac
`;
  const { buf, sha256 } = buildFakeClonaArchive(tmpDir, fakeScript);
  const srv = await makeFakeReleaseServer({
    '/latest/download/checksums.txt': `${sha256}  clona-linux-amd64.tar.gz\n`,
    '/latest/download/clona-linux-amd64.tar.gz': buf,
  });

  const logs = [];
  const prompts = [];
  try {
    const res = await runInit(['--dest', destPath, '--base-url', srv.baseUrl], {
      homeDir,
      cwd: projectDir,
      env: { PATH: process.env.PATH || '' },
      platform: 'linux',
      arch: 'x64',
      isTTY: true,
      promptFn: async () => secretKey,
      confirmFn: async (q) => {
        prompts.push(q);
        return true;
      },
      log: (line) => logs.push(line),
    });

    assert.equal(fs.existsSync(destPath), true);
    assert.equal(res.binary.sha256, sha256);
    assert.equal(res.project.created, true);
    assert.equal(res.smoke.ok, true);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].includes('billed as one short run'), true);

    // Bundled SKILL.md installed byte-for-byte into both detected agent dirs.
    const bundledBytes = fs.readFileSync(BUNDLED_SKILL_PATH);
    for (const agentDir of ['.claude', '.codex']) {
      const installedSkill = path.join(homeDir, agentDir, 'skills', 'clona', 'SKILL.md');
      assert.equal(fs.existsSync(installedSkill), true);
      assert.deepEqual(fs.readFileSync(installedSkill), bundledBytes);
    }

    // API key NEVER written to any file in the project repo and NEVER logged.
    const projectFiles = fs.readdirSync(projectDir);
    assert.deepEqual(projectFiles, ['clona.toml']);
    const tomlContent = fs.readFileSync(path.join(projectDir, 'clona.toml'), 'utf8');
    assert.equal(tomlContent.includes(secretKey), false);
    assert.equal(logs.join('\n').includes(secretKey), false);
    assert.equal(logs.some((l) => l.includes('Running one short disposable sandbox check')), true);
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runSmokeCheck skips billed sandbox without TTY unless --verify, asks on TTY, and redacts secrets', async () => {
  const calls = [];
  const execStub = (_bin, args) => {
    calls.push(args);
    return args[0] === 'run' ? 'ok\n' : 'doctor ok\n';
  };

  // Non-TTY without --verify: runs doctor only, skips billed sandbox and prints command.
  const nonTtyLogs = [];
  const nonTty = await runSmokeCheck({
    clonaBin: 'clona',
    apiKey: 'sk-test',
    isTTY: false,
    execFileSyncFn: execStub,
    log: (l) => nonTtyLogs.push(l),
  });
  assert.equal(nonTty.ran, false);
  assert.equal(nonTty.doctorOk, true);
  assert.equal(nonTty.reason, 'non_tty');
  assert.deepEqual(calls, [['doctor']]);
  assert.equal(nonTtyLogs.some((l) => l.includes('clona run -- echo ok')), true);

  // Non-TTY WITH --verify: runs doctor + sandbox.
  calls.length = 0;
  const verified = await runSmokeCheck({
    clonaBin: 'clona',
    apiKey: 'sk-test',
    isTTY: false,
    verify: true,
    execFileSyncFn: execStub,
  });
  assert.equal(verified.ran, true);
  assert.equal(verified.ok, true);
  assert.deepEqual(calls, [['doctor'], ['run', '--', 'echo', 'ok']]);

  // TTY declining prompt skips sandbox.
  calls.length = 0;
  const declined = await runSmokeCheck({
    clonaBin: 'clona',
    apiKey: 'sk-test',
    isTTY: true,
    confirmFn: async () => false,
    execFileSyncFn: execStub,
  });
  assert.equal(declined.ran, false);
  assert.equal(declined.reason, 'declined');
  assert.deepEqual(calls, [['doctor']]);

  // --skip-smoke skips sandbox even with --verify.
  calls.length = 0;
  const skipped = await runSmokeCheck({
    clonaBin: 'clona',
    apiKey: 'sk-test',
    skipSmoke: true,
    verify: true,
    execFileSyncFn: execStub,
  });
  assert.equal(skipped.ran, false);
  assert.equal(skipped.reason, 'skipped');
  assert.deepEqual(calls, [['doctor']]);

  // Failure redacts API key.
  const secret = 'sk-leak-check-12345';
  await assert.rejects(
    () =>
      runSmokeCheck({
        clonaBin: 'clona',
        apiKey: secret,
        verify: true,
        execFileSyncFn: () => {
          const err = new Error(`boom ${secret}`);
          err.stderr = `auth error for ${secret}`;
          throw err;
        },
      }),
    (err) => !err.message.includes(secret) && err.message.includes('[REDACTED]'),
  );
});

test('installBundledSkill falls back to ~/.claude/skills when no agent dir exists', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clona-skill-'));
  try {
    const installed = installBundledSkill({ homeDir: tmpDir, env: {} });
    assert.deepEqual(installed, [path.join(tmpDir, '.claude', 'skills', 'clona', 'SKILL.md')]);
    assert.deepEqual(fs.readFileSync(installed[0]), fs.readFileSync(BUNDLED_SKILL_PATH));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
