import { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollText, Search } from 'lucide-react';
import { api } from '../api.js';
import { KINDS } from '../../shared/kinds.js';
import { ACTIONS } from '../../shared/permissions.js';
import { Status } from '../columns.jsx';
import { usePoll } from '../hooks.js';
import { plain } from '../messages.js';
import { formatTime, zoneOffset } from '../time.js';
import { age, countOf } from '../util.js';
import { clusterName } from './Users.jsx';
import Select from './Select.jsx';
import ErrorBox from './ErrorBox.jsx';

const POLL_MS = 30000;
const PAGE = 200;
const MAX_ROWS = 1000; // what the server returns at most
const TYPING_MS = 250;

const PERIODS = [
  { value: '', label: 'Any time' },
  { value: '0', label: 'Today' },
  { value: '6', label: 'Last 7 days' },
  { value: '29', label: 'Last 30 days' },
  { value: 'dates', label: 'Choose dates' },
];
// Midnight in the browser's time zone, `days` after today or after `date` (yyyy-mm-dd).
const midnight = (days, date) => {
  const d = date ? new Date(`${date}T00:00`) : new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d.toISOString();
};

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
  config: 'Config file',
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
  const [q, setQ] = useState(''); // what was typed, once typing pauses
  const [action, setAction] = useState('');
  const [period, setPeriod] = useState('');
  const [dates, setDates] = useState({ from: '', to: '' });
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), TYPING_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const filters = useMemo(() => {
    if (period !== 'dates') return { q, action, from: period && midnight(-Number(period)) };
    return { q, action, from: dates.from && midnight(0, dates.from), to: dates.to && midnight(1, dates.to) };
  }, [q, action, period, dates]);
  useEffect(() => setLimit(PAGE), [filters]);
  const { data: fresh, error } = usePoll(() => api('/audit', { query: { ...filters, limit } }), [filters, limit], { interval: POLL_MS });
  // The last answer stays while the next one loads, so the table does not blink on every filter change.
  const last = useRef(null);
  if (fresh) last.current = fresh;
  const data = fresh || last.current;
  const rows = data?.entries || [];
  const filtered = !!(q || action || filters.from || filters.to);

  return (
    <section className="page">
      <header className="page-header">
        <span className="muted">{data && countOf(data.matching, 'entry', 'entries')}</span>
        <div className="audit-filters">
          {period === 'dates' && (
            <>
              <input type="date" aria-label="From" title="From" max={dates.to || undefined} value={dates.from} onChange={(e) => setDates((d) => ({ ...d, from: e.target.value }))} />
              <input type="date" aria-label="To" title="To" min={dates.from || undefined} value={dates.to} onChange={(e) => setDates((d) => ({ ...d, to: e.target.value }))} />
            </>
          )}
          <Select label="Time" value={period} onChange={setPeriod} options={PERIODS} />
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
            {rows.map((e) => (
              <tr key={e.id}>
                <td className="num">{formatTime(e.at)} <span className="muted small">{age(e.at)} ago</span></td>
                <td className="name">{e.user}</td>
                <td>{LABELS[e.action] || e.action} <span className="muted">{details(e)}</span></td>
                <td title={what(e)}>{what(e) || <span className="faint">–</span>}</td>
                <td>{e.namespace || <span className="faint">–</span>}</td>
                <td title={clustersOf(e).join(', ')}>{clusterNames(e) || <span className="faint">–</span>}</td>
                <td title={e.error}>{e.error ? <Status tone="critical" value={`Failed: ${plain(e.error)}`} /> : <Status tone="good" value="Done" />}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data && !error && <div className="muted pad">Loading…</div>}
        {data && rows.length === 0 && <div className="empty"><ScrollText size={28} />{filtered ? 'No entries match these filters' : 'Nothing recorded yet. Sign-ins and changes will appear here.'}</div>}
        {data && data.matching > rows.length && (
          <div className="audit-more muted">
            Showing the newest {rows.length} of {data.matching}.
            {rows.length < MAX_ROWS ? <button className="btn" onClick={() => setLimit((n) => Math.min(n + PAGE, MAX_ROWS))}>Show more</button> : ' Narrow it down with the filters to see older ones.'}
          </div>
        )}
      </div>
    </section>
  );
}
