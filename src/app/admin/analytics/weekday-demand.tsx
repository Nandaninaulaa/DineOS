'use client';

import { Card } from '@/components/ui/primitives';
import { formatINR } from '@/lib/utils';
import type { aggregateWeekdayDemand } from '@/services/analytics/logic';

export function WeekdayDemand({ demand }: { demand: ReturnType<typeof aggregateWeekdayDemand> }) {
  const max = Math.max(0, ...demand.days.map((day) => day.ordersPerDay));
  const total = demand.days.reduce((sum, day) => sum + day.orders, 0);
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: demand.timeZone, dateStyle: 'medium', timeStyle: 'short',
  });
  const number = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
  return (
    <Card className="space-y-4 p-6">
      <div>
        <h2 className="text-sm font-semibold text-[#171717]">Weekday demand</h2>
        <p className="mt-1 text-xs text-[#525252]">
          {formatter.format(new Date(demand.from))} – {formatter.format(new Date(demand.to))} · {demand.timeZone}
        </p>
        <p className="mt-1 text-xs text-[#525252]">
          Bars show orders per equivalent local day. Partial days contribute proportionally to the sample.
          Cancelled orders are excluded. Order value reflects placed orders and may differ from collections.
        </p>
      </div>
      {total === 0 && <p className="text-xs text-[#737373]">No orders in this sample period.</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <caption className="sr-only">Order demand by restaurant-local weekday</caption>
          <thead className="border-b border-[#171717]/10 text-[#737373]">
            <tr>
              <th scope="col" className="py-2">Weekday</th>
              <th scope="col" className="py-2">Sample days</th>
              <th scope="col" className="py-2">Orders</th>
              <th scope="col" className="min-w-32 py-2">Orders / day</th>
              <th scope="col" className="py-2 text-right">Order value</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#171717]/8">
            {demand.days.map((day) => (
              <tr key={day.name}>
                <th scope="row" className="py-2.5 font-medium">{day.name}</th>
                <td className="py-2.5 tabular-nums" title={day.calendarDays + ' local dates touched'}>
                  {number.format(day.dayEquivalents)}
                </td>
                <td className="py-2.5 tabular-nums">{day.orders}</td>
                <td className="py-2.5 pr-3">
                  {day.dayEquivalents > 0 ? number.format(day.ordersPerDay) : '—'}
                  <div className="mt-1 h-1.5 rounded-full bg-[#f4f4f5]" aria-hidden="true">
                    <div className="h-full rounded-full bg-[#c2410c]" style={{ width: (max ? day.ordersPerDay / max * 100 : 0) + '%' }} />
                  </div>
                </td>
                <td className="py-2.5 text-right tabular-nums">{formatINR(day.orderValuePaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

