import Link from 'next/link';
import { CustomerText } from '@/contexts/LocaleContext';
import type { MessageKey } from '@/lib/i18n/messages';
import { ArrowRight, ClipboardList, Gamepad2, QrCode, Receipt, Utensils } from 'lucide-react';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { getValidatedDiningContext } from '@/services/tables';

export const dynamic = 'force-dynamic';

export default async function CustomerPortalPage() {
  const [user, dining] = await Promise.all([
    getAuthenticatedUser(),
    getValidatedDiningContext().catch(() => null),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1f1b16]/10 pb-4">
        <div>
          <h1 className="text-2xl font-medium tracking-tight text-[#1f1b16]">
            {dining ? <CustomerText id="home.welcome" values={{ restaurant: dining.restaurant.name }} /> : <CustomerText id="home.portal" />}
          </h1>
          <p className="text-sm text-[#5e554a]">
            {user ? <CustomerText id="home.signedIn" values={{ name: user.fullName || user.email || '' }} /> : dining ? <CustomerText id="home.seated" values={{ table: dining.table.tableNumber, section: dining.table.section || 'Main' }} /> : <CustomerText id="home.guest" />}
          </p>
        </div>
        {dining && (
          <Link
            href="/customer/menu"
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#c2410c] px-4 text-sm font-medium text-white hover:bg-[#9a3412] transition-colors"
          >
            <Utensils className="h-4 w-4" strokeWidth={1.75} />
            <CustomerText id="common.browseMenu" />
            <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
          </Link>
        )}
      </div>

      {dining ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              href: '/customer/menu',
              title: 'home.food',
              desc: 'home.foodDescription',
              icon: Utensils,
            },
            {
              href: '/customer/orders',
              title: 'home.tracker',
              desc: 'home.trackerDescription',
              icon: ClipboardList,
            },
            {
              href: '/customer/bills',
              title: 'home.bill',
              desc: 'home.billDescription',
              icon: Receipt,
            },
            {
              href: '/customer/games',
              title: 'home.games',
              desc: 'home.gamesDescription',
              icon: Gamepad2,
            },
          ].map((card) => {
            const Icon = card.icon;
            return (
              <Link
                key={card.href}
                href={card.href}
                className="rounded-xl border border-[#1f1b16]/10 bg-white p-5 space-y-2 hover:border-[#c2410c]/40 transition-colors"
              >
                <Icon className="h-5 w-5 text-[#c2410c]" strokeWidth={1.75} />
                <h2 className="text-sm font-semibold text-[#1f1b16]"><CustomerText id={card.title as MessageKey} /></h2>
                <p className="text-xs text-[#5e554a]"><CustomerText id={card.desc as MessageKey} /></p>
              </Link>
            );
          })}
        </div>
      ) : (
        <div className="rounded-2xl border border-[#1f1b16]/10 bg-white p-8 text-center space-y-3">
          <QrCode className="mx-auto h-10 w-10 text-[#c2410c]" strokeWidth={1.75} />
          <h2 className="text-base font-medium text-[#1f1b16]"><CustomerText id="home.noSession" /></h2>
          <p className="mx-auto max-w-md text-xs text-[#5e554a]">
            <CustomerText id="home.noSessionDescription" />
          </p>
          <div className="flex flex-col sm:flex-row sm:flex-wrap justify-center gap-3 pt-2">
            <Link
              href="/customer/orders"
              className="inline-flex min-h-11 sm:min-h-10 w-full sm:w-auto items-center justify-center rounded-lg border border-[#1f1b16]/15 bg-white px-4 text-xs font-medium text-[#1f1b16] hover:bg-[#fafafa] whitespace-nowrap"
            >
              <CustomerText id="home.pastOrders" />
            </Link>
            {!user && (
              <Link
                href="/login"
                className="inline-flex min-h-11 sm:min-h-10 w-full sm:w-auto items-center justify-center rounded-lg bg-[#c2410c] px-4 text-xs font-medium text-white hover:bg-[#9a3412] whitespace-nowrap"
              >
                <CustomerText id="home.signIn" />
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
