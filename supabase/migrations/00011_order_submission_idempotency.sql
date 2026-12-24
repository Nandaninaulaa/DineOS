-- Migration 00005: Atomic Customer Order Submission Idempotency
-- Scopes idempotency keys to (restaurant_id, table_session_id, actor_key, idempotency_key)
-- with canonical payload-hash verification, in-progress concurrency locking, and 24h TTL.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

DROP INDEX IF EXISTS public.uq_orders_restaurant_session_idempotency;

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_restaurant_session_actor_idempotency
  ON public.orders (
    restaurant_id,
    table_session_id,
    (
      CASE
        WHEN customer_id IS NOT NULL THEN 'customer:' || customer_id::text
        WHEN guest_session_id IS NOT NULL AND LENGTH(TRIM(guest_session_id)) > 0 THEN 'guest:' || TRIM(guest_session_id)
        ELSE 'session:' || table_session_id::text
      END
    ),
    idempotency_key
  )
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.order_idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  table_session_id UUID NOT NULL REFERENCES public.table_sessions(id) ON DELETE CASCADE,
  actor_key TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_order_idempotency_scope
  ON public.order_idempotency_keys (restaurant_id, table_session_id, actor_key, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_order_idempotency_expires_at
  ON public.order_idempotency_keys (expires_at);

ALTER TABLE public.order_idempotency_keys ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS order_idempotency_service_only ON public.order_idempotency_keys;
CREATE POLICY order_idempotency_service_only ON public.order_idempotency_keys
  FOR ALL USING (FALSE) WITH CHECK (FALSE);

-- Replace rpc_place_customer_order with transactional idempotency support.
DROP FUNCTION IF EXISTS public.rpc_place_customer_order(
  UUID, UUID, UUID, UUID, TEXT, order_status, INT, INT, INT, INT, INT, payment_method, TEXT, JSONB
);

CREATE OR REPLACE FUNCTION public.rpc_place_customer_order(
  p_restaurant_id UUID,
  p_table_id UUID,
  p_table_session_id UUID,
  p_customer_id UUID,
  p_guest_session_id TEXT,
  p_initial_status order_status,
  p_subtotal_paise INT,
  p_tax_amount_paise INT,
  p_service_charge_paise INT,
  p_discount_amount_paise INT,
  p_total_amount_paise INT,
  p_payment_method payment_method,
  p_special_instructions TEXT,
  p_items JSONB,
  p_idempotency_key TEXT DEFAULT NULL,
  p_payload_hash TEXT DEFAULT NULL,
  p_ttl_seconds INT DEFAULT 86400
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_next_seq INT;
  v_order public.orders%ROWTYPE;
  v_item JSONB;
  v_low_stock JSONB := '[]'::jsonb;
  v_actor_key TEXT;
  v_idem public.order_idempotency_keys%ROWTYPE;
  v_ttl INT := GREATEST(COALESCE(p_ttl_seconds, 86400), 60);
  v_lock_key BIGINT;
BEGIN
  IF p_idempotency_key IS NOT NULL THEN
    IF p_payload_hash IS NULL OR LENGTH(TRIM(p_payload_hash)) = 0 THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Payload hash is required with an idempotency key.' USING ERRCODE = 'P0001';
    END IF;

    v_actor_key := CASE
      WHEN p_customer_id IS NOT NULL THEN 'customer:' || p_customer_id::text
      WHEN p_guest_session_id IS NOT NULL AND LENGTH(TRIM(p_guest_session_id)) > 0 THEN 'guest:' || TRIM(p_guest_session_id)
      ELSE 'session:' || p_table_session_id::text
    END;

    -- Serialize concurrent submissions sharing the exact scoped idempotency tuple.
    v_lock_key := hashtextextended(
      p_restaurant_id::text || ':' || p_table_session_id::text || ':' || v_actor_key || ':' || p_idempotency_key,
      0
    );
    PERFORM pg_advisory_xact_lock(v_lock_key);

    WITH expired AS (
      DELETE FROM public.order_idempotency_keys
      WHERE restaurant_id = p_restaurant_id
        AND table_session_id = p_table_session_id
        AND actor_key = v_actor_key
        AND idempotency_key = p_idempotency_key
        AND expires_at <= NOW()
      RETURNING order_id
    )
    UPDATE public.orders
    SET idempotency_key = NULL
    FROM expired
    WHERE public.orders.id = expired.order_id
      AND public.orders.idempotency_key = p_idempotency_key;

    SELECT * INTO v_idem
    FROM public.order_idempotency_keys
    WHERE restaurant_id = p_restaurant_id
      AND table_session_id = p_table_session_id
      AND actor_key = v_actor_key
      AND idempotency_key = p_idempotency_key
    FOR UPDATE;

    IF FOUND THEN
      IF v_idem.payload_hash <> p_payload_hash THEN
        RAISE EXCEPTION 'RESTRO_ERR:409:Idempotency key cannot be reused with different order details.' USING ERRCODE = 'P0001';
      END IF;

      IF v_idem.status = 'COMPLETED' AND v_idem.order_id IS NOT NULL THEN
        SELECT * INTO v_order
        FROM public.orders
        WHERE id = v_idem.order_id AND restaurant_id = p_restaurant_id;

        IF FOUND THEN
          RETURN jsonb_build_object(
            'order', to_jsonb(v_order),
            'lowStockTriggered', '[]'::jsonb,
            'idempotentReplay', TRUE
          );
        END IF;
      END IF;

      RAISE EXCEPTION 'RESTRO_ERR:409:This order submission is already in progress. Please retry shortly.' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.order_idempotency_keys (
      restaurant_id, table_session_id, actor_key, idempotency_key,
      payload_hash, status, expires_at
    ) VALUES (
      p_restaurant_id, p_table_session_id, v_actor_key, p_idempotency_key,
      p_payload_hash, 'IN_PROGRESS', NOW() + make_interval(secs => v_ttl)
    )
    RETURNING * INTO v_idem;
  END IF;

  UPDATE public.restaurants
  SET order_sequence = order_sequence + 1, updated_at = NOW()
  WHERE id = p_restaurant_id
  RETURNING order_sequence INTO v_next_seq;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Restaurant not found.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.orders (
    restaurant_id, table_id, table_session_id, customer_id, guest_session_id,
    order_number, status, subtotal_paise, tax_amount_paise, service_charge_paise,
    discount_amount_paise, total_amount_paise, payment_status, preferred_payment_method,
    special_instructions, idempotency_key
  ) VALUES (
    p_restaurant_id, p_table_id, p_table_session_id, p_customer_id, p_guest_session_id,
    v_next_seq, p_initial_status, p_subtotal_paise, p_tax_amount_paise, p_service_charge_paise,
    p_discount_amount_paise, p_total_amount_paise, 'PENDING', p_payment_method,
    p_special_instructions, p_idempotency_key
  )
  RETURNING * INTO v_order;

  FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb))
  LOOP
    INSERT INTO public.order_items (
      restaurant_id, order_id, menu_item_id, item_name_snapshot, quantity,
      unit_price_snapshot_paise, customization_snapshot, special_instructions, total_price_paise
    ) VALUES (
      p_restaurant_id,
      v_order.id,
      (v_item->>'menuItemId')::uuid,
      v_item->>'itemNameSnapshot',
      (v_item->>'quantity')::int,
      (v_item->>'unitPriceSnapshotPaise')::int,
      COALESCE(v_item->'customizations', '[]'::jsonb),
      NULLIF(v_item->>'specialInstructions', ''),
      (v_item->>'totalPricePaise')::int
    );
  END LOOP;

  INSERT INTO public.order_status_history (
    restaurant_id, order_id, previous_status, new_status, notes
  ) VALUES (
    p_restaurant_id, v_order.id, NULL, 'PLACED', 'Customer placed order via QR dining'
  );

  IF p_initial_status = 'ACCEPTED' THEN
    INSERT INTO public.order_status_history (
      restaurant_id, order_id, previous_status, new_status, notes
    ) VALUES (
      p_restaurant_id, v_order.id, 'PLACED', 'ACCEPTED', 'Auto-accepted by restaurant settings'
    );
  END IF;

  IF v_order.total_amount_paise > 0 THEN
    INSERT INTO public.payments (
      restaurant_id, order_id, amount_paise, method, status, idempotency_key
    ) VALUES (
      p_restaurant_id, v_order.id, v_order.total_amount_paise, p_payment_method, 'PENDING',
      'order:' || v_order.id::text || ':initial'
    );
  END IF;

  IF p_initial_status = 'ACCEPTED' THEN
    v_low_stock := public.internal_deduct_inventory_for_order(p_restaurant_id, v_order.id, p_customer_id);
    SELECT * INTO v_order FROM public.orders WHERE id = v_order.id;
  END IF;

  IF v_idem.id IS NOT NULL THEN
    UPDATE public.order_idempotency_keys
    SET status = 'COMPLETED', order_id = v_order.id, updated_at = NOW()
    WHERE id = v_idem.id;
  END IF;

  RETURN jsonb_build_object(
    'order', to_jsonb(v_order),
    'lowStockTriggered', COALESCE(v_low_stock, '[]'::jsonb),
    'idempotentReplay', FALSE
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_place_customer_order(
  UUID, UUID, UUID, UUID, TEXT, order_status, INT, INT, INT, INT, INT, payment_method, TEXT, JSONB, TEXT, TEXT, INT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rpc_place_customer_order(
  UUID, UUID, UUID, UUID, TEXT, order_status, INT, INT, INT, INT, INT, payment_method, TEXT, JSONB, TEXT, TEXT, INT
) TO service_role;
