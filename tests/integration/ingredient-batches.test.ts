import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { orderActionSchema } from '@/services/procurement/logic';

const db=new PGlite();
let migratedOpeningBalance: {source:string;received_at:string|null;expires_on:string|null;unit_cost_paise_snapshot:number|null;remaining:number}|null=null;
const restaurant='11111111-1111-4111-8111-111111111111';
const other='99999999-9999-4999-8999-999999999999';
const user='22222222-2222-4222-8222-222222222222';
const member='33333333-3333-4333-8333-333333333333';
const ingredient='44444444-4444-4444-8444-444444444444';
const otherIngredient='55555555-5555-4555-8555-555555555555';
const supplier='66666666-6666-4666-8666-666666666666';
const dish='77777777-7777-4777-8777-777777777777';
const recipe='88888888-8888-4888-8888-888888888888';
const orderId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const request1='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const request2='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const reclassId='dddddddd-dddd-4ddd-8ddd-dddddddddddd';

type Lot={id:string;source:string;lot_reference:string|null;remaining_quantity:number|string;received_quantity:number|string;expires_on:string|null;unit_cost_paise_snapshot:number|null};
async function batches():Promise<Lot[]>{
  return (await db.query<Lot>(
    'SELECT id,source,lot_reference,remaining_quantity,received_quantity,expires_on,unit_cost_paise_snapshot FROM inventory_batches WHERE restaurant_id=$1 AND ingredient_id=$2 ORDER BY expires_on NULLS LAST,id',
    [restaurant,ingredient],
  )).rows;
}
async function stock(){
  const {rows}=await db.query<{current_quantity:number|string}>(
    'SELECT current_quantity FROM inventory WHERE ingredient_id=$1',[ingredient],
  );
  return Number(rows[0].current_quantity);
}
async function totalBatches(){
  return (await batches()).reduce((sum,b)=>sum+Number(b.remaining_quantity),0);
}
async function purchase(action:string,poId:string|null,data:unknown){
  const {rows}=await db.query<{result:{id:string;status:string}}> (
    'SELECT rpc_purchase_order($1,$2,$3,$4,$5,$6::jsonb) AS result',
    [restaurant,user,member,poId,action,JSON.stringify(data)],
  );
  return rows[0].result;
}
async function receiptOrder(){
  const order=await purchase('CREATE',null,{supplierId:supplier,expectedDate:null,notes:'',
    lines:[{ingredientId:ingredient,quantity:10,unitCostPaise:2500}]});
  await purchase('SUBMIT',order.id,{});
  const {rows}=await db.query<{id:string}>(
    'SELECT id FROM purchase_order_lines WHERE purchase_order_id=$1',[order.id],
  );
  return {id:order.id,line:rows[0].id};
}
async function receive(po:string,line:string,requestId:string,qty:number,lot:string,expiresOn:string|null){
  return purchase('RECEIVE',po,{
    requestId,notes:'',items:[{lineId:line,quantity:qty,lotReference:lot,expiresOn}],
  });
}
async function adjust(movement:string,qty:number,reason:string|null=null){
  const fn=reason?'rpc_adjust_inventory_stock_with_reason':'rpc_adjust_inventory_stock';
  const args=reason?
    [restaurant,ingredient,user,member,movement,qty,null,'batch test',null,reason]:
    [restaurant,ingredient,user,member,movement,qty,null,'batch test',null];
  const placeholders=args.map((_,i)=>'$'+(i+1)).join(',');
  return db.query(`SELECT ${fn}(${placeholders}) AS result`,args);
}
async function waste(lotId:string,qty:number,tenant=restaurant){
  return db.query(
    'SELECT rpc_waste_inventory_batch($1,$2,$3,$4,$5,$6,$7,$8)',
    [tenant,ingredient,lotId,user,member,qty,'EXPIRY','Expired ingredients'],
  );
}
async function orderDeduct(){
  return db.query(
    'SELECT internal_deduct_inventory_for_order($1,$2,$3) AS result',
    [restaurant,orderId,user],
  );
}
async function orderRestore(){
  return db.query('SELECT internal_restore_inventory_for_order($1,$2,$3)',
    [restaurant,orderId,user]);
}
async function allocations(orderMovementType:string){
  const {rows}=await db.query<{lot_reference:string|null;quantity_delta:number|string}>(
    `SELECT b.lot_reference,a.quantity_delta FROM stock_batch_allocations a
      JOIN inventory_batches b ON b.id=a.batch_id
      JOIN stock_movements m ON m.id=a.movement_id
      WHERE m.reference_order_id=$1 AND m.movement_type=$2::stock_movement_type
      ORDER BY b.lot_reference`,
    [orderId,orderMovementType],
  );
  return rows.map(x=>({lot:x.lot_reference,delta:Number(x.quantity_delta)}));
}
beforeAll(async()=>{
  await db.exec(`
    CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
    CREATE TYPE stock_movement_type AS ENUM(
      'RESTOCK','ORDER_DEDUCTION','ORDER_CANCEL_RESTORE','ADJUSTMENT','WASTAGE');
    CREATE TABLE restaurants(id uuid PRIMARY KEY,timezone text DEFAULT 'UTC',
      ordering_preferences jsonb DEFAULT '{}'::jsonb);
    CREATE TABLE profiles(id uuid PRIMARY KEY);
    CREATE TABLE restaurant_members(
      id uuid PRIMARY KEY,restaurant_id uuid,user_id uuid,role text,status text);
    CREATE TABLE ingredients(
      id uuid PRIMARY KEY,restaurant_id uuid,name text,unit text,
      cost_per_unit_paise integer,is_active boolean);
    CREATE TABLE inventory(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),restaurant_id uuid,
      ingredient_id uuid,current_quantity numeric(12,3),low_stock_threshold numeric(12,3),
      updated_at timestamptz DEFAULT now());
    CREATE TABLE stock_movements(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),restaurant_id uuid,ingredient_id uuid,
      movement_type stock_movement_type,quantity_delta numeric(12,3),
      balance_after numeric(12,3),notes text,performed_by uuid,
      reference_order_id uuid,idempotency_key text UNIQUE,
      created_at timestamptz DEFAULT now());
    CREATE TABLE staff_audit_logs(restaurant_id uuid,actor_user_id uuid,actor_member_id uuid,
      action text,entity_type text,entity_id text,metadata jsonb,ip_address text);
    CREATE TABLE orders(id uuid PRIMARY KEY,restaurant_id uuid,order_number integer,
      inventory_deducted_at timestamptz,inventory_restored_at timestamptz);
    CREATE TABLE order_items(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),order_id uuid,
      menu_item_id uuid,quantity integer);
    CREATE TABLE recipes(id uuid PRIMARY KEY,restaurant_id uuid,menu_item_id uuid);
    CREATE TABLE recipe_ingredients(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      restaurant_id uuid,recipe_id uuid,ingredient_id uuid,quantity_required numeric(12,3));
    CREATE FUNCTION internal_sync_inventory_alerts(uuid,uuid,numeric,numeric,boolean)
      RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END; $$;
  `);
  await db.exec(await readFile('supabase/migrations/00009_supplier_purchase_orders.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/00015_inventory_wastage_reporting.sql','utf8'));
  await db.query('INSERT INTO restaurants(id) VALUES ($1),($2)',[restaurant,other]);
  await db.query('INSERT INTO profiles VALUES($1)',[user]);
  await db.query("INSERT INTO restaurant_members VALUES ($1,$2,$3,'MANAGER','ACTIVE')",
    [member,restaurant,user]);
  await db.query("INSERT INTO ingredients VALUES ($1,$2,'Rice','kg',2500,true),($3,$4,'Other','kg',1500,true)",
    [ingredient,restaurant,otherIngredient,other]);
  await db.query("INSERT INTO suppliers(id,restaurant_id,name) VALUES($1,$2,'Mill')",[supplier,restaurant]);
  // This is stock that existed before the batch migration. Its dates remain unknown.
  await db.query('INSERT INTO inventory(restaurant_id,ingredient_id,current_quantity,low_stock_threshold) VALUES ($1,$2,8,1),($3,$4,7,1)',
    [restaurant,ingredient,other,otherIngredient]);
  await db.exec(await readFile('supabase/migrations/00023_ingredient_batch_expiry.sql','utf8'));
  const {rows:opening}=await db.query<{
    source:string;received_at:string|null;expires_on:string|null;
    unit_cost_paise_snapshot:number|null;remaining_quantity:number|string
  }>('SELECT source,received_at,expires_on,unit_cost_paise_snapshot,remaining_quantity FROM inventory_batches WHERE restaurant_id=$1 AND ingredient_id=$2',
    [restaurant,ingredient]);
  migratedOpeningBalance={source:opening[0].source,received_at:opening[0].received_at,
    expires_on:opening[0].expires_on,unit_cost_paise_snapshot:opening[0].unit_cost_paise_snapshot,
    remaining:Number(opening[0].remaining_quantity)};
},60000);

beforeEach(async()=>{
  await db.exec(`TRUNCATE inventory_batch_reclassifications,stock_batch_allocations,
    inventory_batches,purchase_receipts,purchase_order_lines,purchase_orders,
    stock_movements,recipe_ingredients,recipes,order_items,orders,inventory
    RESTART IDENTITY CASCADE`);
  await db.query('INSERT INTO inventory(restaurant_id,ingredient_id,current_quantity,low_stock_threshold) VALUES($1,$2,8,1),($3,$4,7,1)',
    [restaurant,ingredient,other,otherIngredient]);
},30000);
afterAll(async()=>{await db.close();});

describe('batch inventory and expiry accounting',()=>{
  it('backfills opening balance without assumed received or expiry dates',async()=>{
    expect(migratedOpeningBalance).toEqual({
      source:'LEGACY',received_at:null,expires_on:null,
      unit_cost_paise_snapshot:null,remaining:8,
    });
    const lots=await batches();
    expect(lots).toHaveLength(1);
    expect(lots[0]).toMatchObject({source:'LEGACY',expires_on:null});
    expect(Number(lots[0].received_quantity)).toBe(8);
    expect(Number(lots[0].remaining_quantity)).toBe(8);
    expect(await totalBatches()).toBe(await stock());
  });

  it('keeps partial PO receipts and retry idempotency linked to their batches',async()=>{
    const po=await receiptOrder();
    expect((await receive(po.id,po.line,request1,4,'A','2035-03-01')).status)
      .toBe('PARTIALLY_RECEIVED');
    expect(await stock()).toBe(12);
    await receive(po.id,po.line,request1,4,'A','2035-03-01');
    expect(await stock()).toBe(12);
    await expect(receive(po.id,po.line,request1,4,'DIFFERENT','2035-03-01'))
      .rejects.toThrow('already used');
    expect((await receive(po.id,po.line,request2,6,'B','2035-02-01')).status)
      .toBe('RECEIVED');
    const lots=(await batches()).filter(x=>x.source==='RECEIPT');
    expect(lots).toHaveLength(2);
    expect(lots.map(x=>Number(x.received_quantity)).sort()).toEqual([4,6]);
    expect(lots.every(x=>x.unit_cost_paise_snapshot===2500)).toBe(true);
    const {rows:links}=await db.query<{count:number}>(`
      SELECT count(*)::int AS count FROM inventory_batches
      WHERE purchase_order_line_id=$1 AND purchase_receipt_id IS NOT NULL`,[po.line]);
    expect(links[0].count).toBe(2);
    expect(await stock()).toBe(18);
    expect(await totalBatches()).toBe(18);
  });

  it('deducts from the earliest valid expiry date before undated legacy stock and restores original lots',async()=>{
    const po=await receiptOrder();
    await receive(po.id,po.line,request1,4,'LATE','2035-03-01');
    await receive(po.id,po.line,request2,6,'EARLY','2035-02-01');
    await db.query('INSERT INTO orders VALUES($1,$2,1,NULL,NULL)',[orderId,restaurant]);
    await db.query('INSERT INTO recipes VALUES($1,$2,$3)',[recipe,restaurant,dish]);
    await db.query('INSERT INTO recipe_ingredients(restaurant_id,recipe_id,ingredient_id,quantity_required) VALUES($1,$2,$3,7)',
      [restaurant,recipe,ingredient]);
    await db.query('INSERT INTO order_items(order_id,menu_item_id,quantity) VALUES($1,$2,1)',
      [orderId,dish]);
    await orderDeduct();
    expect(await allocations('ORDER_DEDUCTION')).toEqual([
      {lot:'EARLY',delta:-6},{lot:'LATE',delta:-1},
    ]);
    expect(await stock()).toBe(11);
    expect(await totalBatches()).toBe(11);
    await orderDeduct();
    expect(await stock()).toBe(11);
    await orderRestore();
    expect(await allocations('ORDER_CANCEL_RESTORE')).toEqual([
      {lot:'EARLY',delta:6},{lot:'LATE',delta:1},
    ]);
    expect(await stock()).toBe(18);
    expect(await totalBatches()).toBe(18);
    await orderRestore();
    expect(await stock()).toBe(18);
  });

  it('never uses expired lots automatically and allows permission-checked targeted wastage',async()=>{
    const po=await receiptOrder();
    await receive(po.id,po.line,request1,4,'EXPIRED','2020-01-01');
    const bad=(await batches()).find(b=>b.lot_reference==='EXPIRED')!;
    await db.query('INSERT INTO orders VALUES($1,$2,1,NULL,NULL)',[orderId,restaurant]);
    await db.query('INSERT INTO recipes VALUES($1,$2,$3)',[recipe,restaurant,dish]);
    await db.query('INSERT INTO recipe_ingredients(restaurant_id,recipe_id,ingredient_id,quantity_required) VALUES($1,$2,$3,9)',
      [restaurant,recipe,ingredient]);
    await db.query('INSERT INTO order_items(order_id,menu_item_id,quantity) VALUES($1,$2,1)',
      [orderId,dish]);
    await expect(orderDeduct()).rejects.toThrow('eligible batch stock');
    expect(await stock()).toBe(12);
    await expect(waste(bad.id,2,other)).rejects.toThrow('permission');
    await waste(bad.id,2);
    expect(Number((await batches()).find(b=>b.id===bad.id)?.remaining_quantity)).toBe(2);
    expect(await stock()).toBe(10);
    expect(await totalBatches()).toBe(10);
    const {rows}=await db.query<{quantity_delta:string|number}>(
      "SELECT quantity_delta FROM stock_movements WHERE movement_type='WASTAGE'");
    expect(Number(rows[0].quantity_delta)).toBe(-2);
  });

  it('reconciles manual restock, adjustments and generic wastage with lot allocations',async()=>{
    await adjust('RESTOCK',3);
    expect(await stock()).toBe(11);
    expect((await batches()).some(b=>b.source==='MANUAL')).toBe(true);
    await adjust('ADJUSTMENT',-2);
    await adjust('WASTAGE',1,'SPOILAGE');
    expect(await stock()).toBe(8);
    expect(await totalBatches()).toBe(8);
    await expect(adjust('ADJUSTMENT',-50)).rejects.toThrow('exceeds available stock');
    expect(await stock()).toBe(8);
  });

  it('safely reclassifies legacy stock without changing on-hand amount',async()=>{
    const args=[restaurant,ingredient,user,member,reclassId,3,'KNOWN',
      '2026-12-01T10:00:00Z','2035-08-01',2400];
    const call=async(values:unknown[])=>
      (await db.query<{result:Lot}>(`SELECT rpc_assign_legacy_inventory_batch(
        $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::numeric,
        $7::text,$8::timestamptz,$9::date,$10::integer) AS result`,values)).rows[0].result;
    const b=await call(args);
    expect(b.lot_reference).toBe('KNOWN');
    expect((await call(args)).id).toBe(b.id);
    await expect(call([...args.slice(0,5),4,...args.slice(6)])).rejects.toThrow('different');
    expect(await stock()).toBe(8);
    expect(await totalBatches()).toBe(8);
    const {rows:ledger}=await db.query<{delta:number}>(`
      SELECT coalesce(sum(quantity_delta),-1)::numeric AS delta FROM stock_batch_allocations
      WHERE movement_id=(SELECT id FROM stock_movements WHERE idempotency_key=$1)`,
      ['batch_reclassify:'+restaurant+':'+reclassId]);
    expect(Number(ledger[0].delta)).toBe(0);
  });

  it('fails closed on direct cross-tenant inventory mutation and invalid receipt metadata',async()=>{
    const po=await receiptOrder();
    const {rows}=await db.query<{id:string}>(
      'SELECT id FROM inventory_batches WHERE restaurant_id=$1',[other]);
    expect(rows).toHaveLength(1);
    await expect(db.query(
      'SELECT rpc_waste_inventory_batch($1,$2,$3,$4,$5,$6,$7,$8)',
      [restaurant,otherIngredient,rows[0].id,user,member,1,'EXPIRY','wrong ingredient'],
    )).rejects.toThrow('Selected batch');
    expect(orderActionSchema.safeParse({
      action:'RECEIVE',requestId:request1,notes:'',items:[
        {lineId:po.line,quantity:2,lotReference:'x'.repeat(121),expiresOn:null},
      ],
    }).success).toBe(false);
    expect(await stock()).toBe(8);
    expect(await totalBatches()).toBe(8);
  });
});
