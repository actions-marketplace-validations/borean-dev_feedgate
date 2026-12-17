import { InputError, type Feed } from './csv';

const types = ['string', 'integer', 'decimal', 'boolean', 'iso_date', 'email', 'uuid', 'enum'] as const;
export interface Rule {
  type: (typeof types)[number];
  required?: boolean;
  nullable?: boolean;
  regex?: string;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  values?: string[];
}
export interface ForeignKey {
  columns: string[];
  file: string;
  references: string[];
}
export interface Contract {
  columns: Record<string, Rule>;
  primaryKey?: string[] | string;
  foreignKeys?: ForeignKey[];
  allowExtra?: boolean;
  drift?: { rowDrop?: number; nullSpike?: number };
}
function requireRule(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InputError(`Invalid contract: ${message}`);
}
function object(value: unknown, keys?: string[]): asserts value is Record<string, unknown> {
  requireRule(value && typeof value === 'object' && !Array.isArray(value), 'expected an object');
  if (keys)
    for (const key of Object.keys(value)) requireRule(keys.includes(key), `unknown option ${key}`);
}
function names(value: unknown, columns?: object): asserts value is string[] {
  requireRule(
    Array.isArray(value) &&
      value.length &&
      new Set(value).size === value.length &&
      value.every(
        (name) => typeof name === 'string' && name.trim() && (!columns || Object.hasOwn(columns, name)),
      ),
    'invalid key columns',
  );
}
export function contract(input: unknown): Contract {
  object(input, ['columns', 'primaryKey', 'foreignKeys', 'allowExtra', 'drift']);
  object(input.columns);
  requireRule(Object.keys(input.columns).length, 'columns cannot be empty');
  requireRule(
    input.allowExtra === undefined || typeof input.allowExtra === 'boolean',
    'allowExtra must be boolean',
  );
  for (const [name, r] of Object.entries(input.columns)) {
    object(r, [
      'type',
      'required',
      'nullable',
      'regex',
      'min',
      'max',
      'minLength',
      'maxLength',
      'values',
    ]);
    requireRule(name.trim() && types.some((t) => t === r.type), `unknown type or empty name: ${name}`);
    for (const k of ['required', 'nullable'])
      requireRule(r[k] === undefined || typeof r[k] === 'boolean', `${name}.${k} must be boolean`);
    if (r.type === 'enum')
      requireRule(
        Array.isArray(r.values) && r.values.length && r.values.every((v) => typeof v === 'string'),
        `${name} needs enum values`,
      );
    else requireRule(r.values === undefined, 'values requires enum');
    if (r.regex !== undefined) {
      requireRule(typeof r.regex === 'string' && r.regex.length <= 512, 'invalid regex');
      try {
        new RegExp(r.regex, 'u');
      } catch {
        throw new InputError(`Invalid regex for ${name}`);
      }
    }
    for (const k of ['min', 'max'])
      if (k in r)
        requireRule(
          Number.isFinite(r[k]) && (r.type === 'decimal' || r.type === 'integer'),
          `invalid ${name}.${k}`,
        );
    for (const k of ['minLength', 'maxLength'])
      if (k in r) requireRule(Number.isSafeInteger(r[k]) && Number(r[k]) >= 0, `invalid ${name}.${k}`);
    requireRule(
      !(Number(r.min) > Number(r.max) || Number(r.minLength) > Number(r.maxLength)),
      `reversed bounds for ${name}`,
    );
  }
  if (input.primaryKey !== undefined)
    names(typeof input.primaryKey === 'string' ? [input.primaryKey] : input.primaryKey, input.columns);
  if (input.foreignKeys !== undefined) {
    requireRule(Array.isArray(input.foreignKeys), 'foreignKeys must be an array');
    for (const fk of input.foreignKeys) {
      object(fk, ['columns', 'file', 'references']);
      names(fk.columns, input.columns);
      names(fk.references);
      requireRule(
        fk.columns.length === fk.references.length && typeof fk.file === 'string' && fk.file.trim(),
        'invalid foreign key',
      );
    }
  }
  if (input.drift !== undefined) {
    object(input.drift, ['rowDrop', 'nullSpike']);
    for (const v of Object.values(input.drift))
      requireRule(typeof v === 'number' && v >= 0 && v <= 1, 'drift thresholds must be fractions');
  }
  return input as unknown as Contract;
}
const patterns = {
  integer: /^[+-]?\d+$/,
  decimal: /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/,
  boolean: /^(true|false|0|1)$/i,
  iso_date: /^\d{4}-\d\d-\d\d$/,
  email: /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/,
  uuid: /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i,
};
function matches(type: keyof typeof patterns, value: string) {
  if (!patterns[type].test(value)) return false;
  if (type === 'iso_date') {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
  }
  return true;
}
export function compile(rule: Rule) {
  const pattern = rule.regex === undefined ? null : new RegExp(rule.regex, 'u');
  const choices = rule.values && new Set(rule.values);
  return (value: string) => {
    if (!value) return rule.nullable ? null : 'Null value not allowed';
    if (choices && !choices.has(value)) return 'Not an allowed enum value';
    if (rule.type !== 'enum' && rule.type !== 'string' && !matches(rule.type, value))
      return `Expected ${rule.type}`;
    if (rule.min !== undefined && Number(value) < rule.min) return `Below minimum ${rule.min}`;
    if (rule.max !== undefined && Number(value) > rule.max) return `Above maximum ${rule.max}`;
    if (rule.minLength !== undefined || rule.maxLength !== undefined) {
      let length = 0;
      for (const _ of value) length++;
      if (rule.minLength !== undefined && length < rule.minLength)
        return `Shorter than ${rule.minLength}`;
      if (rule.maxLength !== undefined && length > rule.maxLength)
        return `Longer than ${rule.maxLength}`;
    }
    if (pattern && !pattern.test(value)) return 'Regex mismatch';
    return null;
  };
}
export function infer(feed: Feed): Contract {
  const columns: Record<string, Rule> = Object.create(null);
  const candidates = ['integer', 'decimal', 'boolean', 'iso_date', 'email', 'uuid'] as const;
  feed.headers.forEach((name, index) => {
    if (!name.trim() || Object.hasOwn(columns, name)) return;
    const values = feed.rows.map((row) => row.cells[index]).filter(Boolean);
    const type =
      candidates.find((t) => values.length && values.every((value) => matches(t, value))) ?? 'string';
    const rule: Rule = { type, required: true, nullable: values.length !== feed.rows.length };
    if (type === 'string' && values.length >= 4) {
      const choices = new Set(values);
      if (choices.size <= Math.min(20, values.length / 2)) {
        rule.type = 'enum';
        rule.values = Array.from(choices);
      }
    }
    columns[name] = rule;
  });
  return { columns };
}
