import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { setupSchema, seed, type Fixtures } from '../sql/setup';
import {
  assertDisposablePinTestDatabaseUrl, assertPinTestResetAllowed,
} from './pin-test-database-guard';

// Use only an explicitly disposable, local/CI PostgreSQL instance. Never read DATABASE_URL.
// A dedicated throwaway database avoids interfering with the PIN suite's schema resets.
const sourceUrl=process.env.PIN_TEST_DATABASE_URL;
const databaseName='dineos_batches_'+randomUUID().replaceAll('-','');
let admin:Client;let first:Client;let second:Client;let observer:Client;let fx:Fixtures;

async function connect(uri:string){
  const client=new Client({connectionString:uri,connectionTimeoutMillis:3000});
  await client.connect();
  return client;
}
async function dbPid(client:Client):Promise<number>{
  const {rows}=await client.query<{pid:number}>('SELECT pg_backend_pid() AS pid');
  return rows[0].pid;
}
async function waitForLock(holderPid:number,waiterPid:number,settled:()=>boolean){
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){
    const {rows}=await observer.query<{blocked:boolean}>(
      'SELECT $1::integer=ANY(pg_blocking_pids($2::integer)) AS blocked',
      [holderPid,waiterPid]);
    if(rows[0]?.blocked)return;
    if(settled())break;
    await new Promise<void>(resolve=>setImmediate(resolve));
  }
  throw new Error('Concurrent batch mutation did not wait on the expected PostgreSQL lock.');
}
async function createIngredient(quantity:number){
  const {rows}=await observer.query<{result:{id:string}}>(
    'SELECT rpc_create_ingredient($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result',
    [fx.restaurantId,fx.userId,fx.memberId,'Batch Concurrency '+randomUUID(),
      null,'kg',2500,null,quantity,1,null]);
  return rows[0].result.id;
}
async function getLot(ingredientId:string){
  const {rows}=await observer.query<{id:string}>(
    "SELECT id FROM inventory_batches WHERE restaurant_id=$1 AND ingredient_id=$2 AND source='LEGACY'",
    [fx.restaurantId,ingredientId]);
  return rows[0].id;
}
async function waste(client:Client,ingredientId:string,lotId:string,quantity:number){
  return client.query('SELECT rpc_waste_inventory_batch($1,$2,$3,$4,$5,$6,$7,$8)',
    [fx.restaurantId,ingredientId,lotId,fx.userId,fx.memberId,quantity,'SPOILAGE','Race test']);
}
async function purchase(client:Client,poId:string|null,action:string,data:unknown){
  const {rows}=await client.query<{result:{id:string;status:string}>}>(
    'SELECT rpc_purchase_order($1,$2,$3,$4,$5,$6::jsonb) AS result',
    [fx.restaurantId,fx.userId,fx.memberId,poId,action,JSON.stringify(data)]);
  return rows[0].result;
}

describe.skipIf(!sourceUrl)('inventory batch transaction races on real PostgreSQL',()=>{
  beforeAll(async()=>{
    const target=assertDisposablePinTestDatabaseUrl(sourceUrl!);
    assertPinTestResetAllowed();
    admin=await connect(target.connectionString);
    const {rows}=await admin.query<{name:string}>('SELECT current_database() AS name');
    expect(rows[0].name).toBe('dineos_pin_test');
    await admin.query(`CREATE DATABASE ${databaseName}`);
    const testUrl=new URL(target.connectionString);testUrl.pathname='/'+databaseName;
    [first,second,observer]=await Promise.all([0,1,2].map(()=>connect(testUrl.href)));
    await setupSchema({
      query:(sql,params)=>observer.query(sql,params),
      exec:(sql)=>observer.query(sql),
    });
    await observer.query(await readFile('supabase/migrations/00009_supplier_purchase_orders.sql','utf8'));
    await observer.query(await readFile('supabase/migrations/00015_inventory_wastage_reporting.sql','utf8'));
    await observer.query(await readFile('supabase/migrations/00023_ingredient_batch_expiry.sql','utf8'));
    fx=await seed({
      query:(sql,params)=>observer.query(sql,params),
      exec:(sql)=>observer.query(sql),
    });
  },60000);
  afterAll(async()=>{
    await Promise.all([first,second,observer].filter(Boolean).map(c=>c.end()));
    if(admin){
      await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`).catch(()=>undefined);
      await admin.end();
    }
  });
  it('serializes two concurrent wastage requests against one remaining lot',async()=>{
    const ingredientId=await createIngredient(1);
    const lotId=await getLot(ingredientId);
    const holderPid=await dbPid(first),waiterPid=await dbPid(second);
    await first.query('BEGIN');
    await waste(first,ingredientId,lotId,1);
    let settled=false;
    const pending=waste(second,ingredientId,lotId,1).finally(()=>{settled=true;});
    pending.catch(()=>undefined);
    try{
      await waitForLock(holderPid,waiterPid,()=>settled);
      await first.query('COMMIT');
      await expect(pending).rejects.toThrow(/available stock|insufficient/i);
    }finally{
      await first.query('ROLLBACK').catch(()=>undefined);
    }
    const {rows:lots}=await observer.query<{remaining_quantity:string}>(
      'SELECT remaining_quantity FROM inventory_batches WHERE id=$1',[lotId]);
    expect(Number(lots[0].remaining_quantity)).toBe(0);
    const {rows:moves}=await observer.query<{count:number}>(
      "SELECT count(*)::integer AS count FROM stock_movements WHERE ingredient_id=$1 AND movement_type='WASTAGE'",
      [ingredientId]);
    expect(moves[0].count).toBe(1);
  });
  it('idempotently applies a concurrently retried purchase-order receipt once',async()=>{
    const ingredientId=await createIngredient(1);
    const {rows:supplierRows}=await observer.query<{id:string}>(
      'INSERT INTO suppliers(restaurant_id,name) VALUES($1,$2) RETURNING id',
      [fx.restaurantId,'Lot Vendor '+randomUUID()]);
    const po=await purchase(observer,null,'CREATE',{
      supplierId:supplierRows[0].id,expectedDate:null,notes:'',
      lines:[{ingredientId,quantity:4,unitCostPaise:2500}],
    });
    await purchase(observer,po.id,'SUBMIT',{});
    const {rows:lines}=await observer.query<{id:string}>(
      'SELECT id FROM purchase_order_lines WHERE purchase_order_id=$1',[po.id]);
    const payload={requestId:randomUUID(),notes:'',items:[{
      lineId:lines[0].id,quantity:4,lotReference:'DUP-1',expiresOn:'2035-06-01',
    }]};
    const holderPid=await dbPid(first),waiterPid=await dbPid(second);
    await first.query('BEGIN');
    expect((await purchase(first,po.id,'RECEIVE',payload)).status).toBe('RECEIVED');
    let settled=false;
    const pending=purchase(second,po.id,'RECEIVE',payload).finally(()=>{settled=true;});
    pending.catch(()=>undefined);
    try{
      await waitForLock(holderPid,waiterPid,()=>settled);
      await first.query('COMMIT');
      expect((await pending).status).toBe('RECEIVED');
    }finally{
      await first.query('ROLLBACK').catch(()=>undefined);
    }
    const {rows:lots}=await observer.query<{count:number;quantity:string}>(
      `SELECT count(*)::integer AS count,sum(received_quantity)::text AS quantity
        FROM inventory_batches WHERE ingredient_id=$1 AND source='RECEIPT'`,
      [ingredientId]);
    expect(lots[0].count).toBe(1);
    expect(Number(lots[0].quantity)).toBe(4);
    const {rows:balances}=await observer.query<{current_quantity:string}>(
      'SELECT current_quantity FROM inventory WHERE ingredient_id=$1',[ingredientId]);
    expect(Number(balances[0].current_quantity)).toBe(5);
  });
});
