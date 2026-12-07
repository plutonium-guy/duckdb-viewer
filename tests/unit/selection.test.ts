import { describe, expect, it } from 'vitest';
import { normalize, selectionStats, selectionTsv, sortedSql } from '../../src/ui/selection';

const columns = [
  { name: 'id', type: 'INTEGER' },
  { name: 'label', type: 'VARCHAR' },
  { name: 'amount', type: 'DOUBLE' },
];
const rows: unknown[][] = [
  [1, 'a', 1.5],
  [2, 'tab\there', null],
  [3, 'say "hi"', 4.5],
];

describe('normalize', () => {
  it('orders corners so r0<=r1 and c0<=c1', () => {
    expect(normalize({ r: 2, c: 0 }, { r: 0, c: 2 })).toEqual({ r0: 0, c0: 0, r1: 2, c1: 2 });
  });
});

describe('selectionStats', () => {
  it('counts non-null cells and aggregates numeric ones', () => {
    const s = selectionStats(rows, columns, { r0: 0, c0: 0, r1: 2, c1: 2 });
    expect(s).toEqual({ count: 8, numericCount: 5, sum: 12, avg: 2.4, min: 1, max: 4.5 });
  });
  it('has no numeric aggregates for text-only ranges', () => {
    expect(selectionStats(rows, columns, { r0: 0, c0: 1, r1: 2, c1: 1 })).toEqual({ count: 3, numericCount: 0, sum: 0, avg: null, min: null, max: null });
  });
  it('reads bigints and decimals as numbers', () => {
    const s = selectionStats([[10n, '1250']], [{ name: 'a', type: 'BIGINT' }, { name: 'b', type: 'DECIMAL(10,2)' }], { r0: 0, c0: 0, r1: 0, c1: 1 });
    expect(s.sum).toBe(22.5);
  });
});

describe('selectionTsv', () => {
  it('writes plain values, empty NULLs and quotes cells with tabs or quotes', () => {
    expect(selectionTsv(rows, columns, { r0: 0, c0: 0, r1: 2, c1: 2 })).toBe('1\ta\t1.5\n2\t"tab\there"\t\n3\t"say ""hi"""\t4.5');
  });
  it('can include a header row', () => {
    expect(selectionTsv(rows, columns, { r0: 0, c0: 1, r1: 0, c1: 2 }, true)).toBe('label\tamount\na\t1.5');
  });
});

describe('sortedSql', () => {
  it('wraps the statement and orders by column position', () => {
    expect(sortedSql('SELECT 1 -- note', 1, 'desc')).toBe('SELECT * FROM (\nSELECT 1 -- note\n) ORDER BY 2 DESC NULLS LAST');
  });
});
