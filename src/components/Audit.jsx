import { useState } from 'react';
import { ScrollText, Search } from 'lucide-react';
import { api } from '../api.js';
import { KINDS } from '../../shared/kinds.js';
import { ACTIONS } from '../../shared/permissions.js';
import { Status } from '../columns.jsx';
import { usePoll } from '../hooks.js';
import { formatTime, zoneOffset } from '../time.js';
import { age, countOf } from '../util.js';
import { clusterName } from './Users.jsx';
import Select from './Select.jsx';
import ErrorBox from './ErrorBox.jsx';

const POLL_MS = 30000;
const LABELS = {
  ...Object.fromEntries(['edit', 'delete', 'scale', 'restart', 'shell', 'reveal', 'forward'].map((a) => [a, ACTIONS[a].label])),
  'forward-stop': 'Stop forward',
  signin: 'Sign in',
  signout: 'Sign out',
  lockout: 'Sign-in locked',
  password: 'Change own password',
  'user-add': 'Add user',
  'user-edit': 'Edit user',
  'user-delete': 'Delete user',
  access: 'Change access',
  cluster: 'Change cluster',
  setup: 'First setup',
};

// Access changes can touch several clusters. Entries from before these were recorded only have the resulting rules.
const clustersOf = (e) => (e.context ? [e.context] : [...new Set((e.clusters || e.rules || []).map((c) => c.context))]);
const clusterNames = (e) => clustersOf(e).map(clusterName).join(', ');
const ruleChanges = (e) => e.clusters?.map((c) => `${c.change} ${clusterName(c.context)}`).join(', ');

const what = (e) => (e.kind ? `${KINDS[e.kind].kind}/${e.name}` : e.target ? `User/${e.target}` : '');
const DETAILS = { scale: (e) => `to ${e.replicas}`, shell: (e) => `container ${e.container}`, forward: (e) => `port ${e.port}`, 'forward-stop': (e) => `port ${e.port}`, lockout: () => 'too many wrong passwords' };
const details = (e) => [DETAILS[e.action]?.(e), ruleChanges(e), e.changed?.join(', '), e.address && `from ${e.address}`].filter(Boolean).join(', ');

export default function Audit() {
  const [search, setSearch] = useState('');
  const [action, setAction] = useState('');
  const { data, error } = usePoll(() => api('/audit'), [], { interval: POLL_MS });

  const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = (data?.entries || []).filter((e) => {
    if (action && e.action !== action) return false;
    const text = [e.user, what(e), details(e), e.namespace, ...clustersOf(e), clusterNames(e), e.error].join(' ').toLowerCase();
    return terms.every((t) => text.includes(t));
  });

  return (
    <section className="page">
      <header className="page-header">
        <span className="muted">{data && countOf(rows.length, 'entry', 'entries')}</span>
        <div className="audit-filters">
          <Select label="Action" value={action} onChange={setAction} options={[{ value: '', label: 'All actions' }, ...Object.entries(LABELS).map(([value, label]) => ({ value, label }))]} />
          <div className="filter">
            <Search size={14} />
            <input aria-label="Filter the audit log" placeholder="Filter by user, resource, cluster…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
      </header>
      <ErrorBox error={error} />
      <div className="table-wrap audit">
        <table className="table">
          <thead><tr><th>Time ({zoneOffset()})</th><th>User</th><th>Action</th><th>Resource</th><th>Namespace</th><th>Cluster</th><th>Result</th></tr></thead>
          <tbody>
            {rows.map((e, i) => (
              <tr key={`${e.at}/${i}`}>
                <td className="num">{formatTime(e.at)} <span className="muted small">{age(e.at)} ago</span></td>
                <td className="name">{e.user}</td>
                <td>{LABELS[e.action] || e.action} <span className="muted">{details(e)}</span></td>
                <td title={what(e)}>{what(e) || <span className="faint">–</span>}</td>
                <td>{e.namespace || <span className="faint">–</span>}</td>
                <td title={clustersOf(e).join(', ')}>{clusterNames(e) || <span className="faint">–</span>}</td>
                <td title={e.error}>{e.error ? <Status tone="critical" value={`Failed: ${e.error}`} /> : <Status tone="good" value="Done" />}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data && !error && <div className="muted pad">Loading…</div>}
        {data && rows.length === 0 && <div className="empty"><ScrollText size={28} />{data.total ? 'No entries match these filters' : 'Nothing recorded yet. Sign-ins and changes will appear here.'}</div>}
        {data && data.total > data.entries.length && <div className="muted small pad">Showing the newest {data.entries.length} of {data.total} entries. The full log is in {data.file}.</div>}
      </div>
    </section>
  );
}
