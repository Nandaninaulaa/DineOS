'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button, Card, Input, Select } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';

type Batch = {
  id:string;lot_reference:string|null;received_at:string|null;expires_on:string|null;
  receivedQuantity:number;remainingQuantity:number;unit_cost_paise_snapshot:number|null;
  source:'LEGACY'|'MANUAL'|'RECEIPT'; status:string; purchase_receipt_id:string|null;
};
type Group={
  ingredientId:string;ingredientName:string;unit:string;isActive:boolean;
  totalOnHand:number;expiredQuantity:number;soonQuantity:number;
  legacyQuantity:number;usableQuantity:number;batches:Batch[];
};
type Report={ today:string;deadline:string;warningDays:number;groups:Group[] };
type Assignment={
  ingredientId:string;quantity:string;lotReference:string;receivedAt:string;
  expiresOn:string;unitCostRupees:string;requestId:string;
};
type Waste={ingredientId:string;batchId:string;quantity:string;reason:string;notes:string;max:number};

function label(status:string){
  return ({
    EXPIRED:'Expired',SOON:'Expiring soon',FRESH:'Within date',
    UNDATED:'No expiry recorded',DEPLETED:'Fully consumed',
  } as Record<string,string>)[status]||status;
}
function tone(status:string){
  if(status==='EXPIRED')return 'text-red-700 bg-red-50';
  if(status==='SOON')return 'text-amber-800 bg-amber-50';
  return 'text-neutral-700 bg-neutral-100';
}
function asLocalInput(){
  const now=new Date();
  return new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
export function BatchExpiryWorkspace(){
  const {toast}=useToast();
  const [data,setData]=useState<Report|null>(null);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [days,setDays]=useState('7');
  const [assign,setAssign]=useState<Assignment|null>(null);
  const [waste,setWaste]=useState<Waste|null>(null);
  const load=useCallback(async()=>{
    try{
      const res=await fetch('/api/admin/inventory/batches',{cache:'no-store'});
      const json=await res.json();
      if(!res.ok)throw new Error(json.error||'Could not load stock batches.');
      setData(json);setDays(String(json.warningDays));setError('');
    }catch(err){setError(err instanceof Error?err.message:'Unable to load batches.');}
    finally{setLoading(false);}
  },[]);
  useEffect(()=>{const timer=setTimeout(()=>void load(),0);return()=>clearTimeout(timer);},[load]);

  async function send(method:'PATCH'|'POST',body:unknown){
    setBusy(true);
    try{
      const res=await fetch('/api/admin/inventory/batches',{
        method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
      });
      const json=await res.json();
      if(!res.ok)throw new Error(json.error||'Batch update failed.');
      setAssign(null);setWaste(null);
      toast({title:'Batch inventory updated',kind:'success'});
      await load();
    }catch(err){
      toast({title:err instanceof Error?err.message:'Batch update failed.',kind:'error'});
    }finally{setBusy(false);}
  }
  function submitAssignment(event:FormEvent){
    event.preventDefault();if(!assign)return;
    const received=new Date(assign.receivedAt);
    if(Number.isNaN(received.getTime())){
      toast({title:'Enter a valid received date.',kind:'error'});return;
    }
    void send('POST',{
      action:'ASSIGN_LEGACY',requestId:assign.requestId,ingredientId:assign.ingredientId,
      quantity:Number(assign.quantity),lotReference:assign.lotReference||null,
      receivedAt:received.toISOString(),expiresOn:assign.expiresOn||null,
      unitCostPaise:Math.round(Number(assign.unitCostRupees)*100),
    });
  }
  function submitWaste(event:FormEvent){
    event.preventDefault();if(!waste)return;
    void send('POST',{
      action:'WASTE',ingredientId:waste.ingredientId,batchId:waste.batchId,
      quantity:Number(waste.quantity),reason:waste.reason,notes:waste.notes,
    });
  }
  const expired=data?.groups.reduce((sum,g)=>sum+g.batches.filter(b=>b.status==='EXPIRED').length,0)||0;
  const expiring=data?.groups.reduce((sum,g)=>sum+g.batches.filter(b=>b.status==='SOON').length,0)||0;
  const legacy=data?.groups.reduce((sum,g)=>sum+g.batches.filter(b=>b.source==='LEGACY'&&b.remainingQuantity>0).length,0)||0;
  return <div className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold text-neutral-900">Ingredient batches &amp; expiries</h1>
        <p className="mt-1 text-sm text-neutral-600">FEFO order deductions · date-stamped lots first, then undated and legacy stock.</p>
      </div>
      <a href="/admin/inventory" className="rounded-lg border px-3 py-2 text-sm">Back to inventory</a>
    </div>
    {error&&<p role="alert" className="text-sm text-red-700">{error}
      <Button variant="outline" size="sm" onClick={()=>void load()}>Retry</Button></p>}
    {loading&&<p>Loading inventory batches…</p>}
    {data&&<>
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          ['Expired lots',expired,'text-red-800'],
          ['Lots expiring within window',expiring,'text-amber-800'],
          ['Legacy-stock lots',legacy,'text-neutral-900'],
        ].map(([title,qty,klass])=><Card className="p-4" key={String(title)}>
          <p className="text-xs text-neutral-600">{title}</p>
          <p className={`mt-2 text-2xl font-semibold ${klass}`}>{Number(qty)}</p>
          <p className="mt-1 text-xs text-neutral-500">Lot count; quantities and units are reported per ingredient below.</p>
        </Card>)}
      </div>
      <Card className="flex flex-wrap items-end justify-between gap-4 p-4">
        <div className="space-y-1">
          <h2 className="font-semibold">Expiry warning window</h2>
          <p className="text-sm text-neutral-600">An expiry date is valid through the end of its local calendar day.</p>
        </div>
        <div className="flex items-end gap-2">
          <Input label="Days ahead" type="number" min="1" max="365" value={days}
            onChange={e=>setDays(e.target.value)}/>
          <Button loading={busy} disabled={Number(days)===data.warningDays}
            onClick={()=>void send('PATCH',{warningDays:Number(days)})}>Save window</Button>
        </div>
      </Card>
      {data.groups.length===0&&<Card className="p-5">No ingredients found.</Card>}
      {data.groups.map(group=><Card key={group.ingredientId} className="overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b bg-neutral-50 p-4">
          <div><h2 className="text-base font-semibold">{group.ingredientName} ({group.unit})</h2>
            <p className="text-xs text-neutral-600">Total on hand {group.totalOnHand.toFixed(3)} ·
              Usable {group.usableQuantity.toFixed(3)} ·
              Expired {group.expiredQuantity.toFixed(3)} · Soon {group.soonQuantity.toFixed(3)}</p>
          </div>
          {group.legacyQuantity>0&&<Button size="sm" variant="outline"
            onClick={()=>setAssign({
              ingredientId:group.ingredientId,quantity:'',
              lotReference:'',receivedAt:asLocalInput(),expiresOn:'',
              unitCostRupees:'',requestId:crypto.randomUUID(),
            })}>Assign legacy quantity</Button>}
        </div>
        {group.batches.length===0?<p className="p-4 text-sm text-neutral-600">No stock batches yet.</p>:
          <div className="overflow-x-auto"><table className="w-full min-w-[800px] text-left text-xs">
            <thead><tr className="border-b text-neutral-600">
              <th className="px-4 py-3">Lot / source</th><th className="px-4 py-3">Received</th>
              <th className="px-4 py-3">Expiry</th><th className="px-4 py-3">Original</th>
              <th className="px-4 py-3">Remaining</th><th className="px-4 py-3">Unit cost</th>
              <th className="px-4 py-3">Status / action</th>
            </tr></thead>
            <tbody>{group.batches.map(b=><tr id={'batch-'+b.id} key={b.id} className="border-b last:border-0">
              <td className="px-4 py-3"><p className="font-medium">{b.lot_reference||'(no lot reference)'}</p>
                <p className="text-neutral-500">{b.source}{b.purchase_receipt_id?' · PO receipt':''}</p></td>
              <td className="px-4 py-3">{b.received_at?new Date(b.received_at).toLocaleDateString():'Unknown (legacy)'}</td>
              <td className="px-4 py-3">{b.expires_on||'No expiry on file'}</td>
              <td className="px-4 py-3 tabular-nums">{b.receivedQuantity.toFixed(3)}</td>
              <td className="px-4 py-3 tabular-nums">{b.remainingQuantity.toFixed(3)}</td>
              <td className="px-4 py-3">{b.unit_cost_paise_snapshot===null?'Unknown':`₹${(b.unit_cost_paise_snapshot/100).toFixed(2)}`}</td>
              <td className="px-4 py-3"><span className={`rounded px-2 py-1 ${tone(b.status)}`}>{label(b.status)}</span>
                {b.remainingQuantity>0&&<Button size="sm" variant="outline" className="ml-2"
                  onClick={()=>setWaste({ingredientId:group.ingredientId,batchId:b.id,
                    quantity:String(b.remainingQuantity),reason:b.status==='EXPIRED'?'EXPIRY':'SPOILAGE',
                    notes:'',max:b.remainingQuantity})}>Record wastage</Button>}
              </td>
            </tr>)}</tbody>
          </table></div>}
      </Card>)}
      {assign&&<Card className="space-y-3 p-4">
        <h2 className="font-semibold">Assign known details to existing legacy stock</h2>
        <p className="text-xs text-neutral-600">This reclassifies opening stock without changing on-hand quantity or inventing historical dates.</p>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={submitAssignment}>
          <Input label="Quantity" type="number" min="0.001" step="0.001" required
            value={assign.quantity} onChange={e=>setAssign({...assign,quantity:e.target.value})}/>
          <Input label="Lot reference" maxLength={120} value={assign.lotReference}
            onChange={e=>setAssign({...assign,lotReference:e.target.value})}/>
          <Input label="Known received date and time" type="datetime-local" required
            value={assign.receivedAt} onChange={e=>setAssign({...assign,receivedAt:e.target.value})}/>
          <Input label="Expiry date (optional)" type="date" value={assign.expiresOn}
            onChange={e=>setAssign({...assign,expiresOn:e.target.value})}/>
          <Input label="Known unit cost (INR)" type="number" step="0.01" min="0" required
            value={assign.unitCostRupees} onChange={e=>setAssign({...assign,unitCostRupees:e.target.value})}/>
          <div className="flex items-end gap-2">
            <Button type="submit" loading={busy}>Assign batch</Button>
            <Button type="button" variant="outline" onClick={()=>setAssign(null)}>Cancel</Button>
          </div>
        </form>
      </Card>}
      {waste&&<Card className="space-y-3 p-4">
        <h2 className="font-semibold">Record wastage for selected batch</h2>
        <p className="text-sm text-neutral-600">Maximum available: {waste.max.toFixed(3)}. This permanently deducts from this exact batch.</p>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={submitWaste}>
          <Input label="Quantity" type="number" min="0.001" max={waste.max} step="0.001" required
            value={waste.quantity} onChange={e=>setWaste({...waste,quantity:e.target.value})}/>
          <Select label="Wastage reason" value={waste.reason}
            onChange={e=>setWaste({...waste,reason:e.target.value})}>
            {['EXPIRY','SPOILAGE','DAMAGE','PREPARATION_ERROR','OTHER'].map(k=>
              <option key={k} value={k}>{k.replaceAll('_',' ')}</option>)}
          </Select>
          <Input label="Notes" maxLength={1000} value={waste.notes}
            onChange={e=>setWaste({...waste,notes:e.target.value})}/>
          <div className="flex items-end gap-2">
            <Button type="submit" variant="danger" loading={busy}>Record wastage</Button>
            <Button type="button" variant="outline" onClick={()=>setWaste(null)}>Cancel</Button>
          </div>
        </form>
      </Card>}
    </>}
  </div>;
}
