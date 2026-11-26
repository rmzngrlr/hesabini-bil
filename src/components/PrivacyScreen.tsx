import { useEffect } from 'react';

/**
 * Gizlilik örtüsü — uygulama arka plana geçtiği ya da ODAĞI kaybettiği an (telefonda Son
 * Uygulamalar / Uygulama Değiştirici, masaüstünde Alt+Tab · Mission Control önizlemesi) finansal
 * içeriğin görünmemesi için tüm ekranı kaplayan logo + güvence ekranı. Dönünce kalkar.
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
    const cover = () => root.classList.add('privacy-cover');
    const reveal = () => root.classList.remove('privacy-cover');
    const onVisibility = () => { if (document.hidden) cover(); else reveal(); };

    // "Her odak kaybında" ört: pencere blur (Alt+Tab), sekme gizlenince (Son Uygulamalar), pagehide.
    window.addEventListener('blur', cover);
    window.addEventListener('focus', reveal);
    window.addEventListener('pagehide', cover);
    window.addEventListener('pageshow', reveal);
    document.addEventListener('visibilitychange', onVisibility);
    onVisibility(); // ilk durum (arka planda açıldıysa örtülü başla)

    return () => {
      window.removeEventListener('blur', cover);
      window.removeEventListener('focus', reveal);
      window.removeEventListener('pagehide', cover);
      window.removeEventListener('pageshow', reveal);
      document.removeEventListener('visibilitychange', onVisibility);
      root.classList.remove('privacy-cover');
    };
  }, []);

  // Her zaman DOM'da; görünürlüğü index.css'teki 'html.privacy-cover .privacy-screen' kuralı yönetir.
  return (
    <div className="privacy-screen fixed inset-0 z-[99999] bg-background text-foreground p-6" aria-hidden="true">
      <div className="flex flex-col items-center gap-4 text-center">
        <div className="p-4 bg-primary rounded-2xl shrink-0">
          <span className="text-primary-foreground w-14 h-14 flex items-center justify-center text-5xl font-bold leading-none">₺</span>
        </div>
        <div className="text-2xl font-bold tracking-tight text-foreground">Hesabını Bil!</div>
        <div className="text-sm text-muted-foreground">Finansal Verileriniz Güvende!</div>
      </div>
    </div>
  );
}
