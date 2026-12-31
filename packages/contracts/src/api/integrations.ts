// Spec 0050 PR B: an institution's payment connections (Q9 to Q14) and how its messages are signed (Q15, Q16). A secret
// goes in and never comes out: a connection's view says which are set, when and by whom, and nothing about their value.
import { z } from 'zod';
import { CONNECTION_VALUE_MAX, PAYMENT_PROVIDERS } from '../integrations.js';
import { EMAIL_NAMES, ReplyAddress, SmsSenderId } from '../messaging.js';
import { ContactConfirmBody } from './identity.js';
import { defineOperations, type PathParam } from './operation.js';

const Uuid = z.string().meta({ format: 'uuid' });
const Instant = z.string().meta({ format: 'date-time' });
const PersonRef = z.object({ id: Uuid, displayName: z.string() }).strict();

const provider: PathParam = {
  schema: z.enum(PAYMENT_PROVIDERS),
  description: 'A payment provider UniVarse knows. Any other value is 404.',
  invalid: { status: 404, code: 'resource.not_found' },
};

/** Generous, so the provider's own check answers in words; a bound all the same. */
const values = z.record(z.string().max(40), z.string().max(CONNECTION_VALUE_MAX * 2));
export const ConnectionWriteBody = z
  .object({ publicValues: values, secrets: values })
  .strict()
  .meta({ description: 'The provider’s fields by key. A secret left out keeps its value. What each provider needs is a runtime rule: otherwise 422 integration.invalid_value, with a message for each field.' });

export const ConnectionView = z
  .object({
    provider: z.enum(PAYMENT_PROVIDERS),
    connected: z.boolean(),
    /** Q10: test only, until the provider's adapter ships. */
    mode: z.literal('TEST'),
    publicValues: z.record(z.string(), z.string()),
    /** Only the secrets that are set. Never a value, or any part of one (Q11). */
    secrets: z.array(z.object({ field: z.string(), setAt: Instant, setBy: PersonRef.nullable() }).strict()),
    version: z.number().int().min(0),
    updatedAt: Instant.nullable(),
    updatedBy: PersonRef.nullable(),
  })
  .strict();
export const ConnectionList = z.object({ data: z.array(ConnectionView), canManage: z.boolean() }).strict();

export const IntegrationsOps = defineOperations({
  listConnections: {
    operationId: 'listConnections',
    summary: 'Every payment provider, whether it’s connected, and which of its secrets are set',
    tag: 'integrations',
    success: 200,
    response: ConnectionList,
  },
  putConnection: {
    operationId: 'putConnection',
    summary: 'Connect a provider with test keys, or change them (If-Match required)',
    tag: 'integrations',
    params: { provider },
    body: ConnectionWriteBody,
    success: 200,
    response: ConnectionView,
    etag: true,
    ifMatch: true,
    errors: { 422: ['integration.invalid_value'] },
  },
  removeConnection: {
    operationId: 'removeConnection',
    summary: 'Remove a connection and erase its secrets (If-Match required)',
    tag: 'integrations',
    params: { provider },
    success: 200,
    response: ConnectionView,
    etag: true,
    ifMatch: true,
  },
});

/** B9: each part on its own; one left out stays as it is. `null` withdraws the sender ID or removes the reply address. */
export const MessagingIdentityBody = z
  .object({ senderId: SmsSenderId.nullable().optional(), emailName: z.enum(EMAIL_NAMES).optional(), replyTo: ReplyAddress.nullable().optional() })
  .strict();

export const MessagingIdentityView = z
  .object({
    sms: z.object({ senderId: z.string(), status: z.enum(['REQUESTED']), requestedAt: Instant }).strict().nullable(),
    /** Null until the institution chooses: its email says UniVarse (B13). */
    emailName: z.enum(EMAIL_NAMES).nullable(),
    names: z.object({ SHORT: z.string(), LEGAL: z.string() }).strict(),
    replyTo: z.object({ address: z.string(), confirmedAt: Instant }).strict().nullable(),
    /** Waiting for its code: never used until it's confirmed. */
    pendingReplyTo: z.object({ address: z.string(), expiresAt: Instant }).strict().nullable(),
    version: z.number().int().min(0),
    canManage: z.boolean(),
  })
  .strict();

export const MessagingOps = defineOperations({
  getMessagingIdentity: {
    operationId: 'getMessagingIdentity',
    summary: 'The SMS sender ID, the name on email, and where replies go',
    tag: 'integrations',
    success: 200,
    response: MessagingIdentityView,
    etag: true,
  },
  putMessagingIdentity: {
    operationId: 'putMessagingIdentity',
    summary: 'Change any of them (If-Match required); a new reply address is emailed a code',
    tag: 'integrations',
    body: MessagingIdentityBody,
    success: 200,
    response: MessagingIdentityView,
    etag: true,
    ifMatch: true,
    errors: { 429: ['messaging.too_many_codes'] },
    rateLimit: 'reply-to: 5 codes/hour per institution',
  },
  confirmReplyTo: {
    operationId: 'confirmReplyTo',
    summary: 'Confirm the new reply address with the code sent to it',
    tag: 'integrations',
    body: ContactConfirmBody,
    success: 200,
    response: MessagingIdentityView,
    etag: true,
    errors: { 400: ['messaging.code_invalid'] },
  },
});
