import React from 'react';
import { StaffShell } from '@/components/staff/StaffShell';
import { requirePortalPageAccess } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const actor = await requirePortalPageAccess(['WAITER', 'KITCHEN', 'MANAGER', 'OWNER'], '/staff');

  return (
    <StaffShell
      restaurantName={actor.restaurantName}
      userName={actor.fullName || actor.email || 'Floor Staff'}
      role={actor.role}
      authMethod={actor.authMethod}
    >
      {children}
    </StaffShell>
  );
}
