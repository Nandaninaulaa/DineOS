import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll,beforeAll,beforeEach,describe,expect,it } from 'vitest';

const url=process.env.STATION_TEST_DATABASE_URL;
const restaurant='11111111-1111-4111-8111-111111111111';
const user='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const member='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const category='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const dish='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const order='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

describe.skipIf(!url)('station RPC concurrent PostgreSQL transactions',()=>{
  let pool:pg.Pool;

  beforeAll(async()=>{
    const target=new URL(url!);
    if(!['postgres:','postgresql:'].includes(target.protocol) ||
      !['localhost','127.0.0.1','postgres'].includes(target.hostname) ||
      target.pathname!=='/dineos_station_test' || target.search ||
      process.env.STATION_TEST_DATABASE_ALLOW_SETUP!=='true'){
      throw new Error('Station concurrency tests require explicitly authorized disposable dineos_station_test.');
    }
    pool=new pg.Pool({connectionString:url,max:8,statement_timeout:10000});
    const guard=await pool.query("SELECT current_database() database,to_regclass('public.preparation_stations') existing");
    if(guard.rows[0].database!=='dineos_station_test' || guard.rows[0].existing) {
      throw new Error('Station concurrency suite needs a fresh disposable database.');
    }
    await pool.query("CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;");
    const migrations=path.resolve(import.meta.dirname,'../../supabase/migrations');
    const schema=fs.readFileSync(path.join(migrations,'00002_restroos_production_schema_and_rls.sql'),'utf8');
    const boundary=schema.indexOf('-- 7. INVENTORY & RECIPES');
    if(boundary<0)throw new Error('Schema boundary missing');
    await pool.query(schema.slice(0,boundary));
    await pool.query("CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; GRANT USAGE ON SCHEMA auth TO authenticated;");
    await pool.query("CREATE FUNCTION public.has_restaurant_role(r uuid,roles public.member_role[]) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM public.restaurant_members WHERE restaurant_id=r AND user_id=auth.uid() AND status='ACTIVE' AND role=ANY(roles)) $$;");
    await pool.query("CREATE TABLE public.alerts(restaurant_id uuid,dedupe_key text,status text DEFAULT 'OPEN',resolved_by uuid,resolved_at timestamptz,updated_at timestamptz); CREATE TABLE public.test_station_stock_calls(operation text,order_id uuid);");
    await pool.query("CREATE FUNCTION public.internal_deduct_inventory_for_order(r uuid,o uuid,u uuid) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.test_station_stock_calls VALUES('deduct',o); RETURN '[]'::jsonb; END $$; CREATE FUNCTION public.internal_restore_inventory_for_order(r uuid,o uuid,u uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.test_station_stock_calls VALUES('restore',o); END $$;");
    const rpcSource=fs.readFileSync(path.join(migrations,'00003_supabase_rpc_functions.sql'),'utf8');
    const start=rpcSource.indexOf('CREATE OR REPLACE FUNCTION public.rpc_transition_order_status(');
    const end=rpcSource.indexOf('CREATE OR REPLACE FUNCTION public.rpc_confirm_cash_payment(',start);
    if(start<0||end<0)throw new Error('Order RPC boundary missing');
    await pool.query(rpcSource.slice(start,end));
    await pool.query(fs.readFileSync(path.join(migrations,'00022_preparation_station_routing.sql'),'utf8'));
  },60000);

  afterAll(async()=>{await pool?.end();});

  beforeEach(async()=>{
    await pool.query('TRUNCATE public.restaurants CASCADE; TRUNCATE public.test_station_stock_calls;');
    await pool.query('INSERT INTO auth.users(id) VALUES($1) ON CONFLICT DO NOTHING',[user]);
    await pool.query("INSERT INTO public.profiles(id,full_name,email) VALUES($1,'Station tester','station@example.test') ON CONFLICT(id) DO NOTHING",[user]);
    await pool.query("INSERT INTO public.restaurants(id,slug,name,address,phone) VALUES($1,'station-test','Station Test','Test street','123')",[restaurant]);
    await pool.query("INSERT INTO public.restaurant_members(id,restaurant_id,user_id,role,status) VALUES($1,$2,$3,'MANAGER','ACTIVE')",[member,restaurant,user]);
    await pool.query("INSERT INTO public.menu_categories(id,restaurant_id,name) VALUES($1,$2,'Food')",[category,restaurant]);
    await pool.query("INSERT INTO public.menu_items(id,restaurant_id,category_id,name,price_paise) VALUES($1,$2,$3,'Soup',19900)",[dish,restaurant,category]);
    await pool.query("INSERT INTO public.orders(id,restaurant_id,order_number,subtotal_paise,total_amount_paise) VALUES($1,$2,101,19900,19900)",[order,restaurant]);
  });

  async function station(name:string){
    const r=await pool.query<{id:string}>('INSERT INTO public.preparation_stations(restaurant_id,name) VALUES($1,$2) RETURNING id',[restaurant,name]);
    return r.rows[0].id;
  }
  async function line(){
    await pool.query("INSERT INTO public.order_items(restaurant_id,order_id,menu_item_id,item_name_snapshot,quantity,unit_price_snapshot_paise,total_price_paise) VALUES($1,$2,$3,'Soup',1,19900,19900)",[restaurant,order,dish]);
  }
  async function ticketFor(stationId:string){
    const r=await pool.query<{id:string}>('SELECT id FROM public.preparation_station_tickets WHERE station_id=$1',[stationId]);
    return r.rows[0].id;
  }
  const update=(ticketId:string,expected:string,next:string)=>
    pool.query('SELECT public.rpc_transition_station_ticket($1,$2,$3,$4,$5,$6)',[restaurant,ticketId,user,member,expected,next]);
  async function blockedCount(){
    const r=await pool.query<{n:number}>(
      "SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT public.rpc_transition_station_ticket%'");
    return Number(r.rows[0].n);
  }
  async function waitForWaiters(n:number){
    const end=Date.now()+6000;
    while(Date.now()<end){
      if(await blockedCount()>=n)return;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    throw new Error('Expected actual order row-lock contention, not sequential test calls.');
  }

  it('serializes duplicate updates to the same station ticket',async()=>{
    const hot=await station('Hot');
    await line();
    const ticket=await ticketFor(hot);
    const holder=await pool.connect();
    try{
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM public.orders WHERE id=$1 FOR UPDATE',[order]);
      const results=Promise.allSettled([update(ticket,'PLACED','ACCEPTED'),update(ticket,'PLACED','ACCEPTED')]);
      try{await waitForWaiters(2);}finally{await holder.query('ROLLBACK');}
      const outcomes=await results;
      expect(outcomes.filter(result=>result.status==='fulfilled')).toHaveLength(1);
      expect(outcomes.filter(result=>result.status==='rejected')).toHaveLength(1);
      expect(String((outcomes.find(result=>result.status==='rejected') as PromiseRejectedResult).reason)).toContain('RESTRO_ERR:409:');
      expect((await pool.query<{status:string}>('SELECT status FROM public.preparation_station_tickets')).rows[0].status).toBe('ACCEPTED');
      expect((await pool.query<{n:number}>("SELECT count(*)::int n FROM public.test_station_stock_calls WHERE operation='deduct'")).rows[0].n).toBe(1);
    }finally{
      await holder.query('ROLLBACK').catch(()=>undefined);
      holder.release();
    }
  },20000);

  it('allows concurrent stations and rolls up exactly one order status history',async()=>{
    const a=await station('Hot');
    const b=await station('Cold');
    await pool.query('SELECT public.rpc_set_station_menu_mapping($1,$2,$3)',[restaurant,dish,[a,b]]);
    await line();
    const [one,two]=await Promise.all([ticketFor(a),ticketFor(b)]);
    await Promise.all([update(one,'PLACED','ACCEPTED'),update(two,'PLACED','ACCEPTED')]);
    await Promise.all([update(one,'ACCEPTED','PREPARING'),update(two,'ACCEPTED','PREPARING')]);
    await update(one,'PREPARING','READY');
    expect((await pool.query<{status:string}>('SELECT status FROM public.orders WHERE id=$1',[order])).rows[0].status).toBe('PREPARING');
    await update(two,'PREPARING','READY');
    expect((await pool.query<{status:string}>('SELECT status FROM public.orders WHERE id=$1',[order])).rows[0].status).toBe('READY');
    const events=(await pool.query<{new_status:string}>('SELECT new_status FROM public.order_status_history ORDER BY changed_at')).rows.map(x=>x.new_status);
    expect(events).toEqual(['ACCEPTED','PREPARING','READY']);
    expect((await pool.query<{n:number}>("SELECT count(*)::int n FROM public.test_station_stock_calls WHERE operation='deduct'")).rows[0].n).toBe(1);
  },20000);

  it('rejects preparation racing with whole-order cancellation',async()=>{
    const hot=await station('Hot');
    await line();
    const ticket=await ticketFor(hot);
    const holder=await pool.connect();
    try{
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM public.orders WHERE id=$1 FOR UPDATE',[order]);
      const attempted=Promise.allSettled([update(ticket,'PLACED','ACCEPTED')]);
      try{
        await waitForWaiters(1);
        await holder.query("UPDATE public.orders SET status='CANCELLED' WHERE id=$1",[order]);
        await holder.query('COMMIT');
      }catch(e){await holder.query('ROLLBACK');throw e;}
      const results=await attempted;
      expect(results[0].status).toBe('rejected');
      expect((await pool.query<{status:string}>('SELECT status FROM public.preparation_station_tickets')).rows[0].status).toBe('CANCELLED');
      expect((await pool.query<{status:string}>('SELECT status FROM public.orders')).rows[0].status).toBe('CANCELLED');
    }finally{
      await holder.query('ROLLBACK').catch(()=>undefined);
      holder.release();
    }
  },20000);
});
