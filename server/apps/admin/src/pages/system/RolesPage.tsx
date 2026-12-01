import { Crown, Lock, Pencil, ShieldCheck, UserRound } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { RolePermissions } from '@/components/RolePermissions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { roleName } from '@/lib/admins';
import { useRoles, type AdminRole } from '@/lib/queries';
import { callerGrants, roleStanding, useRoleHolders } from '@/lib/roles';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { RoleEditorDialog } from './RoleEditorDialog';

/**
 * `/system/roles` (`admins.read`): every role with its admins and its
 * permissions by area; with `admins.manage`, a role's permissions are
 * edited, never the owner role's, a role the editor holds, or one beyond
 * the editor's own access.
 */
export function RolesPage() {
  const { t } = useI18n();
  const { me } = useSession();
  const roles = useRoles();
  const holders = useRoleHolders();
  const [editing, setEditing] = useState<string | null>(null);

  const header = <PageHeader icon={ShieldCheck} title={t('nav.roles')} />;
  if (roles.isPending || roles.isError) {
    return (
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
        {header}
        {roles.isPending ? (
          <Card className="py-0">
            <TableSkeleton rows={7} />
          </Card>
        ) : (
          <LoadError error={roles.error} onRetry={() => void roles.refetch()} />
        )}
      </div>
    );
  }

  const grants = callerGrants(roles.data.items, me);
  const manage = can(me, 'admins.manage');
  const role = editing ? roles.data.items.find((item) => item.key === editing) : undefined;
  // Undefined while the counts are not known (loading or failed): the editor then warns without a number.
  const holdersOf = (key: string) => (holders.data ? (holders.data.items.find((item) => item.key === key)?.admins ?? 0) : undefined);

  // Two columns, each its own stack (no shared rows, so a short card beside a tall one leaves no hole, and opening a
  // card's permissions grows only its own column, never moving cards across). The first half fills the first column, so
  // reading down one column then the next keeps the list's order, as one column does on a small screen.
  const half = Math.ceil(roles.data.items.length / 2);
  const columns = [roles.data.items.slice(0, half), roles.data.items.slice(half)].filter((column) => column.length > 0);
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      {header}
      <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-2">
        {columns.map((column, index) => (
          <ul key={index} data-roles-column="" className="grid min-w-0 gap-5">
            {column.map((item) => (
              <RoleCard key={item.key} role={item} grants={grants} manage={manage} holders={holders.data ? holdersOf(item.key) : holders.isPending ? undefined : null} onEdit={() => setEditing(item.key)} />
            ))}
          </ul>
        ))}
      </div>
      {role && <RoleEditorDialog key={role.key} role={role} grants={grants} holders={holdersOf(role.key)} onClose={() => setEditing(null)} />}
    </div>
  );
}

function RoleCard({ role, grants, manage, holders, onEdit }: { role: AdminRole; grants: readonly string[]; manage: boolean; holders: number | null | undefined; onEdit: () => void }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const standing = roleStanding(role, me, grants);
  const name = roleName(role, role.key, locale, t);
  const editable = manage && !standing.owner && !standing.yours && !standing.beyond;
  return (
    <li className="min-w-0">
      <Card className="gap-0 py-0">
        <CardHead
          icon={standing.owner ? Crown : ShieldCheck}
          tone={standing.owner ? 'violet' : 'neutral'}
          title={
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 break-words">{name}</span>
              {standing.owner && (
                <Badge variant="muted">
                  <Lock aria-hidden="true" />
                  {t('roles.locked')}
                </Badge>
              )}
              {standing.yours && (
                <Badge variant="default">
                  <UserRound aria-hidden="true" />
                  {t('roles.yours')}
                </Badge>
              )}
              {standing.beyond && (
                <Badge variant="warning" dot>
                  {t('roles.beyond')}
                </Badge>
              )}
            </span>
          }
          actions={
            editable && (
              <Button variant="outline" size="sm" onClick={onEdit} aria-label={t('roles.edit.of', { role: name })}>
                <Pencil aria-hidden="true" />
                {t('roles.edit')}
              </Button>
            )
          }
        />
        <CardBody className="grid gap-3">
          {holders === undefined ? (
            <Skeleton aria-hidden="true" className="h-5 w-24" />
          ) : (
            holders !== null && <div className="text-sm font-medium text-secondary-foreground tabular-nums">{holders === 0 ? t('roles.holders.none') : t('roles.holders', { count: holders })}</div>
          )}
          {standing.owner ? <p className="text-sm leading-relaxed text-muted-foreground">{t('admins.role.owner')}</p> : <RolePermissions permissions={role.permissions} grouped />}
        </CardBody>
      </Card>
    </li>
  );
}
