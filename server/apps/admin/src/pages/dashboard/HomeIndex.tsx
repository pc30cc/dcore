import { Navigate } from 'react-router';
import { RequirePermission } from '@/components/layout/RequireAdmin';
import { placesOf } from '@/lib/sections';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { Loading } from '@/pages/lazy';
import { TodayPage } from './lazy';

/**
 * `/`: what today looks like and what waits, for an admin who may read it;
 * anyone else goes to the first page of the menu their roles reach (none:
 * "No access"), so a sign-in never lands on a refusal.
 */
export function HomeIndex() {
  const { me } = useSession();
  if (can(me, 'dashboard.read')) {
    return (
      <Loading>
        <TodayPage />
      </Loading>
    );
  }
  const first = placesOf(me).flatMap((place) => place.sections)[0];
  if (first) return <Navigate to={`/${first.path}`} replace />;
  return <RequirePermission permission="dashboard.read">{null}</RequirePermission>;
}
