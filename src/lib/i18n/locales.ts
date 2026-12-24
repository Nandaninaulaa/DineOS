export const LOCALES = ['en', 'hi', 'es'] as const;
export type Locale = (typeof LOCALES)[number];

export interface LanguageConfig {
  defaultLocale: Locale;
  supportedLocales: Locale[];
}

export const DEFAULT_LANGUAGE_CONFIG: LanguageConfig = {
  defaultLocale: 'en',
  supportedLocales: ['en'],
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

/** Older restaurants without language_config remain English-only. */
export function normalizeLanguageConfig(value: unknown): LanguageConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_LANGUAGE_CONFIG;
  const data = value as Record<string, unknown>;
  const supported = Array.isArray(data.supportedLocales)
    ? [...new Set(data.supportedLocales.filter(isLocale))]
    : ['en' as Locale];
  const supportedLocales: Locale[] = supported.length ? supported : ['en'];
  const defaultLocale = isLocale(data.defaultLocale) && supportedLocales.includes(data.defaultLocale)
    ? data.defaultLocale
    : supportedLocales[0];
  return { defaultLocale, supportedLocales };
}

export function resolveLocale(preferred: unknown, config: LanguageConfig): Locale {
  return isLocale(preferred) && config.supportedLocales.includes(preferred)
    ? preferred
    : config.defaultLocale;
}

export function localeStorageKey(restaurantId: string): string {
  return `dineos_customer_locale_${restaurantId}`;
}

/** The cart/session do not participate in locale persistence. */
export function readPersistedLocale(
  restaurantId: string,
  config: LanguageConfig,
  storage: Pick<Storage, 'getItem'> | null
): Locale {
  if (!storage) return config.defaultLocale;
  try { return resolveLocale(storage.getItem(localeStorageKey(restaurantId)), config); }
  catch { return config.defaultLocale; }
}

export function savePersistedLocale(
  restaurantId: string,
  locale: Locale,
  storage: Pick<Storage, 'setItem'> | null
): void {
  if (!storage) return;
  try { storage.setItem(localeStorageKey(restaurantId), locale); }
  catch { /* Private browsing or unavailable storage: keep in-memory choice. */ }
}

export interface MenuTranslations {
  en?: { name?: string; description?: string; groupName?: string };
  hi?: { name?: string; description?: string; groupName?: string };
  es?: { name?: string; description?: string; groupName?: string };
}

/** Restaurant-authored text is never automatically machine-translated.
 * Empty/missing text falls back to the original catalog value. */
export function localizedField(
  original: string | null | undefined,
  translations: MenuTranslations | null | undefined,
  locale: Locale,
  field: 'name' | 'description' | 'groupName'
): string {
  const candidate = translations?.[locale]?.[field];
  return typeof candidate === 'string' && candidate.trim()
    ? candidate.trim()
    : original ?? '';
}
