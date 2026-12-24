import * as XLSX from 'xlsx-js-style';
import { getTodayStr, toLocalMonthStr } from '../lib/utils';
import type { BudgetState, MonthlyHistory, FixedExpense, DailyExpense, CCDebt, Installment, CustomIncome } from '../types';

/*
 * Excel YEDEK + RAPOR (tek dosya).
 * - Her kategori KENDİ sayfasında temiz tablo (Özet + Sabit Giderler + Günlük Harcamalar +
 *   KK Borçları + Taksitler). Kalın renkli başlık, kenarlık, zebra satır, ₺ biçimi, filtre.
 * - Bağlantılar (id, installmentId...) GİZLİ sütunlarda taşınır -> rapor temiz ama geri yükleme
 *   tam. Gizli `_meta` sayfası formatı/geçerli ayı tutar.
 * - importFromExcel: önce bu YENİ düzeni dener; tanımazsa ESKİ yedek formatına düşer (geriye
 *   dönük uyum; eski dosyalar açılmaya devam eder).
 * Stil: SheetJS topluluk sürümü hücre stili YAZAMAZ; bu yüzden `xlsx-js-style` kullanılır.
 */

// ---- Paylaşılan başlık metinleri (export ve import AYNI stringi kullanmalı) ----
const H = {
  AY: 'Ay', DURUM: 'Durum',
  GELIR: 'Gelir (Nakit)', DEVREDEN: 'Devreden (Nakit)', YKGELIR: 'YK Geliri', YKDEVREDEN: 'YK Devreden',
  SABIT_TOPLAM: 'Sabit Gider Toplam', GUNLUK_NET: 'Günlük Net', KK_TOPLAM: 'KK Borç Toplam',
  BASLIK: 'Başlık', TUTAR: 'Tutar', ODENDI: 'Ödendi',
  TARIH: 'Tarih', ACIKLAMA: 'Açıklama', TUR: 'Tür', TAKSIT: 'Taksit',
  TOPLAM: 'Toplam', TAKSIT_SAYISI: 'Taksit Sayısı', KALAN: 'Kalan', AYLIK: 'Aylık', BASLANGIC: 'Başlangıç',
  ANAHTAR: 'Anahtar', DEGER: 'Değer',
};
// Gizli (makine) sütun başlıkları
const HID = {
  ID: '_ID', INST: '_InstallmentId', CUR: '_Cur', TOT: '_Tot',
  VGT: '_VaultGold', VAMT: '_VaultAmt', VOWN: '_VaultOwner', VNOTE: '_VaultNote',
};

const SHEET = {
  OZET: 'Özet', FIXED: 'Sabit Giderler', DAILY: 'Günlük Harcamalar', CC: 'KK Borçları',
  INST: 'Taksitler', EK: 'Ek Gelirler', META: '_meta', STATE: '_state',
};

// ---- Stil sabitleri (xlsx-js-style) ----
const FMT_MONEY = '#,##0.00" ₺";[Red]-#,##0.00" ₺"';
const BRD = { style: 'thin', color: { rgb: 'D9D9D9' } };
const ALL_BORDERS = { top: BRD, bottom: BRD, left: BRD, right: BRD };
const HEADER_STYLE = {
  font: { bold: true, color: { rgb: 'FFFFFF' }, sz: 11 },
  fill: { patternType: 'solid', fgColor: { rgb: '2F5597' } },
  alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
  border: ALL_BORDERS,
};
const ZEBRA_FILL = { patternType: 'solid', fgColor: { rgb: 'EEF3FB' } };

interface ColDef {
  header: string;       // hem başlık hem satır-nesnesi anahtarı
  width: number;
  money?: boolean;
  hidden?: boolean;
  align?: 'left' | 'center' | 'right';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const sum = (nums: number[]) => nums.reduce((a, b) => a + (Number(b) || 0), 0);

// Uzun metni (ör. JSON) Excel hücre sınırına (32.767) takılmadan parçalar. UTF-16 kod birimiyle
// dilimlenir; sırayla birleştirilince birebir geri gelir (yüzey çiftleri bölünse de).
function chunkString(s: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size));
  return out.length ? out : [''];
}

// Sütun tanımı + satır nesnelerinden STİLLİ tek tablo sayfası üretir.
// Satır 0 = başlık, satır 1.. = veri (sheet_to_json varsayılanıyla uyumlu).
function buildTableSheet(cols: ColDef[], rows: Row[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const aoa: any[][] = [];
  aoa.push(cols.map(c => c.header));
  rows.forEach(r => aoa.push(cols.map(c => {
    const v = r[c.header];
    return v === undefined || v === null ? '' : v;
  })));

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const nCols = cols.length;
  const lastColL = XLSX.utils.encode_col(nCols - 1);

  // Sütun genişlikleri + gizli
  ws['!cols'] = cols.map(c => ({ wch: c.width, hidden: !!c.hidden }));
  // Otomatik filtre (başlık + veri)
  ws['!autofilter'] = { ref: `A1:${lastColL}${aoa.length}` };

  // Başlık satırı stili
  for (let c = 0; c < nCols; c++) {
    const addr = XLSX.utils.encode_cell({ r: 0, c });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cell: any = ws[addr];
    if (cell) cell.s = HEADER_STYLE;
  }
  // Veri satırları: kenarlık + hizalama + zebra + para biçimi
  for (let r = 1; r < aoa.length; r++) {
    const zebra = r % 2 === 1; // 1,3,5.. bantlı
    for (let c = 0; c < nCols; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cell: any = ws[addr];
      if (!cell) continue;
      const col = cols[c];
      const align = col.align || (col.money ? 'right' : 'left');
      cell.s = {
        border: ALL_BORDERS,
        alignment: { horizontal: align, vertical: 'center' },
        ...(zebra ? { fill: ZEBRA_FILL } : {}),
      };
      if (col.money && typeof cell.v === 'number') cell.z = FMT_MONEY;
    }
  }
  ws['!rows'] = [{ hpt: 20 }];
  return ws;
}

function appendHidden(wb: XLSX.WorkBook, hiddenNames: string[]) {
  wb.Workbook = wb.Workbook || {};
  wb.Workbook.Sheets = wb.SheetNames.map(n => ({ Hidden: (hiddenNames.includes(n) ? 1 : 0) as 0 | 1 }));
}

export const exportToExcel = (state: BudgetState) => {
  const wb = XLSX.utils.book_new();

  // Geçerli ay + geçerli geçmiş (bozuk veriye karşı: <= gerçek ay, son 60 ay)
  const actualDate = new Date();
  const actualMonthStr = `${actualDate.getFullYear()}-${String(actualDate.getMonth() + 1).padStart(2, '0')}`;
  const validHistory = state.history
    .filter(h => h.month <= actualMonthStr)
    .sort((a, b) => b.month.localeCompare(a.month))
    .slice(0, 60);

  interface MB {
    month: string; income: number; rollover: number; ykIncome: number; ykRollover: number;
    fixed: FixedExpense[]; daily: DailyExpense[]; cc: CCDebt[]; custom: CustomIncome[]; isCurrent: boolean;
  }
  const buckets: MB[] = [];
  buckets.push({
    month: state.currentMonth, income: state.income, rollover: state.rollover,
    ykIncome: state.ykIncome || 0, ykRollover: state.ykRollover || 0,
    fixed: state.fixedExpenses || [], daily: state.dailyExpenses || [], cc: state.ccDebts || [],
    custom: state.customIncomes || [], isCurrent: true,
  });
  validHistory.forEach(h => buckets.push({
    month: h.month, income: h.income, rollover: h.rollover,
    ykIncome: h.ykIncome || 0, ykRollover: h.ykRollover || 0,
    fixed: h.fixedExpenses || [], daily: h.dailyExpenses || [], cc: h.ccDebts || [],
    custom: h.customIncomes || [], isCurrent: false,
  }));
  buckets.sort((a, b) => b.month.localeCompare(a.month));

  // --- Özet ---
  const ozetRows: Row[] = buckets.map(b => ({
    [H.AY]: b.month,
    [H.DURUM]: b.isCurrent ? 'Mevcut' : 'Geçmiş',
    [H.GELIR]: b.income,
    [H.DEVREDEN]: b.rollover,
    [H.YKGELIR]: b.ykIncome,
    [H.YKDEVREDEN]: b.ykRollover,
    [H.SABIT_TOPLAM]: sum(b.fixed.map(f => f.amount)),
    [H.GUNLUK_NET]: sum(b.daily.map(d => d.amount)),
    [H.KK_TOPLAM]: sum(b.cc.map(c => c.amount)),
  }));
  const OZET_COLS: ColDef[] = [
    { header: H.AY, width: 10, align: 'center' },
    { header: H.DURUM, width: 9, align: 'center' },
    { header: H.GELIR, width: 16, money: true },
    { header: H.DEVREDEN, width: 16, money: true },
    { header: H.YKGELIR, width: 14, money: true },
    { header: H.YKDEVREDEN, width: 14, money: true },
    { header: H.SABIT_TOPLAM, width: 16, money: true },
    { header: H.GUNLUK_NET, width: 16, money: true },
    { header: H.KK_TOPLAM, width: 16, money: true },
  ];

  // --- Sabit Giderler ---
  const fixedRows: Row[] = [];
  buckets.forEach(b => b.fixed.forEach(f => fixedRows.push({
    [H.AY]: b.month, [H.BASLIK]: f.title, [H.TUTAR]: f.amount,
    [H.ODENDI]: f.isPaid ? 'Evet' : 'Hayır', [HID.ID]: f.id,
  })));
  const FIXED_COLS: ColDef[] = [
    { header: H.AY, width: 10, align: 'center' },
    { header: H.BASLIK, width: 34 },
    { header: H.TUTAR, width: 16, money: true },
    { header: H.ODENDI, width: 9, align: 'center' },
    { header: HID.ID, width: 2, hidden: true },
  ];

  // --- Günlük Harcamalar ---
  const dailyRows: Row[] = [];
  buckets.forEach(b => b.daily.forEach(d => dailyRows.push({
    [H.AY]: b.month, [H.TARIH]: d.date, [H.ACIKLAMA]: d.description,
    [H.TUTAR]: d.amount, [H.TUR]: d.type || 'NAKIT', [HID.ID]: d.id,
  })));
  const DAILY_COLS: ColDef[] = [
    { header: H.AY, width: 10, align: 'center' },
    { header: H.TARIH, width: 12, align: 'center' },
    { header: H.ACIKLAMA, width: 34 },
    { header: H.TUTAR, width: 16, money: true },
    { header: H.TUR, width: 8, align: 'center' },
    { header: HID.ID, width: 2, hidden: true },
  ];

  // --- KK Borçları ---
  const ccRows: Row[] = [];
  buckets.forEach(b => b.cc.forEach(c => ccRows.push({
    [H.AY]: b.month, [H.ACIKLAMA]: c.description, [H.TUTAR]: c.amount,
    [H.TAKSIT]: (c.currentInstallment && c.totalInstallments) ? `${c.currentInstallment}/${c.totalInstallments}` : '',
    [HID.ID]: c.id, [HID.INST]: c.installmentId || '',
    [HID.CUR]: c.currentInstallment ?? '', [HID.TOT]: c.totalInstallments ?? '',
  })));
  const CC_COLS: ColDef[] = [
    { header: H.AY, width: 10, align: 'center' },
    { header: H.ACIKLAMA, width: 34 },
    { header: H.TUTAR, width: 16, money: true },
    { header: H.TAKSIT, width: 10, align: 'center' },
    { header: HID.ID, width: 2, hidden: true },
    { header: HID.INST, width: 2, hidden: true },
    { header: HID.CUR, width: 2, hidden: true },
    { header: HID.TOT, width: 2, hidden: true },
  ];

  // --- Taksitler (global) ---
  const instRows: Row[] = (state.installments || []).map(i => ({
    [H.ACIKLAMA]: i.description, [H.TOPLAM]: i.totalAmount, [H.TAKSIT_SAYISI]: i.installmentCount,
    [H.KALAN]: i.remainingInstallments, [H.AYLIK]: i.monthlyAmount, [H.BASLANGIC]: i.startDate, [HID.ID]: i.id,
  }));
  const INST_COLS: ColDef[] = [
    { header: H.ACIKLAMA, width: 34 },
    { header: H.TOPLAM, width: 16, money: true },
    { header: H.TAKSIT_SAYISI, width: 12, align: 'center' },
    { header: H.KALAN, width: 10, align: 'center' },
    { header: H.AYLIK, width: 16, money: true },
    { header: H.BASLANGIC, width: 12, align: 'center' },
    { header: HID.ID, width: 2, hidden: true },
  ];

  // --- Ek Gelirler (customIncomes: cari + geçmiş; gelecek-ay ek gelirleri _state JSON'unda) ---
  const ekRows: Row[] = [];
  buckets.forEach(b => (b.custom || []).forEach(ci => ekRows.push({
    [H.AY]: b.month, [H.BASLIK]: ci.title, [H.TUTAR]: ci.amount, [H.TUR]: ci.type || 'NAKIT',
    [HID.VGT]: ci.vault_gold_type || '', [HID.VAMT]: ci.vault_amount ?? '',
    [HID.VOWN]: ci.vault_owner || '', [HID.VNOTE]: ci.vault_note || '', [HID.ID]: ci.id,
  })));
  const EK_COLS: ColDef[] = [
    { header: H.AY, width: 10, align: 'center' },
    { header: H.BASLIK, width: 34 },
    { header: H.TUTAR, width: 16, money: true },
    { header: H.TUR, width: 10, align: 'center' },
    { header: HID.VGT, width: 2, hidden: true },
    { header: HID.VAMT, width: 2, hidden: true },
    { header: HID.VOWN, width: 2, hidden: true },
    { header: HID.VNOTE, width: 2, hidden: true },
    { header: HID.ID, width: 2, hidden: true },
  ];

  // --- _state (gizli): TÜM state JSON olarak -> KAYIPSIZ geri yükleme (customIncomes, futureData,
  //     creditCards, ayarlar, assetBudgets, kart/ödeme bağları... hepsi). history anti-bozulma
  //     için validHistory ile sınırlı (export davranışıyla aynı). 32K hücre sınırına karşı parçalı. ---
  const safeState: BudgetState = { ...state, history: validHistory };
  const stateChunks = chunkString(JSON.stringify(safeState), 30000);
  const stateRows: Row[] = stateChunks.map((c, i) => ({ i, chunk: c }));
  const STATE_COLS: ColDef[] = [
    { header: 'i', width: 6 },
    { header: 'chunk', width: 80 },
  ];

  // --- _meta (gizli) ---
  const metaRows: Row[] = [
    { [H.ANAHTAR]: 'format', [H.DEGER]: 'HB-xlsx-2' },
    { [H.ANAHTAR]: 'version', [H.DEGER]: state.version },
    { [H.ANAHTAR]: 'currentMonth', [H.DEGER]: state.currentMonth },
    { [H.ANAHTAR]: 'exportedAt', [H.DEGER]: getTodayStr() },
  ];
  const META_COLS: ColDef[] = [
    { header: H.ANAHTAR, width: 16 },
    { header: H.DEGER, width: 24 },
  ];

  XLSX.utils.book_append_sheet(wb, buildTableSheet(OZET_COLS, ozetRows), SHEET.OZET);
  XLSX.utils.book_append_sheet(wb, buildTableSheet(FIXED_COLS, fixedRows), SHEET.FIXED);
  XLSX.utils.book_append_sheet(wb, buildTableSheet(DAILY_COLS, dailyRows), SHEET.DAILY);
  XLSX.utils.book_append_sheet(wb, buildTableSheet(CC_COLS, ccRows), SHEET.CC);
  XLSX.utils.book_append_sheet(wb, buildTableSheet(INST_COLS, instRows), SHEET.INST);
  XLSX.utils.book_append_sheet(wb, buildTableSheet(EK_COLS, ekRows), SHEET.EK);
  XLSX.utils.book_append_sheet(wb, buildTableSheet(STATE_COLS, stateRows), SHEET.STATE);
  XLSX.utils.book_append_sheet(wb, buildTableSheet(META_COLS, metaRows), SHEET.META);
  appendHidden(wb, [SHEET.STATE, SHEET.META]);

  XLSX.writeFile(wb, `Butce_Yedek_${getTodayStr()}.xlsx`);
};

// ================= IMPORT =================

export const importFromExcel = (file: File): Promise<BudgetState> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const wb = XLSX.read(e.target?.result, { type: 'binary' });
        // 1) KAYIPSIZ: gizli _state JSON'u varsa birebir geri yükle.
        const fromJson = parseStateJson(wb);
        if (fromJson) { resolve(fromJson); return; }
        // 2) Görünür yeni düzen, 3) eski yedek formatı (geriye dönük uyum).
        const names = wb.SheetNames;
        const isNew = names.includes(SHEET.FIXED) || names.includes(SHEET.META) || names.includes(SHEET.OZET);
        resolve(isNew ? parseNewFormat(wb) : parseOldFormat(wb));
      } catch (error) {
        reject(error);
      }
    };
    reader.onerror = (error) => reject(error);
    reader.readAsBinaryString(file);
  });
};

// Gizli _state sayfasındaki parçalı JSON'u birleştirip BudgetState'e çözer. Yoksa/bozuksa null
// döner (çağıran görünür düzene düşer). Döndürülen state loadState -> migrateState'ten geçer.
function parseStateJson(wb: XLSX.WorkBook): BudgetState | null {
  try {
    const sheet = wb.Sheets[SHEET.STATE];
    if (!sheet) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = XLSX.utils.sheet_to_json(sheet) as any[];
    if (!rows.length) return null;
    rows.sort((a, b) => (Number(a.i) || 0) - (Number(b.i) || 0));
    const json = rows.map(r => String(r.chunk ?? '')).join('');
    if (!json) return null;
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.currentMonth !== 'string') return null;
    return parsed as BudgetState;
  } catch {
    return null;
  }
}

function parseNewFormat(wb: XLSX.WorkBook): BudgetState {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rowsOf = (name: string): any[] => (wb.Sheets[name] ? (XLSX.utils.sheet_to_json(wb.Sheets[name]) as any[]) : []);
  const ozet = rowsOf(SHEET.OZET);
  const fixed = rowsOf(SHEET.FIXED);
  const daily = rowsOf(SHEET.DAILY);
  const cc = rowsOf(SHEET.CC);
  const inst = rowsOf(SHEET.INST);
  const ek = rowsOf(SHEET.EK);
  const meta = rowsOf(SHEET.META);

  // Geçerli ay: önce _meta, yoksa Özet'te Durum='Mevcut'
  let currentMonth = toLocalMonthStr();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const metaMap: Record<string, any> = {};
  meta.forEach(r => { if (r[H.ANAHTAR] != null) metaMap[String(r[H.ANAHTAR])] = r[H.DEGER]; });
  if (metaMap.currentMonth) {
    currentMonth = String(metaMap.currentMonth);
  } else {
    const cur = ozet.find(r => r[H.DURUM] === 'Mevcut');
    if (cur && cur[H.AY]) currentMonth = String(cur[H.AY]);
  }

  const newState: BudgetState = {
    version: 6, currentMonth, income: 0, rollover: 0, ykIncome: 0, ykRollover: 0,
    fixedExpenses: [], customIncomes: [], dailyExpenses: [], ccDebts: [], installments: [], history: [], futureData: {},
  };

  const histMap: Record<string, MonthlyHistory> = {};
  const ensureHist = (m: string): MonthlyHistory => {
    if (!histMap[m]) {
      histMap[m] = { month: m, income: 0, rollover: 0, ykIncome: 0, ykRollover: 0, fixedExpenses: [], dailyExpenses: [], ccDebts: [] };
    }
    return histMap[m];
  };

  // Aylık skalerler (Özet)
  ozet.forEach(r => {
    const m = String(r[H.AY] ?? '').trim();
    if (!m) return;
    const inc = Number(r[H.GELIR]) || 0;
    const rol = Number(r[H.DEVREDEN]) || 0;
    const yki = Number(r[H.YKGELIR]) || 0;
    const ykr = Number(r[H.YKDEVREDEN]) || 0;
    if (m === currentMonth) {
      newState.income = inc; newState.rollover = rol; newState.ykIncome = yki; newState.ykRollover = ykr;
    } else {
      const h = ensureHist(m);
      h.income = inc; h.rollover = rol; h.ykIncome = yki; h.ykRollover = ykr;
    }
  });

  fixed.forEach(r => {
    const m = String(r[H.AY] ?? '').trim();
    const item: FixedExpense = {
      id: r[HID.ID] || generateId(),
      title: r[H.BASLIK], amount: Number(r[H.TUTAR]) || 0, isPaid: r[H.ODENDI] === 'Evet',
    };
    (m === currentMonth ? newState.fixedExpenses : ensureHist(m).fixedExpenses).push(item);
  });

  daily.forEach(r => {
    const m = String(r[H.AY] ?? '').trim();
    const item: DailyExpense = {
      id: r[HID.ID] || generateId(),
      date: r[H.TARIH], description: r[H.ACIKLAMA], amount: Number(r[H.TUTAR]) || 0, type: r[H.TUR] || 'NAKIT',
    };
    (m === currentMonth ? newState.dailyExpenses : ensureHist(m).dailyExpenses).push(item);
  });

  cc.forEach(r => {
    const m = String(r[H.AY] ?? '').trim();
    const item: CCDebt = {
      id: r[HID.ID] || generateId(),
      description: r[H.ACIKLAMA], amount: Number(r[H.TUTAR]) || 0,
      installmentId: r[HID.INST] || undefined,
      currentInstallment: r[HID.CUR] !== '' && r[HID.CUR] != null ? Number(r[HID.CUR]) : undefined,
      totalInstallments: r[HID.TOT] !== '' && r[HID.TOT] != null ? Number(r[HID.TOT]) : undefined,
    };
    (m === currentMonth ? newState.ccDebts : ensureHist(m).ccDebts).push(item);
  });

  inst.forEach(r => {
    newState.installments.push({
      id: r[HID.ID] || generateId(),
      description: r[H.ACIKLAMA], totalAmount: Number(r[H.TOPLAM]) || 0,
      installmentCount: Number(r[H.TAKSIT_SAYISI]) || 1, remainingInstallments: Number(r[H.KALAN]) || 0,
      monthlyAmount: Number(r[H.AYLIK]) || 0, startDate: r[H.BASLANGIC],
    });
  });

  ek.forEach(r => {
    const m = String(r[H.AY] ?? '').trim();
    const item: CustomIncome = {
      id: r[HID.ID] || generateId(),
      title: r[H.BASLIK], amount: Number(r[H.TUTAR]) || 0, type: r[H.TUR] || 'NAKIT',
    };
    const vgt = r[HID.VGT]; if (vgt) item.vault_gold_type = String(vgt);
    const vamt = r[HID.VAMT]; if (vamt !== '' && vamt != null) item.vault_amount = Number(vamt);
    const vown = r[HID.VOWN]; if (vown) item.vault_owner = String(vown);
    const vnote = r[HID.VNOTE]; if (vnote) item.vault_note = String(vnote);
    if (m === currentMonth) {
      newState.customIncomes.push(item);
    } else {
      const h = ensureHist(m);
      (h.customIncomes = h.customIncomes || []).push(item);
    }
  });

  newState.history = Object.keys(histMap)
    .sort((a, b) => b.localeCompare(a))
    .map(k => histMap[k]);
  return newState;
}

// ---- ESKİ format (geriye dönük uyum; eski yedekler bu yolla açılır) ----
function parseOldFormat(wb: XLSX.WorkBook): BudgetState {
  const newState: BudgetState = {
    version: 6, currentMonth: toLocalMonthStr(), income: 0, rollover: 0, ykIncome: 0, ykRollover: 0,
    fixedExpenses: [], customIncomes: [], dailyExpenses: [], ccDebts: [], installments: [], history: [], futureData: {},
  };

  const sheetNames = wb.SheetNames;
  const currentSheetName = sheetNames.find(n => n.startsWith('Mevcut'));

  if (currentSheetName) {
    const json = XLSX.utils.sheet_to_json(wb.Sheets[currentSheetName]);
    parseSheetData(json, newState, true);
  } else if (sheetNames.length > 0) {
    const json = XLSX.utils.sheet_to_json(wb.Sheets[sheetNames[0]]);
    parseSheetData(json, newState, true);
  }

  sheetNames.forEach(name => {
    if (name === currentSheetName) return;
    if (/^\d{4}-\d{2}$/.test(name)) {
      const json = XLSX.utils.sheet_to_json(wb.Sheets[name]);
      const histEntry: MonthlyHistory = {
        month: name, income: 0, rollover: 0, ykIncome: 0, ykRollover: 0,
        fixedExpenses: [], dailyExpenses: [], ccDebts: [],
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const temp: any = { ...histEntry, installments: [] };
      parseSheetData(json, temp, false);
      histEntry.income = temp.income;
      histEntry.rollover = temp.rollover;
      histEntry.ykIncome = temp.ykIncome;
      histEntry.ykRollover = temp.ykRollover;
      histEntry.fixedExpenses = temp.fixedExpenses;
      histEntry.dailyExpenses = temp.dailyExpenses;
      histEntry.ccDebts = temp.ccDebts;
      newState.history.push(histEntry);
    }
  });

  newState.history.sort((a, b) => b.month.localeCompare(a.month));
  return newState;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseSheetData(json: any[], targetState: BudgetState | any, isCurrent: boolean) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json.forEach((row: any) => {
    if (row.Section === 'Ay' && isCurrent) targetState.currentMonth = row.Value;
    if (row.Section === 'Gelir (Nakit)') targetState.income = Number(row.Value) || 0;
    if (row.Section === 'Devreden (Nakit)') targetState.rollover = Number(row.Value) || 0;
    if (row.Section === 'Yemek Kartı Geliri') targetState.ykIncome = Number(row.Value) || 0;
    if (row.Section === 'Yemek Kartı Devreden') targetState.ykRollover = Number(row.Value) || 0;

    if (row.Type === 'FixedExpense') {
      const exp: FixedExpense = {
        id: row.ID || generateId(), title: row.Title, amount: Number(row.Amount) || 0, isPaid: row.IsPaid === 'Evet',
      };
      if (!targetState.fixedExpenses) targetState.fixedExpenses = [];
      targetState.fixedExpenses.push(exp);
    }

    if (row.Type === 'DailyExpense') {
      const exp: DailyExpense = {
        id: row.ID || generateId(), date: row.Date, description: row.Description,
        amount: Number(row.Amount) || 0, type: row.ExpenseType,
      };
      if (!targetState.dailyExpenses) targetState.dailyExpenses = [];
      targetState.dailyExpenses.push(exp);
    }

    if (row.Type === 'CCDebt') {
      const debt: CCDebt = {
        id: row.ID || generateId(), description: row.Description, amount: Number(row.Amount) || 0,
        installmentId: row.InstallmentId,
        currentInstallment: row.CurrentInstallment ? Number(row.CurrentInstallment) : undefined,
        totalInstallments: row.TotalInstallments ? Number(row.TotalInstallments) : undefined,
      };
      if (!targetState.ccDebts) targetState.ccDebts = [];
      targetState.ccDebts.push(debt);
    }

    if (isCurrent && row.Type === 'Installment') {
      const inst: Installment = {
        id: row.ID || generateId(), description: row.Description, totalAmount: Number(row.TotalAmount) || 0,
        installmentCount: Number(row.InstallmentCount) || 1, remainingInstallments: Number(row.RemainingInstallments) || 0,
        monthlyAmount: Number(row.MonthlyAmount) || 0, startDate: row.StartDate,
      };
      if (!targetState.installments) targetState.installments = [];
      targetState.installments.push(inst);
    }
  });
}

function generateId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).substring(2, 15);
}
