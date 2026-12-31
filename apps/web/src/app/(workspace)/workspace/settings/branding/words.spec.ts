import { describe, expect, it } from 'vitest';
import { changedSince, checkColour, hexOf, readForm, showing, typedFrom } from './words';

const saved = { motto: null, address: ['P.M.B. 1234', 'Ibadan'], phones: ['0803 123 4567'], email: 'a@b.test', website: 'www.b.test' };

describe('[spec 0050 Q18] the letterhead’s form', () => {
  it('gives back exactly what was saved', () => {
    expect(readForm(typedFrom(saved))).toEqual({ ok: true, contents: saved });
  });
  it('doesn’t count a blank line towards the four', () => {
    expect(readForm({ ...typedFrom(saved), address: '1\n2\n\n3\n4\n' })).toMatchObject({ ok: true, contents: { address: ['1', '2', '3', '4'] } });
  });
  it('says what’s wrong, field by field, and shows it as typed meanwhile', () => {
    const typed = { ...typedFrom(saved), phones: 'ring us', email: 'registry', address: '1\n2\n3\n4\n5' };
    const r = readForm(typed);
    expect(r.ok ? [] : Object.keys(r.wrong).sort()).toEqual(['address', 'email', 'phones']);
    expect(showing({ ...typed, address: '  1 \n\n 2  b' })).toMatchObject({ phones: ['ring us'], email: 'registry', address: ['1', '2 b'], motto: null });
  });
  it('says what changed since the latest version', () => {
    expect(changedSince(['logo'], 2)).toBe('Your logo has changed since version 2.');
    expect(changedSince(['wording', 'colour', 'logo'], 1)).toBe('Your wording, colour and logo have changed since version 1.');
  });
});

describe('[spec 0050 Q17] the colour', () => {
  it('is taken with or without its #, in any case', () => {
    expect([hexOf(' 0b3d91 '), hexOf('#0b3d91'), hexOf('blue')]).toEqual(['#0B3D91', '#0B3D91', 'BLUE']);
  });
  it('is checked as the server does', () => {
    expect(checkColour('#0B3D91')).toMatchObject({ ok: true, text: '#FFFFFF' });
    expect(checkColour('#F2D16B')).toMatchObject({ ok: true, says: 'Text on it will be dark green, and easy to read.' });
    expect([checkColour('#808080').ok, checkColour('BLUE').ok]).toEqual([false, false]);
  });
});
