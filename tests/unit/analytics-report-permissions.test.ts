import { describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/admin/analytics-reports/route';
import { PATCH } from '@/app/api/admin/analytics-reports/actions/route';
import { requireAuth, requireRestaurantAccess } from '@/lib/auth/session';
import { saveReportSchedule, mutateReportSchedule } from '@/services/analytics-reports';
import { DomainError } from '@/lib/errors';

vi.mock('@/lib/auth/session', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/auth/session')>(),
  requireAuth: vi.fn(),
  requireRestaurantAccess: vi.fn(),
}));
vi.mock('@/services/analytics-reports', () => ({ saveReportSchedule: vi.fn(), mutateReportSchedule: vi.fn(), listReportRecipients: vi.fn(), listReportSchedules: vi.fn() }));
const id = 'a8f25d0a-6c86-4b25-a9e8-19f6b6a1c7a1';
const request = (body: object) => new Request('http://localhost/api/admin/analytics-reports', { method: 'POST', body: JSON.stringify(body) });
const actor = { restaurantId: 'tenant-a', userId: 'user-a', authMethod: 'SUPABASE' } as Awaited<ReturnType<typeof requireRestaurantAccess>>;
const user = { id: 'user-a', emailConfirmedAt: '2026-12-26' } as Awaited<ReturnType<typeof requireAuth>>;

describe('report schedule authorization', () => {
  it('rejects denied restaurant access before invoking mutations', async () => {
    vi.mocked(requireRestaurantAccess).mockRejectedValue(new DomainError('Forbidden', 403));
    expect((await POST(request({ id }))).status).toBe(403);
    expect((await PATCH(request({ id, action: 'RESUME' }))).status).toBe(403);
    expect(saveReportSchedule).not.toHaveBeenCalled();
    expect(mutateReportSchedule).not.toHaveBeenCalled();
  });
  it('rejects a mismatched verified identity', async () => {
    vi.mocked(requireRestaurantAccess).mockResolvedValue(actor);
    vi.mocked(requireAuth).mockResolvedValue({ ...user, id: 'other-user' });
    expect((await POST(request({ id }))).status).toBe(403);
    expect((await PATCH(request({ id, action: 'PAUSE' }))).status).toBe(403);
    expect(saveReportSchedule).not.toHaveBeenCalled();
    expect(mutateReportSchedule).not.toHaveBeenCalled();
  });
  it('uses the authenticated tenant rather than a body-supplied tenant', async () => {
    vi.mocked(requireRestaurantAccess).mockResolvedValue(actor);
    vi.mocked(requireAuth).mockResolvedValue(user);
    await POST(request({ id, restaurantId: 'tenant-b' }));
    expect(saveReportSchedule).toHaveBeenCalledWith('tenant-a', 'user-a', expect.anything(), id);
    await PATCH(request({ id, action: 'PAUSE', restaurantId: 'tenant-b' }));
    expect(mutateReportSchedule).toHaveBeenCalledWith('tenant-a', id, 'PAUSE');
  });
});
