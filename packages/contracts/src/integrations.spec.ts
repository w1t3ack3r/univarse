// Spec 0050 Q9 to Q13, B3 to B5: what each provider's form accepts, and that no message repeats what was typed.
import { describe, expect, it } from 'vitest';
import { checkConnection, PAYMENT_PROVIDERS, PROVIDERS, type ConnectionInput, type PaymentProvider } from './integrations.js';

const A = 'abcdef0123456789abcdef0123456789';
const GOOD: Record<PaymentProvider, ConnectionInput> = {
  paystack: { publicValues: { publicKey: `pk_test_${A}` }, secrets: { secretKey: `sk_test_${A}`, webhookSecret: `whsec_${A}` } },
  remita: { publicValues: { merchantId: '2547916', serviceTypeIds: '4430731, 4430732' }, secrets: { apiKey: '1946' } },
  flutterwave: { publicValues: { publicKey: `FLWPUBK_TEST-${A}-X` }, secrets: { secretKey: `FLWSECK_TEST-${A}-X`, secretHash: 'our own hash 1' } },
  credo: { publicValues: { publicKey: `0PUB1234${A}`, businessCode: '700607002190001' }, secrets: { secretKey: `0PRI1234${A}` } },
};
/** The good input with one field set. */
const but = (p: PaymentProvider, part: keyof ConnectionInput, key: string, value: string): ConnectionInput => ({ ...GOOD[p], [part]: { ...GOOD[p][part], [key]: value } });
const problems = (p: PaymentProvider, input: ConnectionInput, kept: string[] = []) => {
  const r = checkConnection(p, input, kept);
  return 'problems' in r ? r.problems.map((x) => `${x.path} ${x.code}`) : [];
};

describe('[Q9] the four providers', () => {
  it.each(PAYMENT_PROVIDERS)('%s: test details are accepted, tidied', (p) => {
    expect(problems(p, GOOD[p])).toEqual([]);
  });

  it('several service type IDs are saved without spaces, and spaces around a key are dropped', () => {
    const r = checkConnection('remita', but('remita', 'secrets', 'apiKey', '  1946 '), []);
    expect(r).toEqual({ value: { publicValues: { merchantId: '2547916', serviceTypeIds: '4430731,4430732' }, secrets: { apiKey: '1946' } } });
  });

  it('only a provider whose webhook signs its message could ever credit from one (ADR-043)', () => {
    expect(PAYMENT_PROVIDERS.map((p) => [p, PROVIDERS[p].webhook])).toEqual([['paystack', 'message'], ['remita', 'unknown'], ['flutterwave', 'fixed'], ['credo', 'fixed']]);
  });

  it('every required field left empty is asked for; Paystack’s webhook secret isn’t required (B5)', () => {
    const empty = { publicValues: {}, secrets: {} };
    expect(problems('paystack', empty)).toEqual(['publicValues.publicKey required', 'secrets.secretKey required']);
    expect(problems('flutterwave', empty)).toEqual(['publicValues.publicKey required', 'secrets.secretKey required', 'secrets.secretHash required']);
  });

  it('[Q11] a secret already stored can be left out; a public value can’t', () => {
    expect(problems('paystack', { publicValues: GOOD.paystack.publicValues, secrets: {} }, ['secretKey'])).toEqual([]);
    expect(checkConnection('paystack', { publicValues: GOOD.paystack.publicValues, secrets: { secretKey: ' ' } }, ['secretKey'])).toEqual({ value: { publicValues: GOOD.paystack.publicValues, secrets: {} } });
    expect(problems('paystack', { publicValues: {}, secrets: {} }, ['secretKey', 'publicKey'])).toEqual(['publicValues.publicKey required']);
  });
});

describe('[Q10] live keys', () => {
  it.each<[PaymentProvider, keyof ConnectionInput, string, string]>([
    ['paystack', 'publicValues', 'publicKey', `pk_live_${A}`],
    ['paystack', 'secrets', 'secretKey', `sk_live_${A}`],
    ['paystack', 'secrets', 'webhookSecret', `sk_live_${A}`],
    ['flutterwave', 'publicValues', 'publicKey', `FLWPUBK-${A}-X`],
    ['flutterwave', 'secrets', 'secretKey', `FLWSECK-${A}-X`],
    // In a field with no format of its own, too: another provider's live key.
    ['remita', 'secrets', 'apiKey', `sk_live_${A}`],
    ['credo', 'secrets', 'secretKey', `FLWSECK-${A}-X`],
    ['flutterwave', 'secrets', 'secretHash', `SK_LIVE_${A}`],
  ])('%s %s.%s: refused', (p, part, key, value) => {
    expect(problems(p, but(p, part, key, value))).toEqual([`${part}.${key} live_key`]);
  });
});

describe('[B3] a secret in a public field', () => {
  it.each<[PaymentProvider, string, string]>([
    ['paystack', 'publicKey', `sk_test_${A}`],
    ['credo', 'businessCode', `whsec_${A}`],
    ['flutterwave', 'publicKey', `FLWSECK_TEST-${A}-X`],
    ['credo', 'businessCode', `0PRI1234${A}`],
  ])('%s.%s: refused by its look', (p, key, value) => {
    expect(problems(p, but(p, 'publicValues', key, value))).toEqual([`publicValues.${key} looks_secret`]);
  });

  it('and one with no look of its own, when it matches a secret in the same form', () => {
    expect(problems('remita', { publicValues: { merchantId: '194612', serviceTypeIds: '4430731' }, secrets: { apiKey: '194612' } })).toEqual(['publicValues.merchantId looks_secret']);
  });
});

describe('formats', () => {
  it.each<[PaymentProvider, keyof ConnectionInput, string, string]>([
    ['paystack', 'publicValues', 'publicKey', 'pk_test_'],
    ['paystack', 'secrets', 'webhookSecret', `sk_test_${A}`],
    ['remita', 'publicValues', 'merchantId', '25479x'],
    ['remita', 'publicValues', 'serviceTypeIds', '4430731;4430732'],
    ['remita', 'secrets', 'apiKey', '19 46'],
    // Q13: Flutterwave's encryption key has no dash after TEST.
    ['flutterwave', 'secrets', 'secretKey', `FLWSECK_TEST${A}`],
    ['credo', 'publicValues', 'publicKey', `1PUB1234${A}`],
    ['credo', 'secrets', 'secretKey', `0PUB1234${A}`],
    ['remita', 'secrets', 'apiKey', 'x'.repeat(501)],
  ])('%s %s.%s: a wrong one is refused', (p, part, key, value) => {
    expect(problems(p, but(p, part, key, value))).toEqual([`${part}.${key} invalid`]);
  });

  it.each(['\n', '\r', '\t', '\u0000', '\u2028', '\u0085'])('a control character (%j) is refused anywhere, even at the end', (c) => {
    for (const p of PAYMENT_PROVIDERS)
      for (const f of PROVIDERS[p].fields) {
        const part = f.secret ? 'secrets' : 'publicValues';
        for (const v of [`${GOOD[p][part][f.key]!}${c}`, `a${c}Bcc: x@y.test`]) expect(problems(p, but(p, part, f.key, v))).toEqual([`${part}.${f.key} invalid`]);
      }
  });

  it('a field the provider doesn’t have, or one in the wrong half, is refused without naming it', () => {
    const odd = `sk_test_${A}`;
    const r = checkConnection('paystack', { publicValues: { ...GOOD.paystack.publicValues, [odd]: 'x', secretKey: 'x' }, secrets: { ...GOOD.paystack.secrets, publicKey: 'x' } }, []);
    expect('problems' in r && r.problems.map((x) => `${x.path} ${x.code}`)).toEqual(['publicValues unknown_field', 'publicValues unknown_field', 'secrets unknown_field']);
    expect(JSON.stringify(r)).not.toContain(odd);
    for (const key of ['__proto__', 'constructor', 'toString']) expect(problems('paystack', JSON.parse(`{"publicValues":{"publicKey":"pk_test_${A}","${key}":"x"},"secrets":{"secretKey":"sk_test_${A}"}}`) as ConnectionInput)).toEqual(['publicValues unknown_field']);
  });

  it('no message repeats what was typed', () => {
    for (const p of PAYMENT_PROVIDERS)
      for (const f of PROVIDERS[p].fields)
        for (const v of [`sk_live_${A}`, `sk_test_${A} ${A}`, `FLWSECK-${A}`, `${A}\n`, `whsec_${A}`]) {
          const part = f.secret ? 'secrets' : 'publicValues';
          expect(JSON.stringify(checkConnection(p, { ...GOOD[p], [part]: { ...GOOD[p][part], [f.key]: v } }, []))).not.toMatch(/problems.*abcdef0123/);
        }
  });
});
