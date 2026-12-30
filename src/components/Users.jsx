import { useRef, useState } from 'react';
import { KeyRound, Pencil, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { api } from '../api.js';
import { toast } from '../toast.jsx';
import { colorFor, countOf, initials, shortContext } from '../util.js';
import { NewPassword, matching, useSubmit } from './Auth.jsx';
import { Modal } from './Dialogs.jsx';
import ErrorBox from './ErrorBox.jsx';
import Field from './Field.jsx';
import Select from './Select.jsx';

const ROLES = [{ value: false, label: 'Member', hint: 'uses access rules' }, { value: true, label: 'Administrator', hint: 'full access' }];

export const displayName = (user) => user.name || user.username;
export const roleOf = (user) => (user.admin ? 'Administrator' : 'Member');
export const clusterName = (context) => (context === '*' ? 'All clusters' : shortContext(context));

export function accessSummary(user) {
  if (user.admin) return 'Full access';
  if (!user.grants.length) return 'No access';
  return [...new Set(user.grants.map((g) => clusterName(g.context)))].join(', ');
}

export function Avatar({ user }) {
  return <span className="avatar" style={{ background: colorFor(user.username) }}>{initials(displayName(user))}</span>;
}

export default function Users({ users, error, onChanged, me, confirm, onSession, onAccess }) {
  const [dialog, setDialog] = useState(null); // { type: 'add' | 'edit' | 'password', user }

  const done = (message) => {
    setDialog(null);
    toast(message);
    onChanged();
    onSession(); // the profile menu shows the same details
  };
  const attempt = async (message, send) => {
    try {
      await send();
      done(message);
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const setActive = async (user, active) => {
    if (!active && !(await confirm({ title: `Deactivate ${user.username}`, message: `${user.username} is signed out immediately and cannot sign in until you activate the account again. Their access rules are kept.`, actionLabel: 'Deactivate', danger: true }))) return;
    await attempt(`${user.username} is now ${active ? 'active' : 'inactive'}`, () => api(`/users/${user.id}`, { method: 'PUT', body: { active } }));
  };
  const remove = async (user) => {
    if (!(await confirm({ title: `Delete ${user.username}`, message: `This removes the account and its access rules. To block sign-in but keep them, make the user inactive instead.`, actionLabel: 'Delete user', danger: true }))) return;
    await attempt(`Deleted ${user.username}`, () => api(`/users/${user.id}`, { method: 'DELETE' }));
  };

  return (
    <section className="page users">
      <header className="page-header">
        <span className="muted">{users && countOf(users.length, 'user')}</span>
        <button className="btn btn-primary" onClick={() => setDialog({ type: 'add' })}><UserPlus size={14} /> Add user</button>
      </header>
      <ErrorBox error={error} />
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Username</th><th>Full name</th><th>Role</th><th>Access</th><th>Status</th><th className="actions-col" /></tr></thead>
          <tbody>
            {(users || []).map((u) => {
              const isMe = u.id === me.id;
              return (
                <tr key={u.id} className={u.active ? '' : 'inactive'}>
                  <td>
                    <span className="user-cell">
                      <Avatar user={u} />
                      <span className="user-name">{u.username}{isMe && <span className="badge">you</span>}</span>
                    </span>
                  </td>
                  <td>{u.name || <span className="faint">–</span>}</td>
                  <td>{roleOf(u)}</td>
                  <td>{accessSummary(u)}</td>
                  <td>
                    <span className="user-status">
                      <button role="switch" aria-checked={u.active} aria-label={`${u.username} is active`} className="switch" disabled={isMe} title={isMe ? 'You cannot deactivate your own account' : ''} onClick={() => setActive(u, !u.active)} />
                      {u.active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="actions-col">
                    {!u.admin && <button className="btn-ghost" title="Access rules" aria-label={`Access rules for ${u.username}`} onClick={() => onAccess(u.id)}><ShieldCheck size={15} /></button>}
                    <button className="btn-ghost" title="Edit details" aria-label={`Edit ${u.username}`} onClick={() => setDialog({ type: 'edit', user: u })}><Pencil size={15} /></button>
                    {!isMe && <button className="btn-ghost" title="Reset password" aria-label={`Reset password for ${u.username}`} onClick={() => setDialog({ type: 'password', user: u })}><KeyRound size={15} /></button>}
                    {!isMe && <button className="btn-ghost danger" title="Delete user" aria-label={`Delete ${u.username}`} onClick={() => remove(u)}><Trash2 size={15} /></button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!users && !error && <div className="muted pad">Loading…</div>}
      </div>
      {(dialog?.type === 'add' || dialog?.type === 'edit') && <UserForm user={dialog.user} isMe={dialog.user?.id === me.id} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === 'password' && <ResetPassword user={dialog.user} onClose={() => setDialog(null)} onDone={done} />}
    </section>
  );
}

function UserForm({ user, isMe, onClose, onDone }) {
  const [form, setForm] = useState({ username: user?.username || '', name: user?.name || '', admin: user?.admin || false });
  const [password, setPassword] = useState({ next: '', confirm: '' });
  const set = (key) => (e) => {
    const { value } = e.target;
    setForm((f) => ({ ...f, [key]: value }));
  };
  const { busy, submit } = useSubmit(
    () => {
      if (user) return api(`/users/${user.id}`, { method: 'PUT', body: isMe ? { ...form, admin: undefined } : form });
      return api('/users', { method: 'POST', body: { ...form, password: matching(password) } });
    },
    (saved) => onDone(user || saved.admin ? `Saved ${saved.username}` : `Added ${saved.username}. Give them access rules next.`),
  );
  const details = useRef(null);
  const save = useRef(null);
  // Two forms on purpose: browsers take a text box and a password in one form for a login, and offer saved passwords.
  return (
    <Modal title={user ? `Edit ${user.username}` : 'Add user'} onClose={onClose}>
      <form ref={details} onSubmit={(e) => { e.preventDefault(); save.current.requestSubmit(); }}>
        <Field label="Username" autoFocus required autoComplete="off" autoCapitalize="none" value={form.username} onChange={set('username')} />
        <Field label="Full name" required autoComplete="off" maxLength={100} value={form.name} onChange={set('name')} />
        {!isMe && <div className="field"><span>Role</span><Select label="Role" value={form.admin} options={ROLES} onChange={(admin) => setForm((f) => ({ ...f, admin }))} /></div>}
        <button hidden /> {/* lets Enter submit from these fields */}
      </form>
      <form ref={save} onSubmit={(e) => { e.preventDefault(); if (details.current.reportValidity()) submit(); }}>
        {!user && <NewPassword label="Password" value={password} onChange={setPassword} />}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{user ? 'Save changes' : 'Add user'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ResetPassword({ user, onClose, onDone }) {
  const [password, setPassword] = useState({ next: '', confirm: '' });
  const { busy, submit } = useSubmit(
    () => api(`/users/${user.id}`, { method: 'PUT', body: { password: matching(password) } }),
    () => onDone(`Password reset for ${user.username}`),
  );
  return (
    <Modal title={`Reset password for ${user.username}`} onClose={onClose}>
      <p className="muted">This signs {user.username} out everywhere. Give them the new password yourself, as KubeAtrium does not send it.</p>
      <form onSubmit={submit}>
        <NewPassword autoFocus value={password} onChange={setPassword} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>Reset password</button>
        </div>
      </form>
    </Modal>
  );
}
