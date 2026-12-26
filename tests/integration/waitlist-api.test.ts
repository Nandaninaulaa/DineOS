import { beforeEach,describe,expect,it,vi } from 'vitest';

const mocks=vi.hoisted(()=>({
  requireRestaurantAccess:vi.fn(),
  listWaitlistGuidance:vi.fn(),
  changeBooking:vi.fn(),
}));
vi.mock('next/server',()=>({
  NextResponse:{json:(body:unknown,init?:{status?:number;headers?:Record<string,string>})=>
    new Response(JSON.stringify(body),{status:init?.status??200,headers:{'Content-Type':'application/json',...init?.headers}})},
}));
vi.mock('@/lib/auth/session',()=>{
  class AuthError extends Error {
    statusCode:number;
    constructor(message:string,status=401){super(message);this.statusCode=status;}
  }
  return {AuthError,requireRestaurantAccess:mocks.requireRestaurantAccess};
});
vi.mock('@/services/reservations',()=>({
  listWaitlistGuidance:mocks.listWaitlistGuidance,
  changeBooking:mocks.changeBooking,
}));
import {GET as getWaitlist} from '@/app/api/staff/waitlist/route';
import {POST as bookingAction} from '@/app/api/staff/bookings/[bookingId]/route';
import {PERMISSIONS} from '@/lib/permissions/rbac';
import {AuthError} from '@/lib/auth/session';

const id='11111111-1111-4111-8111-111111111111';
const actor={restaurantId:'own-tenant',role:'WAITER',memberId:'member-1'};
const request=(url:string,body?:unknown)=>new Request(url,body===undefined?undefined:{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
});

beforeEach(()=>{
  vi.clearAllMocks();
  vi.spyOn(console,'error').mockImplementation(()=>undefined);
});

describe('staff-only waitlist guidance',()=>{
  it('uses authenticated tenant, never untrusted query parameters, with private cache policy',async()=>{
    mocks.requireRestaurantAccess.mockResolvedValue(actor);
    mocks.listWaitlistGuidance.mockResolvedValue({
      timezone:'Asia/Kolkata',queue:[{id,position:1}],guidance:'Advisory',
    });
    const res=await getWaitlist();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(mocks.requireRestaurantAccess).toHaveBeenCalledWith(
      ['OWNER','MANAGER','WAITER'],PERMISSIONS.ORDERS_WAITER_UPDATE
    );
    expect(mocks.listWaitlistGuidance).toHaveBeenCalledWith('own-tenant');
  });
  it('rejects unauthorized users without calling the service',async()=>{
    mocks.requireRestaurantAccess.mockRejectedValue(new AuthError('Unauthorized',401));
    const res=await getWaitlist();
    expect(res.status).toBe(401);
    expect(mocks.listWaitlistGuidance).not.toHaveBeenCalled();
  });
  it('passes notification through existing booking RBAC and restaurant-scoped service',async()=>{
    mocks.requireRestaurantAccess.mockResolvedValue(actor);
    mocks.changeBooking.mockResolvedValue({id,status:'WAITING',notifiedAt:'2026-01-01T12:00:00Z'});
    const res=await bookingAction(request('http://localhost/api/staff/bookings/'+id,{action:'NOTIFY'}),{
      params:Promise.resolve({bookingId:id}),
    });
    expect(res.status).toBe(200);
    expect(mocks.requireRestaurantAccess).toHaveBeenCalledWith(
      ['OWNER','MANAGER','WAITER'],PERMISSIONS.ORDERS_WAITER_UPDATE
    );
    expect(mocks.changeBooking).toHaveBeenCalledWith(actor,id,'NOTIFY',{action:'NOTIFY'});
  });
});
