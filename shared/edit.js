// Editing a live object: what may be edited, and what changed. Shared by the server (saving) and the UI (reviewing).
export const LAST_APPLIED = 'kubectl.kubernetes.io/last-applied-configuration';
const SET_BY_CLUSTER = ['creationTimestamp', 'deletionTimestamp', 'deletionGracePeriodSeconds', 'generation', 'managedFields', 'resourceVersion', 'selfLink', 'uid'];

export const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

export function same(a, b) {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!isMap(a) || !isMap(b)) return a === b;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}

// Leaves out what the cluster sets itself, and kubectl's copy of the last applied file.
export function editable(obj) {
  const { status, ...rest } = obj;
  const metadata = { ...obj.metadata };
  for (const key of SET_BY_CLUSTER) delete metadata[key];
  if (isMap(metadata.annotations)) {
    const { [LAST_APPLIED]: _copy, ...annotations } = metadata.annotations;
    if (Object.keys(annotations).length) metadata.annotations = annotations;
    else delete metadata.annotations;
  }
  return { ...rest, metadata };
}

// The JSON merge patch (RFC 7386) that turns `original` into `edited`, holding nothing but the changes.
export function patchBetween(original, edited) {
  return diff(withMaps(editable(original)), withMaps(editable(edited)));
}

// Removing the whole block must remove its entries one by one: a hidden annotation would go with it otherwise.
const withMaps = (obj) => ({ ...obj, metadata: { ...obj.metadata, annotations: obj.metadata.annotations ?? {}, labels: obj.metadata.labels ?? {} } });

function diff(from, to) {
  const keys = new Set([...Object.keys(from), ...Object.keys(to)]);
  return Object.fromEntries([...keys].flatMap((key) => {
    const a = own(from, key);
    const b = own(to, key);
    if (same(a, b)) return [];
    if (!isMap(a) || !isMap(b)) return [[key, b === undefined ? null : b]];
    const inner = diff(a, b);
    return Object.keys(inner).length ? [[key, inner]] : [];
  }));
}

// An empty value in YAML means the field is not set.
const own = (map, key) => (Object.hasOwn(map, key) ? map[key] ?? undefined : undefined);

// The changed fields, such as "spec.replicas". With `live`, only those that no longer hold what `original` had.
export function changedFields(patch, original, live, path = []) {
  return Object.entries(patch).flatMap(([key, value]) => {
    const was = own(original, key);
    const now = live && own(live, key);
    if (isMap(value) && isMap(was)) return changedFields(value, was, live && (isMap(now) ? now : {}), [...path, key]);
    return live && same(was, now) ? [] : [[...path, key].join('.')];
  });
}
