import { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { ShieldAlert, Trash2, ArrowLeft, RefreshCw, Loader2, Users } from 'lucide-react';
import { fetchWithAuth } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { ConfirmationModal } from '../components/ConfirmationModal';

/**
 * GİZLİ YÖNETİM PANELİ (/admin) — yalnız isAdmin erişebilir (route App.tsx'te korunur;
 * gerçek güvenlik backend'de de admin kontrolü ister). Mevcut PROFİLLERİ listeler ve
 * siler. Kullanıcıların bütçe VERİLERİNİ GÖSTERMEZ — yalnız profil meta'sı.
 *
 * Backend sözleşmesi (ayrı repoda eklenmeli, hepsi admin-token korumalı):
 *   GET    /api/admin/users           -> [{ username, isAdmin?, avatar?, createdAt? }]
 *                                        (veya { users: [...] }; alan adı varyantları tolere edilir)
 *   DELETE /api/admin/users/:username  -> 200/204; kullanıcının hesabını + tüm verisini siler.
 *
 * NOT: Buradaki "Yönetici" rozeti GERÇEK admin (ADMIN_USERNAMES) içindir; Kasa'yı açan
 * ayrı hasVault bayrağıyla karıştırılmamalı.
 */

interface AdminProfile {
  username: string;
  isAdmin: boolean;
  avatar: string | null;
  createdAt: string | null;
}

// Backend alan-adı varyantlarını (isAdmin/is_admin, createdAt/created_at) tek şekle indir.
function normalizeProfile(raw: any): AdminProfile | null {
  if (!raw) return null;
  const username = raw.username ?? raw.user ?? raw.name;
  if (typeof username !== 'string' || !username) return null;
  return {
    username,
    isAdmin: Boolean(raw.isAdmin ?? raw.is_admin ?? raw.admin),
    avatar: raw.avatar ?? null,
    createdAt: raw.createdAt ?? raw.created_at ?? raw.created ?? null,
  };
}

function fmtDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('tr-TR', { day: '2-digit', month: 'short', year: 'numeric' });
}

export default function Admin() {
  const { username: currentUser } = useAuth();
  const [profiles, setProfiles] = useState<AdminProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Silme onayı + süregelen işlem
  const [target, setTarget] = useState<AdminProfile | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchWithAuth('/admin/users');
      if (res.status === 403) throw new Error('Bu panel için yetkiniz yok.');
      if (res.status === 404) throw new Error('Yönetim uç noktası bulunamadı (backend /api/admin/users henüz yok).');
      if (!res.ok) throw new Error(`Liste alınamadı (${res.status}).`);
      const data = await res.json();
      const arr: any[] = Array.isArray(data) ? data : Array.isArray(data?.users) ? data.users : [];
      const list = arr.map(normalizeProfile).filter((p): p is AdminProfile => p !== null);
      // Yöneticiler önce, sonra kullanıcı adına göre.
      list.sort((a, b) => Number(b.isAdmin) - Number(a.isAdmin) || a.username.localeCompare(b.username, 'tr'));
      setProfiles(list);
    } catch (e: any) {
      setError(e?.message || 'Beklenmeyen bir hata oluştu.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const confirmDelete = async () => {
    if (!target) return;
    const uname = target.username;
    setTarget(null);
    setDeleting(uname);
    setNotice(null);
    setError(null);
    try {
      const res = await fetchWithAuth(`/admin/users/${encodeURIComponent(uname)}`, { method: 'DELETE' });
      if (res.status === 403) throw new Error('Silme yetkiniz yok.');
      if (res.status === 404) throw new Error('Kullanıcı bulunamadı ya da uç nokta yok.');
      if (!res.ok) throw new Error(`Silinemedi (${res.status}).`);
      setProfiles(prev => prev.filter(p => p.username !== uname));
      setNotice(`"${uname}" profili silindi.`);
    } catch (e: any) {
      setError(e?.message || 'Profil silinemedi.');
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="max-w-2xl mx-auto px-4 py-6 pb-24">
        {/* Başlık */}
        <div className="flex items-center justify-between gap-3 mb-6">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0">
              <ShieldAlert size={20} />
            </div>
            <div className="min-w-0">
              <h1 className="text-xl font-bold leading-tight">Yönetim Paneli</h1>
              <p className="text-xs text-muted-foreground">Profiller · yalnız yönetici</p>
            </div>
          </div>
          <button
            onClick={load}
            disabled={loading}
            aria-label="Yenile"
            className="shrink-0 p-2 rounded-lg bg-secondary text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
          >
            <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        {/* Veri gizlilik notu */}
        <div className="mb-4 text-xs text-muted-foreground bg-secondary/40 border border-border rounded-xl px-3 py-2">
          Bu panel yalnız profilleri listeler; kullanıcıların bütçe verileri görüntülenmez.
          Silme işlemi kullanıcının hesabını ve tüm verisini kalıcı olarak kaldırır, geri alınamaz.
        </div>

        {/* Bildirim / hata */}
        {notice && (
          <div className="mb-4 text-sm text-green-600 dark:text-green-400 bg-green-500/10 border border-green-500/25 rounded-xl px-3 py-2">
            {notice}
          </div>
        )}
        {error && (
          <div className="mb-4 text-sm text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-3 py-2">
            {error}
          </div>
        )}

        {/* İçerik */}
        {loading ? (
          <div className="flex items-center justify-center gap-2 text-muted-foreground py-16">
            <Loader2 size={18} className="animate-spin" /> Yükleniyor…
          </div>
        ) : profiles.length === 0 && !error ? (
          <div className="flex flex-col items-center gap-2 text-muted-foreground py-16">
            <Users size={28} className="opacity-50" />
            <span className="text-sm">Profil bulunamadı.</span>
          </div>
        ) : (
          <>
            {profiles.length > 0 && (
              <div className="text-xs text-muted-foreground mb-2">{profiles.length} profil</div>
            )}
            <ul className="space-y-2">
              {profiles.map(p => {
                const isSelf = !!currentUser && p.username === currentUser;
                const busy = deleting === p.username;
                const initial = (p.username.charAt(0) || '?').toUpperCase();
                return (
                  <li
                    key={p.username}
                    className="flex items-center gap-3 rounded-xl border border-border bg-secondary/40 px-3 py-2.5"
                  >
                    {/* Avatar */}
                    {p.avatar ? (
                      <img src={p.avatar} alt="" className="w-10 h-10 rounded-full object-cover shrink-0" />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-primary/15 text-primary flex items-center justify-center font-semibold shrink-0">
                        {initial}
                      </div>
                    )}

                    {/* Ad + rozetler */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium truncate">{p.username}</span>
                        {p.isAdmin && (
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-primary bg-primary/15 rounded px-1.5 py-0.5">
                            Yönetici
                          </span>
                        )}
                        {isSelf && (
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground bg-muted/40 rounded px-1.5 py-0.5">
                            Sen
                          </span>
                        )}
                      </div>
                      {p.createdAt && (
                        <div className="text-xs text-muted-foreground">Kayıt: {fmtDate(p.createdAt)}</div>
                      )}
                    </div>

                    {/* Sil */}
                    <button
                      onClick={() => setTarget(p)}
                      disabled={isSelf || busy}
                      aria-label={`${p.username} profilini sil`}
                      title={isSelf ? 'Kendi hesabınızı buradan silemezsiniz' : 'Profili sil'}
                      className="shrink-0 p-2 rounded-lg text-red-500 hover:bg-red-500/10 transition-colors disabled:opacity-30 disabled:hover:bg-transparent"
                    >
                      {busy ? <Loader2 size={18} className="animate-spin" /> : <Trash2 size={18} />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        {/* Uygulamaya dön */}
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 mt-8 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          <ArrowLeft size={16} /> Uygulamaya dön
        </Link>
      </div>

      <ConfirmationModal
        isOpen={!!target}
        title="Profili sil"
        message={
          target
            ? `"${target.username}" profilini ve tüm verisini kalıcı olarak silmek üzeresiniz. Bu işlem geri alınamaz.`
            : ''
        }
        onConfirm={confirmDelete}
        onCancel={() => setTarget(null)}
      />
    </div>
  );
}
