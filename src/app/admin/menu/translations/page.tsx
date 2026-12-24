'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Button, Card, Input, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { LOCALES, type Locale, type MenuTranslations } from '@/lib/i18n/locales';

type Kind = 'category' | 'item' | 'customization';
interface TranslationRow {
  id: string;
  kind: Kind;
  name: string;
  description?: string | null;
  groupName?: string;
  translations?: MenuTranslations;
}

const DISPLAY_NAMES: Record<Locale, string> = { en: 'English', hi: 'हिन्दी', es: 'Español' };

export default function AdminMenuTranslationsPage() {
  const { toast } = useToast();
  const [rows, setRows] = useState<TranslationRow[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [changes, setChanges] = useState<Record<string, MenuTranslations>>({});

  const reload = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/menu', { cache: 'no-store' });
      if (!response.ok) throw new Error('Unable to read menu');
      const data = await response.json();
      const next: TranslationRow[] = [
        ...(data.categories || []).map((row: TranslationRow) => ({ ...row, kind: 'category' as Kind })),
        ...(data.items || []).flatMap((item: TranslationRow & { customizations?: TranslationRow[] }) => [
          { ...item, kind: 'item' as Kind },
          ...(item.customizations || []).map((option) => ({ ...option, kind: 'customization' as Kind })),
        ]),
      ];
      setRows(next);
      setChanges({});
    } catch {
      toast({ title: 'Could not load menu translations', kind: 'error' });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    const timer = setTimeout(() => { void reload(); }, 0);
    return () => clearTimeout(timer);
  }, [reload]);

  const save = async (row: TranslationRow) => {
    setBusyId(row.id);
    try {
      const response = await fetch('/api/admin/menu/translations', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: row.kind,
          id: row.id,
          translations: changes[row.id] ?? row.translations ?? {},
        }),
      });
      if (!response.ok) throw new Error('Failed to save translations');
      toast({ title: 'Translations saved', kind: 'success' });
      await reload();
    } catch {
      toast({ title: 'Could not save translations', kind: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const updateField = (
    row: TranslationRow, locale: Locale, field: 'name' | 'description' | 'groupName', value: string
  ) => setChanges((previous) => ({
    ...previous,
    [row.id]: {
      ...(previous[row.id] ?? row.translations),
      [locale]: {
        ...(previous[row.id] ?? row.translations)?.[locale],
        [field]: value,
      },
    },
  }));

  if (loading) return <Spinner label="Loading translations..." />;

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <Link href="/admin/menu" className="text-sm underline">Back to menu management</Link>
        <h1 className="text-2xl font-semibold">Menu translations</h1>
        <p className="text-sm text-[#525252]">
          Add human-reviewed translations. Empty text falls back to the original restaurant-authored
          name, description or group label. Currency, pricing and tax are unchanged.
        </p>
      </div>
      {rows.map((row) => (
        <Card key={row.id} className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold text-sm break-words">
              {row.kind}: {row.groupName ? `${row.groupName} / ` : ''}{row.name}
            </h2>
            <Button loading={busyId === row.id} onClick={() => void save(row)}
              disabled={!changes[row.id]}>Save translations</Button>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {LOCALES.filter((locale) => locale !== 'en').map((locale) => {
              const values: { name?: string; description?: string; groupName?: string } =
                (changes[row.id] ?? row.translations)?.[locale] ?? {};
              return (
                <fieldset key={locale} className="space-y-3 rounded-lg border p-3 min-w-0">
                  <legend className="px-1 text-sm font-medium">{DISPLAY_NAMES[locale]}</legend>
                  <Input label="Name" value={values.name ?? ''}
                    onChange={(event) => updateField(row, locale, 'name', event.target.value)} />
                  {row.kind === 'customization' && (
                    <Input label="Customization group" value={values.groupName ?? ''}
                      onChange={(event) => updateField(row, locale, 'groupName', event.target.value)} />
                  )}
                  {row.kind !== 'customization' && (
                    <label className="block text-xs">
                      Description
                      <textarea className="mt-1 w-full rounded-lg border p-2 text-sm"
                        value={values.description ?? ''}
                        onChange={(event) => updateField(row, locale, 'description', event.target.value)}
                      />
                    </label>
                  )}
                </fieldset>
              );
            })}
          </div>
        </Card>
      ))}
      {rows.length === 0 && <p>No menu records found.</p>}
    </div>
  );
}
