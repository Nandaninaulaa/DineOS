import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { createMenuItem, listAdminMenuAndCategories, updateMenuItem } from './index';
import {
  MENU_CSV_MAX_BYTES,
  buildMenuCsv,
  buildMenuCsvTemplate,
  menuCsvFilename,
  previewMenuCsvImport,
  type MenuCsvPreview,
  type MenuCsvRowResult,
} from './csv';

export { MENU_CSV_MAX_BYTES };

export interface MenuCsvDownload {
  filename: string;
  body: string;
}

export interface MenuCsvApplyReport {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  rows: Array<{
    row: number;
    name: string;
    status: 'created' | 'updated' | 'skipped' | 'failed';
    message?: string;
  }>;
}

export function getMenuCsvTemplate(): MenuCsvDownload {
  return { filename: menuCsvFilename('template'), body: buildMenuCsvTemplate() };
}

/** Export is scoped by the actor's restaurant — never a client-supplied id. */
export async function exportMenuCsv(actor: ActiveMembershipContext): Promise<MenuCsvDownload> {
  const { categories, items } = await listAdminMenuAndCategories(actor.restaurantId);
  return { filename: menuCsvFilename('export'), body: buildMenuCsv(categories, items) };
}

function assertCsvText(csvText: unknown): string {
  if (typeof csvText !== 'string' || csvText.trim() === '') {
    throw new DomainError('Upload a CSV file with at least a header and one dish row.', 400);
  }
  if (new TextEncoder().encode(csvText).length > MENU_CSV_MAX_BYTES) {
    throw new DomainError('CSV file is too large. Import at most 500 dishes (1 MB) at a time.', 413);
  }
  return csvText;
}

/** Dry run: validate + classify every row, write nothing. */
export async function previewMenuCsv(
  actor: ActiveMembershipContext,
  csvText: unknown
): Promise<MenuCsvPreview> {
  const text = assertCsvText(csvText);
  const { categories, items } = await listAdminMenuAndCategories(actor.restaurantId);
  return previewMenuCsvImport(text, categories, items);
}

/**
 * Apply an import. The file is re-validated here against current menu
 * state — the client's preview is never trusted — then each valid row is
 * written through the existing create/update services (same validation,
 * audit logs and tenant scoping as the single-dish UI). Rows are applied
 * one by one so a single failure is reported, not fatal to the batch.
 */
export async function applyMenuCsv(
  actor: ActiveMembershipContext,
  csvText: unknown,
  ipAddress?: string | null
): Promise<MenuCsvApplyReport> {
  const preview = await previewMenuCsv(actor, csvText);
  const report: MenuCsvApplyReport = { created: 0, updated: 0, skipped: 0, failed: 0, rows: [] };

  const record = (row: MenuCsvRowResult, status: MenuCsvApplyReport['rows'][number]['status'], message?: string) => {
    report.rows.push({ row: row.row, name: row.name, status, ...(message ? { message } : {}) });
  };

  for (const row of preview.rows) {
    if (row.action === 'skip') {
      report.skipped += 1;
      record(row, 'skipped', row.errors[0]);
      continue;
    }
    if (row.action === 'error' || !row.input) {
      report.failed += 1;
      record(row, 'failed', row.errors.join(' ') || 'Invalid row.');
      continue;
    }
    try {
      if (row.action === 'update' && row.itemId) {
        // No `customizations` key: CSV updates must not wipe the dish's
        // existing variants/add-ons (updateMenuItem only replaces them
        // when the key is present).
        await updateMenuItem(actor, row.itemId, row.input, ipAddress);
        report.updated += 1;
        record(row, 'updated');
      } else {
        await createMenuItem(actor, row.input, ipAddress);
        report.created += 1;
        record(row, 'created');
      }
    } catch (err) {
      report.failed += 1;
      record(row, 'failed', err instanceof Error ? err.message : 'Could not save this row.');
    }
  }

  return report;
}
