/**
 * @fileoverview Lossless field/value rendering for source-controlled response schemas.
 * @module services/drought/format
 */
function backtickDelimiter(value: string, minimum: number): string {
  let length = minimum;
  for (const [run] of value.matchAll(/`+/g)) length = Math.max(length, run.length + 1);
  return '`'.repeat(length);
}
/** Isolate untrusted text from Markdown, sizing the fence beyond every embedded run. */
export function fenced(value: string): string {
  const fence = backtickDelimiter(value, 3);
  return `${fence}\n${value}\n${fence}`;
}
function isUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https:\/\/[^\s<>]+$/.test(value);
}
function urlLink(value: string, label: string, table = false): string {
  let target = value.replaceAll('\\', '\\\\').replaceAll('&', '&amp;');
  if (table) target = target.replaceAll('|', '\\|');
  return `[${label}](<${target}>)`;
}
/** Keep every value that Markdown could interpret inside a JSON code span. */
function jsonCell(value: unknown): string {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new TypeError('Table values must be JSON-serializable.');
  const delimiter = backtickDelimiter(encoded, 1);
  return `${delimiter} ${encoded.replaceAll('|', '\\|')} ${delimiter}`;
}
/** Build an ordered table for JSON object rows, falling back to exact JSON for columnless rows. */
export function renderTable(
  rows: Record<string, unknown>[],
  columnUnit?: (column: string, rows: Record<string, unknown>[]) => string,
  snapshots = false,
): string {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  if (!columns.length) return fenced(JSON.stringify(rows));
  const header = columns.map((column) => {
    const unit = columnUnit?.(column, rows);
    return `${jsonCell(column)}${unit ? ` (${unit})` : ''}`;
  });
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => {
      const cells = columns.map((column) => {
        if (!Object.hasOwn(row, column)) return '';
        const value = row[column];
        if (!isUrl(value)) return jsonCell(value);
        return snapshots && column === 'mapImageUrl'
          ? `!${urlLink(value, 'Drought Monitor map', true)}`
          : urlLink(value, 'Link', true);
      });
      return `| ${cells.join(' | ')} |`;
    }),
  ];
  return `Cells use JSON values or links. An empty cell means the optional field is absent.\n\n${lines.join('\n')}`;
}
/** Check the shape of an object collection before handing it to the table renderer. */
export function isObjectRow(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
/** Render every nested field; actual URL values remain clickable URLs. */
export function renderFields(value: unknown, prefix = ''): string {
  if (Array.isArray(value)) {
    if (!value.length) return `**${prefix}:** []`;
    if (value.every(isUrl))
      return `**${prefix}:**\n\n${value.map((url, index) => `- ${urlLink(url, `Source ${index + 1}`)}`).join('\n')}`;
    if (value.every((item) => item === null || typeof item !== 'object'))
      return `**${prefix}:**\n${fenced(JSON.stringify(value))}`;
    // Keep provenance outside JSON cells so source lists stay clickable.
    if (prefix !== 'tables' && prefix !== 'tableMetadata' && value.every(isObjectRow))
      return `**${prefix}:**\n\n${renderTable(value)}`;
    return value.map((item, index) => renderFields(item, `${prefix}[${index}]`)).join('\n\n');
  }
  if (isObjectRow(value)) {
    const fields = Object.entries(value);
    return fields.length
      ? fields
          .map(([key, item]) => renderFields(item, prefix ? `${prefix}.${key}` : key))
          .join('\n\n')
      : `**${prefix}:** {}`;
  }
  if (isUrl(value)) return `**${prefix}:** ${urlLink(value, 'Link')}`;
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  )
    return `**${prefix}:**\n${fenced(JSON.stringify(value))}`;
  throw new TypeError('Response scalar must be JSON-serializable.');
}
