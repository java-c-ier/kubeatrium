#!/usr/bin/env node
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import open from 'open';
import { startServer } from '../server/index.js';

const DEFAULT_PORT = 7878;
const HELP = `kubeglass - a local Kubernetes dashboard

Usage: kubeglass [options]

Options:
  --port <n>    Preferred port (default ${DEFAULT_PORT}; the next free port is used if busy)
  --public-url <url>
                Address of an HTTPS reverse proxy on this machine, to share kubeglass with others
  --no-open     Do not open the browser
  --dev         Development mode with hot reload
  -h, --help    Show this help

Reads your kubeconfig from $KUBECONFIG or ~/.kube/config.
Users and access rules are stored in $KUBEGLASS_HOME or ~/.kubeglass.`;

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) {
  console.log(HELP);
  process.exit(0);
}
const portArg = args.indexOf('--port');
const port = portArg >= 0 ? Number(args[portArg + 1]) : DEFAULT_PORT;
const urlArg = args.indexOf('--public-url');
const publicUrl = urlArg >= 0 ? args[urlArg + 1] : undefined;

const dev = args.includes('--dev');

// `yarn dev` restarts this process on every server change, always from the same parent. The marker, named after that parent,
// keeps each restart from opening another tab. Ctrl+C removes it.
const marker = path.join(tmpdir(), `kubeglass-dev-${process.ppid}`);
function isRestart() {
  if (!dev) return false;
  try {
    writeFileSync(marker, '', { flag: 'wx' });
    return false;
  } catch {
    return true;
  }
}

const app = await startServer({ port, publicUrl, dev });
console.log(`\n  kubeglass is running at ${app.url}`);
if (app.setupRequired) console.log(`  Open this link to create the administrator account: ${app.openUrl}`);
console.log();
console.log('  Press Ctrl+C to stop.\n');
if (!args.includes('--no-open') && !isRestart()) await open(app.openUrl);

const shutdown = () => {
  app.close();
  process.exit(0);
};
// A single broken stream (pod gone, network blip) must not take down the whole UI.
process.on('uncaughtException', (err) => console.error('kubeglass: unexpected error:', err));
process.on('SIGINT', () => {
  if (dev) rmSync(marker, { force: true });
  shutdown();
});
process.on('SIGTERM', shutdown);
