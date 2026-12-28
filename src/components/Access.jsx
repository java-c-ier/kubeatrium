import { useEffect, useState } from 'react';
import { ChevronDown, Eye, KeyRound, Plus, Trash2, TriangleAlert, Wrench } from 'lucide-react';
import { api } from '../api.js';
import { toast } from '../toast.jsx';
import { KINDS } from '../../shared/kinds.js';
import { ACTIONS, actionsFor, fitsNamespaceRule, ruleConflict } from '../../shared/permissions.js';
import { countOf, shortContext } from '../util.js';
import { KIND_ICONS } from '../icons.js';
import Collapse from './Collapse.jsx';
import NamespacePicker from './NamespacePicker.jsx';
import Select from './Select.jsx';
import ErrorBox from './ErrorBox.jsx';
import { useSubmit } from './Auth.jsx';
import { Avatar, accessSummary, clusterName, displayName, roleOf } from './Users.jsx';

const ALL_KINDS = Object.keys(KINDS);
const GROUPS = [...new Set(Object.values(KINDS).map((d) => d.group))];
const VIEWER = ['view', 'logs'];
const OPERATOR = [...VIEWER, 'forward', 'scale', 'restart'];
const PRESETS = [
  { label: 'Viewer', Icon: Eye, hint: 'See everything and read logs. Secret values stay hidden.', actions: VIEWER },
  { label: 'Operator', Icon: Wrench, hint: 'Viewer, plus forward ports, scale and restart.', actions: OPERATOR },
  { label: 'Full access', Icon: KeyRound, hint: 'Every action, including shells, secret values, editing YAML and delete.', actions: Object.keys(ACTIONS) },
];

// The kinds a rule can cover, given whether it applies to all namespaces.
const kindsFor = (rule) => ALL_KINDS.filter((k) => rule.namespaces === '*' || fitsNamespaceRule(k));

function permissionsFor(rule, actions) {
  return Object.fromEntries(kindsFor(rule).map((k) => [k, actionsFor(k).filter((a) => actions.includes(a))]));
}

// Same content, whatever order boxes were ticked in.
const canonical = (rule, permissions) => JSON.stringify(kindsFor(rule).filter((k) => permissions[k]?.length).map((k) => [k, actionsFor(k).filter((a) => permissions[k].includes(a))]));
const SENSITIVE = new Set(['reveal', 'shell', 'edit', 'delete']); // drawn in red when allowed
const presetOf = (rule) => PRESETS.find((p) => canonical(rule, permissionsFor(rule, p.actions)) === canonical(rule, rule.permissions));

// Starts with a cluster that has no rule yet. When all have one, only a rule for chosen namespaces can add anything.
const newRule = (contexts, grants) => {
  if (grants.some((g) => g.context === '*')) return { context: '*', namespaces: [], permissions: permissionsFor({ namespaces: [] }, VIEWER) };
  const free = contexts.find((c) => !grants.some((g) => g.context === c.name));
  const rule = { context: (free || contexts[0])?.name || '*', namespaces: free || !contexts.length ? '*' : [] };
  return { ...rule, permissions: permissionsFor(rule, VIEWER) };
};

export default function Access({ users, error, onChanged, active, me, userId, contexts, confirm }) {
  const [draft, setDraft] = useState(null);
  const [saved, setSaved] = useState(null);
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(saved);

  const open = (user) => {
    setDraft(user);
    setSaved(user);
  };
  const choose = async (user) => {
    if (dirty && !(await confirm({ title: 'Discard changes?', message: `Your changes to ${draft.username} are not saved.`, actionLabel: 'Discard changes', danger: true }))) return;
    open(user);
  };
  // Users may have changed on the Users tab, so pick up the current one each time this tab opens. Unsaved rules stay unless the admin agrees.
  const loaded = !!users;
  useEffect(() => {
    if (!active || !loaded) return;
    const wanted = users.find((u) => u.id === userId);
    if (dirty) {
      if (wanted && wanted.id !== draft.id) choose(wanted);
    } else open(wanted || users.find((u) => u.id === draft?.id) || users.find((u) => !u.admin) || users[0]);
    // Not on every change of `users`: saving refreshes the list, and must not jump back to `userId`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, userId, loaded]);
  const onSaved = (user) => {
    toast(`Saved access for ${user.username}`);
    open(user);
    onChanged();
  };

  return (
    <div className="access">
      <section className="access-users" aria-label="Users">
        <ErrorBox error={error} />
        <div className="access-list">
          {(users || []).map((u) => (
            <button key={u.id} className={`user-item ${draft?.id === u.id ? 'active' : ''}`} aria-current={draft?.id === u.id} onClick={() => draft?.id !== u.id && choose(u)}>
              <Avatar user={u} />
              <span className="user-text">
                <span className="user-name">{displayName(u)}{u.id === me.id && <span className="badge">you</span>}{!u.active && <span className="badge">inactive</span>}</span>
                <span className="muted small">{accessSummary(u)}</span>
              </span>
            </button>
          ))}
        </div>
      </section>
      {draft && <Editor key={draft.id} draft={draft} dirty={dirty} contexts={contexts} setDraft={setDraft} onSaved={onSaved} onDiscard={() => setDraft(saved)} />}
    </div>
  );
}

function Editor({ draft, dirty, contexts, setDraft, onSaved, onDiscard }) {
  const [openRule, setOpenRule] = useState(-1); // all closed until one is clicked or added
  const { busy, submit } = useSubmit(() => api(`/users/${draft.id}`, { method: 'PUT', body: { grants: draft.grants } }), onSaved);
  const conflicts = draft.grants.map((rule, i) => ruleConflict(rule, draft.grants.slice(0, i)));
  const setGrants = (grants) => setDraft((d) => ({ ...d, grants }));
  const addRule = () => {
    setGrants([...draft.grants, newRule(contexts, draft.grants)]);
    setOpenRule(draft.grants.length);
  };
  const header = (
    <header className="access-head">
      <Avatar user={draft} />
      <span className="user-text">
        <h2>{displayName(draft)}</h2>
        <span className="muted">@{draft.username} · Role: {roleOf(draft)}{!draft.admin && ` · ${countOf(draft.grants.length, 'rule')}`}</span>
      </span>
      {!draft.admin && <button type="button" className="btn" onClick={addRule}><Plus size={14} /> Add rule</button>}
    </header>
  );

  if (draft.admin) {
    return (
      <div className="access-editor">
        <div className="access-body">
          {header}
          <div className="card access-empty muted">Administrators can use every cluster, so rules don't apply to them. To limit this person, change their role to Member on the Users tab.</div>
        </div>
      </div>
    );
  }
  return (
    <form className="access-editor" onSubmit={submit}>
      <div className="access-body">
        {header}
        {draft.grants.length === 0 && <div className="card access-empty muted">No rules yet, so this user cannot see any cluster.</div>}
        {draft.grants.map((rule, i) => (
          <Rule
            key={i}
            rule={rule}
            contexts={contexts}
            others={draft.grants.filter((_, j) => j !== i)}
            conflict={conflicts[i]}
            open={openRule === i}
            onToggle={() => setOpenRule(openRule === i ? -1 : i)}
            onChange={(next) => setGrants(draft.grants.map((g, j) => (j === i ? next : g)))}
            onRemove={() => {
              setGrants(draft.grants.filter((_, j) => j !== i));
              setOpenRule(-1);
            }}
          />
        ))}
      </div>
      <footer className="access-save">
        <span className={`save-state ${dirty ? 'dirty' : ''}`} role="status">{dirty ? 'Unsaved changes' : 'No unsaved changes'}</span>
        <span className="spacer" />
        {dirty && <button type="button" className="btn" onClick={onDiscard}>Discard</button>}
        <button className="btn btn-primary" disabled={busy || !dirty || conflicts.some(Boolean)}>Save changes</button>
      </footer>
    </form>
  );
}

function Rule({ rule, contexts, others, conflict, open, onToggle, onChange, onRemove }) {
  const preset = presetOf(rule);
  const count = kindsFor(rule).filter((k) => rule.permissions[k]?.length).length;
  const known = rule.context === '*' || contexts.some((c) => c.name === rule.context);
  // Ticks this rule cannot cover are hidden, not removed, so switching back to All restores them. The server drops them on save.
  const setNamespaces = (namespaces) => onChange({ ...rule, namespaces });
  const clusters = [
    { value: '*', label: 'All clusters' },
    ...(known ? [] : [{ value: rule.context, label: shortContext(rule.context), hint: 'not available' }]),
    ...contexts.map((c) => ({ value: c.name, label: shortContext(c.name) })),
  ].map((o) => {
    // Choices that would overlap another rule stay listed, so it is clear why they cannot be picked.
    const taken = o.value !== rule.context && ruleConflict({ ...rule, context: o.value }, others);
    return taken ? { ...o, disabled: true, hint: 'overlaps' } : o;
  });
  const where = rule.namespaces === '*' ? 'All namespaces' : rule.namespaces.join(', ') || 'No namespace chosen';
  return (
    <section className="card rule">
      <header className="rule-head">
        <button type="button" className={`rule-toggle ${open ? '' : 'collapsed'}`} aria-expanded={open} onClick={onToggle}>
          <ChevronDown size={14} />
          <span className="rule-title"><b>{clusterName(rule.context)}</b><span className="muted">{where}</span></span>
          <span className="count-pill">{preset?.label || `Custom, ${count} resource${count === 1 ? '' : 's'}`}</span>
        </button>
        <button type="button" className="btn-ghost danger" title="Remove rule" aria-label="Remove rule" onClick={onRemove}><Trash2 size={15} /></button>
      </header>
      {conflict && <p className="rule-conflict" role="alert"><TriangleAlert size={14} /> {conflict}</p>}
      <Collapse open={open}>
        <div className="rule-body">
          <div className="rule-scope">
            <div className="field">
              Cluster
              <Select label="Cluster" value={rule.context} options={clusters} onChange={(context) => onChange({ ...rule, context })} />
            </div>
            <div className="field">
              Namespaces
              <div className="rule-namespaces">
                <div className="segmented">
                  <button type="button" aria-pressed={rule.namespaces === '*'} className={rule.namespaces === '*' ? 'active' : ''} onClick={() => setNamespaces('*')}>All</button>
                  <button type="button" aria-pressed={rule.namespaces !== '*'} className={rule.namespaces !== '*' ? 'active' : ''} onClick={() => rule.namespaces === '*' && setNamespaces([])}>Selected</button>
                </div>
                {rule.namespaces !== '*' && <NamespacePicker context={rule.context} value={rule.namespaces} onChange={setNamespaces} />}
              </div>
            </div>
          </div>
          <div className="rule-presets" role="group" aria-label="Access level">
            {PRESETS.map((p) => (
              <button key={p.label} type="button" aria-pressed={preset === p} className="preset" onClick={() => onChange({ ...rule, permissions: permissionsFor(rule, p.actions) })}>
                <p.Icon size={16} />
                <span><b>{p.label}</b><span className="muted small">{p.hint}</span></span>
              </button>
            ))}
          </div>
          <Permissions rule={rule} onChange={(permissions) => onChange({ ...rule, permissions })} />
        </div>
      </Collapse>
    </section>
  );
}

// Each resource with only the actions it supports. Any action implies View; removing View clears the row.
function Permissions({ rule, onChange }) {
  const { permissions } = rule;
  const usable = kindsFor(rule);
  const has = (kind, action) => !!permissions[kind]?.includes(action);
  const set = (kinds, action, on) => {
    const next = { ...permissions };
    for (const kind of kinds) {
      const now = new Set(next[kind]);
      if (on) now.add('view').add(action);
      else if (action === 'view') now.clear();
      else now.delete(action);
      next[kind] = [...now];
    }
    onChange(next);
  };
  // One button for `action` on all of `kinds`: pressed when all have it, mixed when only some do.
  const toggle = (action, kinds, what) => {
    const count = kinds.filter((k) => has(k, action)).length;
    const all = count > 0 && count === kinds.length;
    return (
      <button key={action} type="button" className={`perm ${SENSITIVE.has(action) ? 'sensitive' : ''}`} aria-pressed={all ? true : count ? 'mixed' : false} aria-label={`${ACTIONS[action].label} ${what}`} title={ACTIONS[action].hint} onClick={() => set(kinds, action, !all)}>
        {ACTIONS[action].label}
      </button>
    );
  };

  return (
    <>
      <div className="perm-all">
        <span><b>All resources</b><span className="muted small">Allow or remove an action everywhere it applies</span></span>
        <span className="perms">
          {Object.keys(ACTIONS).map((action) => toggle(action, usable.filter((k) => actionsFor(k).includes(action)), 'on every resource'))}
          <button type="button" className="btn-ghost" onClick={() => onChange({})}>Clear</button>
        </span>
      </div>
      <div className="perm-groups">
        {GROUPS.map((group) => {
          const kinds = ALL_KINDS.filter((k) => KINDS[k].group === group);
          return (
            <section key={group} className="perm-group" aria-label={group}>
              <header>{group}<span>{kinds.filter((k) => usable.includes(k) && has(k, 'view')).length} of {kinds.length}</span></header>
              {kinds.map((kind) => {
                const Icon = KIND_ICONS[kind];
                const off = !usable.includes(kind);
                return (
                  <div key={kind} className={`perm-row ${!off && has(kind, 'view') ? 'on' : ''}`}>
                    <span className="perm-name"><Icon size={15} /><span>{KINDS[kind].label}{kind === 'secrets' && <span className="muted small">Only admins can edit, because the editor shows the values</span>}</span></span>
                    {off ? <span className="muted small">Needs all namespaces</span> : <span className="perms">{actionsFor(kind).map((action) => toggle(action, [kind], KINDS[kind].label))}</span>}
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </>
  );
}
