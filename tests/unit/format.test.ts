import { describe, expect, it } from 'vitest';
import { vectorFromArray, util } from 'apache-arrow';
import { formatCell } from '../../src/ui/format';

const L = 'en-US';
const decimal = (unscaled: number) => util.BN.new(new Int32Array([unscaled, unscaled < 0 ? -1 : 0, unscaled < 0 ? -1 : 0, unscaled < 0 ? -1 : 0]), true);

describe('formatCell', () => {
  it('renders NULL', () => expect(formatCell(null, 'INTEGER', L)).toEqual({ text: 'NULL', align: 'left', isNull: true }));
  it('treats undefined as NULL', () => expect(formatCell(undefined, 'VARCHAR', L).isNull).toBe(true));
  it('groups integers and right-aligns them', () => expect(formatCell(1234567, 'INTEGER', L)).toEqual({ text: '1,234,567', align: 'right', isNull: false }));
  it('formats bigint without precision loss', () => expect(formatCell(9007199254740993n, 'BIGINT', L).text).toBe('9,007,199,254,740,993'));
  it('keeps short doubles', () => expect(formatCell(1.5, 'DOUBLE', L).text).toBe('1.5'));
  it('keeps full double precision', () => expect(formatCell(0.1 + 0.2, 'DOUBLE', L).text).toBe('0.30000000000000004'));
  it('applies decimal scale to unscaled Arrow decimals', () => expect(formatCell(decimal(1230), 'DECIMAL(10,2)', L).text).toBe('12.30'));
  it('handles negative decimals below one', () => expect(formatCell(decimal(-5), 'DECIMAL(4,2)', L).text).toBe('-0.05'));
  it('right-aligns decimals', () => expect(formatCell(decimal(1230), 'DECIMAL(10,2)', L).align).toBe('right'));
  it('formats dates as ISO', () => expect(formatCell(Date.UTC(2024, 0, 2), 'DATE', L).text).toBe('2024-01-02'));
  it('formats timestamps as ISO', () => expect(formatCell(Date.UTC(2024, 0, 2, 3, 4, 5), 'TIMESTAMP', L).text).toBe('2024-01-02T03:04:05.000Z'));
  it('formats times from microseconds', () => expect(formatCell(3723000000n, 'TIME', L).text).toBe('01:02:03'));
  it('formats lists as compact JSON with raw bigints', () => expect(formatCell(vectorFromArray([1n, 2n]), 'BIGINT[]', L).text).toBe('[1,2]'));
  it('formats structs as compact JSON', () =>
    expect(formatCell({ toJSON: () => ({ a: 1n, b: null }) }, 'STRUCT(a BIGINT, b INTEGER)', L).text).toBe('{"a":1,"b":null}'));
  it('escapes strings inside nested values', () => expect(formatCell(vectorFromArray(['a"b']), 'VARCHAR[]', L).text).toBe('["a\\"b"]'));
  it('formats blobs as hex escapes', () => expect(formatCell(new Uint8Array([0xde, 0xad]), 'BLOB', L).text).toBe('\\xDE\\xAD'));
  it('formats booleans', () => expect(formatCell(true, 'BOOLEAN', L).text).toBe('true'));
  it('leaves strings untouched and left-aligned', () => expect(formatCell('a,b', 'VARCHAR', L)).toEqual({ text: 'a,b', align: 'left', isNull: false }));
});

describe('formatCell with out-of-range dates', () => {
  it('shows infinity for a date beyond the JS range', () => expect(formatCell(2147483647 * 86400000, 'DATE', 'en-US').text).toBe('infinity'));
  it('shows -infinity for a negative out-of-range date', () => expect(formatCell(-2147483647 * 86400000, 'DATE', 'en-US').text).toBe('-infinity'));
  it('passes through pre-formatted infinity timestamps', () => expect(formatCell('infinity', 'TIMESTAMP', 'en-US').text).toBe('infinity'));
});
