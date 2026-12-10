import fs from 'node:fs';
import path from 'node:path';
import type { NextConfig } from 'next';

// Load NEXT_PUBLIC_API_URL from the root .env file if not already set
function loadRootEnv(): Record<string, string> {
  const envPath = path.resolve(process.cwd(), '../.env');
  const result: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return result;

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed.slice(eqIndex + 1).trim();
    if (key === 'NEXT_PUBLIC_API_URL' && val) {
      result[key] = val;
    }
  }
  return result;
}

const nextConfig: NextConfig = {
  env: {
    ...loadRootEnv(),
  },
};

export default nextConfig;
