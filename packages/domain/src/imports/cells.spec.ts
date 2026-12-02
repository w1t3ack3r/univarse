// Spec 0043 Q5, Q6: cells as people keep them, and the fixed clean-ups.
import { describe, expect, it } from 'vitest';
import { applyCleanups, applyValueMap, cellValue, collapseSpaces, headerSignature, isNoneMarker, splitNameCode, suggestHeaderRow, tidyCode } from './cells.js';

describe('cells (Q5)', () => {
  it('reads a none marker, alone in a cell, as nothing; a blank as blank', () => {
    for (const v of ['—', '–', '-', ' N/A ', 'nil', 'None', 'na']) {
      expect(cellValue(v)).toBeNull();
      expect(isNoneMarker(v)).toBe(true);
    }
    expect(cellValue('  ')).toBeNull();
    expect(isNoneMarker('  ')).toBe(false);
    expect(isNoneMarker(undefined)).toBe(false);
    // Inside a longer value it's text.
    expect(cellValue('Nil return')).toBe('Nil return');
    expect(cellValue(' Physics ')).toBe('Physics');
  });

  it('suggests the header row: the first of the top 20 with two field names or synonyms', () => {
    const rows = [
      { n: 1, cells: ['PILOT UNIVERSITY'] },
      { n: 2, cells: ['Faculties and departments'] },
      { n: 5, cells: ['S/N', 'Faculty', 'Department', 'Dept. Code', 'Remarks'] },
      { n: 6, cells: ['1', 'Faculty of Science (SCI)', 'Computer Science', 'CSC'] },
    ];
    expect(suggestHeaderRow(rows, ['faculty', 'department', 'code'])).toBe(5);
    expect(suggestHeaderRow(rows, ['name'])).toBeNull();
    // Only the first 20 rows are looked at.
    const late = [...Array.from({ length: 20 }, (_, i) => ({ n: i + 1, cells: ['x'] })), { n: 21, cells: ['Faculty', 'Department'] }];
    expect(suggestHeaderRow(late, ['faculty', 'department'])).toBeNull();
    // A title row holding one field name isn't the header.
    expect(suggestHeaderRow([{ n: 1, cells: ['Department'] }, { n: 2, cells: ['Faculty', 'Department'] }], ['faculty', 'department'])).toBe(2);
  });

  it('keys a mapping to its headers, ignoring case, punctuation and trailing empty columns', () => {
    expect(headerSignature(['Faculty', 'Dept. Code', '', ''])).toBe(headerSignature(['FACULTY', 'dept code']));
    expect(headerSignature(['Faculty', 'Code'])).not.toBe(headerSignature(['Code', 'Faculty']));
  });
});

describe('clean-ups and value maps (Q6)', () => {
  it('collapses spaces, upper-cases and tidies codes, in a fixed order', () => {
    expect(collapseSpaces('  Mass  Communication \t')).toBe('Mass Communication');
    for (const v of ['CSC 101', 'csc101', 'CSC-101', 'CSC  101', ' csc.101 ']) expect(tidyCode(v)).toBe('CSC101');
    expect(applyCleanups('  csc - 101 ', ['tidy_code'])).toBe('CSC101');
    expect(applyCleanups(' computer  science ', ['collapse_spaces', 'upper_case'])).toBe('COMPUTER SCIENCE');
    expect(applyCleanups(' as typed ', [])).toBe(' as typed ');
  });

  it('splits "Name (CODE)", and leaves a bracket that isn’t a code in the name', () => {
    expect(splitNameCode('Faculty of Science (SCI)')).toEqual({ name: 'Faculty of Science', code: 'SCI' });
    expect(splitNameCode('Faculty of Law ( law )')).toEqual({ name: 'Faculty of Law', code: 'LAW' });
    expect(splitNameCode('B.Sc. (Software Engineering)')).toEqual({ name: 'B.Sc. (Software Engineering)', code: null });
    expect(splitNameCode('Directorate of General Studies')).toEqual({ name: 'Directorate of General Studies', code: null });
    expect(splitNameCode('(SCI)')).toEqual({ name: '(SCI)', code: null });
  });

  it('maps a value ignoring case and spacing; mapping to null means nothing', () => {
    const map = [
      { from: 'Elect/Elect Engr', to: 'Electrical/Electronic Engineering' },
      { from: 'PG School', to: null },
    ];
    expect(applyValueMap('elect/elect  engr', map)).toBe('Electrical/Electronic Engineering');
    expect(applyValueMap('PG SCHOOL', map)).toBeNull();
    expect(applyValueMap('Physics', map)).toBe('Physics');
  });
});
