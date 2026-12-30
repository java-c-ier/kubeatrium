import { useEffect, useState } from 'react';
import { api, resourcePath } from '../api.js';
import { editable, patchBetween } from '../../shared/edit.js';
import { KINDS } from '../../shared/kinds.js';
import { encodeSecret, parseYaml, plainSecret, toYaml } from '../yaml.js';
import { toast } from '../toast.jsx';
import ErrorBox from './ErrorBox.jsx';

// Edits one live object. Loads its own fresh copy, because the drawer's copy may lack fields this app does not know.
export default function YamlEditor({ context, item, actions, onClose }) {
  const isSecret = item.kind === 'secrets';
  const [live, setLive] = useState(null); // { object, uid, uses }
  const [initial, setInitial] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState(null); // why it could not be loaded
  const [busy, setBusy] = useState(false);
  const dirty = text !== initial;

  useEffect(() => {
    let cancelled = false;
    api(`${resourcePath(item.kind, item.namespace, item.name)}/edit`, { query: { context } }).then((loaded) => {
      if (cancelled) return;
      const yaml = toYaml(isSecret ? plainSecret(loaded.object) : loaded.object);
      setLive(loaded);
      setInitial(yaml);
      setText(yaml);
    }, (err) => !cancelled && setError(err));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving with unsaved changes asks first, also when closing or reloading the browser tab.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => e.preventDefault();
    actions.setUnsaved(item.name);
    window.addEventListener('beforeunload', warn);
    return () => {
      actions.setUnsaved(null);
      window.removeEventListener('beforeunload', warn);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty]);

  const save = async () => {
    setBusy(true);
    try {
      const read = (yaml) => editable(isSecret ? encodeSecret(parseYaml(yaml), live.object) : parseYaml(yaml));
      const original = read(initial);
      const edited = read(text);
      if (!Object.keys(patchBetween(original, edited)).length) throw new Error("Nothing was changed, so there is nothing to save.");
      if (await actions.saveYaml(item, { original, edited, uid: live.uid }, { before: initial, after: text, uses: live.uses })) onClose();
    } catch (err) {
      toast(err.message, 'error');
    }
    setBusy(false);
  };
  const cancel = async () => {
    if (await actions.mayLeave()) onClose();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation(); // must not close the panel, and gives keyboard users a way out of the box
      e.target.blur();
    } else if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      document.execCommand('insertText', false, '  '); // unlike setting the value, keeps undo working
    }
  };

  if (!live) return <><ErrorBox error={error} />{!error && <div className="muted pad">Loading…</div>}</>;
  const owner = live.object.metadata.ownerReferences?.find((o) => o.controller);
  const lines = text.split('\n').length;
  return (
    <div className="yaml-editor">
      {isSecret && <p className="muted">Values are shown and edited as plain text. They are encoded when you save.</p>}
      {owner && <p className="muted">Managed by {owner.kind} {owner.name}, which may undo changes made here. Edit that instead to make them last.</p>}
      <div className="yaml yaml-input">
        <pre aria-hidden="true">{Array.from({ length: lines }, (_, i) => i + 1).join('\n')}</pre>
        <textarea aria-label={`YAML of ${KINDS[item.kind].kind} ${item.name}`} autoFocus spellCheck={false} autoCapitalize="none" autoComplete="off" wrap="off" rows={lines} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} />
      </div>
      <footer>
        <div>
          <span className={`save-state ${dirty ? 'dirty' : ''}`} role="status">{dirty ? 'Unsaved changes' : 'No changes yet'}</span>
          <span className="spacer" />
          <button className="btn" onClick={cancel}>Cancel</button>
          <button className="btn btn-primary" disabled={!dirty || busy} onClick={save}>Review and save</button>
        </div>
      </footer>
    </div>
  );
}
