-- Restaurant-scoped language preferences and optional human-authored menu translations.
-- Existing installations remain English-only until owners enable more languages.
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS language_config jsonb NOT NULL
  DEFAULT '{"defaultLocale":"en","supportedLocales":["en"]}'::jsonb;

ALTER TABLE public.menu_categories
  ADD COLUMN IF NOT EXISTS translations jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS translations jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.menu_item_customizations
  ADD COLUMN IF NOT EXISTS translations jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Existing tenant-scoped RLS policies remain in force. Only the existing
-- authenticated menu-management API may mutate translations.
