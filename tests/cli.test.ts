import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('CLI infer, passing and failing checks, SARIF, references, baseline and split files', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'fg-'));
  const cli = (...args: string[]) =>
    Bun.spawnSync([process.execPath, join(import.meta.dir, '../src/cli.ts'), ...args], { cwd });
  try {
    await Bun.write(join(cwd, 'good.csv'), 'id,name\n1,One\n2,Two');
    await Bun.write(join(cwd, 'bad.csv'), 'id,name\nX,One');
    expect(cli('infer', 'good.csv', '-o', 'rules.json').exitCode).toBe(0);
    const schema = await Bun.file(join(cwd, 'rules.json')).json();
    expect(schema.columns.id.type).toBe('integer');
    const good = cli('check', 'good.csv', '--contract', 'rules.json');
    expect(good.exitCode).toBe(0);
    expect(good.stdout.toString()).toContain('PASS');
    const bad = cli(
      'check',
      'bad.csv',
      '--contract',
      'rules.json',
      '--format',
      'sarif',
      '--baseline',
      'good.csv',
      '--out-dir',
      'out',
    );
    expect(bad.exitCode).toBe(1);
    const result = JSON.parse(bad.stdout.toString());
    expect(result.version).toBe('2.1.0');
    expect(result.runs[0].results.map((r: { ruleId: string }) => r.ruleId)).toEqual([
      'invalid_value',
      'row_drop',
    ]);
    expect(await Bun.file(join(cwd, 'out/valid.csv')).text()).toBe('id,name\r\n');
    expect(await Bun.file(join(cwd, 'out/rejected.csv')).text()).toContain('Expected integer');
    schema.foreignKeys = [{ columns: ['id'], file: 'ref', references: ['id'] }];
    await Bun.write(join(cwd, 'rules.json'), JSON.stringify(schema));
    expect(cli('check', 'good.csv', '--contract', 'rules.json').exitCode).toBe(2);
    const fk = cli(
      'check',
      'good.csv',
      '--contract',
      'rules.json',
      '--ref',
      'ref=bad.csv',
      '--format',
      'json',
    );
    expect(fk.exitCode).toBe(1);
    expect(JSON.parse(fk.stdout.toString()).rejected).toBe(2);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
