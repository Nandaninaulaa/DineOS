import { describe,expect,it } from 'vitest';
import {
  estimateWaitRange, sortWaitlist, waitingMinutes, MIN_RELIABLE_SAMPLES,
} from '../../src/services/reservations/waitlist-logic';
import { restaurantLocalInput, restaurantDate } from '../../src/services/reservations/logic';

const tables=[
  { id:'small', capacity:2, isActive:true },
  { id:'large', capacity:6, isActive:true },
  { id:'inactive', capacity:8, isActive:false },
];
const samples=Array.from({length:12}, (_,i)=>({
  tableId:i%2===0?'small':'large',
  durationMinutes:60+i*4,
}));
describe('waitlist ordering and advisory estimates',()=>{
  it('orders by arrival then creation timestamp and stable ID without mutating source',()=>{
    const rows=[
      {id:'c',partySize:2,startsAt:'2026-01-01T10:00:00Z',createdAt:'2026-01-01T10:03:00Z'},
      {id:'z',partySize:2,startsAt:'2026-01-01T09:00:00Z',createdAt:'2026-01-01T09:01:00Z'},
      {id:'b',partySize:3,startsAt:'2026-01-01T10:00:00Z',createdAt:'2026-01-01T10:02:00Z'},
      {id:'a',partySize:3,startsAt:'2026-01-01T10:00:00Z',createdAt:'2026-01-01T10:02:00Z'},
    ];
    expect(sortWaitlist(rows).map(x=>x.id)).toEqual(['z','a','b','c']);
    expect(rows[0].id).toBe('c');
  });
  it('does not invent an estimate when there are fewer than eight reliable samples',()=>{
    expect(estimateWaitRange({position:1,partySize:2,tables,
      occupiedTableIds:new Set(),historicalSessions:samples.slice(0,7)}))
      .toEqual({status:'INSUFFICIENT_HISTORY',sampleSize:7});
    expect(MIN_RELIABLE_SAMPLES).toBe(8);
    expect(estimateWaitRange({position:1,partySize:2,tables,
      occupiedTableIds:new Set(),historicalSessions:[]}))
      .toEqual({status:'INSUFFICIENT_HISTORY',sampleSize:0});
  });
  it('rejects unreliable outliers and other table capacity histories',()=>{
    const sessions=[
      ...Array.from({length:7},()=>({tableId:'large',durationMinutes:65})),
      {tableId:'large',durationMinutes:600},
      ...Array.from({length:10},()=>({tableId:'small',durationMinutes:40})),
    ];
    expect(estimateWaitRange({position:2,partySize:5,tables,occupiedTableIds:new Set(),
      historicalSessions:sessions})).toEqual({status:'INSUFFICIENT_HISTORY',sampleSize:7});
    expect(estimateWaitRange({position:2,partySize:7,tables,occupiedTableIds:new Set(),
      historicalSessions:samples})).toEqual({status:'NO_COMPATIBLE_TABLE',sampleSize:0});
  });
  it('produces a broad range that grows with the queue and occupied tables',()=>{
    const base={partySize:2,tables,historicalSessions:samples};
    const first=estimateWaitRange({...base,position:1,occupiedTableIds:new Set<string>()});
    const deep=estimateWaitRange({...base,position:5,occupiedTableIds:new Set(['small','large'])});
    expect(first.status).toBe('ESTIMATED');
    expect(deep.status).toBe('ESTIMATED');
    if(first.status==='ESTIMATED'&&deep.status==='ESTIMATED'){
      expect(first.minMinutes).toBe(0);
      expect(first.maxMinutes).toBeGreaterThan(0);
      expect(deep.minMinutes).toBeGreaterThan(first.minMinutes);
      expect(deep.maxMinutes).toBeGreaterThan(first.maxMinutes);
      expect(deep.maxMinutes).toBeGreaterThan(deep.minMinutes);
      expect(deep.sampleSize).toBe(12);
      expect(deep.minMinutes%5).toBe(0);
      expect(deep.maxMinutes%5).toBe(0);
    }
  });
  it('calculates elapsed wait in absolute minutes across DST transitions',()=>{
    expect(waitingMinutes('2035-03-11T06:30:00Z',new Date('2035-03-11T08:00:00Z').getTime())).toBe(90);
    expect(waitingMinutes('2035-03-11T08:00:00Z',new Date('2035-03-11T06:30:00Z').getTime())).toBe(0);
    expect(restaurantLocalInput('2035-03-11T07:30:00Z','America/New_York')).toBe('2035-03-11T03:30');
    expect(restaurantDate('2035-06-01T20:00:00Z','Asia/Kolkata')).toBe('2035-06-02');
  });
});
