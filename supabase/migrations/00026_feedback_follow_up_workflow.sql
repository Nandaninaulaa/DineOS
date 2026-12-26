-- Customer feedback follow-up lifecycle. Internal notes and events are never exposed by customer APIs.
CREATE TABLE public.feedback_follow_ups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  feedback_id uuid NOT NULL UNIQUE REFERENCES public.feedback(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','RESOLVED','DISMISSED')),
  assignee_member_id uuid,
  created_by_member_id uuid NOT NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, assignee_member_id) REFERENCES public.restaurant_members(restaurant_id,id),
  FOREIGN KEY (restaurant_id, created_by_member_id) REFERENCES public.restaurant_members(restaurant_id,id),
  CHECK ((status = 'RESOLVED') = (resolved_at IS NOT NULL))
);
CREATE INDEX feedback_follow_ups_restaurant_status ON public.feedback_follow_ups(restaurant_id,status,updated_at DESC);
CREATE INDEX feedback_follow_ups_assignee ON public.feedback_follow_ups(restaurant_id,assignee_member_id,status);
CREATE TABLE public.feedback_follow_up_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  follow_up_id uuid NOT NULL REFERENCES public.feedback_follow_ups(id) ON DELETE CASCADE,
  actor_member_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('CREATED','STATUS_CHANGED','ASSIGNEE_CHANGED','NOTE_ADDED')),
  from_value text,
  to_value text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id,actor_member_id) REFERENCES public.restaurant_members(restaurant_id,id)
);
CREATE INDEX feedback_follow_up_events_history ON public.feedback_follow_up_events(restaurant_id,follow_up_id,created_at);
CREATE TABLE public.feedback_follow_up_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  follow_up_id uuid NOT NULL REFERENCES public.feedback_follow_ups(id) ON DELETE CASCADE,
  author_member_id uuid NOT NULL,
  note text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id,author_member_id) REFERENCES public.restaurant_members(restaurant_id,id)
);
CREATE INDEX feedback_follow_up_notes_history ON public.feedback_follow_up_notes(restaurant_id,follow_up_id,created_at);
ALTER TABLE public.feedback_follow_ups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feedback_follow_up_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feedback_follow_up_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.feedback_follow_ups, public.feedback_follow_up_events, public.feedback_follow_up_notes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.feedback_follow_ups TO service_role;
GRANT SELECT, INSERT ON public.feedback_follow_up_events, public.feedback_follow_up_notes TO service_role;
