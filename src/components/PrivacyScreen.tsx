import { useEffect } from 'react';

/**
 * Gizlilik örtüsü — uygulama arka plana geçtiği ya da ODAĞI kaybettiği an (telefonda Son
 * Uygulamalar / Uygulama Değiştirici, masaüstünde Alt+Tab · Mission Control önizlemesi) finansal
 * içeriğin görünmemesi için tüm ekranı kaplayan logo + güvence ekranı. Dönünce kalkar.
 *
 * HAREKETSİZLİK (idle): faresi olan cihazlarda (masaüstü/dizüstü) fare/klavye 10 sn hiç
 * kıpırdamazsa örtü kendiliğinden devreye girer (masadan kalkınca); ilk hareket/tuşta kalkar.
 * Dokunmatik telefonda KAPALI (okurken örtmek rahatsız eder; orada app-değiştirici örtüsü yeter).
 *
 * Hız: <html>'e 'privacy-cover' sınıfı OLAY ANINDA senkron eklenir/çıkarılır (gösterim CSS ile,
 * index.css). React render'ı beklenmez -> işletim sisteminin önizleme için aldığı anlık görüntünün
 * veriyi değil örtüyü yakalama şansı artar.
 *
 * PWA SINIRI: web'de native koruma (iOS ekran gizliliği / Android FLAG_SECURE) YOKTUR; bu en iyi
 * çabadır. Android Chrome PWA ve masaüstünde genelde iyi; iOS son kareyi örtüden önce yakalayabilir.
 */
export function PrivacyScreen() {
  useEffect(() => {
    const root = document.documentElement;
    // Açılış "beliriş" düzeltmesi: uygulama daha yeni yüklenirken olan geçici hidden/blur/pagehide
    // olayları örtüyü çok kısa gösteriyordu. 'armed' ile ilk ~600ms HİÇ örtme; sonra normal çalış.
    let armed = false;
    const cover = () => { if (armed) root.classList.add('privacy-cover'); };
    const reveal = () => root.classList.remove('privacy-cover');

    // --- Hareketsizlik (idle) örtüsü: SADECE faresi olan cihazlarda (masaüstü/dizüstü).
    // Fare/klavye 10 sn hiç kıpırdamazsa (masadan kalkınca) örtü devreye girer; ilk harekette kalkar.
    // Dokunmatik telefon hariç: 'hover:hover ve pointer:fine' birincil işaretçisi fare olanı seçer.
    const IDLE_MS = 10_000;
    const hasMouse = typeof window.matchMedia === 'function'
      && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    let idleTimer: number | undefined;
    const resetIdle = () => {
      if (!hasMouse) return;
      if (idleTimer !== undefined) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(cover, IDLE_MS);
    };
    // Herhangi bir etkinlik: varsa idle-örtüsünü kaldır + sayacı sıfırdan başlat.
    const onActivity = () => { reveal(); resetIdle(); };

    // Geri dönüş (odak/pageshow/görünür): örtüyü kaldır + idle sayacını yeniden başlat.
    const onShow = () => { reveal(); resetIdle(); };
    const onVisibility = () => { if (document.hidden) cover(); else onShow(); };

    // "Her odak kaybında" ört: pencere blur (Alt+Tab), sekme gizlenince (Son Uygulamalar), pagehide.
    window.addEventListener('blur', cover);
    window.addEventListener('focus', onShow);
    window.addEventListener('pagehide', cover);
    window.addEventListener('pageshow', onShow);
    document.addEventListener('visibilitychange', onVisibility);

    if (hasMouse) {
      window.addEventListener('mousemove', onActivity, { passive: true });
      window.addEventListener('mousedown', onActivity, { passive: true });
      window.addEventListener('wheel', onActivity, { passive: true });
      window.addEventListener('keydown', onActivity);
    }

    reveal(); // başlangıçta kesinlikle örtü yok
    const armTimer = window.setTimeout(() => { armed = true; }, 600);
    resetIdle(); // idle sayacını başlat (faresiz cihazda no-op)

    return () => {
      clearTimeout(armTimer);
      if (idleTimer !== undefined) window.clearTimeout(idleTimer);
      window.removeEventListener('blur', cover);
      window.removeEventListener('focus', onShow);
      window.removeEventListener('pagehide', cover);
      window.removeEventListener('pageshow', onShow);
      document.removeEventListener('visibilitychange', onVisibility);
      if (hasMouse) {
        window.removeEventListener('mousemove', onActivity);
        window.removeEventListener('mousedown', onActivity);
        window.removeEventListener('wheel', onActivity);
        window.removeEventListener('keydown', onActivity);
      }
      root.classList.remove('privacy-cover');
    };
  }, []);

  // Her zaman DOM'da; görünürlüğü index.css'teki 'html.privacy-cover .privacy-screen' kuralı yönetir.
  return (
    <div className="privacy-screen fixed inset-0 z-[99999] bg-background text-foreground p-6" aria-hidden="true">
      <div className="flex flex-col items-center gap-6 text-center px-4">
        <div className="p-6 bg-primary rounded-3xl shrink-0">
          <span className="text-primary-foreground w-24 h-24 flex items-center justify-center text-8xl font-bold leading-none">₺</span>
        </div>
        <div className="text-4xl font-bold tracking-tight text-foreground">Hesabını Bil!</div>
        <div className="text-2xl text-muted-foreground">Finansal Verileriniz Güvende!</div>
      </div>
    </div>
  );
}
