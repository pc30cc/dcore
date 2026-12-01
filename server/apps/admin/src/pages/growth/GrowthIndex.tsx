import { Navigate } from 'react-router';
import { RequirePermission } from '@/components/layout/RequireAdmin';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { sections } from './area';

/** `/growth`: the first growth page the admin may open; none, the panel's "No access". */
export function GrowthIndex() {
  const { me } = useSession();
  const first = sections.find((section) => section.permission && can(me, section.permission));
  if (first) return <Navigate to={`/${first.path}`} replace />;
  return <RequirePermission permission="campaigns.read">{null}</RequirePermission>;
}
