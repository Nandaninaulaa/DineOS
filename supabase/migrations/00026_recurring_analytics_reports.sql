-- Recurring analytics report delivery (#98)
CREATE TABLE IF NOT EXISTS public.analytics_report_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  recipient_member_id uuid NOT NULL,
  frequency text NOT NULL CHECK (frequency IN ('DAILY','WEEKLY','MONTHLY')),
  send_time time NOT NULL,
  weekday smallint CHECK (weekday BETWEEN 1 AND 7),
  month_day smallint CHECK (month_day BETWEEN 1 AND 28),
  period_days smallint NOT NULL DEFAULT 7 CHECK (period_days IN (1,7,30,90)),
  report_types text[] NOT NULL DEFAULT ARRAY['OVERVIEW']::text[]
    CHECK (cardinality(report_types) > 0 AND report_types <@ ARRAY['OVERVIEW','REVENUE','ORDERS','POPULAR_ITEMS']::text[]),
  timezone text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  next_run_at timestamptz NOT NULL,
  last_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT analytics_report_schedule_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT analytics_report_recipient_member_fk
    FOREIGN KEY (restaurant_id, recipient_member_id)
    REFERENCES public.restaurant_members(restaurant_id, id) ON DELETE CASCADE,
  CONSTRAINT analytics_report_frequency_fields CHECK (
    (frequency = 'DAILY' AND weekday IS NULL AND month_day IS NULL) OR
    (frequency = 'WEEKLY' AND weekday IS NOT NULL AND month_day IS NULL) OR
    (frequency = 'MONTHLY' AND weekday IS NULL AND month_day IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS analytics_report_schedules_due
  ON public.analytics_report_schedules(next_run_at) WHERE is_active = true;

CREATE TABLE IF NOT EXISTS public.analytics_report_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL REFERENCES public.analytics_report_schedules(id) ON DELETE CASCADE,
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  scheduled_for timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'PROCESSING'
    CHECK (status IN ('PROCESSING','SENT','FAILED','UNKNOWN')),
  attempt_count integer NOT NULL DEFAULT 1 CHECK (attempt_count > 0),
  attempted_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  failure_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (schedule_id, scheduled_for),
  FOREIGN KEY (restaurant_id, schedule_id)
    REFERENCES public.analytics_report_schedules(restaurant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS analytics_report_deliveries_schedule
  ON public.analytics_report_deliveries(schedule_id, scheduled_for DESC);

ALTER TABLE public.analytics_report_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analytics_report_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.analytics_report_schedules, public.analytics_report_deliveries FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.analytics_report_schedules TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.analytics_report_deliveries TO service_role;
