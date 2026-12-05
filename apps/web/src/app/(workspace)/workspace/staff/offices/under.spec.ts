import { describe, expect, it } from 'vitest';
import { underOf } from './under';

// institution → faculty → (department → programme unit), (second department); a second faculty beside it.
const units = [
  { id: 'inst', parentId: null },
  { id: 'fac', parentId: 'inst' },
  { id: 'dept', parentId: 'fac' },
  { id: 'sub', parentId: 'dept' },
  { id: 'dept2', parentId: 'fac' },
  { id: 'fac2', parentId: 'inst' },
];

describe('underOf (Offices: a unit with the units under it)', () => {
  it('takes the unit and every unit under it, at any depth', () => {
    expect([...underOf('fac', units)].sort()).toEqual(['dept', 'dept2', 'fac', 'sub']);
  });
  it('leaves out the units beside it and above it', () => {
    const got = underOf('dept', units);
    expect([...got].sort()).toEqual(['dept', 'sub']);
    expect(got.has('fac')).toBe(false);
    expect(got.has('dept2')).toBe(false);
  });
  it('a unit with nothing under it is itself alone, and an unknown one too', () => {
    expect([...underOf('fac2', units)]).toEqual(['fac2']);
    expect([...underOf('gone', units)]).toEqual(['gone']);
  });
  it('a loop in the links does not run forever', () => {
    const loop = [
      { id: 'a', parentId: 'b' },
      { id: 'b', parentId: 'a' },
    ];
    expect([...underOf('a', loop)].sort()).toEqual(['a', 'b']);
  });
});
