import { describe, expect, it } from 'vitest';
import { LetterheadContents } from './branding.js';

const full = { motto: 'Knowledge for service', address: ['P.M.B. 1234', 'Ibadan'], phones: ['+234 803 123 4567'], email: 'registry@example.edu.ng', website: 'www.example.edu.ng' };
const wrong = (over: object) => {
  const r = LetterheadContents.safeParse({ ...full, ...over });
  return r.success ? [] : [...new Set(r.error.issues.map((i) => i.path[0]))];
};

describe('[spec 0050 C4] what a letterhead holds', () => {
  it('is kept as it’ll be printed: trimmed, empty lines left out, the address of a website without its https://', () => {
    expect(LetterheadContents.parse(full)).toEqual(full);
    expect(LetterheadContents.parse({ motto: '  ', address: [' Ibadan ', '', '  '], phones: [''], email: 'Registry@Example.EDU.ng', website: 'https://www.example.edu.ng/' })).toEqual({
      motto: null,
      address: ['Ibadan'],
      phones: [],
      email: 'registry@example.edu.ng',
      website: 'www.example.edu.ng',
    });
  });
  it('refuses what can’t be printed or reached, field by field', () => {
    expect(wrong({ motto: 'm'.repeat(121) })).toEqual(['motto']);
    expect(wrong({ address: ['1', '2', '3', '4', '5'] })).toEqual(['address']);
    expect(wrong({ address: ['x'.repeat(81)] })).toEqual(['address']);
    expect(wrong({ phones: ['1234567', '1234567', '1234567', '1234567'] })).toEqual(['phones']);
    expect(wrong({ phones: ['ring us'] })).toEqual(['phones']);
    expect(wrong({ email: 'registry' })).toEqual(['email']);
    for (const website of ['javascript:alert(1)', 'not a site', 'user@example.edu.ng', 'http://http://x.ng']) expect([website, wrong({ website })]).toEqual([website, ['website']]);
  });
  it('refuses hidden and right-to-left characters, which would print something other than what’s read', () => {
    for (const hidden of ['\u202e', '\u200b', '\u0007']) expect(wrong({ motto: `Know${hidden}ledge`, address: [`I${hidden}badan`] })).toEqual(['motto', 'address']);
  });
  it('takes nothing it doesn’t know', () => {
    expect(LetterheadContents.safeParse({ ...full, tenantId: 'x' }).success).toBe(false);
  });
});
