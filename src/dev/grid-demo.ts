import { ResultGrid } from '../ui/grid';

/** Dev-only page used by tests/e2e/grid.spec.ts: 200,000 generated rows × 5 columns. */
export function mountGridDemo(parent: HTMLElement): void {
  parent.style.height = '100vh';
  const grid = new ResultGrid(parent);
  const long = 'x'.repeat(300);
  const rows: unknown[][] = [];
  for (let i = 0; i < 200_000; i++) rows.push([i, `row ${i}`, i * 1.5, i % 7 === 0 ? null : 'EU', `${long}${i}`]);
  grid.setResult(
    [
      { name: 'id', type: 'INTEGER' },
      { name: 'label', type: 'VARCHAR' },
      { name: 'amount', type: 'DOUBLE' },
      { name: 'region', type: 'VARCHAR' },
      { name: 'notes', type: 'VARCHAR' },
    ],
    rows,
  );
}
