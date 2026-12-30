import { useEffect, useState } from 'react';
import { ServerCog, ShieldCheck, Users as UsersIcon } from 'lucide-react';
import { api } from '../api.js';
import Access from './Access.jsx';
import Clusters from './Clusters.jsx';
import Users from './Users.jsx';

const TABS = [
  { id: 'users', label: 'Users', Icon: UsersIcon },
  { id: 'access', label: 'Access', Icon: ShieldCheck },
  { id: 'clusters', label: 'Clusters', Icon: ServerCog },
];
export const ADMIN_TABS = TABS.map((t) => t.id);

export default function AdminPanel({ tab, onTab, me, contexts, confirm, onSession, onHide, onOrdered, onConfigsChanged }) {
  // Access stays mounted once opened, so looking at another tab does not lose unsaved rules.
  const [seen, setSeen] = useState(tab === 'access');
  if (tab === 'access' && !seen) setSeen(true);
  const [accessUser, setAccessUser] = useState(null); // whose rules to open, when coming from the Users tab
  // One list for both Users and Access: fetched when either is first opened, then again after a change.
  const [users, setUsers] = useState(null);
  const [error, setError] = useState(null);
  const loadUsers = async () => {
    try {
      setUsers(await api('/users'));
      setError(null);
    } catch (err) {
      setError(err);
    }
  };
  useEffect(() => {
    if (tab !== 'clusters' && !users) loadUsers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);
  const shared = { users, error, onChanged: loadUsers, me, confirm, onSession };
  const configsChanged = () => { // removing a file also removes rules and names of its clusters
    onConfigsChanged();
    onSession();
    if (users) loadUsers();
  };
  const open = (id, userId = null) => {
    setAccessUser(userId);
    onTab(id);
  };
  return (
    <section className="page">
      <nav className="tabs admin-tabs">
        {TABS.map(({ id, label, Icon }) => (
          <button key={id} className={`tab ${tab === id ? 'active' : ''}`} aria-current={tab === id ? 'page' : undefined} onClick={() => open(id)}><Icon size={14} /> {label}</button>
        ))}
      </nav>
      {tab === 'users' && <div className="admin-tab"><Users {...shared} onAccess={(userId) => open('access', userId)} /></div>}
      {(tab === 'access' || seen) && <div className="admin-tab" hidden={tab !== 'access'}><Access {...shared} active={tab === 'access'} userId={accessUser} contexts={contexts} /></div>}
      {tab === 'clusters' && <div className="admin-tab"><Clusters confirm={confirm} onHide={onHide} onRenamed={onSession} onOrdered={onOrdered} onConfigsChanged={configsChanged} /></div>}
    </section>
  );
}
