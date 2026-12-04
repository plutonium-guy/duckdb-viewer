import { describe, expect, it } from 'vitest';
import { isReadOnly, splitStatements } from '../../src/db/statements';

describe('splitStatements', () => {
  it('splits on semicolons', () => expect(splitStatements('SELECT 1; SELECT 2;')).toEqual(['SELECT 1', 'SELECT 2']));
  it('ignores semicolons and comment markers in strings and quoted identifiers', () =>
    expect(splitStatements(`SELECT 'a;b' AS "x;--y"; SELECT 2`)).toEqual([`SELECT 'a;b' AS "x;--y"`, 'SELECT 2']));
  it('handles doubled single quotes', () => expect(splitStatements("SELECT 'it''s;'")).toEqual(["SELECT 'it''s;'"]));
  it('ignores semicolons in line comments', () =>
    expect(splitStatements('SELECT 1 -- c;\n; SELECT 2')).toEqual(['SELECT 1 -- c;', 'SELECT 2']));
  it('ignores semicolons in block comments', () => expect(splitStatements('/* a; */ SELECT 1')).toEqual(['/* a; */ SELECT 1']));
  it('ignores semicolons in dollar-quoted strings', () => expect(splitStatements('SELECT $$a;b$$')).toEqual(['SELECT $$a;b$$']));
  it('ignores semicolons in tagged dollar quotes', () => expect(splitStatements('SELECT $x$a;$$;b$x$; SELECT 2')).toEqual(['SELECT $x$a;$$;b$x$', 'SELECT 2']));
  it('drops empty statements', () => expect(splitStatements(' ; ;\n')).toEqual([]));
  it('drops comment-only trailing statements', () => expect(splitStatements('SELECT 1; -- done\n')).toEqual(['SELECT 1']));
});

describe('isReadOnly', () => {
  it('skips leading comments and whitespace', () => expect(isReadOnly('  -- note\n select 1')).toBe(true));
  it('accepts WITH', () => expect(isReadOnly('WITH x AS (SELECT 1) SELECT * FROM x')).toBe(true));
  it('accepts FROM-first', () => expect(isReadOnly('from sales')).toBe(true));
  it('accepts SUMMARIZE after a block comment', () => expect(isReadOnly('/* x */SUMMARIZE sales')).toBe(true));
  it('rejects CREATE', () => expect(isReadOnly('CREATE TABLE t AS SELECT 1')).toBe(false));
  it('rejects COPY', () => expect(isReadOnly("COPY t TO 'x.csv'")).toBe(false));
  it('rejects a parenthesised select', () => expect(isReadOnly('(SELECT 1)')).toBe(false));
});
