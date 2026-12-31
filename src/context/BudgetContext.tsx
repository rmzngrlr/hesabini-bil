import React, { createContext, useContext, useEffect, useState, useMemo, useRef, type ReactNode } from 'react';
import { getTodayStr, toLocalMonthStr, statementMonth, ccSettleDate } from '../lib/utils';
import type { BudgetState, FixedExpense, CustomIncome, DailyExpense, CCDebt, Installment, MonthlyHistory, GoldRecord, CreditCard } from '../types';
import { fetchWithAuth } from '../services/api';
import { startSync, stopSync } from '../services/sync';
import { useAuth } from './AuthContext';
import { ConfirmationModal } from '../components/ConfirmationModal';
import { buildSearchIndex, type SearchRecord } from '../lib/search';
import type { ReminderIntent } from '../services/push';

const getCurrentMonth = () => {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
};

/** Otomatik olusturulan sabit gider basliklari. Tek dogruluk kaynagi. */
export const RENT_AND_DUES_TITLE = 'Ev Kirası ve Aidat';
export const CC_DEBT_TITLE = 'Kredi Kartı Borcu (Geçen Ay)';

/**
 * Odenmedigi surece uyari verilecek sabit giderler.
 * Bunlarda tarih alani yoktur; ayin 1'inden itibaren odenmemisse uyari verilir.
 */
export const WARNED_FIXED_EXPENSE_TITLES = [RENT_AND_DUES_TITLE, CC_DEBT_TITLE];

/**
 * Coklu kredi karti. Bilanço/Varlıklarım TOPLAMI tek sayı gösterir; kart yalnız Borç
 * sayfasında gruplama + karta özel kesim günü içindir. Mevcut/legacy tek-kart verisi ve
 * kartId'siz tüm kayıtlar VARSAYILAN karta düşer.
 */
export const DEFAULT_CARD_ID = 'card-default';
export const makeDefaultCard = (cutoffDay: number | null = null) => ({ id: DEFAULT_CARD_ID, name: 'Kredi Kartım', color: '#378ADD', cutoffDay });
/** Bir borç/taksit/faturanın kart id'sini çözer (undefined/boş => varsayılan kart). */
export const resolveCardId = (cardId?: string | null): string => cardId || DEFAULT_CARD_ID;
/** Bir kartın etkin kesim günü: karta özel cutoffDay varsa o, yoksa global statementCutoffDay. */
export const cardCutoffOf = (cards: CreditCard[] | undefined, cardId: string | undefined | null, globalCutoff: number | null | undefined): number | null => {
  const c = (cards || []).find(x => x.id === resolveCardId(cardId));
  const cd = c && c.cutoffDay != null ? c.cutoffDay : (globalCutoff ?? null);
  return (cd && cd >= 1 && cd <= 31) ? cd : null;
};

/**
 * Bir sabit gider "odenmedi" uyarisi vermeli mi?
 * Tutar > 0 sarti onemli: 'Ev Kirasi ve Aidat' her ay 0 tutarla otomatik
 * acildigi icin, tutar girilmeden uyari vermek anlamsiz olurdu.
 * Kart cercevesi ve menu rozeti AYNI bu fonksiyonu kullanir.
 */
/** 'YYYY-MM' icin o ayin gun sayisi. new Date(y, m, 0) => o ayin son gunu. */
export const daysInMonth = (monthStr: string): number => {
  const [y, m] = monthStr.split('-').map(Number);
  return new Date(y, m, 0).getDate();
};

/**
 * 'YYYY-MM' icin Turkce ay adi (bas harfi buyuk).
 * Sabit dizi kullaniliyor: toLocaleDateString('tr-TR') ay adlarini kucuk harfle
 * dondurur ve bas harfi buyutmek Turkce'de ozel durumlar dogurabilir.
 */
const TR_MONTH_NAMES = [
  'Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran',
  'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'
];
export const monthNameTr = (monthStr: string): string => {
  const m = Number(monthStr.split('-')[1]);
  return TR_MONTH_NAMES[m - 1] ?? '';
};

/**
 * Gelecek ay icin ayrilan nakit harclik kalemini uretir.
 * Turetilmis satirdir; kaynagi futureData[ay].dailyAllowance'dir.
 * Eslesme BASLIGA gore degil isAllowance BAYRAGINA gore yapilir, boylece
 * baslik bilgilendirici olabilir ve degisse bile mantik bozulmaz.
 */
export const buildAllowanceExpense = (monthStr: string, daily: number): FixedExpense => {
  const days = daysInMonth(monthStr);
  return {
    id: `allowance-${monthStr}`,
    title: `${monthNameTr(monthStr)} Ayı Harçlığım (${daily.toLocaleString('tr-TR')} ₺/gün × ${days} gün)`,
    amount: daily * days,
    isPaid: false,
    isAllowance: true,
  };
};

export const isFixedExpenseOverdue = (e: FixedExpense): boolean =>
  WARNED_FIXED_EXPENSE_TITLES.includes(e.title)
  && !e.isPaid
  && (Number(e.amount) || 0) > 0;

const initialState: BudgetState = {
  version: 6,
  currentMonth: getCurrentMonth(),
  income: 0,
  rollover: 0,
  ykIncome: 0,
  ykRollover: 0,
  fixedExpenses: [],
  customIncomes: [],
  dailyExpenses: [],
  ccDebts: [],
  installments: [],
  creditCards: [makeDefaultCard()],
  history: [],
  futureData: {},
  showMealCard: true,
  showVault: true,
  lockPin: null,
  lockOnMobile: false,
  lockOnDesktop: false,
  lockRelockMinutes: 5,
};

/**
 * Bir taksitin k. ayinin odeme tarihini hesaplar.
 * startDate'in GUNU odeme gunu olarak kabul edilir (taksit 1'in ayindan
 * baslar, her taksit +1 ay). Ornek: startDate 2026-02-01, k=7 -> 2026-08-01.
 * startDate ISO ('...T...Z') veya 'YYYY-MM-DD' olabilir; sadece tarih kismi alinir.
 * startDate yoksa undefined doner (borc tarihsiz kalir, mevcut davranis korunur).
 */
export const installmentDate = (startDate: string | undefined, k: number): string | undefined => {
  if (!startDate) return undefined;
  const ymd = String(startDate).substring(0, 10);
  const [y, mo, d] = ymd.split('-').map(Number);
  if (!y || !mo) return undefined;
  const idx = (mo - 1) + (k - 1);
  const ny = y + Math.floor(idx / 12);
  const nm = ((idx % 12) + 12) % 12 + 1;
  const lastDay = new Date(ny, nm, 0).getDate();
  const nd = Math.min(d || 1, lastDay);
  return `${ny}-${String(nm).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
};

/**
 * Bir taksitin k. diliminin VARSAYILAN tutarı (A kuralı — kuruş dağıtımı).
 * Toplam (totalAmount) kuruşa çevrilip taksit sayısına bölünür; TAM bölünmeyen "artık" kuruş(lar)
 * İLK dilimlere birer birer dağıtılır. Böylece tüm dilimlerin toplamı DAİMA totalAmount'a eşittir
 * (ör. 4000/3 -> 1333,34 · 1333,33 · 1333,33). İşaret (borç negatif) korunur. k: 1-tabanlı.
 * NOT: Legacy taksitlerde totalAmount = monthlyAmount × count (tam bölünür) -> her dilim eşit döner,
 * yani geriye dönük uyumludur. Elle ay-bazlı override bu değeri EZER (çağıran kontrol eder).
 */
export const installmentSliceAmount = (
  inst: { totalAmount: number; installmentCount: number },
  k: number
): number => {
  const count = inst.installmentCount;
  if (!count || count < 1) return 0;
  const sign = inst.totalAmount < 0 ? -1 : 1;
  const totalKurus = Math.round(Math.abs(inst.totalAmount) * 100);
  const base = Math.floor(totalKurus / count);
  const rem = totalKurus - base * count;          // 0 … count-1 adet fazladan kuruş
  const kurus = base + (k <= rem ? 1 : 0);         // ilk `rem` dilime +1 kuruş
  return (sign * kurus) / 100;
};

/**
 * Bir taksitin İLK diliminin ekstre ayı (tarih + karta özel kesim). currentMonth'tan BAĞIMSIZ,
 * KARARLI: yalnız startDate + kartın kesim gününe bağlı. Taksit dilimlerinin hangi aya düşeceği
 * ve numarası (k = monthDiff(firstMonth, ay)+1) bundan türetilir — böylece ileri/geri başlangıçlı
 * taksitler doğru aya oturur (ör. 1 Kasım başlangıç -> #1 Kasım, cari ay Eylül'e değil).
 */
const installmentFirstMonth = (
  inst: Installment,
  cards: CreditCard[] | undefined,
  globalCutoff: number | null | undefined,
  fallbackMonth: string
): string => {
  // SABIT çapa: oluşturulurken saklanan startMonth. Kesim sonradan değişse/tarih eksik olsa da
  // kaymaz (çift-sayım ve tarihsiz-sonsuz-materyalize buglarını önler). Yoksa (legacy, migrasyon
  // öncesi) tarih+kesimden hesapla; migrasyon zaten hepsine startMonth yazar.
  if (inst.startMonth) return inst.startMonth;
  const cutoff = cardCutoffOf(cards, inst.cardId, globalCutoff);
  return statementMonth(installmentDate(inst.startDate, 1), cutoff) || fallbackMonth;
};

interface BudgetContextType {
  state: BudgetState;
  nextMonthState: BudgetState;
  viewDate: string;
  earliestAllowedMonth: string;
  setViewDate: (date: string) => void;
  addFixedExpense: (expense: Omit<FixedExpense, 'id' | 'isPaid'>) => void;
  toggleFixedExpense: (id: string) => void;
  deleteFixedExpense: (id: string) => void;
  // Belirli bir AYDAN (cari/gelecek) bir plan kalemini id ile siler (viewDate'ten BAĞIMSIZ).
  removePlanFromMonth: (id: string, month: string) => void;
  addCustomIncome: (income: Omit<CustomIncome, 'id'>) => void;
  deleteCustomIncome: (id: string) => void;
  updateCustomIncome: (id: string, income: Partial<CustomIncome>) => void;
  addDailyExpense: (expense: Omit<DailyExpense, 'id'>) => void;
  deleteDailyExpense: (id: string) => void;
  addCCDebt: (debt: Omit<CCDebt, 'id'>) => void;
  deleteCCDebt: (id: string) => void;
  /** Kredi kartı hesap kesim günü (1-31) veya kapalı (null). */
  statementCutoffDay: number | null;
  setStatementCutoffDay: (day: number | null) => void;
  addInstallment: (installment: Omit<Installment, 'id' | 'remainingInstallments'>) => void;
  deleteInstallment: (id: string) => void;
  /**
   * Ödenmiş KK faturasını sonradan taksitlendir (fatura "Ödendi" kalır, tek bill-cc yerine taksit
   * dilimleri çıkar). Geri alma: o planı deleteInstallment ile sil.
   */
  convertBillToInstallment: (billId: string, count: number, totalOverride?: number) => void;
  /**
   * Bir taksitin BELLİ bir aydaki tutarını elle değiştir (plan-modu ay-ay tablosu). Toplam SERBEST
   * (her ay bağımsız; fark otomatik dengelenmez). amount pozitif verilir (işaret içeride negatife
   * çevrilir); null => override'ı kaldır ve o ayı varsayılana (installmentSliceAmount) döndür.
   * Cari ay -> canlı ccDebt güncellenir; gelecek ay -> futureData[month].installmentOverrides.
   * Geçmiş (ödenmiş) ayları çağıran göndermez.
   */
  setInstallmentOverride: (instId: string, month: string, amount: number | null) => void;
  /** Kredi kartlari (coklu kart). Bilanço tek toplam; kart yalniz Borç sayfasi grubu. */
  creditCards: CreditCard[];
  addCreditCard: (name: string, opts?: { color?: string; cutoffDay?: number | null }) => void;
  updateCreditCard: (id: string, patch: Partial<CreditCard>) => void;
  deleteCreditCard: (id: string) => void;
  /** Kartın borcu/taksiti/KK-faturası var mı (silme engeli için). */
  isCardInUse: (id: string) => boolean;
  updateDailyExpense: (id: string, expense: Partial<DailyExpense>) => void;
  updateCCDebt: (id: string, debt: Partial<CCDebt>) => void;
  updateFixedExpense: (id: string, expense: Partial<FixedExpense>) => void;
  updateIncome: (amount: number) => void;
  // Gelir (ana ya da YK) degisikligini bulunulan ay dahil ileri `months` aya uygular.
  // months=1: yalniz bu ay (degisken). 6/12: maas/periyodik (bu ay + ilerleyen).
  applyIncomeChange: (field: 'income' | 'ykIncome', value: number, months: number) => void;
  updateRollover: (amount: number) => void;
  updateYkIncome: (amount: number) => void;
  updateYkRollover: (amount: number) => void;
  resetMonth: () => void;
  loadState: (newState: BudgetState) => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  showMealCard: boolean;
  toggleShowMealCard: () => void;
  showVault: boolean;
  toggleShowVault: () => void;
  // Hesap-bazli uygulama kilidi (tum cihazlarda senkron).
  lockPin: { salt: string; hash: string; len: number } | null;
  setLockPin: (rec: { salt: string; hash: string; len: number } | null) => void;
  lockOnMobile: boolean;
  setLockOnMobile: (v: boolean) => void;
  lockOnDesktop: boolean;
  setLockOnDesktop: (v: boolean) => void;
  lockRelockMinutes: number;
  setLockRelockMinutes: (n: number) => void;
  // Vault state & operations
  vaultRecords: GoldRecord[];
  allVaultRecords: GoldRecord[];
  /** Global arama indeksi (salt-okunur; realState + history + futureData + vaultRecords). */
  searchIndex: SearchRecord[];
  vaultOrder: string[];
  addVaultRecord: (record: Omit<GoldRecord, 'id'>) => Promise<number | undefined>;
  deleteVaultRecord: (id: number) => Promise<void>;
  updateVaultRecord: (id: number, record: Partial<GoldRecord>) => Promise<void>;
  acceptVaultRecord: (id: number) => Promise<void>;
  rejectVaultRecord: (id: number) => Promise<void>;
  resolveGoldOwner: (username: string) => Promise<{ isUser: boolean; isSelf: boolean }>;
  pendingIncomingGoldCount: number;
  updateVaultOrder: (order: string[]) => Promise<void>;
  updateAssetIncome: (assetType: string, amount: number) => void;
  updateAssetRollover: (assetType: string, amount: number) => void;
  activeCurrencies: string[];
  dueBillsCount: number;
  /** Ödenmemiş Kira / Kredi Kartı sayısı (Varlıklarım rozeti). */
  dueFixedExpensesCount: number;
  /** Otomatik ödenmiş, bildirimi kapatılmamış KK faturaları (bildirim kartı için). */
  autoPaidBills: FixedExpense[];
  /** Günü gelmiş, ekstre bildirimi henüz kapatılmamış KK borçları. */
  ccDueNotices: CCDebt[];
  ccDueNoticeCount: number;
  dismissCCDueNotice: (id: string) => void;
  /** Aynı faturaların sayısı (mavi bilgi rozeti için). */
  autoPaidBillsCount: number;
  /** Bir otomatik ödeme bildirimini kapatır (X). */
  dismissAutoPaidBill: (id: string) => void;
  /** Web Push için hesaplanan hatırlatıcılar (fatura/KK vadeleri). Sunucuya eşitlenir. */
  pushReminders: ReminderIntent[];
  /** Goruntulenen ay icin belirlenmis gunluk nakit harclik (yoksa 0). */
  dailyAllowance: number;
  updateDailyAllowance: (daily: number) => void;
  /** Yerel "bugün" (YYYY-MM-DD). Gece yarısı geçince canlı olarak güncellenir. */
  todayStr: string;
  askConfirmation: (message: string, title?: string) => Promise<boolean>;
  /** Tek-butonlu bilgi/uyari paneli (yerel alert() yerine). */
  askInfo: (message: string, title?: string) => Promise<void>;
}

const BudgetContext = createContext<BudgetContextType | undefined>(undefined);

export function generateId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).substring(2, 15);
}

// paymentLinkId'ye sahip TL cikisini (daily expense) tum kovalardan (bu ay + gecmis) siler.
// { state, historyChanged } doner; historyChanged true ise cagiran recalc etmelidir.
function removeLinkedDaily(state: BudgetState, linkId: string): { state: BudgetState; historyChanged: boolean } {
  let historyChanged = false;
  const newHistory = state.history.map(h => {
    const list = h.dailyExpenses || [];
    const filtered = list.filter(e => e.paymentLinkId !== linkId);
    if (filtered.length !== list.length) { historyChanged = true; return { ...h, dailyExpenses: filtered }; }
    return h;
  });
  const newDaily = state.dailyExpenses.filter(e => e.paymentLinkId !== linkId);
  return { state: { ...state, dailyExpenses: newDaily, history: newHistory }, historyChanged };
}

// removeLinkedDaily'nin TERSI: paymentLinkId'li KK odeme borcunu (ccDebt) tum kovalardan
// (bu ay + gelecek + gecmis) siler. TL cikisi silinince bagli odeme de gitsin diye (simetri).
function removeLinkedDebt(state: BudgetState, linkId: string): { state: BudgetState; historyChanged: boolean } {
  let historyChanged = false;
  const newHistory = state.history.map(h => {
    const list = h.ccDebts || [];
    const filtered = list.filter(d => d.paymentLinkId !== linkId);
    if (filtered.length !== list.length) { historyChanged = true; return { ...h, ccDebts: filtered }; }
    return h;
  });
  const newCcDebts = state.ccDebts.filter(d => d.paymentLinkId !== linkId);
  let futureData = state.futureData;
  for (const m of Object.keys(futureData)) {
    const fd = futureData[m];
    const list = fd?.ccDebts || [];
    const filtered = list.filter(d => d.paymentLinkId !== linkId);
    if (filtered.length !== list.length) { futureData = { ...futureData, [m]: { ...fd, ccDebts: filtered } }; }
  }
  return { state: { ...state, ccDebts: newCcDebts, history: newHistory, futureData }, historyChanged };
}

// paymentLinkId'ye sahip TL cikisini tum kovalardaki alanlariyla gunceller.
function patchLinkedDaily(state: BudgetState, linkId: string, patch: Partial<DailyExpense>): { state: BudgetState; historyChanged: boolean } {
  let historyChanged = false;
  const newHistory = state.history.map(h => {
    const list = h.dailyExpenses || [];
    let changed = false;
    const upd = list.map(e => { if (e.paymentLinkId === linkId) { changed = true; return { ...e, ...patch }; } return e; });
    if (changed) { historyChanged = true; return { ...h, dailyExpenses: upd }; }
    return h;
  });
  const newDaily = state.dailyExpenses.map(e => e.paymentLinkId === linkId ? { ...e, ...patch } : e);
  return { state: { ...state, dailyExpenses: newDaily, history: newHistory }, historyChanged };
}

// paymentLinkId'li yeni TL cikisini (odeme bacagini) dogru aya ekler (addDailyExpense ile ayni
// kovalama: gecmis ay -> ilgili history, yoksa olustur; aksi -> bu ay). { state, historyChanged }.
function addLinkedDaily(state: BudgetState, daily: DailyExpense, currentMonth: string): { state: BudgetState; historyChanged: boolean } {
  const targetMonth = (daily.date && String(daily.date).substring(0, 7)) || currentMonth;
  if (targetMonth < currentMonth) {
    const idx = state.history.findIndex(h => h.month === targetMonth);
    if (idx !== -1) {
      const newHistory = [...state.history];
      newHistory[idx] = { ...newHistory[idx], dailyExpenses: [...(newHistory[idx].dailyExpenses || []), daily] };
      return { state: { ...state, history: newHistory }, historyChanged: true };
    }
    const newMonth: MonthlyHistory = {
      month: targetMonth, income: 0, rollover: 0, ykIncome: 0, ykRollover: 0,
      fixedExpenses: [], customIncomes: [], dailyExpenses: [daily], ccDebts: [],
    };
    const newHistory = [...state.history, newMonth].sort((a, b) => a.month.localeCompare(b.month));
    return { state: { ...state, history: newHistory }, historyChanged: true };
  }
  return { state: { ...state, dailyExpenses: [...state.dailyExpenses, daily] }, historyChanged: false };
}

// Helper to add months to a date string YYYY-MM
function addMonths(dateStr: string, months: number): string {
  let [y, m] = dateStr.split('-').map(Number);
  m += months;
  while (m > 12) {
    m -= 12;
    y++;
  }
  while (m < 1) {
    m += 12;
    y--;
  }
  return `${y}-${String(m).padStart(2, '0')}`;
}

// Helper: Subtract months
function subtractMonths(dateStr: string, months: number): string {
    return addMonths(dateStr, -months);
}

// Helper: Calculate diff in months between two YYYY-MM strings
function monthDiff(d1: string, d2: string): number {
    const [y1, m1] = d1.split('-').map(Number);
    const [y2, m2] = d2.split('-').map(Number);
    return (y2 - y1) * 12 + (m2 - m1);
}

let globalVaultRecords: GoldRecord[] = [];

const isGoldType = (type: string) => {
  const lower = type.toLowerCase();
  const goldKeywords = ['gram', 'çeyrek', 'yarım', 'tam', 'ata', 'reşat', 'ayar', 'bilezik', 'altın', 'has', 'külçe'];
  return goldKeywords.some(kw => lower.includes(kw));
};

// Bir altin kaydinin ISTEYENIN toplamina girip girmedigi. Backend 'counts_for_me' isaretler
// (gercek sahip = accepted ? owner_user_id : user_id). Eski/isaretsiz kayitlar bugunku gibi sayilir.
const countsForMe = (r: GoldRecord) => r.counts_for_me !== false;

const getKasaSum = (records: GoldRecord[], type: string, filterFn: (date: string) => boolean) => {
  return records
    .filter(r => r.gold_type === type && filterFn(r.record_date))
    .reduce((sum, r) => {
      const amt = Number(r.amount);
      const tType = r.transaction_type || 'Birikim';
      if (tType === 'Birikim' || tType === 'Giriş' || tType === 'Bütçe Geliri') {
        return sum + amt;
      } else {
        return sum - amt;
      }
    }, 0);
};

const getCurrencyVaultExpenses = (records: GoldRecord[]): DailyExpense[] => {
  return (records || [])
    .filter(r => r && r.gold_type && !isGoldType(r.gold_type) && r.record_date && typeof r.record_date === 'string')
    .map(r => {
      const isExpense = r.transaction_type === 'Borç Verdim' || r.transaction_type === 'Bozdurma' || r.transaction_type === 'Çıkış';
      const amt = Number(r.amount);
      // Aciklama tutarliligi: not'ta "Kur:" yoksa ve "Alış Fiyatı: N" varsa Kur'u
      // (Alış Fiyatı / adet) hesaplayip basa ekle -> tum doviz kasa kayitlari ayni bicimde
      // ("(Kur: X TL) | Alış Fiyatı: ...") gorunur. Not zaten Kur iceriyorsa dokunulmaz.
      let note = r.note || '';
      const absAmt = Math.abs(amt) || 0;
      if (note && !/kur\s*:/i.test(note) && absAmt > 0) {
        const m = note.match(/Alış Fiyatı:\s*([\d.]+)/i);
        const cost = m ? parseFloat(m[1]) : NaN;
        if (!isNaN(cost) && cost > 0) {
          const kurStr = (cost / absAmt).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          note = `(Kur: ${kurStr}TL) | ${note}`;
        }
      }
      return {
        id: `vault-curr-${r.id}`,
        date: r.record_date,
        description: note ? `${r.owner}: ${note}` : r.owner || 'Kasa Kaydı',
        amount: isExpense ? -Math.abs(amt) : Math.abs(amt),
        type: r.gold_type
      };
    });
};

// Yonlendirilmis (ccStatementRouted) faturanin futureData'daki 'stmtbill-' kaydini siler.
const clearRoutedStmtBill = (
  futureData: BudgetState['futureData'],
  billId: string,
  routedMonth: string | undefined
): BudgetState['futureData'] => {
  if (!routedMonth) return futureData;
  const fd = futureData[routedMonth];
  const rid = `stmtbill-${billId}`;
  if (!fd || !(fd.ccDebts || []).some(d => d.id === rid)) return futureData;
  return { ...futureData, [routedMonth]: { ...fd, ccDebts: (fd.ccDebts || []).filter(d => d.id !== rid) } };
};

// Bir faturanin CC routing'ini (yeniden) hesaplar: once eski 'stmtbill-'i temizler; fatura
// ODENMIS bir KK faturasi VE ekstre ayi (statementMonth) cari aydan SONRAYSA yeni 'stmtbill-'
// ekler + ccStatementRouted set eder; aksi halde ccStatementRouted'u temizler.
const routePaidBill = (
  bill: FixedExpense,
  futureData: BudgetState['futureData'],
  cutoff: number | null | undefined,
  currentMonth: string
): { bill: FixedExpense; futureData: BudgetState['futureData'] } => {
  let fd = clearRoutedStmtBill(futureData, bill.id, bill.ccStatementRouted);
  // billInstallmentId set ise fatura taksitli -> stmtbill'e de yonlendirme (yuk taksitten gelir).
  const isDueKKBill = !!bill.isBill && bill.paymentMethod === 'KK' && !!bill.isPaid && !!bill.date && !bill.billInstallmentId;
  const sm = isDueKKBill ? (statementMonth(bill.date, cutoff) || currentMonth) : currentMonth;
  if (isDueKKBill && sm > currentMonth) {
    const rid = `stmtbill-${bill.id}`;
    const existing = fd[sm] || {};
    fd = { ...fd, [sm]: { ...existing, ccDebts: [...(existing.ccDebts || []), { id: rid, description: bill.title, amount: -Math.abs(bill.amount), date: bill.date, cardId: bill.cardId }] } };
    return { bill: { ...bill, ccStatementRouted: sm }, futureData: fd };
  }
  return { bill: { ...bill, ccStatementRouted: undefined }, futureData: fd };
};

const syncCCDebtsForList = (fixedExpenses: FixedExpense[], ccDebts: CCDebt[]): CCDebt[] => {
  // billInstallmentId set ise fatura taksitlendirilmis -> tek bill-cc URETME (yuk taksitten gelir).
  const activePaidBills = (fixedExpenses || []).filter(e => e.isBill && e.paymentMethod === 'KK' && e.isPaid && !e.ccStatementRouted && !e.billInstallmentId);
  const activeBillIds = new Set(activePaidBills.map(e => `bill-cc-${e.id}`));

  let updatedDebts = (ccDebts || []).filter(d => {
    if (!d.id.startsWith('bill-cc-')) return true;
    return activeBillIds.has(d.id);
  });

  activePaidBills.forEach(e => {
    const debtId = `bill-cc-${e.id}`;
    const existingIndex = updatedDebts.findIndex(d => d.id === debtId);

    if (existingIndex !== -1) {
      updatedDebts[existingIndex] = {
        ...updatedDebts[existingIndex],
        description: e.title,
        amount: -Math.abs(e.amount),
        date: e.date || updatedDebts[existingIndex].date || getTodayStr(),
        cardId: e.cardId // faturaya secilen kart
      };
    } else {
      updatedDebts.push({
        id: debtId,
        description: e.title,
        amount: -Math.abs(e.amount),
        date: e.date || getTodayStr(),
        cardId: e.cardId // faturaya secilen kart
      });
    }
  });

  return updatedDebts;
};

const syncDailyExpensesForList = (
  fixedExpenses: FixedExpense[],
  dailyExpenses: DailyExpense[],
  viewDate: string,
  currentMonth: string
): DailyExpense[] => {
  const activePaidBills = (fixedExpenses || []).filter(e => e.isBill && e.paymentMethod === 'NAKIT' && e.isPaid);
  const activeBillIds = new Set(activePaidBills.map(e => `bill-cash-${e.id}`));

  let updatedDaily = (dailyExpenses || []).filter(d => {
    if (!d.id.startsWith('bill-cash-')) return true;
    return activeBillIds.has(d.id);
  });

  activePaidBills.forEach(e => {
    const dailyId = `bill-cash-${e.id}`;
    const existingIndex = updatedDaily.findIndex(d => d.id === dailyId);

    if (existingIndex !== -1) {
      updatedDaily[existingIndex] = {
        ...updatedDaily[existingIndex],
        description: e.title,
        amount: -Math.abs(e.amount),
        date: e.date || updatedDaily[existingIndex].date || (viewDate === currentMonth ? getTodayStr() : `${viewDate}-01`)
      };
    } else {
      const today = getTodayStr();
      const targetDate = e.date || (viewDate === currentMonth ? today : `${viewDate}-01`);
      updatedDaily.push({
        id: dailyId,
        description: e.title,
        amount: -Math.abs(e.amount),
        type: 'NAKIT',
        date: targetDate
      });
    }
  });

  return updatedDaily;
};

const getActiveCurrencies = (state: BudgetState, vaultRecs: GoldRecord[]) => {
  const found = new Set<string>();
  
  // Scan vault records
  (vaultRecs || []).forEach(r => {
    if (!isGoldType(r.gold_type)) found.add(r.gold_type);
  });

  if (state) {
    // Scan current daily expenses
    (state.dailyExpenses || []).forEach(e => {
      if (e.type !== 'NAKIT' && e.type !== 'YK' && !isGoldType(e.type)) {
        found.add(e.type);
      }
    });

    // Scan history
    (state.history || []).forEach(h => {
      (h.dailyExpenses || []).forEach(e => {
        if (e.type !== 'NAKIT' && e.type !== 'YK' && !isGoldType(e.type)) {
          found.add(e.type);
        }
      });
      (h.fixedExpenses || []).forEach(e => {
        if (e.type === 'PLANNED_VAULT') {
          if (e.vault_gold_type && e.vault_gold_type !== 'NAKIT' && e.vault_gold_type !== 'YK' && !isGoldType(e.vault_gold_type)) {
            found.add(e.vault_gold_type);
          }
        } else if (e.type && e.type !== 'NAKIT' && e.type !== 'YK' && !isGoldType(e.type)) {
          found.add(e.type);
        }
      });
      (h.customIncomes || []).forEach(i => {
        if (i.type === 'PLANNED_VAULT') {
          if (i.vault_gold_type && i.vault_gold_type !== 'NAKIT' && i.vault_gold_type !== 'YK' && !isGoldType(i.vault_gold_type)) {
            found.add(i.vault_gold_type);
          }
        } else if (i.type && i.type !== 'NAKIT' && i.type !== 'YK' && !isGoldType(i.type)) {
          found.add(i.type);
        }
      });
    });

    // Scan current month fixed expenses and custom incomes
    (state.fixedExpenses || []).forEach(e => {
      if (e.type === 'PLANNED_VAULT') {
        if (e.vault_gold_type && e.vault_gold_type !== 'NAKIT' && e.vault_gold_type !== 'YK' && !isGoldType(e.vault_gold_type)) {
          found.add(e.vault_gold_type);
        }
      } else if (e.type && e.type !== 'NAKIT' && e.type !== 'YK' && !isGoldType(e.type)) {
        found.add(e.type);
      }
    });
    (state.customIncomes || []).forEach(i => {
      if (i.type === 'PLANNED_VAULT') {
        if (i.vault_gold_type && i.vault_gold_type !== 'NAKIT' && i.vault_gold_type !== 'YK' && !isGoldType(i.vault_gold_type)) {
          found.add(i.vault_gold_type);
        }
      } else if (i.type && i.type !== 'NAKIT' && i.type !== 'YK' && !isGoldType(i.type)) {
        found.add(i.type);
      }
    });

    // Scan future data
    Object.values(state.futureData || {}).forEach((f: any) => {
      if (f.fixedExpenses) {
        f.fixedExpenses.forEach((e: any) => {
          if (e.type === 'PLANNED_VAULT') {
            if (e.vault_gold_type && e.vault_gold_type !== 'NAKIT' && e.vault_gold_type !== 'YK' && !isGoldType(e.vault_gold_type)) {
              found.add(e.vault_gold_type);
            }
          } else if (e.type && e.type !== 'NAKIT' && e.type !== 'YK' && !isGoldType(e.type)) {
            found.add(e.type);
          }
        });
      }
      if (f.customIncomes) {
        f.customIncomes.forEach((i: any) => {
          if (i.type === 'PLANNED_VAULT') {
            if (i.vault_gold_type && i.vault_gold_type !== 'NAKIT' && i.vault_gold_type !== 'YK' && !isGoldType(i.vault_gold_type)) {
              found.add(i.vault_gold_type);
            }
          } else if (i.type && i.type !== 'NAKIT' && i.type !== 'YK' && !isGoldType(i.type)) {
            found.add(i.type);
          }
        });
      }
      if (f.assetBudgets) {
        Object.keys(f.assetBudgets).forEach(curr => {
          if (!isGoldType(curr)) found.add(curr);
        });
      }
    });
  }

  return Array.from(found);
};

/**
 * Bir ayin BITIS varlik/doviz bakiyelerini hesaplayip SONRAKI ayin rollover'ina tasir.
 * TL/YK'daki remainingCash/remainingYk mantiginin varlik karsiligidir; recalculateHistoryAndCurrent
 * (varlik dali) ile BIREBIR ayni formul. Ay-devri (fast-forward) ve resetMonth ayni yardimciyi
 * kullanir ki TL/YK ile varlik arasinda tekrar bir ayrisma olmasin (Dolar'in devirde kaybolma bug'i).
 * Yeni ayin income'i taze ay icin 0 (plan varsa plandan); rollover = onceki ayin bitis bakiyesi.
 */
function computeNextAssetBudgets(
  prev: BudgetState,
  plan?: { assetBudgets?: Record<string, { income: number; rollover: number }> }
): Record<string, { income: number; rollover: number }> {
  const currencies = new Set<string>(getActiveCurrencies(prev, globalVaultRecords));
  // getActiveCurrencies cari assetBudgets anahtarlarini taramaz; aktivitesi olmasa da
  // bakiyesi (rollover) tasinan bir dovizin dusmemesi icin onlari da ekle.
  Object.keys(prev.assetBudgets || {}).forEach(c => { if (!isGoldType(c)) currencies.add(c); });
  const out: Record<string, { income: number; rollover: number }> = {};
  currencies.forEach(curr => {
    const ab = prev.assetBudgets?.[curr];
    const startRollover = ab?.rollover || 0;
    const monthIncome = ab?.income || 0;
    const assetCustomIncome = (prev.customIncomes || [])
      .filter(i => i.type === curr).reduce((s, i) => s + i.amount, 0);
    const assetDailyIncome = (prev.dailyExpenses || [])
      .filter(e => e.type === curr && e.amount > 0).reduce((s, e) => s + e.amount, 0);
    const assetDailySpent = (prev.dailyExpenses || [])
      .filter(e => e.type === curr && e.amount < 0).reduce((s, e) => s + Math.abs(e.amount), 0);
    const assetFixedSpent = (prev.fixedExpenses || [])
      .filter(e => e.isPaid && e.type === curr && !e.isBill).reduce((s, e) => s + e.amount, 0);
    const remainingAsset = (startRollover + monthIncome + assetCustomIncome + assetDailyIncome) - (assetFixedSpent + assetDailySpent);
    const planIncome = plan?.assetBudgets?.[curr]?.income;
    out[curr] = {
      income: planIncome !== undefined ? planIncome : 0,
      rollover: remainingAsset > 0 ? remainingAsset : 0,
    };
  });
  return out;
}

// Helper: Recalculate all subsequent months (Ripple Effect)
function recalculateHistoryAndCurrent(state: BudgetState): BudgetState {
    const vaultExpenses = getCurrencyVaultExpenses(globalVaultRecords);

    const newState: BudgetState = { 
        ...state, 
        dailyExpenses: [
            ...(state.dailyExpenses || [])
                .filter(e => e && e.id && typeof e.id === 'string' && !e.id.startsWith('vault-curr-')),
            ...vaultExpenses.filter(e => e && e.date && typeof e.date === 'string' && e.date.startsWith(state.currentMonth))
        ],
        history: (state.history || []).map(hist => ({
            ...hist,
            dailyExpenses: [
                ...(hist.dailyExpenses || [])
                    .filter(e => e && e.id && typeof e.id === 'string' && !e.id.startsWith('vault-curr-')),
                ...vaultExpenses.filter(e => e && e.date && typeof e.date === 'string' && e.date.startsWith(hist.month))
            ]
        }))
    };

    // Sort history chronologically just in case
    newState.history.sort((a, b) => a.month.localeCompare(b.month));

    let runningRollover = 0;
    let runningYkRollover = 0;
    let runningCCDebt = 0;

    // Track running rollovers for other currencies
    const activeCurrencies = getActiveCurrencies(newState, globalVaultRecords);

    const runningAssetRollovers: Record<string, number> = {};

    // For the very first month, starting asset rollovers are computed from vault records before that month
    const firstMonth = newState.history.length > 0 ? newState.history[0].month : newState.currentMonth;
    activeCurrencies.forEach(curr => {
      runningAssetRollovers[curr] = getKasaSum(globalVaultRecords, curr, d => d < `${firstMonth}-01`);
    });

    for (let i = 0; i < newState.history.length; i++) {
        const hist = newState.history[i];
        hist.assetBudgets = hist.assetBudgets || {};

        // Apply starting rollovers from previous iteration
        if (i > 0) {
            hist.rollover = runningRollover;
            hist.ykRollover = runningYkRollover;

            activeCurrencies.forEach(curr => {
                hist.assetBudgets = hist.assetBudgets || {};
                hist.assetBudgets[curr] = {
                    income: hist.assetBudgets[curr]?.income || 0,
                    rollover: runningAssetRollovers[curr] || 0
                };
            });

            // Update CC Debt Fixed Expense for this month based on previous month's total debt
            // Filter out old debt
            hist.fixedExpenses = hist.fixedExpenses.filter(e => e.title !== CC_DEBT_TITLE);
            if (runningCCDebt > 0) {
                hist.fixedExpenses.push({
                    id: generateId(),
                    title: CC_DEBT_TITLE,
                    amount: runningCCDebt,
                    isPaid: true // Historical debts are assumed paid
                });
            }
        } else {
            // For the first history entry, set initial rollovers
            activeCurrencies.forEach(curr => {
                hist.assetBudgets = hist.assetBudgets || {};
                hist.assetBudgets[curr] = {
                    income: hist.assetBudgets[curr]?.income || 0,
                    rollover: runningAssetRollovers[curr] || 0
                };
            });
        }

        // Calculate end-of-month balances for hist
        // Nakit
        const cashSpent = hist.dailyExpenses
          .filter(e => e.type === 'NAKIT' && e.amount < 0)
          .reduce((sum, e) => sum + Math.abs(e.amount), 0);
        const cashDailyIncome = hist.dailyExpenses
          .filter(e => e.type === 'NAKIT' && e.amount > 0)
          .reduce((sum, e) => sum + e.amount, 0);
        const paidFixed = hist.fixedExpenses
          .filter(e => e.isPaid && (e.type === 'NAKIT' || !e.type) && !e.isBill)
          .reduce((sum, e) => sum + e.amount, 0);
        const customIncomeTotal = (hist.customIncomes || [])
          .filter(i => i.type === 'NAKIT' || !i.type)
          .reduce((sum, e) => sum + e.amount, 0);

        const totalCash = hist.income + hist.rollover + cashDailyIncome + customIncomeTotal;
        runningRollover = totalCash - (paidFixed + cashSpent);
        if (runningRollover < 0) runningRollover = 0;

        // YK
        const ykSpent = hist.dailyExpenses
          .filter(e => e.type === 'YK' && e.amount < 0)
          .reduce((sum, e) => sum + Math.abs(e.amount), 0);
        const ykDailyIncome = hist.dailyExpenses
          .filter(e => e.type === 'YK' && e.amount > 0)
          .reduce((sum, e) => sum + e.amount, 0);

        const totalYk = (hist.ykIncome || 0) + (hist.ykRollover || 0) + ykDailyIncome;
        runningYkRollover = totalYk - ykSpent;
        if (runningYkRollover < 0) runningYkRollover = 0;

        // Other active currencies
        activeCurrencies.forEach(curr => {
            const assetBudget = hist.assetBudgets?.[curr];
            const startRollover = assetBudget?.rollover || 0;
            const monthIncome = assetBudget?.income || 0;

            const kasaChanges = 0; // Vault currency records are merged into dailyExpenses

            const assetCustomIncome = (hist.customIncomes || [])
              .filter(i => i.type === curr)
              .reduce((sum, i) => sum + i.amount, 0);
            const assetDailyIncome = hist.dailyExpenses
              .filter(e => e.type === curr && e.amount > 0)
              .reduce((sum, e) => sum + e.amount, 0);
            const assetDailySpent = hist.dailyExpenses
              .filter(e => e.type === curr && e.amount < 0)
              .reduce((sum, e) => sum + Math.abs(e.amount), 0);
            const assetFixedSpent = hist.fixedExpenses
              .filter(e => e.isPaid && e.type === curr && !e.isBill)
              .reduce((sum, e) => sum + e.amount, 0);

            const totalAsset = startRollover + kasaChanges + monthIncome + assetCustomIncome + assetDailyIncome;
            const remainingAsset = totalAsset - (assetFixedSpent + assetDailySpent);
            runningAssetRollovers[curr] = remainingAsset > 0 ? remainingAsset : 0;
        });

        // CC Debt
        runningCCDebt = Math.abs(hist.ccDebts.reduce((sum, d) => sum + d.amount, 0));
    }

    // Finally, apply to Current Month
    newState.rollover = runningRollover;
    newState.ykRollover = runningYkRollover;
    newState.assetBudgets = newState.assetBudgets || {};
    activeCurrencies.forEach(curr => {
        newState.assetBudgets = newState.assetBudgets || {};
        newState.assetBudgets[curr] = {
            income: newState.assetBudgets[curr]?.income || 0,
            rollover: runningAssetRollovers[curr] || 0
        };
    });

    if (newState.history.length > 0) {
        // Propagate CC Debt to Current Month
        const existingCCDebtIdx = newState.fixedExpenses.findIndex(e => e.title === CC_DEBT_TITLE);
        if (runningCCDebt > 0) {
            if (existingCCDebtIdx !== -1) {
                newState.fixedExpenses[existingCCDebtIdx].amount = runningCCDebt;
            } else {
                newState.fixedExpenses.push({
                    id: generateId(),
                    title: CC_DEBT_TITLE,
                    amount: runningCCDebt,
                    isPaid: false // default false for current month
                });
            }
        } else {
            if (existingCCDebtIdx !== -1) {
                newState.fixedExpenses.splice(existingCCDebtIdx, 1);
            }
        }
    }

    return newState;
}

// Helper: Migrate State
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function migrateState(parsed: any): BudgetState {
    if (!parsed.version) {
      // Version 0 -> 1
      const migratedDailyExpenses = (parsed.dailyExpenses || []).map((ex: any) => ({
         ...ex,
         amount: ex.amount > 0 ? -ex.amount : ex.amount
      }));

      parsed.dailyExpenses = migratedDailyExpenses;
      parsed.version = 1;
    }

    if (parsed.version === 1) {
      // Version 1 -> 2
      parsed.currentMonth = initialState.currentMonth;
      parsed.installments = [];
      parsed.history = [];
      parsed.version = 2;
    }

    if (parsed.version === 2) {
      // Version 2 -> 3
      const migratedDebts = (parsed.ccDebts || []).map((d: any) => ({
        ...d,
        amount: d.amount > 0 ? -d.amount : d.amount
      }));

      const migratedInstallments = (parsed.installments || []).map((i: any) => ({
        ...i,
        monthlyAmount: i.monthlyAmount > 0 ? -i.monthlyAmount : i.monthlyAmount,
        totalAmount: i.totalAmount > 0 ? -i.totalAmount : i.totalAmount
      }));

      parsed = {
        ...initialState,
        ...parsed,
        ccDebts: migratedDebts,
        installments: migratedInstallments,
        version: 3
      };
    }

    if (parsed.version === 3) {
       // Version 3 -> 4
       parsed = {
         ...initialState,
         ...parsed,
         futureData: {},
         version: 4
       };
    }

    if (parsed.version === 4) {
      // Version 4 -> 5 (Cleanup duplicate CC debts from fixedExpenses)
      const ccDebtTitle = CC_DEBT_TITLE;
      const otherExpenses = (parsed.fixedExpenses || []).filter((e: any) => e.title !== ccDebtTitle);
      const ccDebts = (parsed.fixedExpenses || []).filter((e: any) => e.title === ccDebtTitle);

      let newFixedExpenses = otherExpenses;
      if (ccDebts.length > 0) {
         newFixedExpenses = [...otherExpenses, ccDebts[ccDebts.length - 1]];
      }

      parsed = {
        ...initialState,
        ...parsed,
        fixedExpenses: newFixedExpenses,
        version: 5
      };
    }

    if (parsed.version === 5) {
      parsed = {
        ...initialState,
        ...parsed,
        customIncomes: parsed.customIncomes || [],
        version: 6
      };
    }

    if (parsed.version === 6) {
      parsed = {
        ...parsed,
        version: 7
      };
    }

    if (parsed.version === 7) {
      // Version 7 -> 8: 'Ev Kirası' ve 'Aidat' tek kalemde birlestirilir.
      // Tutarlar toplanir; ikisi de odenmisse birlesik kalem odenmis sayilir.
      // Listedeki konum korunur (ilk eslesmenin yerine yazilir).
      const RENT = 'Ev Kirası';
      const DUES = 'Aidat';
      const MERGED = RENT_AND_DUES_TITLE;

      const mergeRentAndDues = (list: any): any => {
        if (!Array.isArray(list)) return list;
        const targets = list.filter((e: any) => e && (e.title === RENT || e.title === DUES));
        if (targets.length === 0) return list;

        const total = targets.reduce((sum: number, e: any) => sum + (Number(e.amount) || 0), 0);
        const allPaid = targets.every((e: any) => !!e.isPaid);

        let placed = false;
        const out: any[] = [];
        for (const e of list) {
          if (e && (e.title === RENT || e.title === DUES)) {
            if (!placed) {
              out.push({ ...e, title: MERGED, amount: total, isPaid: allPaid });
              placed = true;
            }
            // sonraki eslesmeler duser
          } else {
            out.push(e);
          }
        }
        return out;
      };

      parsed.fixedExpenses = mergeRentAndDues(parsed.fixedExpenses);

      if (Array.isArray(parsed.history)) {
        parsed.history = parsed.history.map((h: any) => (
          h ? { ...h, fixedExpenses: mergeRentAndDues(h.fixedExpenses) } : h
        ));
      }

      if (parsed.futureData && typeof parsed.futureData === 'object') {
        Object.keys(parsed.futureData).forEach((key) => {
          const fd = parsed.futureData[key];
          if (fd && Array.isArray(fd.fixedExpenses)) {
            fd.fixedExpenses = mergeRentAndDues(fd.fixedExpenses);
          }
        });
      }

      parsed.version = 8;
    }

    // Unconditional cleanup of PLANNED_VAULT daily expenses
    if (parsed) {
      if (parsed.dailyExpenses) {
        parsed.dailyExpenses = parsed.dailyExpenses.filter((e: any) => e.type !== 'PLANNED_VAULT');
      }
      if (parsed.history && Array.isArray(parsed.history)) {
        parsed.history = parsed.history.map((h: any) => {
          if (h.dailyExpenses) {
            return {
              ...h,
              dailyExpenses: h.dailyExpenses.filter((e: any) => e.type !== 'PLANNED_VAULT')
            };
          }
          return h;
        });
      }
    }

    // UI tercihlerini (Yemek Karti / Kasa goster) tarayici -> HESAP'a bir kere tasima:
    // hesap state'inde tanimli degilse mevcut tarayici tercihini al; sonra hesaba senkronlanir.
    if (parsed && parsed.showMealCard === undefined) {
      try { parsed.showMealCard = localStorage.getItem('settings_showMealCard') !== 'false'; } catch { parsed.showMealCard = true; }
    }
    if (parsed && parsed.showVault === undefined) {
      try { parsed.showVault = localStorage.getItem('settings_showVault') !== 'false'; } catch { parsed.showVault = true; }
    }

    // Coklu kredi karti gecisi (idempotent): kartlar yoksa VARSAYILAN karti olustur (kesim
    // gunu mevcut global statementCutoffDay'den) ve kartId'siz tum borc/taksit + gecmis/gelecek
    // aylardaki ccDebts'leri varsayilana ata. Boylece eski tek-kart verisi kaybolmaz.
    if (parsed && (!Array.isArray(parsed.creditCards) || parsed.creditCards.length === 0)) {
      const oldGlobalCutoff = parsed.statementCutoffDay ?? null;
      parsed.creditCards = [makeDefaultCard(oldGlobalCutoff)];
      // Kesim gunu artik KARTA OZEL. Eski global default karta tasindi; global null'lanir ki
      // "Kesim yok" secilen kartlar gercekten routing yapmasin (takvim ayi kalir).
      parsed.statementCutoffDay = null;
      const tagCard = (arr: any) => { if (Array.isArray(arr)) arr.forEach((d: any) => { if (d && !d.cardId) d.cardId = DEFAULT_CARD_ID; }); };
      tagCard(parsed.ccDebts);
      tagCard(parsed.installments);
      if (Array.isArray(parsed.history)) parsed.history.forEach((h: any) => tagCard(h && h.ccDebts));
      if (parsed.futureData && typeof parsed.futureData === 'object') {
        Object.values(parsed.futureData).forEach((f: any) => tagCard(f && f.ccDebts));
      }
    }

    // Taksit startMonth geri-doldur (idempotent): startMonth yoksa, mevcut countdown'dan (kalan
    // dilim) ILK dilim ayini geri-insa et -> startMonth = currentMonth - (count - remaining). Boylece
    // eski taksitlerin yerlesimi AYNEN korunur ve bundan sonra startMonth SABIT capa olur.
    if (parsed && Array.isArray(parsed.installments) && parsed.currentMonth) {
      parsed.installments.forEach((inst: any) => {
        if (inst && !inst.startMonth) {
          const count = Number(inst.installmentCount) || 0;
          const remaining = Number(inst.remainingInstallments);
          const elapsed = Number.isFinite(remaining) ? Math.max(0, count - remaining) : 0;
          inst.startMonth = addMonths(parsed.currentMonth, -elapsed);
        }
      });
    }

    return { ...initialState, ...parsed };
}

export const BudgetProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const isInitialMount = useRef(true);
  const [isLoading, setIsLoading] = useState(true);

  const [confirmState, setConfirmState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    variant: 'confirm' | 'info';
    resolve: ((value: boolean) => void) | null;
  } | null>(null);

  const askConfirmation = (message: string, title = 'Emin misiniz?'): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      setConfirmState({
        isOpen: true,
        title,
        message,
        variant: 'confirm',
        resolve,
      });
    });
  };

  // Tek-butonlu bilgi/uyari paneli (yerel alert() yerine uygulama-ici tutarli mesaj).
  const askInfo = (message: string, title = 'Bilgi'): Promise<void> => {
    return new Promise<void>((resolve) => {
      setConfirmState({
        isOpen: true,
        title,
        message,
        variant: 'info',
        resolve: () => resolve(),
      });
    });
  };

  const handleConfirm = () => {
    if (confirmState?.resolve) {
      confirmState.resolve(true);
    }
    setConfirmState(null);
  };

  const handleCancel = () => {
    if (confirmState?.resolve) {
      confirmState.resolve(false);
    }
    setConfirmState(null);
  };

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const stored = localStorage.getItem('theme');
      if (stored === 'dark' || stored === 'light') return stored;
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  const { isAuthenticated, hasVault } = useAuth();
  const [vaultRecords, setVaultRecords] = useState<GoldRecord[]>([]);
  const [vaultOrder, setVaultOrder] = useState<string[]>([]);

  // Update module-level variable for recalculateHistoryAndCurrent.
  // Recalc/rollover TOPLAMLARI icin yalnizca BENIM sayilan altinlarim (emanet-kabul edilenler
  // dusulur, bana-kabul edilenler eklenir). Doviz kayitlari her zaman sayilir -> etkilenmez.
  useEffect(() => {
    globalVaultRecords = vaultRecords.filter(countsForMe);
  }, [vaultRecords]);

  // Tuketicilere verilen 'vaultRecords' = toplama giren alt kume (drop-in: tum kart/toplam/tespit
  // otomatik dogru). Emanet/gelen kayitlar ayrica 'allVaultRecords' ile (yeni UI icin) sunulur.
  const countedVaultRecords = useMemo(() => vaultRecords.filter(countsForMe), [vaultRecords]);

  // Bana emanet edilen, henuz kabul/ret verilmemis altin sayisi (bildirim rozeti icin).
  const pendingIncomingGoldCount = useMemo(
    () => vaultRecords.filter(r => r.relation === 'incoming' && r.owner_status === 'pending').length,
    [vaultRecords]
  );

  const loadVaultRecords = async () => {
    if (!isAuthenticated || !hasVault) return;
    try {
      const res = await fetchWithAuth('/vault');
      if (res.ok) {
        const data = await res.json();
        const cleanRecords = (data.records || []).filter((r: any) => r.gold_type !== 'PLANNED_VAULT');
        setVaultRecords(cleanRecords);
        // globalVaultRecords'u SENKRON guncelle: hemen ardindan calisan recalculateHistoryAndCurrent
        // (or. addVaultRecord icinde) taze kayitlari gorsun. Aksi halde doviz kasa kaydi (vault-curr)
        // bayat globalVaultRecords ile turetilemez ve Islemler/Bilanco'da gorunmez. useEffect (satir ~991)
        // yine calisir ama render sonrasi; bu satir setState commit'ini beklemeden tutarliligi saglar.
        globalVaultRecords = cleanRecords.filter(countsForMe);
        if (data.vaultOrder && Array.isArray(data.vaultOrder)) {
          setVaultOrder(data.vaultOrder);
        }
      }
    } catch (err) {
      console.error("Error loading vault records", err);
    }
  };

  useEffect(() => {
    if (isAuthenticated && hasVault) {
      loadVaultRecords();
    }
  }, [isAuthenticated, hasVault]);

  const addVaultRecord = async (record: Omit<GoldRecord, 'id'>): Promise<number | undefined> => {
    try {
      const res = await fetchWithAuth('/vault', {
        method: 'POST',
        body: JSON.stringify(record)
      });
      if (!res.ok) throw new Error('Kayıt eklenemedi.');
      let newId: number | undefined;
      try { newId = (await res.json())?.id; } catch { /* yanıt gövdesi yoksa yoksay */ }
      await loadVaultRecords();
      setRealState(prev => recalculateHistoryAndCurrent(prev));
      return newId;
    } catch (err) {
      console.error(err);
      throw err;
    }
  };

  const deleteVaultRecord = async (id: number) => {
    try {
      // Find the record before deleting it so we can clean up daily expenses
      const recordToDelete = vaultRecords.find(r => r.id === id);

      const res = await fetchWithAuth(`/vault/${id}`, {
        method: 'DELETE'
      });
      if (!res.ok) throw new Error('Kayıt silinemedi.');
      await loadVaultRecords();

      if (recordToDelete) {
        // If we deleted a vault record, find and delete the associated daily expenses
        setRealState(prev => {
          const updatedState = { ...prev };
          const goldAmount = Number(recordToDelete.amount);

          const isGoldMatch = (exp: DailyExpense) =>
            exp.date === recordToDelete.record_date &&
            exp.type === recordToDelete.gold_type &&
            Math.abs(exp.amount) === goldAmount &&
            exp.description.startsWith(`Kime Ait: ${recordToDelete.owner}`);

          const isTLMatch = (exp: DailyExpense) =>
            exp.date === recordToDelete.record_date &&
            exp.type === 'NAKIT' &&
            (exp.description.startsWith(`Altın Alımı: ${goldAmount} ${recordToDelete.gold_type}`) ||
             exp.description.startsWith(`Altın Satışı: ${goldAmount} ${recordToDelete.gold_type}`));


          // Remove from current month
          updatedState.dailyExpenses = updatedState.dailyExpenses.filter(exp => !isGoldMatch(exp) && !isTLMatch(exp));

          // Remove from history
          updatedState.history = updatedState.history.map(h => ({
            ...h,
            dailyExpenses: h.dailyExpenses.filter(exp => !isGoldMatch(exp) && !isTLMatch(exp))
          }));

          return recalculateHistoryAndCurrent(updatedState);
        });

        // Safe API call outside the setState updater
        setRealState(current => {
          fetchWithAuth('/budget', {
             method: 'POST',
             body: JSON.stringify(current)
          }).catch(console.error);
          return current;
        });
      } else {
        setRealState(prev => recalculateHistoryAndCurrent(prev));
      }

    } catch (err) {
      console.error(err);
      throw err;
    }
  };

  const updateVaultRecord = async (id: number, record: Partial<GoldRecord>) => {
    try {
      const res = await fetchWithAuth(`/vault/${id}`, {
        method: 'PUT',
        body: JSON.stringify(record)
      });
      if (!res.ok) throw new Error('Kayıt güncellenemedi.');
      await loadVaultRecords();
      setRealState(prev => recalculateHistoryAndCurrent(prev));
    } catch (err) {
      console.error(err);
      throw err;
    }
  };

  // Bana emanet edilen altini kabul/reddet (yalnizca sahip, pending iken). Kabul -> benim
  // toplamima gecer; ret -> ekleyende kalir, listemden duser.
  const acceptVaultRecord = async (id: number) => {
    try {
      const res = await fetchWithAuth(`/vault/${id}/accept`, { method: 'POST' });
      if (!res.ok) throw new Error('Kayıt kabul edilemedi.');
      await loadVaultRecords();
      setRealState(prev => recalculateHistoryAndCurrent(prev));
    } catch (err) {
      console.error(err);
      throw err;
    }
  };

  const rejectVaultRecord = async (id: number) => {
    try {
      const res = await fetchWithAuth(`/vault/${id}/reject`, { method: 'POST' });
      if (!res.ok) throw new Error('Kayıt reddedilemedi.');
      await loadVaultRecords();
      setRealState(prev => recalculateHistoryAndCurrent(prev));
    } catch (err) {
      console.error(err);
      throw err;
    }
  };

  // Form icin: yazilan owner kayitli kullanici mi / ben miyim?
  const resolveGoldOwner = async (username: string): Promise<{ isUser: boolean; isSelf: boolean }> => {
    try {
      const res = await fetchWithAuth(`/vault/resolve-owner?username=${encodeURIComponent(username)}`);
      if (!res.ok) return { isUser: false, isSelf: false };
      return await res.json();
    } catch {
      return { isUser: false, isSelf: false };
    }
  };

  const updateVaultOrder = async (order: string[]) => {
    try {
      setVaultOrder(order); // Optimistic
      const res = await fetchWithAuth('/vault/order', {
        method: 'PUT',
        body: JSON.stringify({ order })
      });
      if (!res.ok) throw new Error('Sıralama güncellenemedi.');
    } catch (err) {
      console.error(err);
      await loadVaultRecords();
      throw err;
    }
  };

  const updateAssetIncome = (assetType: string, amount: number) => {
    setRealState(prev => {
      if (viewDate === prev.currentMonth) {
        const assetBudgets = { ...prev.assetBudgets };
        assetBudgets[assetType] = {
          income: amount,
          rollover: assetBudgets[assetType]?.rollover || 0
        };
        return recalculateHistoryAndCurrent({ ...prev, assetBudgets });
      } else if (viewDate > prev.currentMonth) {
        const future = prev.futureData[viewDate] || {};
        const assetBudgets = { ...future.assetBudgets };
        assetBudgets[assetType] = {
          income: amount,
          rollover: assetBudgets[assetType]?.rollover || 0
        };
        return {
          ...prev,
          futureData: {
            ...prev.futureData,
            [viewDate]: { ...future, assetBudgets }
          }
        };
      }
      return prev;
    });
  };

  const updateAssetRollover = (assetType: string, amount: number) => {
    setRealState(prev => {
      if (viewDate === prev.currentMonth) {
        const assetBudgets = { ...prev.assetBudgets };
        assetBudgets[assetType] = {
          income: assetBudgets[assetType]?.income || 0,
          rollover: amount
        };
        return recalculateHistoryAndCurrent({ ...prev, assetBudgets });
      }
      return prev;
    });
  };

  const [realState, setRealState] = useState<BudgetState>(initialState);
  // Global arama indeksi: SALT-OKUNUR, yalniz veri degisince (realState/vaultRecords) yeniden
  // kurulur. Sorgu bu memoya DAHIL DEGIL — filtreleme tuketen bilesende debounce ile yapilir.
  const searchIndex = useMemo(() => buildSearchIndex(realState, vaultRecords), [realState, vaultRecords]);

  const [viewDate, setViewDate] = useState<string>(getCurrentMonth());

  const [loadError, setLoadError] = useState<string | null>(null);

  // Canlı senkron: uzaktan (başka cihaz) gelen değişikliği UYGULARKEN kendi
  // POST'umuzu bastırır. Aksi halde uzaktan çekilen veri tekrar sunucuya
  // yazılır -> karşı cihaza echo -> sonsuz döngü olur.
  const applyingRemoteRef = useRef(false);

  // Fetch initial state from server when authenticated
  useEffect(() => {
    if (isAuthenticated) {
      setIsLoading(true);
      setLoadError(null);
      fetchWithAuth('/budget')
        .then(async res => {
          if (!res.ok) {
            if (res.status === 404) {
               // New user, no data yet. That's fine, we use initialState
               return null;
            }
            throw new Error(`Server returned ${res.status}`);
          }
          return res.json();
        })
        .then(async data => {
          if (data) {
             // Load vault records first to ensure globalVaultRecords is set before migrateState/recalculate
             if (hasVault) {
               const vaultRes = await fetchWithAuth('/vault');
               if (vaultRes.ok) {
                 const vaultData = await vaultRes.json();
                 const cleanRecords = (vaultData.records || []).filter((r: any) => r.gold_type !== 'PLANNED_VAULT');
                 setVaultRecords(cleanRecords);
                 globalVaultRecords = cleanRecords.filter(countsForMe);

                 // Delete corrupt vault records from database
                 const corruptRecords = (vaultData.records || []).filter((r: any) => r.gold_type === 'PLANNED_VAULT');
                 for (const r of corruptRecords) {
                   if (r.id) {
                     fetchWithAuth(`/vault/${r.id}`, { method: 'DELETE' }).catch(err => console.error(err));
                   }
                 }

                 if (vaultData.vaultOrder && Array.isArray(vaultData.vaultOrder)) {
                   setVaultOrder(vaultData.vaultOrder);
                 }
               }
             }
             const migrated = migrateState(data);
             setRealState(recalculateHistoryAndCurrent(migrated));
             setViewDate(migrated.currentMonth || getCurrentMonth());
          }
          setIsLoading(false);
        })
        .catch(err => {
          console.error("Failed to load budget data from server", err);
          setLoadError("Sunucu ile iletişim kurulamadı. Verileriniz korunması için uygulama durduruldu.");
        });
    }
  }, [isAuthenticated, hasVault]);

  const earliestAllowedMonth = useMemo(() => {
      const historyMonths = realState.history.map(h => h.month);
      const allMonths = [realState.currentMonth, ...historyMonths];
      const minMonth = allMonths.reduce((min, m) => m < min ? m : min, allMonths[0]);
      // Allow going one month before the earliest data
      return subtractMonths(minMonth, 1);
  }, [realState.history, realState.currentMonth]);

  // Auto-Reset Month Logic (Operates on realState)
  useEffect(() => {
    const actualCurrentMonth = getCurrentMonth();

    // Only trigger if we moved FORWARD in time.
    // If user changes system clock backwards, do nothing.
    if (realState.currentMonth && actualCurrentMonth > realState.currentMonth) {
       // Also snap the viewDate to the new actual month if it was pointing to the old current month
       if (viewDate === realState.currentMonth) {
           setViewDate(actualCurrentMonth);
       }

       setRealState(prevState => {
        // Fast-forward catch-up loop
        // We process all missing months sequentially to ensure correct rollover
        // without causing a React render cascade or infinite loops.
        let currentState = { ...prevState };

        while (currentState.currentMonth < actualCurrentMonth) {
            const prev = currentState;

            const ykSpent = prev.dailyExpenses
              .filter(e => e.type === 'YK' && e.amount < 0)
              .reduce((sum, e) => sum + Math.abs(e.amount), 0);
        const ykDailyIncome = prev.dailyExpenses
          .filter(e => e.type === 'YK' && e.amount > 0)
          .reduce((sum, e) => sum + e.amount, 0);
        const totalYk = (prev.ykIncome || 0) + (prev.ykRollover || 0) + ykDailyIncome;
        const remainingYk = totalYk - ykSpent;

        const cashSpent = prev.dailyExpenses
          .filter(e => e.type === 'NAKIT' && e.amount < 0)
          .reduce((sum, e) => sum + Math.abs(e.amount), 0);
        const cashDailyIncome = prev.dailyExpenses
          .filter(e => e.type === 'NAKIT' && e.amount > 0)
          .reduce((sum, e) => sum + e.amount, 0);
        const paidFixed = prev.fixedExpenses
          .filter(e => e.isPaid && (e.type === 'NAKIT' || !e.type) && !e.isBill)
          .reduce((sum, e) => sum + e.amount, 0);
        const customIncomeTotal = (prev.customIncomes || []).reduce((sum, e) => sum + e.amount, 0);
        const totalCash = prev.income + prev.rollover + cashDailyIncome + customIncomeTotal;
        const remainingCash = totalCash - (paidFixed + cashSpent);

        const totalCCDebt = Math.abs(prev.ccDebts.reduce((sum, d) => sum + d.amount, 0));

        const historyEntry: MonthlyHistory = {
          month: prev.currentMonth || getCurrentMonth(),
          income: prev.income,
          rollover: prev.rollover,
          ykIncome: prev.ykIncome,
          ykRollover: prev.ykRollover,
          fixedExpenses: prev.fixedExpenses,
          customIncomes: prev.customIncomes,
          dailyExpenses: prev.dailyExpenses,
          ccDebts: prev.ccDebts,
          assetBudgets: prev.assetBudgets,
        };

        const nextMonthDebts: CCDebt[] = [];
        const nextMonthStr = addMonths(prev.currentMonth || getCurrentMonth(), 1);
        // Taksit dilimini TARIHE gore uret: sonraki ayin dilim no'su k = monthDiff(firstMonth, nextMonth)+1.
        // 1<=k<=count ise o dilimi materyalize et; remaining = count - gecen (max 0) -> bitince duser,
        // henuz baslamamis gelecek plan korunur (k<1 -> borc yok ama remaining>0).
        const nextMonthInstallments = prev.installments.map(inst => {
           const first = installmentFirstMonth(inst, prev.creditCards, prev.statementCutoffDay, prev.currentMonth);
           const off = monthDiff(first, nextMonthStr);
           const k = off + 1;
           if (k >= 1 && k <= inst.installmentCount) {
             nextMonthDebts.push({
               id: generateId(),
               description: `${inst.description} (${k}/${inst.installmentCount})`,
               amount: installmentSliceAmount(inst, k), // A kurali: kurus-dagitimli dilim tutari
               date: installmentDate(inst.startDate, k),
               cardId: inst.cardId,
               installmentId: inst.id,
               currentInstallment: k,
               totalInstallments: inst.installmentCount
             });
           }
           return { ...inst, remainingInstallments: inst.installmentCount - Math.max(0, off) };
        }).filter(inst => inst.remainingInstallments > 0);

        // New Fixed Expenses list
        // 1. Start with defaults (Rent, Dues) as 0, similar to projection logic
        let nextFixedExpenses: FixedExpense[] = [
            { id: generateId(), title: RENT_AND_DUES_TITLE, amount: 0, isPaid: false }
        ];

        // 2. Check for Future Plan (Overrides)
        const futurePlan = prev.futureData[nextMonthStr] || {};

        if (futurePlan.fixedExpenses) {
            // Nakit harclik kalemi burada "cozulur": aya gecildiginde gider olmaktan
            // cikar, tutari kendiliginden Kalan Turk Lirasi'na doner. Planlanan
            // fixedExpenses'a sizmis bir kopyasi olsa bile burada elenir.
            nextFixedExpenses = futurePlan.fixedExpenses
                .filter(e => !e.isAllowance)
                .map(e => ({ ...e, isPaid: false }));
        }

        // Ev Kirası ve Aidat HEP TAŞINIR: yeni ayın tutarı = o ay için plan (futurePlan.rentDues) varsa o;
        // yoksa eski liste-üstü override (>0); o da yoksa önceki ayın kira/aidatı. Projeksiyondaki
        // runningRentDues ile AYNI sonuç → "projeksiyonda gördüğün = ay gelince aldığın". isPaid taşınmaz.
        const prevRentDues = (prev.fixedExpenses.find(e => e.title === RENT_AND_DUES_TITLE)?.amount) || 0;
        let carriedRentDues = prevRentDues;
        if (futurePlan.rentDues !== undefined) {
            carriedRentDues = futurePlan.rentDues;
        } else {
            const storedRD = (futurePlan.fixedExpenses || []).find(e => e.title === RENT_AND_DUES_TITLE);
            if (storedRD && storedRD.amount > 0) carriedRentDues = storedRD.amount;
        }
        const ffRdIdx = nextFixedExpenses.findIndex(e => e.title === RENT_AND_DUES_TITLE);
        if (ffRdIdx !== -1) {
            nextFixedExpenses[ffRdIdx] = { ...nextFixedExpenses[ffRdIdx], amount: carriedRentDues, isPaid: false };
        } else {
            nextFixedExpenses.unshift({ id: generateId(), title: RENT_AND_DUES_TITLE, amount: carriedRentDues, isPaid: false });
        }

        // 3. Self-healing: Inject any missing bills into nextFixedExpenses
        (prev.fixedExpenses || []).forEach(e => {
            if (e.isBill) {
                const exists = nextFixedExpenses.some(ne => ne.title === e.title && ne.isBill);
                if (!exists) {
                    nextFixedExpenses.push({
                        id: generateId(),
                        title: e.title,
                        amount: 0,
                        isPaid: false,
                        isBill: true,
                        paymentMethod: e.paymentMethod || 'NAKIT',
                        type: e.type
                    });
                }
            }
        });

        // 3. Handle CC Debt (Calculated + Adjustment)
        // Check if there is an adjustment in the plan
        const ccDebtAdjustment = futurePlan.ccDebtAdjustment || 0;
        const finalCCDebt = totalCCDebt + ccDebtAdjustment;

        // Check if "Kredi Kartı Borcu (Geçen Ay)" is already in the list (e.g. from plan)
        const hasCCDebt = nextFixedExpenses.some(e => e.title === CC_DEBT_TITLE);

        if (!hasCCDebt && (finalCCDebt > 0 || ccDebtAdjustment !== 0)) {
             nextFixedExpenses.push({
                id: generateId(),
                title: CC_DEBT_TITLE,
                amount: finalCCDebt > 0 ? finalCCDebt : 0,
                isPaid: false
             });
        } else if (hasCCDebt) {
             // If it exists (user override in plan), we might want to update it with the REAL total?
             // If the user modified it in the plan, they modified the AMOUNT.
             // But in `updateFixedExpense`, we stored the ADJUSTMENT.
             // So if `futurePlan.fixedExpenses` contains the debt item, it contains the *Projected* amount at that time.
             // But now `totalCCDebt` (Real) might be different from `lastMonthCCDebt` (Projected).
             // So we should re-calculate using the adjustment.

             // Remove the static entry from the plan and inject the dynamic one
             nextFixedExpenses = nextFixedExpenses.filter(e => e.title !== CC_DEBT_TITLE);

             if (finalCCDebt > 0 || ccDebtAdjustment !== 0) {
                 nextFixedExpenses.push({
                    id: generateId(),
                    title: CC_DEBT_TITLE,
                    amount: finalCCDebt > 0 ? finalCCDebt : 0,
                    isPaid: false
                 });
             }
        }

        // 4. Handle Future Manual Debts (Add to CC Debts list)
        // If the user added manual CC debts in the future month, they are in `futurePlan.ccDebts`.
        // We need to append them to `nextMonthDebts` (which currently contains installments).
        if (futurePlan.ccDebts) {
            // Need to generate new IDs or keep existing?
            // Usually keeping IDs is fine, but they might conflict if we are not careful.
            // `futurePlan.ccDebts` are independent.
            nextMonthDebts.push(...futurePlan.ccDebts);
        }

        // 5. Apply Installment Overrides from Plan
        if (futurePlan.installmentOverrides) {
             nextMonthDebts.forEach(debt => {
                 if (debt.installmentId && futurePlan.installmentOverrides![debt.installmentId] !== undefined) {
                     debt.amount = futurePlan.installmentOverrides![debt.installmentId];
                 }
             });
        }

        // 6. Merge planned income if available.
        // Tasimali maas: 'variable' (degisken) override kalici tabana YAZILMAZ -> taban (prev.income)
        // korunur; override'siz veya maas override'li ay tabani surdurur/gunceller.
        const finalIncome = (futurePlan.income !== undefined && futurePlan.incomeKind !== 'variable') ? futurePlan.income : prev.income;
        const finalYkIncome = futurePlan.ykIncome !== undefined ? futurePlan.ykIncome : prev.ykIncome;

        currentState = {
          ...prev,
          version: 5,
          currentMonth: nextMonthStr,
          income: finalIncome,
          ykIncome: finalYkIncome,
          history: [...prev.history, historyEntry],
          installments: nextMonthInstallments,
          ccDebts: nextMonthDebts,
          dailyExpenses: [],
          fixedExpenses: nextFixedExpenses,
          // Ek gelir (CustomIncome) AYA OZELDIR, devrolmaz. Projeksiyon (computeDerivedState)
          // gelecek ayi 'future.customIncomes || []' sayar; canli devir de AYNISINI yapmali:
          // onceki ayin ek gelirlerini '...prev' ile tasima, o ay icin planlanmis olani (varsa) al.
          // Aksi halde "projeksiyonda yok ama ay gelince beliriyor" tutarsizligi olurdu.
          customIncomes: futurePlan.customIncomes || [],
          rollover: remainingCash > 0 ? remainingCash : 0,
          ykRollover: remainingYk > 0 ? remainingYk : 0,
          // Varlik/doviz bitis bakiyesini de sonraki aya tasi (TL/YK ile ayni; Dolar kaybi bug'i).
          assetBudgets: computeNextAssetBudgets(prev, futurePlan),
        };
      }
      return currentState;
     });
    }
  }, [realState.currentMonth]);

  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }

    // Uzaktan uygulanan değişiklik: bir kez POST'u atla (echo/döngü engeli).
    if (applyingRemoteRef.current) {
      applyingRemoteRef.current = false;
      return;
    }

    // Skip sync if we are just loading from the server
    if (isLoading || !isAuthenticated) return;

    const syncState = async () => {
      try {
        await fetchWithAuth('/budget', {
          method: 'POST',
          body: JSON.stringify(realState)
        });
      } catch (e) {
        console.error("Failed to sync budget data to server", e);
      }
    };

    // Debounce the sync to avoid spamming the server
    const timeoutId = setTimeout(syncState, 500);
    return () => clearTimeout(timeoutId);
  }, [realState, isAuthenticated, isLoading]);

  // --- Cihazlar arası canlı senkron (SSE) ---------------------------------
  // Başka bir cihaz veri değiştirince sunucu "değişti" der; burada ilgili veriyi
  // bir kez çekip realState'e uygularız. Her şey realState'ten türediği için tüm
  // ekranlar otomatik güncellenir. viewDate'e DOKUNMAYIZ (kullanıcının baktığı ay
  // kaymasın) ve isLoading'i değiştirmeyiz (ilk yükleme akışı ayrı).
  const reloadRef = useRef<(scope: 'budget' | 'vault' | 'all') => Promise<void>>(async () => {});
  reloadRef.current = async (scope) => {
    try {
      if ((scope === 'vault' || scope === 'all') && hasVault) {
        await loadVaultRecords();
        if (scope === 'vault') {
          // Vault kayıtları değişti -> türetilmiş değerleri (Kasa/Bilanço) tazele.
          applyingRemoteRef.current = true;
          setRealState(prev => recalculateHistoryAndCurrent(prev));
        }
      }
      if (scope === 'budget' || scope === 'all') {
        const res = await fetchWithAuth('/budget');
        if (res.ok) {
          const data = await res.json();
          if (data) {
            const migrated = migrateState(data);
            applyingRemoteRef.current = true;
            setRealState(recalculateHistoryAndCurrent(migrated));
          }
        }
        // 404 (henüz veri yok) -> yoksay
      }
    } catch (e) {
      console.error('Canlı senkron tazeleme hatası', e);
    }
  };

  // Gelen olayları 400ms birleştir: üst üste gelen event/yakalama tek GET'e düşsün.
  const reloadDebounceRef = useRef<number | null>(null);
  const pendingScopeRef = useRef<'budget' | 'vault' | 'all' | null>(null);
  const scheduleReloadRef = useRef<(scope: 'budget' | 'vault' | 'all') => void>(() => {});
  scheduleReloadRef.current = (scope) => {
    const prev = pendingScopeRef.current;
    pendingScopeRef.current = !prev ? scope : prev === scope ? scope : 'all';
    if (reloadDebounceRef.current != null) return;
    reloadDebounceRef.current = window.setTimeout(() => {
      const s = pendingScopeRef.current || 'all';
      pendingScopeRef.current = null;
      reloadDebounceRef.current = null;
      void reloadRef.current(s);
    }, 400);
  };

  // İlk yükleme bitince (isLoading false) akışı başlat; çıkışta/kapanışta durdur.
  useEffect(() => {
    if (!isAuthenticated || isLoading) return;
    startSync(ev => scheduleReloadRef.current((ev.scope as 'budget' | 'vault' | 'all') || 'all'));
    return () => stopSync();
  }, [isAuthenticated, isLoading]);

  useEffect(() => {
    localStorage.setItem('theme', theme);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    // Tarayici cubugu rengi de temayla senkron kalsin (index.html ilk yuklemede,
    // burasi in-app degistirmede).
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#020817' : '#ffffff');
  }, [theme]);

  // Projection Logic
  // Projeksiyon mantigi targetMonth parametresiyle (icerde viewDate golgelenir): hem goruntulenen
  // ay (derivedState) hem de bir sonraki ay (nextMonthDerived = "Reel TL") icin yeniden kullanilir.
  const computeDerivedState = (targetMonth: string): BudgetState => {
    const viewDate = targetMonth;
    if (viewDate === realState.currentMonth) {
        return realState;
    }

    if (viewDate < realState.currentMonth) {
        // History View
        const hist = realState.history.find(h => h.month === viewDate);
        if (hist) {
            return {
                ...realState,
                ...hist,
                currentMonth: viewDate,
                installments: [],
                futureData: {},
            };
        }
        return realState;
    }

    // Future Projection

    // 1. Calculate running rollovers starting from the current month's actual ending balances
    let runningProjRollover = 0;
    let runningProjYkRollover = 0;
    const runningProjAssetBudgets: Record<string, { income: number; rollover: number }> = {};

    const currentFixedTotal = realState.fixedExpenses.filter(e => e.isPaid && (e.type === 'NAKIT' || !e.type) && !e.isBill).reduce((sum, e) => sum + e.amount, 0);
    const currentCustomIncomes = realState.customIncomes.filter(i => i.type === 'NAKIT' || !i.type).reduce((sum, i) => sum + i.amount, 0);
    const totalCashResources = realState.income + realState.rollover + currentCustomIncomes;

    const cashExpenses = realState.dailyExpenses.filter(e => e.type === 'NAKIT' || !e.type);
    const ykExpenses = realState.dailyExpenses.filter(e => e.type === 'YK');

    const totalCashDaily = Math.abs(cashExpenses.filter(e => e.amount < 0).reduce((sum, e) => sum + e.amount, 0));
    const totalCashDailyIncome = cashExpenses.filter(e => e.amount > 0).reduce((sum, e) => sum + e.amount, 0);

    const totalYkDaily = Math.abs(ykExpenses.filter(e => e.amount < 0).reduce((sum, e) => sum + e.amount, 0));
    const totalYkDailyIncome = ykExpenses.filter(e => e.amount > 0).reduce((sum, e) => sum + e.amount, 0);

    runningProjRollover = totalCashResources + totalCashDailyIncome - currentFixedTotal - totalCashDaily;
    if (runningProjRollover < 0) runningProjRollover = 0;

    runningProjYkRollover = (realState.ykIncome + realState.ykRollover + totalYkDailyIncome) - totalYkDaily;
    if (runningProjYkRollover < 0) runningProjYkRollover = 0;

    const activeCurrencies = getActiveCurrencies(realState, globalVaultRecords);

    activeCurrencies.forEach(curr => {
        const assetBudget = realState.assetBudgets?.[curr];
        const startRollover = assetBudget?.rollover || 0;
        const monthInc = assetBudget?.income || 0;

        const kasaChanges = 0; // Vault currency records are merged into dailyExpenses

        const assetCustomIncome = realState.customIncomes
          .filter(i => i.type === curr)
          .reduce((sum, i) => sum + i.amount, 0);
        const assetDailyIncome = realState.dailyExpenses
          .filter(e => e.type === curr && e.amount > 0)
          .reduce((sum, e) => sum + e.amount, 0);
        const assetDailySpent = realState.dailyExpenses
          .filter(e => e.type === curr && e.amount < 0)
          .reduce((sum, e) => sum + Math.abs(e.amount), 0);
        const assetFixedSpent = realState.fixedExpenses
          .filter(e => e.isPaid && e.type === curr && !e.isBill)
          .reduce((sum, e) => sum + e.amount, 0);

        const totalAsset = startRollover + kasaChanges + monthInc + assetCustomIncome + assetDailyIncome;
        const remainingAsset = totalAsset - (assetFixedSpent + assetDailySpent);
        runningProjAssetBudgets[curr] = {
            income: realState.assetBudgets?.[curr]?.income || 0,
            rollover: remainingAsset > 0 ? remainingAsset : 0
        };
    });

    // 2. Initial CC Debt (from current month) — onumuzdeki ayin "Gecen Ay" gideri icin
    // cari ayin TAM kart ekstresi tahmini: tum kart harcamalari (gunu gelmis + GELMEMIS)
    // + odenmemis KK faturalari (gunu gelince karta dusecek). NOT: Borc sayfasi ve Bilanco
    // "Toplam KK Borcu" karti "su ana kadar olusan"i gosterir; onlar bu hesaba dahil DEGIL.
    // Odenmemis KK faturalari, KESIM GUNUNE gore hangi ekstreye dusuyorsa o ekstrenin
    // "Gecen Ay"ina gitmeli: cari ay (Agustos) ekstresi -> Eylul "Gecen Ay" (tohum);
    // kesimden sonrakiler (Eylul ekstresi) -> Ekim "Gecen Ay" (dongude eklenir).
    const cutoff = realState.statementCutoffDay;
    const nextMonth = addMonths(realState.currentMonth, 1);
    const unpaidKKBillItems = realState.fixedExpenses.filter(e => e.isBill && e.paymentMethod === 'KK' && !e.isPaid);
    const billStmtMonth = (e: FixedExpense) => statementMonth(e.date, cardCutoffOf(realState.creditCards, e.cardId, cutoff)) || realState.currentMonth;
    const currentStatementBillsSum = unpaidKKBillItems
      .filter(e => billStmtMonth(e) === realState.currentMonth)
      .reduce((sum, e) => sum + Math.abs(e.amount), 0);
    const nextStatementBillsSum = unpaidKKBillItems
      .filter(e => billStmtMonth(e) === nextMonth)
      .reduce((sum, e) => sum + Math.abs(e.amount), 0);
    let lastMonthCCDebt = Math.abs(realState.ccDebts.reduce((sum, d) => sum + d.amount, 0)) + currentStatementBillsSum;

    // Iterate intervening months
    let iterMonth = addMonths(realState.currentMonth, 1);

    // Tasimali maas: son MAAS (kalici) gelir ileriye tasinir; override'i olmayan ay,
    // onceki ayin maas tabanini surdurur (eski tabana geri DONMEZ). 'variable' (degisken)
    // override yalniz kendi ayinda gecerlidir, tasinmaz. Tanimsiz incomeKind (eski kayit) = maas.
    // YK geliri hep maastir -> tasir.
    let runningIncome = realState.income;
    let runningYk = realState.ykIncome;
    // Ev Kirası ve Aidat: YK gibi HEP TAŞINIR. Bu ayın (realState) tutarından başla; gelecek bir ayda
    // yeni değer girilirse tabanı günceller ve sonraki aylara sürer. Bkz. runningRentDues kullanımı.
    let runningRentDues = (realState.fixedExpenses.find(e => e.title === RENT_AND_DUES_TITLE)?.amount) || 0;

    while (iterMonth <= viewDate) {
        const isTarget = iterMonth === viewDate;
        const future = realState.futureData[iterMonth] || {};

        // Income (tasimali)
        if (future.income !== undefined && future.incomeKind !== 'variable') runningIncome = future.income;
        if (future.ykIncome !== undefined) runningYk = future.ykIncome;
        const monthIncome = (future.income !== undefined && future.incomeKind === 'variable') ? future.income : runningIncome;
        const monthYkIncome = runningYk;

        // Custom Incomes (Always empty in future unless explicitly added for that month)
        const monthCustomIncomes = future.customIncomes || [];

        // Fixed Expenses
        // Filter out any existing CC_DEBT_TITLE to avoid duplication/stale data
        // and inject the calculated one from previous iteration
        let monthFixedExpenses: FixedExpense[] = [];

        // Use user-defined future expenses if available.
        // Harclik kalemi TURETILMISTIR: futureData'ya yazilmis eski bir kopyasi
        // varsa atilir ve asagida dailyAllowance'tan yeniden uretilir. (KK borcunda
        // kullanilan "filtrele-sonra-yeniden-uret" deseninin aynisi.)
        if (future.fixedExpenses) {
             monthFixedExpenses = future.fixedExpenses
                .filter(e => !e.isAllowance)
                .map(e => ({ ...e }));
        } else {
             // Default Projection: Rent, Dues, and all active bills with 0 amount
             monthFixedExpenses = [
                {
                    id: `proj-rent-${iterMonth}`,
                    title: RENT_AND_DUES_TITLE,
                    amount: 0,
                    isPaid: false
                }
             ];
        }

        // Ev Kirası ve Aidat: YEMEK KARTI GİBİ HEP TAŞINIR. Tutarı listedeki (bayat olabilecek) değerden
        // değil, "yürüyen taban"dan (runningRentDues) yazılır. O ay için yeni değer varsa
        // (futureData[m].rentDues) tabanı güncelle ve ileriye sür; yoksa eski liste-üstü override'ı (>0)
        // geriye dönük taban kabul et (bu özellik öncesi kaydedilmiş aylar için). amount 0 tabanı EZMEZ.
        if (future.rentDues !== undefined) {
            runningRentDues = future.rentDues;
        } else if (future.fixedExpenses) {
            const storedRD = future.fixedExpenses.find(e => e.title === RENT_AND_DUES_TITLE);
            if (storedRD && storedRD.amount > 0) runningRentDues = storedRD.amount;
        }
        const rdIdx = monthFixedExpenses.findIndex(e => e.title === RENT_AND_DUES_TITLE);
        if (rdIdx !== -1) {
            monthFixedExpenses[rdIdx] = { ...monthFixedExpenses[rdIdx], amount: runningRentDues };
        } else {
            monthFixedExpenses.unshift({ id: `proj-rent-${iterMonth}`, title: RENT_AND_DUES_TITLE, amount: runningRentDues, isPaid: false });
        }

        // Nakit harclik: o ay icin belirlenmisse turetilmis kalemi ekle.
        // Sadece gelecek aylarda gorunur; o aya gecilince devirde haric tutulur.
        if (future.dailyAllowance && future.dailyAllowance > 0) {
            monthFixedExpenses.push(buildAllowanceExpense(iterMonth, future.dailyAllowance));
        }

        // Self-healing: Inject any missing bills into monthFixedExpenses
        (realState.fixedExpenses || []).forEach(e => {
            if (e.isBill) {
                const exists = monthFixedExpenses.some(ne => ne.title === e.title && ne.isBill);
                if (!exists) {
                    monthFixedExpenses.push({
                        id: `proj-bill-${e.id}-${iterMonth}`,
                        title: e.title,
                        amount: 0,
                        isPaid: false,
                        isBill: true,
                        paymentMethod: e.paymentMethod || 'NAKIT',
                        type: e.type
                    });
                }
            }
        });

        // Apply CC Debt Adjustment if exists
        const ccDebtAdjustment = future.ccDebtAdjustment || 0;
        const adjustedCCDebt = lastMonthCCDebt + ccDebtAdjustment;

        // Ensure "Kredi Kartı Borcu (Geçen Ay)" is present with adjusted value
        monthFixedExpenses = monthFixedExpenses.filter(e => e.title !== CC_DEBT_TITLE);

        if (adjustedCCDebt > 0 || ccDebtAdjustment !== 0) {
             monthFixedExpenses.push({
                id: `proj-cc-debt-${iterMonth}`,
                title: CC_DEBT_TITLE,
                amount: adjustedCCDebt > 0 ? adjustedCCDebt : 0, // Ensure non-negative display
                isPaid: false
            });
        }

        // Installments for this month (to calculate CC Debt for NEXT month)
        const monthsAway = monthDiff(realState.currentMonth, iterMonth);

        // Start with Manual Future Debts if any
        let allCCDebts: CCDebt[] = [];
        if (future.ccDebts) {
            allCCDebts = [...future.ccDebts];
        }

        const projectedCCDebts: CCDebt[] = [];

        realState.installments.forEach(inst => {
            // Dilim ayi TARIHE gore: ilk-ay firstMonth (kararli), iterMonth'un dilim no'su
            // k = monthDiff(firstMonth, iterMonth)+1. 1<=k<=count araliginda ise o dilim bu aya duser.
            // (currentMonth-tabanli countdown YERINE; ileri/geri baslangicta dogru aya oturur.)
            const first = installmentFirstMonth(inst, realState.creditCards, realState.statementCutoffDay, realState.currentMonth);
            const k = monthDiff(first, iterMonth) + 1;
            if (k >= 1 && k <= inst.installmentCount) {
                 // Varsayilan: A kurali dilim tutari; elle ay-override varsa onu kullan.
                 let amount = installmentSliceAmount(inst, k);
                 if (future.installmentOverrides && future.installmentOverrides[inst.id] !== undefined) {
                     amount = future.installmentOverrides[inst.id];
                 }

                 const projDebt = {
                    id: `proj-${inst.id}-${iterMonth}`, // Unique ID for projection
                    description: `${inst.description} (${k}/${inst.installmentCount})`,
                    amount: amount,
                    date: installmentDate(inst.startDate, k),
                    cardId: inst.cardId, // taksitin karti korunur
                    installmentId: inst.id, // Keep link to original
                    currentInstallment: k,
                    totalInstallments: inst.installmentCount
                 };
                 projectedCCDebts.push(projDebt);
            }
        });

        // Gather paid KK bills for this iteration month.
        // CIFT-SAYIM ONLEME: Fatura bu gelecek-ay gorunumunde "odendi" yapildiysa toggle,
        // syncCCDebtsForList ile o aya KALICI bir 'bill-cc-<id>' (tarihli, silinebilir) yazar
        // -> future.ccDebts (allCCDebts) icinde durur. Ayni faturayi burada proj-bill-cc- olarak
        // TEKRAR uretme; yoksa ekstrede iki satir + toplamda cift para olur. bill-cc- yoksa
        // (or. baska yoldan odendi) proj-bill-cc- yedek olarak uretilir.
        const monthlyKKBillDebts: CCDebt[] = monthFixedExpenses
          // billInstallmentId set ise fatura taksitli -> proj-bill-cc URETME (yuk taksit diliminden gelir).
          .filter(e => e.isBill && e.paymentMethod === 'KK' && e.isPaid && !e.billInstallmentId && !allCCDebts.some(d => d.id === `bill-cc-${e.id}`))
          .map(e => ({
            id: `proj-bill-cc-${e.id}`,
            description: `Fatura: ${e.title}`,
            amount: -Math.abs(e.amount),
            cardId: e.cardId // faturaya secilen kart (undefined => varsayilan)
          }));

        // Combine Manual + Projected + Monthly KK Bills for Total Calculation and Display
        allCCDebts = [...projectedCCDebts, ...allCCDebts, ...monthlyKKBillDebts];

        // Calculate total CC Debt for THIS month (to become Fixed Expense in NEXT month)
        lastMonthCCDebt = Math.abs(allCCDebts.reduce((sum, d) => sum + d.amount, 0));

        // Kesimden SONRAKI cari-ay KK faturalari nextMonth (Eylul) ekstresine ait; o ekstre
        // bir sonraki ay odenir. Bu iterasyonun (nextMonth) toplamina eklenince, bir SONRAKI
        // ayin (Ekim) "Gecen Ay" giderinde gorunur. Yalniz ilk iterasyonda (iterMonth==nextMonth).
        if (iterMonth === nextMonth) {
            lastMonthCCDebt += nextStatementBillsSum;
        }

        if (isTarget) {
            // Filter and project installments for view (Active Installments List) — TARIHE gore.
            // k = o aydaki dilim no; remaining = count-k+1 => Debt.tsx "current = count-remaining+1 = k".
            const projectedInstallments = realState.installments
                .map(inst => {
                    const first = installmentFirstMonth(inst, realState.creditCards, realState.statementCutoffDay, realState.currentMonth);
                    const k = monthDiff(first, iterMonth) + 1;
                    return { ...inst, remainingInstallments: (k >= 1 && k <= inst.installmentCount) ? (inst.installmentCount - k + 1) : 0 };
                })
                .filter(inst => inst.remainingInstallments > 0);

            // Construct final dynamicAssetBudgets for target month
            const finalAssetBudgets: Record<string, { income: number; rollover: number }> = {};
            activeCurrencies.forEach(curr => {
                const futAsset = future.assetBudgets?.[curr];
                finalAssetBudgets[curr] = {
                    income: futAsset?.income !== undefined ? futAsset.income : (realState.assetBudgets?.[curr]?.income || 0),
                    rollover: runningProjAssetBudgets[curr]?.rollover || 0
                };
            });

            return {
                ...realState,
                currentMonth: viewDate,
                income: monthIncome,
                ykIncome: monthYkIncome,
                rollover: monthsAway === 1 ? runningProjRollover : 0,
                ykRollover: monthsAway === 1 ? runningProjYkRollover : 0,
                fixedExpenses: monthFixedExpenses,
                customIncomes: monthCustomIncomes,
                dailyExpenses: [],
                ccDebts: allCCDebts, // Show merged list
                installments: projectedInstallments,
                futureData: realState.futureData,
                assetBudgets: finalAssetBudgets
            };
        }

        // For intervening months, cascade asset currency budgets
        activeCurrencies.forEach(curr => {
            const futAsset = future.assetBudgets?.[curr];
            const monthInc = futAsset?.income !== undefined ? futAsset.income : (realState.assetBudgets?.[curr]?.income || 0);
            const startRollover = runningProjAssetBudgets[curr]?.rollover || 0;

            const kasaChanges = 0; // Vault currency records are merged into dailyExpenses

            const assetCustomIncome = monthCustomIncomes
              .filter(i => i.type === curr)
              .reduce((sum, i) => sum + i.amount, 0);
            const assetFixedSpent = monthFixedExpenses
              .filter(e => e.type === curr)
              .reduce((sum, e) => sum + e.amount, 0);

            const totalAsset = startRollover + kasaChanges + monthInc + assetCustomIncome;
            const remainingAsset = totalAsset - assetFixedSpent;

            runningProjAssetBudgets[curr] = {
                income: monthInc,
                rollover: remainingAsset > 0 ? remainingAsset : 0
            };
        });

        iterMonth = addMonths(iterMonth, 1);
    }
    return realState;


  };
  const derivedState = useMemo(() => computeDerivedState(viewDate), [realState, viewDate]);
  // "Reel TL" icin: bir sonraki ayin (gercek currentMonth + 1) projeksiyonu — Aralik gorunumuyle ayni.
  const nextMonthDerived = useMemo(() => computeDerivedState(addMonths(realState.currentMonth, 1)), [realState]);

  const toggleTheme = () => {
    setTheme(prev => prev === 'light' ? 'dark' : 'light');
  };

  // Hesap-bazli: realState'ten turetilir, toggle setRealState ile yazar (syncState -> /budget).
  const showMealCard = realState.showMealCard ?? true;
  const toggleShowMealCard = () => {
    setRealState(prev => ({ ...prev, showMealCard: !(prev.showMealCard ?? true) }));
  };

  // Hesap-bazli: realState'ten turetilir, toggle setRealState ile yazar (syncState -> /budget).
  const showVault = realState.showVault ?? true;
  const toggleShowVault = () => {
    setRealState(prev => ({ ...prev, showVault: !(prev.showVault ?? true) }));
  };

  // Hesap-bazli uygulama kilidi ayarlari (setRealState -> /budget senkron).
  const lockPin = realState.lockPin ?? null;
  const setLockPin = (rec: { salt: string; hash: string; len: number } | null) => {
    setRealState(prev => ({ ...prev, lockPin: rec }));
  };
  const lockOnMobile = realState.lockOnMobile ?? false;
  const setLockOnMobile = (v: boolean) => {
    setRealState(prev => ({ ...prev, lockOnMobile: v }));
  };
  const lockOnDesktop = realState.lockOnDesktop ?? false;
  const setLockOnDesktop = (v: boolean) => {
    setRealState(prev => ({ ...prev, lockOnDesktop: v }));
  };
  const lockRelockMinutes = realState.lockRelockMinutes ?? 5;
  const setLockRelockMinutes = (n: number) => {
    setRealState(prev => ({ ...prev, lockRelockMinutes: n }));
  };

  const addCustomIncome = (income: Omit<CustomIncome, 'id'>) => {
    const newIncome: CustomIncome = {
        ...income, // title, amount, type (+ varsa vault alanlari) korunur
        id: generateId(),
    };

    setRealState(prev => {
        if (viewDate === prev.currentMonth) {
            return { ...prev, customIncomes: [...(prev.customIncomes || []), newIncome] };
        } else if (viewDate > prev.currentMonth) {
            const future = prev.futureData[viewDate] || {};
            const currentIncomes = future.customIncomes || [];
            return {
                ...prev,
                futureData: {
                    ...prev.futureData,
                    [viewDate]: {
                        ...future,
                        customIncomes: [...currentIncomes, newIncome]
                    }
                }
            };
        } else if (viewDate < prev.currentMonth) {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex !== -1) {
                const newHistory = [...prev.history];
                newHistory[histIndex] = {
                    ...newHistory[histIndex],
                    customIncomes: [...(newHistory[histIndex].customIncomes || []), newIncome]
                };
                return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
            }
        }
        return prev;
    });
  };

  const deleteCustomIncome = (id: string) => {
    setRealState(prev => {
        if (viewDate === prev.currentMonth) {
            return { ...prev, customIncomes: (prev.customIncomes || []).filter(i => i.id !== id) };
        } else if (viewDate > prev.currentMonth) {
            const future = prev.futureData[viewDate] || {};
            const currentIncomes = future.customIncomes || [];
            return {
                ...prev,
                futureData: {
                    ...prev.futureData,
                    [viewDate]: {
                        ...future,
                        customIncomes: currentIncomes.filter(i => i.id !== id)
                    }
                }
            };
        } else if (viewDate < prev.currentMonth) {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex !== -1) {
                const newHistory = [...prev.history];
                newHistory[histIndex] = {
                    ...newHistory[histIndex],
                    customIncomes: (newHistory[histIndex].customIncomes || []).filter(i => i.id !== id)
                };
                return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
            }
        }
        return prev;
    });
  };

  const updateCustomIncome = (id: string, income: Partial<CustomIncome>) => {
    setRealState(prev => {
        const patch = (list?: CustomIncome[]) => (list || []).map(i => i.id === id ? { ...i, ...income } : i);
        if (viewDate === prev.currentMonth) {
            return { ...prev, customIncomes: patch(prev.customIncomes) };
        } else if (viewDate > prev.currentMonth) {
            const future = prev.futureData[viewDate] || {};
            return {
                ...prev,
                futureData: { ...prev.futureData, [viewDate]: { ...future, customIncomes: patch(future.customIncomes) } }
            };
        } else if (viewDate < prev.currentMonth) {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex !== -1) {
                const newHistory = [...prev.history];
                newHistory[histIndex] = { ...newHistory[histIndex], customIncomes: patch(newHistory[histIndex].customIncomes) };
                return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
            }
        }
        return prev;
    });
  };

  const addFixedExpense = (expense: Omit<FixedExpense, 'id' | 'isPaid'>) => {
    const newExpense: FixedExpense = {
        ...expense,
        id: generateId(),
        isPaid: false,
    };

    setRealState(prev => {
        if (viewDate === prev.currentMonth) {
            return { ...prev, fixedExpenses: [...prev.fixedExpenses, newExpense] };
        } else if (viewDate > prev.currentMonth) {
            const future = prev.futureData[viewDate] || {};
            const projectedExpenses = derivedState.fixedExpenses || [];
            const currentList = projectedExpenses.map(e => ({...e}));

            return {
                ...prev,
                futureData: {
                    ...prev.futureData,
                    [viewDate]: {
                        ...future,
                        fixedExpenses: [...currentList, newExpense]
                    }
                }
            };
        } else if (viewDate < prev.currentMonth) {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex !== -1) {
                const newHistory = [...prev.history];
                newHistory[histIndex] = {
                    ...newHistory[histIndex],
                    fixedExpenses: [...newHistory[histIndex].fixedExpenses, newExpense]
                };
                return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
            }
            return prev;
        }
        return prev;
    });
  };

  const toggleFixedExpense = (id: string) => {
    setRealState(prev => {
        if (viewDate === prev.currentMonth) {
            const target = prev.fixedExpenses.find(ex => ex.id === id);
            const newFixedExpenses = prev.fixedExpenses.map(ex =>
              ex.id === id ? { ...ex, isPaid: !ex.isPaid, ccStatementRouted: undefined } : ex
            );
            const updatedCCDebts = syncCCDebtsForList(newFixedExpenses, prev.ccDebts);
            const updatedDaily = syncDailyExpensesForList(newFixedExpenses, prev.dailyExpenses, viewDate, prev.currentMonth);
            // Yonlendirilmis fatura toggle'laninca (or. elle "odenmedi") 'stmtbill-'i temizle.
            const futureData = clearRoutedStmtBill(prev.futureData, id, target?.ccStatementRouted);
            return {
              ...prev,
              fixedExpenses: newFixedExpenses,
              ccDebts: updatedCCDebts,
              dailyExpenses: updatedDaily,
              futureData
            };
        } else if (viewDate > prev.currentMonth) {
             const future = prev.futureData[viewDate] || {};
             const projectedExpenses = derivedState.fixedExpenses || [];
             const newList = projectedExpenses.map(e => ({...e}));

             const index = newList.findIndex(ex => ex.id === id);
             if (index !== -1) {
                 newList[index].isPaid = !newList[index].isPaid;
             } else {
                 return prev;
             }

             const updatedCCDebts = syncCCDebtsForList(newList, future.ccDebts || []);
             return {
                ...prev,
                futureData: {
                    ...prev.futureData,
                    [viewDate]: {
                        ...future,
                        fixedExpenses: newList,
                        ccDebts: updatedCCDebts
                    }
                }
             };
        } else if (viewDate < prev.currentMonth) {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex !== -1) {
                const newHistory = [...prev.history];
                const newFixedExpenses = newHistory[histIndex].fixedExpenses.map(ex =>
                    ex.id === id ? { ...ex, isPaid: !ex.isPaid } : ex
                );
                const updatedCCDebts = syncCCDebtsForList(newFixedExpenses, newHistory[histIndex].ccDebts || []);
                const updatedDaily = syncDailyExpensesForList(newFixedExpenses, newHistory[histIndex].dailyExpenses || [], viewDate, prev.currentMonth);
                newHistory[histIndex] = {
                    ...newHistory[histIndex],
                    fixedExpenses: newFixedExpenses,
                    ccDebts: updatedCCDebts,
                    dailyExpenses: updatedDaily
                };
                return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
            }
            return prev;
        }
        return prev;
    });
  };

  // Belirli bir aydan (cari ya da gelecek) plan kalemini id ile siler. "Gerçekleşti" sonrası
  // Varlıklarım'dan ayrılırken çağrılır; viewDate o an cari aya dönmüş olabileceği için ayı
  // AÇIKÇA alır (viewDate'ten bağımsız, güvenli). Geçmiş ay senaryosu yok.
  const removePlanFromMonth = (id: string, month: string) => {
    setRealState(prev => {
      if (month === prev.currentMonth) {
        return { ...prev, fixedExpenses: (prev.fixedExpenses || []).filter(e => e.id !== id) };
      }
      if (month > prev.currentMonth) {
        const future = prev.futureData[month];
        if (!future || !future.fixedExpenses) return prev;
        return {
          ...prev,
          futureData: {
            ...prev.futureData,
            [month]: { ...future, fixedExpenses: future.fixedExpenses.filter(e => e.id !== id) }
          }
        };
      }
      return prev;
    });
  };

  const deleteFixedExpense = (id: string) => {
    setRealState(prev => {
        if (viewDate === prev.currentMonth) {
            const target = prev.fixedExpenses.find(ex => ex.id === id);
            const newFixedExpenses = prev.fixedExpenses.filter(ex => ex.id !== id);
            const updatedCCDebts = syncCCDebtsForList(newFixedExpenses, prev.ccDebts);
            const updatedDaily = syncDailyExpensesForList(newFixedExpenses, prev.dailyExpenses, viewDate, prev.currentMonth);
            // Yonlendirilmis fatura silinince futureData'daki 'stmtbill-'i de temizle.
            const futureData = clearRoutedStmtBill(prev.futureData, id, target?.ccStatementRouted);
            return {
              ...prev,
              fixedExpenses: newFixedExpenses,
              ccDebts: updatedCCDebts,
              dailyExpenses: updatedDaily,
              futureData
            };
        } else if (viewDate > prev.currentMonth) {
            const future = prev.futureData[viewDate] || {};
            const projectedExpenses = derivedState.fixedExpenses || [];
            const newList = projectedExpenses.filter(ex => ex.id !== id);
            const updatedCCDebts = syncCCDebtsForList(newList, future.ccDebts || []);

            return {
                ...prev,
                futureData: {
                    ...prev.futureData,
                    [viewDate]: {
                        ...future,
                        fixedExpenses: newList,
                        ccDebts: updatedCCDebts
                    }
                }
            };
        } else if (viewDate < prev.currentMonth) {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex !== -1) {
                const newHistory = [...prev.history];
                const newFixedExpenses = newHistory[histIndex].fixedExpenses.filter(ex => ex.id !== id);
                const updatedCCDebts = syncCCDebtsForList(newFixedExpenses, newHistory[histIndex].ccDebts || []);
                const updatedDaily = syncDailyExpensesForList(newFixedExpenses, newHistory[histIndex].dailyExpenses || [], viewDate, prev.currentMonth);
                newHistory[histIndex] = {
                    ...newHistory[histIndex],
                    fixedExpenses: newFixedExpenses,
                    ccDebts: updatedCCDebts,
                    dailyExpenses: updatedDaily
                };
                return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
            }
            return prev;
        }
        return prev;
    });
  };

  const addDailyExpense = (expense: Omit<DailyExpense, 'id'>) => {
    const newExpense: DailyExpense = {
      ...expense,
      id: generateId(),
    };

    setRealState(prev => {
        // Kaydin ayi GORUNTULENEN aydan degil, secilen TARIHTEN belirlenir.
        const targetMonth = (newExpense.date && String(newExpense.date).substring(0, 7)) || prev.currentMonth;

        if (targetMonth < prev.currentMonth) {
            // Gecmis ay: ilgili history ayina ekle.
            const histIndex = prev.history.findIndex(h => h.month === targetMonth);
            if (histIndex !== -1) {
                const newHistory = [...prev.history];
                newHistory[histIndex] = {
                    ...newHistory[histIndex],
                    dailyExpenses: [...newHistory[histIndex].dailyExpenses, newExpense]
                };
                return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
            }
            // O gecmis ay history'de YOKSA: o ayi olustur ve kaydi oraya koy.
            // (Aksi halde kayit yanlislikla bu aya duserdi -> hatanin kaynagi buydu.)
            const newMonth: MonthlyHistory = {
                month: targetMonth,
                income: 0,
                rollover: 0,
                ykIncome: 0,
                ykRollover: 0,
                fixedExpenses: [],
                customIncomes: [],
                dailyExpenses: [newExpense],
                ccDebts: [],
            };
            const newHistory = [...prev.history, newMonth].sort((a, b) => a.month.localeCompare(b.month));
            return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
        }
        // Bu ay veya (gunluk islem ileride tutulmadigi icin) ileri tarih -> bu ay.
        return { ...prev, dailyExpenses: [...prev.dailyExpenses, newExpense] };
    });
  };

  const deleteDailyExpense = (id: string) => {
    setRealState(prev => {
        if (viewDate === prev.currentMonth) {
            // Simetri: silinen TL cikisi bir KK odemesine bagliysa (paymentLinkId) o odeme
            // borcunu (ccDebt) da sil (deleteCCDebt'in tersi).
            const linkId = prev.dailyExpenses.find(ex => ex.id === id)?.paymentLinkId;
            let updatedFixed = prev.fixedExpenses;
            if (id.startsWith('bill-cash-')) {
                const billId = id.replace('bill-cash-', '');
                updatedFixed = prev.fixedExpenses.map(ex =>
                    ex.id === billId ? { ...ex, isPaid: false } : ex
                );
            }
            let next: BudgetState = {
              ...prev,
              dailyExpenses: prev.dailyExpenses.filter(ex => ex.id !== id),
              fixedExpenses: updatedFixed
            };
            let historyTouched = false;
            if (linkId) {
                const res = removeLinkedDebt(next, linkId);
                next = res.state;
                if (res.historyChanged) historyTouched = true;
            }
            return historyTouched ? recalculateHistoryAndCurrent(next) : next;
        } else if (viewDate < prev.currentMonth) {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex !== -1) {
                const linkId = prev.history[histIndex].dailyExpenses.find(ex => ex.id === id)?.paymentLinkId;
                const newHistory = [...prev.history];
                let updatedFixed = newHistory[histIndex].fixedExpenses;
                if (id.startsWith('bill-cash-')) {
                    const billId = id.replace('bill-cash-', '');
                    updatedFixed = newHistory[histIndex].fixedExpenses.map(ex =>
                        ex.id === billId ? { ...ex, isPaid: false } : ex
                    );
                }
                newHistory[histIndex] = {
                    ...newHistory[histIndex],
                    dailyExpenses: newHistory[histIndex].dailyExpenses.filter(ex => ex.id !== id),
                    fixedExpenses: updatedFixed
                };
                let next: BudgetState = { ...prev, history: newHistory };
                if (linkId) {
                    const res = removeLinkedDebt(next, linkId);
                    next = res.state;
                }
                return recalculateHistoryAndCurrent(next);
            }
            return prev;
        }
        return prev;
    });
  };

  const updateDailyExpense = (id: string, expense: Partial<DailyExpense>) => {
     setRealState(prev => {
        if (viewDate === prev.currentMonth) {
             return {
              ...prev,
              dailyExpenses: prev.dailyExpenses.map(ex =>
                ex.id === id ? { ...ex, ...expense } : ex
              ),
            };
        } else if (viewDate < prev.currentMonth) {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex !== -1) {
                const newHistory = [...prev.history];
                newHistory[histIndex] = {
                    ...newHistory[histIndex],
                    dailyExpenses: newHistory[histIndex].dailyExpenses.map(ex =>
                        ex.id === id ? { ...ex, ...expense } : ex
                    )
                };
                return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
            }
            return prev;
        }
        return prev;
    });
  };

  const addCCDebt = (debt: Omit<CCDebt, 'id'>) => {
    const newDebt: CCDebt = {
        ...debt,
        id: generateId(),
    };

    setRealState(prev => {
        // Hedef ekstre ayi DAIMA TARIHE gore: kesim ACIKSA kesim-ayina (kesimden sonrakiler
        // sonraki aya), kesim KAPALIYSA tarihin takvim ayina. viewDate'e YAZILMAZ — yoksa ör.
        // Eylul'u goruntulerken eklenen 1 Kasım borcu yanlislikla Eylul'e (ve Ekim "Gecen Ay"ina)
        // duserdi. (statementMonth kesim null iken tarihin ayini dondurur.)
        const cutoff = cardCutoffOf(prev.creditCards, newDebt.cardId, prev.statementCutoffDay);
        const targetMonth = statementMonth(newDebt.date, cutoff) || viewDate;

        if (targetMonth === prev.currentMonth) {
            return { ...prev, ccDebts: [...prev.ccDebts, newDebt] };
        } else if (targetMonth > prev.currentMonth) {
            // Add to future data
            const future = prev.futureData[targetMonth] || {};
            const currentDebts = future.ccDebts || [];
            return {
                ...prev,
                futureData: {
                    ...prev.futureData,
                    [targetMonth]: {
                        ...future,
                        ccDebts: [...currentDebts, newDebt]
                    }
                }
            };
        } else if (targetMonth < prev.currentMonth) {
            // Edit History
            const histIndex = prev.history.findIndex(h => h.month === targetMonth);
            if (histIndex !== -1) {
                const newHistory = [...prev.history];
                newHistory[histIndex] = {
                    ...newHistory[histIndex],
                    ccDebts: [...newHistory[histIndex].ccDebts, newDebt]
                };
                return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
            }
            return prev;
        }
        return prev;
    });
  };

  // Kredi karti hesap kesim gununu ayarla. Ayarlaninca, bu ayin borclarindan
  // kesim gununden SONRA tarihli olanlari sonraki ayin ekstresine tasir
  // (kapanmis gecmis aylara ve mevcut gelecek planlarina dokunulmaz).
  const setStatementCutoffDay = (day: number | null) => {
    const cutoff = (day && day >= 1 && day <= 31) ? day : null;
    setRealState(prev => {
      let ccDebts = prev.ccDebts;
      let futureData = prev.futureData;

      if (cutoff) {
        const stay: CCDebt[] = [];
        const moves: Record<string, CCDebt[]> = {};
        for (const d of prev.ccDebts) {
          const t = d.date ? statementMonth(d.date, cutoff) : prev.currentMonth;
          if (t && t > prev.currentMonth) {
            if (!moves[t]) moves[t] = [];
            moves[t].push(d);
          } else {
            stay.push(d);
          }
        }
        if (Object.keys(moves).length > 0) {
          ccDebts = stay;
          futureData = { ...prev.futureData };
          for (const [m, debts] of Object.entries(moves)) {
            const fd = futureData[m] || {};
            futureData[m] = { ...fd, ccDebts: [...(fd.ccDebts || []), ...debts] };
          }
        }
      }

      return { ...prev, statementCutoffDay: cutoff, ccDebts, futureData };
    });
  };

  const deleteCCDebt = (id: string) => {
    setRealState(prev => {
        // Silinecek borcun paymentLinkId'sini bul (goruntulenen ay kovasindan)
        let linkId: string | undefined;
        if (viewDate === prev.currentMonth) {
            linkId = prev.ccDebts.find(d => d.id === id)?.paymentLinkId;
        } else if (viewDate > prev.currentMonth) {
            linkId = (prev.futureData[viewDate]?.ccDebts || []).find(d => d.id === id)?.paymentLinkId;
        } else {
            linkId = prev.history.find(h => h.month === viewDate)?.ccDebts.find(d => d.id === id)?.paymentLinkId;
        }

        // bill-cc faturasini "odenmedi" yapan yardimci
        const markBillUnpaid = (list: FixedExpense[]): FixedExpense[] => {
            if (!id.startsWith('bill-cc-')) return list;
            const billId = id.replace('bill-cc-', '');
            return list.map(ex => (ex.id === billId ? { ...ex, isPaid: false } : ex));
        };

        // 1. Borcu ilgili kovadan sil
        let next: BudgetState = prev;
        let historyTouched = false;
        if (viewDate === prev.currentMonth) {
            next = { ...prev, ccDebts: prev.ccDebts.filter(d => d.id !== id), fixedExpenses: markBillUnpaid(prev.fixedExpenses) };
        } else if (viewDate > prev.currentMonth) {
            const future = prev.futureData[viewDate] || {};
            next = { ...prev, futureData: { ...prev.futureData, [viewDate]: { ...future, ccDebts: (future.ccDebts || []).filter(d => d.id !== id), fixedExpenses: markBillUnpaid(future.fixedExpenses || []) } } };
        } else {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex === -1) return prev;
            const newHistory = [...prev.history];
            newHistory[histIndex] = { ...newHistory[histIndex], ccDebts: newHistory[histIndex].ccDebts.filter(d => d.id !== id), fixedExpenses: markBillUnpaid(newHistory[histIndex].fixedExpenses) };
            next = { ...prev, history: newHistory };
            historyTouched = true;
        }

        // 2. Bagli TL cikisini (paymentLinkId) tum daily kovalardan sil
        if (linkId) {
            const res = removeLinkedDaily(next, linkId);
            next = res.state;
            if (res.historyChanged) historyTouched = true;
        }

        // 3. Gecmis degistiyse yeniden hesapla
        return historyTouched ? recalculateHistoryAndCurrent(next) : next;
    });
  };

  const updateCCDebt = (id: string, debt: Partial<CCDebt>) => {
    // Gelecek aydaki PROJEKSIYON taksiti icin sadece tutar override'i (degismiyor)
    if (viewDate > realState.currentMonth && id.startsWith('proj-') && debt.amount !== undefined) {
        const item = derivedState.ccDebts.find(d => d.id === id);
        if (item && item.installmentId) {
            setRealState(prev => {
                const future = prev.futureData[viewDate] || {};
                const overrides = future.installmentOverrides || {};
                return {
                    ...prev,
                    futureData: {
                        ...prev.futureData,
                        [viewDate]: {
                            ...future,
                            installmentOverrides: { ...overrides, [item.installmentId as string]: debt.amount as number }
                        }
                    }
                };
            });
        }
        return;
    }

    setRealState(prev => {
        // Eski borcu + paymentLinkId'sini dogru kovada bul (harcama<->odeme gecisini bilmek icin)
        let oldDebt: CCDebt | undefined;
        if (viewDate === prev.currentMonth) oldDebt = prev.ccDebts.find(d => d.id === id);
        else if (viewDate > prev.currentMonth) oldDebt = (prev.futureData[viewDate]?.ccDebts || []).find(d => d.id === id);
        else oldDebt = prev.history.find(h => h.month === viewDate)?.ccDebts.find(d => d.id === id);
        if (!oldDebt) return prev;

        const linkId = oldDebt.paymentLinkId;
        const wasPayment = !!linkId;                              // eski kayit odeme miydi (bagli TL cikisi)
        const newAmount = debt.amount !== undefined ? debt.amount : oldDebt.amount;
        const nowPayment = newAmount > 0;                        // odeme = pozitif, harcama = negatif

        // Turetilmis satirlar (bill-cc-/proj-) syncCCDebtsForList tarafindan yeniden yazilir ve
        // paymentLinkId korunmaz -> onlarda nakit-bacagi KURMA (yoksa hayalet TL cikisi kalir).
        // Ayrica gecisi yalniz tutar GERCEKTEN verildiginde degerlendir (salt aciklama/tarih
        // duzenlemesi yanlislikla odeme uydurmasin).
        const isDerived = id.startsWith('bill-cc-') || id.startsWith('proj-');
        const canTransition = !isDerived && debt.amount !== undefined;

        // Borca uygulanacak patch; harcama<->odeme gecislerinde paymentLinkId de degisir
        const debtPatch: Partial<CCDebt> = { ...debt };
        let newLinkId: string | undefined;
        if (canTransition && !wasPayment && nowPayment) {
            newLinkId = generateId();                            // Harcama -> Odeme: yeni bag kur
            debtPatch.paymentLinkId = newLinkId;
        } else if (canTransition && wasPayment && !nowPayment) {
            debtPatch.paymentLinkId = undefined;                 // Odeme -> Harcama: bagi kaldir
        }

        // Borcu ilgili kovada guncelle.
        // ONEMLI: Tarih (veya kart) duzenlemesi borcu kesim gununun KARSI tarafina gecirirse
        // (or. 30 Ara -> 31 Ara, kesim 30), borc bulundugu ekstre ayindan DOGRU ekstre ayina
        // TASINMALI; yoksa addCCDebt dogru yonlendirirken updateCCDebt kalemi eski ayda birakir
        // (ilk kayit dogru, sonradan duzenleme yanlis aya dusuyordu). Turetilmis satirlar
        // (bill-cc-/proj-) ve taksit dilimleri plan/sync tarafindan yonetilir -> TASINMAZ.
        const mergedDebt: CCDebt = { ...oldDebt, ...debtPatch };
        const relocCutoff = cardCutoffOf(prev.creditCards, mergedDebt.cardId, prev.statementCutoffDay);
        const relocTarget = (!isDerived && !oldDebt.installmentId && mergedDebt.date)
            ? (statementMonth(mergedDebt.date, relocCutoff) || viewDate)
            : viewDate;
        const histHas = (m: string) => prev.history.some(h => h.month === m);
        const canRelocate = relocTarget !== viewDate
            && (relocTarget >= prev.currentMonth || histHas(relocTarget));

        // Belirli bir ekstre ayindan (kova) borcu CIKAR / o kovaya EKLE.
        const dropDebt = (st: BudgetState, month: string): BudgetState => {
            if (month === prev.currentMonth) return { ...st, ccDebts: st.ccDebts.filter(d => d.id !== id) };
            if (month > prev.currentMonth) {
                const f = st.futureData[month] || {};
                return { ...st, futureData: { ...st.futureData, [month]: { ...f, ccDebts: (f.ccDebts || []).filter(d => d.id !== id) } } };
            }
            const hi = st.history.findIndex(h => h.month === month);
            if (hi === -1) return st;
            const nh = [...st.history];
            nh[hi] = { ...nh[hi], ccDebts: nh[hi].ccDebts.filter(d => d.id !== id) };
            return { ...st, history: nh };
        };
        const putDebt = (st: BudgetState, month: string, d: CCDebt): BudgetState => {
            if (month === prev.currentMonth) return { ...st, ccDebts: [...st.ccDebts, d] };
            if (month > prev.currentMonth) {
                const f = st.futureData[month] || {};
                return { ...st, futureData: { ...st.futureData, [month]: { ...f, ccDebts: [...(f.ccDebts || []), d] } } };
            }
            const hi = st.history.findIndex(h => h.month === month);
            if (hi === -1) return st;
            const nh = [...st.history];
            nh[hi] = { ...nh[hi], ccDebts: [...nh[hi].ccDebts, d] };
            return { ...st, history: nh };
        };

        let next: BudgetState = prev;
        let historyTouched = false;
        if (canRelocate) {
            next = putDebt(dropDebt(prev, viewDate), relocTarget, mergedDebt);
            if (viewDate < prev.currentMonth || relocTarget < prev.currentMonth) historyTouched = true;
        } else if (viewDate === prev.currentMonth) {
            next = { ...prev, ccDebts: prev.ccDebts.map(d => (d.id === id ? { ...d, ...debtPatch } : d)) };
        } else if (viewDate > prev.currentMonth) {
            const future = prev.futureData[viewDate] || {};
            next = { ...prev, futureData: { ...prev.futureData, [viewDate]: { ...future, ccDebts: (future.ccDebts || []).map(d => (d.id === id ? { ...d, ...debtPatch } : d)) } } };
        } else {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex === -1) return prev;
            const newHistory = [...prev.history];
            newHistory[histIndex] = { ...newHistory[histIndex], ccDebts: newHistory[histIndex].ccDebts.map(d => (d.id === id ? { ...d, ...debtPatch } : d)) };
            next = { ...prev, history: newHistory };
            historyTouched = true;
        }

        // Nakit (TL cikisi) bacagini yonet
        if (wasPayment && nowPayment && linkId) {
            // Odeme -> Odeme: bagli TL cikisini guncelle
            const patch: Partial<DailyExpense> = {};
            if (debt.description !== undefined) patch.description = debt.description;
            if (debt.date !== undefined) patch.date = debt.date;
            if (debt.amount !== undefined) patch.amount = -Math.abs(debt.amount);
            if (Object.keys(patch).length > 0) {
                const res = patchLinkedDaily(next, linkId, patch);
                next = res.state; if (res.historyChanged) historyTouched = true;
            }
        } else if (wasPayment && !nowPayment && linkId) {
            // Odeme -> Harcama: bagli TL cikisini SIL
            const res = removeLinkedDaily(next, linkId);
            next = res.state; if (res.historyChanged) historyTouched = true;
        } else if (!wasPayment && nowPayment && newLinkId) {
            // Harcama -> Odeme: yeni TL cikisi (NAKIT) OLUSTUR
            const cashDaily: DailyExpense = {
                id: generateId(),
                date: debt.date ?? oldDebt.date ?? getTodayStr(),
                description: debt.description !== undefined ? debt.description : oldDebt.description,
                amount: -Math.abs(newAmount),
                type: 'NAKIT',
                paymentLinkId: newLinkId,
            };
            const res = addLinkedDaily(next, cashDaily, prev.currentMonth);
            next = res.state; if (res.historyChanged) historyTouched = true;
        }
        // Harcama -> Harcama: nakit bacagi yok, bir sey yapma

        return historyTouched ? recalculateHistoryAndCurrent(next) : next;
    });
  };

  const addInstallment = (installment: Omit<Installment, 'id' | 'remainingInstallments'>) => {
    const instId = generateId();
    setRealState(prev => {
      const count = installment.installmentCount;
      const base: Installment = { ...installment, id: instId, remainingInstallments: count };
      // Taksitin ILK diliminin ekstre ayina gore yerlestir (currentMonth'a DEGIL). k0 = cari aya
      // denk gelen dilim no. Gelecek-baslangicta (k0<1) cari aya HICBIR sey materyalize edilmez
      // (projeksiyon ilgili gelecek aylarda gosterir); gecmis-baslangicta k0>1 (o dilimden devam).
      // firstMonth'u SIMDI hesapla ve SAKLA (base'de startMonth yok). Bir daha kesime bakilmaz.
      const first = installmentFirstMonth(base, prev.creditCards, prev.statementCutoffDay, prev.currentMonth);
      const off = monthDiff(first, prev.currentMonth); // cari ay - ilk ay (gelecek-baslangicta NEGATIF)
      const k0 = off + 1; // cari aya denk dilim no; gelecekse <1 -> cari aya materyalize YOK
      const newInstallment: Installment = { ...base, startMonth: first, remainingInstallments: Math.max(0, count - Math.max(0, off)) };
      if (k0 >= 1 && k0 <= count) {
        const newDebt: CCDebt = {
          id: generateId(),
          description: `${newInstallment.description} (${k0}/${count})`,
          amount: installmentSliceAmount(newInstallment, k0), // A kurali: o dilimin kurus-dagitimli tutari
          date: installmentDate(newInstallment.startDate, k0),
          cardId: newInstallment.cardId,
          installmentId: newInstallment.id,
          currentInstallment: k0,
          totalInstallments: count
        };
        return { ...prev, installments: [...prev.installments, newInstallment], ccDebts: [...prev.ccDebts, newDebt] };
      }
      return { ...prev, installments: [...prev.installments, newInstallment] };
    });
  };

  // Odenmis KK faturasini SONRADAN taksitlendir: fatura "Odendi" kalir (billInstallmentId ile
  // isaretlenir -> sync/route tek bill-cc URETMEZ); kart yuku bunun yerine taksit dilimlerinden gelir.
  // Ilk dilim faturanin ekstresine duser (addInstallment ile ayni capa/materyalize mantigi). Geri
  // alma: deleteInstallment plani silerken faturanin bagini temizler -> tek bill-cc yeniden uretilir.
  const convertBillToInstallment = (billId: string, count: number, totalOverride?: number) => {
    setRealState(prev => {
      const bill = prev.fixedExpenses.find(e => e.id === billId);
      if (!bill || !bill.isBill || bill.paymentMethod !== 'KK' || !bill.isPaid || !bill.date) return prev;
      if (bill.billInstallmentId || count < 2) return prev;
      // Toplam: Borç formunda duzenlenmis tutar verildiyse onu, yoksa faturanin tutarini kullan.
      const total = -Math.abs(totalOverride ?? bill.amount);
      const base: Installment = {
        id: generateId(),
        description: bill.title,
        cardId: bill.cardId,
        totalAmount: total,
        installmentCount: count,
        remainingInstallments: count,
        monthlyAmount: installmentSliceAmount({ totalAmount: total, installmentCount: count }, count),
        startDate: new Date(bill.date).toISOString(),
      };
      const first = installmentFirstMonth(base, prev.creditCards, prev.statementCutoffDay, prev.currentMonth);
      const off = monthDiff(first, prev.currentMonth);
      const k0 = off + 1;
      const newInst: Installment = { ...base, startMonth: first, remainingInstallments: Math.max(0, count - Math.max(0, off)) };

      // Faturayi isaretle + eski routing'i temizle; tek bill-cc'yi ve routed stmtbill'i kaldir.
      const fixedExpenses = prev.fixedExpenses.map(e => e.id === billId ? { ...e, billInstallmentId: newInst.id, ccStatementRouted: undefined } : e);
      let ccDebts = prev.ccDebts.filter(d => d.id !== `bill-cc-${billId}`);
      const futureData = clearRoutedStmtBill(prev.futureData, billId, bill.ccStatementRouted);

      if (k0 >= 1 && k0 <= count) {
        ccDebts = [...ccDebts, {
          id: generateId(),
          description: `${newInst.description} (${k0}/${count})`,
          amount: installmentSliceAmount(newInst, k0),
          date: installmentDate(newInst.startDate, k0),
          cardId: newInst.cardId,
          installmentId: newInst.id,
          currentInstallment: k0,
          totalInstallments: count,
        }];
      }
      return { ...prev, installments: [...prev.installments, newInst], fixedExpenses, ccDebts, futureData };
    });
  };

  const deleteInstallment = (id: string) => {
    setRealState(prev => {
      // Fatura-bagli plan mi? Oyleyse TEMIZ geri alma: plan + bu-ay dilimi kaldir, fatura bagini
      // coz -> syncCCDebtsForList tek bill-cc'yi yeniden uretir. (Normal taksitlerde eski davranis:
      // yalniz plan listeden duser, gerceklesmis dilimler kalir = "gelecek aylar olusmaz".)
      const linkedBill = prev.fixedExpenses.find(e => e.billInstallmentId === id);
      if (linkedBill) {
        const next: BudgetState = {
          ...prev,
          installments: prev.installments.filter(i => i.id !== id),
          ccDebts: prev.ccDebts.filter(d => d.installmentId !== id),
          history: prev.history.map(h => ({ ...h, ccDebts: (h.ccDebts || []).filter(d => d.installmentId !== id) })),
          fixedExpenses: prev.fixedExpenses.map(e => e.id === linkedBill.id ? { ...e, billInstallmentId: undefined } : e),
        };
        return { ...next, ccDebts: syncCCDebtsForList(next.fixedExpenses, next.ccDebts) };
      }

      // Mevcut bir harcamadan DÖNÜŞTÜRÜLMÜŞ taksit mi? Oyleyse "Taksiti sil" harcamayi ESKI haline
      // dondurur: dilimleri (installmentId eslesen) kaldir + tam tutarli TEK harcamayi ilk-ay
      // (startMonth) kovasina geri koy. Boylece ilk dilim oksuz kalmaz, eski tek satir geri gelir.
      const inst = prev.installments.find(i => i.id === id);
      if (inst && inst.convertedFromSingle) {
        const first = inst.startMonth
          || statementMonth((inst.startDate || '').slice(0, 10), cardCutoffOf(prev.creditCards, inst.cardId, prev.statementCutoffDay))
          || prev.currentMonth;
        const restored: CCDebt = {
          id: generateId(),
          description: inst.description,
          amount: inst.totalAmount, // tam tutar (negatif)
          date: (inst.startDate || '').slice(0, 10) || undefined,
          cardId: inst.cardId,
        };
        const installments = prev.installments.filter(i => i.id !== id);
        const ccDebts = prev.ccDebts.filter(d => d.installmentId !== id); // cari dilim(ler)i kaldir
        const history = prev.history.map(h => ({ ...h, ccDebts: (h.ccDebts || []).filter(d => d.installmentId !== id) }));
        // first <= cari ay (normal; ya da devir sonrasi gecmise dusmus) -> cari kovaya; yalniz GELECEK
        // baslangic futureData'ya (gecmis futureData kovasina yazma).
        if (first <= prev.currentMonth) {
          return { ...prev, installments, ccDebts: [...ccDebts, restored], history };
        }
        const fd = prev.futureData[first] || {};
        const futureData = { ...prev.futureData, [first]: { ...fd, ccDebts: [...(fd.ccDebts || []), restored] } };
        return { ...prev, installments, ccDebts, history, futureData };
      }

      // NORMAL (dönüştürülmemiş, faturasız) taksit: planı sil ama gerçekleşmiş dilimleri ÖKSÜZ
      // bırakma -> installmentId/no sökülüp "(k/N)" atılarak bağımsız sade harcamaya çevrilir
      // (cari + geçmiş). Gelecek dilimler zaten yalnız projeksiyon; plan gidince kendiliğinden durur.
      const detach = (d: CCDebt): CCDebt => d.installmentId === id
        ? { ...d, installmentId: undefined, currentInstallment: undefined, totalInstallments: undefined,
            description: (d.description || '').replace(/\s*\(\d+\/\d+\)\s*$/, '') }
        : d;
      return {
        ...prev,
        installments: prev.installments.filter(i => i.id !== id),
        ccDebts: prev.ccDebts.map(detach),
        history: prev.history.map(h => ({ ...h, ccDebts: (h.ccDebts || []).map(detach) })),
      };
    });
  };

  // Plan-modu ay-ay tablosunda bir dilimin tutarini elle degistir. TOPLAM SERBEST (her ay bagimsiz).
  // amount null => override kaldir, o ay varsayilan installmentSliceAmount'a doner.
  const setInstallmentOverride = (instId: string, month: string, amount: number | null) => {
    setRealState(prev => {
      const inst = prev.installments.find(i => i.id === instId);
      if (!inst) return prev;
      const first = installmentFirstMonth(inst, prev.creditCards, prev.statementCutoffDay, prev.currentMonth);
      const k = monthDiff(first, month) + 1;
      // Varsayilan (override yok) -> A kurali dilim tutari; isaret negatif (borc).
      const signed = amount == null ? installmentSliceAmount(inst, k) : -Math.abs(amount);

      if (month === prev.currentMonth) {
        // Cari ay: canli ccDebt'i (installmentId eslesen) guncelle; yoksa materyalize et.
        const existing = prev.ccDebts.find(d => d.installmentId === instId);
        if (existing) {
          return { ...prev, ccDebts: prev.ccDebts.map(d => d.id === existing.id ? { ...d, amount: signed } : d) };
        }
        if (k >= 1 && k <= inst.installmentCount) {
          const newDebt: CCDebt = {
            id: generateId(),
            description: `${inst.description} (${k}/${inst.installmentCount})`,
            amount: signed,
            date: installmentDate(inst.startDate, k),
            cardId: inst.cardId,
            installmentId: inst.id,
            currentInstallment: k,
            totalInstallments: inst.installmentCount,
          };
          return { ...prev, ccDebts: [...prev.ccDebts, newDebt] };
        }
        return prev;
      }

      // Gelecek ay: futureData[month].installmentOverrides. null => kaydi sil (varsayilana don).
      const fd = prev.futureData[month] || {};
      const ov = { ...(fd.installmentOverrides || {}) };
      if (amount == null) delete ov[instId];
      else ov[instId] = signed;
      return { ...prev, futureData: { ...prev.futureData, [month]: { ...fd, installmentOverrides: ov } } };
    });
  };

  // --- Kredi kartlari (coklu kart). Bilanço/Varlıklarım TOPLAMI tek sayi; kart yalniz Borç
  // sayfasi grubu + karta ozel kesim gunu. Yonetim Ayarlar sayfasinda. ---
  const addCreditCard = (name: string, opts?: { color?: string; cutoffDay?: number | null }) => {
    const nm = (name || '').trim();
    if (!nm) return;
    setRealState(prev => {
      const card: CreditCard = { id: generateId(), name: nm, color: opts?.color, cutoffDay: opts?.cutoffDay ?? null };
      return { ...prev, creditCards: [...(prev.creditCards || [makeDefaultCard()]), card] };
    });
  };
  const updateCreditCard = (id: string, patch: Partial<CreditCard>) => {
    setRealState(prev => ({
      ...prev,
      creditCards: (prev.creditCards || []).map(c => (c.id === id ? { ...c, ...patch } : c)),
    }));
  };
  // Bir kartin borcu/taksiti/KK-faturasi var mi? (silme engeli icin — cari+gecmis+gelecek).
  const cardHasEntries = (state: BudgetState, id: string): boolean => {
    const has = (arr?: { cardId?: string }[]) => (arr || []).some(d => resolveCardId(d.cardId) === id);
    const hasBill = (arr?: FixedExpense[]) => (arr || []).some(e => e.isBill && e.paymentMethod === 'KK' && resolveCardId(e.cardId) === id);
    return has(state.ccDebts) || has(state.installments) || hasBill(state.fixedExpenses)
      || (state.history || []).some(h => has(h.ccDebts) || hasBill(h.fixedExpenses))
      || Object.values(state.futureData || {}).some((f: any) => has(f && f.ccDebts) || hasBill(f && f.fixedExpenses));
  };
  // Karar: borcu olan kart silinemez (UI once uyarir; burada da savunma). Son kart da silinemez.
  const deleteCreditCard = (id: string) => {
    setRealState(prev => {
      const cards = prev.creditCards || [];
      if (cards.length <= 1) return prev;
      if (cardHasEntries(prev, id)) return prev;
      return { ...prev, creditCards: cards.filter(c => c.id !== id) };
    });
  };

  const updateFixedExpense = (id: string, expense: Partial<FixedExpense>) => {
    setRealState(prev => {
        if (viewDate === prev.currentMonth) {
            const cutoff = prev.statementCutoffDay;
            let futureData = prev.futureData;
            const newFixedExpenses = prev.fixedExpenses.map(ex => {
              if (ex.id !== id) return ex;
              // Duzenlenen fatura -> routing'i yeniden hesapla (tutar/tarih/ekstre ayi degisebilir).
              const mergedBill = { ...ex, ...expense };
              const routed = routePaidBill(mergedBill, futureData, cardCutoffOf(prev.creditCards, mergedBill.cardId, cutoff), prev.currentMonth);
              futureData = routed.futureData;
              return routed.bill;
            });
            const updatedCCDebts = syncCCDebtsForList(newFixedExpenses, prev.ccDebts);
            const updatedDaily = syncDailyExpensesForList(newFixedExpenses, prev.dailyExpenses, viewDate, prev.currentMonth);
            return {
              ...prev,
              fixedExpenses: newFixedExpenses,
              ccDebts: updatedCCDebts,
              dailyExpenses: updatedDaily,
              futureData
            };
        } else if (viewDate > prev.currentMonth) {
            const future = prev.futureData[viewDate] || {};

            const isCCDebt = id.startsWith('proj-cc-debt-') || expense.title === CC_DEBT_TITLE;

            if (isCCDebt && expense.amount !== undefined) {
                const previousAdjustment = future.ccDebtAdjustment || 0;
                const currentItem = derivedState.fixedExpenses.find(e => e.id === id || e.title === CC_DEBT_TITLE);
                const currentDisplayedAmount = currentItem ? currentItem.amount : 0;

                const base = currentDisplayedAmount - previousAdjustment;
                const newAdjustment = expense.amount - base;

                return {
                    ...prev,
                    futureData: {
                        ...prev.futureData,
                        [viewDate]: {
                            ...future,
                            ccDebtAdjustment: newAdjustment
                        }
                    }
                };
            }

            const projectedExpenses = derivedState.fixedExpenses || [];
            const newList = projectedExpenses.map(e => ({...e}));

            const index = newList.findIndex(ex => ex.id === id);
            if (index !== -1) {
                newList[index] = { ...newList[index], ...expense };
            } else {
                return prev;
            }

            // Ev Kirası ve Aidat düzenlendiyse "yürüyen taban"ı (rentDues) yaz; HEP İLERİYE TAŞINIR.
            // (Projeksiyon bu scalar'ı taban kabul edip bu aydan itibaren sonraki aylara sürer.)
            const editedRentDues = newList[index].title === RENT_AND_DUES_TITLE ? { rentDues: newList[index].amount } : {};

            const updatedCCDebts = syncCCDebtsForList(newList, future.ccDebts || []);
            return {
                ...prev,
                futureData: {
                    ...prev.futureData,
                    [viewDate]: {
                        ...future,
                        fixedExpenses: newList,
                        ccDebts: updatedCCDebts,
                        ...editedRentDues
                    }
                }
            };
        } else if (viewDate < prev.currentMonth) {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex !== -1) {
                const newHistory = [...prev.history];
                const newFixedExpenses = newHistory[histIndex].fixedExpenses.map(ex =>
                    ex.id === id ? { ...ex, ...expense } : ex
                );
                const updatedCCDebts = syncCCDebtsForList(newFixedExpenses, newHistory[histIndex].ccDebts || []);
                const updatedDaily = syncDailyExpensesForList(newFixedExpenses, newHistory[histIndex].dailyExpenses || [], viewDate, prev.currentMonth);

                newHistory[histIndex] = {
                    ...newHistory[histIndex],
                    fixedExpenses: newFixedExpenses,
                    ccDebts: updatedCCDebts,
                    dailyExpenses: updatedDaily
                };
                return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
            }
            return prev;
        }
        return prev;
    });
  };

  /**
   * O ay icin gunluk nakit harcligi belirler. Yalnizca GELECEK aylar icin
   * anlamlidir: icinde bulunulan ay veya gecmiste harclik "cozulmus" olur,
   * ayrilacak bir sey kalmaz. 0 verilirse harclik kaldirilir.
   */
  const updateDailyAllowance = (daily: number) => {
    setRealState(prev => {
        if (viewDate <= prev.currentMonth) return prev;
        const future = prev.futureData[viewDate] || {};
        return {
            ...prev,
            futureData: {
                ...prev.futureData,
                [viewDate]: { ...future, dailyAllowance: daily > 0 ? daily : undefined }
            }
        };
    });
  };

  const updateIncome = (income: number) => {
    setRealState(prev => {
        if (viewDate === prev.currentMonth) {
            return { ...prev, income };
        } else if (viewDate > prev.currentMonth) {
            const future = prev.futureData[viewDate] || {};
            return {
                ...prev,
                futureData: {
                    ...prev.futureData,
                    [viewDate]: { ...future, income }
                }
            };
        } else if (viewDate < prev.currentMonth) {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex !== -1) {
                const newHistory = [...prev.history];
                newHistory[histIndex] = { ...newHistory[histIndex], income };
                return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
            }
            return prev;
        }
        return prev;
    });
  };

  // Gelir/YK gelir degisikligini bulunulan aydan (viewDate) baslayarak ileri `months` aya yazar.
  // months=1 -> yalniz bu ay (degisken gelir). 6/12 -> maas (bu ay dahil ilerleyen aylar).
  // Her hedef ay: currentMonth ise realState[field], gelecekse futureData[m][field].
  // (Gecmis ay bu metoda gelmez; UI popup'i yalniz current/future icin acar.)
  const applyIncomeChange = (field: 'income' | 'ykIncome', value: number, months: number) => {
    setRealState(prev => {
      const n = Math.max(1, Math.floor(months));
      // months=1 -> degisken (yalniz bu ay). 6/12 -> maas (kalici taban, ileriye TASINIR).
      const kind: 'salary' | 'variable' = n <= 1 ? 'variable' : 'salary';
      const futureData = { ...prev.futureData };
      let next: BudgetState = { ...prev };
      for (let i = 0; i < n; i++) {
        const m = addMonths(viewDate, i);
        if (m === prev.currentMonth) {
          next = field === 'income' ? { ...next, income: value } : { ...next, ykIncome: value };
        } else if (m > prev.currentMonth) {
          const f = futureData[m] || {};
          futureData[m] = field === 'income'
            ? { ...f, income: value, incomeKind: kind }
            : { ...f, ykIncome: value }; // YK hep maas -> tasir (incomeKind gerekmez)
        }
        // m < currentMonth: gelmez (UI engeller) -> atla.
      }
      return { ...next, futureData };
    });
  };

  const updateRollover = (rollover: number) => {
    // Rollover is dynamic. Allow manual override only for current month or history if really needed.
    // Actually, setting rollover in history will just be overwritten by recalculateHistoryAndCurrent.
    if (viewDate === realState.currentMonth) {
        setRealState(prev => ({ ...prev, rollover }));
    }
  };

  const updateYkIncome = (ykIncome: number) => {
    setRealState(prev => {
        if (viewDate === prev.currentMonth) {
            return { ...prev, ykIncome };
        } else if (viewDate > prev.currentMonth) {
            const future = prev.futureData[viewDate] || {};
            return {
                ...prev,
                futureData: {
                    ...prev.futureData,
                    [viewDate]: { ...future, ykIncome }
                }
            };
        } else if (viewDate < prev.currentMonth) {
            const histIndex = prev.history.findIndex(h => h.month === viewDate);
            if (histIndex !== -1) {
                const newHistory = [...prev.history];
                newHistory[histIndex] = { ...newHistory[histIndex], ykIncome };
                return recalculateHistoryAndCurrent({ ...prev, history: newHistory });
            }
            return prev;
        }
        return prev;
    });
  };

  const updateYkRollover = (ykRollover: number) => {
     if (viewDate === realState.currentMonth) {
        setRealState(prev => ({ ...prev, ykRollover }));
    }
  };

  const resetMonth = () => {
    setRealState(prev => {
        const ykSpent = prev.dailyExpenses
          .filter(e => e.type === 'YK' && e.amount < 0)
          .reduce((sum, e) => sum + Math.abs(e.amount), 0);
        const ykDailyIncome = prev.dailyExpenses
          .filter(e => e.type === 'YK' && e.amount > 0)
          .reduce((sum, e) => sum + e.amount, 0);
        const totalYk = (prev.ykIncome || 0) + (prev.ykRollover || 0) + ykDailyIncome;
        const remainingYk = totalYk - ykSpent;

        const cashSpent = prev.dailyExpenses
          .filter(e => e.type === 'NAKIT' && e.amount < 0)
          .reduce((sum, e) => sum + Math.abs(e.amount), 0);
        const cashDailyIncome = prev.dailyExpenses
          .filter(e => e.type === 'NAKIT' && e.amount > 0)
          .reduce((sum, e) => sum + e.amount, 0);
        const paidFixed = prev.fixedExpenses
          .filter(e => e.isPaid)
          .reduce((sum, e) => sum + e.amount, 0);
        const customIncomeTotal = (prev.customIncomes || []).reduce((sum, e) => sum + e.amount, 0);
        const totalCash = prev.income + prev.rollover + cashDailyIncome + customIncomeTotal;
        const remainingCash = totalCash - (paidFixed + cashSpent);

        const totalCCDebt = Math.abs(prev.ccDebts.reduce((sum, d) => sum + d.amount, 0));

        const historyEntry: MonthlyHistory = {
          month: prev.currentMonth || getCurrentMonth(),
          income: prev.income,
          rollover: prev.rollover,
          ykIncome: prev.ykIncome,
          ykRollover: prev.ykRollover,
          fixedExpenses: prev.fixedExpenses,
          customIncomes: prev.customIncomes,
          dailyExpenses: prev.dailyExpenses,
          ccDebts: prev.ccDebts,
          assetBudgets: prev.assetBudgets,
        };

        const [year, month] = (prev.currentMonth || getCurrentMonth()).split('-').map(Number);
        const nextDate = new Date(year, month, 1);
        // nextDate yerel saatte oluşturuluyor; toISOString() UTC'ye çevirdiği için
        // UTC+3'te bir önceki ayı döndürüyordu. Yerel ay hesabı kullanılmalı.
        const nextMonthStr = toLocalMonthStr(nextDate);

        const nextMonthDebts: CCDebt[] = [];
        // Taksit dilimini TARIHE gore uret (fast-forward ile ayni mantik): k = monthDiff(first, nextMonth)+1.
        const nextMonthInstallments = prev.installments.map(inst => {
           const first = installmentFirstMonth(inst, prev.creditCards, prev.statementCutoffDay, prev.currentMonth);
           const off = monthDiff(first, nextMonthStr);
           const k = off + 1;
           if (k >= 1 && k <= inst.installmentCount) {
             nextMonthDebts.push({
               id: generateId(),
               description: `${inst.description} (${k}/${inst.installmentCount})`,
               amount: installmentSliceAmount(inst, k), // A kurali: kurus-dagitimli dilim tutari
               date: installmentDate(inst.startDate, k),
               cardId: inst.cardId,
               installmentId: inst.id,
               currentInstallment: k,
               totalInstallments: inst.installmentCount
             });
           }
           return { ...inst, remainingInstallments: inst.installmentCount - Math.max(0, off) };
        }).filter(inst => inst.remainingInstallments > 0);

        // New Fixed Expenses list
        // Remove old CC_DEBT_TITLE entries to prevent accumulation
        const nextFixedExpenses = prev.fixedExpenses
            .filter(ex => ex.title !== CC_DEBT_TITLE)
            // Sonraki ayin faturasi TAZE olmali; taksitlendirme bayragi tasinmasin. (FixedExpense tipiyle
            // ANOTASYON: aksi halde 'billInstallmentId: undefined' cikariminda ZORUNLU olup sonraki
            // push'lari bozuyordu. resetMonth zaten olu; canli devir fast-forward faturalari taze uretir.)
            .map((ex): FixedExpense => ({ ...ex, isPaid: false, billInstallmentId: undefined }));

        if (totalCCDebt > 0) {
          nextFixedExpenses.push({
            id: generateId(),
            title: CC_DEBT_TITLE,
            amount: totalCCDebt,
            isPaid: false
          });
        }

        return {
          ...prev,
          version: 6,
          currentMonth: nextMonthStr,
          history: [...prev.history, historyEntry],
          installments: nextMonthInstallments,
          ccDebts: nextMonthDebts,
          dailyExpenses: [],
          fixedExpenses: nextFixedExpenses,
          customIncomes: [], // "önceki ay eklediğiniz bu özel sabit gelir kalemleri tamamen silinip 0'dan başlasın"
          rollover: remainingCash > 0 ? remainingCash : 0,
          ykRollover: remainingYk > 0 ? remainingYk : 0,
          // Varlik/doviz bitis bakiyesini de sonraki aya tasi (TL/YK ile ayni; Dolar kaybi bug'i).
          assetBudgets: computeNextAssetBudgets(prev),
        };
    });
  };

  const loadState = (newState: BudgetState) => {
    const migrated = migrateState(newState);
    setRealState(recalculateHistoryAndCurrent(migrated));
  };

  const activeCurrencies = useMemo(() => {
    return getActiveCurrencies(realState, vaultRecords);
  }, [realState, vaultRecords]);

  // "Bugün"ü canlı tut: uygulama (PWA) gece yarısını geçerek açık kalabildiği için
  // sabit bir değer kullanılamaz. Dakikada bir ve sekmeye geri dönüldüğünde tazelenir.
  const [todayStr, setTodayStr] = useState(getTodayStr);
  useEffect(() => {
    const sync = () => setTodayStr(prev => {
      const now = getTodayStr();
      return prev === now ? prev : now; // aynıysa referansı koru, gereksiz render olmasın
    });
    const id = setInterval(sync, 60_000);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus', sync);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('focus', sync);
    };
  }, []);

  // Vakti gelmiş (bugün veya öncesi) ve hâlâ ödenmemiş fatura sayısı.
  // Gerçek içinde bulunulan aya (realState) göre hesaplanır; görüntülenen aydan bağımsızdır.
  const dueBillsCount = useMemo(() => {
    return (realState.fixedExpenses || []).filter(
      e => e.isBill && e.type !== 'PLANNED_VAULT' && !e.isPaid && !!e.date && e.date <= todayStr
    ).length;
  }, [realState.fixedExpenses, todayStr]);

  // Odenmemis Kira / Kredi Karti sayisi (Varliklarim rozeti).
  // Bu kalemlerde tarih yok; kural ayin 1'inden itibaren gecerli oldugu icin
  // icinde bulunulan ayda odenmemis olmalari yeterli.
  // Goruntulenen ay icin belirlenmis gunluk harclik (UI'nin okumasi icin).
  const dailyAllowance = realState.futureData[viewDate]?.dailyAllowance ?? 0;

  const dueFixedExpensesCount = useMemo(() => {
    return (realState.fixedExpenses || []).filter(isFixedExpenseOverdue).length;
  }, [realState.fixedExpenses]);

  // KK ödeme yöntemli faturalar: günü gelince (bugün >= tarih) OTOMATIK "ödendi"
  // işaretlenir; syncCCDebtsForList sayesinde Kredi Kartı sayfasında faturanın
  // tarihiyle borç olarak belirir. autoPaidPending, Faturalar sekmesindeki bildirim
  // kartı X ile kapatılana kadar sürer. Sadece içinde bulunulan ay (realState).
  useEffect(() => {
    if (isLoading || !isAuthenticated) return;
    const hasDue = (realState.fixedExpenses || []).some(
      e => e.isBill && e.paymentMethod === 'KK' && !e.isPaid && !!e.date && e.date <= todayStr
    );
    if (!hasDue) return;
    setRealState(prev => {
      const cutoff = prev.statementCutoffDay;
      let futureData = prev.futureData;
      const newFixed = (prev.fixedExpenses || []).map(e => {
        const isDue = e.isBill && e.paymentMethod === 'KK' && !e.isPaid && !!e.date && e.date <= todayStr;
        if (!isDue) return e;
        // Fatura odendi say + KARTIN kesimine gore dogru ekstre ayina yonlendir (tek kaynak: routePaidBill).
        const routed = routePaidBill({ ...e, isPaid: true, autoPaidPending: true }, futureData, cardCutoffOf(prev.creditCards, e.cardId, cutoff), prev.currentMonth);
        futureData = routed.futureData;
        return routed.bill;
      });
      const updatedCCDebts = syncCCDebtsForList(newFixed, prev.ccDebts);
      return { ...prev, fixedExpenses: newFixed, ccDebts: updatedCCDebts, futureData };
    });
  }, [realState.fixedExpenses, todayStr, isLoading, isAuthenticated]);

  // Otomatik ödenmiş, bildirimi henüz kapatılmamış KK faturaları.
  // isPaid şartı: ay devrinde isPaid sıfırlanınca eski bir autoPaidPending kalsa
  // bile bildirim gösterilmesin; yeni ayda günü gelince yeniden tetiklenir.
  const autoPaidBills = useMemo(
    () => (realState.fixedExpenses || []).filter(e => e.isBill && e.autoPaidPending && e.isPaid),
    [realState.fixedExpenses]
  );
  const autoPaidBillsCount = autoPaidBills.length;

  // Bildirim kartını X ile kapat: sadece bildirim işaretini kaldırır, ödemeyi bozmaz.
  const dismissAutoPaidBill = (id: string) => {
    setRealState(prev => ({
      ...prev,
      fixedExpenses: (prev.fixedExpenses || []).map(e =>
        e.id === id ? { ...e, autoPaidPending: false } : e
      )
    }));
  };

  // --- Kredi karti ekstre bildirimi ---
  // Ileri tarihli (gunu gelmemis) KK borclarini "bildirime uygun" isaretle (dueNoticeSeen=false).
  // Boylece gunu gelince (tarih <= bugun) bildirim gosterilir. Bugun/gecmis dogan veya
  // KK faturasindan gelen (bill-cc-) kalemler isaretlenmez => onlar icin bildirim cikmaz.
  useEffect(() => {
    if (isLoading || !isAuthenticated) return;
    const needsMark = (realState.ccDebts || []).some(d =>
      d.dueNoticeSeen === undefined && !!d.date && (ccSettleDate(d) || '') > todayStr && !String(d.id).startsWith('bill-cc-')
    );
    if (!needsMark) return;
    setRealState(prev => ({
      ...prev,
      ccDebts: (prev.ccDebts || []).map(d =>
        (d.dueNoticeSeen === undefined && !!d.date && (ccSettleDate(d) || '') > todayStr && !String(d.id).startsWith('bill-cc-'))
          ? { ...d, dueNoticeSeen: false }
          : d
      )
    }));
  }, [realState.ccDebts, todayStr, isLoading, isAuthenticated]);

  // Gunu gelmis (tarih <= bugun) ve bildirimi henuz kapatilmamis (dueNoticeSeen===false) borclar.
  const ccDueNotices = useMemo(
    () => (realState.ccDebts || []).filter(d => d.dueNoticeSeen === false && !!d.date && (ccSettleDate(d) || '') <= todayStr),
    [realState.ccDebts, todayStr]
  );
  const ccDueNoticeCount = ccDueNotices.length;

  // --- Web Push hatırlatıcıları ---
  // Vade mantığının tek sahibi istemci olduğundan, "yaklaşan hatırlatıcılar" burada
  // hesaplanır ve (PushSync aracılığıyla) sunucuya eşitlenir. Sunucu vadesi gelince
  // uygulama kapalı olsa bile push atar. Tarih = ilgili günün yerel saat 09:00'u.
  const pushReminders = useMemo<ReminderIntent[]>(() => {
    const out: ReminderIntent[] = [];
    const fmt = (n: number) =>
      (Math.abs(Number(n) || 0)).toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' });
    // Verilen YYYY-MM-DD için o günün yerel 09:00'unun epoch ms değeri (geçersizse NaN).
    // Verilen YYYY-MM-DD için o günün yerel GÜN BAŞI (00:00) epoch ms değeri.
    // TÜM hatırlatıcılar gün başında fire olur: zamanlayıcının ilk tetiğinde (~5 dk)
    // gider, uygulama-içi kart/rozetle ~aynı anda (kullanıcı tercihi: hepsi aynı olsun).
    const at0 = (ymd?: string): number => {
      if (!ymd) return NaN;
      const [y, m, d] = String(ymd).substring(0, 10).split('-').map(Number);
      if (!y || !m || !d) return NaN;
      return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
    };
    const month = realState.currentMonth; // YYYY-MM

    // 1) Faturalar: vadesi (date) olan, PLANNED_VAULT olmayan kalemler.
    //    Ödenmemiş faturalar + AYRICA KK ödemeli olup günü gelince OTOMATİK "ödendi"
    //    işaretlenmiş ama kullanıcı Faturalar kartını kapatmamış (autoPaidPending) faturalar.
    //    autoPaidPending'i de dahil etmek ŞART: aksi halde KK faturası günün başında (ör.
    //    00:0x) uygulama açılınca otomatik ödenir, hatırlatıcı 09:00 tetiğinden ÖNCE
    //    listeden düşüp sunucudan silinir ve bar bildirimi HİÇ gönderilmez.
    for (const e of realState.fixedExpenses || []) {
      if (e.isBill && e.type !== 'PLANNED_VAULT' && (!e.isPaid || e.autoPaidPending) && e.date) {
        const t = at0(e.date); // vade günü başı (00:00) -> en erken tetik
        if (!isNaN(t)) {
          const yansidi = !!e.isPaid && !!e.autoPaidPending; // KK: otomatik ödendi, karta yansıdı
          out.push({
            key: `bill:${e.id}`,
            title: 'Fatura hatırlatması',
            body: yansidi
              ? `${e.title}: ${fmt(e.amount)} — bugün kredi kartına yansıdı.`
              : `${e.title}: ${fmt(e.amount)} — ödeme günü geldi.`,
            // Bildirime tiklayinca Islemler > Faturalar sekmesine gidip kaleme kaydirir (deep-link).
            url: `/islemler?dlk=${encodeURIComponent(`bill:${e.id}`)}&dls=BILLS`,
            fireAt: t,
          });
        }
      }
    }

    // 2) Kira / Kredi Kartı (tarihsiz sabit giderler, ay başından itibaren geçerli): ödenmemiş.
    const monthStart = `${month}-01`;
    const t2 = at0(monthStart);
    if (!isNaN(t2)) {
      for (const e of realState.fixedExpenses || []) {
        if (isFixedExpenseOverdue(e)) {
          out.push({
            key: `fixed:${e.title}:${month}`,
            title: 'Ödeme hatırlatması',
            body: `${e.title}: ${fmt(e.amount)} — bu ay henüz ödenmedi.`,
            // Bildirime tiklayinca Varliklarim'da ilgili sabit gidere kaydirir (deep-link).
            url: `/varliklarim?dlk=${encodeURIComponent(`fixed:${e.id}`)}`,
            fireAt: t2,
          });
        }
      }
    }

    // 3) Kredi kartı ekstre bildirimi: kullanıcı kapatmamış (dueNoticeSeen === false) borçlar.
    //    Yerleşme (ccSettleDate) gününde bildir — ileri tarihliyse o gün, geçmişse ilk tetikte.
    for (const d of realState.ccDebts || []) {
      if (d.dueNoticeSeen === false && d.date) {
        const t = at0(ccSettleDate(d) || d.date);
        if (!isNaN(t)) {
          out.push({
            key: `ccdue:${d.id}`,
            title: 'Kredi kartı ekstresi',
            body: `${d.description}: ${fmt(d.amount)} — kredi kartına yansıdı.`,
            // Bildirime tiklayinca Borc'ta ilgili KARTI secip borca kaydirir (deep-link).
            url: `/borc?dlk=${encodeURIComponent(`debt:${d.id}`)}&dlc=${encodeURIComponent(resolveCardId(d.cardId))}`,
            fireAt: t,
          });
        }
      }
    }

    return out;
  }, [realState.fixedExpenses, realState.ccDebts, realState.currentMonth]);

  // Ekstre bildirimini X ile kapat: sadece isareti kaldirir, borcu/toplami bozmaz.
  const dismissCCDueNotice = (id: string) => {
    setRealState(prev => ({
      ...prev,
      ccDebts: (prev.ccDebts || []).map(d =>
        d.id === id ? { ...d, dueNoticeSeen: true } : d
      )
    }));
  };

  if (loadError) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-background text-foreground gap-4">
         <div className="text-red-500 text-xl font-bold">Hata</div>
         <p className="text-center max-w-md">{loadError}</p>
         <button
           onClick={() => window.location.reload()}
           className="px-4 py-2 bg-primary text-primary-foreground rounded-lg"
         >
           Yeniden Dene
         </button>
      </div>
    );
  }

  if (isLoading) {
    return <div className="min-h-screen flex items-center justify-center bg-background text-foreground">Veriler yükleniyor...</div>;
  }

  return (
    <BudgetContext.Provider
        value={{
            state: derivedState,
            nextMonthState: nextMonthDerived,
            viewDate,
            earliestAllowedMonth,
            setViewDate,
            addFixedExpense,
            toggleFixedExpense,
            deleteFixedExpense,
            removePlanFromMonth,
            addCustomIncome,
            deleteCustomIncome,
            updateCustomIncome,
            addDailyExpense,
            deleteDailyExpense,
            addCCDebt,
            deleteCCDebt,
            statementCutoffDay: realState.statementCutoffDay ?? null,
            setStatementCutoffDay,
            addInstallment,
            deleteInstallment,
            convertBillToInstallment,
            setInstallmentOverride,
            creditCards: realState.creditCards ?? [makeDefaultCard()],
            addCreditCard,
            updateCreditCard,
            deleteCreditCard,
            isCardInUse: (id: string) => cardHasEntries(realState, id),
            updateDailyExpense,
            updateCCDebt,
            updateFixedExpense,
            updateIncome,
            applyIncomeChange,
            updateRollover,
            updateYkIncome,
            updateYkRollover,
            resetMonth,
            loadState,
            theme,
            toggleTheme,
            showMealCard,
            toggleShowMealCard,
            showVault,
            toggleShowVault,
            lockPin,
            setLockPin,
            lockOnMobile,
            setLockOnMobile,
            lockOnDesktop,
            setLockOnDesktop,
            lockRelockMinutes,
            setLockRelockMinutes,
            vaultRecords: countedVaultRecords,
            allVaultRecords: vaultRecords,
            searchIndex,
            vaultOrder,
            addVaultRecord,
            deleteVaultRecord,
            updateVaultRecord,
            acceptVaultRecord,
            rejectVaultRecord,
            resolveGoldOwner,
            pendingIncomingGoldCount,
            updateVaultOrder,
            updateAssetIncome,
            updateAssetRollover,
            activeCurrencies,
            dueBillsCount,
            dueFixedExpensesCount,
            autoPaidBills,
            autoPaidBillsCount,
            dismissAutoPaidBill,
            ccDueNotices,
            ccDueNoticeCount,
            dismissCCDueNotice,
            pushReminders,
            dailyAllowance,
            updateDailyAllowance,
            todayStr,
            askConfirmation,
            askInfo
        }}
    >
        {children}
        {confirmState && (
          <ConfirmationModal
            isOpen={confirmState.isOpen}
            title={confirmState.title}
            message={confirmState.message}
            variant={confirmState.variant}
            onConfirm={handleConfirm}
            onCancel={handleCancel}
          />
        )}
    </BudgetContext.Provider>
  );
};

export const useBudget = () => {
  const context = useContext(BudgetContext);
  if (!context) {
    throw new Error('useBudget must be used within a BudgetProvider');
  }
  return context;
};
