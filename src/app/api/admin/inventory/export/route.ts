import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { exportInventoryCsv } from '@/services/inventory';

/**
 * GET /api/admin/inventory/export?type=stock
 * GET /api/admin/inventory/export?type=movements&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Same permission as viewing inventory; the restaurant scope always comes
 * from the signed-in actor, never from a client-supplied id.
 */
export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(
      ['OWNER', 'MANAGER', 'KITCHEN'],
      PERMISSIONS.INVENTORY_VIEW
    );
    const url = new URL(request.url);
    const type = url.searchParams.get('type') ?? 'stock';
    if (type !== 'stock' && type !== 'movements') {
      throw new DomainError('type must be stock or movements', 400);
    }

    const { filename, csv } = await exportInventoryCsv(actor.restaurantId, type, {
      from: url.searchParams.get('from'),
      to: url.searchParams.get('to'),
    });

    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
