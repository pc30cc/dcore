import type { ControlValues } from '@app/shared';
import { brand } from '@/lib/brand';
import { auroraStyle, type LookName } from '../look';
import { Disc, Glyph, Spot, Words } from '../pieces';
import { app, said, sample } from '../words';

/** The ticket on the app's measure, and how far from its lower edge the stub tears off. */
const TICKET = { width: 350, height: 386, stub: 88, corner: 26, notch: 11 } as const;

/** Round corners, a notch in each side where the stub begins, and a torn lower edge, as the app cuts it. */
const CUT = (() => {
  const { width: w, height: h, stub, corner: r, notch: n } = TICKET;
  const tear = h - stub;
  const bites = 19;
  const step = (w - 2 * r) / bites;
  const torn = Array.from({ length: bites }, () => `h${-(step - 7.2) / 2}a3.6,3.6 0 0,1 -7.2,0h${-(step - 7.2) / 2}`).join('');
  return `M${r},0H${w - r}a${r},${r} 0 0,1 ${r},${r}V${tear - n}a${n},${n} 0 0,0 0,${2 * n}V${h - r}a${r},${r} 0 0,1 ${-r},${r}${torn}a${r},${r} 0 0,1 ${-r},${-r}V${tear + n}a${n},${n} 0 0,0 0,${-2 * n}V${r}a${r},${r} 0 0,1 ${r},${-r}z`;
})();

/**
 * The page of the invitation, over Home while its sentence is looked at:
 * the ticket, and every sentence that can go along with it. A sentence
 * still being written keeps its line.
 */
export function InviteScene({ values, look }: { values: ControlValues; look: LookName }) {
  const sentences = (values['invite.words'] as readonly string[] | null) ?? app.invite_words;
  return (
    <div className="absolute inset-0 z-20 flex flex-col pt-11 text-white" style={auroraStyle(look)}>
      <div className="flex h-14 items-center gap-2 px-3">
        <Disc glyph="back" size={44} style={{ background: 'rgb(255 255 255 / .16)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .3)' }} />
        <Words role="h3" ink="onphoto">
          {app.invite_title}
        </Words>
      </div>
      <div data-scroll="" className="grid flex-1 content-start gap-3.5 overflow-y-auto overscroll-contain px-5 pt-2 pb-5 [scrollbar-width:none]">
        <Ticket />
        <Spot id="invite.words" round={24}>
          <div className="grid gap-1 rounded-3xl p-4" style={{ background: 'rgb(26 12 58 / .3)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .2)' }}>
            <Words role="captionstrong" ink="onphoto2">
              {app.invite_words_label}
            </Words>
            {sentences.map((sentence, at) => (
              <Words key={at} role="body" ink="onphoto" className="min-h-[26px]">
                {sentence}
              </Words>
            ))}
          </div>
        </Spot>
      </div>
      <div className="grid gap-1 px-5 pt-2 pb-4 text-center">
        <span className="grid h-13 place-items-center rounded-full bg-white text-[#17131F]">
          <Words role="label" ink="inherit">
            {app.invite_share}
          </Words>
        </span>
        <span className="grid h-12 place-items-center">
          <Words role="labelsm" ink="onphoto">
            {app.invite_copy}
          </Words>
        </span>
      </div>
    </div>
  );
}

function Ticket() {
  const { width, height, stub } = TICKET;
  return (
    <div className="relative" style={{ height }}>
      <svg viewBox={`0 0 ${width} ${height}`} className="absolute inset-0 size-full overflow-visible" aria-hidden="true">
        <path d={CUT} fill="rgb(255 255 255 / .18)" stroke="rgb(255 255 255 / .5)" />
        <path d={`M22,${height - stub}H${width - 22}`} stroke="rgb(255 255 255 / .55)" strokeWidth={3} strokeLinecap="round" strokeDasharray="0 9" />
      </svg>
      <div className="relative grid justify-items-center px-5.5 pt-4.5">
        <span className="flex w-full items-center gap-2">
          <Glyph name="heart" size={20} />
          <Words role="label" ink="onphoto" className="flex-1">
            {brand.appName}
          </Words>
          <Words role="captionstrong" ink="onphoto2">
            {app.invite_ticket_label}
          </Words>
        </span>
        <Words role="h1" ink="onphoto" className="mt-2">
          {said.invite_ticket_from(sample.me)}
        </Words>
        <span className="mt-3 grid size-43 place-items-center rounded-[20px] bg-white">
          <Code />
        </span>
      </div>
      <div className="absolute inset-x-5.5 bottom-0 flex items-center justify-between" style={{ height: stub }}>
        <span>
          <Words role="caption" ink="onphoto2">
            {app.invite_your_code}
          </Words>
          <span dir="ltr" className="block text-[27px] leading-[38px] font-bold tracking-[.1em]">
            {sample.code}
          </span>
        </span>
        <Disc glyph="copy" size={48} style={{ background: 'rgb(255 255 255 / .18)' }} />
      </div>
    </div>
  );
}

/** What a camera would read, in the app's round dots: only the look of one, it leads nowhere. */
function Code() {
  const dots = CODE.flatMap((row, y) => [...row].flatMap((it, x) => (it === '#' ? [{ x, y }] : [])));
  return (
    <svg viewBox="-1 -1 23 23" className="size-37" aria-hidden="true" style={{ color: '#3b1f8f' }}>
      {CORNERS.map(([x, y]) => (
        <g key={`${x}.${y}`} fill="none" stroke="currentColor">
          <rect x={x + 0.5} y={y + 0.5} width={6} height={6} rx={2.2} />
          <circle cx={x + 3.5} cy={y + 3.5} r={0.75} strokeWidth={1.5} />
        </g>
      ))}
      {dots.map(({ x, y }) => (
        <circle key={`${x}.${y}`} cx={x + 0.5} cy={y + 0.5} r={0.44} fill="currentColor" />
      ))}
      <svg x={7.6} y={7.7} width={5.8} height={5.8} viewBox="0 0 24 24" style={{ color: '#d12e8c' }}>
        <path fill="currentColor" d="M12,20.2c0,0 -7.6,-4.4 -9.3,-9.3C1.5,7.4 3.8,4.3 7.2,4.3c2,0 3.5,1.1 4.8,2.9c1.3,-1.8 2.8,-2.9 4.8,-2.9c3.4,0 5.7,3.1 4.5,6.6c-1.7,4.9 -9.3,9.3 -9.3,9.3z" />
      </svg>
    </svg>
  );
}

const CORNERS = [
  [0, 0],
  [14, 0],
  [0, 14],
] as const;

const CODE = [
  '........#..#.........',
  '..........#..........',
  '........##..#........',
  '.........#.#.........',
  '........#...#........',
  '.........##..........',
  '........#.#.#........',
  '.........#...........',
  '#.##.#.........#.##.#',
  '.#..#.#.......#.#..#.',
  '##.#.#.........##.#.#',
  '.#.#..#.......#..#.#.',
  '#..##.#........#.#..#',
  '..............#.##.#.',
  '........##.#.#..#.#.#',
  '.........#..#.##.#..#',
  '........#.#.#..#.##..',
  '.........##..#.#..#.#',
  '........#..#.#.##.#..',
  '.........#.#..#..#.##',
  '........##..#.#.#.#..',
] as const;
