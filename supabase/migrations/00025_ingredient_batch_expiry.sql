-- Batch accounting layered over existing immutable aggregate movement history.
-- All quantities are in the ingredient's existing base unit, rounded to 3 decimals.
ALTER TABLE public.restaurants ADD COLUMN IF NOT EXISTS batch_expiry_warning_days integer
  NOT NULL DEFAULT 7 CHECK (batch_expiry_warning_days BETWEEN 1 AND 365);

CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_receipts_tenant_id
  ON public.purchase_receipts(restaurant_id,id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_order_lines_tenant_id
  ON public.purchase_order_lines(restaurant_id,id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_tenant_ingredient_id
  ON public.stock_movements(restaurant_id,ingredient_id,id);

CREATE TABLE public.inventory_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  lot_reference text CHECK (length(lot_reference) <= 120),
  received_quantity numeric(12,3) NOT NULL CHECK (received_quantity > 0),
  remaining_quantity numeric(12,3) NOT NULL
    CHECK (remaining_quantity >= 0 AND remaining_quantity <= received_quantity),
  received_at timestamptz,
  expires_on date,
  unit_cost_paise_snapshot integer CHECK (unit_cost_paise_snapshot >= 0),
  source text NOT NULL CHECK (source IN ('LEGACY','MANUAL','RECEIPT')),
  purchase_receipt_id uuid,
  purchase_order_line_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(restaurant_id,ingredient_id,id),
  FOREIGN KEY(restaurant_id,ingredient_id)
    REFERENCES public.ingredients(restaurant_id,id) ON DELETE CASCADE,
  FOREIGN KEY(restaurant_id,purchase_receipt_id)
    REFERENCES public.purchase_receipts(restaurant_id,id),
  FOREIGN KEY(restaurant_id,purchase_order_line_id)
    REFERENCES public.purchase_order_lines(restaurant_id,id),
  CHECK (
    (source='RECEIPT' AND purchase_receipt_id IS NOT NULL AND purchase_order_line_id IS NOT NULL)
    OR (source<>'RECEIPT' AND purchase_receipt_id IS NULL AND purchase_order_line_id IS NULL)
  )
);
CREATE UNIQUE INDEX uq_receipt_batch_line ON public.inventory_batches(purchase_receipt_id,purchase_order_line_id)
  WHERE purchase_receipt_id IS NOT NULL;
CREATE INDEX inventory_batches_expiry ON public.inventory_batches(restaurant_id,ingredient_id,expires_on,received_at,id)
  WHERE remaining_quantity>0;
CREATE INDEX inventory_batches_ingredient ON public.inventory_batches(restaurant_id,ingredient_id);

CREATE TABLE public.stock_batch_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  movement_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  quantity_delta numeric(12,3) NOT NULL CHECK (quantity_delta<>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(movement_id,batch_id),
  FOREIGN KEY(restaurant_id,ingredient_id,movement_id)
    REFERENCES public.stock_movements(restaurant_id,ingredient_id,id) ON DELETE CASCADE,
  FOREIGN KEY(restaurant_id,ingredient_id,batch_id)
    REFERENCES public.inventory_batches(restaurant_id,ingredient_id,id) ON DELETE CASCADE
);
CREATE INDEX stock_batch_allocations_batch ON public.stock_batch_allocations(restaurant_id,batch_id);

ALTER TABLE public.inventory_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_batch_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_batches,public.stock_batch_allocations FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.inventory_batches TO service_role;
GRANT SELECT,INSERT ON public.stock_batch_allocations TO service_role;

-- Opening balance only: historic receipts and expiry dates are unknowable.
INSERT INTO public.inventory_batches(restaurant_id,ingredient_id,received_quantity,
  remaining_quantity,received_at,expires_on,unit_cost_paise_snapshot,source)
SELECT inv.restaurant_id,inv.ingredient_id,inv.current_quantity,
  inv.current_quantity,NULL,NULL,NULL,'LEGACY'
FROM public.inventory inv WHERE inv.current_quantity>0;

-- New ingredients with an initial quantity enter the same explicit legacy bucket.
CREATE FUNCTION public.inventory_batch_initial_balance()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  IF NEW.current_quantity>0 THEN
    INSERT INTO public.inventory_batches(restaurant_id,ingredient_id,received_quantity,
      remaining_quantity,source)
    VALUES(NEW.restaurant_id,NEW.ingredient_id,NEW.current_quantity,NEW.current_quantity,'LEGACY');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER inventory_batch_initial_balance AFTER INSERT ON public.inventory
  FOR EACH ROW EXECUTE FUNCTION public.inventory_batch_initial_balance();

-- Pair future initial-quantity movements with the legacy batch created above.
-- Existing historical movements deliberately remain unchanged.
CREATE FUNCTION public.inventory_batch_initial_movement()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE b_id uuid;
BEGIN
  IF NEW.movement_type='RESTOCK' AND NEW.notes='Initial stock setup'
     AND NEW.quantity_delta>0 THEN
    SELECT id INTO b_id FROM public.inventory_batches
    WHERE restaurant_id=NEW.restaurant_id AND ingredient_id=NEW.ingredient_id
      AND source='LEGACY' AND received_at IS NULL
    ORDER BY created_at DESC,id DESC LIMIT 1;
    IF b_id IS NOT NULL THEN
      INSERT INTO public.stock_batch_allocations(
        restaurant_id,ingredient_id,movement_id,batch_id,quantity_delta)
      VALUES(NEW.restaurant_id,NEW.ingredient_id,NEW.id,b_id,NEW.quantity_delta);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER inventory_batch_initial_movement AFTER INSERT ON public.stock_movements
 FOR EACH ROW EXECUTE FUNCTION public.inventory_batch_initial_movement();

-- Every successful aggregate balance mutation must equal the sum of its batches
-- by commit. Deferred checking permits atomic changes across multiple statements.
CREATE FUNCTION public.assert_inventory_batch_reconciliation()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE r_id uuid; i_id uuid; total_qty numeric; aggregate_qty numeric;
BEGIN
  r_id:=coalesce(NEW.restaurant_id,OLD.restaurant_id);
  i_id:=coalesce(NEW.ingredient_id,OLD.ingredient_id);
  SELECT current_quantity INTO aggregate_qty FROM public.inventory
    WHERE restaurant_id=r_id AND ingredient_id=i_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT coalesce(sum(remaining_quantity),0) INTO total_qty FROM public.inventory_batches
    WHERE restaurant_id=r_id AND ingredient_id=i_id;
  IF aggregate_qty IS DISTINCT FROM total_qty THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Aggregate and batch inventory balances do not match.';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER inventory_batch_reconcile_aggregate
  AFTER INSERT OR UPDATE OR DELETE ON public.inventory
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.assert_inventory_batch_reconciliation();
CREATE CONSTRAINT TRIGGER inventory_batch_reconcile_batches
  AFTER INSERT OR UPDATE OR DELETE ON public.inventory_batches
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.assert_inventory_batch_reconciliation();

-- Shared allocator: dated batches FEFO, then non-expiring new and legacy stock.
-- ORDER deductions skip expired batches; explicit manager wastage can dispose of them.
CREATE FUNCTION public.internal_apply_inventory_batch_delta(
  p_restaurant uuid,p_ingredient uuid,p_movement uuid,p_delta numeric,
  p_policy text DEFAULT 'MANUAL',p_context jsonb DEFAULT '{}'::jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_batch public.inventory_batches%ROWTYPE;
  v_needed numeric(12,3); v_take numeric(12,3); v_new uuid; v_cost integer;
  v_source text; v_expiry date; v_lot text; v_today date; v_zone text;
BEGIN
  IF p_delta=0 OR p_delta<>round(p_delta,3) THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Invalid batch movement quantity.';
  END IF;
  IF p_delta>0 THEN
    IF p_policy='RECEIPT' THEN
      IF p_context->>'receiptId' IS NULL OR p_context->>'lineId' IS NULL THEN
        RAISE EXCEPTION 'RESTRO_ERR:400:Receipt batch metadata required.';
      END IF;
      v_source:='RECEIPT';
      v_cost:=(p_context->>'costPaise')::integer;
      v_expiry:=NULLIF(p_context->>'expiresOn','')::date;
      v_lot:=NULLIF(trim(p_context->>'lotReference'),'');
    ELSIF p_policy='LEGACY_RESTORE' THEN
      v_source:='LEGACY';v_cost:=NULL;v_expiry:=NULL;v_lot:=NULL;
    ELSE
      v_source:='MANUAL';
      SELECT cost_per_unit_paise INTO v_cost FROM public.ingredients
        WHERE restaurant_id=p_restaurant AND id=p_ingredient;
      v_expiry:=NULL;v_lot:=NULL;
    END IF;
    INSERT INTO public.inventory_batches(restaurant_id,ingredient_id,lot_reference,
      received_quantity,remaining_quantity,received_at,expires_on,unit_cost_paise_snapshot,
      source,purchase_receipt_id,purchase_order_line_id)
    VALUES(p_restaurant,p_ingredient,v_lot,p_delta,p_delta,
      CASE WHEN v_source='LEGACY' THEN NULL ELSE now() END,
      v_expiry,v_cost,v_source,
      CASE WHEN v_source='RECEIPT' THEN (p_context->>'receiptId')::uuid END,
      CASE WHEN v_source='RECEIPT' THEN (p_context->>'lineId')::uuid END)
    RETURNING id INTO v_new;
    INSERT INTO public.stock_batch_allocations(
      restaurant_id,ingredient_id,movement_id,batch_id,quantity_delta)
    VALUES(p_restaurant,p_ingredient,p_movement,v_new,p_delta);
    RETURN;
  END IF;
  SELECT timezone INTO v_zone FROM public.restaurants WHERE id=p_restaurant;
  v_today:=(now() AT TIME ZONE coalesce(v_zone,'UTC'))::date;
  v_needed:=-p_delta;
  FOR v_batch IN
    SELECT * FROM public.inventory_batches
    WHERE restaurant_id=p_restaurant AND ingredient_id=p_ingredient
      AND remaining_quantity>0
      AND (p_policy<>'ORDER' OR expires_on IS NULL OR expires_on>=v_today)
      AND ((p_context->>'batchId') IS NULL OR id=(p_context->>'batchId')::uuid)
    ORDER BY
      CASE WHEN p_policy='EXPIRY_WASTAGE' THEN
        CASE WHEN expires_on<v_today THEN 0 ELSE 1 END ELSE 0 END,
      expires_on ASC NULLS LAST,received_at ASC NULLS LAST,id
    FOR UPDATE
  LOOP
    v_take:=LEAST(v_needed,v_batch.remaining_quantity);
    UPDATE public.inventory_batches SET remaining_quantity=remaining_quantity-v_take,
      updated_at=now() WHERE id=v_batch.id;
    INSERT INTO public.stock_batch_allocations(
      restaurant_id,ingredient_id,movement_id,batch_id,quantity_delta)
    VALUES(p_restaurant,p_ingredient,p_movement,v_batch.id,-v_take);
    v_needed:=v_needed-v_take;
    EXIT WHEN v_needed=0;
  END LOOP;
  IF v_needed<>0 THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Insufficient eligible batch stock for deduction.';
  END IF;
END;
$$;

CREATE FUNCTION public.internal_restore_order_batches(
  p_restaurant uuid,p_ingredient uuid,p_source_movement uuid,p_restore_movement uuid,
  p_expected_quantity numeric
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_allocation public.stock_batch_allocations%ROWTYPE;
  v_total numeric(12,3):=0;
BEGIN
  FOR v_allocation IN SELECT * FROM public.stock_batch_allocations
    WHERE restaurant_id=p_restaurant AND ingredient_id=p_ingredient
      AND movement_id=p_source_movement ORDER BY batch_id
  LOOP
    UPDATE public.inventory_batches
      SET remaining_quantity=remaining_quantity-v_allocation.quantity_delta,
        updated_at=now() WHERE id=v_allocation.batch_id;
    INSERT INTO public.stock_batch_allocations(
      restaurant_id,ingredient_id,movement_id,batch_id,quantity_delta)
    VALUES(p_restaurant,p_ingredient,p_restore_movement,v_allocation.batch_id,
      -v_allocation.quantity_delta);
    v_total:=v_total-v_allocation.quantity_delta;
  END LOOP;
  IF v_total=0 THEN
    -- Pre-migration deductions had no batch identity; return them as untracked stock.
    PERFORM public.internal_apply_inventory_batch_delta(
      p_restaurant,p_ingredient,p_restore_movement,p_expected_quantity,'LEGACY_RESTORE');
  ELSIF v_total<>p_expected_quantity THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Order restore does not reconcile with batch allocations.';
  END IF;
END;
$$;

CREATE FUNCTION public.internal_receive_inventory_batch(
  p_restaurant uuid,p_ingredient uuid,p_user uuid,p_member uuid,p_qty numeric,
  p_receipt uuid,p_line uuid,p_cost integer,p_lot text,p_expiry date
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM set_config('dineos.batch_receipt_context',
    jsonb_build_object('receiptId',p_receipt,'lineId',p_line,
      'costPaise',p_cost,'lotReference',p_lot,'expiresOn',p_expiry)::text,true);
  PERFORM public.rpc_adjust_inventory_stock(p_restaurant,p_ingredient,p_user,p_member,
    'RESTOCK',p_qty,NULL,'Purchase order '||p_receipt::text,NULL);
  PERFORM set_config('dineos.batch_receipt_context','',true);
END;
$$;

-- Existing adjustment and purchase APIs remain server-side service-role only.
REVOKE ALL ON FUNCTION public.internal_apply_inventory_batch_delta(
  uuid,uuid,uuid,numeric,text,jsonb) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.internal_restore_order_batches(
  uuid,uuid,uuid,uuid,numeric) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.internal_receive_inventory_batch(
  uuid,uuid,uuid,uuid,numeric,uuid,uuid,integer,text,date) FROM PUBLIC,anon,authenticated;


-- Override existing RPC bodies without changing their public signatures.
-- Their original authorization and idempotency contracts remain intact.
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
  v_movement_id uuid;
  v_receipt_context jsonb;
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

  v_next_qty := ROUND(v_inv.current_quantity + v_signed_delta, 3);
  IF v_next_qty < 0 THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Deduction exceeds available stock.';
  END IF;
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
  ) RETURNING id INTO v_movement_id;

  v_receipt_context := NULLIF(current_setting('dineos.batch_receipt_context',true),'')::jsonb;
  IF p_movement_type='WASTAGE' THEN
    v_receipt_context := coalesce(
      NULLIF(current_setting('dineos.batch_target_context',true),'')::jsonb,
      v_receipt_context
    );
  END IF;
  PERFORM public.internal_apply_inventory_batch_delta(
    p_restaurant_id,v_ing.id,v_movement_id,v_signed_delta,
    CASE
      WHEN p_movement_type='RESTOCK' AND v_receipt_context IS NOT NULL THEN 'RECEIPT'
      WHEN p_movement_type='WASTAGE' AND p_wastage_reason='EXPIRY' THEN 'EXPIRY_WASTAGE'
      ELSE 'MANUAL'
    END,coalesce(v_receipt_context,'{}'::jsonb)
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

CREATE OR REPLACE FUNCTION public.internal_deduct_inventory_for_order(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_actor_user_id UUID DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_auto_oos BOOLEAN := false;
  v_req RECORD;
  v_inv RECORD;
  v_next_qty NUMERIC(12,3);
  v_idemp_key TEXT;
  v_inserted_id UUID;
  v_low_stock JSONB := '[]'::jsonb;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND OR v_order.inventory_deducted_at IS NOT NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE((ordering_preferences->>'autoOutOfStockOnZeroInventory')::boolean, false)
  INTO v_auto_oos
  FROM public.restaurants
  WHERE id = p_restaurant_id;

  FOR v_req IN
    SELECT
      ri.ingredient_id,
      ROUND(SUM(ri.quantity_required * oi.quantity), 3) AS deduct_qty
    FROM public.order_items oi
    JOIN public.recipes r ON r.menu_item_id = oi.menu_item_id AND r.restaurant_id = p_restaurant_id
    JOIN public.recipe_ingredients ri ON ri.recipe_id = r.id
    WHERE oi.order_id = v_order.id
      AND oi.menu_item_id IS NOT NULL
      AND oi.quantity > 0
    GROUP BY ri.ingredient_id
  LOOP
    IF v_req.deduct_qty <= 0 THEN
      CONTINUE;
    END IF;

    SELECT
      inv.id AS inv_id,
      inv.current_quantity,
      inv.low_stock_threshold,
      ing.name,
      ing.unit
    INTO v_inv
    FROM public.inventory inv
    JOIN public.ingredients ing ON ing.id = inv.ingredient_id
    WHERE inv.restaurant_id = p_restaurant_id AND inv.ingredient_id = v_req.ingredient_id
    FOR UPDATE OF inv;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Ingredient inventory is missing.';
    END IF;

    v_idemp_key := 'order_deduction:' || v_order.id::text || ':' || v_req.ingredient_id::text;
    v_next_qty := ROUND(v_inv.current_quantity - v_req.deduct_qty, 3);
    IF v_next_qty < 0 THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Insufficient ingredient stock to accept order.';
    END IF;

    INSERT INTO public.stock_movements (
      restaurant_id, ingredient_id, movement_type, quantity_delta, balance_after,
      reference_order_id, idempotency_key, notes, performed_by
    ) VALUES (
      p_restaurant_id,
      v_req.ingredient_id,
      'ORDER_DEDUCTION',
      ROUND(-v_req.deduct_qty, 3),
      v_next_qty,
      v_order.id,
      v_idemp_key,
      'Order #' || v_order.order_number::text || ' accepted',
      p_actor_user_id
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_inserted_id;

    IF v_inserted_id IS NULL THEN
      CONTINUE;
    END IF;

    PERFORM public.internal_apply_inventory_batch_delta(
      p_restaurant_id,v_req.ingredient_id,v_inserted_id,-v_req.deduct_qty,'ORDER'
    );

    UPDATE public.inventory
    SET current_quantity = v_next_qty, updated_at = NOW()
    WHERE id = v_inv.inv_id;

    PERFORM public.internal_sync_inventory_alerts(
      p_restaurant_id,
      v_req.ingredient_id,
      v_next_qty,
      v_inv.low_stock_threshold,
      v_auto_oos
    );

    IF v_next_qty <= v_inv.low_stock_threshold THEN
      v_low_stock := v_low_stock || jsonb_build_object(
        'ingredientId', v_req.ingredient_id,
        'name', v_inv.name,
        'unit', v_inv.unit,
        'newQty', v_next_qty::double precision,
        'threshold', v_inv.low_stock_threshold::double precision
      );
    END IF;
  END LOOP;

  UPDATE public.orders
  SET inventory_deducted_at = NOW()
  WHERE id = v_order.id;

  RETURN v_low_stock;
END;
$$;

CREATE OR REPLACE FUNCTION public.internal_restore_inventory_for_order(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_actor_user_id UUID DEFAULT NULL
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_mv public.stock_movements%ROWTYPE;
  v_inv public.inventory%ROWTYPE;
  v_restore_qty NUMERIC(12,3);
  v_next_qty NUMERIC(12,3);
  v_idemp_key TEXT;
  v_inserted_id UUID;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND OR v_order.inventory_deducted_at IS NULL OR v_order.inventory_restored_at IS NOT NULL THEN
    RETURN;
  END IF;

  FOR v_mv IN
    SELECT * FROM public.stock_movements
    WHERE restaurant_id = p_restaurant_id
      AND reference_order_id = v_order.id
      AND movement_type = 'ORDER_DEDUCTION'
  LOOP
    v_restore_qty := ABS(v_mv.quantity_delta);
    IF v_restore_qty <= 0 THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_inv
    FROM public.inventory
    WHERE ingredient_id = v_mv.ingredient_id AND restaurant_id=p_restaurant_id
    FOR UPDATE;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    v_idemp_key := 'order_cancel_restore:' || v_order.id::text || ':' || v_mv.ingredient_id::text;
    v_next_qty := ROUND(v_inv.current_quantity + v_restore_qty, 3);

    INSERT INTO public.stock_movements (
      restaurant_id, ingredient_id, movement_type, quantity_delta, balance_after,
      reference_order_id, idempotency_key, notes, performed_by
    ) VALUES (
      p_restaurant_id,
      v_mv.ingredient_id,
      'ORDER_CANCEL_RESTORE',
      v_restore_qty,
      v_next_qty,
      v_order.id,
      v_idemp_key,
      'Restored on cancellation of Order #' || v_order.order_number::text,
      p_actor_user_id
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_inserted_id;

    IF v_inserted_id IS NULL THEN
      CONTINUE;
    END IF;

    PERFORM public.internal_restore_order_batches(
      p_restaurant_id,v_mv.ingredient_id,v_mv.id,v_inserted_id,v_restore_qty
    );

    UPDATE public.inventory
    SET current_quantity = v_next_qty, updated_at = NOW()
    WHERE id = v_inv.id;
  END LOOP;

  UPDATE public.orders
  SET inventory_restored_at = NOW()
  WHERE id = v_order.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_purchase_order(
  p_restaurant_id uuid, p_actor_user_id uuid, p_actor_member_id uuid,
  p_order_id uuid, p_action text, p_data jsonb
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  po public.purchase_orders%ROWTYPE;
  line public.purchase_order_lines%ROWTYPE;
  ing public.ingredients%ROWTYPE;
  receipt public.purchase_receipts%ROWTYPE;
  item jsonb;
  qty numeric;
  cost integer;
  seen uuid[] := '{}';
  item_id uuid;
  next_status text;
BEGIN
  IF p_action = 'CREATE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.suppliers WHERE id = (p_data->>'supplierId')::uuid
      AND restaurant_id = p_restaurant_id AND is_active) THEN
      RAISE EXCEPTION 'RESTRO_ERR:404:Active supplier not found.';
    END IF;
    INSERT INTO public.purchase_orders(restaurant_id, supplier_id, expected_date, notes, created_by)
    VALUES (p_restaurant_id, (p_data->>'supplierId')::uuid, (p_data->>'expectedDate')::date,
      nullif(p_data->>'notes',''), p_actor_user_id) RETURNING * INTO po;
  ELSE
    SELECT * INTO po FROM public.purchase_orders WHERE id = p_order_id AND restaurant_id = p_restaurant_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'RESTRO_ERR:404:Purchase order not found.'; END IF;
  END IF;
  IF p_action IN ('CREATE', 'EDIT') THEN
    IF po.status <> 'DRAFT' THEN RAISE EXCEPTION 'RESTRO_ERR:409:Only drafts can be edited.'; END IF;
    IF p_action = 'EDIT' THEN
      IF NOT EXISTS (SELECT 1 FROM public.suppliers WHERE id = (p_data->>'supplierId')::uuid
        AND restaurant_id = p_restaurant_id AND is_active) THEN
        RAISE EXCEPTION 'RESTRO_ERR:404:Active supplier not found.';
      END IF;
      UPDATE public.purchase_orders SET supplier_id = (p_data->>'supplierId')::uuid,
        expected_date = (p_data->>'expectedDate')::date, notes = nullif(p_data->>'notes',''), updated_at = now()
        WHERE id = po.id RETURNING * INTO po;
      DELETE FROM public.purchase_order_lines WHERE purchase_order_id = po.id;
    END IF;
    IF jsonb_typeof(p_data->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p_data->'lines') NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Provide one to 100 lines.';
    END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(p_data->'lines') LOOP
      item_id := (item->>'ingredientId')::uuid;
      qty := (item->>'quantity')::numeric;
      cost := (item->>'unitCostPaise')::integer;
      IF item_id = ANY(seen) OR qty IS NULL OR qty <= 0 OR qty > 999999999.999
        OR qty <> round(qty,3) OR cost IS NULL OR cost < 0 THEN
        RAISE EXCEPTION 'RESTRO_ERR:400:Invalid or duplicate purchase line.';
      END IF;
      seen := array_append(seen, item_id);
      SELECT * INTO ing FROM public.ingredients WHERE id = item_id AND restaurant_id = p_restaurant_id AND is_active;
      IF NOT FOUND THEN RAISE EXCEPTION 'RESTRO_ERR:404:Active ingredient not found.'; END IF;
      INSERT INTO public.purchase_order_lines(restaurant_id, purchase_order_id, ingredient_id, ingredient_name, unit, quantity, unit_cost_paise)
        VALUES (p_restaurant_id, po.id, ing.id, ing.name, ing.unit, qty, cost);
    END LOOP;
  ELSIF p_action = 'SUBMIT' THEN
    IF po.status <> 'DRAFT' THEN RAISE EXCEPTION 'RESTRO_ERR:409:Only drafts can be submitted.'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.suppliers WHERE id = po.supplier_id AND is_active) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Supplier is inactive.';
    END IF;
    UPDATE public.purchase_orders SET status = 'SUBMITTED', updated_at = now() WHERE id = po.id RETURNING * INTO po;
  ELSIF p_action = 'CANCEL' THEN
    IF po.status NOT IN ('DRAFT','SUBMITTED','PARTIALLY_RECEIVED') THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:This purchase order cannot be cancelled.';
    END IF;
    UPDATE public.purchase_orders SET status = 'CANCELLED', updated_at = now() WHERE id = po.id RETURNING * INTO po;
  ELSIF p_action = 'RECEIVE' THEN
    SELECT * INTO receipt FROM public.purchase_receipts WHERE purchase_order_id = po.id AND request_id = (p_data->>'requestId')::uuid;
    IF FOUND THEN
      IF receipt.items IS DISTINCT FROM p_data->'items' OR receipt.notes IS DISTINCT FROM nullif(p_data->>'notes','') THEN
        RAISE EXCEPTION 'RESTRO_ERR:409:Receipt request was already used for different goods.';
      END IF;
      RETURN to_jsonb(po);
    END IF;
    IF po.status NOT IN ('SUBMITTED','PARTIALLY_RECEIVED') THEN RAISE EXCEPTION 'RESTRO_ERR:409:Order is not open for receiving.'; END IF;
    IF jsonb_typeof(p_data->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_data->'items') NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Provide receipt items.';
    END IF;
    INSERT INTO public.purchase_receipts(restaurant_id, purchase_order_id, request_id, items, notes, received_by)
      VALUES (p_restaurant_id, po.id, (p_data->>'requestId')::uuid, p_data->'items', nullif(p_data->>'notes',''), p_actor_user_id)
      RETURNING * INTO receipt;
    FOR item IN SELECT value FROM jsonb_array_elements(p_data->'items') LOOP
      item_id := (item->>'lineId')::uuid;
      qty := (item->>'quantity')::numeric;
      IF item_id = ANY(seen) OR qty IS NULL OR qty <= 0 OR qty <> round(qty,3) THEN
        RAISE EXCEPTION 'RESTRO_ERR:400:Invalid or duplicate receipt line.';
      END IF;
      seen := array_append(seen, item_id);
      SELECT * INTO line FROM public.purchase_order_lines WHERE id = item_id AND purchase_order_id = po.id
        AND restaurant_id = p_restaurant_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'RESTRO_ERR:404:Purchase line not found.'; END IF;
      IF qty > line.quantity - line.received_quantity THEN RAISE EXCEPTION 'RESTRO_ERR:409:Receipt exceeds outstanding quantity.'; END IF;
      IF length(coalesce(item->>'lotReference',''))>120 THEN
        RAISE EXCEPTION 'RESTRO_ERR:400:Lot reference is too long.';
      END IF;
      PERFORM public.internal_receive_inventory_batch(
        p_restaurant_id,line.ingredient_id,p_actor_user_id,p_actor_member_id,qty,
        receipt.id,line.id,line.unit_cost_paise,item->>'lotReference',
        nullif(item->>'expiresOn','')::date
      );
      UPDATE public.purchase_order_lines SET received_quantity = received_quantity + qty WHERE id = line.id;
    END LOOP;
    SELECT CASE WHEN bool_and(received_quantity = quantity) THEN 'RECEIVED' ELSE 'PARTIALLY_RECEIVED' END
      INTO next_status FROM public.purchase_order_lines WHERE purchase_order_id = po.id;
    UPDATE public.purchase_orders SET status = next_status, updated_at = now() WHERE id = po.id RETURNING * INTO po;
  ELSE
    RAISE EXCEPTION 'RESTRO_ERR:400:Unknown purchase order action.';
  END IF;
  RETURN to_jsonb(po);
END;
$$;


-- Explicit manager wastage on a selected batch; no expired-batch recipe override.
CREATE FUNCTION public.rpc_waste_inventory_batch(
  p_restaurant uuid,p_ingredient uuid,p_batch uuid,p_actor_user uuid,
  p_actor_member uuid,p_qty numeric,p_reason text,p_notes text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.restaurant_members
    WHERE restaurant_id=p_restaurant AND id=p_actor_member AND user_id=p_actor_user
      AND status='ACTIVE' AND role::text IN ('OWNER','MANAGER')) THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Inventory manager permission required.';
  END IF;
  IF p_qty<=0 OR p_qty<>round(p_qty,3) OR p_reason NOT IN (
    'SPOILAGE','EXPIRY','DAMAGE','PREPARATION_ERROR','OTHER'
  ) THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Invalid batch wastage quantity or reason.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.inventory_batches WHERE id=p_batch
    AND restaurant_id=p_restaurant AND ingredient_id=p_ingredient
    AND remaining_quantity>=p_qty) THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Selected batch has insufficient stock.';
  END IF;
  PERFORM set_config('dineos.batch_target_context',
    jsonb_build_object('batchId',p_batch)::text,true);
  SELECT public.rpc_adjust_inventory_stock_with_reason(
    p_restaurant,p_ingredient,p_actor_user,p_actor_member,'WASTAGE',
    p_qty,NULL,p_notes,NULL,p_reason
  ) INTO v_result;
  PERFORM set_config('dineos.batch_target_context','',true);
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_waste_inventory_batch(
  uuid,uuid,uuid,uuid,uuid,numeric,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_waste_inventory_batch(
  uuid,uuid,uuid,uuid,uuid,numeric,text,text) TO service_role;

-- Manager-requested reassignment of known opening stock to a documented lot.
-- This is a zero-net aggregate movement: batch allocations are -qty/+qty.
CREATE TABLE public.inventory_batch_reclassifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  quantity numeric(12,3) NOT NULL CHECK(quantity>0),
  lot_reference text CHECK(length(lot_reference)<=120),
  received_at timestamptz,
  expires_on date,
  unit_cost_paise_snapshot integer CHECK(unit_cost_paise_snapshot>=0),
  batch_id uuid NOT NULL REFERENCES public.inventory_batches(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(restaurant_id,request_id),
  FOREIGN KEY(restaurant_id,ingredient_id)
    REFERENCES public.ingredients(restaurant_id,id)
);
ALTER TABLE public.inventory_batch_reclassifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_batch_reclassifications FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.inventory_batch_reclassifications TO service_role;

CREATE FUNCTION public.rpc_assign_legacy_inventory_batch(
  p_restaurant uuid,p_ingredient uuid,p_actor_user uuid,p_actor_member uuid,
  p_request_id uuid,p_qty numeric,p_lot text,p_received_at timestamptz,
  p_expires_on date,p_cost integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_prev public.inventory_batch_reclassifications%ROWTYPE;
  v_inv public.inventory%ROWTYPE; v_batch public.inventory_batches%ROWTYPE;
  v_remaining numeric(12,3); v_take numeric(12,3);
  v_movement uuid; v_new public.inventory_batches%ROWTYPE;
  v_lot text:=nullif(trim(p_lot),'');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.restaurant_members
    WHERE restaurant_id=p_restaurant AND id=p_actor_member AND user_id=p_actor_user
      AND status='ACTIVE' AND role::text IN ('OWNER','MANAGER')) THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Inventory manager permission required.';
  END IF;
  IF p_request_id IS NULL OR p_qty<=0 OR p_qty<>round(p_qty,3)
     OR length(coalesce(v_lot,''))>120 OR p_cost<0 OR p_cost IS NULL
     OR p_received_at IS NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Valid lot quantity, receipt time and unit cost required.';
  END IF;
  SELECT * INTO v_inv FROM public.inventory WHERE restaurant_id=p_restaurant
    AND ingredient_id=p_ingredient FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTRO_ERR:404:Ingredient inventory not found.'; END IF;
  SELECT * INTO v_prev FROM public.inventory_batch_reclassifications
    WHERE restaurant_id=p_restaurant AND request_id=p_request_id;
  IF FOUND THEN
    IF v_prev.ingredient_id<>p_ingredient OR v_prev.quantity<>p_qty
      OR v_prev.lot_reference IS DISTINCT FROM v_lot
      OR v_prev.received_at IS DISTINCT FROM p_received_at
      OR v_prev.expires_on IS DISTINCT FROM p_expires_on
      OR v_prev.unit_cost_paise_snapshot<>p_cost THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Assignment key reused with different batch details.';
    END IF;
    SELECT * INTO v_new FROM public.inventory_batches WHERE id=v_prev.batch_id;
    RETURN to_jsonb(v_new);
  END IF;
  SELECT coalesce(sum(remaining_quantity),0) INTO v_remaining
    FROM public.inventory_batches WHERE restaurant_id=p_restaurant
      AND ingredient_id=p_ingredient AND source='LEGACY';
  IF v_remaining<p_qty THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Insufficient unassigned legacy stock.';
  END IF;
  INSERT INTO public.stock_movements(restaurant_id,ingredient_id,movement_type,
    quantity_delta,balance_after,performed_by,idempotency_key,notes)
  VALUES(p_restaurant,p_ingredient,'ADJUSTMENT',0,v_inv.current_quantity,
    p_actor_user,'batch_reclassify:'||p_restaurant||':'||p_request_id,
    'Allocate untracked opening stock to known batch')
  RETURNING id INTO v_movement;
  v_remaining:=p_qty;
  FOR v_batch IN SELECT * FROM public.inventory_batches
    WHERE restaurant_id=p_restaurant AND ingredient_id=p_ingredient
      AND source='LEGACY' AND remaining_quantity>0
    ORDER BY created_at,id FOR UPDATE
  LOOP
    v_take:=LEAST(v_remaining,v_batch.remaining_quantity);
    UPDATE public.inventory_batches SET remaining_quantity=remaining_quantity-v_take,
      updated_at=now() WHERE id=v_batch.id;
    INSERT INTO public.stock_batch_allocations(restaurant_id,ingredient_id,movement_id,batch_id,quantity_delta)
      VALUES(p_restaurant,p_ingredient,v_movement,v_batch.id,-v_take);
    v_remaining:=v_remaining-v_take;
    EXIT WHEN v_remaining=0;
  END LOOP;
  INSERT INTO public.inventory_batches(restaurant_id,ingredient_id,lot_reference,
    received_quantity,remaining_quantity,received_at,expires_on,unit_cost_paise_snapshot,source)
  VALUES(p_restaurant,p_ingredient,v_lot,p_qty,p_qty,p_received_at,p_expires_on,p_cost,'MANUAL')
  RETURNING * INTO v_new;
  INSERT INTO public.stock_batch_allocations(restaurant_id,ingredient_id,movement_id,batch_id,quantity_delta)
    VALUES(p_restaurant,p_ingredient,v_movement,v_new.id,p_qty);
  INSERT INTO public.inventory_batch_reclassifications(
    restaurant_id,request_id,ingredient_id,quantity,lot_reference,received_at,
    expires_on,unit_cost_paise_snapshot,batch_id)
  VALUES(p_restaurant,p_request_id,p_ingredient,p_qty,v_lot,p_received_at,
    p_expires_on,p_cost,v_new.id);
  INSERT INTO public.staff_audit_logs(restaurant_id,actor_user_id,actor_member_id,
    action,entity_type,entity_id,metadata)
  VALUES(p_restaurant,p_actor_user,p_actor_member,'INVENTORY_BATCH_ASSIGNED',
    'ingredient',p_ingredient::text,jsonb_build_object('batchId',v_new.id,
      'quantity',p_qty,'requestId',p_request_id));
  RETURN to_jsonb(v_new);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_assign_legacy_inventory_batch(
  uuid,uuid,uuid,uuid,uuid,numeric,text,timestamptz,date,integer)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_assign_legacy_inventory_batch(
  uuid,uuid,uuid,uuid,uuid,numeric,text,timestamptz,date,integer) TO service_role;

-- New movements must be completely traceable; historical rows are untouched.
CREATE FUNCTION public.assert_new_movement_batch_allocation()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE v_allocated numeric;
BEGIN
  SELECT coalesce(sum(quantity_delta),0) INTO v_allocated
    FROM public.stock_batch_allocations WHERE movement_id=NEW.id
      AND restaurant_id=NEW.restaurant_id AND ingredient_id=NEW.ingredient_id;
  IF v_allocated IS DISTINCT FROM NEW.quantity_delta THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Batch allocations do not reconcile with stock movement.';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER stock_batch_movement_reconcile
 AFTER INSERT ON public.stock_movements DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION public.assert_new_movement_batch_allocation();
