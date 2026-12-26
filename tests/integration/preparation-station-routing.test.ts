import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const restaurant = '11111111-1111-4111-8111-111111111111';
const otherRestaurant = '22222222-2222-4222-8222-222222222222';
const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const manager = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const category = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const dish = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const order = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

describe('preparation station PostgreSQL migration and routing', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec("CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;");
    const migrations = path.resolve(import.meta.dirname, '../../supabase/migrations');
    const schema = fs.readFileSync(path.join(migrations,'00002_restroos_production_schema_and_rls.sql'),'utf8');
    const boundary = schema.indexOf('-- 7. INVENTORY & RECIPES');
    if(boundary<0)throw new Error('Schema boundary missing');
    await db.exec(schema.slice(0,boundary).replace('CREATE EXTENSION IF NOT EXISTS "pgcrypto";',''));
    await db.exec("CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; GRANT USAGE ON SCHEMA auth TO authenticated;");
    await db.exec("CREATE FUNCTION public.has_restaurant_role(r uuid, roles public.member_role[]) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM public.restaurant_members WHERE restaurant_id=r AND user_id=auth.uid() AND status='ACTIVE' AND role=ANY(roles)) $$;");
    await db.exec("CREATE TABLE public.alerts(restaurant_id uuid,dedupe_key text,status text DEFAULT 'OPEN',resolved_by uuid,resolved_at timestamptz,updated_at timestamptz); CREATE TABLE public.test_station_stock_calls(operation text,order_id uuid);");
    await db.exec("CREATE FUNCTION public.internal_deduct_inventory_for_order(r uuid,o uuid,u uuid) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.test_station_stock_calls VALUES('deduct',o); RETURN '[]'::jsonb; END $$; CREATE FUNCTION public.internal_restore_inventory_for_order(r uuid,o uuid,u uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.test_station_stock_calls VALUES('restore',o); END $$;");
    const rpcSource=fs.readFileSync(path.join(migrations,'00003_supabase_rpc_functions.sql'),'utf8');
    const start=rpcSource.indexOf('CREATE OR REPLACE FUNCTION public.rpc_transition_order_status(');
    const end=rpcSource.indexOf('CREATE OR REPLACE FUNCTION public.rpc_confirm_cash_payment(',start);
    if(start<0||end<0)throw new Error('Order lifecycle RPC boundary missing');
    await db.exec(rpcSource.slice(start,end));
    await db.exec(fs.readFileSync(path.join(migrations,'00022_preparation_station_routing.sql'),'utf8'));
  }, 60000);

  afterAll(async()=>{await db?.close();});

  beforeEach(async()=>{
    await db.exec('TRUNCATE public.restaurants CASCADE; TRUNCATE public.test_station_stock_calls;');
    await db.query('INSERT INTO auth.users(id) VALUES($1) ON CONFLICT DO NOTHING',[user]);
    await db.query("INSERT INTO public.profiles(id,full_name,email) VALUES($1,'Station tester','station@example.test') ON CONFLICT(id) DO NOTHING",[user]);
    await db.query("INSERT INTO public.restaurants(id,slug,name,address,phone) VALUES($1,'station-a','Station A','Address A','111'),($2,'station-b','Station B','Address B','222')",[restaurant,otherRestaurant]);
    await db.query("INSERT INTO public.restaurant_members(id,restaurant_id,user_id,role,status) VALUES($1,$2,$3,'MANAGER','ACTIVE')",[manager,restaurant,user]);
    await db.query("INSERT INTO public.menu_categories(id,restaurant_id,name) VALUES($1,$2,'Food')",[category,restaurant]);
    await db.query("INSERT INTO public.menu_items(id,restaurant_id,category_id,name,price_paise) VALUES($1,$2,$3,'Soup',19900)",[dish,restaurant,category]);
    await db.query("INSERT INTO public.orders(id,restaurant_id,order_number,subtotal_paise,total_amount_paise) VALUES($1,$2,101,19900,19900)",[order,restaurant]);
  });

  async function addStation(name:string,displayOrder:number) {
    const result=await db.query<{id:string}>(
      'INSERT INTO public.preparation_stations(restaurant_id,name,display_order) VALUES($1,$2,$3) RETURNING id',
      [restaurant,name,displayOrder]);
    return result.rows[0].id;
  }
  async function addLine() {
    const result=await db.query<{id:string}>(
      "INSERT INTO public.order_items(restaurant_id,order_id,menu_item_id,item_name_snapshot,quantity,unit_price_snapshot_paise,total_price_paise) VALUES($1,$2,$3,'Soup',1,19900,19900) RETURNING id",
      [restaurant,order,dish]);
    return result.rows[0].id;
  }
  async function count(table:string) {
    const result=await db.query<{n:number}>('SELECT count(*)::int n FROM public.'+table);
    return Number(result.rows[0].n);
  }
  async function transition(ticketId:string,expected:string,next:string,member=manager,tenant=restaurant,actorUser=user){
    return db.query('SELECT public.rpc_transition_station_ticket($1,$2,$3,$4,$5,$6) result',
      [tenant,ticketId,actorUser,member,expected,next]);
  }

  it('keeps legacy orders without stations and routes later unassigned items to the default',async()=>{
    await addLine();
    expect(await count('preparation_station_tickets')).toBe(0);
    await addStation('Beverages',5);
    await addStation('Hot kitchen',1);
    // A later line on a legacy order must not convert half the order.
    await addLine();
    expect(await count('preparation_station_tickets')).toBe(0);
    await db.query("INSERT INTO public.orders(restaurant_id,order_number,subtotal_paise,total_amount_paise) VALUES($1,102,19900,19900) RETURNING id",[restaurant]).then(async result=>{
      const newOrderId=(result.rows[0] as {id:string}).id;
      await db.query("INSERT INTO public.order_items(restaurant_id,order_id,menu_item_id,item_name_snapshot,quantity,unit_price_snapshot_paise,total_price_paise) VALUES($1,$2,$3,'Soup',1,19900,19900)",[restaurant,newOrderId,dish]);
    });
    const tickets=await db.query<{station:string}>("SELECT ps.name station FROM public.preparation_station_tickets t JOIN public.preparation_stations ps ON ps.id=t.station_id");
    expect(tickets.rows.map(t=>t.station)).toEqual(['Hot kitchen']);
    expect(await count('preparation_station_ticket_items')).toBe(1);
  });

  it('fans out dish work without duplicating orders or customer charges',async()=>{
    const hot=await addStation('Hot',0);
    const cold=await addStation('Cold',1);
    await db.query('SELECT public.rpc_set_station_menu_mapping($1,$2,$3)',[restaurant,dish,[hot,cold]]);
    await addLine();
    await addLine();
    expect(await count('orders')).toBe(1);
    expect(await count('order_items')).toBe(2);
    expect(await count('preparation_station_tickets')).toBe(2);
    expect(await count('preparation_station_ticket_items')).toBe(4);
    await db.query("UPDATE public.menu_items SET name='Renamed dish' WHERE id=$1",[dish]);
    await db.query('UPDATE public.preparation_stations SET is_active=false WHERE id=$1',[cold]);
    expect(await count('preparation_station_ticket_items')).toBe(4);
    expect((await db.query<{item_name_snapshot:string}>('SELECT item_name_snapshot FROM public.order_items LIMIT 1')).rows[0].item_name_snapshot).toBe('Soup');
  });

  it('rolls up partial readiness and runs original order inventory/history exactly once',async()=>{
    const hot=await addStation('Hot',0);
    const cold=await addStation('Cold',1);
    await db.query('SELECT public.rpc_set_station_menu_mapping($1,$2,$3)',[restaurant,dish,[hot,cold]]);
    await addLine();
    const rows=(await db.query<{id:string;station_id:string}>('SELECT id,station_id FROM public.preparation_station_tickets')).rows;
    const a=rows.find(r=>r.station_id===hot)!.id;
    const b=rows.find(r=>r.station_id===cold)!.id;
    await transition(a,'PLACED','ACCEPTED');
    await transition(a,'ACCEPTED','PREPARING');
    await transition(a,'PREPARING','READY');
    expect((await db.query<{status:string}>('SELECT status FROM public.orders WHERE id=$1',[order])).rows[0].status).toBe('PREPARING');
    await transition(b,'PLACED','ACCEPTED');
    await transition(b,'ACCEPTED','PREPARING');
    await transition(b,'PREPARING','READY');
    expect((await db.query<{status:string}>('SELECT status FROM public.orders WHERE id=$1',[order])).rows[0].status).toBe('READY');
    expect((await db.query<{operation:string}>('SELECT operation FROM public.test_station_stock_calls')).rows.map(x=>x.operation)).toEqual(['deduct']);
    const history=(await db.query<{new_status:string}>('SELECT new_status FROM public.order_status_history ORDER BY changed_at')).rows.map(x=>x.new_status);
    expect(history).toEqual(['ACCEPTED','PREPARING','READY']);
    await expect(transition(b,'PREPARING','READY')).rejects.toThrow();
  });

  it('blocks unassigned kitchen members, cross-tenant requests and stale transitions',async()=>{
    await addStation('Hot',0);
    await addLine();
    const ticket=(await db.query<{id:string}>('SELECT id FROM public.preparation_station_tickets')).rows[0].id;
    const kitchen='ffffffff-ffff-4fff-8fff-ffffffffffff';
    const kitchenUser='99999999-9999-4999-8999-999999999999';
    await db.query('INSERT INTO auth.users(id) VALUES($1)',[kitchenUser]);
    await db.query("INSERT INTO public.profiles(id,full_name) VALUES($1,'Kitchen tester')",[kitchenUser]);
    await db.query("INSERT INTO public.restaurant_members(id,restaurant_id,user_id,role,status) VALUES($1,$2,$3,'KITCHEN','ACTIVE')",[kitchen,restaurant,kitchenUser]);
    await expect(transition(ticket,'PLACED','ACCEPTED',kitchen,restaurant,kitchenUser)).rejects.toThrow(/403/);
    await expect(transition(ticket,'PLACED','ACCEPTED',manager,otherRestaurant)).rejects.toThrow(/404/);
    await db.query('SELECT public.rpc_set_station_staff_mapping($1,$2,$3)',[restaurant,kitchen,[(await db.query<{id:string}>('SELECT id FROM public.preparation_stations')).rows[0].id]]);
    await transition(ticket,'PLACED','ACCEPTED',kitchen,restaurant,kitchenUser);
    await expect(transition(ticket,'PLACED','ACCEPTED',kitchen,restaurant,kitchenUser)).rejects.toThrow(/409/);
  });

  it('propagates whole-order cancellation without creating additional order records',async()=>{
    await addStation('Hot',0);
    await addLine();
    await db.query("UPDATE public.orders SET status='CANCELLED' WHERE id=$1",[order]);
    expect((await db.query<{status:string}>('SELECT status FROM public.preparation_station_tickets')).rows.map(x=>x.status)).toEqual(['CANCELLED']);
    expect(await count('orders')).toBe(1);
  });

  it('enforces direct-read tenant isolation and fails closed for multiple active memberships',async()=>{
    const a=await addStation('Hot A',0);
    await addLine();
    const bResult=await db.query<{id:string}>(
      "INSERT INTO public.preparation_stations(restaurant_id,name) VALUES($1,'Hot B') RETURNING id",
      [otherRestaurant]);
    const b=bResult.rows[0].id;
    const readAsUser=async()=>{
      await db.exec('BEGIN');
      try{
        await db.exec('SET LOCAL ROLE authenticated');
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)",[user]);
        const rows=await db.query<{id:string}>('SELECT id FROM public.preparation_stations ORDER BY id');
        return rows.rows.map(row=>row.id);
      }finally{await db.exec('ROLLBACK');}
    };
    expect(await readAsUser()).toEqual([a]);
    const otherMember='12121212-1212-4212-8212-121212121212';
    await db.query(
      "INSERT INTO public.restaurant_members(id,restaurant_id,user_id,role,status) VALUES($1,$2,$3,'MANAGER','ACTIVE')",
      [otherMember,otherRestaurant,user]);
    expect(await readAsUser()).toEqual([]);
    expect(await count('preparation_station_tickets')).toBe(1);
    expect(b).not.toBe(a);
  });

  it('rejects cross-tenant station and menu mappings',async()=>{
    const station=await addStation('Hot',0);
    await expect(db.query('SELECT public.rpc_set_station_menu_mapping($1,$2,$3)',[otherRestaurant,dish,[station]])).rejects.toThrow();
    await expect(db.query('SELECT public.rpc_set_station_menu_mapping($1,$2,$3)',[restaurant,dish,[otherRestaurant]])).rejects.toThrow();
    expect(await count('preparation_station_menu_items')).toBe(0);
  });
});
