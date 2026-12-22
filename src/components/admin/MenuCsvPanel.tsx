'use client';

import React, { useRef, useState } from 'react';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import { Badge, Button, Card } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { MENU_CSV_MAX_BYTES } from '@/services/menu/csv';

interface PreviewRow {
  row: number;
  action: 'create' | 'update' | 'skip' | 'error';
  name: string;
  categoryName: string;
  errors: string[];
}

interface Preview {
  rows: PreviewRow[];
  summary: { create: number; update: number; skip: number; error: number; total: number };
}

interface ApplyReport {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  rows: Array<{ row: number; name: string; status: string; message?: string }>;
}

const ACTION_TONE = {
  create: 'green',
  update: 'accent',
  skip: 'neutral',
  error: 'red',
} as const;

/**
 * Bulk menu CSV: download template/export, upload a file, review the
 * row-level preview (create/update/skip/error), then confirm. Nothing is
 * written until "Confirm import" — and the server re-validates on apply.
 */
export function MenuCsvPanel({ onImported }: { onImported: () => void | Promise<void> }) {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [report, setReport] = useState<ApplyReport | null>(null);
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null);

  const download = async (kind: 'template' | 'export') => {
    let res: Response;
    try {
      res = await fetch(`/api/admin/menu/csv?download=${kind}`, { cache: 'no-store' });
    } catch {
      toast({ title: 'Download failed', msg: 'Network error, please try again.', kind: 'error' });
      return;
    }
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      toast({ title: 'Download failed', msg: json.error || 'Please try again.', kind: 'error' });
      return;
    }
    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition') || '';
    const filename = /filename="([^"]+)"/.exec(disposition)?.[1] || `dineos-menu-${kind}.csv`;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  };

  const post = async (mode: 'preview' | 'apply') => {
    setBusy(mode);
    try {
      const res = await fetch('/api/admin/menu/csv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv: csvText, mode }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({ title: 'CSV import failed', msg: json.error || 'Please try again.', kind: 'error' });
        return;
      }
      if (mode === 'preview') {
        setPreview(json.preview);
        setReport(null);
      } else {
        setReport(json.report);
        setPreview(null);
        toast({
          title: 'Import finished',
          msg: `${json.report.created} created, ${json.report.updated} updated, ${json.report.skipped} skipped, ${json.report.failed} failed.`,
          kind: json.report.failed > 0 ? 'error' : 'success',
        });
        await onImported();
      }
    } catch {
      toast({ title: 'CSV import failed', msg: 'Network error, please try again.', kind: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    // Same cap the server enforces, checked before reading the file into
    // memory so a huge pick can't freeze the tab.
    if (file.size > MENU_CSV_MAX_BYTES) {
      toast({
        title: 'CSV file is too large',
        msg: 'Import at most 500 dishes (1 MB) at a time.',
        kind: 'error',
      });
      return;
    }
    try {
      setCsvText(await file.text());
    } catch {
      toast({ title: 'Could not read that file', msg: 'Please try again.', kind: 'error' });
      return;
    }
    setFileName(file.name);
    setPreview(null);
    setReport(null);
  };

  const writable = preview ? preview.summary.create + preview.summary.update : 0;

  return (
    <Card className="p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-[#171717] flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4" strokeWidth={1.75} />
            Bulk import / export (CSV)
          </h2>
          <p className="text-xs text-[#525252] max-w-xl">
            Download the template (header only) or export the current menu, edit it in a
            spreadsheet, then upload it back. You will see a row-by-row preview before anything
            changes. Rows with an <code>item_id</code> update that dish; rows without one create a
            new dish and never overwrite an existing name. Columns: <code>category</code> must
            match an existing category, <code>name</code> and <code>price_inr</code> (rupees, up
            to 2 decimals) are required; <code>dietary_type</code> is VEG / NON_VEG / EGG / VEGAN,
            <code>prep_time_minutes</code> 0-240, and <code>is_available</code> /{' '}
            <code>is_popular</code> / <code>is_recommended</code> take true/false.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void download('template')}>
            <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
            Template
          </Button>
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void download('export')}>
            <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
            Export menu
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,text/csv"
          aria-label="Upload menu CSV file"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Reset so picking the same file again still fires onChange.
            e.target.value = '';
            void onFile(file);
          }}
        />
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => fileInputRef.current?.click()}>
          <Upload className="h-3.5 w-3.5" strokeWidth={1.75} />
          Choose CSV file
        </Button>
        {fileName && <span className="text-xs text-[#525252]">{fileName}</span>}
        <Button
          size="sm"
          disabled={!csvText || busy !== null}
          loading={busy === 'preview'}
          onClick={() => void post('preview')}
        >
          Preview import
        </Button>
        {preview && (
          <Button
            size="sm"
            variant="dark"
            disabled={writable === 0 || busy !== null}
            loading={busy === 'apply'}
            onClick={() => void post('apply')}
          >
            Confirm import ({writable} row{writable === 1 ? '' : 's'})
          </Button>
        )}
      </div>

      {preview && (
        <div className="space-y-2">
          <p className="text-xs text-[#525252]" role="status">
            {preview.summary.create} to create, {preview.summary.update} to update,{' '}
            {preview.summary.skip} skipped, {preview.summary.error} with errors — nothing has been
            saved yet.
          </p>
          <div className="max-h-72 overflow-auto rounded-lg border border-[#171717]/10">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#f4f4f5] text-[#525252]">
                <tr>
                  <th className="px-3 py-2 font-medium">Row</th>
                  <th className="px-3 py-2 font-medium">Action</th>
                  <th className="px-3 py-2 font-medium">Dish</th>
                  <th className="px-3 py-2 font-medium">Category</th>
                  <th className="px-3 py-2 font-medium">Notes</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={row.row} className="border-t border-[#171717]/8">
                    <td className="px-3 py-2 tabular-nums">{row.row}</td>
                    <td className="px-3 py-2">
                      <Badge tone={ACTION_TONE[row.action]}>{row.action}</Badge>
                    </td>
                    <td className="px-3 py-2">{row.name || '—'}</td>
                    <td className="px-3 py-2">{row.categoryName || '—'}</td>
                    <td className="px-3 py-2 text-[#525252]">{row.errors.join(' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {report && (
        <div className="space-y-1" role="status">
          <p className="text-xs font-medium text-[#171717]">
            Import report: {report.created} created, {report.updated} updated, {report.skipped}{' '}
            skipped, {report.failed} failed.
          </p>
          {report.rows
            .filter((row) => row.message)
            .map((row) => (
              <p key={row.row} className="text-xs text-[#525252]">
                Row {row.row} ({row.name || 'unnamed'}): {row.message}
              </p>
            ))}
        </div>
      )}
    </Card>
  );
}
