import type { AdminUserDetail, AdminUserDetails } from '@app/shared';
import { LoadError } from '@/components/QueryState';
import { useUserTab } from '@/lib/queries';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { ExportCard } from '../ExportCard';
import { LinksCard } from '../LinksCard';
import { ReferralCard } from '../ReferralCard';
import { SocialCard } from '../SocialCard';
import { AboutCard } from '../profile/AboutCard';
import { AnswersCard } from '../profile/AnswersCard';
import { LooksForCard } from '../profile/LooksForCard';
import { PhotosCard } from '../profile/PhotosCard';
import { SettingsFold } from '../profile/SettingsFold';
import { TextsCard } from '../profile/TextsCard';
import { VideoCard } from '../profile/VideoCard';

/**
 * What somebody shows of themself, first as others see it (photos, words,
 * answers), beside it what is known of them. A card nobody would find
 * anything in is not there.
 */
export function ProfileTab({ user }: { user: AdminUserDetail }) {
  const { me } = useSession();
  const read = useUserTab<AdminUserDetails>(user.id, 'details', `/v1/admin/users/${user.id}/details`);
  const details = read.data;
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_21.5rem]">
      <div className="grid min-w-0 grid-cols-1 gap-5">
        <PhotosCard user={user} />
        <TextsCard user={user} />
        {details && <AnswersCard fields={details.fields} />}
        <VideoCard user={user} />
        <SocialCard user={user} />
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-5">
        <AboutCard user={user} place={read.isPending ? null : details?.place} />
        {read.isError && <LoadError error={read.error} onRetry={() => void read.refetch()} />}
        {details?.preferences && <LooksForCard preferences={details.preferences} />}
        {details && <SettingsFold settings={details.settings} />}
        <LinksCard user={user} />
        {can(me, 'campaigns.read') && <ReferralCard user={user} />}
        {can(me, 'users.export') && <ExportCard user={user} />}
      </div>
    </div>
  );
}
