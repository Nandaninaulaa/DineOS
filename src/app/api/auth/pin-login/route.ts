import { NextResponse } from 'next/server';
import { clearActiveRestaurantCookie } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapList, unwrapMaybe } from '@/lib/db';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { checkRateLimit, RATE_LIMIT_POLICIES, rateLimitResponse } from '@/lib/security/rate-limit';
import { createServerClient } from '@/lib/supabase/server';
import { verifyStaffPinLogin } from '@/services/auth';
import type { DbProfileRow, DbRestaurantMemberRow, DbRestaurantRow } from '@/types/database';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const slug = url.searchParams.get('slug')?.trim().toLowerCase();
    if (!slug) {
      return NextResponse.json({ error: 'Restaurant slug is required' }, { status: 400 });
    }

    const ip = getClientIp(request);
    const rl = await checkRateLimit(
      `pin-roster:${slug}:${ip || 'local'}`,
      RATE_LIMIT_POLICIES.pinRoster
    );
    if (!rl.allowed) {
      return rateLimitResponse(rl, 'Too many requests. Please wait.');
    }

    const db = requireSupabaseDb();
    const restaurant = unwrapMaybe(
      await db
        .from('restaurants')
        .select('id, name, slug, is_active')
        .eq('slug', slug)
        .maybeSingle<Pick<DbRestaurantRow, 'id' | 'name' | 'slug' | 'is_active'>>(),
      'pinRosterRestaurant'
    );

    if (!restaurant || !restaurant.is_active) {
      return NextResponse.json({ error: 'Restaurant not found' }, { status: 404 });
    }

    const memberRows = unwrapList(
      await db
        .from('restaurant_members')
        .select('id, user_id, role, department')
        .eq('restaurant_id', restaurant.id)
        .eq('status', 'ACTIVE')
        .not('pin_hash', 'is', null)
        .returns<Array<Pick<DbRestaurantMemberRow, 'id' | 'user_id' | 'role' | 'department'>>>(),
      'pinRosterMembers'
    );

    const userIds = Array.from(new Set(memberRows.map((m) => m.user_id)));
    const profileRows =
      userIds.length > 0
        ? unwrapList(
            await db
              .from('profiles')
              .select('id, full_name')
              .in('id', userIds)
              .returns<Array<Pick<DbProfileRow, 'id' | 'full_name'>>>(),
            'pinRosterProfiles'
          )
        : [];

    const profileMap = new Map(profileRows.map((p) => [p.id, p.full_name]));
    const staff = memberRows.map((m) => ({
      memberId: m.id,
      fullName: profileMap.get(m.user_id) ?? null,
      role: m.role,
      department: m.department,
    }));

    return NextResponse.json({ restaurantName: restaurant.name, staff });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const ip = getClientIp(request);
    const result = await verifyStaffPinLogin(body, ip);

    // Isolate shared-device PIN login from any previously active Supabase session
    const supabase = await createServerClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
    await clearActiveRestaurantCookie();

    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
