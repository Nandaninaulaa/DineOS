import { describe, expect, it } from 'vitest';
import {
  MENU_CSV_COLUMNS,
  buildMenuCsv,
  buildMenuCsvTemplate,
  menuCsvFilename,
  parseCsv,
  previewMenuCsvImport,
} from '@/services/menu/csv';
import type { MenuItemModel } from '@/types/database';

const categories = [
  { id: '11111111-1111-4111-8111-111111111111', name: 'Starters' },
  { id: '22222222-2222-4222-8222-222222222222', name: 'Mains' },
];

const existingItem: MenuItemModel = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  restaurantId: 'rest-1',
  categoryId: categories[0].id,
  name: 'Paneer Tikka',
  description: 'Char-grilled, "smoky"',
  pricePaise: 24950,
  imageUrl: null,
  dietaryType: 'VEG',
  prepTimeMinutes: 20,
  isAvailable: true,
  isPopular: true,
  isRecommended: false,
  isArchived: false,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const header = MENU_CSV_COLUMNS.join(',');
const row = (cells: Partial<Record<(typeof MENU_CSV_COLUMNS)[number], string>>) =>
  MENU_CSV_COLUMNS.map((c) => cells[c] ?? '').join(',');

describe('template and export', () => {
  it('template is header-only so no example dish can be imported by accident', () => {
    const template = buildMenuCsvTemplate();
    expect(template).toBe(`${header}\r\n`);
    expect(template).not.toContain('Paneer Tikka');
    // Uploading the untouched template writes nothing: it previews as
    // the existing header-but-no-rows error, never as creates.
    const preview = previewMenuCsvImport(template, categories, []);
    expect(preview.summary).toEqual({ create: 0, update: 0, skip: 0, error: 1, total: 1 });
    expect(preview.rows[0].errors).toEqual(['The file has a header but no dish rows.']);
  });

  it('export includes stable item_id, category name and plain 2dp rupees', () => {
    const csv = buildMenuCsv(categories, [existingItem]);
    expect(csv).toContain(existingItem.id);
    expect(csv).toContain('Starters,Paneer Tikka');
    expect(csv).toContain('249.50');
    expect(csv).not.toContain('₹');
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('export escapes commas/quotes and blocks spreadsheet formulas', () => {
    const csv = buildMenuCsv(categories, [
      { ...existingItem, name: '=2+2', description: 'a, "b"\nc' },
    ]);
    expect(csv).toContain("'=2+2");
    expect(csv).toContain('"a, ""b""\nc"');
  });

  it('exported menu re-imports as updates, not duplicates', () => {
    const csv = buildMenuCsv(categories, [existingItem]);
    const preview = previewMenuCsvImport(csv, categories, [existingItem]);
    expect(preview.summary).toEqual({ create: 0, update: 1, skip: 0, error: 0, total: 1 });
    expect(preview.rows[0].itemId).toBe(existingItem.id);
    expect(preview.rows[0].input?.pricePaise).toBe(24950);
  });

  it('filenames are descriptive', () => {
    expect(menuCsvFilename('template')).toBe('dineos-menu-import-template.csv');
    expect(menuCsvFilename('export', new Date('2026-12-19T00:00:00.000Z'))).toBe(
      'dineos-menu-export-2026-12-19.csv'
    );
  });
});

describe('parseCsv', () => {
  it('handles BOM, CRLF, quoted commas/quotes/newlines and blank lines', () => {
    const table = parseCsv('\uFEFFa,b\r\n"x, y","say ""hi""\nthere"\r\n\r\n1,2\n');
    expect(table).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"\nthere'],
      ['1', '2'],
    ]);
  });

  it('throws on an unterminated quote', () => {
    expect(() => parseCsv('a,b\n"oops,2')).toThrow(/never closed/);
  });
});

describe('previewMenuCsvImport validation', () => {
  it('creates a valid new dish and converts rupees to paise exactly', () => {
    const csv = [header, row({ category: 'mains', name: 'Dal Tadka', price_inr: '199.5', dietary_type: 'vegan', is_available: 'yes' })].join('\n');
    const preview = previewMenuCsvImport(csv, categories, [existingItem]);
    expect(preview.rows[0].action).toBe('create');
    expect(preview.rows[0].input).toMatchObject({
      categoryId: categories[1].id,
      pricePaise: 19950,
      dietaryType: 'VEGAN',
      prepTimeMinutes: 15,
      isAvailable: true,
    });
  });

  it('skips an existing category+name without item_id instead of overwriting', () => {
    const csv = [header, row({ category: 'Starters', name: 'paneer tikka', price_inr: '1' })].join('\n');
    const preview = previewMenuCsvImport(csv, categories, [existingItem]);
    expect(preview.rows[0].action).toBe('skip');
    expect(preview.rows[0].errors[0]).toMatch(/already exists/);
  });

  it('rejects an item_id from another restaurant (tenant isolation)', () => {
    const csv = [
      header,
      row({
        item_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        category: 'Starters',
        name: 'Hijacked Dish',
        price_inr: '1',
      }),
    ].join('\n');
    const preview = previewMenuCsvImport(csv, categories, [existingItem]);
    expect(preview.rows[0].action).toBe('error');
    expect(preview.rows[0].errors.join(' ')).toMatch(/does not match any dish in this restaurant/);
  });

  it('reports row-level errors for bad category, price, dietary, prep and booleans', () => {
    const csv = [
      header,
      row({ category: 'Nope', name: 'X Dish', price_inr: '10' }),
      row({ category: 'Mains', name: 'Y Dish', price_inr: '10.999' }),
      row({ category: 'Mains', name: 'Z Dish', price_inr: '-5' }),
      row({ category: 'Mains', name: 'A Dish', price_inr: '10', dietary_type: 'KETO' }),
      row({ category: 'Mains', name: 'B Dish', price_inr: '10', prep_time_minutes: '999' }),
      row({ category: 'Mains', name: 'C Dish', price_inr: '10', is_available: 'maybe' }),
      row({ category: 'Mains', name: 'D Dish', price_inr: '10', image_url: 'not-a-url' }),
    ].join('\n');
    const preview = previewMenuCsvImport(csv, categories, []);
    expect(preview.summary.error).toBe(7);
    expect(preview.rows[0].errors.join(' ')).toMatch(/does not exist/);
    expect(preview.rows[1].errors.join(' ')).toMatch(/at most 2 decimals/);
    expect(preview.rows[3].errors.join(' ')).toMatch(/not supported/);
    expect(preview.rows[5].errors.join(' ')).toMatch(/true or false/);
    // Row numbers point at the file lines (header = 1).
    expect(preview.rows.map((r) => r.row)).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });

  it('flags duplicate rows inside the file', () => {
    const csv = [
      header,
      row({ category: 'Mains', name: 'Dal Tadka', price_inr: '199' }),
      row({ category: 'Mains', name: 'Dal Tadka', price_inr: '210' }),
      row({ item_id: existingItem.id, category: 'Starters', name: 'Paneer Tikka', price_inr: '249' }),
      row({ item_id: existingItem.id, category: 'Starters', name: 'Paneer Tikka', price_inr: '259' }),
    ].join('\n');
    const preview = previewMenuCsvImport(csv, categories, [existingItem]);
    expect(preview.rows.map((r) => r.action)).toEqual(['create', 'error', 'update', 'error']);
    expect(preview.rows[1].errors.join(' ')).toMatch(/Duplicate row/);
  });

  it('keeps valid rows usable when neighbours fail (partial failure preview)', () => {
    const csv = [
      header,
      row({ category: 'Mains', name: 'Good Dish', price_inr: '100' }),
      row({ category: 'Mains', name: '', price_inr: '100' }),
      row({ category: 'Mains', name: 'Also Good', price_inr: '120' }),
    ].join('\n');
    const preview = previewMenuCsvImport(csv, categories, []);
    expect(preview.summary).toEqual({ create: 2, update: 0, skip: 0, error: 1, total: 3 });
  });

  it('rejects malformed files: empty, header-only, missing/unknown columns, bad quoting', () => {
    expect(previewMenuCsvImport('', categories, []).rows[0].errors[0]).toMatch(/empty/);
    expect(previewMenuCsvImport(header, categories, []).rows[0].errors[0]).toMatch(/no dish rows/);
    expect(previewMenuCsvImport('name,price_inr\nX,10', categories, []).rows[0].errors[0]).toMatch(
      /Missing required column\(s\): category/
    );
    expect(
      previewMenuCsvImport(`${header},surprise\n${row({ category: 'Mains', name: 'X Dish', price_inr: '1' })},y`, categories, [])
        .rows[0].errors[0]
    ).toMatch(/Unknown column/);
    expect(previewMenuCsvImport(`${header}\n"unterminated`, categories, []).rows[0].errors[0]).toMatch(
      /never closed/
    );
  });

  it('accepts flexible column order and a minimal header', () => {
    const csv = 'price_inr,name,category\n150,Jeera Rice,Mains';
    const preview = previewMenuCsvImport(csv, categories, []);
    expect(preview.rows[0].action).toBe('create');
    expect(preview.rows[0].input?.pricePaise).toBe(15000);
  });

  it('caps the number of rows per import', () => {
    const lines = [header];
    for (let i = 0; i < 501; i++) {
      lines.push(row({ category: 'Mains', name: `Dish ${i}`, price_inr: '100' }));
    }
    const preview = previewMenuCsvImport(lines.join('\n'), categories, []);
    expect(preview.rows[0].errors[0]).toMatch(/Too many rows: 501/);
  });
});

describe('previewMenuCsvImport edge cases', () => {
  it('row numbers are physical file lines, past blank lines and multi-line cells', () => {
    const csv = [
      header, // line 1
      '', // line 2 (blank spacer)
      row({ category: 'Mains', name: 'Good Dish', price_inr: '100' }), // line 3
      // lines 4-5: quoted description spanning two physical lines
      `${row({ category: 'Mains', name: 'Multi Dish', price_inr: '100' }).replace(
        ',,',
        ',"line one\nline two",'
      )}`,
      row({ category: 'Mains', name: 'Bad Dish', price_inr: 'oops' }), // line 6
    ].join('\n');
    const preview = previewMenuCsvImport(csv, categories, []);
    expect(preview.rows.map((r) => r.row)).toEqual([3, 4, 6]);
    expect(preview.rows[2].action).toBe('error');
  });

  it('rejects duplicate header columns instead of silently using the last one', () => {
    const csv = 'category,name,name,price_inr\nMains,First,Second,100';
    const preview = previewMenuCsvImport(csv, categories, []);
    expect(preview.rows[0].errors[0]).toMatch(/Duplicate column\(s\): name/);
  });

  it('an update cannot rename a dish onto a different existing dish', () => {
    const other = { ...existingItem, id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'Hara Kebab' };
    const csv = [
      header,
      row({ item_id: existingItem.id, category: 'Starters', name: 'Hara Kebab', price_inr: '249' }),
    ].join('\n');
    const preview = previewMenuCsvImport(csv, categories, [existingItem, other]);
    expect(preview.rows[0].action).toBe('error');
    expect(preview.rows[0].errors.join(' ')).toMatch(/different dish/);
    // Keeping its own name is still a clean update.
    const own = previewMenuCsvImport(
      [header, row({ item_id: existingItem.id, category: 'Starters', name: 'Paneer Tikka', price_inr: '259' })].join('\n'),
      categories,
      [existingItem, other]
    );
    expect(own.rows[0].action).toBe('update');
  });

  it('rejects prices too large for the INT paise column, accepts the exact max', () => {
    const tooBig = previewMenuCsvImport(
      [header, row({ category: 'Mains', name: 'Pricey Dish', price_inr: '21474836.48' })].join('\n'),
      categories,
      []
    );
    expect(tooBig.rows[0].action).toBe('error');
    expect(tooBig.rows[0].errors.join(' ')).toMatch(/too large/);
    const exactMax = previewMenuCsvImport(
      [header, row({ category: 'Mains', name: 'Pricey Dish', price_inr: '21474836.47' })].join('\n'),
      categories,
      []
    );
    expect(exactMax.rows[0].input?.pricePaise).toBe(2147483647);
  });

  it('prep time must be plain digits, and ambiguous category names error', () => {
    for (const prep of ['1e2', '15.0', '+15']) {
      const preview = previewMenuCsvImport(
        [header, row({ category: 'Mains', name: 'Timed Dish', price_inr: '100', prep_time_minutes: prep })].join('\n'),
        categories,
        []
      );
      expect(preview.rows[0].action).toBe('error');
    }
    const dupCategories = [
      { id: categories[0].id, name: 'Starters' },
      { id: categories[1].id, name: ' starters ' },
    ];
    const preview = previewMenuCsvImport(
      [header, row({ category: 'Starters', name: 'Some Dish', price_inr: '100' })].join('\n'),
      dupCategories,
      []
    );
    expect(preview.rows[0].action).toBe('error');
    expect(preview.rows[0].errors.join(' ')).toMatch(/More than one category/);
  });
});
