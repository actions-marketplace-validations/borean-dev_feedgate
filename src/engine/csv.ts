export class InputError extends Error {}
export interface Issue {
  code: string;
  message: string;
  row: number; // Logical record, including the header
  line: number; // Physical source line where the record starts
  column: number;
  field?: string;
}
export interface Row {
  cells: string[];
  line: number;
}
export interface Feed {
  headers: string[];
  rows: Row[];
  issues: Issue[];
  delimiter: string;
  bom: boolean;
}
const delimiters = [',', ';', '\t', '|'];
const control = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;

// Buffer just the first logical record to sniff separators. Quote parity also
// works for doubled quotes split across chunks.
export class CsvParser {
  private prefix = '';
  private counts = [0, 0, 0, 0];
  private sniffQuoted = false;
  private feed: Feed = { headers: [], rows: [], issues: [], delimiter: '', bom: false };
  private line = 1;
  private start = 1;
  private cells: string[] = [];
  private value = '';
  private state: 'start' | 'plain' | 'quoted' | 'after' = 'start';
  private cr = false;
  private totalCells = 0;
  constructor(
    private limit = Infinity,
    private maxCells = Infinity,
  ) {}

  write(chunk: string) {
    if (!chunk) return;
    if (this.feed.delimiter) return this.consume(chunk);
    if (!this.prefix && !this.feed.bom && chunk[0] === '\ufeff') {
      this.feed.bom = true;
      chunk = chunk.slice(1);
    }
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      if (c === '"') this.sniffQuoted = !this.sniffQuoted;
      if (this.sniffQuoted) continue;
      if (c === '\r' || c === '\n') {
        this.detect();
        return this.consume(chunk);
      }
      const d = delimiters.indexOf(c);
      if (d >= 0) this.counts[d]++;
    }
    this.prefix += chunk;
  }
  private detect() {
    this.feed.delimiter = delimiters[this.counts.indexOf(Math.max(...this.counts))];
    this.consume(this.prefix);
    this.prefix = '';
  }
  private error(code: string, message: string, column = this.cells.length + 1) {
    const { rows, headers, issues } = this.feed;
    if (issues.length >= 100_000) throw new InputError('Too many CSV errors. Fix the structure first.');
    issues.push({
      code,
      message,
      row: headers.length ? rows.length + 2 : 1,
      column,
      line: this.start,
      field: headers[column - 1],
    });
  }
  private field() {
    if (++this.totalCells > this.maxCells || this.cells.length >= 4096)
      throw new InputError('CSV cell or column limit exceeded');
    if (control.test(this.value) || (this.feed.delimiter !== '\t' && this.value.includes('\t')))
      this.error('control_character', 'Control character in field');
    this.cells.push(this.value);
    this.value = '';
    this.state = 'start';
  }
  private record() {
    const { headers, rows } = this.feed;
    this.field();
    if (this.cells.every((cell) => !cell.trim())) this.error('empty_row', 'Empty record', 1);
    if (!headers.length) {
      const names = new Set<string>();
      this.cells.forEach((name, i) => {
        if (!name.trim()) this.error('empty_header', 'Missing column name', i + 1);
        if (names.has(name)) this.error('duplicate_header', 'Duplicate column header', i + 1);
        names.add(name);
      });
      this.feed.headers = this.cells;
    } else {
      if ((rows.length + 1) * headers.length > this.maxCells)
        throw new InputError('CSV cell limit exceeded');
      if (rows.length >= this.limit) throw new InputError(`Feed exceeds ${this.limit} data rows`);
      if (this.cells.length !== headers.length)
        this.error(
          'column_count',
          `Expected ${headers.length} fields, found ${this.cells.length}`,
          Math.min(headers.length, this.cells.length) + 1,
        );
      rows.push({ cells: this.cells, line: this.start });
    }
    this.cells = [];
  }
  private consume(text: string) {
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      const paired = this.cr && c === '\n';
      this.cr = c === '\r';
      const newline = this.cr || c === '\n';
      if (newline && !paired) this.line++;
      if (this.state === 'quoted') {
        if (c === '"') this.state = 'after';
        else this.value += c;
      } else if (paired) continue;
      else if (newline) {
        this.record();
        this.start = this.line;
      } else if (c === this.feed.delimiter) this.field();
      else if (c === '"' && this.state !== 'plain') {
        if (this.state === 'after') this.value += '"';
        this.state = 'quoted';
      } else {
        if (this.state === 'after' || c === '"')
          this.error('unexpected_quote', 'Unexpected quote or text after closing quote');
        this.state = 'plain';
        this.value += c;
      }
    }
  }
  finish(): Feed {
    if (!this.feed.delimiter) this.detect();
    if (this.state === 'quoted') this.error('unclosed_quote', 'Unclosed quoted field');
    if (this.state !== 'start' || this.cells.length) this.record();
    if (!this.feed.headers.length) this.error('empty_feed', 'Missing CSV header');
    return this.feed;
  }
}
export function parse(csv: string, limit = Infinity, maxCells = Infinity) {
  const parser = new CsvParser(limit, maxCells);
  parser.write(csv);
  return parser.finish();
}
