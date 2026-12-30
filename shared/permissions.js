import { KINDS, RESTARTABLE, SCALABLE } from './kinds.js';

// What a user can be allowed to do. Shared by the server (enforcement) and the UI (hiding what is not allowed).
export const ACTIONS = {
  view: { label: 'View', hint: 'List and open' },
  reveal: { label: 'Reveal', hint: 'Read secret values' },
  logs: { label: 'Logs', hint: 'Read container logs' },
  shell: { label: 'Shell', hint: 'Open a terminal. This also exposes secrets mounted in the pod.' },
  forward: { label: 'Forward', hint: 'Forward ports' },
  scale: { label: 'Scale', hint: 'Change the replica count' },
  restart: { label: 'Restart', hint: 'Rolling restart' },
  edit: { label: 'Edit', hint: 'Change the live YAML. On workloads this allows running anything in the namespace, which can read its secrets, but not reaching the server or changing the service account.' },
  delete: { label: 'Delete', hint: 'Delete the resource' },
};

export function actionsFor(kind) {
  const actions = ['view'];
  if (kind === 'secrets') actions.push('reveal');
  if (kind === 'pods') actions.push('logs', 'shell');
  if (kind === 'pods' || kind === 'services') actions.push('forward');
  if (SCALABLE.has(kind)) actions.push('scale');
  if (RESTARTABLE.has(kind)) actions.push('restart');
  if (kind !== 'events' && kind !== 'secrets') actions.push('edit'); // secrets: administrators only, as editing shows their values
  if (kind !== 'events') actions.push('delete');
  return actions;
}

// Rules limited to some namespaces can cover those Namespace objects, but never nodes, volumes or storage classes.
export const fitsNamespaceRule = (kind) => KINDS[kind].namespaced || kind === 'namespaces';

const scopeKey = (g) => JSON.stringify([g.context, g.namespaces === '*' ? '*' : [...new Set(g.namespaces)].sort()]);

// Why `rule` cannot stand beside `others`, or null. Rules only add up, so overlapping ones hide what a user can really do.
// One cluster may still have several rules for different namespaces, for example to view everywhere but restart only in one.
export function ruleConflict(rule, others) {
  if (others.some((g) => (g.context === '*') !== (rule.context === '*'))) return '"All clusters" already includes every cluster, so it cannot be combined with rules for single clusters. Remove one or the other.';
  if (rule.namespaces.length && others.some((g) => scopeKey(g) === scopeKey(rule))) return 'Another rule already covers this cluster and these namespaces. Change that one, or remove this one.';
  return null;
}

// Namespaces in which the user may do `action` on `kind`: '*' for all, otherwise a list (empty = no access).
// A grant is { context: '*' | name, namespaces: '*' | [name], permissions: { [kind]: [action] } }.
export function scopeOf(user, context, kind, action = 'view') {
  if (!user || !Object.hasOwn(KINDS, kind)) return [];
  if (user.admin) return '*';
  const names = new Set();
  for (const g of user.grants) {
    if (g.context !== '*' && g.context !== context) continue;
    if (!g.permissions[kind]?.includes(action)) continue;
    if (g.namespaces === '*') return '*';
    if (fitsNamespaceRule(kind)) g.namespaces.forEach((n) => names.add(n));
  }
  return [...names];
}

// For the `namespaces` kind, pass the namespace's own name as `namespace`.
export function can(user, context, kind, namespace, action) {
  const scope = scopeOf(user, context, kind, action);
  return scope === '*' || scope.includes(namespace);
}

// Whether a list of `kind` returns anything: in one namespace, or in any when none is selected.
export function canList(user, context, kind, namespace) {
  if (namespace && KINDS[kind].namespaced) return can(user, context, kind, namespace, 'view');
  return scopeOf(user, context, kind).length > 0;
}

export const canUseContext = (user, context) => user.admin || user.grants.some((g) => g.context === '*' || g.context === context);

// Every namespace the user has some access to in this context: '*' or a list.
export function namespacesOf(user, context) {
  if (user.admin) return '*';
  const grants = user.grants.filter((g) => g.context === '*' || g.context === context);
  if (grants.some((g) => g.namespaces === '*')) return '*';
  return [...new Set(grants.flatMap((g) => g.namespaces))].sort();
}
