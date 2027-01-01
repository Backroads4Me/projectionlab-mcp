import { redactSecrets } from "./redact.js";

/**
 * The yearly projection as one header and one list of values per year, for
 * reading many years in little space. Rows repeat every field name and, for
 * category line items, every item's id, name, type and owner.
 */

export interface ProjectionTable {
  columns: string[];
  rows: unknown[][];
}

interface LineItem {
  id?: unknown;
  name?: unknown;
  type?: unknown;
  amount: number;
}

const isLineItems = (value: unknown): value is LineItem[] =>
  Array.isArray(value) &&
  value.every((item) => !!item && typeof item === "object" && typeof (item as LineItem).amount === "number");

/** A whole number from 100 up; up to four decimals below, which keeps rates readable. */
function compactNumber(value: number): number {
  return Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 10_000) / 10_000;
}

const compact = (value: unknown): unknown => (typeof value === "number" ? compactNumber(value) : value ?? null);

/**
 * Builds the table from the yearly rows of a projection read. A field of
 * category line items becomes one column per item, `field: item name`, where
 * a jointly owned item's two halves are added together, an item a year lacks
 * is 0, and an item that is 0 in every year is left out. Two items with one
 * name are told apart by type, then by id.
 *
 * Field names become header text here, out of reach of redaction by name, so
 * the rows are redacted first.
 */
export function projectionTable(rawYears: Record<string, unknown>[]): ProjectionTable {
  const years = redactSecrets(rawYears, { byName: true });
  const fields = [...new Set(years.flatMap((row) => Object.keys(row)))];
  const columns: string[] = [];
  const cells: ((row: Record<string, unknown>) => unknown)[] = [];

  for (const field of fields) {
    const values = years.map((row) => row[field]);
    const present = values.filter((value) => value !== null && value !== undefined);
    if (field === "spouseAge" && present.length === 0) continue;
    if (present.length === 0 || !present.every(isLineItems) || present.every((value) => (value as unknown[]).length === 0)) {
      columns.push(field);
      cells.push((row) => compact(row[field]));
      continue;
    }

    const keyOf = (item: LineItem) => String(item.id ?? `${String(item.name)} (${String(item.type)})`);
    const items = new Map<string, { name: string; type: string; byRow: Map<unknown, number> }>();
    for (const row of years) {
      for (const item of (row[field] ?? []) as LineItem[]) {
        const key = keyOf(item);
        const entry = items.get(key) ?? {
          name: String(item.name ?? item.type ?? key),
          type: String(item.type ?? ""),
          byRow: new Map<unknown, number>(),
        };
        entry.byRow.set(row, (entry.byRow.get(row) ?? 0) + item.amount);
        items.set(key, entry);
      }
    }
    const shown = [...items].filter(([, item]) => [...item.byRow.values()].some((amount) => amount !== 0));
    const count = (label: (entry: (typeof shown)[number]) => string, entry: (typeof shown)[number]) =>
      shown.filter((other) => label(other) === label(entry)).length;
    const byName = ([, item]: (typeof shown)[number]) => item.name;
    const byType = ([, item]: (typeof shown)[number]) => `${item.name} (${item.type})`;
    for (const entry of shown) {
      const label =
        count(byName, entry) === 1 ? byName(entry) : count(byType, entry) === 1 ? byType(entry) : `${byName(entry)} (${entry[0]})`;
      columns.push(`${field.replace(/\.\*$/, "")}: ${label}`);
      cells.push((row) => compactNumber(entry[1].byRow.get(row) ?? 0));
    }
  }

  return { columns, rows: years.map((row) => cells.map((cell) => cell(row))) };
}
