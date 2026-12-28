import { createContext, useContext } from 'react';
import { can, canList, scopeOf } from '../shared/permissions.js';

// The signed-in user and the active cluster. Only decides what to show; the server enforces the same rules.
export const AccessContext = createContext(null);

export function useAccess() {
  const { user, context } = useContext(AccessContext);
  return {
    user,
    allow: (kind, namespace, name, action) => can(user, context, kind, kind === 'namespaces' ? name : namespace, action),
    allowList: (kind, namespace) => canList(user, context, kind, namespace),
  };
}

export function useCanForward() {
  const { user, context } = useContext(AccessContext);
  return ['pods', 'services'].some((kind) => scopeOf(user, context, kind, 'forward').length > 0);
}
