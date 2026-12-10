import { useState, useEffect, useRef } from 'react';
import { useDraftState } from '../hooks/useDraftState';
import { useBudget, isFixedExpenseOverdue, daysInMonth, CC_DEBT_TITLE, buildAllowanceExpense } from '../context/BudgetContext';
import { useAuth } from '../context/AuthContext';
import { Card } from '../components/ui/Card';
import { Plus, Trash2, CheckCircle, Circle, Pencil, X, Check } from 'lucide-react';
import { MonthNavigator } from '../components/MonthNavigator';
import { cn, scrollToElement, scrollToSearchKey } from '../lib/utils';
import { searchKeyFor } from '../lib/search';
import { SearchTrigger } from '../components/SearchTrigger';
import { PrivacyTrigger } from '../components/PrivacyTrigger';
import { Secret } from '../components/Secret';
import { SecretInput } from '../components/SecretInput';
import { useLocation, useNavigate } from 'react-router-dom';
import type { FixedExpense, CustomIncome } from '../types';
import { VaultSection } from '../components/VaultSection';
import { PlannedVaultSection } from '../components/PlannedVaultSection';
import { IncomeChangeModal } from '../components/IncomeChangeModal';


const formatTitleCase = (str: string) => {
  if (str === 'NAKIT') return 'Türk Lirası';
  return str.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
};

export default function FixedExpenses() {
  const { hasVault } = useAuth();
  const {
    state,
    viewDate,
    addFixedExpense,
    updateFixedExpense,
    toggleFixedExpense,
    deleteFixedExpense,
    addCustomIncome,
    deleteCustomIncome,
    updateCustomIncome,
    updateIncome,
    applyIncomeChange,
    updateRollover,
    updateYkIncome,
    updateYkRollover,
    dailyAllowance,
    updateDailyAllowance,
    showMealCard,
    showVault,
    vaultRecords,
    askConfirmation
  } = useBudget();

  // --- Global arama deep-link tuketimi (viewDate goToRecord'da ayarlanir; burada scroll + temizlik) ---
  const dlLocation = useLocation();
  const dlNavigate = useNavigate();
  useEffect(() => {
    const dl = (dlLocation.state as { deepLink?: { key?: string } } | null)?.deepLink;
    if (!dl || !dl.key) return;
    scrollToSearchKey(dl.key);
    dlNavigate(dlLocation.pathname, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dlLocation.key]);

  const isGoldType = (type: string) => {
    const lower = type.toLowerCase();
    const goldKeywords = ['gram', 'çeyrek', 'yarım', 'tam', 'ata', 'reşat', 'ayar', 'bilezik', 'altın', 'has', 'külçe'];
    return goldKeywords.some(kw => lower.includes(kw));
  };

  const activeCurrencies = Array.from(new Set(
    vaultRecords
      .map(r => r.gold_type)
      .filter(t => !isGoldType(t))
  ));

  const [title, setTitle] = useDraftState('fixed_draft_title', '');
  const [amount, setAmount] = useDraftState('fixed_draft_amount', '');
  const [expenseType, setExpenseType] = useState('NAKIT');
  const [editingId, setEditingId] = useDraftState<string | null>('fixed_draft_editing_id', null);

  const [incomeTitle, setIncomeTitle] = useDraftState('fixed_draft_inc_title', '');
  const [incomeAmount, setIncomeAmount] = useDraftState('fixed_draft_inc_amount', '');
  const [incomeType, setIncomeType] = useState('NAKIT');
  // Ek Sabit Gelir duzenleme (useState -> baska sayfaya gecince otomatik iptal).
  const [editingIncomeId, setEditingIncomeId] = useState<string | null>(null);

  // Gunluk harclik girdisi yerel tutulur: hesap yazarken anlik gorunur ama
  // global state'e ancak tik tusuna basilinca yazilir.
  const [allowanceInput, setAllowanceInput] = useState('');
  // Harçlık düzenleyici: satırdaki kalemle açılan/kapanan panel (yalnız gelecek ayda, tek harçlık kalemi).
  const [allowanceEditorOpen, setAllowanceEditorOpen] = useState(false);
  // Gelir değişikliği popup'ı: hangi gelir (ana/YK), yeni değer, değişken-gelir sorulsun mu.
  const [incomeModal, setIncomeModal] = useState<{ field: 'income' | 'ykIncome'; value: number; allowVariable: boolean } | null>(null);
  const [income, setIncome] = useState(state.income.toString());
  const [rollover, setRollover] = useState(state.rollover.toFixed(2));
  const [ykIncome, setYkIncome] = useState((state.ykIncome || 0).toString());
  const [ykRollover, setYkRollover] = useState((state.ykRollover || 0).toFixed(2));

  useEffect(() => {
    setIncome(state.income.toString());
    setRollover(Number(state.rollover).toFixed(2));
    setYkIncome((state.ykIncome || 0).toString());
    setYkRollover(Number(state.ykRollover || 0).toFixed(2));
    setAllowanceInput(dailyAllowance > 0 ? String(dailyAllowance) : '');
  }, [state.income, state.rollover, state.ykIncome, state.ykRollover, viewDate, dailyAllowance]);

  // Ay değişince harçlık düzenleyici panelini kapat (başka aya açık taşınmasın).
  useEffect(() => { setAllowanceEditorOpen(false); }, [viewDate]);

  const handleIncomeSave = () => {
    if (incomeModal) return; // popup zaten açıksa tekrar tetikleme (blur + Enter/✓ çakışması)
    const val = parseFloat(income) || 0;
    if (val === state.income) return; // değişmediyse popup yok
    // Geçmiş aya bakarken: popup yok, eski davranış (yalnız o ay).
    if (viewDate < getLocalDateMonth()) { updateIncome(val); return; }
    // Current/future: Maaş mı Değişken mi? sor.
    setIncomeModal({ field: 'income', value: val, allowVariable: true });
  };

  const handleRolloverSave = () => {
    updateRollover(parseFloat(rollover) || 0);
  };

  const handleYkIncomeSave = () => {
    if (incomeModal) return; // popup zaten açıksa tekrar tetikleme
    const val = parseFloat(ykIncome) || 0;
    if (val === (state.ykIncome || 0)) return; // değişmediyse popup yok
    if (viewDate < getLocalDateMonth()) { updateYkIncome(val); return; }
    // YK gelirinde değişken gelir yok -> doğrudan 6/12 sorulur.
    setIncomeModal({ field: 'ykIncome', value: val, allowVariable: false });
  };

  const handleYkRolloverSave = () => {
    updateYkRollover(parseFloat(ykRollover) || 0);
  };

  const handleEdit = (expense: FixedExpense) => {
    setEditingId(expense.id);
    setTitle(expense.title);
    setAmount(expense.amount.toString());
    setExpenseType(expense.type || 'NAKIT');
    scrollToElement('edit-form-card');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setTitle('');
    setAmount('');
    setExpenseType('NAKIT');

    sessionStorage.removeItem('fixed_draft_title');
    sessionStorage.removeItem('fixed_draft_amount');
    sessionStorage.removeItem('fixed_draft_editing_id');
  };

  // Sayfadan ayrilinca ACIK DUZENLEME iptal (kalici editingId draft'i temizlenir).
  const editCleanupRef = useRef<() => void>(() => {});
  editCleanupRef.current = () => {
    if (editingId) cancelEdit();          // Sabit Gider duzenlemesi
    if (editingIncomeId) cancelIncomeEdit(); // Ek Sabit Gelir duzenlemesi (mod + alanlar tam iptal)
  };
  useEffect(() => () => editCleanupRef.current(), []);

  const handleAddCustomIncome = (e: React.FormEvent) => {
    e.preventDefault();
    if (!incomeTitle || !incomeAmount) return;

    const data = { title: incomeTitle, amount: parseFloat(incomeAmount), type: incomeType };
    if (editingIncomeId) {
      updateCustomIncome(editingIncomeId, data);
    } else {
      addCustomIncome(data);
    }
    setEditingIncomeId(null);
    setIncomeTitle('');
    setIncomeAmount('');
    setIncomeType('NAKIT');

    sessionStorage.removeItem('fixed_draft_inc_title');
    sessionStorage.removeItem('fixed_draft_inc_amount');
  };

  const handleEditIncome = (income: CustomIncome) => {
    setEditingIncomeId(income.id);
    setIncomeTitle(income.title);
    setIncomeAmount(income.amount.toString());
    setIncomeType(income.type || 'NAKIT');
    scrollToElement('edit-income-form-card');
  };

  const cancelIncomeEdit = () => {
    setEditingIncomeId(null);
    setIncomeTitle('');
    setIncomeAmount('');
    setIncomeType('NAKIT');
    sessionStorage.removeItem('fixed_draft_inc_title');
    sessionStorage.removeItem('fixed_draft_inc_amount');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title || !amount) return;

    if (editingId) {
      updateFixedExpense(editingId, {
        title,
        amount: parseFloat(amount),
        type: expenseType
      });
      setEditingId(null);
    } else {
      addFixedExpense({ title, amount: parseFloat(amount), type: expenseType });
    }

    setTitle('');
    setAmount('');
    setExpenseType('NAKIT');
  };

  const getLocalDateMonth = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };
  const isFuture = viewDate > getLocalDateMonth();
  const isCurrentMonth = viewDate === getLocalDateMonth();

  // Giderler listesi: PLANNED_VAULT ve faturalar haric. GELECEK (planlama) ayinda harçlık 0 olsa
  // bile (kalem uretilmez) satiri SENTETIK olarak goster -> kalem/editor erisilebilir kalsin.
  // (Bug: harçlığı 0 yapinca satir kayboluyor ve geri eklemenin yolu kalmiyordu.)
  const fixedListForDisplay = (() => {
    const base = state.fixedExpenses.filter(e => e.type !== 'PLANNED_VAULT' && !e.isBill);
    if (isFuture && !base.some(e => e.isAllowance)) {
      return [...base, buildAllowanceExpense(viewDate, 0)];
    }
    return base;
  })();

  // Nakit harclik: hesap ANLIK (yazarken), uygulama ONAYA bagli (tik tusu).
  // previewDaily/previewTotal yazilan degerden turer; dailyAllowance ise
  // onaylanmis (state'e yazilmis) degerdir. Ikisi farkliysa bekleyen degisiklik var.
  const previewDaily = parseFloat(allowanceInput) || 0;
  const previewTotal = previewDaily * daysInMonth(viewDate);
  const allowancePending = previewDaily !== dailyAllowance;
  const applyAllowance = () => updateDailyAllowance(previewDaily);

  // Gelir input'larındaki ✓ tik aktifliği: yazılan değer görüntülenen ayınkinden farklıysa aktif.
  const incomeChanged = (parseFloat(income) || 0) !== state.income;
  const ykIncomeChanged = (parseFloat(ykIncome) || 0) !== (state.ykIncome || 0);
  const formatTL = (n: number) =>
    n.toLocaleString('tr-TR', { style: 'currency', currency: 'TRY', minimumFractionDigits: 0, maximumFractionDigits: 0 })
      .replace(/\s/g, '');

  // Exclude PLANNED_VAULT from standard currency list
  const fixedExpenseCurrencies = Array.from(new Set(
      state.fixedExpenses.filter(e => e.type !== 'PLANNED_VAULT').map(e => e.type || 'NAKIT')
  ));

  // If we only have PLANNED_VAULT (which acts as NAKIT), we should ensure NAKIT is in the currencies list
  // so that the summary displays "Türk Lirası Toplam Gider" correctly including planned ones.
  const hasPlannedVault = state.fixedExpenses.some(e => e.type === 'PLANNED_VAULT');
  if (hasPlannedVault && !fixedExpenseCurrencies.includes('NAKIT')) {
      fixedExpenseCurrencies.push('NAKIT');
  }

  return (
    <div id="main-form-container" className="space-y-6">
      <header className="flex flex-col gap-4">
        <div className="flex items-center gap-2 flex-wrap min-h-[40px]">
          <h1 className="text-3xl font-extrabold tracking-tight text-primary">Varlıklarım</h1>
          <SearchTrigger className="hidden md:flex ml-auto" />
          <PrivacyTrigger className="hidden md:flex" />
        </div>
        <MonthNavigator />
      </header>

      <header className="flex items-center gap-2 flex-wrap">
        <h1 className="text-2xl font-bold tracking-tight">Gelirler</h1>
        {isFuture && <span className="text-xs bg-blue-500/10 text-blue-500 px-2 py-0.5 rounded">Planlama Modu</span>}
      </header>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Aylık Gelir (TL)">
          <div className="mt-2 flex gap-2">
            <SecretInput
              type="number"
              value={income}
              onChange={(e) => setIncome(e.target.value)}
              onBlur={handleIncomeSave}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleIncomeSave(); } }}
              className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
            />
            {/* Sona tik: Enter gibi popup'ı açar (değişiklik varsa aktif). */}
            <button
              type="button"
              onClick={handleIncomeSave}
              disabled={!incomeChanged}
              title={incomeChanged ? 'Onayla' : 'Onaylanacak değişiklik yok'}
              className={cn(
                "px-3 rounded-lg font-medium transition-all flex items-center justify-center shrink-0",
                incomeChanged ? "bg-emerald-500 text-white hover:bg-emerald-600" : "bg-secondary text-muted-foreground cursor-not-allowed opacity-50"
              )}
            >
              <Check size={20} />
            </button>
          </div>
        </Card>

        <Card title="Devreden (TL)">
          <div className="mt-2">
             <SecretInput
               type="number"
               value={rollover}
               onChange={(e) => setRollover(e.target.value)}
               onBlur={handleRolloverSave}
               disabled={isFuture || viewDate < getLocalDateMonth()}
               className={cn(
                 "w-full px-3 py-2 rounded-lg bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary",
                 (isFuture || viewDate < getLocalDateMonth()) && "opacity-50 cursor-not-allowed bg-secondary/30"
               )}
             />
             {isFuture && <div className="text-xs text-muted-foreground mt-1">Önceki aydan tahmini devir</div>}
             {viewDate < getLocalDateMonth() && <div className="text-xs text-muted-foreground mt-1">Geçmiş devir otomatik hesaplanır</div>}
          </div>
        </Card>

        {showMealCard && (
            <>
                <Card title="Yemek Kartı Geliri">
                <div className="mt-2 flex gap-2">
                    <SecretInput
                    type="number"
                    value={ykIncome}
                    onChange={(e) => setYkIncome(e.target.value)}
                    onBlur={handleYkIncomeSave}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleYkIncomeSave(); } }}
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                    {/* Sona tik: Enter gibi popup'ı açar (değişiklik varsa aktif). */}
                    <button
                      type="button"
                      onClick={handleYkIncomeSave}
                      disabled={!ykIncomeChanged}
                      title={ykIncomeChanged ? 'Onayla' : 'Onaylanacak değişiklik yok'}
                      className={cn(
                        "px-3 rounded-lg font-medium transition-all flex items-center justify-center shrink-0",
                        ykIncomeChanged ? "bg-emerald-500 text-white hover:bg-emerald-600" : "bg-secondary text-muted-foreground cursor-not-allowed opacity-50"
                      )}
                    >
                      <Check size={20} />
                    </button>
                </div>
                </Card>

                <Card title="Yemek Kartı Devreden">
                <div className="mt-2">
                    <SecretInput
                    type="number"
                    value={ykRollover}
                    onChange={(e) => setYkRollover(e.target.value)}
                    onBlur={handleYkRolloverSave}
                    disabled={isFuture || viewDate < getLocalDateMonth()}
                    className={cn(
                        "w-full px-3 py-2 rounded-lg bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary",
                        (isFuture || viewDate < getLocalDateMonth()) && "opacity-50 cursor-not-allowed bg-secondary/30"
                    )}
                    />
                    {isFuture && <div className="text-xs text-muted-foreground mt-1">Önceki aydan tahmini devir</div>}
                    {viewDate < getLocalDateMonth() && <div className="text-xs text-muted-foreground mt-1">Geçmiş devir otomatik hesaplanır</div>}
                </div>
                </Card>
            </>
        )}

      </div>

      <div className="mt-6 mb-8 space-y-4">
        <h2 className="text-xl font-semibold tracking-tight">Ek Gelirler</h2>
        <form id="edit-income-form-card" onSubmit={handleAddCustomIncome} className="flex flex-col sm:flex-row gap-2 w-full">
          <input
            type="text"
            placeholder="Gelir Adı (örn: Kira Geliri)"
            value={incomeTitle}
            onChange={(e) => setIncomeTitle(e.target.value)}
            className="w-full sm:flex-[2] min-w-0 px-3 py-2 rounded-lg bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
          />
          <div className="flex gap-2 w-full sm:w-auto">
            <input
              type="number"
              placeholder="Tutar"
              value={incomeAmount}
              onChange={(e) => setIncomeAmount(e.target.value)}
              className="flex-[2] min-w-0 sm:flex-none sm:w-24 px-3 py-2 rounded-lg bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
            />
            <select
              value={incomeType}
              onChange={(e) => setIncomeType(e.target.value)}
              className="flex-1 min-w-0 sm:flex-none sm:w-28 px-2 py-2 rounded-lg bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary font-medium"
            >
              <option value="NAKIT">TL</option>
              {activeCurrencies.map(curr => (
                <option key={curr} value={curr}>{curr}</option>
              ))}
            </select>
            {editingIncomeId && (
              <button
                type="button"
                onClick={cancelIncomeEdit}
                title="İptal"
                className="p-2 bg-secondary text-foreground rounded-lg hover:bg-secondary/80 transition-colors shrink-0"
              >
                <X size={24} />
              </button>
            )}
            <button
              type="submit"
              title={editingIncomeId ? 'Kaydet' : 'Ekle'}
              className="p-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors shrink-0"
            >
              {editingIncomeId ? <Check size={24} /> : <Plus size={24} />}
            </button>
          </div>
        </form>

        <div className="space-y-2">
          {state.customIncomes?.map((income) => (
            <div key={income.id} data-search-key={searchKeyFor('income', income.id)} className="flex items-center justify-between p-3 rounded-lg glass gap-2">
              <span className="font-medium break-words min-w-0">{income.title}</span>
              <div className="flex items-center gap-3 shrink-0">
                <span className="font-bold text-green-500">
                  +<Secret>{income.amount.toLocaleString('tr-TR')}{income.type && isGoldType(income.type) ? ' ' : ''}{income.type === 'NAKIT' || !income.type ? '₺' : income.type}</Secret>
                </span>
                <button
                  onClick={() => handleEditIncome(income)}
                  className="p-1 text-primary hover:text-primary/80 transition-colors rounded-lg hover:bg-primary/10 shrink-0"
                >
                  <Pencil size={18} />
                </button>
                <button
                  onClick={async () => { if (await askConfirmation('Bu geliri silmek istediğinize emin misiniz?')) { deleteCustomIncome(income.id); } }}
                  className="p-1 text-muted-foreground hover:text-red-500 transition-colors rounded-lg hover:bg-red-500/10 shrink-0"
                >
                  <Trash2 size={18} />
                </button>
              </div>
            </div>
          ))}
          {(!state.customIncomes || state.customIncomes.length === 0) && (
            <div className="text-center p-4 text-muted-foreground text-sm bg-secondary/50 rounded-lg border border-border/50 border-dashed">
              Bu ay için eklenmiş sabit gelir bulunmuyor.
            </div>
          )}
        </div>
      </div>

      <h1 className="text-2xl font-bold tracking-tight mt-8">Giderler</h1>

      {/* Nakit Harçlık editörü ARTIK ayrı üst kart DEĞİL: aşağıdaki listede harçlık
          satırının altında, satırdaki kalem tuşuyla açılır (bkz. allowanceEditorOpen). */}

      <Card title="Gider Özeti" className="bg-gradient-to-br from-transparent to-primary/10">
        <div className="space-y-4 mt-2">
          {fixedExpenseCurrencies.length === 0 ? (
            <div className="text-sm text-muted-foreground">Sabit gider bulunmuyor.</div>
          ) : (
            fixedExpenseCurrencies.map(curr => {
              // Calculate total and paid. If curr is NAKIT, also add PLANNED_VAULT amounts.
              const expensesForCurr = state.fixedExpenses.filter(e => {
                  if (e.isBill) return false;
                  const type = e.type || 'NAKIT';
                  if (curr === 'NAKIT' && type === 'PLANNED_VAULT') return true;
                  return type === curr;
              });

              const total = expensesForCurr.reduce((sum, e) => sum + e.amount, 0);
              const paid = expensesForCurr.filter(e => e.isPaid).reduce((sum, e) => sum + e.amount, 0);
              return (
                <div key={curr} className="flex flex-col gap-1 border-b border-border/50 last:border-0 pb-3 last:pb-0">
                  <div className="text-xs font-bold text-primary tracking-wider">{formatTitleCase(curr)}</div>
                  <div className="flex justify-between items-end">
                    <div>
                      <div className="text-xs text-muted-foreground">Toplam Gider</div>
                      <div className="text-lg font-bold whitespace-nowrap"><Secret>{total.toLocaleString('tr-TR')}{isGoldType(curr) ? ' ' : ''}{curr === 'NAKIT' ? '₺' : curr}</Secret></div>
                    </div>
                    <div className="text-right">
                      <div className="text-xs text-muted-foreground">Ödenen</div>
                      <div className="text-md font-bold text-green-500 whitespace-nowrap"><Secret>{paid.toLocaleString('tr-TR')}{isGoldType(curr) ? ' ' : ''}{curr === 'NAKIT' ? '₺' : curr}</Secret></div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </Card>

      <form id="edit-form-card" onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2 w-full">
        <input
          type="text"
          placeholder="Gider Adı (örn: Kira)"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full sm:flex-[2] min-w-0 px-3 py-2 rounded-lg bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
        />
        <div className="flex gap-2 w-full sm:w-auto">
          <input
            type="number"
            placeholder="Tutar"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="flex-1 min-w-0 sm:flex-none sm:w-24 px-3 py-2 rounded-lg bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
          />
          <select
            value={expenseType}
            onChange={(e) => setExpenseType(e.target.value)}
            className="flex-1 min-w-0 sm:flex-none sm:w-28 px-2 py-2 rounded-lg bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary font-medium"
          >
            <option value="NAKIT">TL</option>
            {activeCurrencies.map(curr => (
              <option key={curr} value={curr}>{curr}</option>
            ))}
          </select>

          {editingId && (
             <button
               type="button"
               onClick={cancelEdit}
               className="p-2 rounded-lg bg-secondary text-foreground hover:bg-secondary/80 shrink-0"
             >
               <X size={24} />
             </button>
          )}

          <button
            type="submit"
            className="p-2 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 shrink-0"
          >
            {editingId ? <Pencil size={24} /> : <Plus size={24} />}
          </button>
        </div>
      </form>

      <div className="space-y-3">
        {fixedListForDisplay.map((expense) => (
          <div key={expense.id} className={cn(expense.isAllowance && allowanceEditorOpen && "rounded-xl glass overflow-hidden")}>
          <div
            data-search-key={searchKeyFor('fixed', expense.id)}
            className={cn(
              "flex items-center justify-between p-4 transition-all",
              // Harçlık paneli açıkken satır çıplak kalır: glass/rounded birleşik sarmalayıcıda (tek kart görünümü).
              !(expense.isAllowance && allowanceEditorOpen) && "rounded-xl glass",
              // Kira ve Kredi Karti icin uyari: bu ayda, odenmemisse kirmizi.
              // Kosul menu rozetiyle ORTAK (isFixedExpenseOverdue), ayrisamazlar.
              isCurrentMonth
                && isFixedExpenseOverdue(expense)
                && "border-red-500/60 bg-gradient-to-br from-transparent to-red-500/15",
              expense.isPaid && "opacity-60",
              // "Kredi Kartı Borcu (Geçen Ay)" tutari 0 ise odenecek bir sey yok -> kart silik.
              expense.title === CC_DEBT_TITLE && expense.amount === 0 && "opacity-40"
            )}
          >
            {/* Harclik kalemi TURETILMISTIR: odendi durumu tasimaz (o aya gecince
                zaten cozulup silinir) ve genel formla duzenlenemez. Bu yuzden
                odendi yuvarlagi ve kalem tusu bu kalemde gosterilmez. */}
            {expense.isAllowance ? (
              <div className="flex items-center gap-3 flex-1 min-w-0">
                {/* Odendi yuvarlagi yok ama basligin diger kalemlerle ayni hizada
                    baslamasi icin ikonun kapladigi 24px'lik yer bos birakilir. */}
                <div className="w-6 flex-shrink-0" aria-hidden="true" />
                <div className="text-left min-w-0 flex-1">
                  <span className="font-medium truncate block">{expense.title}</span>
                  <div className="text-sm text-muted-foreground whitespace-nowrap mt-0.5">
                    <Secret>{expense.amount.toLocaleString('tr-TR')} ₺</Secret>
                  </div>
                </div>
              </div>
            ) : (
              <button
                onClick={() => toggleFixedExpense(expense.id)}
                className="flex items-center gap-3 flex-1 min-w-0"
              >
                {expense.isPaid ? (
                  <CheckCircle className="text-green-500 flex-shrink-0" size={24} />
                ) : (
                  <Circle className="text-muted-foreground flex-shrink-0" size={24} />
                )}
                <div className="text-left min-w-0 flex-1">
                  <span className={cn("font-medium truncate block", expense.isPaid && "line-through")}>{expense.title}</span>
                  <div className="text-sm text-muted-foreground whitespace-nowrap mt-0.5">
                    <Secret>{expense.amount.toLocaleString('tr-TR')}{expense.type && isGoldType(expense.type) ? ' ' : ''}{expense.type === 'NAKIT' || !expense.type ? '₺' : expense.type}</Secret>
                  </div>
                </div>
              </button>
            )}

            <div className="flex items-center">
              {/* Harçlık: kalemle satırın ALTINDA editör paneli açılır/kapanır (eski üst kart buraya taşındı). */}
              {expense.isAllowance && (
                <button
                  onClick={(e) => { e.stopPropagation(); setAllowanceEditorOpen(v => !v); }}
                  title={allowanceEditorOpen ? 'Düzenlemeyi kapat' : 'Günlük harçlığı düzenle'}
                  className="p-2 text-primary hover:text-primary/80 transition-colors"
                >
                  <Pencil size={20} />
                </button>
              )}
              {/* "Geçen Ay" KK borcu otomatik uretilir: Duzenle VE Sil gizlenir (1 kurus dahi
                  borc varsa odenmelidir, silinemez; 0 olunca kart yukarida silik gorunur). */}
              {!expense.isAllowance && expense.title !== CC_DEBT_TITLE && (
                <button
                  onClick={(e) => { e.stopPropagation(); handleEdit(expense); }}
                  className="p-2 text-primary hover:text-primary/80 transition-colors"
                >
                  <Pencil size={20} />
                </button>
              )}
              {expense.title !== CC_DEBT_TITLE && !(expense.isAllowance && expense.amount === 0) && (
              <button
                onClick={async (e) => {
                  e.stopPropagation();
                  if (expense.isAllowance) {
                    // Turetilmis kalem: deleteFixedExpense ise yaramaz (projeksiyon
                    // onu dailyAllowance'tan yeniden uretir). Kaynagi sifirlamak gerekir.
                    if (await askConfirmation('Bu ay için ayrılan nakit harçlığı kaldırmak istediğinize emin misiniz?')) {
                      updateDailyAllowance(0);
                    }
                    return;
                  }
                  if (await askConfirmation('Bu sabit gideri silmek istediğinize emin misiniz?')) { deleteFixedExpense(expense.id); }
                }}
                className="p-2 text-muted-foreground hover:text-destructive transition-colors"
              >
                <Trash2 size={20} />
              </button>
              )}
            </div>
          </div>

            {/* Harçlık düzenleyici: kaleme basınca satırın ALTINDA açılır; satırla BİRLEŞİK kart
                (üst sarmalayıcı glass/rounded verir; burada yalnız üst ayraç + emerald zemin). */}
            {expense.isAllowance && allowanceEditorOpen && (
              <div className="border-t border-border/50 bg-gradient-to-br from-transparent to-emerald-500/12 px-4 pt-4 pb-4">
                <div className="text-sm font-semibold text-foreground mb-3">Nakit Harçlık (Bu Ay İçin Ayrılan)</div>
                <div className="flex flex-wrap items-end justify-between gap-x-5 gap-y-3">
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground font-medium">Günlük tutar (TL)</label>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="0"
                        value={allowanceInput}
                        onChange={(e) => setAllowanceInput(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyAllowance(); } }}
                        className="w-28 px-3 py-2 rounded-lg bg-secondary text-foreground focus:outline-none focus:ring-2 focus:ring-primary font-medium"
                      />
                      {/* Hesap anlik yapilir; kalem ancak bu tusa basilinca olusur. */}
                      <button
                        type="button"
                        onClick={applyAllowance}
                        disabled={!allowancePending}
                        title={allowancePending ? 'Onayla' : 'Onaylanacak değişiklik yok'}
                        className={cn(
                          "px-3 rounded-lg font-medium transition-all flex items-center justify-center shrink-0",
                          allowancePending
                            ? "bg-emerald-500 text-white hover:bg-emerald-600"
                            : "bg-secondary text-muted-foreground cursor-not-allowed opacity-50"
                        )}
                      >
                        <Check size={20} />
                      </button>
                    </div>
                  </div>
                  <div className="text-sm pb-1 text-right ml-auto">
                    {previewDaily > 0 ? (
                      <div className="text-muted-foreground">
                        <span className={cn(
                          "font-bold text-lg",
                          allowancePending ? "text-muted-foreground" : "text-emerald-600 dark:text-emerald-500"
                        )}>
                          <Secret>{formatTL(previewTotal)}</Secret>
                        </span>
                        <div className="text-xs mt-0.5">{daysInMonth(viewDate)} gün × günlük tutar</div>
                        {allowancePending && (
                          <div className="text-xs mt-1 text-emerald-600 dark:text-emerald-500 font-medium">
                            Uygulamak için ✓ tuşuna bas
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="text-xs text-muted-foreground">
                        Günlük tutar yazarsan, bu ayın bütçesinden ayrılıp aşağıda gider olarak görünür.
                      </div>
                    )}
                  </div>
                </div>
                <div className="text-xs text-muted-foreground mt-3 pt-3 border-t border-border/50">
                  Bu aya geçildiğinde kalem otomatik çözülür ve tutarı <strong>Kalan Türk Lirası</strong>'na eklenir.
                </div>
              </div>
            )}
          </div>
        ))}
        {state.fixedExpenses.filter(e => e.type !== 'PLANNED_VAULT' && !e.isBill).length === 0 && (
          <div className="text-center text-muted-foreground py-8">
            Henüz sabit gider eklenmemiş.
          </div>
        )}
        {/* Döviz/Altın Yatırım Planı kartı: Giderler listesinin İÇİNDE (aynı space-y-3) ki KK Borcu
            ile arası diğer kartlarla eşit boşlukta olsun. Bileşen gelecek-ay / bekleyen-plan
            mantığıyla kendini gösterir/gizler; gizlenince (null) hiç eleman üretmez (fantom boşluk yok).
            data-search-key bileşenin kök div'inde: İşlemler bilgi şeridi oraya kaydırır. */}
        {hasVault && <PlannedVaultSection />}
      </div>

      {hasVault && showVault && (
        <div className="space-y-6">
          {/* Altin kasasi arama deep-link capasi (goToRecord 'vaultsection' anahtarina kaydirir). */}
          <div data-search-key="vaultsection">
            <VaultSection />
          </div>
        </div>
      )}

      {/* Gelir değişikliği onay popup'ı (ana gelir: Maaş/Değişken -> 6/12; YK: doğrudan 6/12). */}
      {incomeModal && (
        <IncomeChangeModal
          isOpen={true}
          allowVariable={incomeModal.allowVariable}
          amountLabel={`${incomeModal.value.toLocaleString('tr-TR')} ₺`}
          onApply={(months) => {
            applyIncomeChange(incomeModal.field, incomeModal.value, months);
            setIncomeModal(null);
          }}
          onCancel={() => {
            // İptal: input'u görüntülenen ayın mevcut değerine geri döndür.
            if (incomeModal.field === 'income') setIncome(state.income.toString());
            else setYkIncome((state.ykIncome || 0).toString());
            setIncomeModal(null);
          }}
        />
      )}
    </div>
  );
}
