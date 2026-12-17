import { compile, type Contract } from './contract';
import { InputError, type Feed, type Issue } from './csv';
import { compare } from './drift';

export interface Report {
  ok: boolean;
  headers: string[];
  delimiter: string;
  bom: boolean;
  total: number;
  valid: number;
  rejected: number;
  issues: Issue[];
  drift: Issue[];
}
function tuple(indices: number[], cells: string[]) {
  return indices.length === 1 ? cells[indices[0]] : JSON.stringify(indices.map((i) => cells[i]));
}
export function validate(
  feed: Feed,
  schema: Contract,
  baseline?: Feed,
  references: Record<string, Feed> = {},
): Report {
  const { headers, rows, bom, delimiter } = feed;
  const issues = feed.issues.slice();
  const positions = new Map(headers.map((name, i) => [name, i]));
  const checks: { index: number; check: (value: string) => string | null }[] = [];
  for (const [field, rule] of Object.entries(schema.columns)) {
    const index = positions.get(field);
    if (index !== undefined) checks.push({ index, check: compile(rule) });
    else if (rule.required !== false)
      issues.push({
        row: 1,
        line: 1,
        column: 1,
        field,
        code: 'missing_column',
        message: 'Required column absent',
      });
  }
  if (!schema.allowExtra)
    headers.forEach((field, i) => {
      if (!Object.hasOwn(schema.columns, field))
        issues.push({
          row: 1,
          line: 1,
          column: i + 1,
          field,
          code: 'extra_column',
          message: 'Unexpected column',
        });
    });
  const pk = typeof schema.primaryKey === 'string' ? [schema.primaryKey] : (schema.primaryKey ?? []);
  const indices = (names: string[]) =>
    names.map((name) => {
      const index = positions.get(name);
      if (index === undefined && schema.columns[name].required === false) {
        issues.push({
          row: 1,
          line: 1,
          column: 1,
          field: name,
          code: 'missing_column',
          message: 'Missing key column',
        });
      }
      return index ?? -1;
    });
  const primary = indices(pk);
  const seen = new Map<string, number>();
  const foreign = (schema.foreignKeys ?? []).map((fk) => {
    if (!Object.hasOwn(references, fk.file)) throw new InputError(`Missing reference: ${fk.file}`);
    const ref = references[fk.file];
    const target = fk.references.map((name) => ref.headers.indexOf(name));
    if (ref.issues.length || target.includes(-1))
      throw new InputError(`Malformed reference or missing target column: ${fk.file}`);
    const keys = new Set<string>();
    for (const row of ref.rows)
      if (target.every((i) => row.cells[i])) keys.add(tuple(target, row.cells));
    return { indices: indices(fk.columns), file: fk.file, keys };
  });
  const badHeader = issues.some((issue) => issue.row === 1);
  const rejected = new Set(issues.filter((i) => i.row > 1).map((i) => i.row));
  rows.forEach(({ cells, line }, i) => {
    const row = i + 2;
    function flag(index: number, code: string, message: string) {
      if (issues.length >= 100_000) throw new InputError('Too many errors; validate a smaller sample');
      rejected.add(row);
      issues.push({ row, line, column: index + 1, field: headers[index], code, message });
    }
    for (const { index, check } of checks) {
      if (index >= cells.length) continue;
      const message = check(cells[index]);
      if (message) flag(index, 'invalid_value', message);
    }
    if (primary.length && !primary.includes(-1)) {
      const empty = primary.find((index) => !cells[index]);
      if (empty !== undefined) flag(empty, 'null_key', 'Primary key cannot be null');
      else {
        const key = tuple(primary, cells);
        const first = seen.get(key);
        if (first)
          flag(primary[0], 'duplicate_key', `Duplicate primary key; first seen on row ${first}`);
        else seen.set(key, row);
      }
    }
    for (const fk of foreign) {
      if (fk.indices.every((index) => cells[index]) && !fk.keys.has(tuple(fk.indices, cells)))
        flag(fk.indices[0], 'foreign_key', `No match in ${fk.file}`);
    }
  });
  if (baseline?.issues.length)
    throw new InputError(
      `Malformed baseline at row ${baseline.issues[0].row}: ${baseline.issues[0].message}`,
    );
  const drift = baseline ? compare(baseline, feed, schema) : [];
  issues.sort((a, b) => a.row - b.row || a.column - b.column);
  const valid = badHeader ? 0 : rows.length - rejected.size;
  return {
    ok: !issues.length && !drift.length,
    headers,
    delimiter,
    bom,
    total: rows.length,
    valid,
    rejected: rows.length - valid,
    issues,
    drift,
  };
}
