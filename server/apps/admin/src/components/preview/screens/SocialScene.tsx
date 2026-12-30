import { ownValue, type ControlValues } from '@app/shared';
import her from '@/assets/preview/small-a.webp';
import him from '@/assets/preview/small-b.webp';
import third from '@/assets/preview/small-c.webp';
import fourth from '@/assets/preview/small-e.webp';
import { Disc, Glyph, Shot, Spot, Words } from '../pieces';
import { app, sample } from '../words';

const FACES = [her, him, third, fourth] as const;

/** The tickets' colours, each its purpose's, and how many of their places are free. */
const TICKETS = [
  { tint: 'tintsand', free: 1 },
  { tint: 'tintrose', free: 3 },
  { tint: 'tintmint', free: 2 },
] as const;

/** The second mode, «دوستی»: plans as tickets or the people nearby, whichever it opens with. */
export function SocialScene({ values }: { values: ControlValues }) {
  const people = (values['social.first'] ?? ownValue('social.first')) === 'people';
  return (
    <div className="absolute inset-0 overflow-hidden px-5 pt-12" style={{ background: 'var(--l-bg)' }}>
      <div className="flex h-14 items-center gap-3" style={{ color: 'var(--l-text)' }}>
        <Glyph name="back" size={24} />
        <Words role="h1" className="flex-1">
          {app.social_title}
        </Words>
        <Glyph name="settings" size={24} />
      </div>
      <Spot id="social.first" round={24} className="mt-1">
        <span className="flex h-12 items-stretch rounded-full p-1" style={{ background: 'var(--l-surface2)' }}>
          <View text={app.social_view_plans} on={!people} />
          <View text={app.social_view_list} on={people} />
          <View text={app.social_view_waves} on={false} />
        </span>
      </Spot>
      <div className="mt-3 flex gap-2">
        {[app.social_all, ...sample.upFor].map((text, i) => (
          <span
            key={text}
            className="flex h-9 items-center rounded-full px-3.5 whitespace-nowrap"
            style={i === 0 ? { background: 'var(--l-primarytint)', boxShadow: 'inset 0 0 0 1.5px var(--l-primary)' } : { background: 'var(--l-surface2)' }}
          >
            <Words role="labelsm" ink={i === 0 ? 'primary' : 'text2'}>
              {text}
            </Words>
          </span>
        ))}
      </div>
      <div key={String(people)} className="mt-3.5 animate-in duration-240 fade-in-0">
        {people ? <People /> : <Plans />}
      </div>
    </div>
  );
}

function View({ text, on }: { text: string; on: boolean }) {
  return (
    <span className="grid flex-1 place-items-center rounded-full" style={on ? { background: 'var(--l-surface1)', boxShadow: 'var(--l-cardshadow)' } : {}}>
      <Words role="labelsm" ink={on ? 'text' : 'text2'}>
        {text}
      </Words>
    </span>
  );
}

/** Tickets: the day on the stub, then what for, what, when, whose it is and the places still free. */
function Plans() {
  return (
    <>
      <div className="grid gap-3">
        {sample.outings.map((plan, i) => {
          const { tint, free } = TICKETS[i]!;
          return (
            <span key={plan.title} className="flex items-stretch overflow-hidden" style={{ borderRadius: 'var(--l-rcard)', background: 'var(--l-surface1)', boxShadow: 'var(--l-cardshadow)' }}>
              <span className="grid w-20 shrink-0 content-center justify-items-center py-4" style={{ background: `var(--l-${tint})`, color: `var(--l-${tint}-ink)` }}>
                <Words role="caption" ink="inherit">
                  {plan.top}
                </Words>
                <Words role="number" ink="inherit">
                  {plan.day}
                </Words>
                <Words role="caption" ink="inherit">
                  {plan.month}
                </Words>
              </span>
              <span className="grid min-w-0 flex-1 gap-0.5 border-s border-dashed p-3.5" style={{ borderColor: 'var(--l-linestrong)', color: `var(--l-${tint}-ink)` }}>
                <Words role="caption" ink="inherit">
                  {plan.what}
                </Words>
                <Words role="h3" className="truncate">
                  {plan.title}
                </Words>
                <Words role="bodysm" ink="text2">
                  {plan.when}
                </Words>
                <span className="mt-1.5 flex items-center gap-1.5">
                  <span className="me-1 size-8 overflow-hidden rounded-full">
                    <Shot src={FACES[i]!} at="50% 20%" />
                  </span>
                  {Array.from({ length: free }, (_, place) => (
                    <span key={place} className="size-6 rounded-full border-[1.5px] border-dashed" style={{ borderColor: 'var(--l-text3)' }} />
                  ))}
                  <Words role="caption" ink="text2" className="ms-auto">
                    {plan.left}
                  </Words>
                </span>
              </span>
            </span>
          );
        })}
      </div>
      <span className="absolute inset-x-5 bottom-8 flex h-13 items-center justify-center rounded-full" style={{ background: 'var(--l-primaryfill)', color: 'var(--l-onprimary)' }}>
        <Words role="label" ink="inherit">
          {app.social_plan_new}
        </Words>
      </span>
    </>
  );
}

/** The people nearby on tall photos, a hand on each to wave at them with. */
function People() {
  return (
    <div className="grid grid-cols-2 gap-2.5">
      {FACES.map((photo, i) => (
        <span key={photo} className="relative h-60 overflow-hidden" style={{ borderRadius: 'var(--l-rcard)' }}>
          <Shot src={photo} at="50% 20%" />
          <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-3/5" style={{ background: 'var(--l-photoscrimbottom)' }} />
          <span className="absolute inset-x-3 bottom-2.5 flex items-center justify-between gap-1.5">
            <Words role="bodystrong" ink="onphoto" style={{ fontWeight: 700 }}>
              {sample.shelfPeople[i]}
            </Words>
            <Disc glyph="wave" size={40} icon={21} className="text-white" style={{ background: 'rgb(255 255 255 / .22)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .5)' }} />
          </span>
        </span>
      ))}
    </div>
  );
}
