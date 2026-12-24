import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LANGUAGE_CONFIG,
  isLocale,
  localizedField,
  localeStorageKey,
  readPersistedLocale,
  savePersistedLocale,
  normalizeLanguageConfig,
  resolveLocale,
} from '../../src/lib/i18n/locales';
import { en, translate } from '../../src/lib/i18n/messages';
import { languageConfigSchema, menuTranslationUpdateSchema } from '../../src/lib/validations/schemas';

describe('customer i18n and configuration', () => {
  it('migrates existing restaurants to disabled additional languages', () => {
    expect(normalizeLanguageConfig(undefined)).toEqual(DEFAULT_LANGUAGE_CONFIG);
    expect(normalizeLanguageConfig(null)).toEqual(DEFAULT_LANGUAGE_CONFIG);
    expect(normalizeLanguageConfig({ supportedLocales: [], defaultLocale: 'hi' }))
      .toEqual({ defaultLocale: 'en', supportedLocales: ['en'] });
  });

  it('accepts an owner-enabled language set and preserves ordering', () => {
    const config = normalizeLanguageConfig({ supportedLocales: ['hi', 'es', 'hi'], defaultLocale: 'hi' });
    expect(config).toEqual({ supportedLocales: ['hi', 'es'], defaultLocale: 'hi' });
    expect(resolveLocale('es', config)).toBe('es');
    expect(resolveLocale('en', config)).toBe('hi');
    expect(resolveLocale('pt', config)).toBe('hi');
    expect(isLocale('hi')).toBe(true);
    expect(isLocale('pt')).toBe(false);
  });

  it('rejects invalid, duplicate, unsupported or disabled default locales at the API boundary', () => {
    expect(languageConfigSchema.safeParse({ defaultLocale: 'en', supportedLocales: ['en', 'hi'] }).success).toBe(true);
    expect(languageConfigSchema.safeParse({ defaultLocale: 'hi', supportedLocales: ['en'] }).success).toBe(false);
    expect(languageConfigSchema.safeParse({ defaultLocale: 'en', supportedLocales: ['en', 'en'] }).success).toBe(false);
    expect(languageConfigSchema.safeParse({ defaultLocale: 'fr', supportedLocales: ['en', 'fr'] }).success).toBe(false);
  });

  it('uses a restaurant-specific storage key independent from the cart scope', () => {
    expect(localeStorageKey('restaurant-A')).not.toBe(localeStorageKey('restaurant-B'));
    expect(localeStorageKey('restaurant-A')).not.toContain('restroos_cart_');
  });

  it('saves and restores a per-restaurant preference without changing other storage entries', () => {
    const data = new Map<string, string>([['restroos_cart_session', '[{"quantity":2}]']]);
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value); },
    };
    const config = normalizeLanguageConfig({ supportedLocales: ['en', 'hi'], defaultLocale: 'en' });
    savePersistedLocale('restaurant-one', 'hi', storage);
    expect(readPersistedLocale('restaurant-one', config, storage)).toBe('hi');
    expect(readPersistedLocale('restaurant-two', config, storage)).toBe('en');
    expect(data.get('restroos_cart_session')).toBe('[{"quantity":2}]');
    data.set(localeStorageKey('restaurant-one'), 'fr');
    expect(readPersistedLocale('restaurant-one', config, storage)).toBe('en');
    expect(readPersistedLocale('restaurant-one', config, { getItem: () => { throw new Error('blocked'); } })).toBe('en');
    expect(() => savePersistedLocale('restaurant-one', 'hi', { setItem: () => { throw new Error('blocked'); } })).not.toThrow();
  });

  it('renders localized interface text and stable placeholder interpolation', () => {
    expect(translate('hi', 'common.cart')).toBe('कार्ट');
    expect(translate('es', 'common.cart')).toBe('Carrito');
    expect(translate('hi', 'menu.tableOrder', { table: 7 })).toContain('7');
    expect(translate('es', 'status.PREPARING')).toBe('Preparando');
    expect(translate('hi', 'status.CANCELLED')).toBe('रद्द हुआ');
  });

  it('every English key resolves for every supported locale', () => {
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      for (const locale of ['en', 'hi', 'es'] as const) {
        expect(translate(locale, key)).toBeTruthy();
      }
    }
  });

  it('uses only human-authored content and falls back independently per field', () => {
    const translations = {
      hi: { name: 'पनीर टिक्का', description: 'स्वादिष्ट पनीर' },
      es: { name: 'Paneer tikka' },
    };
    expect(localizedField('Paneer Tikka', translations, 'hi', 'name')).toBe('पनीर टिक्का');
    expect(localizedField('Original description', translations, 'es', 'description')).toBe('Original description');
    expect(localizedField('Choices', { hi: { groupName: 'विकल्प' } }, 'hi', 'groupName')).toBe('विकल्प');
    expect(localizedField('Default', { hi: { name: '  ' } }, 'hi', 'name')).toBe('Default');
    expect(localizedField(null, {}, 'en', 'description')).toBe('');
  });

  it('rejects unexpected translation fields, invalid IDs and oversized text', () => {
    const id = 'aaaabbbb-cccc-4ddd-8eee-ffffffffffff';
    expect(menuTranslationUpdateSchema.safeParse({ kind: 'item', id, translations: { hi: { name: 'पनीर' } } }).success).toBe(true);
    expect(menuTranslationUpdateSchema.safeParse({ kind: 'item', id: 'invalid', translations: {} }).success).toBe(false);
    expect(menuTranslationUpdateSchema.safeParse({ kind: 'item', id, translations: { fr: { name: 'test' } } }).success).toBe(false);
    expect(menuTranslationUpdateSchema.safeParse({ kind: 'item', id, translations: { hi: { name: 'A'.repeat(121) } } }).success).toBe(false);
  });
});
