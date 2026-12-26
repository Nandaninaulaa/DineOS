-- DineOS #11: local Supabase RLS policy integration tests. All seed rows are rolled back.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
 IF current_database() <> 'postgres'
 OR inet_server_port() NOT IN (5432,54322)
 OR current_setting('rls.test.local_only',true) IS DISTINCT FROM 'yes'
 OR inet_server_addr() IS NULL
 THEN RAISE EXCEPTION 'RLS suite requires an explicit local Supabase connection and test guard'; END IF;
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon')
 THEN RAISE EXCEPTION 'Supabase client roles are missing'; END IF;
END $guard$;
DO $policies$
DECLARE name text;
BEGIN
 FOREACH name IN ARRAY ARRAY['restaurants','restaurant_members','restaurant_tables','menu_categories','menu_items','orders','order_items','payments','ingredients','inventory','alerts']
 LOOP
   IF NOT EXISTS (SELECT FROM pg_class WHERE oid=to_regclass('public.'||name) AND relrowsecurity)
   THEN RAISE EXCEPTION 'Required RLS missing on %',name; END IF;
 END LOOP;
 IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename='orders' AND policyname='orders_tenant_or_owner_read')
 THEN RAISE EXCEPTION 'orders tenant policy missing'; END IF;
END $policies$;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at) VALUES
 ('a1111111-1111-4111-8111-111111111111','00000000-0000-0000-0000-000000000000','authenticated','authenticated','test-owner-a@example.invalid','',now(),now(),now()),
 ('b2222222-2222-4222-8222-222222222222','00000000-0000-0000-0000-000000000000','authenticated','authenticated','test-owner-b@example.invalid','',now(),now(),now()),
 ('c3333333-3333-4333-8333-333333333333','00000000-0000-0000-0000-000000000000','authenticated','authenticated','test-kitchen-a@example.invalid','',now(),now(),now());
INSERT INTO public.profiles(id,full_name) VALUES ('a1111111-1111-4111-8111-111111111111','Test Owner A'),('b2222222-2222-4222-8222-222222222222','Test Owner B'),('c3333333-3333-4333-8333-333333333333','Test Kitchen A');
INSERT INTO public.restaurants(id,slug,name,address,phone) VALUES ('a0000000-0000-4000-8000-000000000001','rls-fixture-a','Tenant A','A','000'),('b0000000-0000-4000-8000-000000000002','rls-fixture-b','Tenant B','B','000');
INSERT INTO public.restaurant_members(restaurant_id,user_id,role,status) VALUES
 ('a0000000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','OWNER','ACTIVE'),('b0000000-0000-4000-8000-000000000002','b2222222-2222-4222-8222-222222222222','OWNER','ACTIVE'),('a0000000-0000-4000-8000-000000000001','c3333333-3333-4333-8333-333333333333','KITCHEN','ACTIVE');
INSERT INTO public.restaurant_tables(id,restaurant_id,table_number,qr_token) VALUES
 ('a0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000001','1','rls-fixture-table-a'),('b0000000-0000-4000-8000-000000000002','b0000000-0000-4000-8000-000000000002','1','rls-fixture-table-b');
INSERT INTO public.menu_categories(id,restaurant_id,name,is_active) VALUES
 ('a0000000-0000-4000-8000-000000000003','a0000000-0000-4000-8000-000000000001','Public A',true),('b0000000-0000-4000-8000-000000000004','b0000000-0000-4000-8000-000000000002','Private B',false);
INSERT INTO public.menu_items(id,restaurant_id,category_id,name,price_paise,is_available) VALUES
 ('a0000000-0000-4000-8000-000000000005','a0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000003','Published A',100,true),
 ('b0000000-0000-4000-8000-000000000006','b0000000-0000-4000-8000-000000000002','b0000000-0000-4000-8000-000000000004','Unpublished B',100,false);
-- Separate orderable B fixture preserves the unpublished B menu visibility test.
INSERT INTO public.menu_categories(id,restaurant_id,name,is_active) VALUES
 ('b0000000-0000-4000-8000-000000000093','b0000000-0000-4000-8000-000000000002','Public B',true);
INSERT INTO public.menu_items(id,restaurant_id,category_id,name,price_paise,is_available,is_archived,availability_windows) VALUES
 ('b0000000-0000-4000-8000-000000000094','b0000000-0000-4000-8000-000000000002','b0000000-0000-4000-8000-000000000093','Orderable B',100,true,false,NULL);
INSERT INTO public.orders(id,restaurant_id,table_id,order_number,subtotal_paise,total_amount_paise) VALUES
 ('a0000000-0000-4000-8000-000000000007','a0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000001',90001,100,100),
 ('b0000000-0000-4000-8000-000000000008','b0000000-0000-4000-8000-000000000002','b0000000-0000-4000-8000-000000000002',90001,100,100);
INSERT INTO public.order_items(id,restaurant_id,order_id,menu_item_id,item_name_snapshot,quantity,unit_price_snapshot_paise,total_price_paise) VALUES
 ('a0000000-0000-4000-8000-000000000009','a0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000007','a0000000-0000-4000-8000-000000000005','Item A',1,100,100),
 ('b0000000-0000-4000-8000-00000000000a','b0000000-0000-4000-8000-000000000002','b0000000-0000-4000-8000-000000000008','b0000000-0000-4000-8000-000000000094','Item B',1,100,100);
INSERT INTO public.payments(id,restaurant_id,order_id,amount_paise,method,idempotency_key) VALUES
 ('a0000000-0000-4000-8000-00000000000b','a0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000007',100,'CASH','rls-fixture-pay-a'),
 ('b0000000-0000-4000-8000-00000000000c','b0000000-0000-4000-8000-000000000002','b0000000-0000-4000-8000-000000000008',100,'CASH','rls-fixture-pay-b');
INSERT INTO public.ingredients(id,restaurant_id,name,unit) VALUES
 ('a0000000-0000-4000-8000-00000000000d','a0000000-0000-4000-8000-000000000001','Fixture ingredient A','kg'),
 ('b0000000-0000-4000-8000-00000000000e','b0000000-0000-4000-8000-000000000002','Fixture ingredient B','kg');
INSERT INTO public.inventory(id,restaurant_id,ingredient_id,current_quantity) VALUES
 ('a0000000-0000-4000-8000-00000000000f','a0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-00000000000d',10),('b0000000-0000-4000-8000-000000000000','b0000000-0000-4000-8000-000000000002','b0000000-0000-4000-8000-00000000000e',20);
INSERT INTO public.alerts(id,restaurant_id,type,title,description) VALUES
 ('a0000000-0000-4000-8000-000000000091','a0000000-0000-4000-8000-000000000001','LOW_STOCK','Alert A','Fixture'),('b0000000-0000-4000-8000-000000000092','b0000000-0000-4000-8000-000000000002','LOW_STOCK','Alert B','Fixture');
CREATE FUNCTION pg_temp.assert_rows(description text, stmt text, wanted integer)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE got integer;
BEGIN
 EXECUTE 'SELECT count(*) FROM ('||stmt||') checked' INTO got;
 IF got IS DISTINCT FROM wanted THEN RAISE EXCEPTION '%: expected % rows, got %',description,wanted,got; END IF;
 RAISE NOTICE 'PASS %',description;
END $$;
CREATE FUNCTION pg_temp.assert_denied(description text, stmt text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE affected integer;
BEGIN
 BEGIN
   EXECUTE stmt;
   GET DIAGNOSTICS affected = ROW_COUNT;
   IF affected <> 0 THEN RAISE EXCEPTION 'RLS VIOLATION: % affected % rows',description,affected; END IF;
 EXCEPTION WHEN insufficient_privilege THEN
   RAISE NOTICE 'Access denied as expected: %',description;
   RETURN;
 END;
 RAISE NOTICE 'Zero rows affected: %',description;
END $$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','a1111111-1111-4111-8111-111111111111',true);
SELECT pg_temp.assert_rows('Owner A sees own restaurants',$$SELECT id FROM public.restaurants WHERE id='a0000000-0000-4000-8000-000000000001'$$,1);
SELECT pg_temp.assert_rows('Owner A cannot read B restaurants',$$SELECT id FROM public.restaurants WHERE id='b0000000-0000-4000-8000-000000000002'$$,0);
SELECT pg_temp.assert_rows('Owner A sees own restaurant_tables',$$SELECT id FROM public.restaurant_tables WHERE id='a0000000-0000-4000-8000-000000000001'$$,1);
SELECT pg_temp.assert_rows('Owner A cannot read B restaurant_tables',$$SELECT id FROM public.restaurant_tables WHERE id='b0000000-0000-4000-8000-000000000002'$$,0);
SELECT pg_temp.assert_rows('Owner A sees own orders',$$SELECT id FROM public.orders WHERE id='a0000000-0000-4000-8000-000000000007'$$,1);
SELECT pg_temp.assert_rows('Owner A cannot read B orders',$$SELECT id FROM public.orders WHERE id='b0000000-0000-4000-8000-000000000008'$$,0);
SELECT pg_temp.assert_rows('Owner A sees own order_items',$$SELECT id FROM public.order_items WHERE id='a0000000-0000-4000-8000-000000000009'$$,1);
SELECT pg_temp.assert_rows('Owner A cannot read B order_items',$$SELECT id FROM public.order_items WHERE id='b0000000-0000-4000-8000-00000000000a'$$,0);
SELECT pg_temp.assert_rows('Owner A sees own payments',$$SELECT id FROM public.payments WHERE id='a0000000-0000-4000-8000-00000000000b'$$,1);
SELECT pg_temp.assert_rows('Owner A cannot read B payments',$$SELECT id FROM public.payments WHERE id='b0000000-0000-4000-8000-00000000000c'$$,0);
SELECT pg_temp.assert_rows('Owner A sees own ingredients',$$SELECT id FROM public.ingredients WHERE id='a0000000-0000-4000-8000-00000000000d'$$,1);
SELECT pg_temp.assert_rows('Owner A cannot read B ingredients',$$SELECT id FROM public.ingredients WHERE id='b0000000-0000-4000-8000-00000000000e'$$,0);
SELECT pg_temp.assert_rows('Owner A sees own inventory',$$SELECT id FROM public.inventory WHERE id='a0000000-0000-4000-8000-00000000000f'$$,1);
SELECT pg_temp.assert_rows('Owner A cannot read B inventory',$$SELECT id FROM public.inventory WHERE id='b0000000-0000-4000-8000-000000000000'$$,0);
SELECT pg_temp.assert_rows('Owner A sees own alerts',$$SELECT id FROM public.alerts WHERE id='a0000000-0000-4000-8000-000000000091'$$,1);
SELECT pg_temp.assert_rows('Owner A cannot read B alerts',$$SELECT id FROM public.alerts WHERE id='b0000000-0000-4000-8000-000000000092'$$,0);
SELECT pg_temp.assert_rows('Owner A sees own menu_items',$$SELECT id FROM public.menu_items WHERE id='a0000000-0000-4000-8000-000000000005'$$,1);
SELECT pg_temp.assert_rows('Owner A cannot read B menu_items',$$SELECT id FROM public.menu_items WHERE id='b0000000-0000-4000-8000-000000000006'$$,0);
SELECT pg_temp.assert_rows('Owner A cannot see B unpublished category',$$SELECT id FROM public.menu_categories WHERE id='b0000000-0000-4000-8000-000000000004'$$,0);
SELECT pg_temp.assert_rows('Owner A own order join',$$SELECT oi.id FROM public.order_items oi JOIN public.orders o ON o.id=oi.order_id WHERE oi.id='a0000000-0000-4000-8000-000000000009'$$,1);
SELECT pg_temp.assert_rows('Owner A cannot traverse B order join',$$SELECT oi.id FROM public.order_items oi JOIN public.orders o ON o.id=oi.order_id WHERE oi.id='b0000000-0000-4000-8000-00000000000a'$$,0);
SELECT pg_temp.assert_rows('Owner A cannot traverse B inventory join',$$SELECT i.id FROM public.inventory i JOIN public.ingredients g ON i.ingredient_id=g.id WHERE i.id='b0000000-0000-4000-8000-000000000000'$$,0);
SELECT pg_temp.assert_denied('Cross tenant order insert',$stmt$INSERT INTO public.orders(restaurant_id,order_number,subtotal_paise,total_amount_paise) VALUES ('b0000000-0000-4000-8000-000000000002',90002,1,1)$stmt$);
SELECT pg_temp.assert_denied('Cross tenant order update',$stmt$UPDATE public.orders SET special_instructions='unauthorized' WHERE id='b0000000-0000-4000-8000-000000000008'$stmt$);
SELECT pg_temp.assert_denied('Cross tenant order delete',$stmt$DELETE FROM public.orders WHERE id='b0000000-0000-4000-8000-000000000008'$stmt$);
SELECT pg_temp.assert_denied('Own direct order insert requires privileged RPC',$stmt$INSERT INTO public.orders(restaurant_id,order_number,subtotal_paise,total_amount_paise) VALUES ('a0000000-0000-4000-8000-000000000001',90002,1,1)$stmt$);
SELECT pg_temp.assert_denied('Own direct order update requires privileged RPC',$stmt$UPDATE public.orders SET special_instructions='unauthorized' WHERE id='a0000000-0000-4000-8000-000000000007'$stmt$);
SELECT pg_temp.assert_denied('Own direct order delete requires privileged RPC',$stmt$DELETE FROM public.orders WHERE id='a0000000-0000-4000-8000-000000000007'$stmt$);
SELECT pg_temp.assert_denied('Own ingredient insert',$stmt$INSERT INTO public.ingredients(restaurant_id,name,unit) VALUES ('a0000000-0000-4000-8000-000000000001','Unauthorized RLS ingredient','kg')$stmt$);
SELECT pg_temp.assert_denied('Own ingredient update',$stmt$UPDATE public.ingredients SET name='Unauthorized RLS ingredient' WHERE id='a0000000-0000-4000-8000-00000000000d'$stmt$);
SELECT pg_temp.assert_denied('Own ingredient delete',$stmt$DELETE FROM public.ingredients WHERE id='a0000000-0000-4000-8000-00000000000d'$stmt$);
SELECT pg_temp.assert_denied('Cross tenant ingredient insert',$stmt$INSERT INTO public.ingredients(restaurant_id,name,unit) VALUES ('b0000000-0000-4000-8000-000000000002','Unauthorized RLS ingredient','kg')$stmt$);
SELECT pg_temp.assert_denied('Cross tenant ingredient update',$stmt$UPDATE public.ingredients SET name='Unauthorized RLS ingredient' WHERE id='b0000000-0000-4000-8000-00000000000e'$stmt$);
SELECT pg_temp.assert_denied('Cross tenant ingredient delete',$stmt$DELETE FROM public.ingredients WHERE id='b0000000-0000-4000-8000-00000000000e'$stmt$);
SELECT set_config('request.jwt.claim.sub','b2222222-2222-4222-8222-222222222222',true);
SELECT pg_temp.assert_rows('Owner B sees own order',$$SELECT id FROM public.orders WHERE id='b0000000-0000-4000-8000-000000000008'$$,1);
SELECT pg_temp.assert_rows('Owner B cannot read A order',$$SELECT id FROM public.orders WHERE id='a0000000-0000-4000-8000-000000000007'$$,0);
SELECT set_config('request.jwt.claim.sub','c3333333-3333-4333-8333-333333333333',true);
SELECT pg_temp.assert_rows('Kitchen A sees own order',$$SELECT id FROM public.orders WHERE id='a0000000-0000-4000-8000-000000000007'$$,1);
SELECT pg_temp.assert_rows('Kitchen A sees own ingredients',$$SELECT id FROM public.ingredients WHERE id='a0000000-0000-4000-8000-00000000000d'$$,1);
SELECT pg_temp.assert_rows('Kitchen cannot read tenant payment',$$SELECT id FROM public.payments WHERE id='a0000000-0000-4000-8000-00000000000b'$$,0);
SELECT pg_temp.assert_rows('Kitchen cannot read B order',$$SELECT id FROM public.orders WHERE id='b0000000-0000-4000-8000-000000000008'$$,0);
RESET ROLE;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claim.sub','',true);
SELECT pg_temp.assert_rows('Anonymous sees published menu item',$$SELECT id FROM public.menu_items WHERE id='a0000000-0000-4000-8000-000000000005'$$,1);
SELECT pg_temp.assert_rows('Anonymous denied menu_items',$$SELECT id FROM public.menu_items WHERE id='b0000000-0000-4000-8000-000000000006'$$,0);
SELECT pg_temp.assert_rows('Anonymous denied orders',$$SELECT id FROM public.orders WHERE id='a0000000-0000-4000-8000-000000000007'$$,0);
SELECT pg_temp.assert_rows('Anonymous denied order_items',$$SELECT id FROM public.order_items WHERE id='a0000000-0000-4000-8000-000000000009'$$,0);
SELECT pg_temp.assert_rows('Anonymous denied payments',$$SELECT id FROM public.payments WHERE id='a0000000-0000-4000-8000-00000000000b'$$,0);
SELECT pg_temp.assert_rows('Anonymous denied inventory',$$SELECT id FROM public.inventory WHERE id='a0000000-0000-4000-8000-00000000000f'$$,0);
SELECT pg_temp.assert_rows('Anonymous denied restaurants',$$SELECT id FROM public.restaurants WHERE id='a0000000-0000-4000-8000-000000000001'$$,0);
SELECT pg_temp.assert_denied('Anonymous order insert',$stmt$INSERT INTO public.orders(restaurant_id,order_number,subtotal_paise,total_amount_paise) VALUES ('a0000000-0000-4000-8000-000000000001',90003,1,1)$stmt$);
RESET ROLE;
DO $verify$
BEGIN
 IF (SELECT count(*) FROM public.ingredients WHERE (id='a0000000-0000-4000-8000-00000000000d' AND name='Fixture ingredient A') OR (id='b0000000-0000-4000-8000-00000000000e' AND name='Fixture ingredient B')) <> 2 THEN RAISE EXCEPTION 'Ingredient fixture modified or deleted'; END IF;
 IF EXISTS (SELECT FROM public.ingredients WHERE name='Unauthorized RLS ingredient') THEN RAISE EXCEPTION 'Unauthorized ingredient persisted'; END IF;
 IF (SELECT special_instructions FROM public.orders WHERE id='b0000000-0000-4000-8000-000000000008') IS NOT NULL THEN RAISE EXCEPTION 'Tenant B order modified'; END IF;
 IF (SELECT count(*) FROM public.orders WHERE order_number IN (90002,90003)) <> 0 THEN RAISE EXCEPTION 'Unauthorized order persisted'; END IF;
END $verify$;
ROLLBACK;
