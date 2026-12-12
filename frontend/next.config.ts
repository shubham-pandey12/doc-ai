import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import type { NextConfig } from 'next';

// Load NEXT_PUBLIC_API_URL from the root .env file if not already set
function loadRootEnv(): Record<string, string> {
  const envPath = path.resolve(process.cwd(), '../.env');
  const rootEnv = fs.existsSync(envPath) ? parseEnv(fs.readFileSync(envPath, 'utf8')) : {};
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? rootEnv.NEXT_PUBLIC_API_URL;
  return apiUrl === undefined ? {} : { NEXT_PUBLIC_API_URL: apiUrl };
}

const nextConfig: NextConfig = {
  env: {
    ...loadRootEnv(),
  },
};

export default nextConfig;
