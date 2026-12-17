import { expect, test } from 'bun:test';
import { CsvParser, parse } from '../src/engine/csv';
import { contract, infer, type Contract } from '../src/engine/contract';
import { validate } from '../src/engine/validate';
import { split, sarif } from '../src/engine/export';

for (const d of [',', ';', '|', '\t'])
  test(`streaming ${JSON.stringify(d)}: BOM, escaped quotes, quoted CRLF and trailing empty cell`, () => {
    const parser = new CsvParser();
    for (const c of `\ufeff"a,b"${d}b${d}c\r\n1${d}"hello ""world""\r\n!"${d}\r\n2${d}3${d}4\r\n`)
      parser.write(c);
    expect(parser.finish()).toEqual({
      delimiter: d,
      bom: true,
      headers: ['a,b', 'b', 'c'],
      rows: [
        { line: 2, cells: ['1', 'hello "world"\r\n!', ''] },
        { line: 4, cells: ['2', '3', '4'] },
      ],
      issues: [],
    });
  });

test('structural errors are located and bad headers quarantine the entire feed', () => {
  const feed = parse('id,id\n1,2\n\n3,\x00\n4,5,6\n7,"oops\n8,9');
  expect(feed.issues.map((x) => [x.code, x.row, x.column])).toEqual([
    ['duplicate_header', 1, 2],
    ['empty_row', 3, 1],
    ['column_count', 3, 2],
    ['control_character', 4, 2],
    ['column_count', 5, 3],
    ['unclosed_quote', 6, 2],
  ]);
  const report = validate(feed, infer(feed));
  expect(report.valid).toBe(0);
  expect(parse(split(feed, report).rejected).rows[3].cells.slice(0, 3)).toEqual(['4', '5', '["6"]']);
  expect(parse('a,b\nx"y,"z"w').issues.map((i) => i.code)).toEqual([
    'unexpected_quote',
    'unexpected_quote',
  ]);
  expect(parse('').issues[0].code).toBe('empty_feed');
});

test('types, real calendar dates, regex, lengths, nullable and numeric bounds', () => {
  const schema = contract({
    columns: {
      id: { type: 'integer', min: 1, max: 3 },
      price: { type: 'decimal', min: 0, max: 10 },
      active: { type: 'boolean' },
      date: { type: 'iso_date' },
      email: { type: 'email' },
      uuid: { type: 'uuid' },
      status: { type: 'enum', values: ['open'] },
      sku: { type: 'string', regex: '^A', minLength: 2, maxLength: 3 },
      note: { type: 'string', nullable: true },
      optional: { type: 'string', required: false },
    },
  });
  const good =
    'id,price,active,date,email,uuid,status,sku,note\n1,9.99,false,2024-02-29,a@b.co,e5dc24d2-beef-4ffe-aaff-123456789abc,open,A1,';
  expect(validate(parse(good), schema).ok).toBe(true);
  const report = validate(
    parse(
      good +
        '\n1.1,12,trueish,2023-02-29,x,x,pending,B1,\n4,-1,0,2023-13-01,x,x,,A,\n0,1e5,0,,x,x,,A234,',
    ),
    schema,
  );
  expect(report.issues.filter((i) => i.row === 3).map((i) => i.column)).toEqual([
    1, 2, 3, 4, 5, 6, 7, 8,
  ]);
  expect(report.issues.filter((i) => i.field === 'sku').map((i) => i.message)).toEqual([
    'Regex mismatch',
    'Shorter than 2',
    'Longer than 3',
  ]);
  expect(report.issues.filter((i) => i.field === 'price').map((i) => i.message)).toEqual([
    'Above maximum 10',
    'Below minimum 0',
    'Expected decimal',
  ]);
  expect(report.valid).toBe(1);
  expect(validate(parse('price,new\n2,x'), schema).issues.map((i) => i.code)).toContain(
    'missing_column',
  );
  expect(validate(parse('id,x\n1,x'), { columns: { id: { type: 'integer' } } }).issues[0].code).toBe(
    'extra_column',
  );
  expect(
    validate(parse('id,x\n1,x'), { columns: { id: { type: 'integer' } }, allowExtra: true }).ok,
  ).toBe(true);
});

test('invalid rules fail closed and prototype names are data', () => {
  for (const rule of [
    { type: 'bool' },
    { type: 'string', regex: '[' },
    { type: 'enum' },
    { type: 'decimal', min: 4, max: 2 },
    { type: 'integer', require: true },
  ])
    expect(() => contract({ columns: { x: rule } })).toThrow();
  expect(() => contract({ columns: { x: { type: 'string' } }, primaryKey: 'missing' })).toThrow();
  const feed = parse('__proto__,constructor\na,1\nb,2');
  expect(validate(feed, contract(infer(feed))).ok).toBe(true);
});

test('single and composite primary keys reject empty and repeated tuples without separator collisions', () => {
  const feed = parse('a,b\nx|y,z\nx,y|z\nx|y,z\nx,z\n,z');
  const schema: Contract = {
    columns: { a: { type: 'string', nullable: true }, b: { type: 'string' } },
    primaryKey: ['a', 'b'],
  };
  expect(validate(feed, schema).issues.map((i) => [i.row, i.code])).toEqual([
    [4, 'duplicate_key'],
    [6, 'null_key'],
  ]);
  expect(validate(feed, { ...schema, primaryKey: 'a' }).rejected).toBe(3);
});

test('foreign keys match target column order, do not accept malformed or absent references', () => {
  const feed = parse('item,site\nA,1\nA,2\nB,1');
  const schema = contract({
    ...infer(feed),
    foreignKeys: [{ columns: ['site', 'item'], file: 'stock', references: ['warehouse', 'sku'] }],
  });
  expect(() => validate(feed, schema)).toThrow('Missing reference');
  expect(() => validate(feed, schema, undefined, { stock: parse('warehouse,sku\nA') })).toThrow(
    'Malformed',
  );
  const result = validate(feed, schema, undefined, { stock: parse('sku,warehouse\nA,1\nB,1') });
  expect(result.issues).toEqual([expect.objectContaining({ code: 'foreign_key', row: 3, column: 2 })]);
});

test('baseline drift distinguishes rename, removal, addition, drops, spikes and new enum values', () => {
  const old = parse(
    'sku,price,old,region,status\nA,1,old,EU,on\nB,2,old,EU,on\nC,3,old,US,on\nD,4,old,US,on',
  );
  const current = parse('sku,price,new,region,status\nA,1,new,,on\nB,2,new,EU,off');
  const schema = infer(current);
  schema.columns.status = { type: 'enum', values: ['on', 'off'] };
  const report = validate(current, schema, old);
  expect(report.ok).toBe(false);
  expect(report.valid).toBe(2);
  expect(report.drift.map((i) => i.code)).toEqual([
    'renamed_column',
    'row_drop',
    'null_spike',
    'enum_added',
  ]);
  expect(
    validate(current, { ...schema, drift: { rowDrop: 0.5, nullSpike: 0.5 } }, old).drift.map(
      (i) => i.code,
    ),
  ).toEqual(['renamed_column', 'enum_added']);
  const change = parse('sku,cost,new\nA,1,X\nB,2,Y\nC,3,Z\nD,4,Q');
  expect(validate(change, infer(change), old).drift.map((i) => i.code)).toEqual([
    'renamed_column',
    'missing_column',
    'missing_column',
    'missing_column',
    'extra_column',
  ]);
  expect(() => validate(current, schema, parse('a,b\n1'))).toThrow('Malformed baseline');
});

test('safe split neutralizes formulas in both outputs and SARIF locates physical lines', () => {
  const feed = parse(
    'id,note\n1,"=SUM(2,3)"\n2,"hello\nworld"\nx,  +cmd\nx,@cmd\nx,-cmd\nx,\t=cmd\nx,\r=cmd',
  );
  const report = validate(feed, { columns: { id: { type: 'integer' }, note: { type: 'string' } } });
  const out = split(feed, report);
  expect(parse(out.valid).rows[0].cells[1]).toBe("'=SUM(2,3)");
  const rejected = parse(out.rejected);
  expect(rejected.headers).toEqual(['id', 'note', '_errors']);
  expect(rejected.rows.slice(0, 4).map((r) => r.cells[1])).toEqual([
    "'  +cmd",
    "'@cmd",
    "'-cmd",
    "'\t=cmd",
  ]);
  expect(rejected.rows[0].cells[2]).toContain('Expected integer');
  expect(sarif(report, 'a b.csv').runs[0].results[0].locations[0].physicalLocation).toEqual({
    artifactLocation: { uri: 'a%20b.csv' },
    region: { startLine: 5 },
  });
});

test('5,000 records exclude header; a quoted newline does not consume the next record', () => {
  const csv = 'id\n' + '"a\nb"\n'.repeat(5000);
  expect(parse(csv, 5000).rows).toHaveLength(5000);
  expect(() => parse(csv + 'extra', 5000)).toThrow('5000');
});
