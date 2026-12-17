import type { Feed } from './csv';
import type { Report } from './validate';

function escapeCell(value: string) {
  if (/^[\t\n\r]|^[\s\x00-\x1f]*[=+@\-＝＋＠－]/u.test(value)) value = "'" + value;
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}
const record = (cells: string[]) => cells.map(escapeCell).join(',') + '\r\n';
export function split(feed: Feed, report: Report) {
  const errors = new Map<number, string[]>();
  for (const issue of report.issues) {
    if (!errors.has(issue.row)) errors.set(issue.row, []);
    errors.get(issue.row)!.push(`${issue.code} [${issue.column}]: ${issue.message}`);
  }
  const headers = feed.headers;
  // Keep surplus fields without moving _errors to a different index per row.
  const overflow = feed.rows.some((r) => r.cells.length > headers.length);
  const rejectedHeaders = headers.map((name) =>
    name === '_errors' || name === '_overflow' ? `source${name}` : name,
  );
  if (overflow) rejectedHeaders.push('_overflow');
  rejectedHeaders.push('_errors');
  let valid = record(headers);
  let rejected = record(rejectedHeaders);
  feed.rows.forEach(({ cells }, i) => {
    const messages = errors.get(i + 2);
    if (!errors.has(1) && !messages) valid += record(cells);
    else {
      const row = headers.map((_, index) => cells[index] ?? '');
      if (overflow)
        row.push(cells.length > headers.length ? JSON.stringify(cells.slice(headers.length)) : '');
      row.push(
        [errors.has(1) ? 'Invalid header (see report)' : '', ...(messages ?? [])]
          .filter(Boolean)
          .join('; '),
      );
      rejected += record(row);
    }
  });
  return { valid, rejected };
}
export function sarif(report: Report, file: string) {
  const uri = file.split('/').map(encodeURIComponent).join('/');
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: { driver: { name: 'FeedGate', semanticVersion: '1.0.0' } },
        results: [...report.issues, ...report.drift].map((issue) => ({
          ruleId: issue.code,
          level: 'error',
          message: {
            text: `Record ${issue.row}, column ${issue.column}${issue.field ? ` (${issue.field})` : ''}: ${issue.message}`,
          },
          locations: [
            { physicalLocation: { artifactLocation: { uri }, region: { startLine: issue.line } } },
          ],
        })),
      },
    ],
  };
}
export function text(report: Report) {
  return [
    `${report.ok ? 'PASS' : 'FAIL'}: ${report.valid} valid, ${report.rejected} rejected, ${report.drift.length} drift alerts`,
    ...[...report.issues, ...report.drift].map(
      (i) =>
        `Row ${i.row}, column ${i.column}${i.field ? ` (${i.field})` : ''}: ${i.code}: ${i.message}`,
    ),
  ].join('\n');
}
