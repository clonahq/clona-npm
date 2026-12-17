import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const DEFAULT_RELEASE_BASE_URL = 'https://github.com/clonahq/clona-cli/releases';
export const DASHBOARD_URL = 'https://clonahq.com/dashboard';
export const MANUAL_SETUP_URL = 'https://clonahq.com/docs/sandboxes#gs-configure';
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BUNDLED_SKILL_PATH = path.join(PACKAGE_ROOT, 'skills', 'clona', 'SKILL.md');

export function redactSecret(text, secret) {
  if (!secret || !text) return String(text ?? '');
  return String(text).split(secret).join('[REDACTED]');
}

export function resolvePlatform(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') {
    throw new Error(
      `clona does not ship a native Windows binary yet. Use WSL2 (Linux) or follow manual setup at ${MANUAL_SETUP_URL}`,
    );
  }

  let osName;
  if (platform === 'darwin') {
    osName = 'darwin';
  } else if (platform === 'linux') {
    osName = 'linux';
  } else {
    throw new Error(
      `Unsupported operating system "${platform}". Supported platforms: macOS and Linux. See ${MANUAL_SETUP_URL}`,
    );
  }

  let archName;
  if (arch === 'x64' || arch === 'amd64') {
    archName = 'amd64';
  } else if (arch === 'arm64' || arch === 'aarch64') {
    archName = 'arm64';
  } else {
    throw new Error(
      `Unsupported CPU architecture "${arch}". Supported architectures: amd64 and arm64. See ${MANUAL_SETUP_URL}`,
    );
  }

  return {
    os: osName,
    arch: archName,
    asset: `clona-${osName}-${archName}.tar.gz`,
  };
}

export function validateBaseUrl(baseUrl) {
  const cleaned = String(baseUrl || DEFAULT_RELEASE_BASE_URL).replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`Invalid release base URL: ${baseUrl}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Release base URL must not contain credentials.');
  }
  const isLocal = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !isLocal) {
    throw new Error(`Release base URL must use https:// (got ${parsed.protocol})`);
  }
  return cleaned;
}

export function releaseDownloadUrl(baseUrl, version = '') {
  const cleanBase = validateBaseUrl(baseUrl);
  const raw = String(version || '').trim();
  if (!raw || raw === 'latest') {
    return `${cleanBase}/latest/download`;
  }
  const tag = /^[0-9]/.test(raw) ? `v${raw}` : raw;
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+(?:[A-Za-z0-9.+-]*)$/.test(tag)) {
    throw new Error(`Invalid release tag "${version}" (expected e.g. v0.1.0)`);
  }
  return `${cleanBase}/download/${tag}`;
}

export function parseChecksums(text) {
  const map = new Map();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    const hash = match[1].toLowerCase();
    const filename = path.basename(match[2].trim());
    map.set(filename, hash);
  }
  return map;
}

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

export function defaultInstallPath({ prefix = '', dest = '', homeDir = os.homedir(), isRoot = false } = {}) {
  if (dest) return path.resolve(dest);
  if (prefix) return path.join(path.resolve(prefix), 'clona');
  return isRoot ? '/usr/local/bin/clona' : path.join(homeDir, '.local', 'bin', 'clona');
}

async function fetchBuffer(url, fetchFn = globalThis.fetch) {
  const resp = await fetchFn(url, { redirect: 'follow' });
  if (!resp.ok) {
    throw new Error(`Download failed (${resp.status}) for ${url}`);
  }
  const ab = await resp.arrayBuffer();
  return Buffer.from(ab);
}

export async function installBinary({
  baseUrl = DEFAULT_RELEASE_BASE_URL,
  version = '',
  destPath,
  platform = process.platform,
  arch = process.arch,
  fetchFn = globalThis.fetch,
  execFileSyncFn = execFileSync,
  log = () => {},
} = {}) {
  const target = resolvePlatform(platform, arch);
  const downloadBase = releaseDownloadUrl(baseUrl, version);
  const checksumsUrl = `${downloadBase}/checksums.txt`;
  const assetUrl = `${downloadBase}/${target.asset}`;

  log(`Fetching release checksums from ${checksumsUrl}...`);
  let checksumsText;
  try {
    checksumsText = (await fetchBuffer(checksumsUrl, fetchFn)).toString('utf8');
  } catch (err) {
    throw new Error(`Refusing to install without checksums.txt: ${err.message}`);
  }

  const checksums = parseChecksums(checksumsText);
  const expectedSha = checksums.get(target.asset);
  if (!expectedSha) {
    throw new Error(`Refusing to install: ${target.asset} is missing from checksums.txt`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clona-npm-'));
  try {
    fs.chmodSync(tmpDir, 0o700);
    const archivePath = path.join(tmpDir, target.asset);
    log(`Downloading ${target.asset}...`);
    const archiveBuf = await fetchBuffer(assetUrl, fetchFn);
    fs.writeFileSync(archivePath, archiveBuf, { mode: 0o600 });

    const actualSha = sha256File(archivePath);
    if (actualSha !== expectedSha) {
      throw new Error(
        `Refusing to install: SHA-256 mismatch for ${target.asset} (expected ${expectedSha}, got ${actualSha})`,
      );
    }

    const extractDir = path.join(tmpDir, 'extract');
    fs.mkdirSync(extractDir, { mode: 0o700 });
    execFileSyncFn('tar', ['-xzf', archivePath, '-C', extractDir], { stdio: 'pipe' });

    const extractedBin = findClonaBinary(extractDir);
    if (!extractedBin) {
      throw new Error(`Archive ${target.asset} did not contain a clona binary`);
    }
    fs.chmodSync(extractedBin, 0o755);

    // Smoke-check the extracted binary runs before replacing anything on disk.
    const versionOut = execFileSyncFn(extractedBin, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

    const finalDest = destPath || defaultInstallPath();
    fs.mkdirSync(path.dirname(finalDest), { recursive: true });
    const stagedPath = `${finalDest}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    fs.copyFileSync(extractedBin, stagedPath);
    fs.chmodSync(stagedPath, 0o755);
    fs.renameSync(stagedPath, finalDest);

    log(`Installed ${versionOut || 'clona'} to ${finalDest} (SHA-256 verified).`);
    return { destPath: finalDest, versionOutput: versionOut, sha256: actualSha, asset: target.asset };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function findClonaBinary(dir) {
  const direct = path.join(dir, 'clona');
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
    return direct;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const nested = path.join(dir, entry.name, 'clona');
      if (fs.existsSync(nested) && fs.statSync(nested).isFile()) {
        return nested;
      }
    }
  }
  return null;
}

export function detectAgentSkillDirs(homeDir = os.homedir(), env = process.env) {
  const candidates = [
    env.CLAUDE_CONFIG_DIR ? path.join(env.CLAUDE_CONFIG_DIR, 'skills') : path.join(homeDir, '.claude', 'skills'),
    env.CODEX_HOME ? path.join(env.CODEX_HOME, 'skills') : path.join(homeDir, '.codex', 'skills'),
    path.join(homeDir, '.cursor', 'skills'),
    path.join(homeDir, '.gemini', 'antigravity', 'skills'),
    path.join(homeDir, '.agents', 'skills'),
  ];

  const detected = [];
  const seen = new Set();
  for (const skillsRoot of candidates) {
    const parent = path.dirname(skillsRoot);
    if (fs.existsSync(parent)) {
      const key = path.resolve(skillsRoot);
      if (!seen.has(key)) {
        seen.add(key);
        detected.push(skillsRoot);
      }
    }
  }

  if (detected.length === 0) {
    detected.push(candidates[0]);
  }
  return detected;
}

export function installBundledSkill({
  homeDir = os.homedir(),
  env = process.env,
  bundledSkillPath = BUNDLED_SKILL_PATH,
  log = () => {},
} = {}) {
  if (!fs.existsSync(bundledSkillPath)) {
    throw new Error(`Bundled SKILL.md not found at ${bundledSkillPath}`);
  }
  const content = fs.readFileSync(bundledSkillPath);
  const roots = detectAgentSkillDirs(homeDir, env);
  const installedPaths = [];

  for (const skillsRoot of roots) {
    const targetDir = path.join(skillsRoot, 'clona');
    const targetFile = path.join(targetDir, 'SKILL.md');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(targetFile, content, { mode: 0o644 });
    installedPaths.push(targetFile);
  }

  log(`Installed Clona agent skill to: ${installedPaths.join(', ')}`);
  return installedPaths;
}

export function initProjectConfig({ cwd = process.cwd(), clonaBin, execFileSyncFn = execFileSync, log = () => {} } = {}) {
  const tomlPath = path.join(cwd, 'clona.toml');
  if (fs.existsSync(tomlPath)) {
    log(`Keeping existing ${tomlPath}.`);
    return { created: false, path: tomlPath };
  }
  execFileSyncFn(clonaBin, ['init'], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  log(`Created ${tomlPath} via \`clona init\` (contains no secrets).`);
  return { created: true, path: tomlPath };
}

export async function promptMasked(question, { input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY) {
    const rl = readline.createInterface({ input, output, terminal: false });
    try {
      return await new Promise((resolve) => {
        rl.question(question, (answer) => resolve(answer.trim()));
      });
    } finally {
      rl.close();
    }
  }

  return await new Promise((resolve, reject) => {
    output.write(question);
    const wasRaw = input.isRaw;
    input.setRawMode(true);
    input.resume();
    let value = '';

    function cleanup() {
      input.removeListener('data', onData);
      input.setRawMode(Boolean(wasRaw));
      input.pause();
    }

    function onData(chunk) {
      const str = chunk.toString('utf8');
      for (const ch of str) {
        if (ch === '\r' || ch === '\n') {
          output.write('\n');
          cleanup();
          resolve(value.trim());
          return;
        }
        if (ch === '\u0003') {
          output.write('\n');
          cleanup();
          reject(new Error('Aborted by user.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
          continue;
        }
        value += ch;
      }
    }

    input.on('data', onData);
  });
}

export async function resolveApiKey({
  env = process.env,
  nonInteractive = false,
  promptFn = promptMasked,
  log = () => {},
} = {}) {
  const existing = String(env.CLONA_API_KEY || '').trim();
  if (existing) {
    log('Using CLONA_API_KEY from environment.');
    return { apiKey: existing, source: 'env' };
  }

  log(`No CLONA_API_KEY found in your environment.`);
  log(`Create or copy a project API key from ${DASHBOARD_URL}`);
  log('Your API key is never written into clona.toml or any file in this repository.');

  if (nonInteractive) {
    return { apiKey: '', source: 'none' };
  }

  const entered = String((await promptFn('Paste CLONA_API_KEY (or press Enter to skip live verification): ')) || '').trim();
  if (!entered) {
    return { apiKey: '', source: 'skipped' };
  }
  log('Tip: export CLONA_API_KEY in your shell profile (outside the repository) for future commands.');
  return { apiKey: entered, source: 'prompt' };
}

export async function promptConfirm(question, { input = process.stdin, output = process.stdout, defaultYes = true } = {}) {
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await new Promise((resolve) => {
      rl.question(question, (line) => resolve(String(line || '').trim().toLowerCase()));
    });
    if (!answer) return defaultYes;
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

export async function runSmokeCheck({
  clonaBin,
  apiKey,
  cwd = process.cwd(),
  env = process.env,
  skipSmoke = false,
  verify = false,
  isTTY = Boolean(process.stdin.isTTY),
  confirmFn = promptConfirm,
  execFileSyncFn = execFileSync,
  log = () => {},
} = {}) {
  if (!apiKey) {
    log('Skipped verification (no CLONA_API_KEY provided).');
    return { ran: false, doctorOk: false, reason: 'no_api_key' };
  }

  const childEnv = { ...env, CLONA_API_KEY: apiKey };

  try {
    log('Running `clona doctor`...');
    execFileSyncFn(clonaBin, ['doctor'], {
      cwd,
      env: childEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const msg = redactSecret(err.stderr || err.message || String(err), apiKey);
    throw new Error(`Clona doctor failed: ${msg.trim()}`);
  }

  if (skipSmoke) {
    log('Skipped live test sandbox (--skip-smoke).');
    return { ran: false, doctorOk: true, reason: 'skipped' };
  }

  let shouldRunSandbox = Boolean(verify);
  if (!shouldRunSandbox) {
    if (!isTTY) {
      log('Skipping live test sandbox (no TTY). Run `clona run -- echo ok` (or pass --verify) to verify a live sandbox.');
      return { ran: false, doctorOk: true, reason: 'non_tty' };
    }
    shouldRunSandbox = await confirmFn('Run a short test sandbox (billed as one short run)? [Y/n] ');
    if (!shouldRunSandbox) {
      log('Skipped live test sandbox. Run `clona run -- echo ok` anytime to verify.');
      return { ran: false, doctorOk: true, reason: 'declined' };
    }
  }

  try {
    log('Running one short disposable sandbox check (`clona run -- echo ok`); destroyed automatically on success or failure.');
    const out = execFileSyncFn(clonaBin, ['run', '--', 'echo', 'ok'], {
      cwd,
      env: childEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (!String(out).includes('ok')) {
      throw new Error('Unexpected output from sandbox verification command.');
    }
    log('Sandbox verification passed and sandbox was destroyed.');
    return { ran: true, doctorOk: true, ok: true };
  } catch (err) {
    const msg = redactSecret(err.stderr || err.message || String(err), apiKey);
    throw new Error(`Clona verification failed: ${msg.trim()}`);
  }
}

export function parseInitArgs(argv) {
  const opts = {
    version: '',
    prefix: '',
    dest: '',
    baseUrl: process.env.CLONA_DOWNLOAD_BASE || DEFAULT_RELEASE_BASE_URL,
    skipSkill: false,
    skipSmoke: false,
    verify: false,
    nonInteractive: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--skip-skill') {
      opts.skipSkill = true;
    } else if (arg === '--skip-smoke') {
      opts.skipSmoke = true;
    } else if (arg === '--verify') {
      opts.verify = true;
    } else if (arg === '--non-interactive') {
      opts.nonInteractive = true;
    } else if (arg === '--version' && i + 1 < argv.length) {
      opts.version = argv[++i];
    } else if (arg.startsWith('--version=')) {
      opts.version = arg.slice('--version='.length);
    } else if (arg === '--prefix' && i + 1 < argv.length) {
      opts.prefix = argv[++i];
    } else if (arg.startsWith('--prefix=')) {
      opts.prefix = arg.slice('--prefix='.length);
    } else if (arg === '--dest' && i + 1 < argv.length) {
      opts.dest = argv[++i];
    } else if (arg.startsWith('--dest=')) {
      opts.dest = arg.slice('--dest='.length);
    } else if (arg === '--base-url' && i + 1 < argv.length) {
      opts.baseUrl = argv[++i];
    } else if (arg.startsWith('--base-url=')) {
      opts.baseUrl = arg.slice('--base-url='.length);
    } else {
      throw new Error(`Unknown option: ${arg} (see --help)`);
    }
  }
  return opts;
}

export async function runInit(argv, deps = {}) {
  const opts = parseInitArgs(argv);
  const log = deps.log || ((line) => process.stdout.write(`${line}\n`));

  if (opts.help) {
    return { help: true };
  }

  const homeDir = deps.homeDir || os.homedir();
  const cwd = deps.cwd || process.cwd();
  const env = deps.env || process.env;
  const isTTY = deps.isTTY !== undefined ? Boolean(deps.isTTY) : Boolean(process.stdin.isTTY);
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const destPath = defaultInstallPath({ prefix: opts.prefix, dest: opts.dest, homeDir, isRoot });

  const installResult = await installBinary({
    baseUrl: opts.baseUrl,
    version: opts.version,
    destPath,
    platform: deps.platform || process.platform,
    arch: deps.arch || process.arch,
    fetchFn: deps.fetchFn || globalThis.fetch,
    execFileSyncFn: deps.execFileSyncFn || execFileSync,
    log,
  });

  let skillPaths = [];
  if (!opts.skipSkill) {
    skillPaths = installBundledSkill({
      homeDir,
      env,
      bundledSkillPath: deps.bundledSkillPath || BUNDLED_SKILL_PATH,
      log,
    });
  }

  const project = initProjectConfig({
    cwd,
    clonaBin: installResult.destPath,
    execFileSyncFn: deps.execFileSyncFn || execFileSync,
    log,
  });

  const { apiKey } = await resolveApiKey({
    env,
    nonInteractive: opts.nonInteractive || (!isTTY && !deps.promptFn),
    promptFn: deps.promptFn || promptMasked,
    log,
  });

  const smoke = await runSmokeCheck({
    clonaBin: installResult.destPath,
    apiKey,
    cwd,
    env,
    skipSmoke: opts.skipSmoke,
    verify: opts.verify,
    isTTY: isTTY && !opts.nonInteractive,
    confirmFn: deps.confirmFn || promptConfirm,
    execFileSyncFn: deps.execFileSyncFn || execFileSync,
    log,
  });

  const binDir = path.dirname(installResult.destPath);
  const pathEntries = String(env.PATH || '').split(path.delimiter);
  if (!pathEntries.includes(binDir)) {
    log(`Add ${binDir} to your PATH: export PATH="${binDir}:$PATH"`);
  }

  return {
    binary: installResult,
    skillPaths,
    project,
    smoke,
  };
}
