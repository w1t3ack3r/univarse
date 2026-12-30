// Spec 0011 OA4: success bodies as they are SERIALIZED (ids and timestamps are strings on the wire).
// Strict: a renamed or extra field fails conformance (OA10/OA11). Written from recorded real traffic.
import { z } from 'zod';
import { PERMISSIONS } from '../permissions.js';
import { PRODUCTS } from '../products.js';
import { SETTING_KEYS, SettingKind, SETTINGS, type SettingKey } from '../settings.js';
import { paged } from './pagination.js';

const Uuid = z.string().meta({ format: 'uuid' });
const Instant = z.string().meta({ format: 'date-time' });

/** Spec 0032: the change a user has waiting. */
export const ContactPending = z.object({ address: z.string().nullable(), pending: z.object({ address: z.string(), expiresAt: z.iso.datetime() }).strict().nullable() }).strict();

export const MessageResponse = z.object({ message: z.string() }).strict();

export const UserSummary = z.object({ id: Uuid, username: z.string(), displayName: z.string() }).strict();

/** Either a second factor is needed (challenge cookie set), or the user is signed in (session set). */
export const LoginResponse = z.union([
  z.object({ mfaRequired: z.literal(true) }).strict(),
  z.object({ user: UserSummary, mfaEnrolmentRequired: z.literal(true).optional() }).strict(),
]);
export const StepUpResponse = z.object({ stepUp: z.literal(true) }).strict();
export const MeResponse = z
  .object({
    id: Uuid,
    username: z.string(),
    displayName: z.string(),
    mfa: z.boolean(),
    restricted: z.boolean(),
    /** Held institution-wide (spec 0018 PS1): what institution-level controls follow. */
    permissions: z.array(z.enum(Object.keys(PERMISSIONS) as [string, ...string[]])),
    /** Spec 0044 Q14: held on some unit only. For showing a page whose routes are scoped; nothing institution-wide. */
    unitPermissions: z.array(z.enum(Object.keys(PERMISSIONS) as [string, ...string[]])),
    /** Spec 0047 PR D1: held on some programme only (a Programme Coordinator). For showing Programmes; nothing else. */
    programmePermissions: z.array(z.enum(Object.keys(PERMISSIONS) as [string, ...string[]])),
  })
  .strict();

export const MfaVerifyResponse = z.object({ user: UserSummary }).strict();
export const TotpDisabledResponse = z.object({ mfa: z.literal(false), mfaEnrolmentRequired: z.literal(true).optional() }).strict();
export const RecoveryCodesResponse = z.object({ recoveryCodes: z.array(z.string()) }).strict();
export const TotpEnrolmentResponse = z.object({ secret: z.string(), otpauthUri: z.string() }).strict();

export const UserRow = z
  .object({
    id: Uuid,
    username: z.string(),
    displayName: z.string(),
    status: z.enum(['PENDING_ACTIVATION', 'ACTIVE', 'LOCKED', 'DISABLED']),
    lastLoginAt: Instant.nullable(),
  })
  .strict();
/** Spec 0021: paged by username (then id). */
export const UserList = paged(UserRow);

export const ActiveProducts = z.object({ data: z.array(z.enum(PRODUCTS)) }).strict();
export const ProductStateResponse = z.object({ product: z.enum(PRODUCTS), entitled: z.boolean(), enabled: z.boolean(), active: z.boolean() }).strict();
export const ProductOverview = z.object({ data: z.array(ProductStateResponse) }).strict();

const kindOf = (key: SettingKey) => {
  const kind = SettingKind.options.find((o) => o.shape.type.value === SETTINGS[key].kind.type);
  if (!kind) throw new Error(`No kind for ${key}`);
  return kind;
};

/**
 * One variant per registry key: `key` is a literal, and `value`/`default` are THAT key's schema, so the
 * key → value relationship is exact in responses (the key is in the body here, unlike requests).
 */
const settingView = (key: SettingKey) =>
  z
    .object({
      key: z.literal(key),
      label: z.string(),
      // Spec 0050 Q3: how the generic form shows it; the kind is this key's own.
      group: z.literal(SETTINGS[key].group),
      help: z.string(),
      kind: kindOf(key),
      value: SETTINGS[key].schema,
      default: SETTINGS[key].schema,
      source: z.enum(['default', 'tenant']),
      version: z.number().int().min(0),
      updatedAt: Instant.nullable(),
      updatedBy: z.object({ id: Uuid, displayName: z.string() }).strict().nullable(),
      canManage: z.boolean(),
    })
    .strict();
export const SettingViewResponse = z.union(SETTING_KEYS.map(settingView) as unknown as [z.ZodType, z.ZodType, ...z.ZodType[]]);
export const SettingList = z.object({ data: z.array(SettingViewResponse) }).strict();

/** Spec 0050 Q7, A12: the limit UniVarse sets for the institution, and what its documents take up (waiting ones included). */
export const StorageUse = z.object({ limitBytes: z.number().int().min(0), usedBytes: z.number().int().min(0) }).strict();

export const FILE_DOWNLOAD_TYPES = ['application/pdf', 'image/png', 'image/jpeg'] as const;
export const FileViewResponse = z
  .object({
    id: Uuid,
    name: z.string(),
    sizeBytes: z.number().int().min(1),
    state: z.enum(['PENDING_UPLOAD', 'UPLOADED', 'SCANNING', 'CLEAN', 'INFECTED', 'REJECTED', 'SCAN_FAILED']),
    type: z.enum(FILE_DOWNLOAD_TYPES).nullable(),
    rejectionReason: z.string().nullable(),
    createdAt: Instant,
    scannedAt: Instant.nullable(),
  })
  .strict();
export const FileList = z.object({ data: z.array(FileViewResponse) }).strict();
/** Spec 0038 Q7, Q8: one of the institution's exports. Its counts are the manifest's; its content is never in the API. */
export const DataExportView = z
  .object({
    id: Uuid,
    state: z.enum(['REQUESTED', 'BUILDING', 'READY', 'FAILED', 'EXPIRED']),
    requestedAt: Instant,
    requestedBy: z.object({ id: Uuid, displayName: z.string() }).strict().nullable(),
    readyAt: Instant.nullable(),
    expiresAt: Instant.nullable(),
    /** The archive's size; a JSON number (an export is far below 2^53 bytes). */
    sizeBytes: z.number().int().min(0).nullable(),
    tables: z.number().int().min(0).nullable(),
    rows: z.number().int().min(0).nullable(),
    files: z.number().int().min(0).nullable(),
    /** The archive's SHA-256, hex, to check a download against. */
    sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
    downloadable: z.boolean(),
  })
  .strict();
export const DataExportList = z
  .object({
    data: z.array(DataExportView),
    /** Q-B5: when the next request is allowed, or null if now (or one is in progress). */
    nextAllowedAt: Instant.nullable(),
  })
  .strict();
/** Q-B4: the passphrase, in this answer only. It is never shown again. */
export const DataExportRequested = z.object({ export: DataExportView, passphrase: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{5}(?:-[0-9A-HJKMNP-TV-Z]{5}){5}$/) }).strict();
export const EXPORT_DOWNLOAD_TYPES = ['application/zip'] as const;
/** The presigned POST goes to storage, not to the API (spec 0010 D1); its fields are opaque strings. */
export const UploadSlotResponse = z
  .object({
    file: FileViewResponse,
    upload: z.object({ url: z.string(), fields: z.record(z.string(), z.string()) }).strict(),
    expiresAt: Instant,
  })
  .strict();

export const PublicProfileResponse = z
  .object({
    /** Spec 0033 Q11: the institution's colour and the text colour that reads on it, or null; the logo's hash, or null. */
    branding: z.object({ primaryColor: z.string().nullable(), textColor: z.string().nullable(), logoSha256: z.string().nullable() }).strict(),
    slug: z.string(), shortName: z.string(), legalName: z.string(), type: z.enum(['UNIVERSITY', 'POLYTECHNIC', 'COLLEGE_OF_EDUCATION']),
    /** Spec 0038 Q3: when an offboarding institution's account closes, or null. */
    closesAt: z.string().meta({ format: 'date-time' }).nullable() })
  .strict();

/**
 * Spec 0037 Q10 (T34): a notice's banner at this institution. Plain text: clients render `title` and `body` as text,
 * never as markup, and show links as text. `startsAt` and `endsAt` are a maintenance window's; null otherwise.
 */
export const NoticeBanner = z
  .object({
    id: z.string().meta({ format: 'uuid' }),
    kind: z.enum(['ANNOUNCEMENT', 'MAINTENANCE', 'RELEASE_NOTE']),
    title: z.string(),
    body: z.string(),
    startsAt: z.string().meta({ format: 'date-time' }).nullable(),
    endsAt: z.string().meta({ format: 'date-time' }).nullable(),
    publishedAt: z.string().meta({ format: 'date-time' }),
  })
  .strict();
export const NoticeBannerList = z.object({ data: z.array(NoticeBanner) }).strict();

/**
 * Spec 0037 Q14: an incident affecting this institution, open or resolved in the last day, with its latest public
 * update. Plain text, rendered as text. Never an internal note: the API can't read one.
 */
export const IncidentBanner = z
  .object({
    id: z.string().meta({ format: 'uuid' }),
    title: z.string(),
    status: z.enum(['INVESTIGATING', 'IDENTIFIED', 'MONITORING', 'RESOLVED']),
    startedAt: z.string().meta({ format: 'date-time' }),
    resolvedAt: z.string().meta({ format: 'date-time' }).nullable(),
    latest: z.object({ text: z.string(), at: z.string().meta({ format: 'date-time' }) }).strict(),
  })
  .strict();
export const IncidentBannerList = z.object({ data: z.array(IncidentBanner) }).strict();

export const LiveResponse = z.object({ status: z.literal('ok') }).strict();
export const ReadyResponse = z.object({ status: z.literal('ready') }).strict();
