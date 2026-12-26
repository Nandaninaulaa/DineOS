'use client';

import type { MenuTranslations } from '@/lib/i18n/locales';
import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';

export interface CartCustomization {
  translations?: MenuTranslations;
  id: string;
  groupName: string;
  optionType: 'VARIANT' | 'ADDON';
  name: string;
  priceDeltaPaise: number;
}

export interface CartMenuItem {
  translations?: MenuTranslations;
  id: string;
  categoryId?: string;
  name: string;
  pricePaise: number;
  dietaryType: 'VEG' | 'NON_VEG' | 'EGG' | 'VEGAN';
  imageUrl?: string | null;
  prepTimeMinutes: number;
}

export interface CartItem {
  id: string;
  menuItem: CartMenuItem;
  customizations: CartCustomization[];
  quantity: number;
  notes?: string;
}

interface CartContextType {
  items: CartItem[];
  sessionScopeKey: string | null;
  setSessionScope: (sessionId: string | null) => void;
  addItem: (item: Omit<CartItem, 'id'>) => void;
  removeItem: (cartItemId: string) => void;
  updateQuantity: (cartItemId: string, quantity: number) => void;
  updateItemNotes: (cartItemId: string, notes: string) => void;
  clearCart: () => void;
  replaceItems: (items: Omit<CartItem,'id'>[]) => void;
  subtotalPaise: number;
  itemCount: number;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

function storageKeyForScope(scope: string | null): string {
  return `restroos_cart_${scope || 'default'}`;
}

function readStoredCart(scope: string | null): CartItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.sessionStorage.getItem(storageKeyForScope(scope));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CartItem[]) : [];
  } catch {
    return [];
  }
}

function writeStoredCart(scope: string | null, items: CartItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(storageKeyForScope(scope), JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

function generateCartItemId(item: Omit<CartItem, 'id'>): string {
  const customKey = item.customizations
    .map((c) => c.id)
    .sort()
    .join('-');
  const noteKey = (item.notes || '').trim();
  return `${item.menuItem.id}::${customKey}::${noteKey}`;
}

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [sessionScopeKey, setSessionScopeKey] = useState<string | null>(null);
  const [items, setItems] = useState<CartItem[]>([]);

  const setSessionScope = useCallback(
    (nextScope: string | null) => {
      if (nextScope === sessionScopeKey) return;
      setSessionScopeKey(nextScope);
      setItems(readStoredCart(nextScope));
    },
    [sessionScopeKey]
  );

  const updateAndPersist = useCallback(
    (updater: (prev: CartItem[]) => CartItem[]) => {
      setItems((prev) => {
        const next = updater(prev);
        writeStoredCart(sessionScopeKey, next);
        return next;
      });
    },
    [sessionScopeKey]
  );

  const addItem = useCallback(
    (newItem: Omit<CartItem, 'id'>) => {
      const id = generateCartItemId(newItem);
      updateAndPersist((prev) => {
        const existing = prev.find((i) => i.id === id);
        if (existing) {
          return prev.map((i) =>
            i.id === id ? { ...i, quantity: i.quantity + newItem.quantity } : i
          );
        }
        return [...prev, { ...newItem, id }];
      });
    },
    [updateAndPersist]
  );

  const removeItem = useCallback(
    (cartItemId: string) => {
      updateAndPersist((prev) => prev.filter((i) => i.id !== cartItemId));
    },
    [updateAndPersist]
  );

  const updateQuantity = useCallback(
    (cartItemId: string, quantity: number) => {
      if (quantity <= 0) {
        updateAndPersist((prev) => prev.filter((i) => i.id !== cartItemId));
        return;
      }
      updateAndPersist((prev) =>
        prev.map((i) => (i.id === cartItemId ? { ...i, quantity } : i))
      );
    },
    [updateAndPersist]
  );

  const updateItemNotes = useCallback(
    (cartItemId: string, notes: string) => {
      updateAndPersist((prev) =>
        prev.map((i) => (i.id === cartItemId ? { ...i, notes } : i))
      );
    },
    [updateAndPersist]
  );

  const replaceItems = useCallback((next: Omit<CartItem,'id'>[]) => {
    updateAndPersist(() => next.map((item,index) => ({...item,id: generateCartItemId(item) + '::reorder-' + index})));
  }, [updateAndPersist]);

  const clearCart = useCallback(() => {
    updateAndPersist(() => []);
  }, [updateAndPersist]);

  const subtotalPaise = useMemo(() => {
    return items.reduce((sum, item) => {
      const delta = item.customizations.reduce((s, c) => s + c.priceDeltaPaise, 0);
      return sum + (item.menuItem.pricePaise + delta) * item.quantity;
    }, 0);
  }, [items]);

  const itemCount = useMemo(() => items.reduce((sum, i) => sum + i.quantity, 0), [items]);

  return (
    <CartContext.Provider
      value={{
        items,
        sessionScopeKey,
        setSessionScope,
        addItem,
        removeItem,
        updateQuantity,
        updateItemNotes,
        clearCart,
        replaceItems,
        subtotalPaise,
        itemCount,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used within CartProvider');
  return ctx;
}
