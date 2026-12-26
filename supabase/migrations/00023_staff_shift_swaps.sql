CREATE TABLE public.staff_shift_swap_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  requester_member_id uuid NOT NULL,
  invited_member_id uuid NOT NULL,
  requester_shift_id uuid NOT NULL REFERENCES public.staff_shifts(id),
  invited_shift_id uuid NOT NULL REFERENCES public.staff_shifts(id),
  requester_shift_version integer NOT NULL CHECK (requester_shift_version > 0),
  invited_shift_version integer NOT NULL CHECK (invited_shift_version > 0),
  status text NOT NULL DEFAULT 'PENDING_ACCEPTANCE'
    CHECK (status IN ('PENDING_ACCEPTANCE','PENDING_APPROVAL','APPROVED','DECLINED','REJECTED','CANCELLED','EXPIRED','STALE')),
  expires_at timestamptz NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  decided_at timestamptz,
  decided_by uuid,
  reason text CHECK (char_length(reason) <= 500),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (requester_member_id <> invited_member_id),
  CHECK (requester_shift_id <> invited_shift_id),
  FOREIGN KEY (restaurant_id,requester_member_id) REFERENCES public.restaurant_members(restaurant_id,id),
  FOREIGN KEY (restaurant_id,invited_member_id) REFERENCES public.restaurant_members(restaurant_id,id),
  FOREIGN KEY (restaurant_id,decided_by) REFERENCES public.restaurant_members(restaurant_id,id)
);
CREATE INDEX staff_shift_swaps_restaurant_status ON public.staff_shift_swap_requests(restaurant_id,status,requested_at DESC);
CREATE INDEX staff_shift_swaps_invited ON public.staff_shift_swap_requests(restaurant_id,invited_member_id,requested_at DESC);
CREATE UNIQUE INDEX staff_shift_swaps_requester_pending ON public.staff_shift_swap_requests(restaurant_id,requester_shift_id)
 WHERE status IN ('PENDING_ACCEPTANCE','PENDING_APPROVAL');
CREATE UNIQUE INDEX staff_shift_swaps_invited_pending ON public.staff_shift_swap_requests(restaurant_id,invited_shift_id)
 WHERE status IN ('PENDING_ACCEPTANCE','PENDING_APPROVAL');
CREATE TABLE public.staff_shift_swap_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  request_id uuid NOT NULL REFERENCES public.staff_shift_swap_requests(id) ON DELETE CASCADE,
  actor_member_id uuid,
  status text NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id,actor_member_id) REFERENCES public.restaurant_members(restaurant_id,id)
);
CREATE INDEX staff_shift_swap_events_history ON public.staff_shift_swap_events(restaurant_id,request_id,created_at);
ALTER TABLE public.staff_shift_swap_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_shift_swap_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_shift_swap_requests, public.staff_shift_swap_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.staff_shift_swap_requests TO service_role;
GRANT SELECT, INSERT ON public.staff_shift_swap_events TO service_role;

-- Auditing and notifications are atomic with each transition.
CREATE FUNCTION public.shift_swap_emit(p_request public.staff_shift_swap_requests, p_actor uuid, p_title text)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE recipient record;
BEGIN
  INSERT INTO public.staff_shift_swap_events(restaurant_id,request_id,actor_member_id,status,note)
    VALUES (p_request.restaurant_id,p_request.id,p_actor,p_request.status,p_request.reason);
  FOR recipient IN
    SELECT DISTINCT m.user_id, m.role::text AS role FROM public.restaurant_members m
    WHERE m.restaurant_id=p_request.restaurant_id AND m.id IN (p_request.requester_member_id,p_request.invited_member_id)
      AND m.status='ACTIVE'
    UNION
    SELECT DISTINCT m.user_id,m.role::text FROM public.restaurant_members m
    WHERE m.restaurant_id=p_request.restaurant_id AND m.status='ACTIVE' AND m.role::text IN ('OWNER','MANAGER')
      AND p_request.status IN ('PENDING_APPROVAL','APPROVED','REJECTED','EXPIRED')
  LOOP
    INSERT INTO public.notifications(restaurant_id,user_id,type,title,body,link,is_read)
      VALUES (p_request.restaurant_id,recipient.user_id,'SHIFT_SWAP',p_title,
        'Shift swap request ' || p_request.status || '.',
        CASE WHEN recipient.role IN ('OWNER','MANAGER') THEN '/admin/schedule'
             WHEN recipient.role='KITCHEN' THEN '/kitchen/schedule'
             ELSE '/staff/schedule' END,false);
  END LOOP;
END;
$$;

-- Called only with member and shift rows locked by the transaction RPC.
CREATE FUNCTION public.shift_swap_validate(p_restaurant uuid, p_requester_shift uuid, p_invited_shift uuid,
  p_requester uuid, p_invited uuid, p_requester_version integer, p_invited_version integer)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE a public.restaurant_members%ROWTYPE; b public.restaurant_members%ROWTYPE;
        sa public.staff_shifts%ROWTYPE; sb public.staff_shifts%ROWTYPE;
        zone text; arules jsonb; brules jsonb;
BEGIN
  SELECT * INTO a FROM public.restaurant_members WHERE id=p_requester AND restaurant_id=p_restaurant;
  SELECT * INTO b FROM public.restaurant_members WHERE id=p_invited AND restaurant_id=p_restaurant;
  IF a.id IS NULL OR b.id IS NULL OR a.status <> 'ACTIVE' OR b.status <> 'ACTIVE'
     OR a.role::text = 'CUSTOMER' OR b.role::text = 'CUSTOMER' THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Both staff members must be active.';
  END IF;
  SELECT * INTO sa FROM public.staff_shifts WHERE id=p_requester_shift AND restaurant_id=p_restaurant;
  SELECT * INTO sb FROM public.staff_shifts WHERE id=p_invited_shift AND restaurant_id=p_restaurant;
  IF sa.id IS NULL OR sb.id IS NULL OR sa.member_id <> p_requester OR sb.member_id <> p_invited
    OR sa.status <> 'PUBLISHED' OR sb.status <> 'PUBLISHED' THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Both shifts must still be published and owned by the involved staff.';
  END IF;
  IF sa.version <> p_requester_version OR sb.version <> p_invited_version THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Shift version changed; create a new swap request.';
  END IF;
  IF sa.starts_at <= now() OR sb.starts_at <= now() THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Cannot swap a shift that has already started.';
  END IF;
  IF sa.shift_role <> b.role::text OR sb.shift_role <> a.role::text THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Staff are not eligible for the exchanged shift roles.';
  END IF;
  SELECT timezone INTO zone FROM public.restaurants WHERE id=p_restaurant;
  SELECT rules INTO arules FROM public.staff_shift_preferences WHERE restaurant_id=p_restaurant AND member_id=p_requester;
  SELECT rules INTO brules FROM public.staff_shift_preferences WHERE restaurant_id=p_restaurant AND member_id=p_invited;
  IF NOT public.shift_fits_availability(sb.starts_at,sb.ends_at,zone,coalesce(arules,'[]'::jsonb))
     OR NOT public.shift_fits_availability(sa.starts_at,sa.ends_at,zone,coalesce(brules,'[]'::jsonb)) THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Proposed shifts conflict with staff availability.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.staff_shifts s WHERE s.restaurant_id=p_restaurant
        AND s.member_id=p_requester AND s.id NOT IN (sa.id,sb.id) AND s.status <> 'CANCELLED'
        AND s.starts_at < sb.ends_at AND s.ends_at > sb.starts_at)
     OR EXISTS (SELECT 1 FROM public.staff_shifts s WHERE s.restaurant_id=p_restaurant
        AND s.member_id=p_invited AND s.id NOT IN (sa.id,sb.id) AND s.status <> 'CANCELLED'
        AND s.starts_at < sa.ends_at AND s.ends_at > sa.starts_at) THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Proposed shifts overlap an existing shift.';
  END IF;
END;
$$;

CREATE FUNCTION public.rpc_staff_shift_swap(p_restaurant_id uuid,p_actor_member_id uuid,
  p_action text,p_request_id uuid DEFAULT NULL,p_requester_shift_id uuid DEFAULT NULL,
  p_invited_shift_id uuid DEFAULT NULL,p_invited_member_id uuid DEFAULT NULL,p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public AS $$
DECLARE actor public.restaurant_members%ROWTYPE; r public.staff_shift_swap_requests%ROWTYPE;
        sa public.staff_shifts%ROWTYPE; sb public.staff_shifts%ROWTYPE;
        member_ids uuid[]; shift_ids uuid[];
BEGIN
  -- Serialize swap operations within a restaurant, including reversed duplicates.
  PERFORM pg_advisory_xact_lock(hashtextextended('shift-swap:'||p_restaurant_id::text,0));
  SELECT * INTO actor FROM public.restaurant_members WHERE restaurant_id=p_restaurant_id AND id=p_actor_member_id;
  IF actor.id IS NULL OR actor.status <> 'ACTIVE' OR actor.role::text='CUSTOMER' THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Active restaurant staff membership required.';
  END IF;
  FOR r IN SELECT * FROM public.staff_shift_swap_requests WHERE restaurant_id=p_restaurant_id
     AND status IN ('PENDING_ACCEPTANCE','PENDING_APPROVAL') AND expires_at <= now()
     ORDER BY id FOR UPDATE LOOP
    UPDATE public.staff_shift_swap_requests SET status='EXPIRED',updated_at=now() WHERE id=r.id RETURNING * INTO r;
    PERFORM public.shift_swap_emit(r,NULL,'Shift swap expired');
  END LOOP;
  IF p_action='EXPIRE' THEN RETURN jsonb_build_object('expired',true); END IF;
  IF p_action='CREATE' THEN
    IF p_invited_member_id IS NULL OR p_requester_shift_id IS NULL OR p_invited_shift_id IS NULL
      OR p_invited_member_id=p_actor_member_id OR p_invited_shift_id=p_requester_shift_id THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Select another staff member and their published shift.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.staff_shift_swap_requests q WHERE q.restaurant_id=p_restaurant_id
      AND q.status IN ('PENDING_ACCEPTANCE','PENDING_APPROVAL') AND
      (q.requester_shift_id IN (p_requester_shift_id,p_invited_shift_id)
       OR q.invited_shift_id IN (p_requester_shift_id,p_invited_shift_id))) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:A swap is already pending for one of these shifts.';
    END IF;
    member_ids:=ARRAY(SELECT unnest(ARRAY[p_actor_member_id,p_invited_member_id]) ORDER BY 1);
    PERFORM 1 FROM public.restaurant_members WHERE restaurant_id=p_restaurant_id AND id=ANY(member_ids) ORDER BY id FOR UPDATE;
    shift_ids:=ARRAY(SELECT unnest(ARRAY[p_requester_shift_id,p_invited_shift_id]) ORDER BY 1);
    PERFORM 1 FROM public.staff_shifts WHERE restaurant_id=p_restaurant_id AND id=ANY(shift_ids) ORDER BY id FOR UPDATE;
    SELECT * INTO sa FROM public.staff_shifts WHERE id=p_requester_shift_id AND restaurant_id=p_restaurant_id;
    SELECT * INTO sb FROM public.staff_shifts WHERE id=p_invited_shift_id AND restaurant_id=p_restaurant_id;
    IF sa.id IS NULL OR sb.id IS NULL THEN RAISE EXCEPTION 'RESTRO_ERR:404:Shift not found.'; END IF;
    PERFORM public.shift_swap_validate(p_restaurant_id,sa.id,sb.id,p_actor_member_id,p_invited_member_id,sa.version,sb.version);
    INSERT INTO public.staff_shift_swap_requests (restaurant_id,requester_member_id,invited_member_id,
      requester_shift_id,invited_shift_id,requester_shift_version,invited_shift_version,expires_at)
    VALUES (p_restaurant_id,p_actor_member_id,p_invited_member_id,sa.id,sb.id,sa.version,sb.version,
      least(now()+interval '48 hours',least(sa.starts_at,sb.starts_at)-interval '1 hour')) RETURNING * INTO r;
    IF r.expires_at<=now() THEN RAISE EXCEPTION 'RESTRO_ERR:409:Too close to the shift start for a swap.'; END IF;
    PERFORM public.shift_swap_emit(r,p_actor_member_id,'New shift swap request');
    RETURN to_jsonb(r);
  END IF;
  SELECT * INTO r FROM public.staff_shift_swap_requests WHERE id=p_request_id AND restaurant_id=p_restaurant_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'RESTRO_ERR:404:Swap request not found.'; END IF;
  IF r.status NOT IN ('PENDING_ACCEPTANCE','PENDING_APPROVAL') THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Swap request is no longer actionable.';
  END IF;
  IF p_action IN ('ACCEPT','DECLINE') THEN
    IF actor.id<>r.invited_member_id OR r.status<>'PENDING_ACCEPTANCE' THEN
      RAISE EXCEPTION 'RESTRO_ERR:403:Only the invited staff member may respond.';
    END IF;
  ELSIF p_action IN ('APPROVE','REJECT') THEN
    IF actor.role::text NOT IN ('OWNER','MANAGER') OR r.status<>'PENDING_APPROVAL'
       OR actor.id IN (r.requester_member_id,r.invited_member_id) THEN
      RAISE EXCEPTION 'RESTRO_ERR:403:An independent manager must decide an accepted swap.';
    END IF;
  ELSIF p_action='CANCEL' THEN
    IF actor.id<>r.requester_member_id THEN RAISE EXCEPTION 'RESTRO_ERR:403:Only requester can cancel.'; END IF;
  ELSE
    RAISE EXCEPTION 'RESTRO_ERR:400:Unknown swap action.';
  END IF;
  IF p_action IN ('ACCEPT','APPROVE') THEN
    member_ids:=ARRAY(SELECT unnest(ARRAY[r.requester_member_id,r.invited_member_id]) ORDER BY 1);
    PERFORM 1 FROM public.restaurant_members WHERE restaurant_id=p_restaurant_id AND id=ANY(member_ids) ORDER BY id FOR UPDATE;
    shift_ids:=ARRAY(SELECT unnest(ARRAY[r.requester_shift_id,r.invited_shift_id]) ORDER BY 1);
    PERFORM 1 FROM public.staff_shifts WHERE restaurant_id=p_restaurant_id AND id=ANY(shift_ids) ORDER BY id FOR UPDATE;
    PERFORM public.shift_swap_validate(p_restaurant_id,r.requester_shift_id,r.invited_shift_id,
      r.requester_member_id,r.invited_member_id,r.requester_shift_version,r.invited_shift_version);
  END IF;
  IF p_action='APPROVE' THEN
    UPDATE public.staff_shifts SET member_id=r.invited_member_id,version=version+1,updated_at=now()
      WHERE id=r.requester_shift_id AND restaurant_id=p_restaurant_id;
    UPDATE public.staff_shifts SET member_id=r.requester_member_id,version=version+1,updated_at=now()
      WHERE id=r.invited_shift_id AND restaurant_id=p_restaurant_id;
  END IF;
  UPDATE public.staff_shift_swap_requests SET
    status=CASE p_action WHEN 'ACCEPT' THEN 'PENDING_APPROVAL' WHEN 'DECLINE' THEN 'DECLINED'
      WHEN 'APPROVE' THEN 'APPROVED' WHEN 'REJECT' THEN 'REJECTED' ELSE 'CANCELLED' END,
    responded_at=CASE WHEN p_action IN ('ACCEPT','DECLINE') THEN now() ELSE responded_at END,
    decided_at=CASE WHEN p_action IN ('APPROVE','REJECT') THEN now() ELSE decided_at END,
    decided_by=CASE WHEN p_action IN ('APPROVE','REJECT') THEN actor.id ELSE decided_by END,
    reason=nullif(left(trim(coalesce(p_reason,'')),500),''),updated_at=now()
    WHERE id=r.id RETURNING * INTO r;
  PERFORM public.shift_swap_emit(r,actor.id,'Shift swap '||lower(p_action));
  RETURN to_jsonb(r);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_staff_shift_swap(uuid,uuid,text,uuid,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_staff_shift_swap(uuid,uuid,text,uuid,uuid,uuid,uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.shift_swap_validate(uuid,uuid,uuid,uuid,uuid,integer,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.shift_swap_emit(public.staff_shift_swap_requests,uuid,text) FROM PUBLIC,anon,authenticated;
