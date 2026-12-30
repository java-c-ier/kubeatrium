import { isIP } from 'node:net';
import { promisify } from 'node:util';
import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { KINDS } from '../shared/kinds.js';
import { actionsFor, fitsNamespaceRule, ruleConflict } from '../shared/permissions.js';
import * as db from './db.js';
import { httpError } from './kube.js';

export const SESSION_SECONDS = 12 * 60 * 60;
const MIN_PASSWORD = 8;
const LOCK_MS = 60 * 1000;
// Wrong passwords allowed within LOCK_MS: for one username from one address, from one address, and for one username overall.
const MAX_FAILURES = 5;
const MAX_FROM_ADDRESS = 20;
const MAX_FOR_USERNAME = 100;
const MAX_CHECKS = 20; // passwords being checked at once; each one costs real CPU time
const NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const USERNAME = /^[a-z0-9][a-z0-9._@-]{0,63}$/;

const hash = promisify(scrypt);

// Kept in memory because every request needs it. Each change is stored first, so what is in use is never ahead of the database.
let state = db.loadState();

function saveUsers(users) {
  if (!users.some((u) => u.admin && isActive(u))) throw httpError(400, 'At least one active administrator is required');
  db.saveUsers(users);
  state = { ...state, users };
}

function saveClusters(clusterNames, hiddenClusters) {
  db.saveClusters(clusterNames, hiddenClusters);
  state = { ...state, clusterNames, hiddenClusters };
}

// Names given to clusters in KubeAtrium, by context id. Rules and kubectl commands keep using the id.
export const getClusterNames = () => state.clusterNames;

export function setClusterName(id, name, otherIds) {
  const { [id]: _old, ...names } = getClusterNames();
  const clean = String(name ?? '').trim();
  if (clean.length > 60) throw httpError(400, 'Use at most 60 characters');
  const taken = [...otherIds, ...Object.values(names)].some((n) => n.toLowerCase() === clean.toLowerCase());
  if (taken) throw httpError(409, `Another cluster is already called "${clean}"`); // two alike would invite mistakes
  saveClusters(clean ? { ...names, [id]: clean } : names, state.hiddenClusters);
}

export const getHiddenClusters = () => state.hiddenClusters;

export function setClusterHidden(id, hidden) {
  const others = getHiddenClusters().filter((c) => c !== id);
  saveClusters(state.clusterNames, hidden ? [...others, id] : others);
}

// The order an administrator put the clusters in, as ids. Clusters that are not in it come last.
export const getClusterOrder = () => state.clusterOrder;

export function setClusterOrder(ids) {
  db.saveClusterOrder(ids);
  state = { ...state, clusterOrder: ids };
}

// For clusters that were removed. A later one with the same id may be a different cluster, which nobody was given access to.
export function forgetClusters(ids) {
  const gone = new Set(ids);
  if (state.users.some((u) => u.grants.some((g) => gone.has(g.context)))) {
    saveUsers(state.users.map((u) => ({ ...u, grants: u.grants.filter((g) => !gone.has(g.context)) })));
  }
  saveClusters(Object.fromEntries(Object.entries(state.clusterNames).filter(([id]) => !gone.has(id))), state.hiddenClusters.filter((id) => !gone.has(id)));
  setClusterOrder(state.clusterOrder.filter((id) => !gone.has(id)));
}

export const setupRequired = () => state.users.length === 0;
const getUser = (id) => state.users.find((u) => u.id === id);
const isActive = (user) => user.active;
export const activeUser = (id) => state.users.find((u) => u.id === id && isActive(u));
export const listUsers = () => state.users.map(publicUser);
export const publicUser = ({ id, username, name = '', admin, active = true, grants }) => ({ id, username, name, admin, active, grants });

export function issueToken(user) {
  return jwt.sign({ v: user.version }, state.secret, { subject: user.id, jwtid: randomUUID(), expiresIn: SESSION_SECONDS, algorithm: 'HS256' });
}

// The token only says who is calling. Permissions are read from the store, so changes apply at once.
// Returns { id, userId, version, expires }, or null when the session is over.
export function sessionFromToken(token) {
  try {
    const { jti, sub, v, exp } = jwt.verify(token, state.secret, { algorithms: ['HS256'] });
    const session = { id: jti, userId: sub, version: v, expires: exp * 1000 };
    return jti && sessionUser(session) ? session : null;
  } catch {
    return null;
  }
}

// The session's user as stored now, or null once it expired, was signed out, or the user lost it.
export function sessionUser(session) {
  if (!session || session.expires <= Date.now() || state.endedSessions[session.id]) return null;
  const user = activeUser(session.userId);
  return user?.version === session.version ? user : null;
}

// Remembered until the token would have expired anyway, so a copy of the cookie stops working too.
export function endSession({ id, expires }) {
  db.saveEndedSession(id, expires);
  const still = Object.entries(state.endedSessions).filter(([, until]) => until > Date.now());
  state = { ...state, endedSessions: { ...Object.fromEntries(still), [id]: expires } };
}

const failures = new Map(); // limit key -> { count, at }
let checking = 0;

const recent = (key) => {
  const f = failures.get(key);
  return f && Date.now() - f.at < LOCK_MS ? f.count : 0;
};
const count = (key, by) => failures.set(key, { count: Math.max(0, recent(key) + by), at: Date.now() });

// `address` is the caller's network address when a reverse proxy reports it. With it, one caller's wrong passwords do not
// lock others out of an account. Without it, everyone counts as the same caller.
export async function login(username, password, address) {
  const name = String(username ?? '').trim().toLowerCase();
  const wrong = () => httpError(401, 'Wrong username or password');
  if (!USERNAME.test(name)) throw wrong();
  const own = `own ${address} ${name}`;
  const limits = [[own, MAX_FAILURES], ...(address ? [[`address ${address}`, MAX_FROM_ADDRESS], [`name ${name}`, MAX_FOR_USERNAME]] : [])];
  if (limits.some(([key, max]) => recent(key) >= max)) throw httpError(429, 'Too many attempts. Try again in a minute.');
  if (checking >= MAX_CHECKS) throw httpError(503, 'Too many people are signing in right now. Try again in a moment.');
  if (failures.size > 1000) for (const key of failures.keys()) if (!recent(key)) failures.delete(key);
  // Counted before the slow hash, so parallel guesses cannot slip past the limit.
  for (const [key] of limits) count(key, 1);
  const isLast = recent(own) === MAX_FAILURES;

  const user = state.users.find((u) => u.username === name);
  checking++;
  const ok = await verifyPassword(String(password ?? ''), user?.password).finally(() => checking--);
  if (!user || !ok) throw Object.assign(wrong(), { locked: user && isLast ? name : null });
  failures.delete(own);
  for (const [key] of limits.slice(1)) count(key, -1);
  if (!isActive(user)) throw httpError(403, 'This account is inactive. Ask an administrator.');
  return user;
}

// Who to count wrong passwords against, or null. Proxies append the address they saw, so only the last one can be trusted.
export function callerAddress(forwardedFor) {
  const last = String(forwardedFor ?? '').split(',').at(-1).trim();
  if (isIP(last) === 4) return last;
  if (isIP(last) !== 6) return null;
  // One IPv6 customer usually holds a whole /64, so that counts as one caller.
  const [head, tail] = last.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

export async function createUser(input) {
  const user = { id: randomUUID(), version: 1, active: true, grants: [], ...cleanDetails({ username: '', name: '', admin: false, ...input }), password: await hashPassword(input.password) };
  requireFreeUsername(user);
  saveUsers([...state.users, user]);
  return user;
}

export async function createFirstAdmin({ username, name, password }) {
  const user = { id: randomUUID(), username: cleanUsername(username), name: cleanName(name), password: await hashPassword(password), version: 1, admin: true, active: true, grants: [] };
  if (!setupRequired()) throw httpError(409, 'Setup is already complete');
  saveUsers([user]);
  return user;
}

// Changes only the fields that are given. A new password or deactivation ends every session, also after reactivation.
export async function updateUser(id, input) {
  const changes = cleanDetails(input);
  const password = input.password === undefined ? undefined : await hashPassword(input.password);
  requireFreeUsername({ id, ...changes });
  const endSessions = password || changes.active === false;
  return replace(id, (u) => ({ ...u, ...changes, ...(password && { password }), version: u.version + (endSessions ? 1 : 0) }));
}

function cleanDetails(input) {
  const out = {};
  if (input.username !== undefined) out.username = cleanUsername(input.username);
  if (input.name !== undefined) out.name = cleanName(input.name);
  if (input.admin !== undefined) out.admin = input.admin === true;
  if (input.active !== undefined) out.active = input.active === true;
  if (input.grants !== undefined) out.grants = cleanGrants(input.grants);
  return out;
}

// Called after the slow password hash, so two simultaneous requests cannot both take a name.
function requireFreeUsername({ id, username }) {
  if (username && state.users.some((u) => u.username === username && u.id !== id)) throw httpError(409, `User "${username}" already exists`);
}

export async function changePassword(id, current, next) {
  const user = getUser(id);
  if (!(await verifyPassword(String(current ?? ''), user?.password))) throw httpError(400, 'Current password is wrong');
  const newHash = await hashPassword(next);
  return replace(id, (u) => ({ ...u, password: newHash, version: u.version + 1 }));
}

export function deleteUser(id) {
  if (!getUser(id)) throw httpError(404, 'User not found');
  saveUsers(state.users.filter((u) => u.id !== id));
}

function replace(id, fn) {
  if (!getUser(id)) throw httpError(404, 'User not found');
  saveUsers(state.users.map((u) => (u.id === id ? fn(u) : u)));
  return getUser(id);
}

function cleanUsername(username) {
  const name = String(username ?? '').trim().toLowerCase();
  if (!USERNAME.test(name)) throw httpError(400, 'Usernames use letters, digits and . _ @ -');
  return name;
}

function cleanName(name) {
  const clean = String(name ?? '').trim().slice(0, 100);
  if (!clean) throw httpError(400, 'Full name is required');
  return clean;
}

async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw httpError(400, `Passwords need at least ${MIN_PASSWORD} characters`);
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await hash(password, salt, 64)).toString('hex')}`;
}

// Hashes even for unknown users, so response time does not reveal which usernames exist.
async function verifyPassword(password, stored) {
  const [salt, expected] = (stored || `${'0'.repeat(32)}:${'0'.repeat(128)}`).split(':');
  return timingSafeEqual(await hash(password, salt, 64), Buffer.from(expected, 'hex')) && !!stored;
}

function cleanGrants(grants) {
  if (!Array.isArray(grants)) throw httpError(400, 'The access rules could not be read. Reload the page and try again.');
  const clean = grants.map((g) => {
    if (typeof g?.context !== 'string' || !g.context) throw httpError(400, 'Choose a cluster for every rule');
    const all = g.namespaces === '*';
    if (!all && (!Array.isArray(g.namespaces) || !g.namespaces.length)) throw httpError(400, 'Choose at least one namespace, or all of them');
    const bad = all ? undefined : g.namespaces.find((n) => typeof n !== 'string' || !NAMESPACE.test(n));
    if (bad !== undefined) throw httpError(400, `"${bad}" is not a valid namespace name`);

    const permissions = {};
    for (const kind of Object.keys(KINDS)) {
      const wanted = g.permissions?.[kind];
      if (!Array.isArray(wanted) || (!all && !fitsNamespaceRule(kind))) continue;
      const actions = actionsFor(kind).filter((a) => wanted.includes(a));
      if (actions.length) permissions[kind] = [...new Set(['view', ...actions])];
    }
    if (!Object.keys(permissions).length) throw httpError(400, 'Every rule needs at least one permission');
    return { context: g.context, namespaces: all ? '*' : [...new Set(g.namespaces)], permissions };
  });
  clean.forEach((rule, i) => {
    const conflict = ruleConflict(rule, clean.slice(0, i));
    if (conflict) throw httpError(400, conflict);
  });
  return clean;
}

export function requireNamespace(value) {
  if (typeof value !== 'string' || !NAMESPACE.test(value)) throw httpError(400, 'This namespace name is not valid');
  return value;
}

// client-node puts names into URL paths, where "../" would reach another namespace than the one we authorized.
export function requireName(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9:._-]+$/.test(value) || value === '.' || value === '..') throw httpError(400, 'This name is not valid');
  return value;
}
