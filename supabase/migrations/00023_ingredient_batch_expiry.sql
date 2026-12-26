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
  CHECK ((source='RECEIPT')=(purchase_receipt_id IS NOT NULL AND purchase_order_line_id IS NOT NULL))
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
  v_source text; v_expiry date; v_lot text;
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
  v_needed:=-p_delta;
  FOR v_batch IN
    SELECT * FROM public.inventory_batches
    WHERE restaurant_id=p_restaurant AND ingredient_id=p_ingredient
      AND remaining_quantity>0
      AND (p_policy<>'ORDER' OR expires_on IS NULL OR expires_on>=CURRENT_DATE)
    ORDER BY
      CASE WHEN p_policy='EXPIRY_WASTAGE' THEN
        CASE WHEN expires_on<CURRENT_DATE THEN 0 ELSE 1 END ELSE 0 END,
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
