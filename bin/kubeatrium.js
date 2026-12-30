#!/usr/bin/env node
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import open from 'open';
import { startServer } from '../server/index.js';

const DEFAULT_PORT = 7878;
const HELP = `KubeAtrium - a local Kubernetes dashboard

Usage: kubeatrium [options]

Options:
  --port <n>    Port to use (default ${DEFAULT_PORT}, or the next free one if that is busy)
  --no-open     Do not open the browser
  --dev         Development mode with hot reload
  -h, --help    Show this help

Reads your kubeconfig from $KUBECONFIG or ~/.kube/config.
Users and access rules are stored in $KUBEATRIUM_HOME or ~/.kubeatrium.`;

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) {
  console.log(HELP);
  process.exit(0);
}
const portArg = args.indexOf('--port');
const port = portArg >= 0 ? Number(args[portArg + 1]) : DEFAULT_PORT;

const dev = args.includes('--dev');

// `yarn dev` restarts this process on every server change, always from the same parent. The marker, named after that parent,
// keeps each restart from opening another tab. Ctrl+C removes it.
const marker = path.join(tmpdir(), `kubeatrium-dev-${process.ppid}`);
function isRestart() {
  if (!dev) return false;
  try {
    writeFileSync(marker, '', { flag: 'wx' });
    return false;
  } catch {
    return true;
  }
}

const app = await startServer({ port, exactPort: portArg >= 0, dev });
console.log(`\n  KubeAtrium is running at ${app.url}`);
if (app.setupRequired) console.log(`  Open this link to create the administrator account: ${app.openUrl}\n  Behind a reverse proxy, put the part from # after your own address.`);
console.log();
console.log('  Press Ctrl+C to stop.\n');
if (!args.includes('--no-open') && !isRestart()) await open(app.openUrl);

const shutdown = () => {
  app.close();
  process.exit(0);
};
// A single broken stream (pod gone, network blip) must not take down the whole UI.
process.on('uncaughtException', (err) => console.error('KubeAtrium: unexpected error:', err));
process.on('SIGINT', () => {
  if (dev) rmSync(marker, { force: true });
  shutdown();
});
process.on('SIGTERM', shutdown);
