import { styleText } from 'node:util';

/** How every command prints its results: aligned tables and labelled lines. */

export type Style = 'bold' | 'dim' | 'red' | 'green' | 'yellow';

/** Text with a style, which only shows in a terminal (and not with NO_COLOR). */
export interface Styled {
  text: string;
  style: Style;
}

export type Cell = string | Styled;

export interface Column {
  title: string;
  align?: 'left' | 'right';
  /** Longer cells are cut to this many characters, ending in `…`. */
  max?: number;
}

const INDENT = '  ';
const GAP = '  ';
const LABEL_WIDTH = 14;

const plain = (cell: Cell): string => (typeof cell === 'string' ? cell : cell.text);
const width = (text: string): number => [...text].length;

export const styled = (text: string, style: Style): Styled => ({ text, style });

/** A count for a table cell; zero is a dim dash, so the other numbers stand out. */
export const countCell = (n: number, style?: Style): Cell => {
  if (n === 0) {
    return styled('–', 'dim');
  }
  return style ? styled(String(n), style) : String(n);
};

function cut(text: string, max = Number.POSITIVE_INFINITY): string {
  return width(text) > max ? `${[...text].slice(0, max - 1).join('')}…` : text;
}

/** An aligned table with a header row and, optionally, a total row under a rule. */
export function table(
  columns: readonly Column[],
  rows: readonly (readonly Cell[])[],
  total?: readonly Cell[],
): string {
  const text = (row: readonly Cell[], i: number) => cut(plain(row[i] ?? ''), columns[i]?.max);
  const all = [columns.map((c) => c.title), ...rows, ...(total ? [total] : [])];
  const widths = columns.map((_, i) => Math.max(...all.map((row) => width(text(row, i)))));
  const line = (row: readonly Cell[], rowStyle?: Style): string =>
    INDENT +
    columns
      .map((column, i) => {
        const value = text(row, i);
        const space = ' '.repeat((widths[i] ?? 0) - width(value));
        const cell = row[i] ?? '';
        const style = typeof cell === 'string' ? rowStyle : cell.style;
        const shown = style && value ? styleText(style, value) : value;
        return column.align === 'right' ? space + shown : shown + space;
      })
      .join(GAP)
      .trimEnd();
  const rule = '─'.repeat(widths.reduce((sum, w) => sum + w, 0) + GAP.length * (widths.length - 1));
  return [
    line(
      columns.map((c) => c.title),
      'bold',
    ),
    ...rows.map((row) => line(row)),
    ...(total ? [INDENT + styleText('dim', rule), line(total, 'bold')] : []),
  ].join('\n');
}

/** Labelled lines; a label with several values lists them under each other, and one with none is left out. */
export function facts(entries: readonly (readonly [string, string | readonly string[]])[]): string {
  return entries
    .flatMap(([label, value]) =>
      (typeof value === 'string' ? [value] : value).map(
        (line, i) =>
          INDENT + styleText('dim', (i === 0 ? label : '').padEnd(LABEL_WIDTH)) + GAP + line,
      ),
    )
    .join('\n');
}

/** Lines such as ` 12 before 2026-10-01`, with the counts aligned. */
export function countLines(counts: Iterable<readonly [string, number]>): string[] {
  const entries = [...counts];
  const digits = Math.max(0, ...entries.map(([, n]) => String(n).length));
  return entries.map(([what, n]) => `${String(n).padStart(digits)} ${what}`);
}

let printed = false;

/** Print blocks of output, skipping empty ones, with a blank line before each but the first. */
export function print(...blocks: readonly string[]): void {
  for (const block of blocks.filter(Boolean)) {
    console.log(printed ? `\n${block}` : block);
    printed = true;
  }
}
