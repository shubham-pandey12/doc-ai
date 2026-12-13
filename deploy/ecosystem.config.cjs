// pm2 process list for the server. Both apps read the root .env.
const path = require('node:path');

const root = path.join(__dirname, '..');

module.exports = {
  apps: [
    {
      name: 'docai-api',
      cwd: path.join(root, 'backend'),
      script: 'dist/index.js',
      env: { NODE_ENV: 'production' },
      max_memory_restart: '2G',
    },
    {
      name: 'docai-web',
      cwd: path.join(root, 'frontend'),
      script: require.resolve('next/dist/bin/next', { paths: [path.join(root, 'frontend')] }),
      args: 'start -p 3000 -H 127.0.0.1',
      env: { NODE_ENV: 'production' },
    },
  ],
};
