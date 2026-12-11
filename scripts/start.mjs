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
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, '.env');
const isWindows = process.platform === 'win32';
const npm = isWindows ? 'npm.cmd' : 'npm';

const say = (msg) => console.log(`\x1b[36m[start]\x1b[0m ${msg}`);
const fail = (msg) => {
  console.error(`\x1b[31m[start]\x1b[0m ${msg}`);
  process.exit(1);
};

function run(cmd, args, cwd = root) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: isWindows });
  if (r.status !== 0) fail(`"${cmd} ${args.join(' ')}" failed (exit ${r.status}).`);
}

// 1. Node.js: node:sqlite without a flag needs 22.13+.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) fail(`Node.js 22.13 or newer is required (found ${process.versions.node}).`);

// 2. Dependencies.
// npm writes node_modules/.package-lock.json after every install; an older one means the lockfile changed.
const mtime = (p) => (fs.existsSync(p) ? fs.statSync(p).mtimeMs : 0);
const installedAt = mtime(path.join(root, 'node_modules/.package-lock.json'));
if (!installedAt || installedAt < mtime(path.join(root, 'package-lock.json'))) {
  say('Installing dependencies (first run only)…');
  run(npm, [fs.existsSync(path.join(root, 'package-lock.json')) ? 'ci' : 'install']);
}

// 3. .env with a real secret.
const randomSecret = () => crypto.randomBytes(48).toString('base64url');
const readEnv = () => fs.readFileSync(envPath, 'utf8');
const getVar = (text, key) => new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1]?.trim() ?? '';
const setVar = (text, key, value) =>
  new RegExp(`^${key}=.*$`, 'm').test(text) ? text.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`) : `${text.trimEnd()}\n${key}=${value}\n`;

if (!fs.existsSync(envPath)) {
  const example = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  fs.writeFileSync(envPath, setVar(example, 'JWT_SECRET', randomSecret()), { mode: 0o600 });
  say('Created .env with a random JWT secret.');
} else {
  const secret = getVar(readEnv(), 'JWT_SECRET');
  // The same rule the backend enforces (backend/src/config.ts), so a secret kept here always starts.
  const weak = secret.length < 32 || /replace|change[ _-]?me|example|secret{2,}|^(.)\1+$/i.test(secret) || /\s/.test(secret) || new Set(secret).size < 10;
  if (weak) {
    fs.writeFileSync(envPath, setVar(readEnv(), 'JWT_SECRET', randomSecret()));
    say('Replaced the placeholder JWT secret in .env with a random one.');
  }
}

// 4. Gemini key (embeddings always use Gemini).
if (!getVar(readEnv(), 'GEMINI_API_KEY')) {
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
const builtAt = (p) => (fs.existsSync(p) ? fs.statSync(p).mtimeMs : 0);

const backendStamp = path.join(root, 'backend/dist/index.js');
if (builtAt(backendStamp) < newest(path.join(root, 'backend/src'))) {
  say('Building the backend…');
  run(npm, ['--workspace=backend', 'run', 'build']);
}
const frontendStamp = path.join(root, 'frontend/.next/BUILD_ID');
// NEXT_PUBLIC_* values are baked into the build: rebuild when they change, not on any .env edit.
const publicEnv = readEnv().split(/\r?\n/).filter((l) => l.startsWith('NEXT_PUBLIC_')).sort().join('\n');
const publicStampPath = path.join(root, 'frontend/.next/public-env.txt');
const publicChanged = !fs.existsSync(publicStampPath) || fs.readFileSync(publicStampPath, 'utf8') !== publicEnv;
if (publicChanged || builtAt(frontendStamp) < newest(path.join(root, 'frontend/src'))) {
  say('Building the frontend (about a minute)…');
  run(npm, ['--workspace=frontend', 'run', 'build']);
  fs.writeFileSync(publicStampPath, publicEnv);
}
const apiUrl = getVar(readEnv(), 'NEXT_PUBLIC_API_URL');
const backendPort = getVar(readEnv(), 'PORT') || '4000';
if (apiUrl && new URL(apiUrl).port !== backendPort) {
  say(`Warning: NEXT_PUBLIC_API_URL (${apiUrl}) does not use the backend PORT (${backendPort}).`);
}

// 6. Start both; stop both when either exits or on Ctrl+C. The frontend's port is FRONTEND_ORIGIN's.
const frontendPort = new URL(getVar(readEnv(), 'FRONTEND_ORIGIN') || 'http://localhost:3000').port || '3000';
say(`Starting… open http://localhost:${frontendPort} when both are up (Ctrl+C to stop).`);
const nextBin = createRequire(path.join(root, 'frontend/package.json')).resolve('next/dist/bin/next');
const children = [
  spawn(process.execPath, ['dist/index.js'], { cwd: path.join(root, 'backend'), stdio: 'inherit' }),
  spawn(process.execPath, [nextBin, 'start', '-p', frontendPort, '-H', '127.0.0.1'], {
    cwd: path.join(root, 'frontend'),
    stdio: 'inherit',
  }),
];
let stopping = false;
const stop = (code) => {
  if (stopping) return;
  stopping = true;
  for (const c of children) if (c.exitCode === null) c.kill();
  process.exitCode = code;
};
for (const c of children) c.on('exit', (code) => stop(code ?? 0));
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
