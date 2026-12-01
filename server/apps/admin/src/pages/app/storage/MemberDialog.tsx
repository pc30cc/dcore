import type { AdminStorageMember, StorageType } from '@app/shared';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { NativeSelect } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { asApiError } from '@/lib/http';
import { fieldText, problemText } from '@/lib/problemText';
import {
  advancedFields,
  createBody,
  derivedEndpoint,
  emptyStorageForm,
  ftpProtocols,
  ftpTrusts,
  locationFields,
  secretFieldsOf,
  setEncrypt,
  storageFormOf,
  storageFormProblems,
  storageServerProblems,
  storageTypeChoices,
  switchType,
  updateBody,
  type FtpProtocol,
  type FtpTrust,
  type StorageField,
  type StorageForm,
} from '@/lib/storageForm';
import { focusFirstInput } from '@/lib/dialogFocus';
import { createStorageMember, refreshStoragePool, saveStorageMember, storageChanged } from '@/lib/storagePool';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { Problem } from './parts';
import { secretLabel } from './words';

/**
 * Adds a store or edits one. Add: the kind, then its location (fixed from
 * then on), switches, keys and settings; "Add and test" saves it off and
 * runs the Test. Edit: the name, settings and keys typed again; the
 * location, `encrypt` and `copies` are shown locked. A key field is never
 * filled: empty keeps the stored key (its fingerprint is the placeholder).
 * `onSaved(member, test)` tells the page whether to run the Test next.
 */
export function MemberDialog({
  member,
  insecure,
  onClose,
  onSaved,
  onCloseAutoFocus,
}: {
  member?: AdminStorageMember;
  insecure: boolean;
  onClose: () => void;
  onSaved: (member: AdminStorageMember, test: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const editing = member !== undefined;
  const [form, setForm] = useState<StorageForm>(() => (member ? storageFormOf(member) : emptyStorageForm('r2')));
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [notice, setNotice] = useWording();
  const [busy, setBusy] = useState(false);
  const ftp = form.type === 'ftp';
  const formRef = useRef<HTMLFormElement>(null);
  const [checked, setChecked] = useState(0);
  useEffect(() => {
    // After a check found problems (here or on the server): the first field at fault is focused and brought into view.
    if (checked === 0) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    first?.focus();
    first?.scrollIntoView?.({ block: 'center' });
  }, [checked]);

  function change(next: StorageForm) {
    setForm(next);
    setProblems({});
    setNotice(null);
  }

  async function save(test: boolean) {
    if (busy) return;
    const found = storageFormProblems(form, editing ? 'edit' : 'create', { insecure, pinned: member?.pinned ?? false });
    const words = Object.fromEntries(Object.entries(found).map(([field, problem]) => [field, t(problem.key, problem.values)]));
    setProblems(words);
    if (Object.keys(words).length > 0) {
      setNotice((t) => t('form.fixMarked'));
      setChecked((n) => n + 1);
      return;
    }
    setBusy(true);
    try {
      const saved = member ? await saveStorageMember(member.id, updateBody(member, form)) : await createStorageMember(createBody(form));
      showToast((t) => t('common.saved'));
      onSaved(saved, test);
    } catch (error) {
      const failure = asApiError(error);
      if (storageChanged(error)) {
        showToast((t) => t('storage.error.storage_changed'), 'error', 6_000);
        void refreshStoragePool();
        onClose();
        return;
      }
      if (failure.code === 'field_invalid' || failure.code === 'validation_failed') {
        const codes = storageServerProblems(failure.errors);
        const marked = Object.fromEntries(Object.entries(codes).filter(([field]) => field !== ''));
        if (Object.keys(marked).length > 0) {
          setProblems(Object.fromEntries(Object.entries(marked).map(([field, code]) => [field, fieldText(code, t, `/${field}`) ?? t('field.issue.invalid')])));
          setNotice((t) => t('form.fixMarked'));
          setChecked((n) => n + 1);
          return;
        }
      }
      setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void save(!editing);
  }

  const endpoint = derivedEndpoint(form);
  const setLocation = (name: string, value: string) => change({ ...form, location: { ...form.location, [name]: value } });
  const setSetting = (name: string, value: string) => change({ ...form, settings: { ...form.settings, [name]: value } });
  const protocols: readonly FtpProtocol[] = ftpProtocols.filter((p) => p !== 'ftp' || insecure || form.settings['protocol'] === 'ftp');

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent wide onOpenAutoFocus={focusFirstInput} {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}>
        <DialogHeader>
          <DialogTitle>{member ? t('storage.dialog.edit', { name: member.name }) : t('storage.add')}</DialogTitle>
        </DialogHeader>
        <form ref={formRef} className="grid gap-5" onSubmit={submit} noValidate autoComplete="off">
          {!editing && (
            <fieldset className="grid gap-2">
              <legend className="mb-2 text-sm font-medium">{t('storage.kind')}</legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {storageTypeChoices.map((type) => (
                  <KindChoice key={type} type={type} name={`${id}-kind`} checked={form.type === type} onChoose={() => change(switchType(form, type))} />
                ))}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('storage.hint.dedicated')}
                {!ftp && <> {t('storage.hint.keyRead')}</>}
              </p>
            </fieldset>
          )}

          <Field id={`${id}-name`} label={t('storage.field.name')} error={problems['name']}>
            {(control) => <Input {...control} dir="auto" maxLength={40} value={form.name} onChange={(event) => change({ ...form, name: event.target.value })} />}
          </Field>

          <section className="grid gap-4" aria-labelledby={`${id}-where`}>
            <h3 id={`${id}-where`} className="border-b pb-1.5 text-[0.8125rem] font-semibold text-secondary-foreground">
              {t('storage.field.location')}
            </h3>
            {editing && <p className="-mt-2 text-xs text-muted-foreground">{t('storage.location.locked')}</p>}
            <div className="grid gap-4 sm:grid-cols-2">
              {locationFields[form.type].map((field) => (
                <TextField key={field.name} id={`${id}-l-${field.name}`} field={field} value={form.location[field.name] ?? ''} disabled={editing} error={problems[`location/${field.name}`]} onChange={(value) => setLocation(field.name, value)} />
              ))}
            </div>
            {endpoint && (
              <div className="grid gap-1">
                <span className="text-sm font-medium">{t('storage.field.endpoint')}</span>
                <bdi dir="ltr" className="truncate rounded-lg border bg-muted/60 px-3 py-2 font-mono text-xs text-secondary-foreground" title={endpoint}>
                  {endpoint}
                </bdi>
              </div>
            )}
            <SwitchRow
              id={`${id}-encrypt`}
              label={t('storage.field.encrypt')}
              checked={form.type === 'arvan' || form.encrypt}
              disabled={editing || form.type === 'arvan'}
              hint={form.type === 'arvan' ? t('storage.encrypt.arvan') : undefined}
              onChange={(encrypt) => change(setEncrypt(form, encrypt))}
            />
            <SwitchRow
              id={`${id}-largest`}
              label={t('storage.field.copies')}
              checked={form.type === 'arvan' || form.largest}
              disabled={editing || form.type === 'arvan'}
              hint={form.type === 'arvan' ? t('storage.copies.arvan') : undefined}
              onChange={(largest) => change({ ...form, largest })}
            />
          </section>

          {ftp && (
            <section className="grid gap-4">
              <div className="grid gap-2">
                <span className="text-sm font-medium">{t('storage.field.protocol')}</span>
                <Segmented label={t('storage.field.protocol')} value={(form.settings['protocol'] ?? 'ftps') as FtpProtocol} options={protocols} text={(p) => t(`storage.protocol.${p}`)} onChange={(p) => setSetting('protocol', p)} />
                {problems['settings/protocol'] && <p className="text-sm text-destructive">{problems['settings/protocol']}</p>}
              </div>
              {form.settings['protocol'] !== 'ftp' && (
                <div className="grid gap-2">
                  <span className="text-sm font-medium">{t('storage.field.tls')}</span>
                  <Segmented label={t('storage.field.tls')} value={(form.settings['tls'] ?? 'verify') as FtpTrust} options={ftpTrusts} text={(trust) => t(`storage.tls.${trust}`)} onChange={(trust) => setSetting('tls', trust)} />
                </div>
              )}
              {form.settings['tls'] === 'pin' && form.settings['protocol'] !== 'ftp' && (
                <Field id={`${id}-pin`} label={t('storage.test.pin')} hint={t('storage.pin.where')} error={problems['settings/certSha256']}>
                  {(control) => (
                    <Input
                      {...control}
                      dir={form.settings['certSha256'] ? 'ltr' : undefined}
                      spellCheck={false}
                      className="font-mono text-xs placeholder:font-sans"
                      placeholder={member?.pinned ? t('storage.pin.keep') : undefined}
                      value={form.settings['certSha256'] ?? ''}
                      onChange={(event) => setSetting('certSha256', event.target.value)}
                    />
                  )}
                </Field>
              )}
            </section>
          )}

          <section className="grid gap-4">
            <h3 className="border-b pb-1.5 text-[0.8125rem] font-semibold text-secondary-foreground">{t('storage.keys')}</h3>
            <div className={cn('grid gap-4', !editing && 'sm:grid-cols-2')}>
              {secretFieldsOf(form.type).map((name) => {
                const stored = member?.secrets[name];
                return (
                  <Field key={name} id={`${id}-s-${name}`} label={secretLabel(name, t)} hint={stored?.set ? t('storage.secret.keepHint') : undefined} error={problems[`secrets/${name}`]}>
                    {(control) => (
                      <Input
                        {...control}
                        type="password"
                        autoComplete="new-password"
                        spellCheck={false}
                        dir={form.secrets[name] ? 'ltr' : undefined}
                        placeholder={stored?.fingerprint ? t('storage.secret.stored', { fp: `\u2066${stored.fingerprint}\u2069` }) : undefined}
                        value={form.secrets[name] ?? ''}
                        onChange={(event) => change({ ...form, secrets: { ...form.secrets, [name]: event.target.value } })}
                      />
                    )}
                  </Field>
                );
              })}
            </div>
          </section>

          <details className="group rounded-lg border px-4 py-3 open:pb-4" open={Object.keys(problems).some((field) => field.startsWith('settings/') && field !== 'settings/protocol' && field !== 'settings/certSha256')}>
            <summary className="cursor-pointer text-sm font-medium select-none">{t('storage.advanced')}</summary>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {!ftp && <SwitchRow id={`${id}-path`} label={t('storage.field.pathStyle')} checked={form.pathStyle} onChange={(pathStyle) => change({ ...form, pathStyle })} className="sm:col-span-2" />}
              {advancedFields[form.type].map((field) => (
                <TextField key={field.name} id={`${id}-a-${field.name}`} field={field} value={form.settings[field.name] ?? ''} error={problems[`settings/${field.name}`]} onChange={(value) => setSetting(field.name, value)} />
              ))}
            </div>
          </details>

          {editing && <p className="text-xs leading-relaxed text-muted-foreground">{t('storage.edit.pauses')}</p>}
          <Problem text={notice} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            {editing && (
              <Button type="button" variant="outline" disabled={busy} onClick={() => void save(false)}>
                {t('settings.save')}
              </Button>
            )}
            <Button type={editing ? 'button' : 'submit'} disabled={busy} onClick={editing ? () => void save(true) : undefined}>
              {busy ? t('common.saving') : t(editing ? 'storage.action.saveTest' : 'storage.action.addTest')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function KindChoice({ type, name, checked, onChoose }: { type: StorageType; name: string; checked: boolean; onChoose: () => void }) {
  const { t } = useI18n();
  return (
    <label
      className={cn(
        'flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm font-medium transition-colors has-[:focus-visible]:shadow-[0_0_0_2px_var(--focus-gap),0_0_0_4px_var(--ring)]',
        checked ? 'border-primary-line bg-primary-soft text-primary' : 'bg-card hover:bg-muted/60',
      )}
    >
      <input type="radio" name={name} value={type} checked={checked} onChange={onChoose} className="sr-only" />
      <span aria-hidden="true" className={cn('grid size-4 shrink-0 place-items-center rounded-full border', checked ? 'border-primary' : 'border-input')}>
        {checked && <span className="size-2 rounded-full bg-primary" />}
      </span>
      {t(`storage.preset.${type}`)}
    </label>
  );
}

function TextField({ id, field, value, disabled = false, error, onChange }: { id: string; field: StorageField; value: string; disabled?: boolean; error: string | undefined; onChange: (value: string) => void }) {
  const { t } = useI18n();
  const label: MessageKey = field.label;
  return (
    <Field id={id} label={t(label)} {...(field.optional ? { optional: t('form.optional') } : {})} hint={field.hint ? t(field.hint) : undefined} error={error}>
      {(control) =>
        field.input === 'select' ? (
          <NativeSelect {...control} dir={field.optionLabel ? undefined : 'ltr'} disabled={disabled} value={value} onChange={(event) => onChange(event.target.value)}>
            {(field.options ?? []).map((option) => (
              <option key={option} value={option}>
                {field.optionLabel ? t(field.optionLabel(option)) : option}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <Input
            {...control}
            dir="ltr"
            disabled={disabled}
            inputMode={field.input === 'number' ? 'numeric' : undefined}
            spellCheck={false}
            autoComplete="off"
            className="font-mono"
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        )
      }
    </Field>
  );
}

function SwitchRow({ id, label, checked, disabled = false, hint, onChange, className }: { id: string; label: string; checked: boolean; disabled?: boolean; hint?: string | undefined; onChange: (checked: boolean) => void; className?: string }) {
  return (
    <div className={cn('grid gap-1 rounded-lg border px-4 py-2.5 transition-colors', checked ? 'border-primary-line bg-primary-soft' : 'bg-card', disabled && 'opacity-80', className)}>
      <div className="flex min-h-8 items-center gap-3">
        <label htmlFor={id} className="min-w-0 flex-1 text-sm font-medium">
          {label}
        </label>
        <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
