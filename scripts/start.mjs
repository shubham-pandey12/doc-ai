#!/usr/bin/env node
/**
 * One command from a fresh clone to a running app: `npm start`.
 *
 *   1. checks the Node.js version
 *   2. installs dependencies if they are missing
 *   3. creates .env from .env.example with a random JWT secret (or fixes a placeholder secret)
 *   4. makes sure a Gemini API key is set (asks for it when run in a terminal)
 *   5. builds the backend and frontend when the sources are newer than the build
 *   6. starts both, on this machine only: http://localhost:3000 (the port in FRONTEND_ORIGIN)
 *
 * Uses only Node built-ins, because it runs before `npm install`.
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, '.env');
const isWindows = process.platform === 'win32';
const npm = isWindows ? 'npm.cmd' : 'npm';
const dev = process.argv.includes('--dev');

const say = (msg) => console.log(`\x1b[36m[start]\x1b[0m ${msg}`);
const fail = (msg) => {
  console.error(`\x1b[31m[start]\x1b[0m ${msg}`);
  process.exit(1);
};

function run(cmd, args, cwd = root) {
  // npm.cmd needs a shell on Windows. Pass one command string there: Node deprecates (DEP0190)
  // passing an args array with shell: true. The args here are fixed words, never user input.
  const r = isWindows
    ? spawnSync([cmd, ...args].join(' '), { cwd, stdio: 'inherit', shell: true })
    : spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (r.status !== 0) fail(`"${cmd} ${args.join(' ')}" failed (exit ${r.status}).`);
}

// 1. Node.js: node:sqlite without a flag needs 22.13+.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) fail(`Node.js 22.13 or newer is required (found ${process.versions.node}).`);

// 2. Dependencies.
// npm writes node_modules/.package-lock.json after every install; an older one means the lockfile changed.
const mtime = (p) => (fs.existsSync(p) ? fs.statSync(p).mtimeMs : 0);
const installedAt = mtime(path.join(root, 'node_modules/.package-lock.json'));
if (!dev && (!installedAt || installedAt < mtime(path.join(root, 'package-lock.json')))) {
  say('Installing dependencies (first run only)…');
  run(npm, [fs.existsSync(path.join(root, 'package-lock.json')) ? 'ci' : 'install']);
}

// 3. .env with a real secret.
const randomSecret = () => crypto.randomBytes(48).toString('base64url');
const readEnv = () => fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
const getVar = (text, key) => parseEnv(text)[key] ?? '';
const setVar = (text, key, value) =>
  new RegExp(`^${key}=.*$`, 'm').test(text) ? text.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`) : `${text.trimEnd()}\n${key}=${value}\n`;

if (!dev && !fs.existsSync(envPath)) {
  const example = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  fs.writeFileSync(envPath, setVar(example, 'JWT_SECRET', randomSecret()), { mode: 0o600 });
  say('Created .env with a random JWT secret.');
} else if (!dev && process.env.JWT_SECRET === undefined) {
  const secret = getVar(readEnv(), 'JWT_SECRET');
  // The same rule the backend enforces (backend/src/config.ts), so a secret kept here always starts.
  const weak = secret.length < 32 || /replace|change[ _-]?me|example|secret{2,}|^(.)\1+$/i.test(secret) || /\s/.test(secret) || new Set(secret).size < 10;
  if (weak) {
    fs.writeFileSync(envPath, setVar(readEnv(), 'JWT_SECRET', randomSecret()));
    say('Replaced the placeholder JWT secret in .env with a random one.');
  }
}

// 4. Gemini key (embeddings always use Gemini).
if (!dev && !(process.env.GEMINI_API_KEY ?? getVar(readEnv(), 'GEMINI_API_KEY'))) {
  if (!process.stdin.isTTY) fail('Set GEMINI_API_KEY in .env (free key: https://aistudio.google.com/apikey), then run npm start again.');
  console.log('\nA Google Gemini API key is needed (free: https://aistudio.google.com/apikey).');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const key = (await rl.question('Paste your GEMINI_API_KEY: ')).trim();
  rl.close();
  if (!/^[\w-]{20,}$/.test(key)) fail('That does not look like an API key. Set GEMINI_API_KEY in .env and run npm start again.');
  fs.writeFileSync(envPath, setVar(readEnv(), 'GEMINI_API_KEY', key));
  say('Saved the key to .env (git-ignored).');
}

// 5. Build when the sources changed since the last build.
function newest(dir) {
  let t = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const p = path.join(dir, entry.name);
    t = Math.max(t, entry.isDirectory() ? newest(p) : fs.statSync(p).mtimeMs);
  }
  return t;
}
const backendStamp = path.join(root, 'backend/dist/index.js');
if (!dev && mtime(backendStamp) < newest(path.join(root, 'backend/src'))) {
  say('Building the backend…');
  run(npm, ['--workspace=backend', 'run', 'build']);
}
const frontendStamp = path.join(root, 'frontend/.next/BUILD_ID');
// NEXT_PUBLIC_* values are baked into the build: rebuild when they change, not on any .env edit.
const env = { ...parseEnv(readEnv()), ...process.env };
const apiUrl = env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const publicEnv = `NEXT_PUBLIC_API_URL=${apiUrl}`;
const publicStampPath = path.join(root, 'frontend/.next/public-env.txt');
const publicChanged = !fs.existsSync(publicStampPath) || fs.readFileSync(publicStampPath, 'utf8') !== publicEnv;
const frontendInputs = Math.max(newest(path.join(root, 'frontend/src')), mtime(path.join(root, 'frontend/next.config.ts')));
if (!dev && (publicChanged || mtime(frontendStamp) < frontendInputs)) {
  say('Building the frontend (about a minute)…');
  run(npm, ['--workspace=frontend', 'run', 'build']);
  fs.writeFileSync(publicStampPath, publicEnv);
}
const backendPort = env.PORT ?? '4000';
const backendHost = env.HOST ?? '127.0.0.1';
if (new URL(apiUrl).port !== backendPort) {
  say(`Warning: NEXT_PUBLIC_API_URL (${apiUrl}) does not use the backend PORT (${backendPort}).`);
}

// 6. Start the backend first. Wait for HTTP and the database, while optional models load.
const frontendOrigin = new URL(env.FRONTEND_ORIGIN ?? 'http://localhost:3000');
const frontendPort = frontendOrigin.port || '3000';
const nextBin = createRequire(path.join(root, 'frontend/package.json')).resolve('next/dist/bin/next');
const children = [];
const shutdown = new AbortController();
const stop = (code) => {
  if (shutdown.signal.aborted) return;
  shutdown.abort();
  for (const child of children) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    if (isWindows && dev) spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    child.kill();
  }
  process.exitCode = code;
};

function startChild(name, args, workspace) {
  const child = spawn(process.execPath, args, { cwd: path.join(root, workspace), stdio: 'inherit' });
  children.push(child);
  child.once('error', (error) => {
    if (!shutdown.signal.aborted) console.error(`[start] Could not start ${name}: ${error.message}`);
    stop(1);
  });
  child.once('exit', (code, signal) => {
    if (!shutdown.signal.aborted) console.error(`[start] ${name} stopped (${signal ?? code}).`);
    stop(code || 1);
  });
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

const probeHost = backendHost === '0.0.0.0' ? '127.0.0.1' : backendHost === '::' ? '::1' : backendHost;
const urlHost = probeHost.includes(':') ? `[${probeHost}]` : probeHost;
const healthUrl = `http://${urlHost}:${backendPort}/api/health`;
const startupSignal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(30_000)]);
try {
  const existing = await fetch(healthUrl, { signal: AbortSignal.any([startupSignal, AbortSignal.timeout(1000)]) }).catch(() => null);
  if (existing) {
    void existing.body?.cancel();
    throw new Error(`Port ${backendPort} already has a server responding at ${healthUrl}. Stop that instance and try again.`);
  }
  startupSignal.throwIfAborted();
  say('Waiting for the backend…');
  startChild('backend', dev ? ['--watch', '--import', 'tsx', 'src/index.ts'] : ['dist/index.js'], 'backend');
  while (true) {
    const healthy = await fetch(healthUrl, { signal: AbortSignal.any([startupSignal, AbortSignal.timeout(1000)]) })
      .then(async (response) => {
        const health = await response.json();
        return response.ok && health?.ok === true && health?.db === true;
      })
      .catch(() => false);
    if (healthy) break;
    await delay(250, undefined, { signal: startupSignal });
  }
  startupSignal.throwIfAborted();
  say(`Backend is ready. Open http://${frontendOrigin.hostname}:${frontendPort} when the frontend starts (Ctrl+C to stop).`);
  startChild('frontend', [nextBin, dev ? 'dev' : 'start', '-p', frontendPort, '-H', '127.0.0.1'], 'frontend');
} catch (error) {
  if (!shutdown.signal.aborted) {
    console.error(`[start] ${startupSignal.aborted ? `Backend did not become ready at ${healthUrl} within 30 seconds. Check the backend output above.` : error.message}`);
    stop(1);
  }
}
