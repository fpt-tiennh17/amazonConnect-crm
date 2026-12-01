import type { MeResponse, Permission } from '@crm/shared';
import { createContext, useContext } from 'react';

export const MeContext = createContext<MeResponse | null>(null);

export function useMe(): MeResponse {
  const me = useContext(MeContext);
  if (!me) throw new Error('useMe outside MeContext');
  return me;
}

/** UI hint only: the API enforces every permission again. */
export function useCan(): (p: Permission) => boolean {
  const me = useMe();
  return (p) => me.permissions.includes(p);
}
