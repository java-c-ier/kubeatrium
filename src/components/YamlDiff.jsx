import { useMemo } from 'react';
import { lineDiff } from '../yaml.js';

const SAYS = { '+': 'added', '-': 'removed', ' ': '', '…': '' };

export default function YamlDiff({ before, after }) {
  const rows = useMemo(() => lineDiff(before, after), [before, after]);
  return (
    <pre className="yaml yaml-diff" tabIndex={0} aria-label="Changes">
      {rows.map((r, i) => <div key={i} className={SAYS[r.type]}>{r.type} {r.text}</div>)}
    </pre>
  );
}
