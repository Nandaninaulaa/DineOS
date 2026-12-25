import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { processRazorpayWebhook, refundPaymentRecord } from '@/services/payments';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  alert: vi.fn(),
}));

vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  requireSupabaseDb: () => ({ rpc: mocks.rpc, from: mocks.from }),
}));
vi.mock('@/services/alerts', () => ({ createOrTouchAlert: mocks.alert }));
vi.mock('@/services/receipts', () => ({ ensureReceiptForOrder: vi.fn(async () => null) }));

const fetchMock = vi.fn();
const KEY = '7b0c2f9e-3a51-4d6b-9c1e-2f8a4b6d0e11';
const actor = {
  role: 'OWNER',
  permissions: [PERMISSIONS.PAYMENTS_REFUND],
  restaurantId: 'rest-1',
  userId: 'user-1',
  memberId: 'member-1',
} as unknown as ActiveMembershipContext;

let payment: Record<string, unknown> | null;
let refundRow: Record<string, unknown>;
let created: boolean;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const entity = (over: Record<string, unknown> = {}) => ({
  id: 'rfnd_1',
  amount: 5000,
  payment_id: 'pay_1',
  status: 'processed',
  receipt: 'refund-1',
  notes: [],
  ...over,
});
const refund = (amountPaise = 5000) =>
  refundPaymentRecord(actor, 'payment-1', { requestKey: KEY, amountPaise, reason: 'Item unavailable' });
const calls = (name: string) => mocks.rpc.mock.calls.filter(([fn]) => fn === name);
const recorded = () => calls('rpc_record_razorpay_refund_result').map(([, args]) => args);
const methods = () => fetchMock.mock.calls.map(([, init]) => init?.method ?? 'GET');

function query(data: () => unknown) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    maybeSingle: async () => ({ data: data(), error: null }),
  };
  return builder;
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  vi.stubEnv('NEXT_PUBLIC_RAZORPAY_KEY_ID', 'rzp_test_key');
  vi.stubEnv('RAZORPAY_KEY_SECRET', 'test_secret');
  vi.stubEnv('RAZORPAY_WEBHOOK_SECRET', 'whsec_test');
  created = true;
  payment = {
    id: 'payment-1',
    amount_paise: 10000,
    razorpay_order_id: 'order_1',
    razorpay_payment_id: 'pay_1',
  };
  refundRow = {
    id: 'refund-1',
    restaurant_id: 'rest-1',
    payment_id: 'payment-1',
    request_key: KEY,
    amount_paise: 5000,
    status: 'PENDING',
    provider_refund_id: null,
    failure_reason: null,
    created_at: new Date().toISOString(),
  };
  mocks.from.mockImplementation((table: string) =>
    query(() => (table === 'payments' ? payment : { id: 'rest-1', payment_config: {} }))
  );
  mocks.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    let data: unknown = null;
    if (fn === 'rpc_reserve_razorpay_refund') {
      refundRow.amount_paise = args.p_amount_paise;
      data = { refund: refundRow, created };
    }
    if (fn === 'rpc_record_razorpay_refund_result') {
      data = { ...refundRow, status: args.p_status, failure_reason: args.p_failure_reason };
    }
    if (fn === 'rpc_refund_payment') data = payment;
    if (fn === 'rpc_process_razorpay_refund_webhook') {
      data = { duplicate: false, refund: { ...refundRow, status: args.p_status } };
    }
    if (fn === 'rpc_process_razorpay_webhook') {
      data = { duplicate: false, orderId: null, failedAlert: null };
    }
    return { data, error: null };
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('refundPaymentRecord', () => {
  it.each([10000, 2500])('refunds %i paise through Razorpay with an idempotency key', async (amount) => {
    fetchMock.mockResolvedValueOnce(json(entity({ amount })));
    const result = await refund(amount);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.razorpay.com/v1/payments/pay_1/refund');
    expect(init.method).toBe('POST');
    expect(init.headers['X-Refund-Idempotency']).toBe('refund-1');
    expect(JSON.parse(init.body)).toEqual({
      amount,
      speed: 'normal',
      receipt: 'refund-1',
      notes: { refund_id: 'refund-1' },
    });
    expect(recorded()[0]).toMatchObject({ p_status: 'PROCESSED', p_provider_refund_id: 'rfnd_1' });
    expect(result.refund?.status).toBe('PROCESSED');
  });

  it('records cash refunds without calling Razorpay', async () => {
    payment = { id: 'payment-1', razorpay_order_id: null, razorpay_payment_id: null };
    const result = await refund();
    expect(result.refund).toBeNull();
    expect(calls('rpc_refund_payment')).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps a provider-pending refund pending', async () => {
    fetchMock.mockResolvedValueOnce(json(entity({ status: 'pending' })));
    expect((await refund()).refund?.status).toBe('PENDING');
    expect(recorded()[0]).toMatchObject({ p_status: 'PENDING', p_provider_refund_id: 'rfnd_1' });
  });

  it('records FAILED and throws 502 when rejected and no refund exists', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ error: { description: 'Insufficient balance' } }, 400))
      .mockResolvedValueOnce(json({ items: [] }));
    await expect(refund()).rejects.toMatchObject({
      statusCode: 502,
      message: 'Razorpay refund failed: Insufficient balance',
    });
    expect(recorded()[0]).toMatchObject({ p_status: 'FAILED', p_provider_refund_id: null });
  });

  it('records the existing refund when a 400 hides one', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ error: { description: 'Duplicate receipt found' } }, 400))
      .mockResolvedValueOnce(json({ items: [entity()] }));
    expect((await refund()).refund?.status).toBe('PROCESSED');
    expect(recorded()).toHaveLength(1);
    expect(recorded()[0]).toMatchObject({ p_status: 'PROCESSED', p_provider_refund_id: 'rfnd_1' });
  });

  it('stays pending when a rejection cannot be checked', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ error: { description: 'Already processed' } }, 400))
      .mockResolvedValueOnce(json({}, 500));
    expect((await refund()).refund?.status).toBe('PENDING');
    expect(recorded()).toHaveLength(0);
  });

  it.each([
    ['timeout', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
    ['5xx', async () => json({}, 503)],
    ['429', async () => json({}, 429)],
    ['mismatched body', async () => json(entity({ amount: 1 }))],
  ])('records nothing after %s', async (_name, respond) => {
    fetchMock.mockImplementationOnce(respond);
    expect((await refund()).refund?.status).toBe('PENDING');
    expect(recorded()).toHaveLength(0);
  });

  it('finds the existing refund on retry and does not POST', async () => {
    created = false;
    fetchMock.mockResolvedValueOnce(json({ items: [entity()] }));
    await refund();
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.razorpay.com/v1/payments/pay_1/refunds?count=100'
    );
    expect(methods()).toEqual(['GET']);
    expect(recorded()[0]).toMatchObject({ p_provider_refund_id: 'rfnd_1' });
  });

  const missing = () => json({ items: [] });
  const rejection = (description: string) => json({ error: { description } }, 400);
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  const timeout = () => Promise.reject(new DOMException('timed out', 'TimeoutError'));

  it.each([0, 3, 72])(
    'resends the identical request for an unlisted refund that is %i hours old',
    async (age) => {
      fetchMock.mockImplementationOnce(timeout);
      expect((await refund()).refund?.status).toBe('PENDING');
      expect(recorded()).toHaveLength(0);

      created = false;
      refundRow.created_at = hoursAgo(age);
      fetchMock.mockResolvedValueOnce(missing()).mockResolvedValueOnce(json(entity()));
      expect((await refund()).refund?.status).toBe('PROCESSED');

      expect(methods()).toEqual(['POST', 'GET', 'POST']);
      const sent = ([url, init]: Parameters<typeof fetch>) => ({
        url,
        headers: init?.headers,
        body: init?.body,
      });
      const [first, , second] = fetchMock.mock.calls as Parameters<typeof fetch>[];
      expect(sent(second)).toEqual(sent(first));
      expect(sent(second).headers).toMatchObject({ 'X-Refund-Idempotency': 'refund-1' });
      expect(recorded()).toHaveLength(1);
      expect(recorded()[0]).toMatchObject({ p_status: 'PROCESSED', p_provider_refund_id: 'rfnd_1' });
    }
  );

  it.each([
    ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
    ['a 409', async () => json({}, 409)],
    ['a 5xx', async () => json({}, 503)],
  ])('stays pending when the resend gets %s', async (_name, respond) => {
    created = false;
    refundRow.created_at = hoursAgo(3);
    fetchMock.mockResolvedValueOnce(missing()).mockImplementationOnce(respond);
    expect((await refund()).refund?.status).toBe('PENDING');
    expect(methods()).toEqual(['GET', 'POST']);
    expect(recorded()).toHaveLength(0);
  });

  it.each([
    'Duplicate receipt found for this refund request.',
    'Refund has already been processed.',
    'The payment has been fully refunded already.',
    'The refund amount provided is greater than amount captured.',
    'The total refund amount is greater than the refund payment amount.',
    'The payment status should be captured for action to be taken.',
    'Request failed because another payment operation is in progress.',
  ])('stays pending when the resend is rejected with "%s"', async (description) => {
    created = false;
    fetchMock
      .mockResolvedValueOnce(missing())
      .mockResolvedValueOnce(rejection(description))
      .mockResolvedValueOnce(missing());
    expect((await refund()).refund?.status).toBe('PENDING');
    expect(methods()).toEqual(['GET', 'POST', 'GET']);
    expect(recorded()).toHaveLength(0);
  });

  it.each([
    'Duplicate receipt found for this refund request.',
    'Request failed because another payment operation is in progress.',
  ])('stays pending when the first attempt is rejected with "%s"', async (description) => {
    fetchMock
      .mockResolvedValueOnce(rejection(description))
      .mockResolvedValueOnce(missing());
    expect((await refund()).refund?.status).toBe('PENDING');
    expect(recorded()).toHaveLength(0);
  });

  it('records FAILED and throws 502 when the resend is definitely rejected', async () => {
    created = false;
    const reason = 'Your account does not have enough balance to carry out the refund operation.';
    fetchMock
      .mockResolvedValueOnce(missing())
      .mockResolvedValueOnce(rejection(reason))
      .mockResolvedValueOnce(missing());
    await expect(refund()).rejects.toMatchObject({
      statusCode: 502,
      message: `Razorpay refund failed: ${reason}`,
    });
    expect(recorded()[0]).toMatchObject({ p_status: 'FAILED', p_provider_refund_id: null });
  });

  it('records FAILED when the first attempt finds the payment already refunded', async () => {
    fetchMock
      .mockResolvedValueOnce(rejection('The payment has been fully refunded already.'))
      .mockResolvedValueOnce(missing());
    await expect(refund()).rejects.toMatchObject({ statusCode: 502 });
    expect(recorded()[0]).toMatchObject({ p_status: 'FAILED', p_provider_refund_id: null });
  });

  it.each([
    ['the lookup fails', () => json({}, 500), null],
    ['the first page is full', () => json({ items: Array(100).fill({}) }), null],
    ['a known refund id is missing', () => json({ items: [] }), 'rfnd_1'],
  ])('stays pending without a POST when %s', async (_name, respond, providerRefundId) => {
    created = false;
    refundRow.created_at = new Date(Date.now() - 3 * 60 * 1000).toISOString();
    refundRow.provider_refund_id = providerRefundId;
    fetchMock.mockResolvedValueOnce(respond());
    expect((await refund()).refund?.status).toBe('PENDING');
    expect(methods()).toEqual(['GET']);
    expect(recorded()).toHaveLength(0);
  });

  it('does not reserve without credentials', async () => {
    vi.stubEnv('RAZORPAY_KEY_SECRET', '');
    await expect(refund()).rejects.toMatchObject({ statusCode: 503 });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("returns 404 for another tenant's payment", async () => {
    payment = null;
    await expect(refund()).rejects.toMatchObject({ statusCode: 404 });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires the refund permission', async () => {
    await expect(
      refundPaymentRecord({ ...actor, role: 'WAITER', permissions: [] }, 'payment-1', {})
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.from).not.toHaveBeenCalled();
  });
});

describe('processRazorpayWebhook', () => {
  const send = (event: string, payload: unknown, signature?: string) => {
    const body = JSON.stringify({ event, payload });
    return processRazorpayWebhook(
      body,
      signature ?? createHmac('sha256', 'whsec_test').update(body).digest('hex')
    );
  };
  const refundEvent = (over: Record<string, unknown> = {}) => ({
    refund: { entity: entity({ notes: { refund_id: 'refund-1' }, ...over }) },
  });

  it.each([
    ['refund.processed', 'processed', 'PROCESSED'],
    ['refund.failed', 'failed', 'FAILED'],
    ['refund.created', 'processed', 'PROCESSED'],
  ])('reconciles %s from the entity status', async (event, status, expected) => {
    await send(event, refundEvent({ status }));
    expect(mocks.rpc).toHaveBeenCalledWith(
      'rpc_process_razorpay_refund_webhook',
      expect.objectContaining({
        p_event_id: `${event}:rfnd_1`,
        p_razorpay_payment_id: 'pay_1',
        p_provider_refund_id: 'rfnd_1',
        p_amount_paise: 5000,
        p_status: expected,
        p_reference: 'refund-1',
      })
    );
    expect(mocks.alert).toHaveBeenCalledTimes(expected === 'FAILED' ? 1 : 0);
  });

  it('reports a duplicate without alerting', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { duplicate: true, refund: null }, error: null });
    await expect(send('refund.processed', refundEvent())).resolves.toMatchObject({ duplicate: true });
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it('alerts staff about a failed refund replayed by payment.captured', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: {
        duplicate: false,
        orderId: 'order-row-1',
        failedAlert: null,
        failedRefunds: [{ ...refundRow, status: 'FAILED', failure_reason: 'bank' }],
      },
      error: null,
    });
    await send('payment.captured', { payment: { entity: { id: 'pay_1', order_id: 'order_1' } } });
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'PAYMENT_FAILED',
        title: 'Razorpay refund failed',
        description: 'bank',
        relatedEntityId: 'payment-1',
      })
    );
  });

  it('rejects a bad signature', async () => {
    await expect(send('refund.processed', refundEvent(), 'bad')).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([{ id: '' }, { payment_id: undefined }, { amount: 0 }, { amount: 1.5 }])(
    'rejects a malformed refund entity %o',
    async (over) => {
      await expect(send('refund.processed', refundEvent(over))).rejects.toMatchObject({
        statusCode: 400,
      });
      expect(mocks.rpc).not.toHaveBeenCalled();
    }
  );

  it('still sends payment events to the payment RPC', async () => {
    await send('payment.captured', { payment: { entity: { id: 'pay_1', order_id: 'order_1' } } });
    expect(mocks.rpc).toHaveBeenCalledWith(
      'rpc_process_razorpay_webhook',
      expect.objectContaining({ p_razorpay_order_id: 'order_1' })
    );
  });
});
