CREATE UNIQUE INDEX IF NOT EXISTS uq_ingredients_restaurant_id ON public.ingredients(restaurant_id, id);
CREATE TABLE public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  contact text CHECK (char_length(contact) <= 200),
  address text CHECK (char_length(address) <= 300),
  notes text CHECK (char_length(notes) <= 1000),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id)
);
CREATE UNIQUE INDEX suppliers_name ON public.suppliers(restaurant_id, lower(name));
CREATE TABLE public.purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  supplier_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','PARTIALLY_RECEIVED','RECEIVED','CANCELLED')),
  expected_date date,
  notes text CHECK (char_length(notes) <= 1000),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, supplier_id) REFERENCES public.suppliers(restaurant_id, id),
  UNIQUE (restaurant_id, id)
);
CREATE TABLE public.purchase_order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  ingredient_name text NOT NULL,
  unit text NOT NULL,
  quantity numeric(12,3) NOT NULL CHECK (quantity > 0),
  received_quantity numeric(12,3) NOT NULL DEFAULT 0 CHECK (received_quantity >= 0 AND received_quantity <= quantity),
  unit_cost_paise integer NOT NULL CHECK (unit_cost_paise >= 0),
  FOREIGN KEY (restaurant_id, purchase_order_id) REFERENCES public.purchase_orders(restaurant_id, id),
  FOREIGN KEY (restaurant_id, ingredient_id) REFERENCES public.ingredients(restaurant_id, id),
  UNIQUE (purchase_order_id, ingredient_id)
);
CREATE TABLE public.purchase_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  request_id uuid NOT NULL,
  items jsonb NOT NULL,
  notes text CHECK (char_length(notes) <= 1000),
  received_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, purchase_order_id) REFERENCES public.purchase_orders(restaurant_id, id),
  UNIQUE (purchase_order_id, request_id)
);
CREATE INDEX purchase_orders_schedule ON public.purchase_orders(restaurant_id, created_at DESC);
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.suppliers, public.purchase_orders, public.purchase_order_lines, public.purchase_receipts FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.suppliers, public.purchase_orders, public.purchase_order_lines, public.purchase_receipts TO service_role;

-- One transaction records each receipt and applies the existing RESTOCK movement.
CREATE FUNCTION public.rpc_purchase_order(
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
      VALUES (p_restaurant_id, po.id, (p_data->>'requestId')::uuid, p_data->'items', nullif(p_data->>'notes',''), p_actor_user_id);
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
      PERFORM public.rpc_adjust_inventory_stock(p_restaurant_id, line.ingredient_id, p_actor_user_id,
        p_actor_member_id, 'RESTOCK', qty, NULL, 'Purchase order ' || po.id::text, NULL);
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
REVOKE ALL ON FUNCTION public.rpc_purchase_order(uuid,uuid,uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_purchase_order(uuid,uuid,uuid,uuid,text,jsonb) TO service_role;
