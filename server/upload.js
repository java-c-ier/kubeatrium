import { httpError } from './kube.js';
import { parseKubeconfig } from './kubeconfig.js';

// An uploaded kubeconfig comes from a browser, but would be used with this machine's rights. A full one can run any command here
// and send any file of this machine to any server. So only what is known to be harmless is kept, and anything else is refused
// rather than dropped, because a user without its "as", for example, would get more rights than the file says.
const CLUSTER_KEYS = ['server', 'certificate-authority-data', 'insecure-skip-tls-verify', 'tls-server-name', 'proxy-url'];
const USER_KEYS = ['token', 'client-certificate-data', 'client-key-data', 'username', 'password', 'exec'];
const FILE_KEYS = ['certificate-authority', 'client-certificate', 'client-key', 'tokenFile'];
const HARMLESS_KEYS = ['extensions'];

const EXEC_KEYS = ['apiVersion', 'command', 'args', 'env', 'interactiveMode', 'provideClusterInfo', 'installHint'];
const AWS_FLAGS = ['--region', '--cluster-name', '--cluster-id', '--output', '--profile', '--role-arn'];
const AWS_ENV = ['AWS_PROFILE', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_STS_REGIONAL_ENDPOINTS'];
const PLAIN = /^[\w.:/@+=,][\w.:/@+=,-]*$/;

// Those commands fetch a token with this machine's own cloud account, and it goes to whatever server the file names. So the
// server has to be one only the cloud itself can answer for. A GKE address given as a number could be anybody's.
const CLOUD_SERVER = {
  aws: /\.(eks\.amazonaws\.com(\.cn)?|eks-cluster\.[a-z0-9-]+\.api\.aws)$/,
  'gke-gcloud-auth-plugin': /\.gke\.goog$/,
};
// Each of these would let someone else read what is sent to that server.
const REDIRECTING_KEYS = ['proxy-url', 'tls-server-name', 'insecure-skip-tls-verify'];

const bad = (message) => httpError(400, message);
const list = (value) => (Array.isArray(value) ? value.filter((v) => v && typeof v === 'object') : []);
const isSet = (value) => value !== undefined && value !== null && value !== '';

// Returns what to store and the clusters in it, as { content, contexts: [{ name, server }] }.
export function readUpload(text) {
  let config;
  try {
    config = parseKubeconfig(String(text ?? ''));
  } catch (err) {
    throw bad(`This file can't be used. ${err.message}`);
  }
  const contexts = list(config?.contexts).filter((c) => c.name && c.context?.cluster);
  if (!contexts.length) throw bad('This is not a kubeconfig file, or it has no clusters in it');

  const clusters = new Map(list(config.clusters).filter((c) => c.cluster?.server).map((c) => [c.name, c.cluster]));
  const users = new Map(list(config.users).map((u) => [u.name, u.user || {}]));
  const usable = contexts.filter((c) => clusters.has(c.context.cluster));
  if (!usable.length) throw bad('No cluster in this file has a server address');

  const kept = { apiVersion: 'v1', kind: 'Config', clusters: [], users: [], contexts: [] };
  for (const { name, context } of usable) {
    if (typeof name !== 'string' || name.length > 253 || /\p{Cc}/u.test(name)) throw bad('A cluster in this file has an invalid name');
    if (kept.contexts.some((c) => c.name === name)) throw bad(`"${name}" is in this file twice`);
    if (isSet(context.user) && !users.has(context.user)) throw bad(`"${name}" uses the user "${context.user}", which is not in this file`);
    kept.contexts.push({ name, context: { cluster: context.cluster, user: context.user, ...(typeof context.namespace === 'string' && { namespace: context.namespace }) } });
  }
  for (const name of new Set(usable.map((c) => c.context.cluster))) kept.clusters.push({ name, cluster: readCluster(name, clusters.get(name)) });
  for (const name of new Set(usable.map((c) => c.context.user).filter(isSet))) kept.users.push({ name, user: readUser(name, users.get(name)) });
  for (const { context } of kept.contexts) requireCloudServer(kept, context);
  return { content: JSON.stringify(kept), contexts: usable.map((c) => ({ name: c.name, server: clusters.get(c.context.cluster).server })) };
}

function requireCloudServer({ clusters, users }, context) {
  const command = users.find((u) => u.name === context.user)?.user.exec?.command;
  if (!command) return;
  const { cluster } = clusters.find((c) => c.name === context.cluster);
  const { protocol, hostname } = URL.parse(cluster.server);
  if (protocol === 'https:' && CLOUD_SERVER[command].test(hostname) && !REDIRECTING_KEYS.some((k) => cluster[k])) return;
  throw bad(`User "${context.user}" would send this computer's cloud sign-in to cluster "${context.cluster}". An uploaded file may only do that for an EKS address or a GKE address ending in "gke.goog", without a proxy or changed certificate checks. ${ON_SERVER}`);
}

function pick(what, from, keys) {
  const set = Object.keys(from).filter((k) => isSet(from[k]) && from[k] !== false && !HARMLESS_KEYS.includes(k));
  const file = set.find((k) => FILE_KEYS.includes(k));
  if (file) throw bad(`${what} points to a file on your computer ("${file}"). Run "kubectl config view --flatten --raw" and upload its output instead: that has everything inside.`);
  const unknown = set.find((k) => !keys.includes(k));
  if (unknown) throw bad(`${what} uses "${unknown}", which uploaded files may not use. ${ON_SERVER}`);
  for (const k of set) if (k !== 'exec' && !['string', 'boolean'].includes(typeof from[k])) throw bad(`${what} has an invalid "${k}"`);
  return Object.fromEntries(set.map((k) => [k, from[k]]));
}
const ON_SERVER = 'If you trust this file, put it in ~/.kube on the machine running KubeAtrium.';

function readCluster(name, cluster) {
  const kept = pick(`Cluster "${name}"`, cluster, CLUSTER_KEYS);
  if (typeof kept.server !== 'string' || !['https:', 'http:'].includes(URL.parse(kept.server)?.protocol)) throw bad(`Cluster "${name}" has an invalid server address`);
  return kept;
}

function readUser(name, user) {
  const kept = pick(`User "${name}"`, user, USER_KEYS);
  if (kept.exec) kept.exec = readExec(name, kept.exec);
  return kept;
}

// The commands that fetch a sign-in token for the big clouds, and nothing else those programs can do.
function readExec(name, exec) {
  const refuse = () => bad(`User "${name}" signs in by running a command that uploaded files may not run. Only "aws eks get-token" and "gke-gcloud-auth-plugin" are allowed. ${ON_SERVER}`);
  if (typeof exec !== 'object' || Object.keys(exec).some((k) => !EXEC_KEYS.includes(k))) throw refuse();
  const args = exec.args ?? [];
  const env = exec.env ?? [];
  if (!Array.isArray(args) || !Array.isArray(env)) throw refuse();
  if (exec.command === 'aws') {
    if (!isGetToken(args) || !env.every((e) => AWS_ENV.includes(e?.name) && isPlain(e.value))) throw refuse();
  } else if (exec.command !== 'gke-gcloud-auth-plugin' || args.length || env.length) throw refuse();
  const { apiVersion, command, interactiveMode, provideClusterInfo } = exec;
  return { apiVersion, command, args, env: env.map((e) => ({ name: e.name, value: e.value })), interactiveMode, provideClusterInfo };
}

// The aws command replaces a value such as file:///etc/passwd with that file's contents.
const isPlain = (value) => typeof value === 'string' && PLAIN.test(value) && !value.includes('://');

function isGetToken(args) {
  if (!args.every((a) => typeof a === 'string')) return false;
  const words = [];
  for (let i = 0; i < args.length; i++) {
    if (AWS_FLAGS.includes(args[i])) {
      if (!isPlain(args[++i])) return false;
    } else words.push(args[i]);
  }
  return words.join(' ') === 'eks get-token' && words.length === 2;
}

// Browsers send whatever the file was called. It becomes part of the clusters' names, so it has to be simple.
export function uploadName(name) {
  const clean = String(name ?? '').replace(/[^\w.@+() -]/g, '-').replace(/^[. ]+/, '').trim().slice(0, 100);
  if (!clean) throw bad('This file needs a name');
  return clean;
}
