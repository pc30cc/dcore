import type { AdminUserDetail, AdminUserDevice } from '@app/shared';
import { Smartphone, UsersRound } from 'lucide-react';
import { useNavigate } from 'react-router';
import { CopyId } from '@/components/CopyId';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { UserRef } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatPlain, joinFacts } from '@/lib/format';
import { spokenLanguage } from '@/lib/people';
import { useUserTab } from '@/lib/queries';
import { can } from '@/lib/session';
import { useNow } from '@/lib/support';
import { useSession } from '@/lib/useSession';
import { since } from '@/lib/when';
import { FactCell, FactGrid } from '../Facts';
import { RecordList } from './parts';

/** The handsets somebody uses the app on, and who else was seen on each of them. */
export function Handsets({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const navigate = useNavigate();
  const now = useNow();
  const read = useUserTab<{ items: AdminUserDevice[] }>(user.id, 'devices', `/v1/admin/users/${user.id}/devices`);
  const items = read.data?.items ?? [];
  return (
    <RecordList read={read} icon={Smartphone} empty={t('devices.empty')} count={items.length}>
      {items.map((device) => (
        <li key={device.id} className="grid py-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 pt-2 sm:px-5">
            <span className="grid min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2 text-[0.9375rem] leading-6 font-semibold">
                {t(`devices.${device.platform}` as MessageKey)}
                {device.disabledAt && <Badge variant="muted">{t('devices.disabled')}</Badge>}
              </span>
              <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">
                {joinFacts([t('devices.seen', { when: since(device.updatedAt, now, t) }), t(`store.${device.store}` as MessageKey)], locale)}
              </span>
            </span>
            {can(me, 'moderation.read') && (
              // The id goes along in the navigation's state, not in the address.
              <Button variant="outline" size="sm" onClick={() => void navigate('/users', { state: { search: device.id, by: 'device' } })}>
                <UsersRound aria-hidden="true" />
                {t('devices.others')}
              </Button>
            )}
          </div>
          <FactGrid className="px-4 pt-3 pb-2 sm:grid-cols-3 sm:px-5 lg:grid-cols-5">
            <FactCell label={t('devices.appVersion')}>{formatPlain(device.appVersion, locale)}</FactCell>
            <FactCell label={t('devices.integrity')}>{t(`integrity.${device.integrity}` as MessageKey)}</FactCell>
            <FactCell label={t('devices.push')}>{device.push ? t('common.yes') : t('common.no')}</FactCell>
            {device.locale && <FactCell label={t('user.field.locale')}>{spokenLanguage(device.locale, locale)}</FactCell>}
            <FactCell label={t('devices.id')}>
              {/* Tall enough for a thumb. */}
              <span className="inline-flex max-w-full max-sm:[&>button]:min-h-10">
                <CopyId value={device.id} />
              </span>
            </FactCell>
          </FactGrid>
          {device.linked.length > 0 && (
            <div className="grid gap-2.5 border-t px-4 pt-3.5 pb-3 sm:px-5">
              <h3 className="text-[0.8125rem] font-semibold text-secondary-foreground">{t('devices.linked')}</h3>
              <ul className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
                {device.linked.map((linked) => (
                  <li key={linked.id}>
                    <UserRef user={linked} size={36} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </li>
      ))}
    </RecordList>
  );
}
