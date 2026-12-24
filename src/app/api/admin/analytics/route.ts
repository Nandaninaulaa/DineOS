import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { getRestaurantAnalytics, getRestaurantTimeZone } from '@/services/analytics';
import { resolveAnalyticsRange } from '@/services/analytics/logic';
import { getKitchenPreparation } from '@/services/analytics/kitchen-preparation-data';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.ANALYTICS_VIEW);
    const url = new URL(request.url);

    // Custom from/to dates are restaurant-local calendar days; presets keep
    // working exactly as before. Invalid ranges are a 400, not a silent
    // fallback to 7d numbers under the wrong label.
    const timeZone = await getRestaurantTimeZone(actor.restaurantId);
    const resolved = resolveAnalyticsRange(
      {
        range: url.searchParams.get('range'),
        from: url.searchParams.get('from'),
        to: url.searchParams.get('to'),
      },
      { timeZone }
    );
    if (!resolved.ok) throw new DomainError(resolved.error, 400);

    const { from, to, preset, label } = resolved.range;
    const [analytics, kitchenPreparation] = await Promise.all([
      getRestaurantAnalytics(actor.restaurantId, { from, to, timeZone }),
      getKitchenPreparation(actor.restaurantId, { from, to }, timeZone),
    ]);
    return NextResponse.json({
      range: { from: from.toISOString(), to: to.toISOString(), preset, label, timeZone },
      analytics: { ...analytics, kitchenPreparation },
    });
  } catch (err) {
    return jsonError(err);
  }
}
