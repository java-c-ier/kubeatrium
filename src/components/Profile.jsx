import { useState } from 'react';
import { KeyRound, LogOut } from 'lucide-react';
import { api } from '../api.js';
import { toast } from '../toast.jsx';
import { NewPassword, PasswordField, matching, useSubmit } from './Auth.jsx';
import { Modal } from './Dialogs.jsx';
import Popover from './Popover.jsx';
import { Avatar, displayName, roleOf } from './Users.jsx';

// Top-right account menu: who is signed in, password reset and sign out.
export default function Profile({ user, onSession }) {
  const [resetting, setResetting] = useState(false);
  const signOut = async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
      toast('Signed out');
      onSession();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  return (
    <>
      <Popover label="Account" buttonClass="profile-button" trigger={<Avatar user={user} />}>
        {(close) => (
          <>
            <div className="profile-head">
              <span className="user-text">
                <span className="user-name">{displayName(user)}</span>
                {user.name && <span className="muted small">{user.username}</span>}
              </span>
              <span className="badge">{roleOf(user)}</span>
            </div>
            <button className="popover-item" onClick={() => { close(); setResetting(true); }}><KeyRound size={15} /> Reset password</button>
            <button className="popover-item" onClick={signOut}><LogOut size={15} /> Sign out</button>
          </>
        )}
      </Popover>
      {resetting && <PasswordDialog onClose={() => setResetting(false)} />}
    </>
  );
}

function PasswordDialog({ onClose }) {
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState({ next: '', confirm: '' });
  const { busy, submit } = useSubmit(
    () => api('/auth/password', { method: 'PUT', body: { current, next: matching(password) } }),
    () => {
      toast('Password changed. Your other sessions were signed out.');
      onClose();
    },
  );
  return (
    <Modal title="Reset password" onClose={onClose}>
      <form onSubmit={submit}>
        <PasswordField autoFocus label="Current password" value={current} onChange={setCurrent} />
        <NewPassword value={password} onChange={setPassword} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>Save password</button>
        </div>
      </form>
    </Modal>
  );
}
