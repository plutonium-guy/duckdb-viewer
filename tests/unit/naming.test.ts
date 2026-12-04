import { describe, expect, it } from 'vitest';
import { extOf, readerSql, viewNameFor } from '../../src/db/naming';

describe('viewNameFor', () => {
  it('lowercases a plain name', () => expect(viewNameFor('Sales.csv', new Set())).toBe('sales'));
  it('collapses punctuation and spaces', () => expect(viewNameFor('My Sales (2024).csv', new Set())).toBe('my_sales_2024'));
  it('prefixes a leading digit', () => expect(viewNameFor('2024.csv', new Set())).toBe('t_2024'));
  it('replaces non-ascii letters', () => expect(viewNameFor('données.csv', new Set())).toBe('donn_es'));
  it('suffixes on collision', () => expect(viewNameFor('sales.csv', new Set(['sales']))).toBe('sales_2'));
  it('keeps counting on repeated collision', () => expect(viewNameFor('sales.csv', new Set(['sales', 'sales_2']))).toBe('sales_3'));
  it('strips only the last extension', () => expect(viewNameFor('archive.tar.parquet', new Set())).toBe('archive_tar'));
  it('prefixes reserved words', () => expect(viewNameFor('select.csv', new Set())).toBe('t_select'));
  it('falls back to t for an empty name', () => expect(viewNameFor('___.csv', new Set())).toBe('t'));
});

describe('extOf', () => {
  it('is case-insensitive', () => expect(extOf('a.JSONL')).toBe('jsonl'));
  it('rejects unsupported types', () => expect(extOf('a.xlsx')).toBeNull());
  it('rejects names without extension', () => expect(extOf('README')).toBeNull());
});

describe('readerSql', () => {
  it('uses tab delimiter for tsv', () => expect(readerSql('tsv', 'f.tsv')).toBe("read_csv_auto('f.tsv', delim='\\t')"));
  it('escapes single quotes', () => expect(readerSql('parquet', "o'brien.parquet")).toBe("read_parquet('o''brien.parquet')"));
  it('reads ndjson as json', () => expect(readerSql('ndjson', 'e.ndjson')).toBe("read_json_auto('e.ndjson')"));
  it('reads csv', () => expect(readerSql('csv', 'a.csv')).toBe("read_csv_auto('a.csv')"));
});
