'use client';
import React, { createContext, useCallback, useContext, useState } from 'react';
import { CheckCircle2, XCircle, Info } from 'lucide-react';
type Toast = { id: number; title: string; msg?: string; kind: 'success' | 'error' | 'info' };
const Ctx = createContext<{ toast: (t: Omit<Toast, 'id'>) => void }>({ toast: () => {} });
export const useToast = () => useContext(Ctx);
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toast = useCallback((t: Omit<Toast, 'id'>) => {
    const id = Date.now() + Math.random();
    setToasts((p) => [...p, { ...t, id }]);
    setTimeout(() => setToasts((p) => p.filter((x) => x.id !== id)), 4500);
  }, []);
  return (
    <Ctx.Provider value={{ toast }}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2">
        {toasts.map((t) => (
          <div key={t.id} role={t.kind === 'error' ? 'alert' : 'status'} aria-atomic="true" className="flex gap-3 rounded-2xl border bg-white p-4 shadow-xl">
            {t.kind === 'success' && <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-green-600" />}
            {t.kind === 'error' && <XCircle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />}
            {t.kind === 'info' && <Info aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" />}
            <div className="min-w-0"><p className="text-sm font-bold text-stone-900">{t.title}</p>{t.msg && <p className="text-sm text-stone-700">{t.msg}</p>}</div>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
