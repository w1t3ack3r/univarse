import { PAYMENT_PROVIDERS } from '@univarse/contracts';
import { describe, expect, it } from 'vitest';
import { problemsIn, toDraft, toInput } from './connection-form';

describe('[0050 Q9, Q11] a provider’s form', () => {
  it('starts with the public values, and every secret empty', () => {
    expect(toDraft('remita', { merchantId: '2547916', serviceTypeIds: '4430731,4430732', apiKey: 'never here' })).toEqual({
      'publicValues.merchantId': '2547916',
      'publicValues.serviceTypeIds': '4430731, 4430732',
      'secrets.apiKey': '',
    });
  });

  it('doesn’t send a secret left empty, and says so only when none is stored', () => {
    const draft = { ...toDraft('paystack', { publicKey: 'pk_test_abcdefgh12' }), 'secrets.secretKey': ' ' };
    expect(toInput('paystack', draft)).toEqual({ publicValues: { publicKey: 'pk_test_abcdefgh12' }, secrets: {} });
    expect(problemsIn('paystack', draft, ['secretKey'])).toEqual({});
    expect(problemsIn('paystack', draft, [])).toEqual({ 'secrets.secretKey': 'Enter the test secret key.' });
  });

  it('every problem lands on a field the form shows', () => {
    for (const p of PAYMENT_PROVIDERS) {
      const draft = toDraft(p, {});
      const problems = Object.keys(problemsIn(p, draft, []));
      expect(problems.length).toBeGreaterThan(1);
      expect(problems.filter((x) => !(x in draft))).toEqual([]);
    }
  });
});
