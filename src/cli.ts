#!/usr/bin/env bun
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { contract, infer } from './engine/contract';
import { CsvParser, type Feed } from './engine/csv';
import { sarif, split, text } from './engine/export';
import { validate, type Report } from './engine/validate';

const usage = `feedgate infer <file.csv> [-o contract.json]
feedgate check <file.csv> (--contract contract.json | --workspace name)
  [--baseline prev.csv] [--ref name=path.csv ...] [--format text|json|sarif] [--out-dir dir]`;
async function readFeed(path: string) {
  const parser = new CsvParser();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  for await (const chunk of Bun.file(path).stream())
    parser.write(decoder.decode(chunk, { stream: true }));
  parser.write(decoder.decode());
  return parser.finish();
}
async function main() {
  const { positionals, values } = parseArgs({
    args: Bun.argv.slice(2),
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      contract: { type: 'string' },
      baseline: { type: 'string' },
      format: { type: 'string', default: 'text' },
      'out-dir': { type: 'string' },
      ref: { type: 'string', multiple: true },
      workspace: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(usage);
    return 0;
  }
  const [command, file] = positionals;
  if (positionals.length !== 2) throw new Error(usage);
  if (command === 'infer') {
    const feed = await readFeed(file);
    if (feed.issues.length)
      throw new Error(`Cannot infer: row ${feed.issues[0].row}: ${feed.issues[0].message}`);
    const json = JSON.stringify(infer(feed), null, 2) + '\n';
    await Bun.write(values.output ?? Bun.stdout, json);
    return 0;
  }
  if (
    command !== 'check' ||
    !!values.contract === !!values.workspace ||
    !['text', 'json', 'sarif'].includes(values.format!)
  )
    throw new Error(usage);
  const refs: Record<string, string> = Object.create(null);
  for (const arg of values.ref ?? []) {
    const split = arg.indexOf('=');
    if (split < 1 || split === arg.length - 1) throw new Error('Use --ref name=path.csv');
    refs[arg.slice(0, split)] = arg.slice(split + 1);
  }
  let report: Report;
  let files: { valid: string; rejected: string } | undefined;
  const dir = values['out-dir'];
  if (values.workspace) {
    if (!Bun.env.FEEDGATE_URL || !Bun.env.FEEDGATE_API_KEY)
      throw new Error('Set FEEDGATE_URL and FEEDGATE_API_KEY');
    const references: Record<string, string> = Object.create(null);
    for (const [name, path] of Object.entries(refs)) references[name] = await Bun.file(path).text();
    const response = await fetch(new URL('/api/check', Bun.env.FEEDGATE_URL), {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${Bun.env.FEEDGATE_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: values.workspace,
        csv: await Bun.file(file).text(),
        references,
        baseline: values.baseline ? await Bun.file(values.baseline).text() : undefined,
        split: !!dir,
      }),
    });
    if (!response.ok)
      throw new Error(`Workspace check failed (${response.status}): ${await response.text()}`);
    ({ report, files } = await response.json());
  } else {
    const schema = contract(await Bun.file(values.contract!).json());
    const references: Record<string, Feed> = Object.create(null);
    for (const [name, path] of Object.entries(refs)) references[name] = await readFeed(path);
    const feed = await readFeed(file);
    report = validate(
      feed,
      schema,
      values.baseline ? await readFeed(values.baseline) : undefined,
      references,
    );
    if (dir) files = split(feed, report);
  }
  const output =
    values.format === 'text'
      ? text(report)
      : JSON.stringify(values.format === 'sarif' ? sarif(report, file) : report, null, 2);
  await Bun.write(values.output ?? Bun.stdout, output + '\n');
  if (dir && files) {
    await mkdir(dir, { recursive: true });
    await Promise.all([
      Bun.write(join(dir, 'valid.csv'), files.valid),
      Bun.write(join(dir, 'rejected.csv'), files.rejected),
    ]);
  }
  return report.ok ? 0 : 1;
}
try {
  process.exitCode = await main();
} catch (e) {
  console.error(e instanceof Error ? e.message : 'Validation failed');
  process.exitCode = 2;
}
