import { describe,expect,it } from 'vitest';
import { canAdvanceStationTicket,routedStationIds,stationRollup } from '../../src/services/stations/logic';

describe('station routing and lifecycle',()=>{
  const stations=[{id:'hot',displayOrder:1},{id:'cold',displayOrder:2},{id:'drinks',displayOrder:3}];
  it('fans out one dish to multiple mapped stations without duplicates',()=>{
    expect(routedStationIds(stations,['hot','drinks','hot'])).toEqual(['hot','drinks']);
  });
  it('routes unassigned dishes and disabled stations to the first active station',()=>{
    expect(routedStationIds(stations,['archived'])).toEqual(['hot']);
    expect(routedStationIds([],['hot'])).toEqual([]);
    expect(routedStationIds([{id:'cold',displayOrder:2,isDefault:true},...stations],[])).toEqual(['cold']);
  });
  it('requires every live station to be ready before the customer order is ready',()=>{
    expect(stationRollup(['READY','PREPARING'])).toBe('PREPARING');
    expect(stationRollup(['READY','ACCEPTED'])).toBe('PREPARING');
    expect(stationRollup(['READY','READY'])).toBe('READY');
    expect(stationRollup(['PLACED','CANCELLED'])).toBe('PLACED');
    expect(stationRollup(['READY','CANCELLED'])).toBe('READY');
  });
  it('rejects duplicate and out-of-order realtime transitions',()=>{
    expect(canAdvanceStationTicket('PLACED','ACCEPTED')).toBe(true);
    expect(canAdvanceStationTicket('ACCEPTED','PREPARING')).toBe(true);
    expect(canAdvanceStationTicket('PREPARING','READY')).toBe(true);
    expect(canAdvanceStationTicket('READY','READY')).toBe(false);
    expect(canAdvanceStationTicket('PLACED','READY')).toBe(false);
    expect(canAdvanceStationTicket('CANCELLED','ACCEPTED')).toBe(false);
  });
});
