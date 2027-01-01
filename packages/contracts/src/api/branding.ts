// Spec 0050 PR C: the institution's own colour and logo (Q17), its letterhead (Q18), and the setup checklist (Q22).
import { z } from 'zod';
import { BrandColour, LETTERHEAD_PARTS, LetterheadContents, LogoBase64 } from '../branding.js';
import { defineOperations, type PathParam } from './operation.js';

const Uuid = z.string().meta({ format: 'uuid' });
const Instant = z.string().meta({ format: 'date-time' });
const PersonRef = z.object({ id: Uuid, displayName: z.string() }).strict();
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);

export const BrandingView = z.object({ primaryColor: z.string().nullable(), textColor: z.string().nullable(), logoSha256: z.string().nullable() }).strict();

export const BrandingOps = defineOperations({
  putColour: {
    operationId: 'putBrandColour',
    summary: 'Set the institution’s colour, or null for UniVarse’s own',
    tag: 'branding',
    body: z.object({ primaryColor: BrandColour.nullable() }).strict(),
    success: 200,
    response: BrandingView,
    errors: { 422: ['tenant.color_contrast'] },
  },
  putLogo: {
    operationId: 'putBrandLogo',
    summary: 'Set the institution’s logo: a PNG or WebP of at most 256 KB and 1024 × 1024',
    tag: 'branding',
    body: z.object({ base64: LogoBase64 }).strict(),
    success: 200,
    response: BrandingView,
    errors: { 422: ['tenant.logo_refused'] },
  },
  removeLogo: {
    operationId: 'removeBrandLogo',
    summary: 'Remove the institution’s logo',
    tag: 'branding',
    success: 200,
    response: BrandingView,
  },
});

/** Everything a letterhead shows. A published version keeps all of it (C5). */
export const LetterheadSheetView = z
  .object({
    name: z.string(),
    motto: z.string().nullable(),
    address: z.array(z.string()),
    phones: z.array(z.string()),
    email: z.string().nullable(),
    website: z.string().nullable(),
    colour: z.string().nullable(),
    logoSha256: z.string().nullable(),
    template: z.number().int().positive(),
  })
  .strict();

export const LetterheadView = z
  .object({
    /** What publishing now would make: the draft's words, or the latest version's, with today's name, colour and logo. */
    preview: LetterheadSheetView,
    /** C6: of the preview. Publishing sends it back. */
    fingerprint: z.string(),
    draft: z.object({ savedAt: Instant, savedBy: PersonRef.nullable() }).strict().nullable(),
    /** C8: how the preview differs from the latest published version. Empty when it doesn't, or when there's none. */
    changed: z.array(z.enum(LETTERHEAD_PARTS)),
    /** The latest 20, newest first. Numbers run from 1 with no gaps, so the first one's number is how many there are. */
    versions: z.array(z.object({ number: z.number().int().positive(), publishedAt: Instant, publishedBy: PersonRef.nullable(), sheet: LetterheadSheetView }).strict()),
    version: z.number().int().min(0),
    canManage: z.boolean(),
  })
  .strict();

const versionNumber: PathParam = {
  schema: z.number().int().positive(),
  description: 'A published letterhead version’s number.',
  invalid: { status: 404, code: 'resource.not_found' },
};

export const LetterheadOps = defineOperations({
  getLetterhead: {
    operationId: 'getLetterhead',
    summary: 'The letterhead: what publishing now would make, and the published versions',
    tag: 'branding',
    success: 200,
    response: LetterheadView,
    etag: true,
  },
  putLetterheadDraft: {
    operationId: 'putLetterheadDraft',
    summary: 'Save the draft’s wording (If-Match required)',
    tag: 'branding',
    body: LetterheadContents,
    success: 200,
    response: LetterheadView,
    etag: true,
    ifMatch: true,
  },
  publishLetterhead: {
    operationId: 'publishLetterhead',
    summary: 'Publish the preview as a new version that never changes (If-Match required)',
    tag: 'branding',
    body: z.object({ fingerprint: Sha256 }).strict(),
    success: 200,
    response: LetterheadView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['letterhead.unchanged'], 422: ['letterhead.incomplete'] },
  },
  letterheadLogo: {
    operationId: 'letterheadLogo',
    summary: 'A published version’s own copy of the logo (binary); 304 on a matching ETag',
    tag: 'branding',
    params: { number: versionNumber },
    success: 200,
    binary: ['image/png', 'image/webp'],
    image: true,
  },
});

export const SetupView = z
  .object({
    /** In the order to do them. Items of a product that's switched off are left out. */
    data: z.array(
      z
        .object({
          item: z.enum(['structure', 'staff', 'heads', 'programmes', 'curricula', 'session', 'windows', 'colour', 'logo', 'letterhead', 'reply_to']),
          /** UNKNOWN: the check couldn't run (C12). It never counts as done. */
          state: z.enum(['DONE', 'TO_DO', 'UNKNOWN']),
          have: z.number().int().min(0).nullable(),
          need: z.number().int().min(0).nullable(),
        })
        .strict(),
    ),
    complete: z.boolean(),
  })
  .strict();

export const SetupOps = defineOperations({
  getSetup: {
    operationId: 'getSetup',
    summary: 'What’s left to set up, computed from what the institution has',
    tag: 'settings',
    success: 200,
    response: SetupView,
  },
});
