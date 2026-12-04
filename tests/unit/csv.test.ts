import { describe, expect, it } from 'vitest';
import { vectorFromArray } from 'apache-arrow';
import { batchToCsv } from '../../src/export/csv';

const cols = [
  { name: 'a', type: 'VARCHAR' },
  { name: 'b', type: 'BIGINT' },
];

describe('batchToCsv', () => {
  it('quotes delimiters, quotes and newlines; NULL is empty', () =>
    expect(batchToCsv(cols, [['x,y', 1n], ['he said "hi"', null], ['l1\nl2', 3n]], true)).toBe('a,b\n"x,y",1\n"he said ""hi""",\n"l1\nl2",3\n'));
  it('writes only the header for no rows', () => expect(batchToCsv(cols, [], true)).toBe('a,b\n'));
  it('omits the header when asked', () => expect(batchToCsv(cols, [['p', 2n]], false)).toBe('p,2\n'));
  it('does not group large numbers', () => expect(batchToCsv([{ name: 'n', type: 'DOUBLE' }], [[1234567.5]], false)).toBe('1234567.5\n'));
  it('quotes header names that need it', () => expect(batchToCsv([{ name: 'x,y', type: 'INTEGER' }], [], true)).toBe('"x,y"\n'));
  it('writes nested values as JSON, quoted', () =>
    expect(batchToCsv([{ name: 'l', type: 'BIGINT[]' }], [[vectorFromArray([1n, 2n])]], false)).toBe('"[1,2]"\n'));
  it('quotes carriage returns', () => expect(batchToCsv([{ name: 's', type: 'VARCHAR' }], [['a\rb']], false)).toBe('"a\rb"\n'));
});
