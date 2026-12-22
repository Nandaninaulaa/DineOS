import { menuItemSchema } from '@/lib/validations/schemas';
import type { DietaryType, MenuCategoryModel, MenuItemModel } from '@/types/database';

/**
 * Bulk menu CSV import/export (issue #5).
 *
 * Pure logic only — no DB, no `server-only` — so parsing/validation can be
 * unit-tested and reused for the preview step. The server service in
 * `csv-service.ts` re-runs this validation against the actor's own
 * restaurant data before anything is written, so a tampered client preview
 * can never smuggle rows into another tenant.
 *
 * Columns (header row required, order flexible, names case-insensitive):
 *   item_id           optional; blank = new dish, set = update that dish
 *                     (must belong to the current restaurant)
 *   category          required; must match an existing category name
 *   name              required, 2-120 chars
 *   description       optional, max 500 chars
 *   price_inr         required; rupees, >= 0, at most 2 decimal places
 *   dietary_type      VEG | NON_VEG | EGG | VEGAN (blank = VEG)
 *   prep_time_minutes integer 0-240 (blank = 15)
 *   image_url         optional; must be a valid URL when present
 *   is_available      true/false (also yes/no, 1/0; blank = true)
 *   is_popular        true/false (blank = false)
 *   is_recommended    true/false (blank = false)
 *
 * Nothing is silently overwritten: a row without `item_id` whose
 * category+name already exists is reported as `skip`, and duplicate rows
 * inside the file are errors. Customisations are intentionally not part of
 * the CSV format; updating a dish via CSV leaves its customisations alone.
 */

export const MENU_CSV_COLUMNS = [
  'item_id',
  'category',
  'name',
  'description',
  'price_inr',
  'dietary_type',
  'prep_time_minutes',
  'image_url',
  'is_available',
  'is_popular',
  'is_recommended',
] as const;

export type MenuCsvColumn = (typeof MENU_CSV_COLUMNS)[number];

const REQUIRED_COLUMNS: MenuCsvColumn[] = ['category', 'name', 'price_inr'];

/** Hard cap so one upload can't turn into an unbounded write loop. */
export const MENU_CSV_MAX_ROWS = 500;

/** Reject oversized uploads before parsing (500 rows fit comfortably). */
export const MENU_CSV_MAX_BYTES = 1_000_000;

export interface MenuCsvRowInput {
  categoryId: string;
  name: string;
  description: string;
  pricePaise: number;
  imageUrl: string;
  dietaryType: DietaryType;
  prepTimeMinutes: number;
  isAvailable: boolean;
  isPopular: boolean;
  isRecommended: boolean;
}

export type MenuCsvRowAction = 'create' | 'update' | 'skip' | 'error';

export interface MenuCsvRowResult {
  /** 1-based line number in the uploaded file (header is line 1). */
  row: number;
  action: MenuCsvRowAction;
  /** Dish name as written in the file, for preview/report display. */
  name: string;
  categoryName: string;
  /** Present for `update` rows: the existing dish this row targets. */
  itemId?: string;
  /** Validated payload, present for `create`/`update` rows. */
  input?: MenuCsvRowInput;
  /** Why the row is skipped or invalid. Empty for clean create/update. */
  errors: string[];
}

export interface MenuCsvPreview {
  rows: MenuCsvRowResult[];
  summary: { create: number; update: number; skip: number; error: number; total: number };
}

// Quote when needed, and neutralise a leading =/+/-/@ so a dish name can't
// turn into a spreadsheet formula (same guard as the analytics export).
function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const csvRow = (cells: Array<string | number | null | undefined>) =>
  cells.map(csvCell).join(',');

/**
 * Downloadable template: header only, no example rows — a sample dish
 * could be imported as a real menu item (or fail validation for a
 * restaurant without that category). Column docs live in the panel
 * help text and the header comment at the top of this file.
 */
export function buildMenuCsvTemplate(): string {
  return csvRow([...MENU_CSV_COLUMNS]) + '\r\n';
}

/**
 * Export one restaurant's menu. Callers must pass only that restaurant's
 * categories/items (the service fetches them scoped by restaurant id).
 * `item_id` is included so an edited export can be re-imported as updates.
 */
export function buildMenuCsv(
  categories: Pick<MenuCategoryModel, 'id' | 'name'>[],
  items: MenuItemModel[]
): string {
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const lines = [csvRow([...MENU_CSV_COLUMNS])];
  for (const item of items) {
    lines.push(
      csvRow([
        item.id,
        categoryName.get(item.categoryId) ?? '',
        item.name,
        item.description ?? '',
        (item.pricePaise / 100).toFixed(2),
        item.dietaryType,
        item.prepTimeMinutes,
        item.imageUrl ?? '',
        String(item.isAvailable),
        String(item.isPopular),
        String(item.isRecommended),
      ])
    );
  }
  return lines.join('\r\n') + '\r\n';
}

export function menuCsvFilename(kind: 'template' | 'export', date = new Date()): string {
  return kind === 'template'
    ? 'dineos-menu-import-template.csv'
    : `dineos-menu-export-${date.toISOString().slice(0, 10)}.csv`;
}

/**
 * Minimal RFC 4180 parser: quoted cells, escaped quotes, CRLF/LF, BOM.
 * Throws on an unterminated quote instead of guessing where the row ends.
 */
interface CsvRow {
  cells: string[];
  /** 1-based physical line where this row starts in the file. */
  line: number;
}

function parseCsvRows(text: string): CsvRow[] {
  const source = text.replace(/^\uFEFF/, '');
  const rows: CsvRow[] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let cellStarted = false;
  // Physical line tracking so preview errors point at the real file line
  // even after blank spacer lines or quoted multi-line descriptions
  // (an exported menu can contain those).
  let line = 1;
  let rowLine = 1;

  const endCell = () => {
    row.push(cell);
    cell = '';
    cellStarted = false;
  };
  const endRow = () => {
    endCell();
    rows.push({ cells: row, line: rowLine });
    row = [];
    line += 1;
    rowLine = line;
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n' || (ch === '\r' && source[i + 1] !== '\n')) line += 1;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && !cellStarted) {
      inQuotes = true;
      cellStarted = true;
    } else if (ch === ',') {
      endCell();
    } else if (ch === '\n') {
      endRow();
    } else if (ch === '\r') {
      if (source[i + 1] !== '\n') endRow();
    } else {
      cell += ch;
      cellStarted = true;
    }
  }
  if (inQuotes) {
    throw new Error('Malformed CSV: a quoted field is never closed.');
  }
  if (cellStarted || cell !== '' || row.length > 0) endRow();
  // Drop fully blank lines (common trailing newline / spacer rows).
  return rows.filter((r) => r.cells.some((c) => c.trim() !== ''));
}

export function parseCsv(text: string): string[][] {
  return parseCsvRows(text).map((r) => r.cells);
}

function parseBoolean(raw: string, fallback: boolean): boolean | null {
  const value = raw.trim().toLowerCase();
  if (value === '') return fallback;
  if (['true', 'yes', '1'].includes(value)) return true;
  if (['false', 'no', '0'].includes(value)) return false;
  return null;
}

/** price_paise is a Postgres INT; preview must reject what apply can't store. */
const MAX_PRICE_PAISE = 2_147_483_647;

/** Rupees string -> paise, rejecting >2dp instead of silently rounding money. */
function parsePricePaise(raw: string): number | null {
  const value = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  const [rupees, paise = ''] = value.split('.');
  const total = Number(rupees) * 100 + Number(paise.padEnd(2, '0'));
  return total <= MAX_PRICE_PAISE ? total : null;
}

// Undo the export formula guard so "=special" round-trips as a dish name.
const unguard = (value: string) => (/^'[=+\-@]/.test(value) ? value.slice(1) : value);

const normaliseKey = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Validate an uploaded CSV against the current restaurant's categories and
 * dishes. Pure: same input + same menu state = same preview, which is what
 * lets the apply step re-validate instead of trusting the client's copy.
 */
export function previewMenuCsvImport(
  csvText: string,
  categories: Pick<MenuCategoryModel, 'id' | 'name'>[],
  existingItems: Pick<MenuItemModel, 'id' | 'categoryId' | 'name'>[]
): MenuCsvPreview {
  let table: CsvRow[];
  try {
    table = parseCsvRows(csvText);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Malformed CSV file.';
    return {
      rows: [{ row: 1, action: 'error', name: '', categoryName: '', errors: [message] }],
      summary: { create: 0, update: 0, skip: 0, error: 1, total: 1 },
    };
  }

  const fileError = (message: string): MenuCsvPreview => ({
    rows: [{ row: 1, action: 'error', name: '', categoryName: '', errors: [message] }],
    summary: { create: 0, update: 0, skip: 0, error: 1, total: 1 },
  });

  if (table.length === 0) return fileError('The file is empty. Download the template to see the expected format.');

  const header = table[0].cells.map((h) => h.trim().toLowerCase());
  const columnIndex = new Map<MenuCsvColumn, number>();
  header.forEach((name, index) => {
    if ((MENU_CSV_COLUMNS as readonly string[]).includes(name)) {
      columnIndex.set(name as MenuCsvColumn, index);
    }
  });
  const missing = REQUIRED_COLUMNS.filter((c) => !columnIndex.has(c));
  if (missing.length > 0) {
    return fileError(
      `Missing required column(s): ${missing.join(', ')}. Expected columns: ${MENU_CSV_COLUMNS.join(', ')}.`
    );
  }
  const duplicateColumns = header.filter(
    (h, index) => h !== '' && header.indexOf(h) !== index
  );
  if (duplicateColumns.length > 0) {
    return fileError(
      `Duplicate column(s): ${[...new Set(duplicateColumns)].join(', ')}. Keep one of each column.`
    );
  }
  const unknown = header.filter(
    (h) => h !== '' && !(MENU_CSV_COLUMNS as readonly string[]).includes(h)
  );
  if (unknown.length > 0) {
    return fileError(`Unknown column(s): ${unknown.join(', ')}. Remove them or rename to a supported column.`);
  }

  const dataRows = table.slice(1);
  if (dataRows.length === 0) return fileError('The file has a header but no dish rows.');
  if (dataRows.length > MENU_CSV_MAX_ROWS) {
    return fileError(`Too many rows: ${dataRows.length}. Import at most ${MENU_CSV_MAX_ROWS} dishes at a time.`);
  }

  // Two categories differing only by case/spacing would make name matching
  // ambiguous; mark those names so rows error instead of guessing.
  const categoryByName = new Map<string, (typeof categories)[number] | null>();
  for (const category of categories) {
    const key = normaliseKey(category.name);
    categoryByName.set(key, categoryByName.has(key) ? null : category);
  }
  const itemById = new Map(existingItems.map((i) => [i.id, i]));
  const existingByCategoryAndName = new Map(
    existingItems.map((i) => [`${i.categoryId}::${normaliseKey(i.name)}`, i])
  );

  const seenItemIds = new Set<string>();
  const seenCategoryAndName = new Set<string>();
  const rows: MenuCsvRowResult[] = [];

  dataRows.forEach(({ cells, line: rowNumber }) => {
    const get = (column: MenuCsvColumn) => {
      const at = columnIndex.get(column);
      return at === undefined ? '' : unguard((cells[at] ?? '').trim());
    };

    const itemId = get('item_id');
    const categoryName = get('category');
    const name = get('name');
    const errors: string[] = [];

    if (cells.length > header.length) {
      errors.push(`Expected ${header.length} columns but found ${cells.length}. Check for unquoted commas.`);
    }

    const category = categoryByName.get(normaliseKey(categoryName));
    if (!categoryName) errors.push('Category is required.');
    else if (category === null) {
      errors.push(
        `More than one category is named "${categoryName}". Rename one of them so CSV rows can match unambiguously.`
      );
    } else if (!category) {
      errors.push(
        `Category "${categoryName}" does not exist yet. Create it first, or fix the spelling to match an existing category.`
      );
    }

    const priceRaw = get('price_inr');
    const pricePaise = parsePricePaise(priceRaw);
    if (priceRaw === '') errors.push('Price (price_inr) is required.');
    else if (pricePaise === null) {
      errors.push(
        /^\d+(\.\d{1,2})?$/.test(priceRaw)
          ? `Price "${priceRaw}" is too large to store.`
          : `Price "${priceRaw}" is not valid. Use rupees with at most 2 decimals, e.g. 249 or 249.50.`
      );
    }

    const dietaryRaw = get('dietary_type').toUpperCase().replace(/[\s-]+/g, '_');
    const dietaryType = (dietaryRaw === '' ? 'VEG' : dietaryRaw) as DietaryType;
    if (!['VEG', 'NON_VEG', 'EGG', 'VEGAN'].includes(dietaryType)) {
      errors.push(`Dietary type "${get('dietary_type')}" is not supported. Use VEG, NON_VEG, EGG or VEGAN.`);
    }

    const prepRaw = get('prep_time_minutes');
    // Plain digits only: Number() would also accept "1e2" or "15.0".
    const prepTimeMinutes = prepRaw === '' ? 15 : /^\d+$/.test(prepRaw) ? Number(prepRaw) : NaN;
    if (!Number.isInteger(prepTimeMinutes) || prepTimeMinutes < 0 || prepTimeMinutes > 240) {
      errors.push(`Prep time "${prepRaw}" must be a whole number of minutes between 0 and 240.`);
    }

    const isAvailable = parseBoolean(get('is_available'), true);
    const isPopular = parseBoolean(get('is_popular'), false);
    const isRecommended = parseBoolean(get('is_recommended'), false);
    for (const [column, value] of [
      ['is_available', isAvailable],
      ['is_popular', isPopular],
      ['is_recommended', isRecommended],
    ] as const) {
      if (value === null) errors.push(`${column} must be true or false, got "${get(column)}".`);
    }

    // Tenant isolation: an item_id from another restaurant (or a deleted
    // dish) is simply "not found" here — it can never become an update.
    let target: Pick<MenuItemModel, 'id' | 'categoryId' | 'name'> | undefined;
    if (itemId) {
      target = itemById.get(itemId);
      if (!target) {
        errors.push('item_id does not match any dish in this restaurant. Leave it blank to create a new dish.');
      } else if (seenItemIds.has(itemId)) {
        errors.push('Duplicate row: this item_id already appears earlier in the file.');
      }
      seenItemIds.add(itemId);
    }

    if (category && name) {
      const key = `${category.id}::${normaliseKey(name)}`;
      if (seenCategoryAndName.has(key)) {
        errors.push(`Duplicate row: "${name}" in category "${category.name}" already appears earlier in the file.`);
      }
      seenCategoryAndName.add(key);
      // An update may keep its own name, but renaming onto a different
      // existing dish would silently create a duplicate category+name.
      const clash = existingByCategoryAndName.get(key);
      if (target && clash && clash.id !== target.id) {
        errors.push(
          `"${name}" already exists in "${category.name}" as a different dish. Pick another name, or update that dish via its own item_id row.`
        );
      }
    }

    if (errors.length > 0 || !category || pricePaise === null) {
      rows.push({ row: rowNumber, action: 'error', name, categoryName, itemId: itemId || undefined, errors });
      return;
    }

    // Reuse the same schema as the single-dish form/API so CSV rows can
    // never bypass the normal menu rules.
    const parsed = menuItemSchema.safeParse({
      categoryId: category.id,
      name,
      description: get('description'),
      pricePaise,
      imageUrl: get('image_url'),
      dietaryType,
      prepTimeMinutes,
      isAvailable: isAvailable ?? true,
      isPopular: isPopular ?? false,
      isRecommended: isRecommended ?? false,
    });
    if (!parsed.success) {
      rows.push({
        row: rowNumber,
        action: 'error',
        name,
        categoryName,
        itemId: itemId || undefined,
        errors: parsed.error.issues.map((issue) => issue.message),
      });
      return;
    }

    const input: MenuCsvRowInput = {
      categoryId: parsed.data.categoryId,
      name: parsed.data.name,
      description: parsed.data.description ?? '',
      pricePaise: parsed.data.pricePaise,
      imageUrl: parsed.data.imageUrl ?? '',
      dietaryType: parsed.data.dietaryType,
      prepTimeMinutes: parsed.data.prepTimeMinutes,
      isAvailable: parsed.data.isAvailable,
      isPopular: parsed.data.isPopular,
      isRecommended: parsed.data.isRecommended,
    };

    if (target) {
      rows.push({ row: rowNumber, action: 'update', name, categoryName, itemId: target.id, input, errors: [] });
      return;
    }

    const clash = existingByCategoryAndName.get(`${category.id}::${normaliseKey(name)}`);
    if (clash) {
      rows.push({
        row: rowNumber,
        action: 'skip',
        name,
        categoryName,
        errors: [
          `"${name}" already exists in "${category.name}". Skipped so nothing is overwritten — export the menu and edit that row (with its item_id) to update it.`,
        ],
      });
      return;
    }

    rows.push({ row: rowNumber, action: 'create', name, categoryName, input, errors: [] });
  });

  const summary = { create: 0, update: 0, skip: 0, error: 0, total: rows.length };
  for (const row of rows) summary[row.action] += 1;
  return { rows, summary };
}
