import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { getRestaurantTimeZone } from '@/services/analytics';
import { getFinancialSummary } from '@/services/analytics/financial-data';
import { SUMMARY_PERIODS, resolveFinancialPeriod, type SummaryPeriod } from '@/services/analytics/financial-summary';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.ANALYTICS_VIEW);
    const params = new URL(request.url).searchParams;
    const period = (params.get('period') ?? 'daily') as SummaryPeriod;
    const anchor = params.get('date');
    if (!SUMMARY_PERIODS.includes(period)) throw new DomainError('Invalid summary period.', 400);
    const timeZone = await getRestaurantTimeZone(actor.restaurantId);
    try {
      resolveFinancialPeriod(period, anchor, timeZone);
    } catch {
      throw new DomainError('Choose a valid calendar date.', 400);
    }
    return NextResponse.json(await getFinancialSummary(actor.restaurantId, period, anchor, timeZone));
  } catch (err) {
    return jsonError(err);
  }
}
