import { NextResponse } from 'next/server';
import { getAuthenticatedUser, requireAuth } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import {
  favouriteInputSchema, favouriteRestaurantSchema, listCustomerFavourites,
  removeCustomerFavourite, saveCustomerFavourite,
} from '@/services/favourites';

export async function GET(request: Request) {
  try {
    const restaurantId = favouriteRestaurantSchema.safeParse(new URL(request.url).searchParams.get('restaurantId'));
    if (!restaurantId.success) return NextResponse.json({ error: 'Invalid restaurant ID.' }, { status: 400 });
    const user = await getAuthenticatedUser();
    // Guests are intentionally not assigned cross-session favourite identities.
    if (!user) return NextResponse.json({ authenticated: false, menuItemIds: [] }, { headers: { 'Cache-Control': 'no-store' } });
    const menuItemIds = await listCustomerFavourites(user.id, restaurantId.data);
    return NextResponse.json({ authenticated: true, menuItemIds }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireAuth();
    const input = favouriteInputSchema.safeParse(await request.json());
    if (!input.success) return NextResponse.json({ error: 'Invalid favourite selection.' }, { status: 400 });
    await saveCustomerFavourite(user.id, input.data.restaurantId, input.data.menuItemId);
    return NextResponse.json({ saved: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireAuth();
    const input = favouriteInputSchema.safeParse(await request.json());
    if (!input.success) return NextResponse.json({ error: 'Invalid favourite selection.' }, { status: 400 });
    await removeCustomerFavourite(user.id, input.data.restaurantId, input.data.menuItemId);
    return NextResponse.json({ saved: false }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
