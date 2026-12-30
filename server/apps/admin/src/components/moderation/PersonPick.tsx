import { X } from 'lucide-react';
import { useId } from 'react';
import { Field } from '@/components/form/Field';
import { PersonLine } from '@/components/moderation/PersonLine';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Avatar } from '@/components/UserRef';
import { useI18n } from '@/i18n/useI18n';
import { nameOf } from '@/lib/moderation';
import type { PersonPicked } from '@/lib/personPick';

/** Finding whom something is done to (`usePersonPick`): a box for the name, the people it finds, then the person alone. */
export function PersonPick({ person, label, fact, error, fixed = false, onType }: { person: PersonPicked; label: string; fact?: string; error?: string | undefined; fixed?: boolean; onType: () => void }) {
  const { t } = useI18n();
  const id = useId();
  if (person.who)
    return (
      <PersonLine
        user={person.who}
        facts={[fact]}
        className="rounded-xl border bg-muted px-3.5 py-2.5"
        end={
          !fixed && (
            <Button type="button" variant="ghost" size="icon" onClick={person.clear} aria-label={t('person.another')} title={t('person.another')}>
              <X aria-hidden="true" />
            </Button>
          )
        }
      />
    );
  return (
    <div className="grid gap-2">
      <Field id={`${id}-who`} label={label} hint={t('person.hint')} error={person.nobody ? t('person.nobody') : error}>
        {(control) => (
          <Input
            {...control}
            dir="auto"
            value={person.typed}
            onChange={(event) => {
              person.type(event.target.value);
              onType();
            }}
            autoComplete="off"
            spellCheck={false}
          />
        )}
      </Field>
      {person.found.length > 0 && (
        <ul aria-label={t('person.found')} className="grid divide-y overflow-hidden rounded-xl border">
          {person.found.map((it) => (
            <li key={it.id}>
              <button type="button" onClick={() => person.pick(it)} className="flex min-h-12 w-full items-center gap-3 px-3.5 py-2 text-start transition-colors duration-160 ease-standard hover:bg-accent">
                <Avatar url={it.photoUrl} size={32} />
                <span dir="auto" className="min-w-0 flex-1 truncate text-sm font-medium">
                  {nameOf(t, it)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
