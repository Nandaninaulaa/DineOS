'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { Clock, Flame, Heart, Minus, Plus, Search, ShoppingBag, SlidersHorizontal, Sparkles } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Modal, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { useLocale } from '@/contexts/LocaleContext';
import { localizedField, type LanguageConfig, type MenuTranslations } from '@/lib/i18n/locales';
import { useCart, type CartCustomization } from '@/contexts/CartContext';
import { cn, formatINR } from '@/lib/utils';

interface CategoryRow {
  translations?: MenuTranslations;
  id: string;
  name: string;
  description: string | null;
}

interface CustomizationRow {
  translations?: MenuTranslations;
  id: string;
  groupName: string;
  optionType: 'VARIANT' | 'ADDON';
  name: string;
  priceDeltaPaise: number;
  isRequired: boolean;
  maxSelections: number;
  isAvailable: boolean;
}

interface MenuItemRow {
  translations?: MenuTranslations;
  id: string;
  categoryId: string;
  name: string;
  description: string | null;
  pricePaise: number;
  imageUrl: string | null;
  dietaryType: 'VEG' | 'NON_VEG' | 'EGG' | 'VEGAN';
  prepTimeMinutes: number;
  isAvailable: boolean;
  availabilityReason?: 'AVAILABLE' | 'ARCHIVED' | 'MANUALLY_DISABLED' | 'OUTSIDE_SCHEDULE' | 'INVALID_SCHEDULE';
  isPopular: boolean;
  isRecommended: boolean;
  customizations: CustomizationRow[];
}

interface MenuPayload {
  restaurant: {
    id: string;
    languageConfig?: LanguageConfig;
    name: string;
    slug: string;
    address: string;
  };
  table: {
    tableNumber: string;
    section: string | null;
  } | null;
  canOrder: boolean;
  categories: CategoryRow[];
  items: MenuItemRow[];
}

function DietaryMark({ type }: { type: MenuItemRow['dietaryType'] }) {
  const isVeg = type === 'VEG' || type === 'VEGAN';
  const color = isVeg ? 'border-emerald-600 text-emerald-600' : type === 'EGG' ? 'border-amber-600 text-amber-600' : 'border-red-600 text-red-600';
  const dot = isVeg ? 'bg-emerald-600' : type === 'EGG' ? 'bg-amber-600' : 'bg-red-600';
  return (
    <span
      role="img"
      aria-label={`${type.replace('_', ' ')} dish`}
      className={cn('inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border', color)}
    >
      <span className={cn('h-2 w-2 rounded-full', dot)} />
    </span>
  );
}

export function CustomerMenuClient({ initialSlug }: { initialSlug?: string }) {
  const { items: cartItems, addItem, updateQuantity, subtotalPaise, itemCount } = useCart();
  const { toast } = useToast();
  const { locale, t, setRestaurantConfig } = useLocale();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState<MenuPayload | null>(null);

  const [activeCategory, setActiveCategory] = useState<string>('ALL');
  const [dietFilter, setDietFilter] = useState<string>('ALL');
  const [tagFilter, setTagFilter] = useState<'ALL' | 'POPULAR' | 'RECOMMENDED'>('ALL');
  const [search, setSearch] = useState('');
  const [savedOnly, setSavedOnly] = useState(false);
  const [savedState, setSavedState] = useState<{
    restaurantId: string;
    authenticated: boolean;
    menuItemIds: string[];
  } | null>(null);
  const [savedError, setSavedError] = useState('');
  const [savingFavouriteId, setSavingFavouriteId] = useState<string | null>(null);

  // Authenticated users' favourites are persisted by restaurant on the server.
  // Guests do not receive a generated or browser-stored favourites identity.
  useEffect(() => {
    const restaurantId = data?.restaurant.id;
    if (!restaurantId) return;
    const controller = new AbortController();
    void fetch(`/api/customer/favourites?restaurantId=${encodeURIComponent(restaurantId)}`, {
      cache: 'no-store', signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error('Could not load saved dishes.');
      return response.json() as Promise<{ authenticated: boolean; menuItemIds: string[] }>;
    }).then(payload => {
      if (controller.signal.aborted) return;
      setSavedState({ restaurantId, authenticated: payload.authenticated, menuItemIds: payload.menuItemIds });
      setSavedError('');
    }).catch(() => {
      if (!controller.signal.aborted) setSavedError('Could not load saved dishes. Reload the menu to retry.');
    });
    return () => controller.abort();
  }, [data?.restaurant.id]);

  const savedIds = useMemo(
    () => new Set(savedState && savedState.restaurantId === data?.restaurant.id ? savedState.menuItemIds : []),
    [savedState, data?.restaurant.id],
  );

  const toggleFavourite = async (menuItemId: string) => {
    const restaurantId = data?.restaurant.id;
    if (!restaurantId || savingFavouriteId) return;
    if (!savedState || savedState.restaurantId !== restaurantId) {
      toast({ title: 'Saved dishes are still loading.', kind: 'info' });
      return;
    }
    if (!savedState.authenticated) {
      toast({ title: 'Sign in to save dishes across visits.', kind: 'info' });
      return;
    }

    const alreadySaved = savedIds.has(menuItemId);
    setSavingFavouriteId(menuItemId);
    try {
      const response = await fetch('/api/customer/favourites', {
        method: alreadySaved ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ restaurantId, menuItemId }),
      });
      if (!response.ok) throw new Error('Could not update saved dishes.');
      setSavedState(previous => {
        if (!previous || previous.restaurantId !== restaurantId) return previous;
        const ids = new Set(previous.menuItemIds);
        if (alreadySaved) ids.delete(menuItemId);
        else ids.add(menuItemId);
        return { ...previous, menuItemIds: [...ids] };
      });
      setSavedError('');
      toast({ title: alreadySaved ? 'Removed from saved dishes.' : 'Dish saved for future visits.', kind: 'success' });
    } catch {
      setSavedError('Could not update saved dishes. Please try again.');
      toast({ title: 'Could not update saved dishes.', kind: 'error' });
    } finally {
      setSavingFavouriteId(null);
    }
  };


  // Customization modal state
  const [customTarget, setCustomTarget] = useState<MenuItemRow | null>(null);
  const [selectedCustomIds, setSelectedCustomIds] = useState<string[]>([]);
  const [customQty, setCustomQty] = useState(1);
  const [customNotes, setCustomNotes] = useState('');
  const [customError, setCustomError] = useState('');
  const customErrorRef = useRef<HTMLParagraphElement>(null);

  const loadMenu = useCallback(async () => {
    try {
      const qs = initialSlug ? `?slug=${encodeURIComponent(initialSlug)}` : '';
      const res = await fetch(`/api/customer/menu${qs}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) {
        setError(t('menu.loadFailed'));
        return;
      }
      setData(json);
      setRestaurantConfig(json.restaurant.id, json.restaurant.languageConfig);
    } catch {
      setError(t('menu.networkError'));
    } finally {
      setLoading(false);
    }
  }, [initialSlug, setRestaurantConfig, t]);

  useEffect(() => {
    const timer = setTimeout(() => { void loadMenu(); }, 0);
    const interval = setInterval(() => { void loadMenu(); }, 60_000);
    return () => { clearTimeout(timer); clearInterval(interval); };
  }, [loadMenu]);

  const openItemModal = (item: MenuItemRow) => {
    // Pre-select first available option for each required VARIANT/group
    const defaults: string[] = [];
    const seenGroups = new Set<string>();
    for (const c of item.customizations) {
      if (c.isRequired && c.isAvailable && !seenGroups.has(c.groupName)) {
        defaults.push(c.id);
        seenGroups.add(c.groupName);
      }
    }
    setCustomTarget(item);
    setSelectedCustomIds(defaults);
    setCustomQty(1);
    setCustomNotes('');
    setCustomError('');
  };

  const handleQuickAdd = (item: MenuItemRow) => {
    if (!data?.canOrder) return;
    if (!item.isAvailable) {
      toast({ title: item.availabilityReason === 'OUTSIDE_SCHEDULE' ? 'This dish is outside serving hours.' : 'This dish is not currently available.', kind: 'info' });
      return;
    }
    if (item.customizations.length > 0) {
      openItemModal(item);
      return;
    }
    addItem({
      menuItem: {
        id: item.id,
        categoryId: item.categoryId,
        name: item.name,
        translations: item.translations,
        pricePaise: item.pricePaise,
        dietaryType: item.dietaryType,
        imageUrl: item.imageUrl,
        prepTimeMinutes: item.prepTimeMinutes,
      },
      customizations: [],
      quantity: 1,
    });
    toast({ title: t('menu.added', { item: localizedField(item.name, item.translations, locale, 'name') }), kind: 'success' });
  };

  const toggleCustomization = (opt: CustomizationRow) => {
    if (!customTarget || !opt.isAvailable) return;
    setCustomError('');

    if (opt.optionType === 'VARIANT') {
      const sameGroupIds = new Set(
        customTarget.customizations
          .filter((c) => c.groupName === opt.groupName)
          .map((c) => c.id)
      );
      setSelectedCustomIds((prev) => [...prev.filter((id) => !sameGroupIds.has(id)), opt.id]);
      return;
    }

    setSelectedCustomIds((prev) => {
      if (prev.includes(opt.id)) {
        return prev.filter((id) => id !== opt.id);
      }
      const groupCount = prev.filter((id) =>
        customTarget.customizations.some((c) => c.id === id && c.groupName === opt.groupName)
      ).length;
      if (groupCount >= Math.max(1, opt.maxSelections)) {
        setCustomError(t('menu.maxSelections', { count: opt.maxSelections, group: localizedField(opt.groupName, opt.translations, locale, 'groupName') }));
        return prev;
      }
      return [...prev, opt.id];
    });
  };

  const handleAddCustomized = () => {
    if (!customTarget) return;
    const grouped = new Map<string, CustomizationRow[]>();
    for (const c of customTarget.customizations) {
      const arr = grouped.get(c.groupName) ?? [];
      arr.push(c);
      grouped.set(c.groupName, arr);
    }

    for (const [groupName, opts] of grouped.entries()) {
      const required = opts.some((o) => o.isRequired);
      const selectedInGroup = opts.filter((o) => selectedCustomIds.includes(o.id));
      if (required && selectedInGroup.length === 0) {
        setCustomError(t('menu.selectOption', { group: localizedField(groupName, opts[0]?.translations, locale, 'groupName') }));
        requestAnimationFrame(() => customErrorRef.current?.focus());
        return;
      }
    }

    const chosen: CartCustomization[] = customTarget.customizations
      .filter((c) => selectedCustomIds.includes(c.id))
      .map((c) => ({
        id: c.id,
        groupName: c.groupName,
        translations: c.translations,
        optionType: c.optionType,
        name: c.name,
        priceDeltaPaise: c.priceDeltaPaise,
      }));

    addItem({
      menuItem: {
        id: customTarget.id,
        categoryId: customTarget.categoryId,
        name: customTarget.name,
        translations: customTarget.translations,
        pricePaise: customTarget.pricePaise,
        dietaryType: customTarget.dietaryType,
        imageUrl: customTarget.imageUrl,
        prepTimeMinutes: customTarget.prepTimeMinutes,
      },
      customizations: chosen,
      quantity: customQty,
      notes: customNotes.trim() || undefined,
    });
    toast({ title: t('menu.addedQuantity', { count: customQty, item: localizedField(customTarget.name, customTarget.translations, locale, 'name') }), kind: 'success' });
    setCustomError('');
    setCustomTarget(null);
  };

  const filteredItems = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.items.filter((item) => {
      if (activeCategory !== 'ALL' && item.categoryId !== activeCategory) return false;
      if (dietFilter !== 'ALL' && item.dietaryType !== dietFilter) return false;
      if (savedOnly && !savedIds.has(item.id)) return false;
      if (tagFilter === 'POPULAR' && !item.isPopular) return false;
      if (tagFilter === 'RECOMMENDED' && !item.isRecommended) return false;
      if (
        q &&
        !localizedField(item.name, item.translations, locale, 'name').toLowerCase().includes(q) &&
        !item.name.toLowerCase().includes(q) &&
        !localizedField(item.description, item.translations, locale, 'description').toLowerCase().includes(q) &&
        !(item.description || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [activeCategory, data, dietFilter, locale, search, tagFilter, savedOnly, savedIds]);

  const unavailableSavedIds = savedOnly && data
    ? [...savedIds].filter(id => !data.items.some(item => item.id === id))
    : [];

  const simpleCartEntryByMenuId = useMemo(() => {
    const map = new Map<string, { cartId: string; quantity: number }>();
    for (const ci of cartItems) {
      if (ci.customizations.length === 0 && !ci.notes) {
        map.set(ci.menuItem.id, { cartId: ci.id, quantity: ci.quantity });
      }
    }
    return map;
  }, [cartItems]);

  if (loading) return <Spinner label={t('common.loadingMenu')} />;

  if (error || !data) {
    return (
      <EmptyState
        title={t('menu.unavailable')}
        subtitle={error || t('menu.scanCode')}
        action={
          <Link
            href="/customer"
            className="inline-flex min-h-10 items-center rounded-lg bg-[#c2410c] px-4 text-xs font-medium text-white"
          >
            {t('menu.backHome')}
          </Link>
        }
      />
    );
  }

  const customUnitPricePaise = customTarget
    ? customTarget.pricePaise +
      customTarget.customizations
        .filter((c) => selectedCustomIds.includes(c.id))
        .reduce((s, c) => s + c.priceDeltaPaise, 0)
    : 0;

  return (
    <div className="space-y-6 pb-20">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium tracking-tight text-[#1f1b16]">
            {t('menu.title', { restaurant: data.restaurant.name })}
          </h1>
          <p className="text-xs text-[#5e554a]">
            {data.table
              ? `${t('menu.tableOrder', { table: data.table.tableNumber })}${data.table.section ? ` · ${data.table.section}` : ''}`
              : t('menu.preview')}
          </p>
        </div>
        {data.canOrder && itemCount > 0 && (
          <Link
            href="/customer/cart"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#171717] px-4 text-xs font-medium text-white hover:bg-[#262626]"
          >
            <ShoppingBag className="h-3.5 w-3.5" strokeWidth={1.75} />
            {t('common.cart')} ({itemCount}) · {formatINR(subtotalPaise)}
          </Link>
        )}
      </div>

      {savedError && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{savedError}</p>}
      {savedState?.restaurantId === data.restaurant.id && !savedState.authenticated && (
        <p className="rounded-lg border border-[#171717]/10 bg-white p-3 text-sm text-[#525252]">
          <Link href="/login" className="font-semibold text-[#c2410c] underline">Sign in</Link> to save favourite dishes and revisit them on future visits. Guest favourites are not stored.
        </p>
      )}
      {/* Search & Filters */}
      <Card className="p-4 space-y-3" >
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#737373]"
            strokeWidth={1.75}
          />
          <input
            type="search"
            aria-label={t('menu.search')}
            aria-controls="customer-menu-results"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('menu.searchPlaceholder')}
            className="h-11 w-full rounded-lg border border-[#171717]/15 bg-white pl-9 pr-3 text-sm text-[#171717] placeholder:text-[#737373] focus:border-[#c2410c] focus:outline-none"
          />
        </div>

        <div role="group" aria-label="Dietary preferences and menu filters" className="flex flex-wrap items-center gap-2">
          {[
            { key: 'ALL', label: t('menu.allDiets') },
            { key: 'VEG', label: t('menu.veg') },
            { key: 'NON_VEG', label: t('menu.nonVeg') },
            { key: 'EGG', label: t('menu.egg') },
            { key: 'VEGAN', label: t('menu.vegan') },
          ].map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={dietFilter === f.key}
              onClick={() => setDietFilter(f.key)}
              className={cn(
                'min-h-9 rounded-full border px-3 text-xs font-medium transition-colors',
                dietFilter === f.key
                  ? 'border-[#c2410c] bg-[#c2410c] text-white'
                  : 'border-[#171717]/12 bg-white text-[#525252] hover:bg-[#f4f4f5]'
              )}
            >
              {f.label}
            </button>
          ))}

          <span className="mx-1 h-4 w-px bg-[#171717]/10 hidden sm:inline-block" />

          <button
            type="button"
            aria-pressed={tagFilter === 'POPULAR'}
            onClick={() => setTagFilter((t) => (t === 'POPULAR' ? 'ALL' : 'POPULAR'))}
            className={cn(
              'inline-flex min-h-9 items-center gap-1 rounded-full border px-3 text-xs font-medium transition-colors',
              tagFilter === 'POPULAR'
                ? 'border-amber-600 bg-amber-50 text-amber-800'
                : 'border-[#171717]/12 bg-white text-[#525252] hover:bg-[#f4f4f5]'
            )}
          >
            <Flame className="h-3.5 w-3.5" strokeWidth={1.75} />
            {t('menu.popular')}
          </button>
          <button
            type="button"
            aria-pressed={tagFilter === 'RECOMMENDED'}
            onClick={() => setTagFilter((t) => (t === 'RECOMMENDED' ? 'ALL' : 'RECOMMENDED'))}
            className={cn(
              'inline-flex min-h-9 items-center gap-1 rounded-full border px-3 text-xs font-medium transition-colors',
              tagFilter === 'RECOMMENDED'
                ? 'border-[#c2410c] bg-orange-50 text-[#c2410c]'
                : 'border-[#171717]/12 bg-white text-[#525252] hover:bg-[#f4f4f5]'
            )}
          >
            <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} />
            {t('menu.chefPicks')}
          </button>
        </div>

        <div role="group" aria-label="Saved items filter">
          <button type="button" aria-pressed={savedOnly} onClick={() => setSavedOnly(value => !value)}
            className={cn('inline-flex min-h-10 items-center gap-2 rounded-lg border px-3 text-xs font-semibold transition-colors',
              savedOnly ? 'border-[#c2410c] bg-orange-50 text-[#c2410c]' : 'border-[#171717]/15 bg-white text-[#525252] hover:bg-[#f4f4f5]')}>
            <Heart className="h-4 w-4" fill={savedOnly ? 'currentColor' : 'none'} aria-hidden="true" />
            Saved dishes ({savedIds.size})
          </button>
        </div>

        {/* Categories */}
        <div role="group" aria-label="Menu categories" className="flex gap-2 overflow-x-auto pt-1">
          <button
            type="button"
            aria-pressed={activeCategory === 'ALL'}
            onClick={() => setActiveCategory('ALL')}
            className={cn(
              'min-h-9 shrink-0 rounded-lg px-3.5 text-xs font-medium transition-colors',
              activeCategory === 'ALL'
                ? 'bg-[#171717] text-white'
                : 'bg-[#f4f4f5] text-[#525252] hover:text-[#171717]'
            )}
          >
            {t('menu.all', { count: data.items.length })}
          </button>
          {data.categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              aria-pressed={activeCategory === cat.id}
              onClick={() => setActiveCategory(cat.id)}
              className={cn(
                'min-h-9 shrink-0 rounded-lg px-3.5 text-xs font-medium transition-colors',
                activeCategory === cat.id
                  ? 'bg-[#171717] text-white'
                  : 'bg-[#f4f4f5] text-[#525252] hover:text-[#171717]'
              )}
            >
              {localizedField(cat.name, cat.translations, locale, 'name')}
            </button>
          ))}
        </div>
      </Card>

      {/* Menu Grid */}
      <p role="status" aria-live="polite" className="sr-only">
        {filteredItems.length} dishes match the selected filters.
      </p>
      <div id="customer-menu-results">
      {filteredItems.length === 0 ? (
        <EmptyState
          title={savedOnly ? 'No saved dishes match these filters' : t('menu.noResults')}
          subtitle={savedOnly && !savedState?.authenticated ? 'Sign in to save dishes for future visits.' : savedOnly ? 'Save a dish using the heart icon or clear other filters.' : t('menu.tryClearing')}
          action={
            <Button
              variant="outline"
              onClick={() => {
                setActiveCategory('ALL');
                setDietFilter('ALL');
                setTagFilter('ALL');
                setSearch('');
                setSavedOnly(false);
              }}
            >
              {t('menu.resetFilters')}
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredItems.map((item) => {
            const simpleCart = simpleCartEntryByMenuId.get(item.id);
            return (
              <Card key={item.id} className="overflow-hidden flex flex-col justify-between">
                <div>
                  {item.imageUrl ? (
                    <div className="relative aspect-[4/3] w-full bg-[#f4f4f5]">
                      <Image
                        src={item.imageUrl}
                        alt=""
                        fill
                        sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
                        className="object-cover"
                      />
                    </div>
                  ) : null}

                  <div className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <DietaryMark type={item.dietaryType} />
                        <h2 className="text-sm font-semibold text-[#171717] break-words">
                          {localizedField(item.name, item.translations, locale, 'name')}
                        </h2>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono text-sm font-semibold tabular-nums text-[#171717]">{formatINR(item.pricePaise)}</span>
                        <button type="button" aria-pressed={savedIds.has(item.id)}
                          aria-label={savedIds.has(item.id) ? `Remove ${item.name} from saved dishes` : `Save ${item.name} to favourites`}
                          disabled={Boolean(savingFavouriteId) || !savedState || savedState.restaurantId !== data.restaurant.id}
                          onClick={() => void toggleFavourite(item.id)}
                          className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-full border border-[#171717]/10 text-[#c2410c] hover:bg-orange-50 disabled:opacity-50"
                        >
                          <Heart className="h-4 w-4" fill={savedIds.has(item.id) ? 'currentColor' : 'none'} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {localizedField(item.description, item.translations, locale, 'description') && (
                      <p className="text-xs text-[#525252] line-clamp-2">{localizedField(item.description, item.translations, locale, 'description')}</p>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="inline-flex items-center gap-1 text-[11px] text-[#737373]">
                        <Clock className="h-3 w-3" strokeWidth={1.75} />
                        {t('menu.prepMinutes', { minutes: item.prepTimeMinutes })}
                      </span>
                      {item.isPopular && <Badge tone="amber">{t('menu.popular')}</Badge>}
                      {item.isRecommended && <Badge tone="accent">{t('menu.recommended')}</Badge>}
                      {item.customizations.length > 0 && (
                        <Badge tone="neutral">{t('menu.customizable')}</Badge>
                      )}
                      {!item.isAvailable && (
                        <Badge tone="red">{item.availabilityReason === 'OUTSIDE_SCHEDULE' ? 'Outside serving hours' : item.availabilityReason === 'INVALID_SCHEDULE' ? 'Schedule unavailable' : t('menu.outOfStock')}</Badge>
                      )}
                    </div>
                  </div>
                </div>

                {data.canOrder && (
                  <div className="border-t border-[#171717]/8 px-4 py-3 flex items-center justify-between gap-2">
                    {!item.isAvailable ? (
                      <span className="text-xs font-medium text-[#737373]">
                        {item.availabilityReason === 'OUTSIDE_SCHEDULE' ? 'Available only during scheduled serving hours' : t('menu.unavailableNow')}
                      </span>
                    ) : simpleCart ? (
                      <div className="flex w-full items-center justify-between">
                        <span className="text-xs font-medium text-[#525252]">{t('menu.inCart')}</span>
                        <div className="inline-flex items-center rounded-lg border border-[#c2410c]/30 bg-orange-50">
                          <button
                            type="button"
                            aria-label={t('common.decrease', { item: localizedField(item.name, item.translations, locale, 'name') })}
                            onClick={() =>
                              updateQuantity(simpleCart.cartId, simpleCart.quantity - 1)
                            }
                            className="flex min-h-11 min-w-11 items-center justify-center text-[#c2410c]"
                          >
                            <Minus className="h-3.5 w-3.5" strokeWidth={2} />
                          </button>
                          <span role="status" aria-label={`Quantity of ${item.name}`} className="w-7 text-center font-mono text-xs font-semibold tabular-nums text-[#171717]">
                            {simpleCart.quantity}
                          </span>
                          <button
                            type="button"
                            aria-label={t('common.increase', { item: localizedField(item.name, item.translations, locale, 'name') })}
                            onClick={() =>
                              updateQuantity(simpleCart.cartId, simpleCart.quantity + 1)
                            }
                            className="flex min-h-11 min-w-11 items-center justify-center text-[#c2410c]"
                          >
                            <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <Button
                        variant={item.customizations.length > 0 ? 'outline' : 'primary'}
                        size="sm"
                        className="w-full min-h-10"
                        onClick={() => handleQuickAdd(item)}
                      >
                        {item.customizations.length > 0 ? (
                          <>
                            <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.75} />
                            {t('menu.customizeAndAdd')}
                          </>
                        ) : (
                          <>
                            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                            {t('menu.addToCart')}
                          </>
                        )}
                      </Button>
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      </div>

      {unavailableSavedIds.length > 0 && (
        <section className="rounded-xl border border-[#171717]/10 bg-white p-4" aria-label="Unavailable saved dishes">
          <h2 className="text-sm font-semibold">Saved dishes no longer on this menu</h2>
          <p className="mt-1 text-xs text-[#525252]">These dishes may have been archived. They cannot be ordered, but you can remove them from your saved list.</p>
          <div className="mt-3 space-y-2">
            {unavailableSavedIds.map((id, index) => (
              <div key={id} className="flex items-center justify-between gap-3 rounded-lg bg-[#f7f4ee] p-3">
                <span className="text-sm">Unavailable saved dish {index + 1}</span>
                <button type="button" disabled={Boolean(savingFavouriteId)}
                  onClick={() => void toggleFavourite(id)}
                  className="min-h-10 rounded-lg border border-[#c2410c]/30 px-3 text-xs font-medium text-[#c2410c] disabled:opacity-50">
                  Remove
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Sticky Bottom Cart Summary Bar */}
      {data.canOrder && itemCount > 0 && (
        <div className="fixed bottom-16 md:bottom-4 inset-x-4 z-20 mx-auto max-w-2xl">
          <Link
            href="/customer/cart"
            className="flex min-h-12 items-center justify-between rounded-xl bg-[#171717] px-5 py-3 text-white shadow-lg hover:bg-[#262626] transition-colors"
          >
            <div className="text-xs">
              <span className="font-semibold tabular-nums">{t('menu.itemsCount', { count: itemCount })}</span>
              <span className="mx-2 text-white/40">·</span>
              <span className="font-mono font-semibold tabular-nums">
                {formatINR(subtotalPaise)}
              </span>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#fb923c]">
              {t('menu.checkout')} →
            </span>
          </Link>
        </div>
      )}

      {/* Customization Modal */}
      <Modal
        isOpen={Boolean(customTarget)}
        onClose={() => { setCustomTarget(null); setCustomError(''); }}
        title={customTarget ? localizedField(customTarget.name, customTarget.translations, locale, 'name') : t('menu.customize')}
        description={customTarget ? localizedField(customTarget.description, customTarget.translations, locale, 'description') || t('menu.chooseOptions') : t('menu.chooseOptions')}
      >
        {customTarget && (
          <div className="space-y-5">
            {customError && (
              <p ref={customErrorRef} tabIndex={-1} role="alert" id="customer-customization-error" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
                {customError}
              </p>
            )}
            {Array.from(
              customTarget.customizations.reduce((acc, opt) => {
                const arr = acc.get(opt.groupName) ?? [];
                arr.push(opt);
                acc.set(opt.groupName, arr);
                return acc;
              }, new Map<string, CustomizationRow[]>())
            ).map(([groupName, options]) => {
              const isRequired = options.some((o) => o.isRequired);
              const isVariant = options[0]?.optionType === 'VARIANT';
              return (
                <fieldset key={groupName} className="min-w-0 space-y-2">
                  <legend className="text-xs font-semibold uppercase tracking-wide text-[#525252]">
                    {localizedField(groupName, options[0]?.translations, locale, 'groupName')} — {isRequired ? t('common.required') : t('menu.optional')}
                  </legend>
                  <div className="space-y-1.5">
                    {options.map((opt) => {
                      const selected = selectedCustomIds.includes(opt.id);
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={!opt.isAvailable}
                          aria-pressed={selected}
                          aria-invalid={(Boolean(customError) && isRequired && !options.some((item) => selectedCustomIds.includes(item.id))) || undefined}
                          aria-describedby={customError ? 'customer-customization-error' : undefined}
                          onClick={() => toggleCustomization(opt)}
                          className={cn(
                            'flex w-full min-h-11 items-center justify-between rounded-lg border px-3 py-2 text-left text-sm transition-colors',
                            !opt.isAvailable
                              ? 'border-[#171717]/8 bg-[#fafafa] text-[#a3a3a3] cursor-not-allowed'
                              : selected
                              ? 'border-[#c2410c] bg-orange-50/70 text-[#171717]'
                              : 'border-[#171717]/12 bg-white text-[#171717] hover:bg-[#fafafa]'
                          )}
                        >
                          <span className="flex items-center gap-2">
                            <span
                              className={cn(
                                'h-4 w-4 border flex items-center justify-center',
                                isVariant ? 'rounded-full' : 'rounded-sm',
                                selected ? 'border-[#c2410c] bg-[#c2410c]' : 'border-[#737373]'
                              )}
                            >
                              {selected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                            </span>
                            <span>{localizedField(opt.name, opt.translations, locale, 'name')}</span>
                          </span>
                          <span className="font-mono text-xs tabular-nums text-[#525252]">
                            {opt.priceDeltaPaise > 0
                              ? `+${formatINR(opt.priceDeltaPaise)}`
                              : opt.priceDeltaPaise < 0
                              ? formatINR(opt.priceDeltaPaise)
                              : t('menu.included')}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              );
            })}

            <div className="space-y-1.5">
              <label
                htmlFor="item-special-notes"
                className="block text-xs font-medium text-[#525252]"
              >
                {t('menu.notes')}
              </label>
              <input
                id="item-special-notes"
                value={customNotes}
                onChange={(e) => setCustomNotes(e.target.value)}
                placeholder={t('menu.notesPlaceholder')}
                maxLength={250}
                className="h-10 w-full rounded-lg border border-[#171717]/15 px-3 text-sm"
              />
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-[#171717]/8 pt-4">
              <div role="group" aria-label="Dish quantity" className="inline-flex items-center rounded-lg border border-[#171717]/15">
                <button
                  type="button"
                  aria-label={t('common.decrease', { item: t('common.quantity') })}
                  onClick={() => setCustomQty((q) => Math.max(1, q - 1))}
                  className="flex min-h-11 min-w-11 items-center justify-center text-[#171717]"
                >
                  <Minus className="h-4 w-4" strokeWidth={1.75} />
                </button>
                <span role="status" aria-label="Selected dish quantity" className="w-8 text-center font-mono text-sm font-semibold tabular-nums">
                  {customQty}
                </span>
                <button
                  type="button"
                  aria-label={t('common.increase', { item: t('common.quantity') })}
                  onClick={() => setCustomQty((q) => Math.min(50, q + 1))}
                  className="flex min-h-11 min-w-11 items-center justify-center text-[#171717]"
                >
                  <Plus className="h-4 w-4" strokeWidth={1.75} />
                </button>
              </div>

              <Button onClick={handleAddCustomized} className="flex-1 min-h-11">
                {t('menu.add')} · {formatINR(customUnitPricePaise * customQty)}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
