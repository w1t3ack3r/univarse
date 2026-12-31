// Spec 0050 Q9: the payment providers an institution can connect, each a typed description: what it needs, which parts
// are secret, what their format can prove, and how its webhook proves itself (ADR-043). The API checks with it and the
// form is drawn from it. An adapter that takes payments is Phase 3's.

export const PAYMENT_PROVIDERS = ['paystack', 'remita', 'flutterwave', 'credo'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];
export const isPaymentProvider = (p: string): p is PaymentProvider => (PAYMENT_PROVIDERS as readonly string[]).includes(p);

export interface ProviderField {
  readonly key: string;
  readonly label: string;
  /** Where to find it, or what it's for. */
  readonly help: string;
  /** Write-only: encrypted, and never returned in any part (Q11). */
  readonly secret: boolean;
  readonly required: boolean;
  /** The format, as far as it's known. */
  readonly pattern: RegExp;
  /** What to say when the format is wrong. Never repeats the value. */
  readonly wrong: string;
  /** Several values in one, separated by commas. */
  readonly many?: true;
}

export interface ProviderDef {
  readonly name: string;
  /** What to ask the provider for, in words: not every key shows whether it's a test one (B4). */
  readonly ask: string;
  readonly fields: readonly ProviderField[];
  /**
   * ADR-043: `message` signs the timestamp and body; `fixed` sends the same value every time, so it never credits a
   * payment; `unknown` isn't established, and is treated as `fixed` until it is.
   */
  readonly webhook: 'message' | 'fixed' | 'unknown';
}

const PRINTABLE = /^[!-~]+$/;
const KEPT = 'It’s hidden once saved, even from you.';

export const PROVIDERS: Readonly<Record<PaymentProvider, ProviderDef>> = {
  paystack: {
    name: 'Paystack',
    ask: 'Use the test keys from your Paystack dashboard, under Settings, API Keys & Webhooks.',
    webhook: 'message',
    fields: [
      { key: 'publicKey', label: 'Test public key', help: 'Starts with pk_test_.', secret: false, required: true, pattern: /^pk_test_[A-Za-z0-9]{8,}$/, wrong: 'A Paystack test public key starts with pk_test_.' },
      { key: 'secretKey', label: 'Test secret key', help: `Starts with sk_test_. ${KEPT}`, secret: true, required: true, pattern: /^sk_test_[A-Za-z0-9]{8,}$/, wrong: 'A Paystack test secret key starts with sk_test_.' },
      // [VERIFY] with the adapter: the newer webhook scheme's own secret (B5).
      { key: 'webhookSecret', label: 'Webhook signing secret', help: `Starts with whsec_. Leave it out if your dashboard doesn’t show one. ${KEPT}`, secret: true, required: false, pattern: /^whsec_[!-~]{8,}$/, wrong: 'A Paystack webhook signing secret starts with whsec_.' },
    ],
  },
  remita: {
    name: 'Remita',
    ask: 'Use the test details Remita gave you. Remita’s keys don’t show whether they are test or live, so check before you save.',
    webhook: 'unknown',
    fields: [
      { key: 'merchantId', label: 'Test merchant ID', help: 'A number.', secret: false, required: true, pattern: /^\d{4,20}$/, wrong: 'A Remita merchant ID is a number.' },
      { key: 'serviceTypeIds', label: 'Service type IDs', help: 'One for each kind of fee. Separate several with commas.', secret: false, required: true, many: true, pattern: /^\d{4,20}(,\d{4,20}){0,49}$/, wrong: 'Service type IDs are numbers, separated by commas.' },
      { key: 'apiKey', label: 'Test API key', help: KEPT, secret: true, required: true, pattern: PRINTABLE, wrong: 'An API key has no spaces.' },
    ],
  },
  flutterwave: {
    name: 'Flutterwave',
    ask: 'Switch your Flutterwave dashboard to test mode, then copy the keys from Settings, API keys.',
    webhook: 'fixed',
    fields: [
      { key: 'publicKey', label: 'Test public key', help: 'Starts with FLWPUBK_TEST-.', secret: false, required: true, pattern: /^FLWPUBK_TEST-[A-Za-z0-9]+-X$/, wrong: 'A Flutterwave test public key starts with FLWPUBK_TEST- and ends with -X.' },
      // Q13: the encryption key (FLWSECK_TEST with no dashes) is for merchants who take card numbers. It's refused here.
      { key: 'secretKey', label: 'Test secret key', help: `Starts with FLWSECK_TEST-. Not the encryption key, which UniVarse doesn’t need. ${KEPT}`, secret: true, required: true, pattern: /^FLWSECK_TEST-[A-Za-z0-9]+-X$/, wrong: 'A Flutterwave test secret key starts with FLWSECK_TEST- and ends with -X.' },
      { key: 'secretHash', label: 'Webhook secret hash', help: `The value you typed under Webhooks in Flutterwave. ${KEPT}`, secret: true, required: true, pattern: /^[ -~]+$/, wrong: 'Use the letters, digits and symbols on a standard keyboard.' },
    ],
  },
  credo: {
    name: 'Credo',
    ask: 'Use the keys from your Credo sandbox account. Credo’s sandbox and live accounts are separate, and a secret key doesn’t show which one it’s from.',
    webhook: 'fixed',
    fields: [
      { key: 'publicKey', label: 'Sandbox public key', help: 'Starts with 0PUB.', secret: false, required: true, pattern: /^0PUB[A-Za-z0-9]{8,}$/, wrong: 'A Credo sandbox public key starts with 0PUB.' },
      { key: 'businessCode', label: 'Business code', help: 'In your Credo account’s settings.', secret: false, required: true, pattern: /^[A-Za-z0-9]{3,40}$/, wrong: 'A business code has only letters and digits.' },
      { key: 'secretKey', label: 'Sandbox secret key', help: KEPT, secret: true, required: true, pattern: /^(?!\dPUB)[!-~]+$/, wrong: 'That’s a public key, or it has a space in it. Copy the secret key.' },
    ],
  },
};

export const CONNECTION_VALUE_MAX = 500;
/** Q10: keys that show they're live, whichever field they're typed in. */
const LIVE = /^(?:[ps]k_live_|FLW(?:PUB|SEC)K-)/i;
/** B3: what any provider's secret looks like. Public values are shown in full, so one of these is never accepted there. */
const SECRET_LOOKING = /^(?:sk_|whsec_|FLWSECK|\dPRI)/i;
// eslint-disable-next-line no-control-regex -- the point: a line break or other control character is refused
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
export const hasControlCharacter = (s: string): boolean => CONTROL.test(s);

export interface ConnectionInput {
  readonly publicValues: Readonly<Record<string, string>>;
  readonly secrets: Readonly<Record<string, string>>;
}
export type ConnectionPart = keyof ConnectionInput;
export interface ConnectionProblem {
  /** `publicValues.publicKey`, `secrets.secretKey`. */
  readonly path: string;
  readonly code: 'required' | 'invalid' | 'live_key' | 'looks_secret' | 'unknown_field';
  readonly message: string;
}

/**
 * Checks what was typed for one provider. `kept` names the secrets already stored: one left out keeps its value (Q11).
 * No message ever holds the value, or a field name the provider doesn't have.
 */
export function checkConnection(provider: PaymentProvider, input: ConnectionInput, kept: readonly string[]): { value: ConnectionInput } | { problems: ConnectionProblem[] } {
  const { fields, name } = PROVIDERS[provider];
  const problems: ConnectionProblem[] = [];
  const out: Record<ConnectionPart, Record<string, string>> = { publicValues: {}, secrets: {} };
  for (const part of ['publicValues', 'secrets'] as const)
    for (const key of Object.keys(input[part]))
      if (!fields.some((f) => f.key === key && f.secret === (part === 'secrets')))
        problems.push({ path: part, code: 'unknown_field', message: `That isn’t one of ${name}’s fields.` });

  // One that isn't right for its own field (a public key pasted there) is told so there, not in the public field too.
  const typedSecrets = new Set(fields.filter((f) => f.secret).flatMap((f) => {
    const v = Object.hasOwn(input.secrets, f.key) ? (input.secrets[f.key] ?? '').trim() : '';
    return f.pattern.test(v) ? [v] : [];
  }));
  for (const f of fields) {
    const part = f.secret ? 'secrets' : 'publicValues';
    const path = `${part}.${f.key}`;
    const raw = Object.hasOwn(input[part], f.key) ? (input[part][f.key] ?? '') : '';
    const typed = raw.trim();
    const value = f.many ? typed.split(',').map((x) => x.trim()).filter((x) => x !== '').join(',') : typed;
    const bad = (code: ConnectionProblem['code'], message: string) => problems.push({ path, code, message });
    if (CONTROL.test(raw)) bad('invalid', 'Remove the line breaks.');
    else if (value === '') {
      if (f.required && !(f.secret && kept.includes(f.key))) bad('required', `Enter the ${f.label.charAt(0).toLowerCase()}${f.label.slice(1)}.`);
    } else if (LIVE.test(value)) bad('live_key', 'That’s a live key. Only test keys can be saved until payments open in UniVarse.');
    else if (!f.secret && (SECRET_LOOKING.test(value) || typedSecrets.has(value))) bad('looks_secret', 'That looks like a secret. This field is shown to other staff, so a secret can’t go here.');
    else if (value.length > CONNECTION_VALUE_MAX) bad('invalid', 'That’s too long.');
    else if (!f.pattern.test(value)) bad('invalid', f.wrong);
    else out[part][f.key] = value;
  }
  return problems.length > 0 ? { problems } : { value: out };
}
