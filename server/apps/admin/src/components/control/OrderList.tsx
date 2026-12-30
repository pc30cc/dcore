import { controlProblem, type ControlId, type OrderControl, type OrderValue } from '@app/shared';
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type Announcements, type DragEndEvent, type Modifier, type UniqueIdentifier } from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronDown, ChevronUp, GripVertical, Lock } from 'lucide-react';
import { useId, useRef, type ReactNode } from 'react';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';
import { controlTitle, partName } from './words';

/** The list goes up and down only: a sideways slip of the finger moves nothing. */
const upAndDown: Modifier = ({ transform }) => ({ ...transform, x: 0 });

/**
 * The parts of a place of the app, first to last: each is dragged by its
 * grip, or moved a step by its arrows, and has its own switch; a part that
 * always stays has a lock instead. A switch whose turning would leave too
 * little stands still, and the row above says why.
 */
export function OrderList({
  id,
  control,
  value,
  offAbove,
  onChange,
  onLook,
  disabled,
}: {
  id: ControlId;
  control: OrderControl;
  value: OrderValue;
  /** Parts whose own switch, elsewhere, is off: the name of that switch. */
  offAbove: Readonly<Partial<Record<string, ControlId>>>;
  onChange: (value: OrderValue) => void;
  /** A part is being looked at (the phone beside the page shows it). */
  onLook: (part: string) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const baseId = useId();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const name = (part: UniqueIdentifier) => partName(t, id, String(part));
  const place = (part: UniqueIdentifier) => ({ at: value.order.indexOf(String(part)) + 1, total: value.order.length });

  function move(part: string, to: number) {
    const from = value.order.indexOf(part);
    if (from < 0 || to < 0 || to >= value.order.length || from === to) return;
    onLook(part);
    onChange({ order: arrayMove(value.order, from, to), off: value.off });
  }

  function turn(part: string, on: boolean) {
    onLook(part);
    onChange({ order: value.order, off: on ? value.off.filter((it) => it !== part) : [...value.off, part] });
  }

  // A part that is picked up is over its own place at once: said a second time, that would cut off the first sentence.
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
      onDragStart={({ active }) => onLook(String(active.id))}
      onDragEnd={({ active, over }: DragEndEvent) => over && move(String(active.id), value.order.indexOf(String(over.id)))}
      accessibility={{ announcements, screenReaderInstructions: { draggable: t('controls.order.how') } }}
    >
      <SortableContext items={value.order} strategy={verticalListSortingStrategy} disabled={disabled}>
        <ol aria-label={controlTitle(t, id)} className="grid w-full gap-1.5">
          {value.order.map((part, at) => {
            const above = offAbove[part];
            const on = !value.off.includes(part) && above === undefined;
            const kept = control.keep?.includes(part) === true;
            const stuck = on && !kept && controlProblem(id, { order: value.order, off: [...value.off, part] }) !== null;
            return (
              <SortablePart key={part} part={part} name={name(part)} on={on} disabled={disabled} onLook={() => onLook(part)}>
                <span className="grid min-w-0 flex-1">
                  <span className={cn('truncate text-sm font-medium', !on && 'text-muted-foreground')}>{name(part)}</span>
                  {above !== undefined && <span className="truncate text-xs text-muted-foreground">{t('controls.offAbove', { name: controlTitle(t, above) })}</span>}
                </span>
                <span className="flex shrink-0">
                  <Arrow label={t('controls.order.up', { name: name(part) })} disabled={disabled || at === 0} onClick={() => move(part, at - 1)}>
                    <ChevronUp aria-hidden="true" />
                  </Arrow>
                  <Arrow label={t('controls.order.down', { name: name(part) })} disabled={disabled || at === value.order.length - 1} onClick={() => move(part, at + 1)}>
                    <ChevronDown aria-hidden="true" />
                  </Arrow>
                </span>
                {kept ? (
                  <span className="grid w-11 shrink-0 place-items-center text-muted-foreground max-sm:w-13" title={t('controls.order.stays')}>
                    <Lock className="size-4" aria-hidden="true" />
                    <span className="sr-only">{t('controls.order.stays')}</span>
                  </span>
                ) : (
                  <Switch checked={on} disabled={disabled || stuck || above !== undefined} onCheckedChange={(checked) => turn(part, checked)} aria-label={t('controls.order.shown', { name: name(part) })} />
                )}
              </SortablePart>
            );
          })}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function SortablePart({ part, name, on, disabled, onLook, children }: { part: string; name: string; on: boolean; disabled: boolean; onLook: () => void; children: ReactNode }) {
  const { t } = useI18n();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: part, disabled });
  return (
    <li
      ref={setNodeRef}
      data-part={part}
      data-off={on ? undefined : ''}
      onFocus={onLook}
      onPointerDown={onLook}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'flex h-12 items-center gap-1.5 rounded-lg bg-muted ps-1 pe-3 max-sm:h-14',
        isDragging && 'relative z-10 bg-card shadow-raised ring-1 ring-primary-line dark:bg-accent',
      )}
    >
      <button
        ref={setActivatorNodeRef}
        type="button"
        {...attributes}
        {...listeners}
        disabled={disabled}
        aria-label={t('controls.order.grip', { name })}
        className={cn('grid h-full w-8 shrink-0 touch-none place-items-center rounded-md text-muted-foreground max-sm:w-10', disabled ? 'cursor-default opacity-40' : isDragging ? 'cursor-grabbing' : 'cursor-grab hover:text-foreground')}
      >
        <GripVertical className="size-4" aria-hidden="true" />
      </button>
      {children}
    </li>
  );
}

function Arrow({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-8 place-items-center rounded-md text-muted-foreground transition-colors duration-160 ease-standard hover:bg-accent hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent max-sm:size-10 [&_svg]:size-4"
    >
      {children}
    </button>
  );
}
