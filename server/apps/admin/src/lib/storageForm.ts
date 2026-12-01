import {
  STORAGE_LIMITS,
  storageLocationSchemas,
  storageMemberNameSchema,
  storageSecretFields,
  storageSecretSchemas,
  storageSettingsSchemas,
  storageTypeDefaults,
  type AdminStorageCreate,
  type AdminStorageMember,
  type AdminStorageUpdate,
  type StorageType,
} from '@app/shared';
import type { ApiError } from './http';
import type { MessageKey } from '@/i18n/messages';
import { asciiDigits } from './format';

/**
 * The storage member form (the add and edit dialog): its fields per type,
 * the values it starts from, the checks it makes before sending (the shared
 * schemas the server applies, read for the field they point at), and the
 * bodies it sends. Secrets are never filled in: an empty field keeps the
 * stored one on an edit. The location, `encrypt` and `copies` are fixed once
 * a store is added; an edit sends none of them.
 */

export type StorageFieldInput = 'text' | 'number' | 'select';

export interface StorageField {
  name: string;
  label: MessageKey;
  input: StorageFieldInput;
  options?: readonly string[];
  /** Words for an option (none: the option is shown as written, a code). */
  optionLabel?: (option: string) => MessageKey;
  optional?: boolean;
  hint?: MessageKey;
  /** Number bounds as the field takes them (seconds for a timeout). */
  min?: number;
  max?: number;
}

const bucket = (name: 'privateBucket' | 'mediaBucket'): StorageField => ({ name, label: `storage.field.${name}`, input: 'text' });
/** The S3 address the owner types: the provider's own API address (a CDN or a public bucket domain changes signed requests). */
const s3Endpoint: StorageField = { name: 'endpoint', label: 'storage.field.endpoint', input: 'text', hint: 'storage.hint.endpoint' };

/** The fields fixed at creation, per type. */
export const locationFields: Readonly<Record<StorageType, readonly StorageField[]>> = {
  r2: [
    { name: 'accountId', label: 'storage.field.accountId', input: 'text' },
    { name: 'jurisdiction', label: 'storage.field.jurisdiction', input: 'select', options: ['none', 'eu', 'fedramp'], optionLabel: (o) => `storage.jurisdiction.${o}` as MessageKey },
    bucket('privateBucket'),
    bucket('mediaBucket'),
  ],
  arvan: [
    { name: 'region', label: 'storage.field.region', input: 'select', options: ['ir-central1', 'ir-northwest1'] },
    // A tier or region the build does not know; the derived address is shown under it.
    { name: 'endpoint', label: 'storage.field.customEndpoint', input: 'text', optional: true, hint: 'storage.hint.endpoint' },
    bucket('privateBucket'),
    bucket('mediaBucket'),
  ],
  minio: [s3Endpoint, { name: 'region', label: 'storage.field.region', input: 'text', optional: true }, bucket('privateBucket'), bucket('mediaBucket')],
  generic: [s3Endpoint, { name: 'region', label: 'storage.field.region', input: 'text', optional: true }, bucket('privateBucket'), bucket('mediaBucket')],
  ftp: [
    { name: 'host', label: 'storage.field.host', input: 'text' },
    { name: 'port', label: 'storage.field.port', input: 'number', min: 1, max: 65_535 },
    { name: 'folder', label: 'storage.field.folder', input: 'text', hint: 'storage.folder.hint' },
  ],
};

const seconds = (limits: { min: number; max: number }) => ({ min: limits.min / 1000, max: limits.max / 1000 });

const s3Advanced: readonly StorageField[] = [
  { name: 'maxRps', label: 'storage.field.maxRps', input: 'number', ...STORAGE_LIMITS.maxRps },
  { name: 'concurrency', label: 'storage.field.concurrency', input: 'number', ...STORAGE_LIMITS.s3Concurrency },
  { name: 'timeoutMs', label: 'storage.field.timeout', input: 'number', ...seconds(STORAGE_LIMITS.timeoutMs) },
];

/** The settings under "Advanced", per type (the switches and FTP's protocol and trust are drawn on their own). */
export const advancedFields: Readonly<Record<StorageType, readonly StorageField[]>> = {
  r2: s3Advanced,
  arvan: [...s3Advanced, { name: 'signingRegion', label: 'storage.field.signingRegion', input: 'text', optional: true }],
  minio: s3Advanced,
  generic: s3Advanced,
  ftp: [
    { name: 'concurrency', label: 'storage.field.concurrency', input: 'number', ...STORAGE_LIMITS.ftpConcurrency },
    { name: 'maxCps', label: 'storage.field.maxCps', input: 'number', ...STORAGE_LIMITS.ftpMaxCps },
    { name: 'listCap', label: 'storage.field.listCap', input: 'number', ...STORAGE_LIMITS.listCap },
    { name: 'timeoutMs', label: 'storage.field.timeout', input: 'number', ...seconds(STORAGE_LIMITS.timeoutMs) },
  ],
};

export const ftpProtocols = ['ftps', 'ftps_implicit', 'ftp'] as const;
export type FtpProtocol = (typeof ftpProtocols)[number];
export const ftpTrusts = ['verify', 'pin'] as const;
export type FtpTrust = (typeof ftpTrusts)[number];

/** The kinds the add dialog offers, in its order. */
export const storageTypeChoices: readonly StorageType[] = ['r2', 'arvan', 'minio', 'generic', 'ftp'];

export interface StorageForm {
  type: StorageType;
  name: string;
  /** Location fields as typed (numbers as text). */
  location: Record<string, string>;
  encrypt: boolean;
  largest: boolean;
  /** Settings as typed (numbers as text, a timeout in seconds); `pathStyle` a switch. */
  settings: Record<string, string>;
  pathStyle: boolean;
  /** Secret fields typed now (never filled from the server). */
  secrets: Record<string, string>;
}

/** A new store's form: the type's defaults. */
export function emptyStorageForm(type: StorageType, name = ''): StorageForm {
  const d = storageTypeDefaults[type];
  const location: Record<string, string> = {
    r2: { accountId: '', jurisdiction: 'none', privateBucket: '', mediaBucket: '' },
    arvan: { region: 'ir-central1', endpoint: '', privateBucket: '', mediaBucket: '' },
    minio: { endpoint: '', region: '', privateBucket: '', mediaBucket: '' },
    generic: { endpoint: '', region: '', privateBucket: '', mediaBucket: '' },
    ftp: { host: '', port: '21', folder: '' },
  }[type];
  const settings: Record<string, string> =
    type === 'ftp'
      ? { protocol: 'ftps', tls: 'verify', certSha256: '', concurrency: String(d.concurrency), maxCps: String(d.maxRps), listCap: '9000', timeoutMs: String(d.timeoutMs / 1000) }
      : { maxRps: String(d.maxRps), concurrency: String(d.concurrency), timeoutMs: String(d.timeoutMs / 1000), ...(type === 'arvan' ? { signingRegion: '' } : {}) };
  return { type, name, location, encrypt: d.encrypt, largest: type === 'ftp' || d.encrypt, settings, pathStyle: true, secrets: {} };
}

/** An existing store's form: what it holds now; secrets and a pinned fingerprint left empty. */
export function storageFormOf(member: AdminStorageMember): StorageForm {
  const base = emptyStorageForm(member.type, member.name);
  const location: Record<string, string> = { ...base.location };
  for (const field of locationFields[member.type]) {
    const value = (member.location as Record<string, unknown> | null)?.[field.name];
    if (typeof value === 'string' || typeof value === 'number') location[field.name] = String(value);
  }
  const settings: Record<string, string> = { ...base.settings };
  for (const [key, value] of Object.entries(member.settings)) {
    if (key === 'pathStyle' || key === 'certSha256') continue;
    if (key === 'timeoutMs' && typeof value === 'number') settings[key] = String(value / 1000);
    else if (typeof value === 'string' || typeof value === 'number') settings[key] = String(value);
    else if (value === null && key in settings) settings[key] = '';
  }
  settings['certSha256'] = '';
  return {
    ...base,
    location,
    encrypt: member.encrypt,
    largest: member.copies === 'largest',
    settings,
    pathStyle: member.settings['pathStyle'] !== false,
  };
}

/** A new type picked in the add dialog: that type's defaults, the name kept. */
export function switchType(form: StorageForm, type: StorageType): StorageForm {
  return type === form.type ? form : emptyStorageForm(type, form.name);
}

/** Encrypting turns "largest size only" on (a backup keeps the largest; the others are made from it). */
export function setEncrypt(form: StorageForm, encrypt: boolean): StorageForm {
  return { ...form, encrypt, largest: form.type === 'ftp' ? form.largest : encrypt };
}

const number = (text: string | undefined): number => {
  const clean = asciiDigits((text ?? '').trim()).replace(/[٫.]/g, '.');
  return clean === '' ? Number.NaN : Number(clean);
};

/** The derived endpoint shown read-only for the presets that make one (null: the owner types it). */
export function derivedEndpoint(form: Pick<StorageForm, 'type' | 'location'>): string | null {
  if (form.type === 'r2') {
    const id = form.location['accountId']?.trim().toLowerCase() ?? '';
    const jurisdiction = form.location['jurisdiction'];
    return `https://${id || '…'}${jurisdiction && jurisdiction !== 'none' ? `.${jurisdiction}` : ''}.r2.cloudflarestorage.com`;
  }
  if (form.type === 'arvan') return form.location['endpoint']?.trim() || `https://s3.${form.location['region'] ?? 'ir-central1'}.arvanstorage.ir`;
  return null;
}

/** The location as the server takes it, per type (`encrypt` and `copies` with it). */
export function locationValue(form: StorageForm): Record<string, unknown> {
  const l = form.location;
  const text = (name: string) => (l[name] ?? '').trim();
  // ArvanCloud keeps encrypted copies of the largest size only.
  const copies = form.largest || form.type === 'arvan' ? 'largest' : 'all';
  const buckets = { privateBucket: text('privateBucket'), mediaBucket: text('mediaBucket') };
  switch (form.type) {
    case 'r2':
      return { accountId: text('accountId').toLowerCase(), jurisdiction: l['jurisdiction'] ?? 'none', ...buckets, encrypt: form.encrypt, copies };
    case 'arvan':
      return { region: l['region'] ?? 'ir-central1', endpoint: text('endpoint') || null, ...buckets, encrypt: true, copies };
    case 'minio':
    case 'generic':
      return { endpoint: text('endpoint'), ...(text('region') ? { region: text('region') } : {}), ...buckets, encrypt: form.encrypt, copies };
    case 'ftp':
      return { host: text('host'), port: number(l['port']), folder: text('folder'), encrypt: form.encrypt, copies };
  }
}

/** The settings as the server takes them; a pinned fingerprint only when one is pasted (an edit keeps the stored one). */
export function settingsValue(form: StorageForm): Record<string, unknown> {
  const s = form.settings;
  const timeoutMs = Math.round(number(s['timeoutMs']) * 1000);
  if (form.type === 'ftp') {
    const pasted = (s['certSha256'] ?? '').trim();
    return {
      protocol: s['protocol'] ?? 'ftps',
      tls: s['tls'] ?? 'verify',
      certSha256: s['tls'] === 'pin' && pasted ? pasted : null,
      concurrency: number(s['concurrency']),
      maxCps: number(s['maxCps']),
      listCap: number(s['listCap']),
      timeoutMs,
    };
  }
  return {
    pathStyle: form.pathStyle,
    maxRps: number(s['maxRps']),
    concurrency: number(s['concurrency']),
    timeoutMs,
    ...(form.type === 'arvan' ? { signingRegion: (s['signingRegion'] ?? '').trim() || null } : {}),
  };
}

/** The secret fields of a type, in their order. */
export function secretFieldsOf(type: StorageType): readonly string[] {
  return storageSecretFields[type === 'ftp' ? 'ftp' : 's3'];
}

/** Secrets typed now (an empty field is left out). */
function typedSecrets(form: StorageForm): Record<string, string> {
  return Object.fromEntries(secretFieldsOf(form.type).flatMap((name) => (form.secrets[name] ? [[name, form.secrets[name]]] : [])));
}

export function createBody(form: StorageForm): AdminStorageCreate {
  return { type: form.type, name: form.name.trim(), location: locationValue(form), settings: settingsValue(form), secrets: typedSecrets(form) };
}

export function updateBody(member: AdminStorageMember, form: StorageForm): AdminStorageUpdate {
  const secrets = typedSecrets(form);
  return { baseVersion: member.version, name: form.name.trim(), settings: settingsValue(form), ...(Object.keys(secrets).length > 0 ? { secrets } : {}) };
}

/** A field's problem: its words and the values they name. */
export interface StorageProblem {
  key: MessageKey;
  values?: Record<string, number | string>;
}

/** The words for a location field the shared schema refused. */
function locationProblem(field: string, form: StorageForm, insecure: boolean): StorageProblem {
  if (field === 'privateBucket' || field === 'mediaBucket') {
    const l = form.location;
    return field === 'mediaBucket' && l['mediaBucket']?.trim() && l['mediaBucket'].trim() === l['privateBucket']?.trim() ? { key: 'storage.form.bucketsDiffer' } : { key: 'storage.form.bucket' };
  }
  switch (field) {
    case 'accountId':
      return { key: 'storage.form.accountId' };
    case 'endpoint':
      return { key: insecure ? 'storage.form.url' : 'storage.form.https' };
    case 'region':
      return { key: 'storage.form.region' };
    case 'host':
      return { key: 'storage.form.host' };
    case 'port':
      return { key: 'storage.form.number', values: { min: 1, max: 65_535 } };
    case 'folder':
      return { key: 'storage.error.folder_invalid' };
    default:
      return { key: 'field.issue.invalid' };
  }
}

/**
 * The form's problems before anything is sent, by field (`name`,
 * `location/<f>`, `settings/<f>`, `secrets/<f>`), from the shared schemas
 * the server applies: an add checks everything, an edit the name, the
 * settings and the secrets typed. `pinned`: the store holds a pinned
 * certificate already (an edit may leave the fingerprint empty).
 */
export function storageFormProblems(form: StorageForm, mode: 'create' | 'edit', options: { insecure: boolean; pinned?: boolean }): Record<string, StorageProblem> {
  const out: Record<string, StorageProblem> = {};
  if (!storageMemberNameSchema.safeParse(form.name).success) out['name'] = { key: form.name.trim() ? 'storage.form.name' : 'form.required', values: { max: STORAGE_LIMITS.nameMax } };
  if (mode === 'create') {
    const parsed = storageLocationSchemas[form.type].safeParse(locationValue(form));
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = String(issue.path[0] ?? '');
        const value = form.location[field]?.trim() ?? '';
        if (field && !out[`location/${field}`]) out[`location/${field}`] = value === '' && !locationFields[form.type].find((f) => f.name === field)?.optional ? { key: 'form.required' } : locationProblem(field, form, options.insecure);
      }
    }
    // An http endpoint is refused unless the deployment allows unencrypted transport (the server says so too).
    const endpoint = form.location['endpoint']?.trim() ?? '';
    if (!out['location/endpoint'] && !options.insecure && /^http:/i.test(endpoint)) out['location/endpoint'] = { key: 'storage.form.https' };
  }
  const settings = storageSettingsSchemas[form.type].safeParse(settingsValue(form));
  if (!settings.success) {
    for (const issue of settings.error.issues) {
      const field = String(issue.path[0] ?? '');
      // An edit keeps the stored pin when no new fingerprint is pasted.
      if (field === 'certSha256' && mode === 'edit' && options.pinned && !(form.settings['certSha256'] ?? '').trim()) continue;
      if (!field || out[`settings/${field}`]) continue;
      const def = advancedFields[form.type].find((f) => f.name === field);
      out[`settings/${field}`] =
        field === 'certSha256'
          ? { key: (form.settings['certSha256'] ?? '').trim() ? 'storage.form.fingerprint' : 'form.required' }
          : def?.input === 'number'
            ? { key: 'storage.form.number', values: { min: def.min ?? 0, max: def.max ?? 0 } }
            : field === 'signingRegion'
              ? { key: 'storage.form.region' }
              : { key: 'field.issue.invalid' };
    }
  }
  if (form.type === 'ftp' && form.settings['protocol'] === 'ftp' && !options.insecure) out['settings/protocol'] = { key: 'storage.error.insecure_transport' };
  const schema = storageSecretSchemas[form.type].shape as Record<string, { safeParse: (value: unknown) => { success: boolean } }>;
  for (const name of secretFieldsOf(form.type)) {
    const typed = form.secrets[name] ?? '';
    if (typed === '') {
      // An S3 key pair is a key; an FTP user name and password are plain required fields.
      if (mode === 'create') out[`secrets/${name}`] = { key: form.type === 'ftp' ? 'form.required' : 'providers.error.secretRequired' };
    } else if (!schema[name]?.safeParse(typed).success) out[`secrets/${name}`] = { key: form.type === 'ftp' ? 'form.controlChars' : 'storage.form.secret' };
  }
  return out;
}

/** The server's field problems by the form's field names (`/location/host` → `location/host`); a whole-body problem under ''. */
export function storageServerProblems(issues: ApiError['errors']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) out[issue.pointer.replace(/^\//, '')] = issue.code;
  return out;
}

/** Whether a form changed keys or settings (an edit then leaves the store "Needs a Test"). */
export function changesKeysOrSettings(member: AdminStorageMember, form: StorageForm): boolean {
  if (Object.keys(typedSecrets(form)).length > 0) return true;
  const before = settingsValue(storageFormOf(member));
  const after = settingsValue(form);
  // A pasted fingerprint is a change; an empty one keeps the stored pin.
  if (after['certSha256'] !== null && after['certSha256'] !== undefined) return true;
  return Object.keys(after).some((key) => key !== 'certSha256' && after[key] !== before[key]);
}

// ─── The turn-on estimate (V35) ────────────────────────────────────────────

/** FTP's rate counts commands: about this many per copied file (temporary write, size, rename, size, data connection). */
export const FTP_COMMANDS_PER_FILE = 7;

export interface CopyRange {
  /** Seconds at the store's concurrency: fastest and slowest per-object time the Test measured. */
  now: [number, number];
  /** The same at the type's most transfers at once. */
  max: [number, number];
  concurrency: number;
  maxConcurrency: number;
  objects: number;
}

/**
 * How long the first copy may take: the objects to copy (the primary's
 * photos, every size or the largest) divided by what the store can take, the
 * lower of its rate and its transfers at once over the time one object
 * takes. The Test's `write` step is the fast end, `write` + `read` the slow
 * one (a copy also reads the source). Null without a measured write.
 */
export function firstCopyRange(member: AdminStorageMember, photoEstimate: number): CopyRange | null {
  const write = member.lastTest?.steps.find((s) => s.step === 'write' && s.ok)?.ms;
  if (write === undefined) return null;
  const read = member.lastTest?.steps.find((s) => s.step === 'read' && s.ok)?.ms ?? 0;
  const objects = Math.max(0, Math.round(photoEstimate)) * (member.copies === 'all' ? 3 : 1);
  const ftp = member.kind === 'ftp';
  const rateSetting = Number(member.settings[ftp ? 'maxCps' : 'maxRps']);
  const rate = Number.isFinite(rateSetting) && rateSetting > 0 ? (ftp ? rateSetting / FTP_COMMANDS_PER_FILE : rateSetting) : Number.POSITIVE_INFINITY;
  const concurrencySetting = Number(member.settings['concurrency']);
  const concurrency = Number.isFinite(concurrencySetting) && concurrencySetting > 0 ? concurrencySetting : storageTypeDefaults[member.type].concurrency;
  const maxConcurrency = ftp ? STORAGE_LIMITS.ftpConcurrency.max : STORAGE_LIMITS.s3Concurrency.max;
  const span = (permits: number, ms: number) => objects / Math.min(rate, permits / Math.max(0.001, ms / 1000));
  return {
    now: [span(concurrency, write), span(concurrency, write + read)],
    max: [span(maxConcurrency, write), span(maxConcurrency, write + read)],
    concurrency,
    maxConcurrency,
    objects,
  };
}
