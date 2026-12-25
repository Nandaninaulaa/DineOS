-- Confirm Razorpay refunds with the provider before recording them as refunded.
--
-- Run after 00004_validate_split_participant_reconcile.sql. Before this,
-- rpc_refund_payment() marked every payment as refunded without contacting
-- Razorpay. Refunds now have their own rows (payment_refunds): a Razorpay
-- refund is reserved as PENDING, and payments.refunded_amount_paise, the
-- payment status and the order status change only when Razorpay reports it as
-- processed. Cash refunds are still recorded immediately.
--
-- Apply this before deploying the application code that calls these functions.
-- No backfill: earlier refunds have no provider reference, so this migration
-- cannot tell which of them reached Razorpay. Review those in the Razorpay
-- dashboard:
--   SELECT id, razorpay_payment_id, refunded_amount_paise FROM public.payments
--   WHERE refunded_amount_paise > 0 AND razorpay_payment_id IS NOT NULL;

DO $$ BEGIN
  CREATE TYPE refund_status AS ENUM ('PENDING', 'PROCESSED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.payment_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  payment_id UUID NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
  request_key UUID NOT NULL DEFAULT gen_random_uuid(),
  amount_paise INT NOT NULL CHECK (amount_paise > 0),
  reason TEXT NOT NULL,
  status refund_status NOT NULL DEFAULT 'PENDING',
  provider_refund_id TEXT,
  failure_reason TEXT,
  actor_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_member_id UUID REFERENCES public.restaurant_members(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_refunds_request_key ON public.payment_refunds(payment_id, request_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_refunds_provider_refund_id ON public.payment_refunds(provider_refund_id);
CREATE INDEX IF NOT EXISTS idx_payment_refunds_restaurant_created ON public.payment_refunds(restaurant_id, created_at);

ALTER TABLE public.payment_refunds ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "payment_refunds_staff_read" ON public.payment_refunds;
CREATE POLICY "payment_refunds_staff_read" ON public.payment_refunds
  FOR SELECT USING (public.has_restaurant_role(restaurant_id, ARRAY['OWNER', 'MANAGER']::member_role[]));

-- Adds a confirmed refund to the payment and order totals. The caller must
-- already hold the row lock on the payment.
CREATE OR REPLACE FUNCTION public.internal_apply_confirmed_refund(
  p_payment_id UUID,
  p_amount_paise INT
) RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
BEGIN
  UPDATE public.payments
  SET refunded_amount_paise = LEAST(amount_paise, refunded_amount_paise + p_amount_paise),
      status = CASE
        WHEN refunded_amount_paise + p_amount_paise >= amount_paise THEN 'REFUNDED'::payment_status
        ELSE 'PARTIALLY_REFUNDED'::payment_status
      END,
      updated_at = NOW()
  WHERE id = p_payment_id
  RETURNING * INTO v_payment;

  IF v_payment.status = 'REFUNDED' THEN
    -- Serialize refunds of one order, so the last one sees the others committed.
    PERFORM 1 FROM public.orders WHERE id = v_payment.order_id FOR UPDATE;

    -- An order can be settled by several payments, so it is refunded only once
    -- none of them still holds money.
    UPDATE public.orders
    SET payment_status = 'REFUNDED', updated_at = NOW()
    WHERE id = v_payment.order_id
      AND NOT EXISTS (
        SELECT 1 FROM public.payments
        WHERE order_id = v_payment.order_id AND status IN ('SUCCESS', 'PARTIALLY_REFUNDED')
      );
  END IF;

  RETURN v_payment;
END;
$$;

-- Moves a refund to the state Razorpay reported. Safe to call repeatedly and
-- out of order: PROCESSED is final, and FAILED can only become PROCESSED.
CREATE OR REPLACE FUNCTION public.internal_transition_refund(
  p_refund_id UUID,
  p_status refund_status,
  p_provider_refund_id TEXT,
  p_failure_reason TEXT,
  p_source TEXT,
  p_ip_address TEXT DEFAULT NULL
) RETURNS public.payment_refunds
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_before public.payment_refunds%ROWTYPE;
  v_after public.payment_refunds%ROWTYPE;
BEGIN
  -- Lock the payment first, in the same order as rpc_reserve_razorpay_refund().
  PERFORM 1 FROM public.payments
  WHERE id = (SELECT payment_id FROM public.payment_refunds WHERE id = p_refund_id)
  FOR UPDATE;

  SELECT * INTO v_before FROM public.payment_refunds WHERE id = p_refund_id FOR UPDATE;

  IF v_before.provider_refund_id <> p_provider_refund_id THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:This refund is already linked to another Razorpay refund.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.payment_refunds
  SET provider_refund_id = COALESCE(provider_refund_id, p_provider_refund_id),
      status = CASE
        WHEN status = 'PENDING' OR p_status = 'PROCESSED' THEN p_status
        ELSE status
      END,
      updated_at = NOW()
  WHERE id = p_refund_id
  RETURNING * INTO v_after;

  IF v_after.status = v_before.status
     AND v_after.provider_refund_id IS NOT DISTINCT FROM v_before.provider_refund_id THEN
    RETURN v_before;
  END IF;

  UPDATE public.payment_refunds
  SET failure_reason = CASE
        WHEN status = 'FAILED' THEN COALESCE(failure_reason, NULLIF(p_failure_reason, ''), 'Razorpay could not process this refund')
      END
  WHERE id = p_refund_id
  RETURNING * INTO v_after;

  IF v_after.status = 'PROCESSED' AND v_before.status <> 'PROCESSED' THEN
    PERFORM public.internal_apply_confirmed_refund(v_after.payment_id, v_after.amount_paise);
  END IF;

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    v_after.restaurant_id,
    v_after.actor_user_id,
    v_after.actor_member_id,
    CASE v_after.status
      WHEN 'PROCESSED' THEN 'PAYMENT_REFUNDED'
      WHEN 'FAILED' THEN 'PAYMENT_REFUND_FAILED'
      ELSE 'PAYMENT_REFUND_PENDING'
    END,
    'payment',
    v_after.payment_id::text,
    jsonb_build_object(
      'refundId', v_after.id,
      'providerRefundId', v_after.provider_refund_id,
      'amountPaise', v_after.amount_paise,
      'reason', v_after.reason,
      'previousStatus', v_before.status,
      'nextStatus', v_after.status,
      'failureReason', v_after.failure_reason,
      'source', p_source
    ),
    p_ip_address
  );

  RETURN v_after;
END;
$$;

-- Records the intent to refund before Razorpay is called. Repeating a request
-- key returns the existing row instead of reserving a second refund.
CREATE OR REPLACE FUNCTION public.rpc_reserve_razorpay_refund(
  p_restaurant_id UUID,
  p_payment_id UUID,
  p_request_key UUID,
  p_amount_paise INT,
  p_reason TEXT,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_refund public.payment_refunds%ROWTYPE;
  v_pending INT;
BEGIN
  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Payment record not found.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_refund
  FROM public.payment_refunds
  WHERE payment_id = p_payment_id AND request_key = p_request_key;

  IF FOUND THEN
    IF v_refund.amount_paise <> p_amount_paise THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:This refund request was already used for a different amount.' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object('refund', to_jsonb(v_refund), 'created', false);
  END IF;

  IF v_payment.status NOT IN ('SUCCESS', 'PARTIALLY_REFUNDED') THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Only successful payments can be refunded.' USING ERRCODE = 'P0001';
  END IF;

  IF v_payment.razorpay_payment_id IS NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:This payment has no Razorpay payment reference to refund.' USING ERRCODE = 'P0001';
  END IF;

  -- Without a provider refund ID we do not know whether Razorpay accepted the
  -- earlier request, so a second one could refund the customer twice.
  IF EXISTS (
    SELECT 1 FROM public.payment_refunds
    WHERE payment_id = p_payment_id AND status = 'PENDING' AND provider_refund_id IS NULL
  ) THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:An earlier refund for this payment is still unconfirmed. Retry it before starting another.' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(amount_paise), 0) INTO v_pending
  FROM public.payment_refunds
  WHERE payment_id = p_payment_id AND status = 'PENDING';

  IF p_amount_paise > v_payment.amount_paise - v_payment.refunded_amount_paise - v_pending THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Refund amount exceeds remaining refundable balance.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.payment_refunds (
    restaurant_id, payment_id, request_key, amount_paise, reason, actor_user_id, actor_member_id
  ) VALUES (
    p_restaurant_id, p_payment_id, p_request_key, p_amount_paise, p_reason, p_actor_user_id, p_actor_member_id
  )
  RETURNING * INTO v_refund;

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    p_restaurant_id,
    p_actor_user_id,
    p_actor_member_id,
    'PAYMENT_REFUND_REQUESTED',
    'payment',
    p_payment_id::text,
    jsonb_build_object(
      'refundId', v_refund.id,
      'amountPaise', p_amount_paise,
      'reason', p_reason,
      'nextStatus', v_refund.status
    ),
    p_ip_address
  );

  RETURN jsonb_build_object('refund', to_jsonb(v_refund), 'created', true);
END;
$$;

-- Records what Razorpay answered to a refund API call.
CREATE OR REPLACE FUNCTION public.rpc_record_razorpay_refund_result(
  p_restaurant_id UUID,
  p_refund_id UUID,
  p_status refund_status,
  p_provider_refund_id TEXT DEFAULT NULL,
  p_failure_reason TEXT DEFAULT NULL,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.payment_refunds WHERE id = p_refund_id AND restaurant_id = p_restaurant_id
  ) THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Refund record not found.' USING ERRCODE = 'P0001';
  END IF;

  RETURN to_jsonb(public.internal_transition_refund(
    p_refund_id, p_status, NULLIF(p_provider_refund_id, ''), p_failure_reason, 'api', p_ip_address
  ));
END;
$$;

-- Finds stored refund events that still wait for their payment to be captured.
CREATE INDEX IF NOT EXISTS idx_payment_webhook_events_pending_refund
  ON public.payment_webhook_events ((payload #>> '{payload,refund,entity,payment_id}'))
  WHERE status = 'PENDING';

-- Applies one stored refund event and marks it PROCESSED. Returns NULL and
-- leaves the event PENDING while it cannot be applied: the payment is unknown
-- or not captured yet, or the amount exceeds what is left to refund. The tenant
-- always comes from our own payment row, never from the payload.
CREATE OR REPLACE FUNCTION public.internal_apply_razorpay_refund_event(
  p_webhook_id UUID,
  p_razorpay_payment_id TEXT,
  p_provider_refund_id TEXT,
  p_amount_paise INT,
  p_status refund_status,
  p_reference TEXT,
  p_failure_reason TEXT
) RETURNS public.payment_refunds
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_refund public.payment_refunds%ROWTYPE;
BEGIN
  SELECT * INTO v_payment
  FROM public.payments
  WHERE razorpay_payment_id = p_razorpay_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE public.payment_webhook_events
  SET restaurant_id = v_payment.restaurant_id
  WHERE id = p_webhook_id;

  IF v_payment.status NOT IN ('SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED') THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_refund
  FROM public.payment_refunds
  WHERE payment_id = v_payment.id AND provider_refund_id = p_provider_refund_id;

  -- The webhook can arrive before the API response that carries the refund ID.
  IF NOT FOUND THEN
    SELECT * INTO v_refund
    FROM public.payment_refunds
    WHERE payment_id = v_payment.id
      AND id::text = p_reference
      AND provider_refund_id IS NULL
      AND amount_paise = p_amount_paise;
  END IF;

  -- Refunds issued from the Razorpay dashboard have no row here yet.
  IF v_refund.id IS NULL THEN
    IF p_amount_paise > v_payment.amount_paise - v_payment.refunded_amount_paise THEN
      RETURN NULL;
    END IF;

    INSERT INTO public.payment_refunds (restaurant_id, payment_id, amount_paise, reason)
    VALUES (v_payment.restaurant_id, v_payment.id, p_amount_paise, 'Refund issued from Razorpay')
    RETURNING * INTO v_refund;
  END IF;

  v_refund := public.internal_transition_refund(
    v_refund.id, p_status, p_provider_refund_id, p_failure_reason, 'webhook'
  );

  -- Not NOW(): a refund replayed at capture must sort after the payment.captured
  -- event stored by the same transaction. The payment reconciliation report
  -- treats the latest event as the current provider status.
  UPDATE public.payment_webhook_events
  SET status = 'PROCESSED', processed_at = clock_timestamp()
  WHERE id = p_webhook_id;

  RETURN v_refund;
END;
$$;

-- Applies the refund events that arrived before this payment was captured.
-- Returns the refunds that failed, so the caller can alert staff.
CREATE OR REPLACE FUNCTION public.internal_replay_razorpay_refund_events(
  p_payment_id UUID
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event RECORD;
BEGIN
  FOR v_event IN
    SELECT e.id, e.payload #> '{payload,refund,entity}' AS entity
    FROM public.payment_webhook_events e
    JOIN public.payments p
      ON p.razorpay_payment_id = e.payload #>> '{payload,refund,entity,payment_id}'
    WHERE p.id = p_payment_id AND e.status = 'PENDING'
    ORDER BY e.processed_at, e.id
  LOOP
    -- Reads the payload the same way as processRazorpayRefundEvent().
    PERFORM public.internal_apply_razorpay_refund_event(
      v_event.id,
      v_event.entity ->> 'payment_id',
      v_event.entity ->> 'id',
      (v_event.entity ->> 'amount')::int,
      CASE v_event.entity ->> 'status'
        WHEN 'processed' THEN 'PROCESSED'
        WHEN 'failed' THEN 'FAILED'
        ELSE 'PENDING'
      END::refund_status,
      COALESCE(NULLIF(v_event.entity #>> '{notes,refund_id}', ''), v_event.entity ->> 'receipt'),
      NULL
    );
  END LOOP;

  RETURN (
    SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
    FROM public.payment_refunds r
    WHERE r.payment_id = p_payment_id AND r.status = 'FAILED'
  );
END;
$$;

-- Reconciles refund.* webhooks. An event that cannot be applied yet stays
-- PENDING until the payment is captured or the same event is delivered again.
-- shortcut: an event over the balance of an already captured payment waits for
-- manual review, add a staff alert if these ever show up.
CREATE OR REPLACE FUNCTION public.rpc_process_razorpay_refund_webhook(
  p_event_id TEXT,
  p_event_type TEXT,
  p_payload JSONB,
  p_razorpay_payment_id TEXT,
  p_provider_refund_id TEXT,
  p_amount_paise INT,
  p_status refund_status,
  p_reference TEXT DEFAULT NULL,
  p_failure_reason TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_webhook_id UUID;
  v_refund public.payment_refunds%ROWTYPE;
BEGIN
  -- Before capture our payment row does not hold this payment ID, so there is no
  -- row to lock. This lock stops a capture from missing an event being stored.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_razorpay_payment_id, 0));

  INSERT INTO public.payment_webhook_events (provider, event_id, event_type, payload, status)
  VALUES ('RAZORPAY', p_event_id, p_event_type, COALESCE(p_payload, '{}'::jsonb), 'PENDING')
  ON CONFLICT (event_id) DO NOTHING;

  SELECT id INTO v_webhook_id
  FROM public.payment_webhook_events
  WHERE event_id = p_event_id AND status = 'PENDING';

  IF v_webhook_id IS NULL THEN
    RETURN jsonb_build_object('duplicate', true, 'refund', NULL);
  END IF;

  v_refund := public.internal_apply_razorpay_refund_event(
    v_webhook_id, p_razorpay_payment_id, p_provider_refund_id, p_amount_paise,
    p_status, p_reference, p_failure_reason
  );

  RETURN jsonb_build_object(
    'duplicate', false,
    'refund', CASE WHEN v_refund.id IS NOT NULL THEN to_jsonb(v_refund) END
  );
END;
$$;

-- Cash refunds only: a Razorpay payment must go through the provider.
CREATE OR REPLACE FUNCTION public.rpc_refund_payment(
  p_restaurant_id UUID,
  p_payment_id UUID,
  p_amount_paise INT,
  p_reason TEXT,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_updated public.payments%ROWTYPE;
BEGIN
  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Payment record not found.' USING ERRCODE = 'P0001';
  END IF;

  IF v_payment.razorpay_order_id IS NOT NULL OR v_payment.razorpay_payment_id IS NOT NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Razorpay payments must be refunded through Razorpay.' USING ERRCODE = 'P0001';
  END IF;

  IF v_payment.status NOT IN ('SUCCESS', 'PARTIALLY_REFUNDED') THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Only successful payments can be refunded.' USING ERRCODE = 'P0001';
  END IF;

  IF p_amount_paise > v_payment.amount_paise - v_payment.refunded_amount_paise THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Refund amount exceeds remaining refundable balance.' USING ERRCODE = 'P0001';
  END IF;

  v_updated := public.internal_apply_confirmed_refund(v_payment.id, p_amount_paise);

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    p_restaurant_id,
    p_actor_user_id,
    p_actor_member_id,
    'PAYMENT_REFUNDED',
    'payment',
    v_payment.id::text,
    jsonb_build_object('amountPaise', p_amount_paise, 'reason', p_reason, 'nextStatus', v_updated.status::text),
    p_ip_address
  );

  RETURN to_jsonb(v_updated);
END;
$$;

-- The next two functions differ from 00002 in two ways: a late or repeated
-- capture/failure event must not overwrite a refunded payment, and a capture
-- replays the refund events that arrived before it.
CREATE OR REPLACE FUNCTION public.rpc_capture_razorpay_payment(
  p_payment_id UUID,
  p_razorpay_payment_id TEXT,
  p_razorpay_signature TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_failed_refunds JSONB;
BEGIN
  -- Same lock, taken before the payment row, as rpc_process_razorpay_refund_webhook().
  PERFORM pg_advisory_xact_lock(hashtextextended(p_razorpay_payment_id, 0));

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Payment order record not found.' USING ERRCODE = 'P0001';
  END IF;

  IF v_payment.status IN ('SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED') THEN
    RETURN jsonb_build_object('payment', to_jsonb(v_payment), 'alreadyProcessed', true, 'failedRefunds', '[]'::jsonb);
  END IF;

  UPDATE public.payments
  SET status = 'SUCCESS',
      razorpay_payment_id = p_razorpay_payment_id,
      razorpay_signature = p_razorpay_signature,
      confirmed_at = NOW(),
      updated_at = NOW()
  WHERE id = v_payment.id
  RETURNING * INTO v_payment;

  PERFORM public.internal_reconcile_payment_success(
    v_payment.order_id,
    v_payment.restaurant_id,
    v_payment.split_participant_id,
    v_payment.amount_paise,
    'UPI'
  );

  v_failed_refunds := public.internal_replay_razorpay_refund_events(v_payment.id);
  SELECT * INTO v_payment FROM public.payments WHERE id = v_payment.id;

  RETURN jsonb_build_object(
    'payment', to_jsonb(v_payment),
    'alreadyProcessed', false,
    'failedRefunds', v_failed_refunds
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_process_razorpay_webhook(
  p_event_id TEXT,
  p_event_type TEXT,
  p_payload JSONB,
  p_razorpay_order_id TEXT DEFAULT NULL,
  p_razorpay_payment_id TEXT DEFAULT NULL,
  p_error_description TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_webhook_id UUID;
  v_payment public.payments%ROWTYPE;
  v_reason TEXT;
  v_failed_refunds JSONB := '[]'::jsonb;
BEGIN
  INSERT INTO public.payment_webhook_events (provider, event_id, event_type, payload, status)
  VALUES ('RAZORPAY', p_event_id, p_event_type, COALESCE(p_payload, '{}'::jsonb), 'PROCESSED')
  ON CONFLICT (event_id) DO NOTHING
  RETURNING id INTO v_webhook_id;

  IF v_webhook_id IS NULL THEN
    RETURN jsonb_build_object('duplicate', true, 'orderId', NULL, 'failedAlert', NULL);
  END IF;

  IF p_razorpay_order_id IS NULL OR p_razorpay_order_id = '' THEN
    RETURN jsonb_build_object('duplicate', false, 'orderId', NULL, 'failedAlert', NULL);
  END IF;

  -- Same lock, taken before the payment row, as rpc_process_razorpay_refund_webhook().
  PERFORM pg_advisory_xact_lock(hashtextextended(p_razorpay_payment_id, 0));

  SELECT * INTO v_payment
  FROM public.payments
  WHERE razorpay_order_id = p_razorpay_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('duplicate', false, 'orderId', NULL, 'failedAlert', NULL);
  END IF;

  UPDATE public.payment_webhook_events
  SET restaurant_id = v_payment.restaurant_id
  WHERE id = v_webhook_id;

  IF p_event_type IN ('payment.captured', 'order.paid') THEN
    IF v_payment.status NOT IN ('SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED') THEN
      UPDATE public.payments
      SET status = 'SUCCESS',
          razorpay_payment_id = COALESCE(NULLIF(p_razorpay_payment_id, ''), razorpay_payment_id),
          confirmed_at = NOW(),
          updated_at = NOW()
      WHERE id = v_payment.id;

      PERFORM public.internal_reconcile_payment_success(
        v_payment.order_id,
        v_payment.restaurant_id,
        v_payment.split_participant_id,
        v_payment.amount_paise,
        'UPI'
      );

      v_failed_refunds := public.internal_replay_razorpay_refund_events(v_payment.id);
    END IF;
    RETURN jsonb_build_object(
      'duplicate', false,
      'orderId', v_payment.order_id,
      'failedAlert', NULL,
      'failedRefunds', v_failed_refunds
    );
  END IF;

  IF p_event_type = 'payment.failed'
     AND v_payment.status NOT IN ('SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED') THEN
    v_reason := COALESCE(NULLIF(p_error_description, ''), 'Online payment failed');
    UPDATE public.payments
    SET status = 'FAILED',
        razorpay_payment_id = COALESCE(NULLIF(p_razorpay_payment_id, ''), razorpay_payment_id),
        failure_reason = v_reason,
        updated_at = NOW()
    WHERE id = v_payment.id;

    RETURN jsonb_build_object(
      'duplicate', false,
      'orderId', v_payment.order_id,
      'failedAlert', jsonb_build_object(
        'restaurantId', v_payment.restaurant_id,
        'orderId', v_payment.order_id,
        'reason', v_reason
      )
    );
  END IF;

  RETURN jsonb_build_object('duplicate', false, 'orderId', NULL, 'failedAlert', NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.internal_apply_confirmed_refund(UUID, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.internal_apply_confirmed_refund(UUID, INT) TO service_role;

REVOKE ALL ON FUNCTION public.internal_transition_refund(UUID, refund_status, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.internal_transition_refund(UUID, refund_status, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_reserve_razorpay_refund(UUID, UUID, UUID, INT, TEXT, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_reserve_razorpay_refund(UUID, UUID, UUID, INT, TEXT, UUID, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_record_razorpay_refund_result(UUID, UUID, refund_status, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_razorpay_refund_result(UUID, UUID, refund_status, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.internal_apply_razorpay_refund_event(UUID, TEXT, TEXT, INT, refund_status, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.internal_apply_razorpay_refund_event(UUID, TEXT, TEXT, INT, refund_status, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.internal_replay_razorpay_refund_events(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.internal_replay_razorpay_refund_events(UUID) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_process_razorpay_refund_webhook(TEXT, TEXT, JSONB, TEXT, TEXT, INT, refund_status, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_process_razorpay_refund_webhook(TEXT, TEXT, JSONB, TEXT, TEXT, INT, refund_status, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_refund_payment(UUID, UUID, INT, TEXT, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_refund_payment(UUID, UUID, INT, TEXT, UUID, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_capture_razorpay_payment(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_capture_razorpay_payment(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_process_razorpay_webhook(TEXT, TEXT, JSONB, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_process_razorpay_webhook(TEXT, TEXT, JSONB, TEXT, TEXT, TEXT) TO service_role;
