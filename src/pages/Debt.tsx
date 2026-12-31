import { useDraftState } from '../hooks/useDraftState';
import { useBudget, generateId, resolveCardId, cardCutoffOf, installmentSliceAmount } from '../context/BudgetContext';
import { Card } from '../components/ui/Card';
import React, { useMemo, useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Trash2, CalendarClock, CreditCard, Pencil, X, ChevronLeft, ChevronRight, ChevronDown, ChevronUp, Check } from 'lucide-react';
import { cn, scrollToElement, scrollToSearchKey, getTodayStr, isDebtPending, statementMonth, ayinGunu, ccSettleDate } from '../lib/utils';
import { searchKeyFor } from '../lib/search';
import { SearchTrigger } from '../components/SearchTrigger';
import { PrivacyTrigger } from '../components/PrivacyTrigger';
import { Secret } from '../components/Secret';
import { SuggestInput } from '../components/SuggestInput';
import { MonthNavigator } from '../components/MonthNavigator';
import { useSharedSelect } from '../context/SelectModeContext';
import { SelectionBar } from '../components/SelectionBar';
import { format } from 'date-fns';
import { tr } from 'date-fns/locale';
import type { CCDebt, Installment } from '../types';

/** "YYYY-MM" ayina n ay ekler (n negatif olabilir) ve yine "YYYY-MM" doner. */
const addMonthsStr = (ym: string, n: number): string => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, (m - 1) + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/** İki "YYYY-MM" arasi ay farki (b - a). Taksit dilim no'su k = monthDiffStr(first, ay)+1 icin. */
const monthDiffStr = (a: string, b: string): number => {
  const [ya, ma] = a.split('-').map(Number);
  const [yb, mb] = b.split('-').map(Number);
  return (yb - ya) * 12 + (mb - ma);
};

/**
 * Taksit "ödeme günü" MOBİL rozeti (`sm:hidden`): fiyatın hemen solunda, YALNIZ
 * takvim ikonu (tarih yazısı YOK — yanda kalem açıklamasını kısaltmasın). Tıklayınca
 * "Ödeme günü: <tarih>" baloncuğu açılır; baloncuk TEMA-UYUMLU (bg-popover/border),
 * dışarı tıklayınca kapanır. e.stopPropagation: çoklu-seçim moduyla çakışmasın.
 * (Masaüstünde tam metin ayrı; açıklamanın yanında statik gösterilir.)
 */
function SettleDueBadge({ dateStr }: { dateStr: string }) {
  const [open, setOpen] = useState(false);
  const label = format(new Date(dateStr), 'd MMMM', { locale: tr });
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const t = setTimeout(() => document.addEventListener('click', close), 0);
    return () => { clearTimeout(t); document.removeEventListener('click', close); };
  }, [open]);
  return (
    <span className="relative shrink-0 sm:hidden">
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
        aria-label={`Ödeme günü: ${label}`}
        className="inline-flex items-center justify-center p-1.5 rounded-md bg-sky-500/15 text-sky-600 dark:text-sky-400"
      >
        <CalendarClock size={14} className="shrink-0" />
      </button>
      {open && (
        <span
          role="tooltip"
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-full mt-1 z-30 whitespace-nowrap rounded-md border border-border bg-popover text-popover-foreground text-[11px] font-medium px-2 py-1 shadow-lg"
        >
          Ödeme günü: {label}
        </span>
      )}
    </span>
  );
}

export default function Debt() {
  const { state, viewDate, setViewDate, addCCDebt, updateCCDebt, deleteCCDebt, addInstallment, deleteInstallment, setInstallmentOverride, convertBillToInstallment, addDailyExpense, askConfirmation, todayStr, ccDueNotices, dismissCCDueNotice, statementCutoffDay, creditCards } = useBudget();

  // --- Coklu kredi karti: tarih barinin altinda kart-cevirir bar. Tümü YOK; sayfa 1. kartta acilir,
  // ‹ › ile kartlar arasi gecilir. Yalniz Borç sayfasi gruplamasi; Bilanço tek toplam. Yonetim Ayarlar'da. ---
  const cards = creditCards && creditCards.length ? creditCards : [];
  const multiCard = cards.length >= 2;
  // Sayfa daima 1. kartta acilir; oturum icinde flip-bar ile degistirilir (kalici degil).
  const [selectedCardId, setSelectedCardId] = useState<string>('');
  const effSel = cards.some(c => c.id === selectedCardId) ? selectedCardId : (cards[0]?.id || '');
  const flipCard = (delta: number) => {
    const order = cards.map(c => c.id);
    if (!order.length) return;
    const i = Math.max(0, order.indexOf(effSel));
    setSelectedCardId(order[(i + delta + order.length) % order.length]);
  };
  // Eklenen borc/taksit her zaman goruntulenen (secili) karta gider.
  const targetCardId = effSel || resolveCardId(undefined);
  const cardById = (id?: string) => cards.find(c => c.id === resolveCardId(id));

  // --- Global arama deep-link tuketimi (viewDate goToRecord'da ayarlanir; burada scroll + temizlik) ---
  const dlLocation = useLocation();
  const dlNavigate = useNavigate();
  useEffect(() => {
    const dl = (dlLocation.state as { deepLink?: { key?: string; cardId?: string | null } } | null)?.deepLink;
    if (!dl || !dl.key) return;
    // Bildirim/arama ilgili KARTI da secmeli; aksi halde borc baska kartta olup DOM'da bulunmaz.
    if (dl.cardId) setSelectedCardId(resolveCardId(dl.cardId));
    scrollToSearchKey(dl.key);
    dlNavigate(dlLocation.pathname, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dlLocation.key]);

  const [description, setDescription] = useDraftState('debt_draft_desc', '');
  const [amount, setAmount] = useDraftState('debt_draft_amount', '');
  const [date, setDate] = useDraftState('debt_draft_date', getTodayStr());

  // Taksit modu
  const [isInstallment, setIsInstallment] = useDraftState('debt_draft_is_inst', false);
  const [installmentCount, setInstallmentCount] = useDraftState('debt_draft_inst_count', '2');
  const [transactionType, setTransactionType] = useDraftState<'SPEND' | 'PAY'>('debt_draft_tx_type', 'SPEND');
  const [editingId, setEditingId] = useDraftState<string | null>('debt_draft_editing_id', null);
  // Duzenlenen harcama "sonradan taksitlendirilebilir" mi (tek-cekim gider, cari/gelecek) + karti.
  const [editConvertible, setEditConvertible] = useState(false);
  const [editCardId, setEditCardId] = useState<string | undefined>(undefined);
  // Duzenlenen kalem bir FATURA kart borcu (bill-cc-<id>) ise fatura id'si; degilse null.
  // Fatura dönüşümü convertBillToInstallment ile yapilir (fatura "Odendi" kalir).
  const [editBillId, setEditBillId] = useState<string | null>(null);
  // Harcama, bakilan aydan farkli bir ekstreye dustugunde gosterilen gecici bilgi notu.
  const [addedNote, setAddedNote] = useState('');

  // "YYYY-MM" -> "Agustos 2026" (Turkce ay adi).
  const formatStatementMonth = (ym: string) => {
    const [y, m] = ym.split('-').map(Number);
    return format(new Date(y, m - 1, 1), 'LLLL yyyy', { locale: tr });
  };

  // Tablo satirlari icin kisa ay: "Ağu 2026".
  const formatShortMonth = (ym: string) => {
    const [y, m] = ym.split('-').map(Number);
    return format(new Date(y, m - 1, 1), 'LLL yyyy', { locale: tr });
  };

  // "Devam eden taksitler" bolum modu: false = normal liste (eskisi gibi), true = ay-ay plan
  // gorunumu. Basliktaki takvim ikonu ile acilir/kapanir (kalici degil).
  const [planMode, setPlanMode] = useState(false);
  // Plan modunda hangi taksitin ay-ay tablosu acik (kart basina bagimsiz; kalici degil).
  const [openPlanIds, setOpenPlanIds] = useState<Set<string>>(() => new Set());
  // Plan-modu tablosunda elle duzenlenen dilim (cari + gelecek). null => duzenleme yok.
  const [editSlice, setEditSlice] = useState<{ instId: string; month: string } | null>(null);
  const [editSliceVal, setEditSliceVal] = useState('');
  const commitEditSlice = () => {
    if (!editSlice) return;
    const v = editSliceVal.trim().replace(',', '.');
    const num = parseFloat(v);
    // Bos ya da gecersiz => override kaldir (varsayilana don); gecerli => o ayi sabitle.
    setInstallmentOverride(editSlice.instId, editSlice.month, v === '' || !Number.isFinite(num) ? null : Math.abs(num));
    setEditSlice(null);
    setEditSliceVal('');
  };
  const togglePlan = (id: string) => setOpenPlanIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  // Acik birakilan taksit detayini: plan<->normal moduna gecince veya kart (sekme) degisince kapat.
  // (Baska sayfaya gecis zaten bileseni unmount edip sifirlar.) Her giriste sade/kapali baslasin.
  useEffect(() => {
    setOpenPlanIds(prev => (prev.size ? new Set() : prev));
  }, [planMode, effSel]);

  // ORTAK (sayfalar-arasi) coklu secim: Borç TUM kredi kartlari + İşlemler Nakit tek ₺
  // toplamda birlesir. Kart/ay/plan degisince SIFIRLANMAZ (tum kartlardan secebilmek icin).
  const sel = useSharedSelect();
  // Borç'un ortak toplama 'kk' katkisi: TUM kartlarin (state.ccDebts, viewDate-turetilmis)
  // secili borclarinin net'i. visibleDebts tek karti gosterir; katki tum kartlari kapsar.
  const kkSel = state.ccDebts.filter(d => sel.isSelected(d.id));
  const kkCount = kkSel.length;
  const kkNet = kkSel.reduce((s, d) => s + d.amount, 0);
  useEffect(() => { sel.setContribution('kk', { count: kkCount, net: kkNet }); }, [kkCount, kkNet, sel.setContribution]);

  const uniqueDescriptions = useMemo(() => {
    const descriptions = new Set<string>();
    state.history.forEach(h => {
        h.ccDebts.forEach(d => {
            if (d.description) descriptions.add(d.description.trim());
        });
    });
    state.ccDebts.forEach(d => {
        if (d.description) descriptions.add(d.description.trim());
    });
    return Array.from(descriptions).filter(Boolean).sort();
  }, [state.history, state.ccDebts]);

  const handleEdit = (debt: CCDebt) => {
    // If it's linked to an installment, warn or handle?
    // User requested "butun harcama kalemleri".
    // Editing a single month of an installment is possible via updateCCDebt.
    // We won't allow converting a debt to installment or vice versa easily here, just basic fields.
    setEditingId(debt.id);
    setDescription(debt.description);
    setAmount(Math.abs(debt.amount).toString());
    setTransactionType(debt.amount >= 0 ? 'PAY' : 'SPEND');
    setIsInstallment(false); // baslangicta tek cekim; asagida "Taksitlendir" ile acilir
    // Sonradan taksitlendirilebilir mi? (1) Gercek tek-cekim GIDER (amount<0, zaten-taksit degil,
    // projeksiyon/fatura degil) VEYA (2) FATURA kart borcu (bill-cc-<id>) -> convertBillToInstallment.
    // Her ikisi de yalniz CARI/GELECEK ayda (gecmis ekstre kapandigi icin haric).
    const isBillCc = /^bill-cc-/.test(debt.id);
    setEditBillId(isBillCc ? debt.id.replace(/^bill-cc-/, '') : null);
    // ÖKSÜZ dilim: installmentId var ama ebeveyn plan YOK (ör. eski revert-bug kalıntısı) -> artık
    // bagimsiz bir harcama gibi; tekrar taksitlendirilebilsin. GERÇEK dilim (ebeveyn canli) haric.
    const hasLiveParent = !!debt.installmentId && state.installments.some(i => i.id === debt.installmentId);
    const regularCharge = debt.amount < 0 && !hasLiveParent && !/^(bill-cc|proj-bill-cc|proj)-/.test(debt.id);
    setEditConvertible((isBillCc || regularCharge) && viewDate >= getLocalMonth());
    setEditCardId(debt.cardId);
    if (debt.date) {
        setDate(debt.date);
    } else {
        setDate(getTodayStr());
    }

    // Scroll to top
    scrollToElement('edit-form-card');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditConvertible(false);
    setEditCardId(undefined);
    setEditBillId(null);
    setDescription('');
    setAmount('');
    setDate(getTodayStr());
    setTransactionType('SPEND');
    setIsInstallment(false);

    sessionStorage.removeItem('debt_draft_desc');
    sessionStorage.removeItem('debt_draft_amount');
    sessionStorage.removeItem('debt_draft_date');
    sessionStorage.removeItem('debt_draft_is_inst');
    sessionStorage.removeItem('debt_draft_inst_count');
    sessionStorage.removeItem('debt_draft_editing_id');
  };

  // Sayfadan ayrilinca ACIK DUZENLEME iptal (kalici editingId draft'i temizlenir).
  const editCleanupRef = useRef<() => void>(() => {});
  editCleanupRef.current = () => { if (editingId) cancelEdit(); };
  useEffect(() => () => editCleanupRef.current(), []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description || !amount || !date) return;
    setAddedNote('');

    const numAmount = parseFloat(amount);

    if (editingId) {
        // SONRADAN TAKSİTLENDİRME: tek-cekim gider duzenlenirken "Taksitlendir" acildiysa,
        // mevcut tek satiri SIL + yerine taksit plani kur. Girilen tutar = TOPLAM; ilk dilim =
        // harcamanin tarihi -> ayni ekstre (A kurali kalanini sonraki aylara dagitir).
        if (isInstallment && editConvertible) {
            const count = parseInt(installmentCount);
            if (count < 2) return;
            if (editBillId) {
                // FATURA kart borcu -> fatura "Odendi" kalir; tek bill-cc yerine taksit dilimleri.
                const ok = await askConfirmation(
                    `Bu fatura ${count} taksit olarak bölünecek. Fatura "Ödendi" kalır; kart yükü ${count} aya yayılır. Onaylıyor musunuz?`
                );
                if (!ok) return;
                convertBillToInstallment(editBillId, count, Math.abs(numAmount));
            } else {
                // Normal tek-cekim gider -> mevcut satir silinir + taksit plani kurulur.
                const ok = await askConfirmation(
                    `Bu harcama ${count} taksit olarak bölünecek; mevcut tek çekim kaydı kaldırılacak. Onaylıyor musunuz?`
                );
                if (!ok) return;
                const total = -Math.abs(numAmount);
                deleteCCDebt(editingId);
                addInstallment({
                    description,
                    cardId: editCardId,
                    totalAmount: total,
                    installmentCount: count,
                    monthlyAmount: installmentSliceAmount({ totalAmount: total, installmentCount: count }, count),
                    startDate: new Date(date).toISOString(),
                    convertedFromSingle: true, // "Taksiti sil" -> tek harcamaya geri don
                });
            }
            setEditingId(null);
        } else {
            // Update existing debt
            const finalAmount = transactionType === 'PAY' ? Math.abs(numAmount) : -Math.abs(numAmount);
            updateCCDebt(editingId, {
                description,
                amount: finalAmount,
                date
            });
            setEditingId(null);
        }
    } else {
        if (transactionType === 'PAY') {
            // Ortak bag: KK ödeme kaydi ile TL çıkışını bagla (silme/düzenlemede eşlenir).
            const paymentLinkId = generateId();
            addCCDebt({ description, amount: Math.abs(numAmount), date, paymentLinkId, cardId: targetCardId });
            // Otomatik olarak nakitten de düşmesini sağlıyoruz (Nakit gider olarak eklenir)
            addDailyExpense({
                // `date` zaten yerel "YYYY-MM-DD"; ISO'ya çevrilirse tam zaman damgası
                // olur ve İşlemler listesinde aynı gün ayrı bir grup olarak bölünür.
                date,
                description: description,
                amount: -Math.abs(numAmount),
                type: 'NAKIT',
                paymentLinkId
            });
        } else {
            const debtAmount = -Math.abs(numAmount);

            if (isInstallment) {
              const count = parseInt(installmentCount);
              if (count < 2) return;

              const total = debtAmount; // girilen "Toplam tutar" (negatif); aylik dilimler bundan turer
              addInstallment({
                description,
                cardId: targetCardId,
                totalAmount: total,
                installmentCount: count,
                // Temsili aylik = A kuralinin taban dilimi (son dilim hep taban). Gercek dilim
                // tutarlari installmentSliceAmount ile turetilir; bu alan yalniz gosterim/legacy.
                monthlyAmount: installmentSliceAmount({ totalAmount: total, installmentCount: count }, count),
                startDate: new Date(date).toISOString()
              });
            } else {
              addCCDebt({ description, amount: debtAmount, date, cardId: targetCardId });
            }
        }
    }

    // Islem/taksit TARIHE gore farkli bir aya dustuyse o aya gec + bilgi notu goster (duzenleme haric).
    // Taksitte ilk dilimin tarihi = baslangic tarihi, dolayisiyla ayni hesap gecerli. Kesim varsa
    // kesim-ayi, yoksa tarihin takvim ayi kullanilir.
    const effCutoff = cardCutoffOf(creditCards, targetCardId, statementCutoffDay);
    // Yeni kayitta hep; DUZENLEMEDE yalniz duz (taksitsiz) borclarda: tarih kesim gununun karsi
    // tarafina gecip kalem baska bir ekstreye TASINDIYSA kullaniciyi o aya goturup bilgi ver.
    // (Taksit duzenlemesi sil+ekle ile materyalize oldugundan kendi yolunu izler.)
    if (!editingId || !isInstallment) {
      let s = statementMonth(date, effCutoff);
      // Taksitte GEÇMİŞ-başlangıçta ilk görünür dilim CARİ ayda materyalize edilir; geçmiş (boş) aya gitme.
      if (isInstallment && s && s < getLocalMonth()) s = getLocalMonth();
      if (s && s !== viewDate) {
        setViewDate(s);
        const moved = !!editingId;
        setAddedNote(effCutoff
          ? `Bu ${isInstallment ? 'taksit' : 'harcama'} ${formatStatementMonth(s)} ekstresine ${moved ? 'taşındı' : 'eklendi'} (kesim günü ${effCutoff}).`
          : `Bu ${isInstallment ? 'taksit' : 'harcama'} ${formatStatementMonth(s)} ayına ${moved ? 'taşındı' : 'eklendi'}.`);
      }
    }

    setDescription('');
    setAmount('');
    setDate(getTodayStr());
    setIsInstallment(false);
    setInstallmentCount('2');
    setEditConvertible(false);
    setEditCardId(undefined);
    setEditBillId(null);

    sessionStorage.removeItem('debt_draft_desc');
    sessionStorage.removeItem('debt_draft_amount');
    sessionStorage.removeItem('debt_draft_date');
    sessionStorage.removeItem('debt_draft_is_inst');
    sessionStorage.removeItem('debt_draft_inst_count');
    sessionStorage.removeItem('debt_draft_editing_id');
  };

  // Total Debt is sum. Spending is negative. Payment is positive.
  // Result is negative balance (e.g. -5000).
  // Display as positive magnitude.
  // Gunu gelmemis (bu ayda ileri tarihli) borclar toplama girmez; gunu gelince girer.
  const getLocalMonth = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };
  const isCurrentMonth = viewDate === getLocalMonth();
  // Seçili karta göre süzülmüş borçlar (Tümü'de hepsi). Toplam/pending/liste bundan hesaplanır.
  const visibleDebts = useMemo(
    () => state.ccDebts.filter(d => resolveCardId(d.cardId) === effSel),
    [state.ccDebts, effSel]
  );
  // Taksitli kalemler görünen günün BİR GÜN SONRASINDA yerleşir (ccSettleDate); bekleme/toplam
  // kararları bu efektif tarihe göre. Görünen debt.date değişmez.
  // Bu ayin gunu gelmis (odenmis kabul) kalemlerinin NET toplami (ISARETLI).
  // Harcamalar negatif, odemeler pozitif biriktigi icin isaret durumu dogrudan verir:
  //   < 0 -> net BORC (odenecek, kirmizi) | > 0 -> net FAZLA ODEME / lehte (yesil) | ~0 -> notr
  const totalDebtRaw = visibleDebts
    .filter(d => !isDebtPending(ccSettleDate(d), isCurrentMonth, todayStr))
    .reduce((sum, d) => sum + d.amount, 0);
  const totalDebt = Math.abs(totalDebtRaw);
  // Ust kart durumu (plan modunda her zaman "Kalan Toplam Borc" -> borc gibi gosterilir).
  const dueState: 'debt' | 'credit' | 'zero' =
    planMode || totalDebtRaw < -0.005 ? 'debt' : totalDebtRaw > 0.005 ? 'credit' : 'zero';
  const dueAmountClass = dueState === 'debt' ? 'text-red-500' : dueState === 'credit' ? 'text-green-500' : 'text-muted-foreground';
  const dueCardClass = dueState === 'debt'
    ? 'bg-gradient-to-br from-transparent to-red-500/12 border-red-500/25'
    : dueState === 'credit'
      ? 'bg-gradient-to-br from-transparent to-green-500/12 border-green-500/25'
      : 'bg-gradient-to-br from-transparent to-secondary/20 border-border';
  const dueLabel = planMode ? 'Kalan Toplam Borç' : dueState === 'credit' ? 'Bu Ay Fazla Ödeme' : 'Bu Ay Ödenecek';
  // Tüm kartların toplamı (= Bilanço'daki tek sayı). Belirli kart seçiliyken ikincil satırda gösterilir.
  const grandTotalDebt = Math.abs(
    state.ccDebts
      .filter(d => !isDebtPending(ccSettleDate(d), isCurrentMonth, todayStr))
      .reduce((sum, d) => sum + d.amount, 0)
  );
  const pendingCount = visibleDebts.filter(d => isDebtPending(ccSettleDate(d), isCurrentMonth, todayStr)).length;
  // "Ara ödemeler": CARI ayda, SEÇİLİ karta ŞU ANA KADAR gerçekleşmiş ödemeler (Ödeme/Yatırma =
  // amount>0; ileri tarihli/bekleyen HARİÇ). Ay bitince (geçmiş ay) gösterilmez.
  const interimPayments = isCurrentMonth
    ? visibleDebts
        .filter(d => d.amount > 0 && !isDebtPending(ccSettleDate(d), isCurrentMonth, todayStr))
        .reduce((sum, d) => sum + d.amount, 0)
    : 0;

  // Bir taksitin BELLI bir aydaki GERCEK tutari: gerceklesmis dilim (bu ay/gecmis) -> o ayin
  // ccDebt'inde installmentId eslesen kalemin tutari; gelecek ay -> futureData override; yoksa
  // varsayilan monthlyAmount. Boylece ekstrede tek ay duzenlenince plan tablosu/toplamlar da yansir.
  const instMonthAmt = (inst: Installment, month: string): number => {
    const cur = state.currentMonth;
    if (month === cur) {
      const d = (state.ccDebts || []).find(x => x.installmentId === inst.id);
      if (d) return Math.abs(d.amount);
    } else if (month < cur) {
      const d = (state.history || []).find(h => h.month === month)?.ccDebts?.find(x => x.installmentId === inst.id);
      if (d) return Math.abs(d.amount);
    } else {
      const ov = state.futureData?.[month]?.installmentOverrides?.[inst.id];
      if (ov !== undefined) return Math.abs(ov);
    }
    // Varsayilan: A kurali ile o dilimin tutari (toplam/sayi + kurus dagitimi).
    const first = inst.startMonth
      || statementMonth((inst.startDate || '').slice(0, 10), cardCutoffOf(cards, inst.cardId, statementCutoffDay))
      || getLocalMonth();
    const k = monthDiffStr(first, month) + 1;
    return Math.abs(installmentSliceAmount(inst, k));
  };
  // Bir taksitin TUM dilimlerinin (her ay kendi guncel tutariyla) toplami.
  const installmentTotal = (inst: Installment): number => {
    const first = inst.startMonth
      || statementMonth((inst.startDate || '').slice(0, 10), cardCutoffOf(cards, inst.cardId, statementCutoffDay))
      || getLocalMonth();
    let sum = 0;
    for (let k = 1; k <= inst.installmentCount; k++) sum += instMonthAmt(inst, addMonthsStr(first, k - 1));
    return sum;
  };

  // Plan modunda ust kartta gosterilecek "Kalan Toplam Borc" (SECILI kart):
  //  (1) bu ayin gunu GELMEMIS (pending) borclari + (2) goruntulenen aydan SONRAKI aylara dusen
  //  taksit dilimleri (her ay KENDI guncel tutariyla). Gunu gelmis (odenmis kabul) bu-ay borclari
  //  HARIC. Ileri tarihli tek cekimler DAHIL DEGIL (kullanici karari).
  const planDebt = (() => {
    const thisMonthPending = Math.abs(
      visibleDebts.filter(d => isDebtPending(ccSettleDate(d), isCurrentMonth, todayStr)).reduce((s, d) => s + d.amount, 0)
    );
    let futureInstallments = 0;
    (state.installments || []).forEach(inst => {
      if (resolveCardId(inst.cardId) !== effSel) return;
      const first = inst.startMonth
        || statementMonth((inst.startDate || '').slice(0, 10), cardCutoffOf(cards, inst.cardId, statementCutoffDay))
        || getLocalMonth();
      for (let k = 1; k <= inst.installmentCount; k++) {
        const m = addMonthsStr(first, k - 1);
        if (m > viewDate) futureInstallments += instMonthAmt(inst, m);
      }
    });
    return { thisMonthPending, futureInstallments, total: thisMonthPending + futureInstallments };
  })();
  // Karta göre + görüntülenen aya kadar BAŞLAMIŞ ve BİTMEMİŞ taksitler (ileri-başlangıçlı plan
  // başlayana dek gizli; tümü ödenmiş plan gizli).
  // Bir taksitin BİTİŞ sira anahtari: "YYYY-MM"(bitis ayi) + gun + tam tarih (kararli).
  // Bitis ayi = ilk dilim ekstre ayi (sabit capa startMonth) + (adet-1) ay.
  const installmentEndKey = (i: Installment): string => {
    const firstMonth = i.startMonth
      || statementMonth((i.startDate || '').slice(0, 10), cardCutoffOf(cards, i.cardId, statementCutoffDay))
      || getLocalMonth();
    const endMonth = addMonthsStr(firstMonth, i.installmentCount - 1);
    const day = String(Number((i.startDate || '').slice(8, 10)) || 0).padStart(2, '0');
    return `${endMonth}-${day}-${i.startDate || ''}`;
  };
  // Once EN ERKEN bitecek taksit, sonra sirayla; ayni ay bitenler gune gore. Yeni eklenenler
  // de bu siraya otomatik oturur (render aninda siralanir).
  const visibleInstallments = state.installments
    .filter(
      i => resolveCardId(i.cardId) === effSel
        && (!i.startMonth || i.startMonth <= viewDate)
        && (i.remainingInstallments === undefined || i.remainingInstallments > 0)
    )
    .sort((a, b) => {
      const k = installmentEndKey(a).localeCompare(installmentEndKey(b));
      return k !== 0 ? k : (a.description || '').localeCompare(b.description || '', 'tr');
    });

  const groupedDebts = useMemo(() => {
    const groups: Record<string, CCDebt[]> = {};
    const noDateGroup: CCDebt[] = [];

    visibleDebts.forEach(debt => {
      if (debt.date) {
        if (!groups[debt.date]) groups[debt.date] = [];
        // Son eklenen borc/odeme gun icinde en ustte gorunsun diye basa ekle
        // (yeni kayitlar diziye sona eklendiginden unshift ile ters siralanir).
        // Islemler sayfasindaki gunluk liste ile ayni davranis.
        groups[debt.date].unshift(debt);
      } else {
        noDateGroup.unshift(debt);
      }
    });

    return { groups, noDateGroup };
  }, [visibleDebts]);

  const sortedDates = useMemo(() => {
    return Object.keys(groupedDebts.groups).sort((a, b) => new Date(b).getTime() - new Date(a).getTime());
  }, [groupedDebts.groups]);


  const isFuture = viewDate > getLocalMonth();
  // Tarih barina cift tiklama gunluk ekstre listesi yerine takvim gorunumunu acar/kapatir.
  // "İşlem Ekle" formu acilir-kapanir (cihaz-bazli tercih; VARSAYILAN KAPALI; duzenlerken zorla acik).
  const [addFormOpen, setAddFormOpen] = useState<boolean>(() => {
    try { return localStorage.getItem('debt_addform_open') === 'true'; } catch { return false; }
  });
  const toggleAddForm = () => setAddFormOpen(o => {
    const n = !o;
    try { localStorage.setItem('debt_addform_open', String(n)); } catch { /* yoksay */ }
    return n;
  });

  return (
    <div id="main-form-container" className="space-y-6">
      <header className="flex flex-col gap-4">
        <div className="flex items-center gap-2 flex-wrap min-h-[40px]">
          <h1 className="text-3xl font-extrabold tracking-tight text-primary">Kredi Kartı Borçları</h1>
          {isFuture && <span className="text-xs bg-blue-500/10 text-blue-500 px-2 py-0.5 rounded">Planlama Modu</span>}
          <SearchTrigger className="hidden md:flex ml-auto" />
          <PrivacyTrigger className="hidden md:flex" />
        </div>
        <MonthNavigator />
      </header>

      {multiCard && (
        <div className="flex items-center justify-between bg-primary/5 border border-primary/15 rounded-xl p-1.5">
          <button type="button" onClick={() => flipCard(-1)} aria-label="Önceki kart" className="p-2 rounded-lg hover:bg-secondary transition-colors">
            <ChevronLeft size={20} />
          </button>
          <div className="flex items-center gap-2 font-medium text-sm">
            <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: cardById(effSel)?.color || '#888' }} />
            {cardById(effSel)?.name}
            <span className="text-xs text-muted-foreground">· {cardCutoffOf(creditCards, effSel, statementCutoffDay) ? `Her ayın ${ayinGunu(cardCutoffOf(creditCards, effSel, statementCutoffDay)!)}` : 'kesim yok'}</span>
          </div>
          <button type="button" onClick={() => flipCard(1)} aria-label="Sonraki kart" className="p-2 rounded-lg hover:bg-secondary transition-colors">
            <ChevronRight size={20} />
          </button>
        </div>
      )}

      {addedNote && (
        <div className="flex items-start gap-2 p-3 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 text-sm border border-blue-500/20">
          <CalendarClock size={16} className="mt-0.5 shrink-0" />
          <span>{addedNote}</span>
        </div>
      )}

      {ccDueNotices.length > 0 && (
        <div className="space-y-2">
          {ccDueNotices.map((debt) => {
            const dateText = debt.date === todayStr
              ? 'bugün'
              : (debt.date ? `${format(new Date(debt.date), 'd MMMM yyyy', { locale: tr })} tarihinde` : '');
            return (
              <div key={debt.id} className="flex items-center justify-between gap-3 p-4 rounded-xl border border-sky-500/40 bg-sky-500/10">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="p-2 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400 shrink-0">
                    <CreditCard size={18} />
                  </div>
                  <div className="text-sm text-foreground min-w-0 leading-relaxed">
                    <span className="font-semibold"><Secret>{Math.abs(debt.amount).toLocaleString('tr-TR')} ₺</Secret></span> tutarındaki <span className="font-semibold">{debt.description}</span> harcamanız <span className="font-semibold">{dateText}</span> kredi kartı ekstrenize eklendi.
                  </div>
                </div>
                <button
                  onClick={() => dismissCCDueNotice(debt.id)}
                  title="Bildirimi kapat"
                  className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-secondary shrink-0"
                >
                  <X size={18} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <Card title={`${cardById(effSel)?.name || 'Kredi Kartı'} — ${dueLabel}`} className={dueCardClass}>
        <div className={`text-3xl font-bold mt-2 ${dueAmountClass}`}>
          <Secret>{(planMode ? planDebt.total : totalDebt).toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s|\u00A0/g, '')}</Secret>
        </div>
        {planMode ? (
          <>
            <div className="text-xs text-muted-foreground mt-1">bu ay kalan (günü gelmemiş) + gelecek ay taksitleri</div>
            <div className="grid grid-cols-2 gap-3 mt-3 pt-3 border-t border-dashed border-border">
              <div>
                <div className="text-[11px] text-muted-foreground">Bu ay kalan</div>
                <div className="text-sm font-medium mt-0.5"><Secret>{planDebt.thisMonthPending.toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s/g, '')}</Secret></div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">Gelecek ay taksitleri</div>
                <div className="text-sm font-medium mt-0.5"><Secret>{planDebt.futureInstallments.toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s/g, '')}</Secret></div>
              </div>
            </div>
          </>
        ) : (
          <>
            {pendingCount > 0 && (
              <div className="text-xs text-muted-foreground mt-1">
                günü gelmemiş {pendingCount} kalem hariç
              </div>
            )}
            {interimPayments > 0 && (
              <div className="text-xs text-muted-foreground mt-1">
                Ara ödemeler: <span className="text-green-600 dark:text-green-400 font-medium"><Secret>{interimPayments.toLocaleString('tr-TR')} ₺</Secret></span>
              </div>
            )}
            {multiCard && (
              <div className="text-xs text-muted-foreground mt-1">
                Tüm kartlar (Bilanço): <Secret>{grandTotalDebt.toLocaleString('tr-TR')} ₺</Secret>
              </div>
            )}
          </>
        )}
      </Card>

      <div id="edit-form-card"><Card pinOnFocus title={editingId ? "İşlemi Düzenle" : "İşlem Ekle"} collapsible={!editingId} open={addFormOpen} onToggleOpen={toggleAddForm}>
        <form onSubmit={handleSubmit} className="space-y-3 mt-2">
          {/* Standart sıra (İşlemler ile aynı): Tür -> Tarih -> Tutar -> Açıklama -> butonlar.
              Stil de İşlemler ile aynı: h-11 · rounded-xl, aynı buton görünümü. */}
          <div className="flex gap-2">
             <button
               type="button"
               onClick={() => { setTransactionType('SPEND'); setIsInstallment(false); }}
               className={cn(
                 "flex-1 flex items-center justify-center gap-2 h-11 rounded-xl border transition-colors",
                 transactionType === 'SPEND' ? "bg-red-500/10 border-red-500 text-red-500" : "bg-secondary border-transparent text-muted-foreground"
               )}
             >
               Harcama (Borç)
             </button>
             <button
               type="button"
               onClick={() => { setTransactionType('PAY'); setIsInstallment(false); }}
               className={cn(
                 "flex-1 flex items-center justify-center gap-2 h-11 rounded-xl border transition-colors",
                 transactionType === 'PAY' ? "bg-green-500/10 border-green-500 text-green-500" : "bg-secondary border-transparent text-muted-foreground"
               )}
             >
               Ödeme (Yatırma)
             </button>
          </div>

          {/* Tarih kendi satirinda. */}
          <div className="space-y-1">
             <label className="text-xs text-muted-foreground">Tarih</label>
             <input
               type="date"
               value={date}
               onChange={(e) => setDate(e.target.value)}
               className="w-full h-11 px-3 rounded-xl bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
             />
          </div>

          {/* Tutar; taksitliyken "Toplam tutar" (aylik dilimler A kurali ile turetilir) + Taksit adedi ayni satirda. */}
          <div className="flex gap-2">
             <div className="flex-1 space-y-1">
               <label className="text-xs text-muted-foreground">{isInstallment ? 'Toplam tutar' : 'Tutar'}</label>
               <input
                 type="number"
                 placeholder="0.00"
                 value={amount}
                 onChange={(e) => setAmount(e.target.value)}
                 className="w-full h-11 px-3 rounded-xl bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
               />
             </div>

             {isInstallment && (
               <div className="flex-1 space-y-1">
                 <label className="text-xs text-muted-foreground">Taksit</label>
                 <input
                   type="number"
                   min="2"
                   max="24"
                   value={installmentCount}
                   onChange={(e) => setInstallmentCount(e.target.value)}
                   className="w-full h-11 px-3 rounded-xl bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                 />
               </div>
             )}
          </div>

          {/* Taksitli: girilen toplamdan A kurali ile aylik dilim onizlemesi (kurus dagitimi). */}
          {isInstallment && (() => {
            const total = Math.abs(parseFloat(amount)) || 0;
            const cnt = parseInt(installmentCount) || 0;
            if (total <= 0 || cnt < 2) return null;
            const s1 = Math.abs(installmentSliceAmount({ totalAmount: total, installmentCount: cnt }, 1));
            const sBase = Math.abs(installmentSliceAmount({ totalAmount: total, installmentCount: cnt }, cnt));
            const fmt = (n: number) => n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            return (
              <div className="text-[11px] text-muted-foreground -mt-1 px-0.5">
                {cnt} taksit × {fmt(sBase)}₺{s1 !== sBase ? ` (ilk ay ${fmt(s1)}₺)` : ''} = {fmt(total)}₺
              </div>
            );
          })()}

          {/* Açıklama (öneri kutusu) — İşlemler ile aynı sırada en altta. */}
          <div className="space-y-1">
             <label className="text-xs text-muted-foreground">Açıklama</label>
             <SuggestInput
               suggestions={uniqueDescriptions}
               placeholder="Harcama/Ödeme"
               value={description}
               onChange={setDescription}
               className="w-full h-11 px-3 rounded-xl bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
             />
          </div>

          <div className="flex items-center gap-2 mt-2">
             {/* Yeni harcamada: Tek Çekim/Taksitli. Duzenlemede: yalniz tek-cekim gider
                 donusturulebiliyorsa (editConvertible) "Taksitlendir" olarak cikar. */}
             {((transactionType === 'SPEND' && !editingId) || (editingId && editConvertible)) && (
               <button
                 type="button"
                 onClick={() => setIsInstallment(!isInstallment)}
                 disabled={viewDate < getLocalMonth()}
                 className={cn(
                   "flex-1 flex items-center justify-center gap-2 h-11 rounded-xl border transition-colors",
                   isInstallment ? "bg-primary/10 border-primary text-primary" : "bg-secondary border-transparent text-muted-foreground",
                   viewDate < getLocalMonth() && "opacity-50 cursor-not-allowed"
                 )}
               >
                 <CalendarClock size={16} />
                 {isInstallment ? 'Taksitli' : (editingId ? 'Taksitlendir' : 'Tek Çekim')}
               </button>
             )}

             {editingId && (
               <button
                 type="button"
                 onClick={cancelEdit}
                 className="flex-1 h-11 bg-secondary text-foreground font-medium rounded-xl hover:bg-secondary/80 transition-colors flex items-center justify-center gap-2"
               >
                 <X size={20} /> İptal
               </button>
             )}

             <button
               type="submit"
               className="flex-[2] h-11 bg-primary text-primary-foreground font-medium rounded-xl hover:bg-primary/90 transition-colors"
             >
               {editingId ? (isInstallment && editConvertible ? 'Taksitlendir' : 'Güncelle') : 'Ekle'}
             </button>
          </div>
          {viewDate < getLocalMonth() && (
             <div className="text-xs text-muted-foreground text-center mt-2">
                Geçmiş aylara yeni taksit planı eklenemez, sadece tek çekim harcama eklenebilir.
             </div>
          )}
        </form>
      </Card></div>

      {/* Active Installments Section */}
      {visibleInstallments.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">Devam Eden Taksitler</h2>
            <button
              type="button"
              onClick={() => setPlanMode(v => !v)}
              aria-pressed={planMode}
              aria-label={planMode ? 'Normal görünüme dön' : 'Taksit planını göster'}
              title={planMode ? 'Normal görünüm' : 'Taksit planı'}
              className={cn(
                "inline-flex items-center justify-center w-9 h-9 rounded-lg border transition-colors",
                planMode ? "bg-primary/10 border-primary text-primary" : "border-border text-muted-foreground hover:text-foreground hover:bg-secondary"
              )}
            >
              <CalendarClock size={18} />
            </button>
          </div>
          <div className="grid gap-3">
            {visibleInstallments.map((inst) => {
               const current = inst.installmentCount - inst.remainingInstallments + 1;
               const planOpen = openPlanIds.has(inst.id);
               const instCount = inst.installmentCount;
               // Sabit capa startMonth'tan tur; yoksa (legacy) tarih+kesimden hesapla.
               const firstMonth = inst.startMonth
                 || statementMonth((inst.startDate || '').slice(0, 10), cardCutoffOf(cards, inst.cardId, statementCutoffDay))
                 || getLocalMonth();
               const safeCurrent = Number.isFinite(current) ? current : 1;
               const remainingCount = Math.max(0, instCount - safeCurrent + 1);
               // Kalan tutar: kalan dilimlerin (safeCurrent..count) her ay kendi guncel tutari toplami.
               const remainingAmt = (() => { let s = 0; for (let k = safeCurrent; k <= instCount; k++) s += instMonthAmt(inst, addMonthsStr(firstMonth, k - 1)); return s; })();
               const endMonth = addMonthsStr(firstMonth, instCount - 1);

               // Normal (eski) gorunum: takvim ikonu kapaliyken.
               if (!planMode) {
                 return (
                   <div key={inst.id} data-search-key={searchKeyFor('installment', inst.id)} className="p-4 rounded-xl bg-secondary/30 border border-border">
                      <div className="flex justify-between items-start mb-2">
                         <div>
                           <div className="font-medium">{inst.description}</div>
                           <div className="text-xs text-muted-foreground">
                             Toplam: <Secret>{installmentTotal(inst).toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s/g, '')}</Secret>
                           </div>
                         </div>
                         <div className="text-right">
                           <div className="font-bold text-red-500">
                             <Secret>{Math.abs(inst.monthlyAmount).toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s/g, '')}</Secret>/ay
                           </div>
                           <div className="flex items-center justify-end gap-2 mt-1">
                              <div className="text-xs text-muted-foreground bg-secondary px-2 py-0.5 rounded-full">
                                {current} / {inst.installmentCount}
                              </div>
                              <button
                                onClick={async () => {
                                  if (await askConfirmation('Bu taksit planını silmek istediğinize emin misiniz? Gelecek aylar için ödeme oluşmayacaktır.')) {
                                    deleteInstallment(inst.id);
                                  }
                                }}
                                className="text-muted-foreground hover:text-destructive transition-colors"
                              >
                                <Trash2 size={16} />
                              </button>
                           </div>
                         </div>
                      </div>
                      <div className="h-2 bg-secondary rounded-full overflow-hidden">
                         <div
                           className="h-full bg-primary transition-all"
                           style={{ width: `${(current / inst.installmentCount) * 100}%` }}
                         />
                      </div>
                   </div>
                 );
               }

               // Plan gorunumu: takvim ikonu acikken (ay-ay acilir-kapanir kart).
               return (
                 <div key={inst.id} data-search-key={searchKeyFor('installment', inst.id)} className="rounded-xl bg-secondary/30 border border-border overflow-hidden">
                    <button
                      type="button"
                      onClick={() => togglePlan(inst.id)}
                      aria-expanded={planOpen}
                      aria-label={planOpen ? 'Taksit planını gizle' : 'Taksit planını göster'}
                      className="w-full flex items-center justify-between gap-3 p-4 text-left"
                    >
                       <div className="min-w-0">
                         <div className="font-medium truncate">{inst.description}</div>
                         <div className="text-xs text-muted-foreground mt-0.5">
                           Toplam <Secret>{installmentTotal(inst).toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s/g, '')}</Secret>
                         </div>
                       </div>
                       <div className="flex items-center gap-3 shrink-0">
                         {/* Son taksit ayi yalniz KAPALIYKEN basliktaki iki satirli etikette ("Son taksit"
                             ustte, ay altta -> her zaman sigar); acilinca kaybolur, panel kutusunda kalir. */}
                         {!planOpen && (
                           <div className="text-right leading-tight">
                             <div className="text-[11px] text-muted-foreground">Son taksit</div>
                             <div className="text-[13px] font-medium text-foreground">{formatStatementMonth(endMonth)}</div>
                           </div>
                         )}
                         {planOpen
                           ? <ChevronUp size={20} className="text-muted-foreground" />
                           : <ChevronDown size={20} className="text-muted-foreground" />}
                       </div>
                    </button>

                    {planOpen && (
                      <div className="px-4 pb-4">
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <span className="text-sm font-semibold text-red-500">
                            <Secret>{Math.abs(inst.monthlyAmount).toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s/g, '')}</Secret>/ay
                          </span>
                          <span className="text-xs text-muted-foreground bg-secondary px-2 py-0.5 rounded-full">
                            {current} / {inst.installmentCount}
                          </span>
                        </div>
                        <div className="h-2 bg-secondary rounded-full overflow-hidden mb-3">
                          <div className="h-full bg-primary transition-all" style={{ width: `${(current / inst.installmentCount) * 100}%` }} />
                        </div>

                        <div className="grid grid-cols-3 gap-2 mb-3">
                          <div className="bg-secondary/50 rounded-lg px-2.5 py-2">
                            <div className="text-[11px] text-muted-foreground">Son taksit</div>
                            <div className="text-sm font-medium mt-0.5">{formatStatementMonth(endMonth)}</div>
                          </div>
                          <div className="bg-secondary/50 rounded-lg px-2.5 py-2">
                            <div className="text-[11px] text-muted-foreground">Kalan</div>
                            <div className="text-sm font-medium mt-0.5">{remainingCount} taksit</div>
                          </div>
                          <div className="bg-secondary/50 rounded-lg px-2.5 py-2">
                            <div className="text-[11px] text-muted-foreground">Kalan tutar</div>
                            <div className="text-sm font-medium mt-0.5 text-red-500">
                              <Secret>{remainingAmt.toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s/g, '')}</Secret>
                            </div>
                          </div>
                        </div>

                        <table className="w-full text-[13px]" style={{ tableLayout: 'fixed' }}>
                          <thead>
                            <tr className="text-[11px] text-muted-foreground text-left">
                              <th className="font-normal py-1 px-1.5" style={{ width: '14%' }}>No</th>
                              <th className="font-normal py-1 px-1.5" style={{ width: '34%' }}>Ay</th>
                              <th className="font-normal py-1 px-1.5 text-right" style={{ width: '29%' }}>Tutar</th>
                              <th className="font-normal py-1 px-1.5 text-right" style={{ width: '23%' }}>Durum</th>
                            </tr>
                          </thead>
                          <tbody>
                            {Array.from({ length: instCount }, (_, i) => {
                              const k = i + 1;
                              const month = addMonthsStr(firstMonth, i);
                              const isEnd = k === instCount;
                              const isCurrent = k === safeCurrent;
                              const isPaid = k < safeCurrent;
                              return (
                                <tr key={k} className={cn("border-t border-border", isCurrent && "bg-primary/10")}>
                                  <td className={cn("py-1.5 px-1.5", isCurrent ? "text-primary font-medium" : "text-muted-foreground")}>{k}</td>
                                  <td className={cn("py-1.5 px-1.5", isCurrent ? "text-primary font-medium" : isEnd ? "text-foreground font-medium" : "text-muted-foreground")}>{formatShortMonth(month)}</td>
                                  <td className={cn("py-1.5 px-1.5 text-right", isCurrent ? "text-primary font-medium" : "text-foreground/90")}>
                                    {(() => {
                                      const amt = instMonthAmt(inst, month);
                                      const fmt = amt.toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s/g, '');
                                      const editing = editSlice?.instId === inst.id && editSlice?.month === month;
                                      if (editing) {
                                        return (
                                          <input
                                            autoFocus
                                            type="number"
                                            inputMode="decimal"
                                            value={editSliceVal}
                                            onChange={(e) => setEditSliceVal(e.target.value)}
                                            onBlur={commitEditSlice}
                                            onKeyDown={(e) => {
                                              if (e.key === 'Enter') { e.preventDefault(); commitEditSlice(); }
                                              else if (e.key === 'Escape') { setEditSlice(null); setEditSliceVal(''); }
                                            }}
                                            className="w-full text-right bg-background border border-primary/40 rounded px-1 py-0.5 text-[13px] outline-none focus:ring-1 focus:ring-primary"
                                          />
                                        );
                                      }
                                      // Kalem yuvasi (w-3.5) HER satirda ayni -> tutarlar DAIMA ayni sag hizada.
                                      // Gecmis (odenmis) salt-okunur: bos yuva; cari + gelecek dokununca duzenlenir.
                                      if (isPaid) {
                                        return (
                                          <div className="flex items-center justify-end gap-1">
                                            <Secret>{fmt}</Secret>
                                            <span className="w-3.5 shrink-0" aria-hidden="true" />
                                          </div>
                                        );
                                      }
                                      return (
                                        <button
                                          type="button"
                                          onClick={() => { setEditSlice({ instId: inst.id, month }); setEditSliceVal(String(amt)); }}
                                          className="flex items-center justify-end gap-1 w-full"
                                          title="Tutarı düzenle"
                                        >
                                          <span className="underline decoration-dotted decoration-muted-foreground/50 underline-offset-2">
                                            <Secret>{fmt}</Secret>
                                          </span>
                                          <Pencil size={11} className="w-3.5 shrink-0 text-muted-foreground" />
                                        </button>
                                      );
                                    })()}
                                  </td>
                                  <td className="py-1.5 px-1.5 text-right whitespace-nowrap">
                                    {isEnd ? (
                                      <span className="bg-red-500/10 text-red-500 text-[11px] px-2 py-0.5 rounded-full">Son taksit</span>
                                    ) : isPaid ? (
                                      <span className="text-green-500 inline-flex items-center gap-1"><Check size={13} /> Ödendi</span>
                                    ) : isCurrent ? (
                                      <span className="text-primary font-medium">Bu ekstre</span>
                                    ) : (
                                      <span className="text-muted-foreground">Bekliyor</span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>

                        <div className="flex justify-end mt-3">
                          <button
                            type="button"
                            onClick={async () => {
                              if (await askConfirmation('Bu taksit planını silmek istediğinize emin misiniz? Gelecek aylar için ödeme oluşmayacaktır.')) {
                                deleteInstallment(inst.id);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-border text-red-500 text-xs hover:bg-red-500/10 transition-colors"
                          >
                            <Trash2 size={14} /> Taksiti sil
                          </button>
                        </div>
                      </div>
                    )}
                 </div>
               );
            })}
          </div>
        </div>
      )}

      {!planMode && (
      <div className="space-y-6">
        <div>
          <h2 className="text-lg font-semibold">Bu Ayın Ekstresi</h2>
          {cardCutoffOf(creditCards, effSel, statementCutoffDay) && (
            <p className="text-xs text-muted-foreground mt-0.5">
              Kesim günü: her ayın {ayinGunu(cardCutoffOf(creditCards, effSel, statementCutoffDay)!)}. Bu günden sonraki harcamalar sonraki ekstreye yazılır.
            </p>
          )}
        </div>

        <>
        {sortedDates.map((date) => {
          const dailyTotal = groupedDebts.groups[date].reduce((sum, item) => sum + item.amount, 0);
          // Bu ayda gunu henuz GELMEMIS (ileri tarihli) grup: soluk + "gunu gelmedi" etiketi.
          // Gunu gelince kendiliginden aktiflesir. (Ileri tarihli taksitler de burada soluk kalir.)
          const isPending = isDebtPending(date, isCurrentMonth, todayStr);
          return (
            <div key={date} className={cn("space-y-3 transition-opacity", isPending && "opacity-50")}>
              <div className="flex justify-between items-center ml-1 pr-1">
                <h3 className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                  {format(new Date(date), 'd MMMM yyyy, EEEE', { locale: tr })}
                  {isPending && (
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-500 whitespace-nowrap">
                      günü gelmedi
                    </span>
                  )}
                </h3>
                <span className={cn("text-sm font-bold", dailyTotal >= 0 ? "text-green-500" : "text-red-500")}>
                  {dailyTotal > 0 ? '+' : ''}
                  <Secret>{dailyTotal.toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s|\u00A0/g, '')}</Secret>
                </span>
              </div>

              {groupedDebts.groups[date].map((debt) => {
                // Bu KALEME özel "ödeme günü" (taksitin +1 yerleşmesi). Rozet artık tarih
                // başlığında DEĞİL, yalnız ilgili taksit kaleminde; böylece aynı günün diğer
                // (taksitsiz) kalemleri sanki ertesi gün yansıyacakmış gibi görünmez.
                const settleDueStr = (!isPending && isCurrentMonth && debt.installmentId
                  && isDebtPending(ccSettleDate(debt), isCurrentMonth, todayStr))
                  ? ccSettleDate(debt)
                  : undefined;
                return (
                <div
                  key={debt.id}
                  data-search-key={searchKeyFor('ccdebt', debt.id)}
                  onClick={() => { if (sel.active) sel.toggle(debt.id); }}
                  className={cn(
                    "flex items-center justify-between p-4 rounded-xl glass transition-all",
                    sel.active && "cursor-pointer",
                    sel.isSelected(debt.id) && "ring-2 ring-primary bg-primary/5"
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                     <div {...sel.pressProps(debt.id)} className={cn("shrink-0 p-2 rounded-full cursor-pointer", sel.isSelected(debt.id) ? "bg-primary text-primary-foreground" : debt.amount > 0 ? "bg-green-500/10 text-green-500" : "bg-red-500/10 text-red-500")}>
                       {sel.isSelected(debt.id) ? <Check size={20} /> : <CreditCard size={20} />}
                     </div>
                     {/* MASAÜSTÜ: açık açık tam metin, açıklamanın yanında (statik). Mobilde
                         bu gizli; mobil ikon-rozet sağda fiyatın solunda.
                         Açıklama EN FAZLA 2 satır (line-clamp-2): uzun olunca 2. satıra sarkar,
                         kart boyu sağ sütun (tutar+butonlar ~2 satır) zaten 2-satır yüksekliğinde
                         olduğu için DEĞİŞMEZ → tüm kartlar tek-tip. */}
                     <div className="min-w-0 flex items-center gap-2">
                       <span className="font-medium line-clamp-2">{debt.description}</span>
                       {settleDueStr && (
                         <span className="shrink-0 hidden sm:inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-600 dark:text-sky-400 whitespace-nowrap">
                           <CalendarClock size={12} className="shrink-0" />
                           Ödeme günü: {format(new Date(settleDueStr), 'd MMMM', { locale: tr })}
                         </span>
                       )}
                     </div>
                  </div>

                  <div className="text-right">
                    <div className="flex items-center justify-end gap-2">
                      {/* MOB\u0130L ikon-rozet: fiyat\u0131n hemen solunda (sm:hidden) */}
                      {settleDueStr && <SettleDueBadge dateStr={settleDueStr} />}
                      <div className={cn("font-bold whitespace-nowrap", debt.amount > 0 ? "text-green-500" : "text-red-500")}>
                        {debt.amount > 0 ? '+' : ''}
                        <Secret>{debt.amount.toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s|\u00A0/g, '')}</Secret>
                      </div>
                    </div>
                    {!sel.active && (
                    <div className="flex justify-end gap-3 mt-1">
                      <button
                        onClick={() => handleEdit(debt)}
                        className="text-xs text-primary hover:underline flex items-center gap-1"
                      >
                        <Pencil size={12} /> Düzenle
                      </button>
                      <button
                        onClick={async () => { if (await askConfirmation('Bu kredi kartı borç kaydını silmek istediğinize emin misiniz?')) { deleteCCDebt(debt.id); } }}
                        className="text-xs text-destructive hover:underline flex items-center gap-1"
                      >
                        <Trash2 size={12} /> Sil
                      </button>
                    </div>
                    )}
                  </div>
                </div>
                );
              })}
            </div>
          );
        })}

        {groupedDebts.noDateGroup.length > 0 && (
          <div className="space-y-3">
            <div className="flex justify-between items-center ml-1 pr-1">
              <h3 className="text-sm font-medium text-muted-foreground">Tarihsiz İşlemler</h3>
              <span className={cn(
                "text-sm font-bold",
                groupedDebts.noDateGroup.reduce((sum, item) => sum + item.amount, 0) >= 0 ? "text-green-500" : "text-red-500"
              )}>
                {groupedDebts.noDateGroup.reduce((sum, item) => sum + item.amount, 0) > 0 ? '+' : ''}
                <Secret>{groupedDebts.noDateGroup.reduce((sum, item) => sum + item.amount, 0).toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s|\u00A0/g, '')}</Secret>
              </span>
            </div>

            {groupedDebts.noDateGroup.map((debt) => (
              <div
                key={debt.id}
                data-search-key={searchKeyFor('ccdebt', debt.id)}
                onClick={() => { if (sel.active) sel.toggle(debt.id); }}
                className={cn(
                  "flex items-center justify-between p-4 rounded-xl glass transition-all",
                  sel.active && "cursor-pointer",
                  sel.isSelected(debt.id) && "ring-2 ring-primary bg-primary/5"
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                   <div {...sel.pressProps(debt.id)} className={cn("shrink-0 p-2 rounded-full cursor-pointer", sel.isSelected(debt.id) ? "bg-primary text-primary-foreground" : debt.amount > 0 ? "bg-green-500/10 text-green-500" : "bg-red-500/10 text-red-500")}>
                     {sel.isSelected(debt.id) ? <Check size={20} /> : <CreditCard size={20} />}
                   </div>
                   <div className="min-w-0">
                     <div className="font-medium line-clamp-2">{debt.description}</div>
                   </div>
                </div>

                <div className="text-right">
                  <div className={cn("font-bold whitespace-nowrap", debt.amount > 0 ? "text-green-500" : "text-red-500")}>
                    {debt.amount > 0 ? '+' : ''}
                    <Secret>{debt.amount.toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' }).replace(/\s|\u00A0/g, '')}</Secret>
                  </div>
                  {!sel.active && (
                  <div className="flex justify-end gap-3 mt-1">
                    <button
                      onClick={() => handleEdit(debt)}
                      className="text-xs text-primary hover:underline flex items-center gap-1"
                    >
                      <Pencil size={12} /> Düzenle
                    </button>
                    <button
                      onClick={async () => { if (await askConfirmation('Bu kredi kartı borç kaydını silmek istediğinize emin misiniz?')) { deleteCCDebt(debt.id); } }}
                      className="text-xs text-destructive hover:underline flex items-center gap-1"
                    >
                      <Trash2 size={12} /> Sil
                    </button>
                  </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

         {visibleDebts.length === 0 && (
          <div className="text-center text-muted-foreground py-8">
            Borç kaydı bulunmamaktadır.
          </div>
        )}
        </>
      </div>
      )}

      {/* Secim cubugu sabit (fixed) oldugundan son kalemi ortmesin diye alttan bosluk.
          Kok space-y-6 (24px) + main p-4 + scroll pb-16 (80px) + bu spacer hesaba katilinca
          h-12 (48px) son kart ile cubuk arasini ~kartlar-arasi (12px) kadar birakir. */}
      {sel.active && sel.total.count > 0 && <div className="h-12" aria-hidden="true" />}

      {sel.active && sel.total.count > 0 && (
        // BIRLESIK ₺ toplam: tum kartlarin secili borclari + İşlemler'den secili Nakit.
        <SelectionBar
          count={sel.total.count}
          amountText={`${sel.total.net > 0 ? '+' : ''}${sel.total.net.toLocaleString('tr-TR')} ₺`}
          onClose={sel.exit}
        />
      )}
    </div>
  );
}
