// Spec 0050 Q9 to Q11: a provider's form as text fields, drawn from its description in @univarse/contracts. The same check
// runs here, for an answer at once, and in the API, which decides.
import { checkConnection, PROVIDERS, type ConnectionInput, type PaymentProvider } from '@univarse/contracts';

/** What's typed, by the path a problem names: `publicValues.publicKey`, `secrets.secretKey`. */
export type Draft = Readonly<Record<string, string>>;

export const pathOf = (f: { key: string; secret: boolean }) => `${f.secret ? 'secrets' : 'publicValues'}.${f.key}`;

/** The public values as they stand; every secret empty, whether or not one is stored. */
export const toDraft = (provider: PaymentProvider, publicValues: Readonly<Record<string, string>>): Draft =>
  Object.fromEntries(PROVIDERS[provider].fields.map((f) => [pathOf(f), f.secret ? '' : (publicValues[f.key] ?? '').replaceAll(',', ', ')]));

/** A secret left empty isn't sent, so the stored one is kept. */
export function toInput(provider: PaymentProvider, draft: Draft): ConnectionInput {
  const { fields } = PROVIDERS[provider];
  const part = (secret: boolean) => Object.fromEntries(fields.filter((f) => f.secret === secret && (!secret || (draft[pathOf(f)] ?? '').trim() !== '')).map((f) => [f.key, draft[pathOf(f)] ?? '']));
  return { publicValues: part(false), secrets: part(true) };
}

/** What's wrong, by field; empty when it can be sent. */
export function problemsIn(provider: PaymentProvider, draft: Draft, kept: readonly string[]): Record<string, string> {
  const r = checkConnection(provider, toInput(provider, draft), kept);
  return 'problems' in r ? Object.fromEntries(r.problems.map((p) => [p.path, p.message])) : {};
}
