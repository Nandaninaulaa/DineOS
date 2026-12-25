-- Customer favourites are scoped to an authenticated customer and a restaurant.
-- Guests have no persistent favourites; application requests must authenticate with Supabase.
CREATE UNIQUE INDEX IF NOT EXISTS uq_menu_items_restaurant_id_id
  ON public.menu_items (restaurant_id, id);

CREATE TABLE IF NOT EXISTS public.customer_menu_favourites (
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  menu_item_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, customer_id, menu_item_id),
  CONSTRAINT customer_menu_favourites_menu_fk
    FOREIGN KEY (restaurant_id, menu_item_id)
    REFERENCES public.menu_items (restaurant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_customer_menu_favourites_customer
  ON public.customer_menu_favourites (customer_id, restaurant_id, created_at DESC);

ALTER TABLE public.customer_menu_favourites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_menu_favourites FROM PUBLIC, anon;
GRANT SELECT, INSERT, DELETE ON public.customer_menu_favourites TO authenticated;

CREATE POLICY "Customers may read their own restaurant favourites"
  ON public.customer_menu_favourites FOR SELECT TO authenticated
  USING (customer_id = auth.uid());

CREATE POLICY "Customers may save their own restaurant favourites"
  ON public.customer_menu_favourites FOR INSERT TO authenticated
  WITH CHECK (customer_id = auth.uid());

CREATE POLICY "Customers may remove their own restaurant favourites"
  ON public.customer_menu_favourites FOR DELETE TO authenticated
  USING (customer_id = auth.uid());
