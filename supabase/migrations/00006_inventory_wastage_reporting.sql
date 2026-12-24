-- Structured wastage metadata and reporting.
-- WASTAGE remains a stock_movements row and uses the same locked stock update path.

ALTER TABLE public.stock_movements
  ADD COLUMN IF NOT EXISTS wastage_reason TEXT,
  ADD COLUMN IF NOT EXISTS unit_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS cost_per_unit_paise_snapshot INTEGER;

-- Preserve the ingredient unit and cost as they were when the movement occurred.
UPDATE public.stock_movements AS movement
SET unit_snapshot = COALESCE(movement.unit_snapshot, ingredient.unit),
    cost_per_unit_paise_snapshot = COALESCE(
      movement.cost_per_unit_paise_snapshot,
      ingredient.cost_per_unit_paise
    )
FROM public.ingredients AS ingredient
WHERE ingredient.id = movement.ingredient_id
  AND (movement.unit_snapshot IS NULL OR movement.cost_per_unit_paise_snapshot IS NULL);

-- Existing wastage rows predate structured reasons; preserve them as OTHER.
UPDATE public.stock_movements
SET wastage_reason = 'OTHER'
WHERE movement_type = 'WASTAGE' AND wastage_reason IS NULL;

ALTER TABLE public.stock_movements
  DROP CONSTRAINT IF EXISTS stock_movements_wastage_reason_check;

ALTER TABLE public.stock_movements
  ADD CONSTRAINT stock_movements_wastage_reason_check
  CHECK (
    (movement_type = 'WASTAGE' AND wastage_reason IS NOT NULL AND wastage_reason IN (
      'SPOILAGE', 'EXPIRY', 'DAMAGE', 'PREPARATION_ERROR', 'OTHER'
    ))
    OR (movement_type <> 'WASTAGE' AND wastage_reason IS NULL)
  );

CREATE INDEX IF NOT EXISTS idx_stock_movements_wastage_restaurant_created
  ON public.stock_movements (restaurant_id, created_at DESC)
  WHERE movement_type = 'WASTAGE';

-- Shared implementation for the existing stock-adjustment RPC and the
-- reason-aware wastage RPC. Both paths lock the inventory row and append one
-- immutable stock movement in the same transaction.
CREATE OR REPLACE FUNCTION public.internal_adjust_inventory_stock(
  p_restaurant_id UUID,
  p_ingredient_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_movement_type stock_movement_type,
  p_quantity_delta NUMERIC,
  p_low_stock_threshold NUMERIC,
  p_notes TEXT,
  p_ip_address TEXT,
  p_wastage_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ing public.ingredients%ROWTYPE;
  v_inv public.inventory%ROWTYPE;
  v_auto_oos BOOLEAN := false;
  v_signed_delta NUMERIC(12,3);
  v_next_qty NUMERIC(12,3);
  v_next_threshold NUMERIC(12,3);
  v_updated_inv public.inventory%ROWTYPE;
BEGIN
  IF p_quantity_delta IS NULL OR ROUND(p_quantity_delta, 3) = 0 THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Quantity must be greater than zero.' USING ERRCODE = 'P0001';
  END IF;

  IF p_movement_type = 'WASTAGE' THEN
    IF p_quantity_delta <= 0 THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Wastage quantity must be positive.' USING ERRCODE = 'P0001';
    END IF;
    IF p_wastage_reason IS NULL OR p_wastage_reason NOT IN (
      'SPOILAGE', 'EXPIRY', 'DAMAGE', 'PREPARATION_ERROR', 'OTHER'
    ) THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:A valid wastage reason is required.' USING ERRCODE = 'P0001';
    END IF;
  ELSIF p_wastage_reason IS NOT NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Wastage reason is only valid for WASTAGE movements.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_ing
  FROM public.ingredients
  WHERE id = p_ingredient_id AND restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Ingredient not found.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_inv
  FROM public.inventory
  WHERE ingredient_id = v_ing.id AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Inventory record not found.' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE((ordering_preferences->>'autoOutOfStockOnZeroInventory')::boolean, false)
  INTO v_auto_oos
  FROM public.restaurants
  WHERE id = p_restaurant_id;

  v_signed_delta := CASE
    WHEN p_movement_type = 'RESTOCK' THEN ABS(ROUND(p_quantity_delta, 3))
    WHEN p_movement_type = 'WASTAGE' THEN -ABS(ROUND(p_quantity_delta, 3))
    ELSE ROUND(p_quantity_delta, 3)
  END;

  IF p_movement_type = 'WASTAGE' AND v_inv.current_quantity < ABS(v_signed_delta) THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Wastage quantity exceeds available stock.' USING ERRCODE = 'P0001';
  END IF;

  v_next_qty := GREATEST(0, ROUND(v_inv.current_quantity + v_signed_delta, 3));
  v_next_threshold := COALESCE(ROUND(p_low_stock_threshold, 3), v_inv.low_stock_threshold);

  UPDATE public.inventory
  SET current_quantity = v_next_qty,
      low_stock_threshold = v_next_threshold,
      updated_at = NOW()
  WHERE id = v_inv.id
  RETURNING * INTO v_updated_inv;

  INSERT INTO public.stock_movements (
    restaurant_id, ingredient_id, movement_type, quantity_delta, balance_after,
    notes, performed_by, wastage_reason, unit_snapshot, cost_per_unit_paise_snapshot
  ) VALUES (
    p_restaurant_id, v_ing.id, p_movement_type, v_signed_delta, v_next_qty,
    NULLIF(p_notes, ''), p_actor_user_id,
    CASE WHEN p_movement_type = 'WASTAGE' THEN p_wastage_reason ELSE NULL END,
    v_ing.unit, v_ing.cost_per_unit_paise
  );

  PERFORM public.internal_sync_inventory_alerts(
    p_restaurant_id, v_ing.id, v_next_qty, v_next_threshold, v_auto_oos
  );

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    p_restaurant_id,
    p_actor_user_id,
    p_actor_member_id,
    'INVENTORY_' || p_movement_type::text,
    'ingredient',
    v_ing.id::text,
    jsonb_build_object(
      'signedDelta', v_signed_delta::double precision,
      'balanceAfter', v_next_qty::double precision,
      'wastageReason', p_wastage_reason
    ),
    p_ip_address
  );

  RETURN jsonb_build_object(
    'ingredient', to_jsonb(v_ing),
    'inventory', to_jsonb(v_updated_inv),
    'nextQty', v_next_qty::double precision,
    'nextThreshold', v_next_threshold::double precision
  );
END;
$$;

REVOKE ALL ON FUNCTION public.internal_adjust_inventory_stock(
  UUID, UUID, UUID, UUID, stock_movement_type, NUMERIC, NUMERIC, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

-- Preserve the original RPC contract for restocks and ordinary corrections.
CREATE OR REPLACE FUNCTION public.rpc_adjust_inventory_stock(
  p_restaurant_id UUID,
  p_ingredient_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_movement_type stock_movement_type,
  p_quantity_delta NUMERIC,
  p_low_stock_threshold NUMERIC DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.internal_adjust_inventory_stock(
    p_restaurant_id, p_ingredient_id, p_actor_user_id, p_actor_member_id,
    p_movement_type, p_quantity_delta, p_low_stock_threshold, p_notes,
    p_ip_address, NULL
  );
$$;

-- Wastage uses the exact same locked update/insert transaction, with a
-- required structured reason supplied by the authorised server route.
CREATE OR REPLACE FUNCTION public.rpc_adjust_inventory_stock_with_reason(
  p_restaurant_id UUID,
  p_ingredient_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_movement_type stock_movement_type,
  p_quantity_delta NUMERIC,
  p_low_stock_threshold NUMERIC DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_ip_address TEXT DEFAULT NULL,
  p_wastage_reason TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.internal_adjust_inventory_stock(
    p_restaurant_id, p_ingredient_id, p_actor_user_id, p_actor_member_id,
    p_movement_type, p_quantity_delta, p_low_stock_threshold, p_notes,
    p_ip_address, p_wastage_reason
  );
$$;

REVOKE ALL ON FUNCTION public.rpc_adjust_inventory_stock(
  UUID, UUID, UUID, UUID, stock_movement_type, NUMERIC, NUMERIC, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_adjust_inventory_stock(
  UUID, UUID, UUID, UUID, stock_movement_type, NUMERIC, NUMERIC, TEXT, TEXT
) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_adjust_inventory_stock_with_reason(
  UUID, UUID, UUID, UUID, stock_movement_type, NUMERIC, NUMERIC, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_adjust_inventory_stock_with_reason(
  UUID, UUID, UUID, UUID, stock_movement_type, NUMERIC, NUMERIC, TEXT, TEXT, TEXT
) TO service_role;


-- Keep movement history append-only. Referential cascades may still remove
-- dependent rows when a tenant or ingredient is deleted.
CREATE OR REPLACE FUNCTION public.reject_stock_movement_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Stock movement history is immutable.' USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS stock_movements_append_only ON public.stock_movements;
CREATE TRIGGER stock_movements_append_only
  BEFORE UPDATE OR DELETE ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.reject_stock_movement_mutation();
