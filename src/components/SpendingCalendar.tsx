import { useMemo, useState, useEffect, Fragment } from 'react';
import { ArrowDownRight, ArrowUpRight, X } from 'lucide-react';
import { Secret } from './Secret';

/** Takvime giren tek bir hareket. amount işareti yönü verir (<0 gider, >0 gelir). */
export interface CalendarItem {
  date: string;   // 'YYYY-MM-DD'
  amount: number;
  asset: string;  // varlık anahtarı: 'NAKIT' | 'KK' | 'YK' | 'Dolar' | 'Gram' ...
}

/** Her varlık anahtarı için görüntü meta'sı (çağıran sayfa doldurur). */
export interface AssetMeta {
  label: string;        // özet satırı için tam ad (ör. 'Yemek Kartı')
  symbol: string;       // birim sembolü (₺, $, Gram)
  isGold: boolean;      // (bilgi amaçlı)
  summaryGroup: string; // ÖZET birleştirme grubu: 'TL' => NAKIT + KK aynı ₺ satırında toplanır
  order: number;        // gösterim sırası
}

/**
 * Bilanço sayfasındaki tarih barının takvim ikonuna TEK tıklayınca açılan çok-varlıklı
 * harcama takvimi. Ay = viewDate (bar ile değişir). Haftalar PAZARTESİ başlar.
 *
 * - GÜN HÜCRESİ: o gün hareketi olan HER varlık AYRI mini-satır (kodu + tutarı), modun yönünde.
 * - GÜN/ARALIK SEÇİNCE ÖZET: summaryGroup'a göre toplanır -> 'TL' grubu (Nakit + Kredi Kartı)
 *   tek ₺ satırı; diğer her varlık (YK, $, €, Gram...) kendi satırı, kendi sembolüyle.
 * - Ay dışı tarihli kayıtlar gride yanlış güne düşmesin diye AYRI sayılır; altta dipnotla belirtilir.
 * - Değer gizleme (Secret) korunur; ay değişince seçim sıfırlanır.
 */
export function SpendingCalendar({
  viewDate,
  items,
  assetMeta,
}: {
  viewDate: string;
  items: CalendarItem[];
  assetMeta: Record<string, AssetMeta>;
}) {
  const [mode, setMode] = useState<'gider' | 'gelir'>('gider');
  const [start, setStart] = useState<number | null>(null);
  const [end, setEnd] = useState<number | null>(null);

  const [year, month] = viewDate.split('-').map(Number); // month: 1-12

  // Ay değişince (bar ‹ ›) seçim geçersiz kalmasın diye sıfırla (ör. 31 → 30 günlük ay).
  useEffect(() => { setStart(null); setEnd(null); }, [viewDate]);

  const metaOf = (asset: string): AssetMeta =>
    assetMeta[asset] || { label: asset, symbol: '', isGold: false, summaryGroup: asset, order: 99 };

  // Gün × varlık toplamı + ay dışı (grup bazında).
  const { perDay, otherByGroup } = useMemo(() => {
    const pd: Record<number, Record<string, { expense: number; income: number }>> = {};
    const other: Record<string, { expense: number; income: number }> = {};
    items.forEach(it => {
      const inMonth = !!it.date && it.date.length >= 7 && it.date.slice(0, 7) === viewDate;
      if (inMonth) {
        const day = Number(it.date.slice(8, 10));
        if (!Number.isFinite(day)) return;
        if (!pd[day]) pd[day] = {};
        if (!pd[day][it.asset]) pd[day][it.asset] = { expense: 0, income: 0 };
        if (it.amount < 0) pd[day][it.asset].expense += -it.amount;
        else if (it.amount > 0) pd[day][it.asset].income += it.amount;
      } else if (it.date) {
        const g = (assetMeta[it.asset]?.summaryGroup) || it.asset;
        if (!other[g]) other[g] = { expense: 0, income: 0 };
        if (it.amount < 0) other[g].expense += -it.amount;
        else if (it.amount > 0) other[g].income += it.amount;
      }
    });
    return { perDay: pd, otherByGroup: other };
  }, [items, viewDate, assetMeta]);

  // Grup meta'sı (özet satırları): grup -> { label, symbol, order }. Grupta >1 varlık varsa
  // etiketler ' + ' ile birleşir (ör. 'Nakit + Kredi Kartı'); sembol ilk varlıktan.
  const groupMeta = useMemo(() => {
    const g: Record<string, { label: string; symbol: string; order: number; labels: string[] }> = {};
    Object.values(assetMeta).forEach(m => {
      if (!g[m.summaryGroup]) g[m.summaryGroup] = { label: '', symbol: m.symbol, order: m.order, labels: [] };
      if (!g[m.summaryGroup].labels.includes(m.label)) g[m.summaryGroup].labels.push(m.label);
      if (m.order < g[m.summaryGroup].order) { g[m.summaryGroup].order = m.order; g[m.summaryGroup].symbol = m.symbol; }
    });
    Object.values(g).forEach(gg => { gg.label = gg.labels.join(' + '); });
    return g;
  }, [assetMeta]);

  const daysInMonth = new Date(year, month, 0).getDate();
  const firstCol = (new Date(year, month - 1, 1).getDay() + 6) % 7; // Pazartesi = 0
  const isWeekend = (day: number) => {
    const wd = new Date(year, month - 1, day).getDay();
    return wd === 0 || wd === 6;
  };
  const today = new Date();
  const isToday = (day: number) =>
    today.getFullYear() === year && today.getMonth() + 1 === month && today.getDate() === day;

  const selRange = () => {
    if (start == null) return null;
    const hi = end == null ? start : end;
    return { lo: Math.min(start, hi), hi: Math.max(start, hi) };
  };
  const inSel = (day: number): 0 | 1 | 2 => {
    const r = selRange();
    if (!r) return 0;
    if (day < r.lo || day > r.hi) return 0;
    return day === r.lo || day === r.hi ? 2 : 1;
  };

  const pick = (day: number) => {
    if (start == null) { setStart(day); setEnd(null); }
    else if (end == null) { if (day === start) { setStart(null); setEnd(null); } else setEnd(day); }
    else { setStart(day); setEnd(null); }
  };

  const fmt = (n: number) => Math.abs(n).toLocaleString('tr-TR');
  const monthName = new Date(year, month - 1, 1).toLocaleDateString('tr-TR', { month: 'long' });
  const valueColor = mode === 'gider' ? 'text-red-500' : 'text-green-500';
  // Hücrede tutarı kısalt (ondalık sarmayı önler, daha derli): tam sayıya yuvarla.
  const fmtCell = (n: number) => Math.round(Math.abs(n)).toLocaleString('tr-TR');

  // Bir günün, modun yönünde değeri olan varlıkları (sıralı) döndür.
  const dayAssets = (day: number) => {
    const dd = perDay[day];
    if (!dd) return [] as { asset: string; val: number; meta: AssetMeta }[];
    return Object.keys(dd)
      .map(asset => ({ asset, val: mode === 'gider' ? dd[asset].expense : dd[asset].income, meta: metaOf(asset) }))
      .filter(x => x.val > 0)
      .sort((a, b) => a.meta.order - b.meta.order);
  };

  const weekdays = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];
  const cells: number[] = [];
  for (let i = 0; i < firstCol; i++) cells.push(0);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(0);

  // TÜM hücreler AYNI yükseklikte (uniform grid, derli). Her kalem = 2 düzenli satır (etiket + tutar),
  // sarmıyor → kalem başına ~24px bütçe. Floor, en yoğun günü tam kapsar; böylece hiçbir hücre taşmaz
  // ve hepsi eşit yükseklikte durur (ragged değil).
  let maxDayLines = 0;
  for (let d = 1; d <= daysInMonth; d++) {
    const n = dayAssets(d).length;
    if (n > maxDayLines) maxDayLines = n;
  }
  // Masaüstü hücre yüksekliği: kalemler artık TEK satır (eskiden 2 satırdı -> *27).
  // Taban (gün no + mt + padding) ~30px, her kalem satırı ~16px. 3 kalem ~78px, altta boşluk kalmaz.
  const cellMinHeight = Math.max(52, 30 + maxDayLines * 16);
  // Mobil dikey liste: TÜM satırlar en uzun güne (maxDayLines) endeksli tek-tip yükseklik.
  const mobileRowHeight = Math.max(52, 16 + maxDayLines * 18);

  // Seçili aralık özeti: her VARLIK ayrı satır + çok-varlıklı grup (TL: Nakit+KK) için TOPLAM satırı.
  const r = selRange();
  const assetTotals: Record<string, number> = {};
  if (r) {
    for (let d = r.lo; d <= r.hi; d++) {
      const dd = perDay[d];
      if (!dd) continue;
      Object.keys(dd).forEach(asset => {
        assetTotals[asset] = (assetTotals[asset] || 0) + (mode === 'gider' ? dd[asset].expense : dd[asset].income);
      });
    }
  }
  const summaryAssets = Object.keys(assetTotals)
    .filter(a => assetTotals[a] > 0)
    .sort((a, b) => metaOf(a).order - metaOf(b).order);
  // emphasize = KATEGORİ (ANA KALEM) satırı -> kalın: tek-varlıklı grup (ör. Yemek Kartı, döviz,
  // altın) VE çok-varlıklı grubun TOPLAM satırı. Çok-varlıklı grubun üye satırları (Nakit, Kredi
  // Kartı) ALT-KALEM -> sönük. '(Toplam)' eki yalnız gerçek toplam satırında.
  // group = ait olduğu ana kalem; ÜST ÇİZGİ yalnız ana kalem DEĞİŞİNCE (bir önceki satırdan farklı
  // group), yani ayraç olarak konur. Aynı grup içinde (alt-kalem -> toplam) çizgi YOK.
  const summaryLines: { key: string; group: string; label: string; value: number; symbol: string; emphasize: boolean }[] = [];
  summaryAssets.forEach((asset, idx) => {
    const mm = metaOf(asset);
    const g = mm.summaryGroup;
    const inGroup = summaryAssets.filter(a => metaOf(a).summaryGroup === g);
    const standalone = inGroup.length < 2;
    summaryLines.push({ key: asset, group: g, label: mm.label, value: assetTotals[asset], symbol: mm.symbol, emphasize: standalone });
    const isLastOfGroup = idx === summaryAssets.length - 1 || metaOf(summaryAssets[idx + 1]).summaryGroup !== g;
    if (isLastOfGroup && inGroup.length >= 2) {
      const total = inGroup.reduce((s, a) => s + assetTotals[a], 0);
      summaryLines.push({ key: `${g}-total`, group: g, label: `${groupMeta[g]?.label || g} (Toplam)`, value: total, symbol: groupMeta[g]?.symbol || mm.symbol, emphasize: true });
    }
  });
  const summaryLabel = r
    ? (r.lo === r.hi ? `${r.lo} ${monthName} ${year}` : `${r.lo}–${r.hi} ${monthName} ${year}`)
    : '';

  // Ay dışı dipnot satırları.
  const otherLines = Object.keys(otherByGroup)
    .map(g => ({ g, val: mode === 'gider' ? otherByGroup[g].expense : otherByGroup[g].income }))
    .filter(x => x.val > 0)
    .sort((a, b) => (groupMeta[a.g]?.order ?? 99) - (groupMeta[b.g]?.order ?? 99));

  const modeBtn = (m: 'gider' | 'gelir', text: string, Icon: typeof ArrowDownRight) => (
    <button
      type="button"
      onClick={() => setMode(m)}
      className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-sm font-medium rounded-lg transition-all ${
        mode === m ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground hover:text-foreground'
      }`}
    >
      <Icon size={15} /> {text}
    </button>
  );

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        {modeBtn('gider', 'Gider', ArrowDownRight)}
        {modeBtn('gelir', 'Gelir', ArrowUpRight)}
      </div>

      {/* MOBİL: HER SATIRDA 1 GÜN (dikey liste). Tam genişlik → etiketler sarmaz/kesilmez;
          satırlar içeriğe göre boyutlanır (boş günler ince, dolu günler biraz yüksek). */}
      <div className="space-y-1.5 sm:hidden">
        {Array.from({ length: daysInMonth }, (_, i) => i + 1).map(day => {
          const sel = inSel(day);
          const assets = dayAssets(day);
          const weekend = isWeekend(day);
          const wd = weekdays[(new Date(year, month - 1, day).getDay() + 6) % 7];
          return (
            <button
              key={day}
              type="button"
              onClick={() => pick(day)}
              style={{ minHeight: `${mobileRowHeight}px` }}
              className={`w-full flex items-center gap-3 rounded-xl border px-3 py-2 text-left transition-colors ${
                sel === 2
                  ? 'bg-primary border-primary text-primary-foreground'
                  : sel === 1
                  ? 'bg-primary/15 border-primary/30'
                  : isToday(day)
                  ? 'bg-secondary/40 border-primary/60'
                  : 'bg-secondary/40 border-border hover:bg-secondary'
              }`}
            >
              <span className="w-9 shrink-0 flex flex-col items-center leading-none">
                <span className={`text-base font-semibold ${sel === 2 ? '' : weekend ? 'text-red-500' : 'text-foreground'}`}>{day}</span>
                <span className={`text-[10px] mt-0.5 ${sel === 2 ? 'opacity-80' : weekend ? 'text-red-500/70' : 'text-muted-foreground'}`}>{wd}</span>
              </span>
              {assets.length > 0 ? (
                <span className="flex-1 flex flex-col gap-0.5 min-w-0">
                  {assets.map(a => (
                    <span key={a.asset} className="flex items-baseline justify-between gap-2 text-xs">
                      <span className={`truncate ${sel === 2 ? 'opacity-80' : 'text-muted-foreground'}`}>{a.meta.label}</span>
                      <span className={`shrink-0 font-semibold tabular-nums whitespace-nowrap ${sel === 2 ? '' : valueColor}`}>
                        <Secret>{fmtCell(a.val)}</Secret> {a.meta.symbol}
                      </span>
                    </span>
                  ))}
                </span>
              ) : (
                <span className={`flex-1 text-xs ${sel === 2 ? 'opacity-70' : 'text-muted-foreground/40'}`}>·</span>
              )}
            </button>
          );
        })}
      </div>

      {/* MASAÜSTÜ (sm+): 7 sütunlu grid */}
      <div className="hidden sm:block space-y-3">
      <div className="grid grid-cols-7 gap-1.5">
        {weekdays.map((w, i) => (
          <div key={w} className={`text-center text-xs py-1 ${i >= 5 ? 'text-red-500' : 'text-muted-foreground'}`}>
            {w}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1.5">
        {cells.map((day, idx) => {
          if (day === 0) return <div key={`e${idx}`} />;
          const sel = inSel(day);
          const assets = dayAssets(day);
          const weekend = isWeekend(day);
          return (
            <button
              key={day}
              type="button"
              onClick={() => pick(day)}
              style={{ minHeight: `${cellMinHeight}px` }}
              className={`rounded-xl border flex flex-col items-center justify-start gap-0.5 pt-1.5 pb-1 px-1 transition-colors ${
                sel === 2
                  ? 'bg-primary border-primary text-primary-foreground'
                  : sel === 1
                  ? 'bg-primary/15 border-primary/30'
                  : isToday(day)
                  ? 'bg-secondary/40 border-primary/60'
                  : 'bg-secondary/40 border-border hover:bg-secondary'
              }`}
            >
              <span className={`text-base font-semibold leading-none ${
                sel === 2 ? '' : weekend ? 'text-red-500' : 'text-foreground'
              }`}>
                {day}
              </span>
              {assets.length > 0 ? (
                // İçeriğe göre daralan (w-fit), ortalı 2 sütunlu mini tablo: etiket | tutar.
                // Böylece etiketle tutar YAN YANA (8px) durur, geniş hücrede uca itilmez;
                // tutarlar sütun halinde hizalı kalır. mt-1.5 -> tarih sayısından ayrılır.
                <span className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-0.5 w-fit max-w-full mx-auto mt-1.5">
                  {assets.map(a => (
                    <Fragment key={a.asset}>
                      <span className={`min-w-0 truncate text-[11px] leading-tight ${sel === 2 ? 'opacity-80' : 'text-muted-foreground'}`}>
                        {a.meta.label}
                      </span>
                      <span className={`text-right text-[11px] font-semibold tabular-nums whitespace-nowrap leading-tight ${sel === 2 ? '' : valueColor}`}>
                        <Secret>{fmtCell(a.val)}</Secret> {a.meta.symbol}
                      </span>
                    </Fragment>
                  ))}
                </span>
              ) : (
                <span className="text-[11px] text-muted-foreground leading-none">·</span>
              )}
            </button>
          );
        })}
      </div>
      </div>

      {/* TARİH/ARALIK SEÇİNCE: özet artık inline kutu değil, Borç/İşlemler'deki toplam
          modalı (SelectionBar) gibi ekranın ALTINDAN yukarı kayarak çıkan yüzen panel.
          Yalnız seçim varken görünür; ✕ ile kapanır (seçimi sıfırlar). Alt gezinmenin
          üstünde durur (bottom-[4.5rem] md:bottom-4). */}
      {r && (
        <div className="fixed left-0 right-0 bottom-[4.5rem] md:bottom-4 z-50 px-4 pointer-events-none">
          <div className="animate-sheet-up pointer-events-auto mx-auto max-w-md rounded-2xl bg-primary text-primary-foreground shadow-xl ring-1 ring-black/10 px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-primary-foreground/70 mb-1.5">
                  {summaryLabel}{r.lo !== r.hi ? ` · ${r.hi - r.lo + 1} gün` : ''} · {mode === 'gider' ? 'gider' : 'gelir'}
                </div>
                {summaryLines.length > 0 ? (
                  <div className="space-y-1">
                    {summaryLines.map((ln, i) => {
                      const newGroup = i > 0 && summaryLines[i - 1].group !== ln.group;
                      return (
                      <div key={ln.key} className={`flex justify-between gap-4 text-sm ${newGroup ? 'border-t border-primary-foreground/20 pt-1 mt-1' : ''}`}>
                        <span className={ln.emphasize ? 'font-semibold' : 'text-primary-foreground/70'}>
                          {ln.label}
                        </span>
                        <span className="font-bold tabular-nums whitespace-nowrap">
                          <Secret>{fmt(ln.value)}</Secret> {ln.symbol}
                        </span>
                      </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-sm text-primary-foreground/80">
                    Seçili aralıkta {mode === 'gider' ? 'gider' : 'gelir'} hareketi yok.
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => { setStart(null); setEnd(null); }}
                aria-label="Seçimi kapat"
                className="shrink-0 -mr-1 -mt-1 p-2 rounded-full bg-primary-foreground/15 hover:bg-primary-foreground/25 transition-colors"
              >
                <X size={18} />
              </button>
            </div>
          </div>
        </div>
      )}

      {otherLines.length > 0 && (
        <div className="text-xs text-muted-foreground text-center">
          Bu ayın dışında tarihli {mode === 'gider' ? 'gider' : 'gelir'} işlemleri (takvimde gösterilmez):{' '}
          {otherLines.map((o, i) => (
            <span key={o.g}>
              {i > 0 ? ' · ' : ''}
              <Secret>{fmt(o.val)}</Secret> {groupMeta[o.g]?.symbol}
            </span>
          ))}
        </div>
      )}

      {/* Yüzen özet paneli sabit konumlu; son içeriği örtmesin diye seçimliyken alt boşluk. */}
      {r && <div aria-hidden className="h-32" />}
    </div>
  );
}
