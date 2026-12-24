'use client';

import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Loader2, X } from 'lucide-react';
import { cn } from '@/lib/utils';

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'dark' | 'outline' | 'ghost' | 'danger' | 'success';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
};

export function Button({
  variant = 'primary',
  size = 'md',
  loading,
  className,
  children,
  disabled,
  ...props
}: BtnProps) {
  const variants = {
    primary: 'bg-[#c2410c] text-white hover:bg-[#9a3412] disabled:bg-[#c2410c]/50',
    dark: 'bg-[#171717] text-white hover:bg-[#262626] disabled:bg-[#171717]/50',
    outline:
      'border border-[#171717]/15 bg-white text-[#171717] hover:bg-[#f4f4f5] disabled:opacity-50',
    ghost: 'text-[#525252] hover:bg-[#f4f4f5] hover:text-[#171717] disabled:opacity-50',
    danger: 'bg-[#dc2626] text-white hover:bg-[#b91c1c] disabled:bg-[#dc2626]/50',
    success: 'bg-[#16a34a] text-white hover:bg-[#15803d] disabled:bg-[#16a34a]/50',
  }[variant];

  const sizes = {
    sm: 'min-h-9 sm:min-h-8 px-3 py-1.5 text-xs rounded-lg',
    md: 'min-h-11 sm:min-h-10 px-4 py-2 text-sm rounded-lg',
    lg: 'min-h-12 sm:min-h-11 px-5 py-2.5 text-sm rounded-lg',
  }[size];

  return (
    <button
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex shrink-0 items-center justify-center gap-2 text-center leading-snug font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,transform] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c2410c]/40 active:scale-[0.98] disabled:cursor-not-allowed',
        variants,
        sizes,
        className
      )}
      {...props}
    >
      {loading && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" strokeWidth={1.75} />}
      {children}
    </button>
  );
}

export function Card({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        'rounded-xl border border-[#171717]/10 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)]',
        className
      )}
    >
      {children}
    </div>
  );
}

export function Input({
  label,
  error,
  hint,
  className,
  id,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & {
  label?: string;
  error?: string;
  hint?: string;
}) {
  const generatedId = React.useId();
  const inputId = id || generatedId;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;
  const describedBy = [ariaDescribedBy, error ? errorId : hint ? hintId : null]
    .filter(Boolean).join(' ') || undefined;

  return (
    <div className="space-y-1.5">
      {label && (
        <label htmlFor={inputId} className="block text-[13px] font-medium text-[#525252]">
          {label}
        </label>
      )}
      <input
        {...props}
        id={inputId}
        aria-invalid={error ? true : ariaInvalid}
        aria-describedby={describedBy}
        className={cn(
          'h-10 w-full rounded-lg border border-[#171717]/15 bg-white px-3 text-sm text-[#171717] placeholder:text-[#737373] transition-colors focus:border-[#c2410c] focus:outline-none focus:ring-2 focus:ring-[#c2410c]/15',
          error && 'border-[#dc2626]',
          className
        )}
      />
      {hint && !error && <p id={hintId} className="text-xs text-[#525252]">{hint}</p>}
      {error && <p id={errorId} className="text-xs text-[#b91c1c]">{error}</p>}
    </div>
  );
}

export function Select({
  label,
  error,
  className,
  id,
  children,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & {
  label?: string;
  error?: string;
}) {
  const generatedId = React.useId();
  const selectId = id || generatedId;
  const errorId = `${selectId}-error`;
  const describedBy = [ariaDescribedBy, error ? errorId : null]
    .filter(Boolean).join(' ') || undefined;

  return (
    <div className="space-y-1.5">
      {label && (
        <label htmlFor={selectId} className="block text-[13px] font-medium text-[#525252]">
          {label}
        </label>
      )}
      <select
        {...props}
        id={selectId}
        aria-invalid={error ? true : ariaInvalid}
        aria-describedby={describedBy}
        className={cn(
          'h-10 w-full rounded-lg border border-[#171717]/15 bg-white px-3 text-sm text-[#171717] transition-colors focus:border-[#c2410c] focus:outline-none focus:ring-2 focus:ring-[#c2410c]/15',
          error && 'border-[#dc2626]',
          className
        )}
      >
        {children}
      </select>
      {error && <p id={errorId} className="text-xs text-[#b91c1c]">{error}</p>}
    </div>
  );
}

export function Badge({
  tone = 'neutral',
  className,
  children,
}: {
  tone?: 'neutral' | 'green' | 'amber' | 'red' | 'blue' | 'accent';
  className?: string;
  children: React.ReactNode;
}) {
  const map = {
    neutral: 'bg-[#f4f4f5] text-[#525252] border-[#171717]/8',
    green: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    amber: 'bg-amber-50 text-amber-800 border-amber-200',
    red: 'bg-red-50 text-red-700 border-red-200',
    blue: 'bg-sky-50 text-sky-700 border-sky-200',
    accent: 'bg-orange-50 text-[#c2410c] border-orange-200',
  }[tone];

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium',
        map,
        className
      )}
    >
      {children}
    </span>
  );
}

export function Spinner({ label = 'Loading...' }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-16 text-[#737373]">
      <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin text-[#c2410c]" strokeWidth={1.75} />
      <p className="text-sm" role="status">{label}</p>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  subtitle,
  action,
}: {
  icon?: React.ReactNode;
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[#171717]/12 bg-white px-6 py-12 text-center">
      {icon && <div className="text-[#737373]">{icon}</div>}
      <h3 className="text-sm font-medium text-[#171717]">{title}</h3>
      {subtitle && <p className="max-w-sm text-xs text-[#737373]">{subtitle}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Modal({
  isOpen,
  onClose,
  title,
  description,
  children,
}: {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px] overscroll-contain overflow-hidden" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-lg max-h-[88dvh] overflow-y-auto overscroll-contain -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[#171717]/10 bg-white p-6 shadow-xl focus:outline-none">
          <div className="flex items-start justify-between gap-4">
            <div>
              {title ? (
                <Dialog.Title className="text-base font-semibold text-[#171717]">
                  {title}
                </Dialog.Title>
              ) : (
                <Dialog.Title className="sr-only">Dialog</Dialog.Title>
              )}
              {description ? (
                <Dialog.Description className="mt-1 text-xs text-[#737373]">
                  {description}
                </Dialog.Description>
              ) : (
                <Dialog.Description className="sr-only">Choose an option or close this dialog.</Dialog.Description>
              )}
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close dialog"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg p-1.5 text-[#525252] hover:bg-[#f4f4f5] hover:text-[#171717]"
              >
                <X className="h-4 w-4" strokeWidth={1.75} />
              </button>
            </Dialog.Close>
          </div>
          <div className="mt-4">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
