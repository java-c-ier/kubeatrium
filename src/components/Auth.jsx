import { useEffect, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { api } from '../api.js';
import { forgetPage, usePoll } from '../hooks.js';
import { toast } from '../toast.jsx';
import { setClusterNames } from '../util.js';
import { useTheme } from '../theme.js';
import App from '../App.jsx';
import ErrorBox from './ErrorBox.jsx';
import Field from './Field.jsx';

const STATE_POLL_MS = 60000; // picks up access changes made by an administrator
const setupToken = new URLSearchParams(location.hash.slice(1)).get('setup');

export default function AuthGate() {
  const theme = useTheme();
  const { data, error, refresh } = usePoll(() => api('/auth/state'), [], { interval: STATE_POLL_MS });
  useEffect(() => {
    window.addEventListener('kubeatrium:unauthorized', refresh);
    return () => window.removeEventListener('kubeatrium:unauthorized', refresh);
  }, [refresh]);

  // Before anything below renders a cluster name.
  setClusterNames(data?.clusterNames || {});

  if (!data) return error ? <div className="auth"><ErrorBox error={{ message: 'KubeAtrium is not responding. Check that it is still running.' }} /></div> : null;
  if (data.user) return <App key={data.user.id} user={data.user} theme={theme} onSession={refresh} />;
  if (!data.setupRequired) return <Credentials title="Sign in" action="Sign in" onSubmit={(body) => api('/auth/login', { method: 'POST', body })} onDone={({ user }) => { toast(`Signed in as ${user.username}`); forgetPage(); refresh(); }} />;
  if (!setupToken) {
    return (
      <AuthCard title="Finish setup">
        <p className="muted">Open the setup link printed in the terminal where KubeAtrium is running to create the administrator account.</p>
      </AuthCard>
    );
  }
  return (
    <Credentials
      title="Create the administrator"
      intro="This account can reach every cluster in your kubeconfig and decides who else gets access."
      action="Create account"
      isNew
      onSubmit={(body) => api('/auth/setup', { method: 'POST', body: { ...body, token: setupToken } })}
      onDone={() => {
        toast('Administrator account created');
        forgetPage();
        refresh();
      }}
    />
  );
}

function AuthCard({ title, children }) {
  return (
    <main className="auth">
      <div className="card auth-card">
        <div className="brand"><span className="brand-mark" /> KubeAtrium</div>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

function Credentials({ title, intro, action, isNew, onSubmit, onDone }) {
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const { busy, submit } = useSubmit(() => onSubmit({ username, password, ...(isNew && { name }) }), onDone);
  return (
    <AuthCard title={title}>
      {intro && <p className="muted">{intro}</p>}
      <form onSubmit={submit}>
        <Field label="Username" autoFocus required autoCapitalize="none" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
        {isNew && <Field label="Full name" required autoComplete="name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />}
        <PasswordField label={isNew ? 'Password (at least 8 characters)' : 'Password'} isNew={isNew} value={password} onChange={setPassword} />
        <button className="btn btn-primary auth-submit" disabled={busy}>{action}</button>
      </form>
    </AuthCard>
  );
}

export function PasswordField({ label, isNew, value, onChange, autoFocus }) {
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  const action = `${visible ? 'Hide' : 'Show'} password`;
  return (
    <Field
      label={label}
      type={visible ? 'text' : 'password'}
      required
      autoFocus={autoFocus}
      autoCapitalize="none"
      spellCheck={false}
      minLength={isNew ? 8 : undefined}
      autoComplete={isNew ? 'new-password' : 'current-password'}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      button={(
        // Keeps the cursor in the box when clicked.
        <button type="button" className="btn-ghost" title={action} aria-label={`${action}: ${label}`} onMouseDown={(e) => e.preventDefault()} onClick={() => setVisible((v) => !v)}>
          <Icon size={15} />
        </button>
      )}
    />
  );
}

// `value` is { next, confirm }; read it with matching().
export function NewPassword({ label = 'New password', value, onChange, autoFocus }) {
  return (
    <>
      <PasswordField label={`${label} (at least 8 characters)`} isNew autoFocus={autoFocus} value={value.next} onChange={(next) => onChange({ ...value, next })} />
      <PasswordField label="Confirm password" isNew value={value.confirm} onChange={(confirm) => onChange({ ...value, confirm })} />
    </>
  );
}

export function matching({ next, confirm }) {
  if (next !== confirm) throw new Error('The passwords do not match');
  return next;
}

// Runs a form's request. `onDone` announces success; failures are announced here.
export function useSubmit(send, onDone) {
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e?.preventDefault();
    setBusy(true);
    try {
      onDone(await send());
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return { busy, submit };
}
