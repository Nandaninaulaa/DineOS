import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import {
  applyMenuCsv,
  exportMenuCsv,
  getMenuCsvTemplate,
  previewMenuCsv,
} from '@/services/menu/csv-service';

/**
 * Bulk menu CSV (issue #5). Same gate as the rest of menu management:
 * OWNER/MANAGER with MENU_MANAGE, always scoped to the actor's restaurant.
 *
 * GET  ?download=template|export  -> text/csv attachment
 * POST { csv: string, mode: 'preview' | 'apply' }
 *      preview = validate + classify rows, write nothing
 *      apply   = re-validate server-side, then create/update valid rows
 *                and report created/updated/skipped/failed per row
 */
export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.MENU_MANAGE);
    const download = new URL(request.url).searchParams.get('download');
    if (download !== 'template' && download !== 'export') {
      return NextResponse.json(
        { error: 'Use ?download=template or ?download=export.' },
        { status: 400 }
      );
    }
    const file = download === 'template' ? getMenuCsvTemplate() : await exportMenuCsv(actor);
    return new NextResponse(file.body, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${file.filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.MENU_MANAGE);
    let body: { csv?: unknown; mode?: unknown };
    try {
      body = (await request.json()) as { csv?: unknown; mode?: unknown };
    } catch {
      return NextResponse.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Request body must be a JSON object.' }, { status: 400 });
    }
    if (body.mode !== 'preview' && body.mode !== 'apply') {
      return NextResponse.json(
        { error: "mode must be 'preview' or 'apply'. Preview first, then confirm." },
        { status: 400 }
      );
    }
    if (body.mode === 'preview') {
      const preview = await previewMenuCsv(actor, body.csv);
      return NextResponse.json({ preview });
    }
    const report = await applyMenuCsv(actor, body.csv, getClientIp(request));
    return NextResponse.json({ report });
  } catch (err) {
    return jsonError(err);
  }
}
