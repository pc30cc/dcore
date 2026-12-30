import type { AdminSupportReply } from '@app/shared';
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type Announcements, type DragEndEvent, type Modifier, type UniqueIdentifier } from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronRight, GripVertical } from 'lucide-react';
import { Fragment, useId, useRef } from 'react';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/i18n/useI18n';
import { languageName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { answerLanguages, NAME_TOKEN, orderSupportReplies, replyLocales, replyText, supportKeys } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';

/** The list goes up and down only: a sideways slip of the finger moves nothing. */
const upAndDown: Modifier = ({ transform }) => ({ ...transform, x: 0 });

/**
 * The ready answers in the order they are offered in: each with the words it
 * writes, a press opens it, and its grip (or the keyboard) moves it. The new
 * order is saved where it is dropped; a list that had changed meanwhile is
 * read again and says so.
 */
export function ReadyAnswersList({ items, movable, onOpen }: { items: readonly AdminSupportReply[]; movable: boolean; onOpen: (reply: AdminSupportReply) => void }) {
  const { t } = useI18n();
  const baseId = useId();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const ids = items.map((reply) => reply.id);
  const place = (id: UniqueIdentifier) => ({ at: ids.indexOf(String(id)) + 1, total: ids.length });
  const name = (id: UniqueIdentifier) => items.find((reply) => reply.id === id)?.title ?? '';

  /** Of two moves one after the other, only the later one's answer is the list. */
  const moves = useRef(0);
  async function move(id: string, to: number) {
    const from = ids.indexOf(id);
    if (from < 0 || to < 0 || from === to) return;
    const order = arrayMove([...items], from, to);
    const mine = (moves.current += 1);
    queryClient.setQueryData(supportKeys.replies, { items: order.map((reply, sort) => ({ ...reply, sort })) });
    try {
      const saved = await orderSupportReplies(order.map((reply) => reply.id));
      if (mine !== moves.current) return;
      queryClient.setQueryData(supportKeys.replies, saved);
      showToast((t) => t('common.saved'));
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
      void queryClient.invalidateQueries({ queryKey: supportKeys.replies });
    }
  }

  // One that is picked up is over its own place at once: said a second time, that would cut off the first sentence.
  const picked = useRef(false);
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      picked.current = true;
      return t('controls.order.picked', { name: name(active.id), ...place(active.id) });
    },
    onDragOver: ({ active, over }) => {
      const first = picked.current;
      picked.current = false;
      return over && !first ? t('controls.order.over', { name: name(active.id), ...place(over.id) }) : undefined;
    },
    onDragEnd: ({ active, over }) => t('controls.order.dropped', { name: name(active.id), ...place(over?.id ?? active.id) }),
    onDragCancel: ({ active }) => t('controls.order.cancelled', { name: name(active.id) }),
  };

  return (
    <DndContext
      id={baseId}
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[upAndDown]}
      onDragEnd={({ active, over }: DragEndEvent) => over && void move(String(active.id), ids.indexOf(String(over.id)))}
      accessibility={{ announcements, screenReaderInstructions: { draggable: t('controls.order.how') } }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={!movable}>
        <ol aria-label={t('supportReplies.title')}>
          {items.map((reply) => (
            <Row key={reply.id} reply={reply} movable={movable} onOpen={() => onOpen(reply)} />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function Row({ reply, movable, onOpen }: { reply: AdminSupportReply; movable: boolean; onOpen: () => void }) {
  const { t, locale } = useI18n();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: reply.id, disabled: !movable });
  const written = replyLocales.filter((code) => reply.body[code]);
  const first = answerLanguages[0];
  const missing = first !== undefined && !reply.body[first];
  const others = written.filter((code) => code !== first);
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn('flex items-stretch border-b bg-card last:border-b-0', isDragging && 'relative z-10 rounded-xl border-b-0 shadow-raised ring-1 ring-primary-line dark:bg-accent')}
    >
      {movable && (
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          {...listeners}
          aria-label={t('controls.order.grip', { name: reply.title })}
          className={cn('my-1 ms-1 grid w-9 shrink-0 touch-none place-items-center rounded-lg text-muted-foreground max-sm:w-10', isDragging ? 'cursor-grabbing' : 'cursor-grab hover:text-foreground')}
        >
          <GripVertical className="size-4" aria-hidden="true" />
        </button>
      )}
      <button type="button" onClick={onOpen} className={cn('flex min-w-0 flex-1 items-center gap-3 py-3 pe-4 text-start transition-colors duration-160 ease-standard hover:bg-accent sm:pe-5', !movable && 'ps-4 sm:ps-5')}>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <bdi className="text-[0.9375rem] leading-6 font-semibold break-words">{reply.title}</bdi>
            <span className="text-xs text-muted-foreground">{reply.category ? t(`supportCategory.${reply.category}`) : t('supportReplies.anyCategory')}</span>
            {others.map((code) => (
              <Badge key={code} variant="muted" className="font-normal">
                {languageName(code, locale)}
              </Badge>
            ))}
            {missing && <Badge variant="warning">{t('supportReplies.missing', { language: languageName(first, locale) })}</Badge>}
          </span>
          {/* In its own direction and from the panel's side: what does not fit goes at its end, never its first words. */}
          <bdi className="max-w-full justify-self-start truncate text-[0.8125rem] leading-[1.7] text-muted-foreground">
            <WithName text={replyText(reply, first ?? null)?.text ?? ''} />
          </bdi>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden="true" />
      </button>
    </li>
  );
}

/** The words of an answer with a mark where the person's name goes. */
function WithName({ text }: { text: string }) {
  const { t } = useI18n();
  return text.split(NAME_TOKEN).map((part, at) => (
    <Fragment key={at}>
      {at > 0 && <bdi className="mx-0.5 rounded bg-primary-soft px-1 py-px text-xs text-primary">{t('supportReplies.addName')}</bdi>}
      {part}
    </Fragment>
  ));
}
