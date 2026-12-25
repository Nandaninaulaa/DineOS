'use client';

import { Card } from '@/components/ui/primitives';
import type { aggregateKitchenPreparation } from '@/services/analytics/kitchen-preparation';

type Report = ReturnType<typeof aggregateKitchenPreparation> & {
  active: Array<{ status: string; count: number }>;
};
const minutes = (value: number | null) => value === null ? '—' : value.toFixed(1) + ' min';

export function KitchenPreparation({ report }: { report: Report }) {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: report.timeZone, dateStyle: 'medium', timeStyle: 'short',
  });
  const breakdowns = [
    { label: 'By ready date', rows: report.byDate.map(r => ({ ...r, key: r.date, label: r.date })) },
    { label: 'By menu category', rows: report.byCategory.map(r => ({ ...r, key: r.name, label: r.name })) },
    { label: 'By menu item', rows: report.byItem.map(r => ({ ...r, key: r.id, label: r.name })) },
  ];
  return (
    <Card className="space-y-4 p-6">
      <div>
        <h2 className="text-sm font-semibold text-[#171717]">Kitchen preparation times</h2>
        <p className="mt-1 text-xs text-[#525252]">
          {format.format(new Date(report.from))} – {format.format(new Date(report.to))} · {report.timeZone}
        </p>
        <p className="mt-1 text-xs text-[#525252]">
          Measures ACCEPTED → PREPARING to PREPARING → READY transitions. Orders are grouped by their
          ready date. Cancelled orders and incomplete histories are excluded.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          ['Completed observations', String(report.count)],
          ['Average preparation', minutes(report.averageMinutes)],
          ['Median preparation', minutes(report.medianMinutes)],
        ].map(([label, value]) => <div key={label} className="rounded-lg bg-[#f4f4f5] p-3">
          <p className="text-xs text-[#525252]">{label}</p>
          <p className="mt-1 text-lg font-medium tabular-nums">{value}</p>
        </div>)}
      </div>
      <p className="text-xs text-[#525252]">
        Active right now, across all dates · {report.active.map(a => a.status + ': ' + a.count).join(' · ')}
      </p>
      {!report.count && <p className="text-sm text-[#525252]">No valid preparation observations in this range.</p>}
      {breakdowns.map(section => <details key={section.label} className="rounded-lg border border-[#171717]/10 p-3">
        <summary className="cursor-pointer text-sm font-medium">{section.label}</summary>
        <div className="overflow-x-auto">
          <table className="mt-3 w-full text-left text-xs">
            <caption className="sr-only">{section.label} preparation times</caption>
            <thead><tr>{['Group', 'Orders', 'Average', 'Median'].map(h => <th key={h} scope="col" className="py-2">{h}</th>)}</tr></thead>
            <tbody>{section.rows.map(row => <tr key={row.key} className="border-t border-[#171717]/8">
              <th scope="row" className="py-2 font-medium">{row.label}</th><td>{row.count}</td>
              <td>{minutes(row.averageMinutes)}</td><td>{minutes(row.medianMinutes)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>)}
      <p className="text-xs text-[#525252]">
        Item and category figures describe whole-order preparation times for orders containing each item or
        category. Individual dish completion times are unavailable.
      </p>
    </Card>
  );
}

