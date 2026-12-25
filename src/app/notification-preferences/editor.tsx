'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Card } from '@/components/ui/primitives';
import { CATEGORY_LABELS, categoriesForWorkflow, supportsSound,
  type Preferences, type EffectivePreferences, type Workflow, type Channel, type NotificationCategory } from '@/services/notifications/preferences';

interface Settings {
  defaults: EffectivePreferences;
  personal: Preferences;
  effective: EffectivePreferences;
  canManageDefaults: boolean;
}

function WorkflowEditor({ workflow, manage }: { workflow: Workflow; manage: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [scope, setScope] = useState<'personal' | 'defaults'>('personal');
  const [draft, setDraft] = useState<Preferences>({});
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);

  function apply(data: Settings, selected: 'personal' | 'defaults') {
    setSettings(data);
    setDraft(selected === 'personal' ? data.personal : data.defaults);
  }
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/notification-preferences?workflow=' + workflow, { cache: 'no-store', signal: controller.signal })
      .then(async res => { if (!res.ok) throw new Error(); return res.json() as Promise<Settings>; })
      .then(data => { if (!controller.signal.aborted) apply(data, 'personal'); })
      .catch(() => { if (!controller.signal.aborted) setMessage('Preferences could not be loaded.'); });
    return () => controller.abort();
  }, [workflow]);

  function changeScope(next: 'personal' | 'defaults') {
    setScope(next);
    setMessage('');
    if (settings) apply(settings, next);
  }
  function change(category: NotificationCategory, channel: Channel, value: string) {
    setDraft(old => {
      const entry = { ...old[category] };
      if (value === 'inherit') delete entry[channel];
      else entry[channel] = value === 'on';
      return { ...old, [category]: entry };
    });
  }
  async function save() {
    setSaving(true);
    setMessage('');
    try {
      const res = await fetch('/api/notification-preferences', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workflow, scope, preferences: draft }),
      });
      if (!res.ok) throw new Error();
      apply(await res.json() as Settings, scope);
      setMessage('Preferences saved.');
    } catch { setMessage('Preferences could not be saved.'); }
    finally { setSaving(false); }
  }
  return <Card className="space-y-4 p-5 text-[#171717]">
    {manage && <div className="flex gap-3 text-sm">
      <button type="button" onClick={() => changeScope('personal')} aria-pressed={scope === 'personal'} className="rounded border px-3 py-2">Personal</button>
      <button type="button" onClick={() => changeScope('defaults')} aria-pressed={scope === 'defaults'} className="rounded border px-3 py-2">Restaurant defaults</button>
    </div>}
    {settings && <>
      <p className="text-sm">Personal settings can inherit restaurant defaults. Critical payment failures and delayed-order alerts always remain visible. The operational boards always show their underlying work.</p>
      {categoriesForWorkflow(workflow).map(category => <div key={category} className="flex flex-wrap items-center justify-between gap-3 border-t py-3">
        <span className="font-medium">{CATEGORY_LABELS[category]}</span>
        {(['inApp', ...(supportsSound(workflow, category) ? ['sound' as const] : [])] as Channel[]).map(channel =>
          <label key={channel} className="text-sm">{channel === 'inApp' ? 'In-app' : 'Kitchen chime'}
            <select className="ml-2 rounded border p-2" value={draft[category]?.[channel] === undefined ? 'inherit' : draft[category]?.[channel] ? 'on' : 'off'}
              onChange={e => change(category, channel, e.target.value)}>
              {scope === 'personal' && <option value="inherit">Default ({settings.defaults[category][channel] ? 'on' : 'off'})</option>}
              <option value="on">On</option><option value="off">Off</option>
            </select>
          </label>)}
      </div>)}
      <button disabled={saving} onClick={() => void save()} className="rounded bg-[#171717] px-4 py-2 text-white disabled:opacity-50">Save preferences</button>
    </>}
    {message && <p role="status" className="text-sm">{message}</p>}
  </Card>;
}

export function NotificationPreferencesEditor({ workflows, manage, back }: { workflows: Workflow[]; manage: boolean; back: string }) {
  const [workflow, setWorkflow] = useState<Workflow>(workflows[0]);
  return <div className="mx-auto max-w-2xl space-y-5 p-5 text-[#171717]">
    <Link href={back} className="text-sm underline">Back to workspace</Link>
    <h1 className="text-2xl font-medium">Notification preferences</h1>
    {workflows.length > 1 && <div className="flex gap-2">
      {workflows.map(w => <button key={w} type="button" aria-pressed={w === workflow} onClick={() => setWorkflow(w)}
        className="rounded border px-3 py-2 text-sm">{w === 'KITCHEN' ? 'Kitchen' : 'Floor'}</button>)}
    </div>}
    <WorkflowEditor key={workflow} workflow={workflow} manage={manage} />
  </div>;
}

