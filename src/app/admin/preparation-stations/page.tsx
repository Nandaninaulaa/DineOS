'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

type Station = {id:string;name:string;displayOrder:number;isActive:boolean;isDefault:boolean};
type Configuration = {
  stations:Station[];
  menuItems:Array<{id:string;name:string}>;
  kitchenMembers:Array<{id:string;user_id:string;role:string}>;
  menuMappings:Array<{menuItemId:string;stationId:string}>;
  staffMappings:Array<{memberId:string;stationId:string}>;
};

export default function PreparationStationsPage() {
  const [config,setConfig]=useState<Configuration|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [newName,setNewName]=useState('');
  const [edits,setEdits]=useState<Record<string,{name:string;displayOrder:number;isActive:boolean}>>({});

  const refresh=useCallback(async()=>{
    const response=await fetch('/api/admin/preparation-stations',{cache:'no-store'});
    const json=await response.json();
    if(!response.ok)throw new Error(json.error ?? 'Unable to load preparation stations.');
    const next=json as Configuration;
    setConfig(next);
    setEdits(Object.fromEntries(next.stations.map(s=>[s.id,{
      name:s.name,displayOrder:s.displayOrder,isActive:s.isActive,
    }])));
  },[]);
  useEffect(()=>{
    const timer=setTimeout(()=>{void refresh().catch(e=>setError(String(e)));},0);
    return ()=>clearTimeout(timer);
  },[refresh]);

  async function send(url:string,method:'POST'|'PATCH'|'PUT',payload:unknown){
    setBusy(true);setError('');
    try {
      const response=await fetch(url,{
        method,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),
      });
      const json=await response.json();
      if(!response.ok)throw new Error(json.error ?? 'Unable to update station configuration.');
      await refresh();
    }catch(e){setError(e instanceof Error?e.message:'Request failed.');}
    finally{setBusy(false);}
  }
  const idsFor=(type:'menu'|'staff',id:string)=>{
    const mappings=type==='menu'?config?.menuMappings??[]:config?.staffMappings??[];
    return mappings.filter(m=>type==='menu'
      ? (m as {menuItemId:string}).menuItemId===id
      : (m as {memberId:string}).memberId===id
    ).map(m=>m.stationId);
  };
  function toggle(type:'menu'|'staff',id:string,stationId:string,checked:boolean){
    const previous=idsFor(type,id);
    const stationIds=checked ? [...previous,stationId] : previous.filter(x=>x!==stationId);
    void send('/api/admin/preparation-stations/assignments','PUT',type==='menu'
      ? {type,menuItemId:id,stationIds}:{type,memberId:id,stationIds});
  }

  return (
    <main className="space-y-6 p-5">
      <div className="space-y-1">
        <Link href="/admin/menu" className="text-sm font-medium text-orange-700 hover:underline">← Menu management</Link>
        <h1 className="text-2xl font-semibold text-[#171717]">Kitchen preparation stations</h1>
        <p className="text-sm text-[#525252]">Assign dishes to one or more stations and grant kitchen staff access. Existing orders stay on their original tickets.</p>
      </div>
      {error&&<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {!config?<p>Loading preparation stations…</p>:(
        <>
          <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
            <h2 className="text-lg font-semibold">Stations</h2>
            <form className="flex flex-wrap gap-3" onSubmit={event=>{
              event.preventDefault();
              if(newName.trim()){void send('/api/admin/preparation-stations','POST',{name:newName})
                .then(()=>setNewName(''));}
            }}>
              <input aria-label="New station name" required maxLength={80} placeholder="e.g. Hot kitchen"
                className="rounded border border-gray-300 p-2" value={newName}
                onChange={e=>setNewName(e.target.value)}/>
              <button disabled={busy} type="submit" className="rounded bg-orange-700 px-4 py-2 font-medium text-white disabled:opacity-50">Add station</button>
            </form>
            <p className="text-xs text-gray-600">Unassigned dishes route to the first active station by display order. With no active stations, the original kitchen queue remains unchanged.</p>
            {config.stations.map(station=>{
              const draft=edits[station.id]??{name:station.name,displayOrder:station.displayOrder,isActive:station.isActive};
              return <div key={station.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 p-3">
                <label className="text-xs text-gray-600">Station name
                  <input className="ml-2 rounded border p-2 text-sm text-gray-900" maxLength={80}
                    aria-label={`Station ${station.name} name`} value={draft.name}
                    onChange={event=>setEdits(old=>({...old,[station.id]:{...draft,name:event.target.value}}))}/>
                </label>
                <label className="text-xs text-gray-600">Order
                  <input className="ml-2 w-20 rounded border p-2 text-sm text-gray-900"
                    aria-label={`Station ${station.name} order`} type="number" min={0} max={10000}
                    value={draft.displayOrder} onChange={event=>setEdits(old=>({...old,[station.id]:{...draft,displayOrder:Number(event.target.value)}}))}/>
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={draft.isActive}
                    onChange={event=>setEdits(old=>({...old,[station.id]:{...draft,isActive:event.target.checked}}))}/>
                  Active
                </label>
                <button disabled={busy} type="button"
                  onClick={()=>void send(`/api/admin/preparation-stations/${station.id}`,'PATCH',draft)}
                  className="rounded bg-[#171717] px-3 py-2 text-sm font-medium text-white disabled:opacity-50">
                  Save
                </button>
              </div>;
            })}
          </section>

          <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
            <h2 className="text-lg font-semibold">Menu item routing</h2>
            <p className="text-sm text-gray-600">Select multiple stations when a dish needs separate preparation work. Station changes apply only to new order items.</p>
            {config.menuItems.map(item=>(
              <div key={item.id} className="flex flex-wrap items-center gap-3 border-b border-gray-100 py-3">
                <span className="min-w-44 text-sm font-medium">{item.name}</span>
                {config.stations.filter(st=>st.isActive).map(st=>(
                  <label key={st.id} className="flex items-center gap-1.5 text-sm">
                    <input disabled={busy} type="checkbox" checked={idsFor('menu',item.id).includes(st.id)}
                      onChange={event=>toggle('menu',item.id,st.id,event.target.checked)}/>
                    {st.name}
                  </label>
                ))}
              </div>
            ))}
          </section>

          <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
            <h2 className="text-lg font-semibold">Kitchen staff permissions</h2>
            <p className="text-sm text-gray-600">Kitchen members need explicit station assignments; owners and managers can manage all stations.</p>
            {config.kitchenMembers.map(member=>(
              <div key={member.id} className="flex flex-wrap items-center gap-3 border-b border-gray-100 py-3">
                <span title={member.user_id} className="min-w-44 text-sm font-medium">Kitchen member {member.id.slice(0,8)}</span>
                {config.stations.map(st=>(
                  <label key={st.id} className="flex items-center gap-1.5 text-sm">
                    <input disabled={busy} type="checkbox" checked={idsFor('staff',member.id).includes(st.id)}
                      onChange={event=>toggle('staff',member.id,st.id,event.target.checked)}/>
                    {st.name}
                  </label>
                ))}
              </div>
            ))}
          </section>
        </>
      )}
    </main>
  );
}
