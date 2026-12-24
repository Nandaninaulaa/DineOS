import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Dependency-free source-level regression guards for customer ordering a11y.
 * Not a replacement for runtime axe or human screen-reader verification.
 */
const source = (file: string) => readFileSync(path.join(process.cwd(), 'src', file), 'utf8');

describe('customer ordering accessibility contracts', () => {
  const shell = source('components/customer/CustomerShell.tsx');
  const menu = source('components/customer/CustomerMenuClient.tsx');
  const cart = source('app/customer/cart/page.tsx');
  const primitives = source('components/ui/primitives.tsx');
  const toasts = source('components/ui/Toast.tsx');
  const styles = source('app/globals.css');

  it('provides keyboard skip navigation and programmatic current-page information', () => {
    expect(shell).toContain('href="#customer-main"');
    expect(shell).toContain('id="customer-main"');
    expect(shell).toContain("aria-current={active ? 'page' : undefined}");
  });

  it('announces changing filter results and selection states without removing keyboard buttons', () => {
    expect(menu).toContain('aria-controls="customer-menu-results"');
    expect(menu).toContain('aria-live="polite"');
    expect(menu).toContain('aria-pressed={dietFilter === f.key}');
    expect(menu).toContain("aria-pressed={activeCategory === cat.id}");
    expect(menu).toContain("aria-pressed={selected}");
    expect(menu).toContain('type="button"');
  });

  it('validates option groups with an inline error announced and focused before return', () => {
    expect(menu).toContain('role="alert" id="customer-customization-error"');
    expect(menu).toContain('customErrorRef.current?.focus()');
    expect(menu).toContain('aria-describedby={customError ?');
    expect(menu).toContain('<fieldset key={groupName}');
    expect(menu).toContain('<legend');
    expect(menu).toContain('aria-invalid=');
  });

  it('exposes payment state and keeps the rejected order error in context', () => {
    expect(cart).toContain("aria-pressed={paymentMethod === 'CASH'}");
    expect(cart).toContain("aria-pressed={paymentMethod === 'UPI'}");
    expect(cart).toContain('id="cart-submit-error" role="alert"');
    expect(cart).toContain('submitErrorRef.current?.focus()');
    expect(cart).toContain('aria-describedby={submitError ?');
  });

  it('associates shared form hints and errors with their controls', () => {
    expect(primitives).toContain('aria-invalid={Boolean(error) || undefined}');
    expect(primitives).toContain('aria-describedby={describedBy}');
    expect(primitives).toContain('id={errorId}');
    expect(primitives).toContain('id={hintId}');
  });

  it('uses a proven focus-managed dialog and non-disruptive alert/status toasts', () => {
    expect(primitives).toContain('<Dialog.Root');
    expect(primitives).toContain('<Dialog.Title');
    expect(primitives).toContain('<Dialog.Description');
    expect(primitives).toContain('aria-label="Close dialog"');
    expect(toasts).toContain("role={t.kind === 'error' ? 'alert' : 'status'}");
    expect(toasts).toContain('aria-atomic="true"');
  });

  it('preserves high-visibility focus and a reduced-motion override', () => {
    expect(styles).toContain('.customer-a11y');
    expect(styles).toContain(':focus-visible');
    expect(styles).toContain('prefers-reduced-motion: reduce');
  });
});
