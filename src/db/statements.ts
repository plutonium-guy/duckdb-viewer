const READ_ONLY = new Set(['select', 'with', 'from', 'values', 'table', 'describe', 'summarize', 'show', 'pivot', 'unpivot']);

/**
 * Splits a SQL script on top-level semicolons. Quotes ('…', "…", $tag$…$tag$) and
 * comments (-- …, /* … *\/) are skipped so semicolons inside them don't split.
 * Statements that are empty or contain only comments are dropped.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let start = 0;
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (c === "'" || c === '"') {
      i = skipQuoted(sql, i, c);
    } else if (c === '-' && sql[i + 1] === '-') {
      const nl = sql.indexOf('\n', i);
      i = nl < 0 ? n : nl;
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
    } else if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const end = sql.indexOf(m[0], i + m[0].length);
        i = end < 0 ? n : end + m[0].length;
      } else i++;
    } else if (c === ';') {
      push(out, sql.slice(start, i));
      start = ++i;
    } else i++;
  }
  push(out, sql.slice(start));
  return out;
}

function skipQuoted(sql: string, i: number, q: string): number {
  let j = i + 1;
  while (j < sql.length) {
    if (sql[j] === q) {
      if (sql[j + 1] === q) j += 2;
      else return j + 1;
    } else j++;
  }
  return sql.length;
}

function push(out: string[], stmt: string): void {
  const trimmed = stmt.trim();
  if (stripLeadingComments(trimmed) !== '') out.push(trimmed);
}

function stripLeadingComments(s: string): string {
  let rest = s.trimStart();
  for (;;) {
    if (rest.startsWith('--')) {
      const nl = rest.indexOf('\n');
      rest = nl < 0 ? '' : rest.slice(nl + 1).trimStart();
    } else if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/');
      rest = end < 0 ? '' : rest.slice(end + 2).trimStart();
    } else return rest;
  }
}

export function isReadOnly(stmt: string): boolean {
  const first = /^[A-Za-z]+/.exec(stripLeadingComments(stmt));
  return first !== null && READ_ONLY.has(first[0].toLowerCase());
}
