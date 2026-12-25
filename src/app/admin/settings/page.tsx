'use client';

import React, { useEffect, useState } from 'react';
import { Badge, Button, Card, Input, Select, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { LOCALES, type Locale, type LanguageConfig } from '@/lib/i18n/locales';

interface RestaurantSettingsPayload {
  id: string;
  name: string;
  slug: string;
  address: string;
  phone: string;
  email: string | null;
  logoUrl: string | null;
  coverImageUrl: string | null;
  currency: string;
  timezone: string;
  restaurantType: string;
  openingHours: Record<string, string>;
  taxConfig: {
    taxRatePercent: number;
    serviceChargePercent: number;
    gstin?: string | null;
    legalName?: string | null;
    cgstPercent?: number;
    sgstPercent?: number;
    pricesIncludeTax?: boolean;
    serviceChargeApplyAfterDiscount?: boolean;
    discountRules?: Array<{ id: string; label: string; enabled: boolean; type: 'PERCENTAGE' | 'FIXED'; value: number; priority: number; minimumSubtotalPaise?: number; startsAt?: string | null; endsAt?: string | null; menuItemIds?: string[]; categoryIds?: string[]; requiresCustomer?: boolean }>;
  };
  paymentConfig: {
    allowCash: boolean;
    allowOnline: boolean;
    upiId?: string | null;
    razorpayKeyId?: string | null;
    razorpayKeySecretEncrypted?: string | null;
  };
  languageConfig?: LanguageConfig;
  orderingPreferences: {
    autoAcceptOrders: boolean;
    allowGuestOrders: boolean;
    enableGames: boolean;
    autoOutOfStockOnZeroInventory: boolean;
    overdueThresholdMinutes: number;
  };
}

function toLocalDateTimeInput(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export default function AdminSettingsPage() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [canManagePricing, setCanManagePricing] = useState(false);
  const [savingPricing, setSavingPricing] = useState(false);
  const [smtpConfigured, setSmtpConfigured] = useState(false);
  const [form, setForm] = useState<RestaurantSettingsPayload | null>(null);
  const [razorpaySecretInput, setRazorpaySecretInput] = useState('');

  useEffect(() => {
    fetch('/api/restaurants/settings')
      .then((r) => r.json())
      .then((json) => {
        if (json.restaurant) {
          setForm(json.restaurant);
          setCanEdit(Boolean(json.canEditCoreSettings));
          setCanManagePricing(Boolean(json.canManagePricing));
          setSmtpConfigured(Boolean(json.smtpConfigured));
        }
      })
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <Spinner label="Loading restaurant settings..." />;
  if (!form) return <Card className="p-6 text-sm text-[#525252]">Could not load settings.</Card>;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;
    setSaving(true);
    try {
      const res = await fetch('/api/restaurants/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          address: form.address,
          phone: form.phone,
          email: form.email || '',
          logoUrl: form.logoUrl || '',
          coverImageUrl: form.coverImageUrl || '',
          currency: form.currency,
          timezone: form.timezone,
          restaurantType: form.restaurantType,
          openingHours: form.openingHours,
          taxConfig: form.taxConfig,
          paymentConfig: {
            allowCash: form.paymentConfig.allowCash,
            allowOnline: form.paymentConfig.allowOnline,
            upiId: form.paymentConfig.upiId || '',
            razorpayKeyId: form.paymentConfig.razorpayKeyId || '',
            razorpayKeySecret: razorpaySecretInput.trim() || undefined,
          },
          orderingPreferences: form.orderingPreferences,
          languageConfig: form.languageConfig ?? { defaultLocale: 'en', supportedLocales: ['en'] },
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Failed to save settings', kind: 'error' });
        return;
      }
      setRazorpaySecretInput('');
      toast({ title: 'Settings saved', kind: 'success' });
    } catch {
      toast({ title: 'Network error saving settings', kind: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const handleSavePricing = async () => {
    if (!canManagePricing) return;
    setSavingPricing(true);
    try {
      const res = await fetch('/api/admin/pricing-rules', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serviceChargePercent: form.taxConfig.serviceChargePercent,
          serviceChargeApplyAfterDiscount: form.taxConfig.serviceChargeApplyAfterDiscount ?? true,
          discountRules: form.taxConfig.discountRules ?? [],
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Failed to save pricing rules', kind: 'error' });
        return;
      }
      setForm({ ...form, taxConfig: { ...form.taxConfig, ...json.taxConfig } });
      toast({ title: 'Pricing rules saved', kind: 'success' });
    } catch {
      toast({ title: 'Network error saving pricing rules', kind: 'error' });
    } finally {
      setSavingPricing(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-[#171717]">Restaurant settings</h1>
          <p className="text-sm text-[#525252]">
            Core profile, GST invoice compliance, Razorpay payments, and dining preferences
          </p>
        </div>
        <Badge tone={smtpConfigured ? 'green' : 'amber'}>
          {smtpConfigured ? 'Google SMTP configured' : 'Google SMTP not configured'}
        </Badge>
      </div>

      {!canEdit && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          Only restaurant owners can modify core settings, tax rates, and payment credentials.
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6">
        <Card className="p-6 space-y-4">
          <h2 className="text-base font-medium text-[#171717]">General profile</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Restaurant name"
              disabled={!canEdit}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
            <Input label="Public slug" disabled value={`/${form.slug}`} />
          </div>
          <Input
            label="Address"
            disabled={!canEdit}
            value={form.address}
            onChange={(e) => setForm({ ...form, address: e.target.value })}
          />
          <div className="grid gap-4 sm:grid-cols-3">
            <Input
              label="Phone"
              disabled={!canEdit}
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
            />
            <Input
              label="Email"
              type="email"
              disabled={!canEdit}
              value={form.email || ''}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
            <Select
              label="Currency"
              disabled={!canEdit}
              value={form.currency}
              onChange={(e) => setForm({ ...form, currency: e.target.value })}
            >
              <option value="INR">INR</option>
              <option value="USD">USD</option>
              <option value="EUR">EUR</option>
            </Select>
          </div>
        </Card>

        <Card className="p-6 space-y-4">
          <h2 className="text-base font-medium text-[#171717]">Customer dining languages</h2>
          <p className="text-xs text-[#525252]">
            Choose the languages offered to diners. English is the fallback for missing interface
            messages; menu text falls back to the original restaurant-authored content. Prices, tax and
            timezone never change when diners switch language.
          </p>
          <div className="flex flex-wrap gap-4">
            {LOCALES.map((candidate) => {
              const config = form.languageConfig ?? { defaultLocale: 'en' as Locale, supportedLocales: ['en' as Locale] };
              const enabled = config.supportedLocales.includes(candidate);
              return (
                <label key={candidate} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" disabled={!canEdit || (enabled && config.supportedLocales.length === 1)}
                    checked={enabled}
                    onChange={(event) => {
                      const supportedLocales = event.target.checked
                        ? [...config.supportedLocales, candidate]
                        : config.supportedLocales.filter((value) => value !== candidate);
                      const defaultLocale = supportedLocales.includes(config.defaultLocale)
                        ? config.defaultLocale : supportedLocales[0];
                      setForm({ ...form, languageConfig: { defaultLocale, supportedLocales } });
                    }}
                  />
                  {{ en: 'English', hi: 'हिन्दी', es: 'Español' }[candidate]}
                </label>
              );
            })}
          </div>
          <label className="block space-y-1 text-sm">
            <span>Default language</span>
            <select disabled={!canEdit}
              value={form.languageConfig?.defaultLocale ?? 'en'}
              onChange={(e) => setForm({ ...form, languageConfig: {
                defaultLocale: e.target.value as Locale,
                supportedLocales: form.languageConfig?.supportedLocales ?? ['en'],
              } })}
              className="rounded-lg border border-[#171717]/15 bg-white px-3 py-2">
              {(form.languageConfig?.supportedLocales ?? ['en']).map((candidate) => (
                <option key={candidate} value={candidate}>{candidate.toUpperCase()}</option>
              ))}
            </select>
          </label>
        </Card>

        <Card className="p-6 space-y-4">
          <h2 className="text-base font-medium text-[#171717]">Tax & GST invoice configuration</h2>
          <p className="text-xs text-[#525252]">
            Documents are labeled as GST Tax Invoices only when both Legal Name and GSTIN are provided.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Legal entity name"
              disabled={!canEdit}
              value={form.taxConfig.legalName || ''}
              onChange={(e) =>
                setForm({ ...form, taxConfig: { ...form.taxConfig, legalName: e.target.value } })
              }
              placeholder="Spice Bistro Hospitality Pvt Ltd"
            />
            <Input
              label="GSTIN"
              disabled={!canEdit}
              value={form.taxConfig.gstin || ''}
              onChange={(e) =>
                setForm({ ...form, taxConfig: { ...form.taxConfig, gstin: e.target.value.toUpperCase() } })
              }
              placeholder="29ABCDE1234F1Z5"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Tax rate (%)"
              type="number"
              step="0.5"
              disabled={!canEdit}
              value={form.taxConfig.taxRatePercent}
              onChange={(e) =>
                setForm({
                  ...form,
                  taxConfig: { ...form.taxConfig, taxRatePercent: Number(e.target.value) },
                })
              }
            />
            <Input
              label="Service charge (%)"
              type="number"
              step="0.5"
              disabled={!canManagePricing}
              value={form.taxConfig.serviceChargePercent}
              onChange={(e) =>
                setForm({
                  ...form,
                  taxConfig: { ...form.taxConfig, serviceChargePercent: Number(e.target.value) },
                })
              }
            />
          </div>
          <label className="flex items-center justify-between gap-3 rounded-lg border border-[#171717]/10 px-3.5 py-3 text-sm">
            <span>Calculate service charge after discounts</span>
            <input type="checkbox" disabled={!canManagePricing}
              checked={form.taxConfig.serviceChargeApplyAfterDiscount ?? true}
              onChange={(e) => setForm({ ...form, taxConfig: { ...form.taxConfig, serviceChargeApplyAfterDiscount: e.target.checked } })}
              className="h-4 w-4 accent-[#c2410c]" />
          </label>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-medium text-[#171717]">Discount rules</h3>
                <p className="text-xs text-[#737373]">Only the highest-priority eligible rule is applied. Amounts are rounded to the nearest paise.</p>
              </div>
              {canManagePricing && <Button type="button" variant="outline" size="sm" onClick={() => setForm({
                ...form,
                taxConfig: { ...form.taxConfig, discountRules: [...(form.taxConfig.discountRules ?? []), {
                  id: crypto.randomUUID(), label: 'New discount', enabled: false, type: 'PERCENTAGE', value: 10, priority: 100,
                }] },
              })}>Add rule</Button>}
            </div>
            {(form.taxConfig.discountRules ?? []).map((rule, index) => (
              <div key={rule.id} className="grid gap-3 rounded-lg border border-[#171717]/10 p-3 sm:grid-cols-2">
                <Input label="Rule label" disabled={!canManagePricing} value={rule.label}
                  onChange={(e) => setForm({ ...form, taxConfig: { ...form.taxConfig, discountRules: (form.taxConfig.discountRules ?? []).map((item, i) => i === index ? { ...item, label: e.target.value } : item) } })} />
                <Select label="Discount type" disabled={!canManagePricing} value={rule.type}
                  onChange={(e) => setForm({ ...form, taxConfig: { ...form.taxConfig, discountRules: (form.taxConfig.discountRules ?? []).map((item, i) => i === index ? { ...item, type: e.target.value as 'PERCENTAGE' | 'FIXED' } : item) } })}>
                  <option value="PERCENTAGE">Percentage</option><option value="FIXED">Fixed (paise)</option>
                </Select>
                <Input label={rule.type === 'PERCENTAGE' ? 'Discount (%)' : 'Discount (paise)'} type="number" min="0" step="1" disabled={!canManagePricing} value={rule.value}
                  onChange={(e) => setForm({ ...form, taxConfig: { ...form.taxConfig, discountRules: (form.taxConfig.discountRules ?? []).map((item, i) => i === index ? { ...item, value: Number(e.target.value) } : item) } })} />
                <Input label="Priority (higher wins)" type="number" min="0" step="1" disabled={!canManagePricing} value={rule.priority}
                  onChange={(e) => setForm({ ...form, taxConfig: { ...form.taxConfig, discountRules: (form.taxConfig.discountRules ?? []).map((item, i) => i === index ? { ...item, priority: Number(e.target.value) } : item) } })} />
                <Input label="Minimum order value (paise)" type="number" min="0" step="1" disabled={!canManagePricing} value={rule.minimumSubtotalPaise ?? ''}
                  onChange={(e) => setForm({ ...form, taxConfig: { ...form.taxConfig, discountRules: (form.taxConfig.discountRules ?? []).map((item, i) => i === index ? { ...item, minimumSubtotalPaise: e.target.value ? Number(e.target.value) : undefined } : item) } })} />
                <Input label="Starts at (your local time, optional)" type="datetime-local" disabled={!canManagePricing} value={toLocalDateTimeInput(rule.startsAt)}
                  onChange={(e) => setForm({ ...form, taxConfig: { ...form.taxConfig, discountRules: (form.taxConfig.discountRules ?? []).map((item, i) => i === index ? { ...item, startsAt: e.target.value ? new Date(e.target.value).toISOString() : null } : item) } })} />
                <Input label="Ends at (your local time, optional)" type="datetime-local" disabled={!canManagePricing} value={toLocalDateTimeInput(rule.endsAt)}
                  onChange={(e) => setForm({ ...form, taxConfig: { ...form.taxConfig, discountRules: (form.taxConfig.discountRules ?? []).map((item, i) => i === index ? { ...item, endsAt: e.target.value ? new Date(e.target.value).toISOString() : null } : item) } })} />
                <Input label="Menu item IDs (comma-separated)" disabled={!canManagePricing} value={(rule.menuItemIds ?? []).join(',')}
                  onChange={(e) => setForm({ ...form, taxConfig: { ...form.taxConfig, discountRules: (form.taxConfig.discountRules ?? []).map((item, i) => i === index ? { ...item, menuItemIds: e.target.value.split(',').map((value) => value.trim()).filter(Boolean) } : item) } })} />
                <Input label="Category IDs (comma-separated)" disabled={!canManagePricing} value={(rule.categoryIds ?? []).join(',')}
                  onChange={(e) => setForm({ ...form, taxConfig: { ...form.taxConfig, discountRules: (form.taxConfig.discountRules ?? []).map((item, i) => i === index ? { ...item, categoryIds: e.target.value.split(',').map((value) => value.trim()).filter(Boolean) } : item) } })} />
                <div className="flex items-center justify-between gap-3">
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" disabled={!canManagePricing} checked={Boolean(rule.requiresCustomer)}
                    onChange={(e) => setForm({ ...form, taxConfig: { ...form.taxConfig, discountRules: (form.taxConfig.discountRules ?? []).map((item, i) => i === index ? { ...item, requiresCustomer: e.target.checked } : item) } })} /> Signed-in customers only</label>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" disabled={!canManagePricing} checked={rule.enabled}
                    onChange={(e) => setForm({ ...form, taxConfig: { ...form.taxConfig, discountRules: (form.taxConfig.discountRules ?? []).map((item, i) => i === index ? { ...item, enabled: e.target.checked } : item) } })} /> Enabled</label>
                  {canManagePricing && <Button type="button" variant="ghost" size="sm" onClick={() => setForm({ ...form, taxConfig: { ...form.taxConfig, discountRules: (form.taxConfig.discountRules ?? []).filter((item) => item.id !== rule.id) } })}>Remove</Button>}
                </div>
              </div>
            ))}
          </div>
          {canManagePricing && <div className="flex justify-end">
            <Button type="button" loading={savingPricing} onClick={handleSavePricing}>Save pricing rules</Button>
          </div>}
        </Card>

        <Card className="p-6 space-y-4">
          <h2 className="text-base font-medium text-[#171717]">Payment & ordering preferences</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Razorpay Key ID (optional tenant override)"
              disabled={!canEdit}
              value={form.paymentConfig.razorpayKeyId || ''}
              onChange={(e) =>
                setForm({
                  ...form,
                  paymentConfig: { ...form.paymentConfig, razorpayKeyId: e.target.value },
                })
              }
              placeholder="rzp_test_..."
            />
            <Input
              label="Razorpay Key Secret (leave blank to keep existing)"
              type="password"
              disabled={!canEdit}
              value={razorpaySecretInput}
              onChange={(e) => setRazorpaySecretInput(e.target.value)}
              placeholder={
                form.paymentConfig.razorpayKeySecretEncrypted ? 'Configured (encrypted)' : 'Enter secret'
              }
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2 pt-2">
            {[
              {
                key: 'allowCash',
                label: 'Allow cash payments at table',
                checked: form.paymentConfig.allowCash,
                onChange: (v: boolean) =>
                  setForm({ ...form, paymentConfig: { ...form.paymentConfig, allowCash: v } }),
              },
              {
                key: 'allowOnline',
                label: 'Allow Razorpay UPI / online payments',
                checked: form.paymentConfig.allowOnline,
                onChange: (v: boolean) =>
                  setForm({ ...form, paymentConfig: { ...form.paymentConfig, allowOnline: v } }),
              },
              {
                key: 'allowGuestOrders',
                label: 'Allow guest QR ordering without login',
                checked: form.orderingPreferences.allowGuestOrders,
                onChange: (v: boolean) =>
                  setForm({
                    ...form,
                    orderingPreferences: { ...form.orderingPreferences, allowGuestOrders: v },
                  }),
              },
              {
                key: 'enableGames',
                label: 'Enable table mini-games for diners',
                checked: form.orderingPreferences.enableGames,
                onChange: (v: boolean) =>
                  setForm({
                    ...form,
                    orderingPreferences: { ...form.orderingPreferences, enableGames: v },
                  }),
              },
            ].map((toggle) => (
              <label
                key={toggle.key}
                className="flex items-center justify-between rounded-lg border border-[#171717]/10 px-3.5 py-2.5 text-sm"
              >
                <span className="text-[#171717]">{toggle.label}</span>
                <input
                  type="checkbox"
                  disabled={!canEdit}
                  checked={toggle.checked}
                  onChange={(e) => toggle.onChange(e.target.checked)}
                  className="h-4 w-4 accent-[#c2410c]"
                />
              </label>
            ))}
          </div>
        </Card>

        {canEdit && (
          <div className="flex justify-end">
            <Button type="submit" loading={saving}>
              Save settings
            </Button>
          </div>
        )}
      </form>
    </div>
  );
}
