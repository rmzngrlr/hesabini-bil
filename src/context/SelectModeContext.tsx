import { createContext, useContext, useState, useRef, useCallback, useEffect, useMemo } from 'react';
import type { PointerEvent as RPE, MouseEvent as RME, ReactNode, HTMLAttributes } from 'react';

const LONG_PRESS_MS = 450; // basili tutma esigi
const MOVE_SLOP = 10;       // bu kadar kayinca (scroll niyeti) iptal

/** Bir sayfanin (kaynak) ortak secime ₺ katkisi: secili kalem adedi + net tutar. */
export interface SelectContribution { count: number; net: number; }

export interface SelectModeValue {
  active: boolean;
  count: number;
  isSelected: (id: string) => boolean;
  enter: (id: string) => void;
  toggle: (id: string) => void;
  exit: () => void;
  pressProps: (id: string, onTap?: () => void) => HTMLAttributes<HTMLElement>;
  /** Kaynak bazinda (ör. 'kk', 'nakit') ₺ katki yayinla; null/sifir => kaldirir. */
  setContribution: (source: string, c: SelectContribution | null) => void;
  /** Tum kaynaklarin ₺ toplami (adet + net). */
  total: SelectContribution;
}

const Ctx = createContext<SelectModeValue | null>(null);

/**
 * ORTAK (sayfalar arasi) "basili tutarak coklu secim" modu.
 *
 * Rotalarin USTUNDE durur: her korumali rota kendi BudgetProvider'ini sardigi icin
 * (App.tsx ProtectedRoute) navigasyonda remount olmaz; secim Borç <-> İşlemler gecisinde
 * korunur. Budget'a BAGIMLI DEGILDIR (yukarida, BudgetProvider'in disinda durur): yalniz
 * secili id Set'ini tutar. ₺ net toplami HER SAYFA kendi gorunur ₺ kalemlerinden hesaplayip
 * setContribution(kaynak, {count,net}) ile yayinlar; alt cubuk kaynaklari toplar.
 *
 * Kullanim: Borç (TUM kredi kartlari, 'kk') + İşlemler (Nakit, 'nakit') tek ₺ net toplamda
 * birlesir. Yemek Karti/fatura/doviz/altin bu ortak secime KATILMAZ (onlar sayfa-yerel
 * useSelectMode'da kalir). Geri-tus ile kapatma YOK (sayfalar-arasi kalici oldugu icin router
 * gecmisiyle cakismasin); kapatma yalniz ✕ ile ya da secim bosalinca.
 */
export function SelectModeProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [contributions, setContributions] = useState<Record<string, SelectContribution>>({});

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longFiredRef = useRef(false);
  const startRef = useRef<{ x: number; y: number } | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
  }, []);

  const exit = useCallback(() => {
    setActive(false);
    setSelected(prev => (prev.size ? new Set() : prev));
    setContributions(prev => (Object.keys(prev).length ? {} : prev));
  }, []);

  const enter = useCallback((id: string) => {
    try { navigator.vibrate?.(12); } catch { /* yok say */ }
    setActive(true);
    setSelected(new Set([id]));
  }, []);

  const toggle = useCallback((id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      if (next.size === 0) { setActive(false); setContributions({}); } // secim bitti -> moddan cik
      return next;
    });
  }, []);

  const isSelected = useCallback((id: string) => selected.has(id), [selected]);

  const setContribution = useCallback((source: string, c: SelectContribution | null) => {
    setContributions(prev => {
      const cur = prev[source];
      if (c == null || (c.count === 0 && c.net === 0)) {
        if (!cur) return prev;                 // zaten yok -> degisme (dongu yok)
        const next = { ...prev }; delete next[source]; return next;
      }
      if (cur && cur.count === c.count && cur.net === c.net) return prev; // ayni -> degisme
      return { ...prev, [source]: c };
    });
  }, []);

  const total = useMemo<SelectContribution>(() => {
    let count = 0, net = 0;
    for (const k in contributions) { count += contributions[k].count; net += contributions[k].net; }
    return { count, net };
  }, [contributions]);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const pressProps = useCallback((id: string, onTap?: () => void) => ({
    style: { touchAction: 'pan-y' as const, WebkitUserSelect: 'none' as const, userSelect: 'none' as const },
    onContextMenu: (e: RME) => { e.preventDefault(); },
    onPointerDown: (e: RPE) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      longFiredRef.current = false;
      startRef.current = { x: e.clientX, y: e.clientY };
      if (!active) {
        clearTimer();
        timerRef.current = setTimeout(() => { longFiredRef.current = true; enter(id); }, LONG_PRESS_MS);
      }
    },
    onPointerMove: (e: RPE) => {
      const s = startRef.current;
      if (!s) return;
      if (Math.abs(e.clientX - s.x) > MOVE_SLOP || Math.abs(e.clientY - s.y) > MOVE_SLOP) clearTimer();
    },
    onPointerUp: () => { clearTimer(); startRef.current = null; },
    onPointerCancel: () => { clearTimer(); startRef.current = null; },
    onClick: (e: RME) => {
      if (longFiredRef.current) { e.preventDefault(); e.stopPropagation(); longFiredRef.current = false; return; }
      if (active) { e.preventDefault(); e.stopPropagation(); toggle(id); return; }
      if (onTap) onTap();
    },
  }), [active, enter, toggle, clearTimer]);

  const value: SelectModeValue = {
    active, count: selected.size, isSelected, enter, toggle, exit, pressProps, setContribution, total,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSharedSelect(): SelectModeValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSharedSelect, SelectModeProvider icinde kullanilmali');
  return v;
}
