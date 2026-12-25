-- Configurable pricing rules and immutable per-order pricing snapshots.
-- Existing orders retain an empty snapshot; their stored financial totals are untouched.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pricing_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION public.rpc_place_customer_order_with_pricing_snapshot(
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
  p_pricing_snapshot JSONB,
  p_idempotency_key TEXT DEFAULT NULL,
  p_payload_hash TEXT DEFAULT NULL,
  p_ttl_seconds INT DEFAULT 86400
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result JSONB;
  v_order_id UUID;
  v_order JSONB;
BEGIN
  -- Delegate the established atomic order, payment, inventory and history path.
  v_result := public.rpc_place_customer_order(
    p_restaurant_id,
    p_table_id,
    p_table_session_id,
    p_customer_id,
    p_guest_session_id,
    p_initial_status,
    p_subtotal_paise,
    p_tax_amount_paise,
    p_service_charge_paise,
    p_discount_amount_paise,
    p_total_amount_paise,
    p_payment_method,
    p_special_instructions,
    p_items,
    p_idempotency_key,
    p_payload_hash,
    p_ttl_seconds
  );

  -- A replay must return the original immutable snapshot, even if pricing rules
  -- have changed since the first submission.
  IF COALESCE((v_result->>'idempotentReplay')::boolean, false) THEN
    RETURN v_result;
  END IF;

  v_order_id := (v_result->'order'->>'id')::uuid;
  UPDATE public.orders
  SET pricing_snapshot = COALESCE(p_pricing_snapshot, '{}'::jsonb)
  WHERE id = v_order_id AND restaurant_id = p_restaurant_id
  RETURNING to_jsonb(orders) INTO v_order;

  IF v_order IS NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:500:Could not persist pricing snapshot.' USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_set(v_result, '{order}', v_order, true);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_place_customer_order_with_pricing_snapshot(
  UUID, UUID, UUID, UUID, TEXT, order_status, INT, INT, INT, INT, INT,
  payment_method, TEXT, JSONB, JSONB, TEXT, TEXT, INT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_place_customer_order_with_pricing_snapshot(
  UUID, UUID, UUID, UUID, TEXT, order_status, INT, INT, INT, INT, INT,
  payment_method, TEXT, JSONB, JSONB, TEXT, TEXT, INT
) TO service_role;

-- Once a non-empty pricing snapshot is attached, later order updates cannot rewrite it.
CREATE OR REPLACE FUNCTION public.prevent_order_pricing_snapshot_rewrite()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.pricing_snapshot <> '{}'::jsonb
     AND NEW.pricing_snapshot IS DISTINCT FROM OLD.pricing_snapshot THEN
    RAISE EXCEPTION 'Order pricing snapshots are immutable.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_order_pricing_snapshot_rewrite ON public.orders;
CREATE TRIGGER trg_prevent_order_pricing_snapshot_rewrite
BEFORE UPDATE OF pricing_snapshot ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.prevent_order_pricing_snapshot_rewrite();
