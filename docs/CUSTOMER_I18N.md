# Customer dining languages

DineOS supports an opt-in set of customer-facing languages: **English (`en`)**,
**Hindi (`hi`)**, and **Spanish (`es`)**. Existing restaurants default to
English only; enabling languages is an owner-controlled operation in **Admin →
Restaurant settings → Customer dining languages**. The default language must be
in the supported set. Currency, tax configuration, restaurant timezone and
server-calculated prices are independent from language selection.

## Database migration

Apply `supabase/migrations/00005_customer_localization.sql` to a development
Supabase database before deploying this feature. It adds a separate
`restaurants.language_config` JSONB value and optional `translations` JSONB
objects to menu categories, items and customizations. The existing tenant RLS
policies remain in force. Existing rows have default values, so no backfill is
necessary. Apply migrations on deployments before deploying the app.

A language configuration has this shape:

```json
{"defaultLocale":"en","supportedLocales":["en","hi"]}
```

The enabled languages are validated at the authenticated owner-only settings
endpoint. Staff with menu-management permission can edit human-reviewed menu
translations at **Admin → Menu management → Edit translations**. The dedicated
API `PATCH /api/admin/menu/translations` requires the existing menu permission
and scopes every update to the acting restaurant.

Translation objects use the supported locale keys, for example:

```json
{
  "hi": {"name":"पनीर टिक्का","description":"मसालेदार पनीर"},
  "es": {"name":"Paneer tikka"},
  "en": {}
}
```

Customization rows can additionally translate `groupName`. Every optional
field falls back independently to the original restaurant-authored value.
There is **no automatic machine translation** and the application does not
translate historical kitchen/order snapshots. Staff should review translations
for allergies and other safety-critical menu descriptions. Updating a
customization through the existing replace-all customization editor may create
new option IDs; recheck translations after such an update.

## Locale selection and fallback

A selector appears in the customer header. The selected locale is saved to
localStorage under a key containing the public restaurant UUID. Selecting a
language only rerenders customer UI: it does not change the dining session
cookie, cart storage key or checkout amounts. A different restaurant has an
independent language preference. Unavailable/invalid stored locales fall back
to that restaurant's configured default.

Typed message keys are defined in `src/lib/i18n/messages.ts`. Components use
`useLocale().t(key, params)`; English is the last-resort fallback for an
untranslated interface message. React `CustomerText` exposes the same keys
to server-rendered customer pages without converting server data loading into
client-side data fetching. User-generated order notes, actual restaurant names,
payments and monetary amounts are not machine-translated.

New messages should be added to English and reviewed in Hindi/Spanish; tests
assert that every key resolves to a nonempty string. Preserve semantic labels,
keyboard focus and responsive text wrapping when adding longer translations.

## Testing

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

Run `npm test -- tests/unit/customer-i18n.test.ts` for localized fallback,
status strings, supported-language validation and menu translation input checks.
In a local dining session, enable Hindi/Spanish, add food to the cart, switch
language and navigate to checkout. Ensure the same session and quantities
persist; verify order statuses in the tracker, and check narrow mobile layouts.
