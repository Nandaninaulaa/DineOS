'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_LANGUAGE_CONFIG,
  localeStorageKey,
  normalizeLanguageConfig,
  resolveLocale,
  type LanguageConfig,
  type Locale,
} from '@/lib/i18n/locales';
import { translate, type MessageKey } from '@/lib/i18n/messages';

interface LocaleContextValue {
  locale: Locale;
  config: LanguageConfig;
  setLocale: (locale: Locale) => void;
  setRestaurantConfig: (restaurantId: string | null, config: unknown) => void;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
}

const LocaleContext = createContext<LocaleContextValue | undefined>(undefined);

export function LocaleProvider({ children }: { children: React.ReactNode }) {
  const [restaurantId, setRestaurantId] = useState<string | null>(null);
  const [config, setConfig] = useState<LanguageConfig>(DEFAULT_LANGUAGE_CONFIG);
  const [locale, setCurrentLocale] = useState<Locale>('en');

  const setRestaurantConfig = useCallback((id: string | null, rawConfig: unknown) => {
    const next = normalizeLanguageConfig(rawConfig);
    setRestaurantId(id);
    setConfig(next);
    let preferred: string | null = null;
    if (id && typeof window !== 'undefined') {
      try { preferred = window.localStorage.getItem(localeStorageKey(id)); } catch { /* storage disabled */ }
    }
    setCurrentLocale(resolveLocale(preferred, next));
  }, []);

  const setLocale = useCallback((preferred: Locale) => {
    const next = resolveLocale(preferred, config);
    setCurrentLocale(next);
    if (restaurantId && typeof window !== 'undefined') {
      try { window.localStorage.setItem(localeStorageKey(restaurantId), next); } catch { /* storage disabled */ }
    }
  }, [config, restaurantId]);

  useEffect(() => {
    const previous = document.documentElement.lang;
    document.documentElement.lang = locale;
    return () => { document.documentElement.lang = previous; };
  }, [locale]);

  const t = useCallback((key: MessageKey, params?: Record<string, string | number>) =>
    translate(locale, key, params), [locale]);

  const value = useMemo(() => ({ locale, config, setLocale, setRestaurantConfig, t }),
    [locale, config, setLocale, setRestaurantConfig, t]);

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleContextValue {
  const context = useContext(LocaleContext);
  if (!context) throw new Error('useLocale must be used within LocaleProvider');
  return context;
}

/** Allows React Server Components to render localized customer copy. */
export function CustomerText({ id, values }: { id: MessageKey; values?: Record<string, string | number> }) {
  const { t } = useLocale();
  return <>{t(id, values)}</>;
}
