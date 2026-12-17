import type { Contract } from './contract';
import { InputError, type Feed, type Issue } from './csv';

function nullRate(feed: Feed, index: number) {
  if (!feed.rows.length) return 0;
  let empty = 0;
  for (const row of feed.rows) if (!row.cells[index]) empty++;
  return empty / feed.rows.length;
}
const pct = (rate: number) => `${(rate * 100).toFixed(1)}%`;
export function compare(before: Feed, after: Feed, schema: Contract) {
  const issues: Issue[] = [];
  const old = new Map(before.headers.map((name, i) => [name, i]));
  const current = new Map(after.headers.map((name, i) => [name, i]));
  const missing = before.headers.filter((h) => !current.has(h));
  const added = new Set(after.headers.filter((h) => !old.has(h)));
  function flag(code: string, message: string, field?: string) {
    if (issues.length >= 100_000)
      throw new InputError('Too many drift events; validate a smaller sample');
    issues.push({
      code,
      message,
      field,
      row: 1,
      line: 1,
      column: field ? (current.get(field) ?? 0) + 1 : 1,
    });
  }
  // Pair unique identical column samples. A lone substitution at the same
  // position is only a candidate, never a silent mapping of contract fields.
  const sample = (feed: Feed, i: number) =>
    JSON.stringify(feed.rows.slice(0, 10).map((r) => r.cells[i]));
  const samples = new Map<string, string | null>();
  for (const name of added) {
    const key = sample(after, current.get(name)!);
    samples.set(key, samples.has(key) ? null : name);
  }
  for (const name of missing) {
    const i = old.get(name)!;
    const candidate = samples.get(sample(before, i));
    const next =
      candidate && added.has(candidate)
        ? candidate
        : missing.length === 1 && added.size === 1 && added.has(after.headers[i])
          ? after.headers[i]
          : undefined;
    if (next) {
      flag('renamed_column', `Possible rename: ${name} → ${next}`, next);
      added.delete(next);
    } else flag('missing_column', `Removed column: ${name}`, name);
  }
  for (const name of added) flag('extra_column', `New column: ${name}`, name);
  const drop = 1 - after.rows.length / before.rows.length;
  if (drop > (schema.drift?.rowDrop ?? 0.2) + 1e-12)
    flag('row_drop', `Row count fell ${pct(drop)} (${before.rows.length} → ${after.rows.length})`);
  for (const [name, i] of current) {
    const j = old.get(name);
    if (j === undefined) continue;
    const previous = nullRate(before, j);
    const now = nullRate(after, i);
    if (now - previous > (schema.drift?.nullSpike ?? 0.1) + 1e-12)
      flag('null_spike', `Null rate rose from ${pct(previous)} to ${pct(now)}`, name);
    const rule = schema.columns[name];
    if (rule?.type !== 'enum') continue;
    const known = new Set(before.rows.map((row) => row.cells[j]));
    for (const row of after.rows) {
      const value = row.cells[i];
      if (value && !known.has(value)) {
        flag('enum_added', `New enum value: ${value}`, name);
        known.add(value);
      }
    }
  }
  return issues;
}
