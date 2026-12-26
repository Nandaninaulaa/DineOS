-- Preparation stations: one financial order, independently actionable kitchen work.
-- Unassigned dishes route to the active default station (or the first active station).
-- Restaurants without active stations retain the original order-level KDS.
CREATE TABLE public.preparation_stations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  display_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id)
);
CREATE UNIQUE INDEX uq_preparation_station_name
  ON public.preparation_stations(restaurant_id, lower(name));
CREATE UNIQUE INDEX uq_preparation_station_default
  ON public.preparation_stations(restaurant_id) WHERE is_default;

CREATE UNIQUE INDEX IF NOT EXISTS uq_station_menu_item_tenant
  ON public.menu_items(restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_station_member_tenant
  ON public.restaurant_members(restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_station_order_tenant
  ON public.orders(restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_station_order_item_tenant
  ON public.order_items(restaurant_id, order_id, id);

CREATE TABLE public.preparation_station_menu_items (
  restaurant_id UUID NOT NULL,
  station_id UUID NOT NULL,
  menu_item_id UUID NOT NULL,
  PRIMARY KEY(station_id, menu_item_id),
  FOREIGN KEY(restaurant_id, station_id) REFERENCES public.preparation_stations(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY(restaurant_id, menu_item_id) REFERENCES public.menu_items(restaurant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_station_menu_item_lookup ON public.preparation_station_menu_items(restaurant_id,menu_item_id);

CREATE TABLE public.preparation_station_members (
  restaurant_id UUID NOT NULL,
  station_id UUID NOT NULL,
  member_id UUID NOT NULL,
  PRIMARY KEY(station_id, member_id),
  FOREIGN KEY(restaurant_id, station_id) REFERENCES public.preparation_stations(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY(restaurant_id, member_id) REFERENCES public.restaurant_members(restaurant_id, id) ON DELETE CASCADE
);

CREATE TABLE public.preparation_station_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL,
  order_id UUID NOT NULL,
  station_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'PLACED' CHECK (status IN ('PLACED','ACCEPTED','PREPARING','READY','CANCELLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(order_id,station_id),
  UNIQUE(restaurant_id,order_id,id),
  FOREIGN KEY(restaurant_id,order_id) REFERENCES public.orders(restaurant_id,id) ON DELETE CASCADE,
  FOREIGN KEY(restaurant_id,station_id) REFERENCES public.preparation_stations(restaurant_id,id) ON DELETE RESTRICT
);
CREATE INDEX idx_station_tickets_board ON public.preparation_station_tickets(restaurant_id,station_id,status,created_at);

CREATE TABLE public.preparation_station_ticket_items (
  restaurant_id UUID NOT NULL,
  order_id UUID NOT NULL,
  ticket_id UUID NOT NULL,
  order_item_id UUID NOT NULL,
  PRIMARY KEY(ticket_id,order_item_id),
  FOREIGN KEY(restaurant_id,order_id,ticket_id)
    REFERENCES public.preparation_station_tickets(restaurant_id,order_id,id) ON DELETE CASCADE,
  FOREIGN KEY(restaurant_id,order_id,order_item_id)
    REFERENCES public.order_items(restaurant_id,order_id,id) ON DELETE CASCADE
);
CREATE INDEX idx_station_ticket_items_order ON public.preparation_station_ticket_items(restaurant_id,order_id);

-- Create preparation work exactly once for every (order,station,item).
-- Order prices, quantities and payment records are never copied or modified.
CREATE OR REPLACE FUNCTION public.internal_route_order_item_to_stations()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_station UUID; v_ticket UUID; v_default UUID;
BEGIN
  -- If an order started without stations, keep every later line in its
  -- legacy queue rather than silently hiding older lines from the KDS.
  IF EXISTS (SELECT 1 FROM public.order_items
      WHERE order_id=NEW.order_id AND id<>NEW.id)
    AND NOT EXISTS (SELECT 1 FROM public.preparation_station_tickets
      WHERE order_id=NEW.order_id) THEN
    RETURN NEW;
  END IF;
  SELECT id INTO v_default FROM public.preparation_stations
   WHERE restaurant_id=NEW.restaurant_id AND is_active
   ORDER BY is_default DESC,display_order,id LIMIT 1;
  -- A configured order retains a destination even when its stations
  -- were deactivated after the first item was routed.
  IF v_default IS NULL THEN
    SELECT station_id INTO v_default FROM public.preparation_station_tickets
      WHERE order_id=NEW.order_id ORDER BY created_at,id LIMIT 1;
  END IF;
  IF v_default IS NULL THEN RETURN NEW; END IF;
  FOR v_station IN
    SELECT sm.station_id FROM public.preparation_station_menu_items sm
    JOIN public.preparation_stations ps ON ps.id=sm.station_id AND ps.restaurant_id=NEW.restaurant_id
    WHERE sm.restaurant_id=NEW.restaurant_id AND sm.menu_item_id=NEW.menu_item_id AND ps.is_active
    UNION ALL
    SELECT v_default WHERE NOT EXISTS(
      SELECT 1 FROM public.preparation_station_menu_items sm
      JOIN public.preparation_stations ps ON ps.id=sm.station_id AND ps.restaurant_id=NEW.restaurant_id
      WHERE sm.restaurant_id=NEW.restaurant_id AND sm.menu_item_id=NEW.menu_item_id AND ps.is_active
    )
  LOOP
    INSERT INTO public.preparation_station_tickets(restaurant_id,order_id,station_id)
      VALUES(NEW.restaurant_id,NEW.order_id,v_station)
      ON CONFLICT(order_id,station_id) DO NOTHING;
    SELECT id INTO v_ticket FROM public.preparation_station_tickets
      WHERE order_id=NEW.order_id AND station_id=v_station;
    INSERT INTO public.preparation_station_ticket_items(restaurant_id,order_id,ticket_id,order_item_id)
      VALUES(NEW.restaurant_id,NEW.order_id,v_ticket,NEW.id)
      ON CONFLICT(ticket_id,order_item_id) DO NOTHING;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.internal_route_order_item_to_stations() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER trg_route_station_item AFTER INSERT ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.internal_route_order_item_to_stations();

-- Existing order cancellation is authoritative, including customer cancellations.
CREATE OR REPLACE FUNCTION public.internal_cancel_station_tickets()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NEW.status='CANCELLED' AND OLD.status IS DISTINCT FROM NEW.status THEN
    UPDATE public.preparation_station_tickets
    SET status='CANCELLED',updated_at=now()
    WHERE order_id=NEW.id AND restaurant_id=NEW.restaurant_id AND status<>'CANCELLED';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.internal_cancel_station_tickets() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER trg_cancel_station_tickets AFTER UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.internal_cancel_station_tickets();

-- The order is locked BEFORE the station ticket, providing one lock order for
-- simultaneous requests and for the existing order-status RPC.
CREATE OR REPLACE FUNCTION public.rpc_transition_station_ticket(
  p_restaurant_id UUID,p_ticket_id UUID,p_actor_user_id UUID,p_actor_member_id UUID,
  p_expected_status TEXT,p_next_status TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_ticket public.preparation_station_tickets%ROWTYPE;
  v_role public.member_role;
  v_target TEXT;
  v_step TEXT;
  v_result JSONB;
  v_low_stock JSONB := '[]'::jsonb;
BEGIN
  SELECT o.* INTO v_order FROM public.orders o
  JOIN public.preparation_station_tickets t ON t.order_id=o.id
  WHERE t.id=p_ticket_id AND t.restaurant_id=p_restaurant_id AND o.restaurant_id=p_restaurant_id
  FOR UPDATE OF o;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTRO_ERR:404:Station ticket not found.'; END IF;

  SELECT * INTO v_ticket FROM public.preparation_station_tickets
   WHERE id=p_ticket_id AND restaurant_id=p_restaurant_id FOR UPDATE;
  SELECT role INTO v_role FROM public.restaurant_members
   WHERE id=p_actor_member_id AND user_id=p_actor_user_id
     AND restaurant_id=p_restaurant_id AND status='ACTIVE';
  IF v_role IS NULL OR v_role NOT IN ('OWNER','MANAGER','KITCHEN') OR
     (v_role='KITCHEN' AND NOT EXISTS(
       SELECT 1 FROM public.preparation_station_members
       WHERE restaurant_id=p_restaurant_id AND member_id=p_actor_member_id
         AND station_id=v_ticket.station_id
     )) THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Not assigned to this station.';
  END IF;

  IF v_order.status IN ('CANCELLED','SERVED','COMPLETED','READY') THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Order cannot be prepared in its current state.';
  END IF;
  IF v_ticket.status IS DISTINCT FROM p_expected_status OR
     NOT (v_ticket.status='PLACED' AND p_next_status='ACCEPTED'
          OR v_ticket.status='ACCEPTED' AND p_next_status='PREPARING'
          OR v_ticket.status='PREPARING' AND p_next_status='READY') THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Station ticket changed or transition is invalid.';
  END IF;
  UPDATE public.preparation_station_tickets SET status=p_next_status,updated_at=now()
    WHERE id=p_ticket_id RETURNING * INTO v_ticket;

  SELECT CASE
    WHEN count(*)=count(*) FILTER(WHERE status='READY') THEN 'READY'
    WHEN bool_or(status IN ('PREPARING','READY')) THEN 'PREPARING'
    WHEN bool_or(status='ACCEPTED') THEN 'ACCEPTED'
    ELSE 'PLACED' END
  INTO v_target FROM public.preparation_station_tickets
  WHERE order_id=v_order.id AND status<>'CANCELLED';

  -- Use the established order RPC to retain inventory, history and alert effects.
  -- A station's READY never advances the customer order while another is pending.
  FOR v_step IN SELECT unnest(ARRAY['ACCEPTED','PREPARING','READY'])
  LOOP
    IF (CASE v_order.status WHEN 'PLACED' THEN 0 WHEN 'ACCEPTED' THEN 1
                           WHEN 'PREPARING' THEN 2 ELSE 3 END) >=
       (CASE v_target WHEN 'PLACED' THEN 0 WHEN 'ACCEPTED' THEN 1
                      WHEN 'PREPARING' THEN 2 ELSE 3 END) THEN EXIT; END IF;
    IF (v_order.status='PLACED' AND v_step='ACCEPTED') OR
       (v_order.status='ACCEPTED' AND v_step='PREPARING') OR
       (v_order.status='PREPARING' AND v_step='READY') THEN
      v_result:=public.rpc_transition_order_status(
        p_restaurant_id,v_order.id,v_order.status,v_step::public.order_status,
        p_actor_user_id,p_actor_member_id,'Station progress',NULL);
      v_low_stock:=v_low_stock || coalesce(v_result->'lowStockTriggered','[]'::jsonb);
      SELECT * INTO v_order FROM public.orders WHERE id=v_order.id;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('ticket',to_jsonb(v_ticket),'order',to_jsonb(v_order),
    'orderBecameReady',v_order.status='READY' AND (v_result->'order'->>'status')='READY',
    'lowStockTriggered',v_low_stock);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_transition_station_ticket(UUID,UUID,UUID,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_transition_station_ticket(UUID,UUID,UUID,UUID,TEXT,TEXT) TO service_role;

-- Replacing the map is atomic; do not rewrite already-created tickets.
CREATE OR REPLACE FUNCTION public.rpc_set_station_menu_mapping(
 p_restaurant_id UUID,p_menu_item_id UUID,p_station_ids UUID[]
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.menu_items WHERE id=p_menu_item_id AND restaurant_id=p_restaurant_id)
    OR EXISTS(SELECT 1 FROM unnest(p_station_ids) s(id)
      LEFT JOIN public.preparation_stations st ON st.id=s.id AND st.restaurant_id=p_restaurant_id AND st.is_active
      WHERE st.id IS NULL) THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Invalid restaurant item or station mapping.';
  END IF;
  DELETE FROM public.preparation_station_menu_items WHERE restaurant_id=p_restaurant_id AND menu_item_id=p_menu_item_id;
  INSERT INTO public.preparation_station_menu_items(restaurant_id,station_id,menu_item_id)
    SELECT p_restaurant_id,id,p_menu_item_id FROM (SELECT DISTINCT unnest(p_station_ids) AS id) s;
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_set_station_menu_mapping(UUID,UUID,UUID[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_set_station_menu_mapping(UUID,UUID,UUID[]) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_set_station_staff_mapping(
 p_restaurant_id UUID,p_member_id UUID,p_station_ids UUID[]
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.restaurant_members
                WHERE id=p_member_id AND restaurant_id=p_restaurant_id AND role='KITCHEN' AND status='ACTIVE')
    OR EXISTS(SELECT 1 FROM unnest(p_station_ids) s(id)
      LEFT JOIN public.preparation_stations st ON st.id=s.id AND st.restaurant_id=p_restaurant_id
      WHERE st.id IS NULL) THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Invalid kitchen member or station mapping.';
  END IF;
  DELETE FROM public.preparation_station_members WHERE restaurant_id=p_restaurant_id AND member_id=p_member_id;
  INSERT INTO public.preparation_station_members(restaurant_id,station_id,member_id)
    SELECT p_restaurant_id,id,p_member_id FROM (SELECT DISTINCT unnest(p_station_ids) AS id) s;
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_set_station_staff_mapping(UUID,UUID,UUID[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_set_station_staff_mapping(UUID,UUID,UUID[]) TO service_role;

ALTER TABLE public.preparation_stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.preparation_station_menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.preparation_station_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.preparation_station_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.preparation_station_ticket_items ENABLE ROW LEVEL SECURITY;
-- The active-restaurant cookie is not a PostgreSQL JWT claim. Direct
-- authenticated reads fail closed when more than one restaurant is active;
-- the authenticated server API remains scoped to the selected membership.
CREATE OR REPLACE FUNCTION public.can_read_preparation_station(
 p_restaurant_id UUID,p_station_id UUID,p_manager_only BOOLEAN
) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT
    (SELECT count(*)=1 FROM public.restaurant_members rm
      JOIN public.restaurants r ON r.id=rm.restaurant_id
      WHERE rm.user_id=auth.uid() AND rm.status='ACTIVE' AND r.is_active)
    AND EXISTS (
      SELECT 1 FROM public.restaurant_members rm
      JOIN public.restaurants r ON r.id=rm.restaurant_id
      WHERE rm.user_id=auth.uid() AND rm.restaurant_id=p_restaurant_id
        AND rm.status='ACTIVE' AND r.is_active
        AND (rm.role IN ('OWNER','MANAGER')
          OR (NOT p_manager_only AND rm.role='KITCHEN' AND EXISTS(
            SELECT 1 FROM public.preparation_station_members sm
            WHERE sm.restaurant_id=p_restaurant_id AND sm.member_id=rm.id AND sm.station_id=p_station_id
          )))
    );
$$;
REVOKE ALL ON FUNCTION public.can_read_preparation_station(UUID,UUID,BOOLEAN) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.can_read_preparation_station(UUID,UUID,BOOLEAN) TO authenticated;

CREATE POLICY station_read ON public.preparation_stations FOR SELECT USING (
  public.can_read_preparation_station(restaurant_id,id,false)
);
CREATE POLICY station_ticket_read ON public.preparation_station_tickets FOR SELECT USING (
  public.can_read_preparation_station(restaurant_id,station_id,false)
);
CREATE POLICY station_ticket_item_read ON public.preparation_station_ticket_items FOR SELECT USING (
 EXISTS(SELECT 1 FROM public.preparation_station_tickets t
        WHERE t.id=preparation_station_ticket_items.ticket_id
          AND t.restaurant_id=preparation_station_ticket_items.restaurant_id)
);
CREATE POLICY station_menu_mapping_read ON public.preparation_station_menu_items FOR SELECT USING (
  public.can_read_preparation_station(restaurant_id,station_id,true)
);
CREATE POLICY station_staff_mapping_read ON public.preparation_station_members FOR SELECT USING (
  public.can_read_preparation_station(restaurant_id,station_id,true)
);
REVOKE ALL ON public.preparation_stations,public.preparation_station_menu_items,
 public.preparation_station_members,public.preparation_station_tickets,
 public.preparation_station_ticket_items FROM anon,authenticated;
GRANT SELECT ON public.preparation_stations,public.preparation_station_menu_items,
 public.preparation_station_members,public.preparation_station_tickets,
 public.preparation_station_ticket_items TO authenticated;
GRANT ALL ON public.preparation_stations,public.preparation_station_menu_items,
 public.preparation_station_members,public.preparation_station_tickets,
 public.preparation_station_ticket_items TO service_role;

DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime') AND
    NOT EXISTS(SELECT 1 FROM pg_publication_tables
      WHERE pubname='supabase_realtime' AND schemaname='public'
        AND tablename='preparation_station_tickets') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.preparation_station_tickets;
 END IF;
END;
$$;
