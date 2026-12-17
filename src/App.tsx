import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Layout } from './components/Layout';
import Dashboard from './pages/Dashboard';
import FixedExpenses from './pages/FixedExpenses';
import DailyExpenses from './pages/DailyExpenses';
import Debt from './pages/Debt';
import Settings from './pages/Settings';
import Login from './pages/Login';
import Register from './pages/Register';
import ForgotPassword from './pages/ForgotPassword';
import Admin from './pages/Admin';
import { AuthProvider, useAuth } from './context/AuthContext';
import { BudgetProvider } from './context/BudgetContext';
import { SearchProvider } from './context/SearchContext';
import { PrivacyProvider } from './context/PrivacyContext';
import { SelectModeProvider } from './context/SelectModeContext';
import { DeviceLockGate } from './components/DeviceLockGate';
import { PWAUpdatePrompt } from './components/PWAUpdatePrompt';
import { PrivacyScreen } from './components/PrivacyScreen';
import { PushSync } from './components/PushSync';
import { DeepLinkBootstrap } from './components/DeepLinkBootstrap';
import { useViewportHeightVar } from './hooks/useViewportHeightVar';

const ProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return <div className="min-h-screen flex items-center justify-center bg-background text-foreground">Yükleniyor...</div>;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return (
    <BudgetProvider>
      <DeviceLockGate>
        <SearchProvider>
          <PrivacyProvider>
            <PushSync />
            <DeepLinkBootstrap />
            <Layout>{children}</Layout>
          </PrivacyProvider>
        </SearchProvider>
      </DeviceLockGate>
    </BudgetProvider>
  );
};

// Gizli yönetim paneli koruması: giriş + isAdmin (GERÇEK admin, backend ADMIN_USERNAMES
// listesinden) şart. Admin değilse ana sayfaya yönlenir. Kasa'yı açan bayrak artık ayrı
// (hasVault), buna karışmaz. Standalone (ana Layout/nav YOK, BudgetProvider YOK).
const AdminRoute = ({ children }: { children: React.ReactNode }) => {
  const { isAuthenticated, isAdmin, isLoading } = useAuth();

  if (isLoading) {
    return <div className="min-h-screen flex items-center justify-center bg-background text-foreground">Yükleniyor...</div>;
  }
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!isAdmin) return <Navigate to="/" replace />;

  return <>{children}</>;
};

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />

      <Route path="/" element={
        <ProtectedRoute>
          <Dashboard />
        </ProtectedRoute>
      } />
      <Route path="/varliklarim" element={
        <ProtectedRoute>
          <FixedExpenses />
        </ProtectedRoute>
      } />
      <Route path="/islemler" element={
        <ProtectedRoute>
          <DailyExpenses />
        </ProtectedRoute>
      } />
      <Route path="/borc" element={
        <ProtectedRoute>
          <Debt />
        </ProtectedRoute>
      } />
      <Route path="/ayarlar" element={
        <ProtectedRoute>
          <Settings />
        </ProtectedRoute>
      } />

      {/* Gizli yönetim paneli — menüde link yok, yalnız isAdmin erişir. */}
      <Route path="/admin" element={
        <AdminRoute>
          <Admin />
        </AdminRoute>
      } />

      {/* Bilinmeyen rota -> ana sayfa (boş ekran yerine). Yeni rota eklenince bayat
          PWA SW eski app'i sunarsa o eski app'te bu yoktur; yine de güncel app'te korur. */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function App() {
  // Gercek gorunur yuksekligi (--app-vh) tum uygulama icin global olarak ayarla
  // (giris/kayit sayfalari ve Layout ayni degeri kullansin).
  useViewportHeightVar();
  return (
    <BrowserRouter>
      <AuthProvider>
        {/* Ortak coklu-secim: rotalarin USTUNDE (her rota kendi BudgetProvider'ini sarar ->
            burada durursa Borç<->İşlemler gecisinde secim korunur). Budget'a bagimli degil. */}
        <SelectModeProvider>
          <AppRoutes />
        </SelectModeProvider>
      </AuthProvider>
      <PWAUpdatePrompt />
      {/* Gizlilik örtüsü: her yerin (giriş/kilit/uygulama) üstünde; arka plana/odak dışına
          çıkınca Son Uygulamalar / Alt+Tab önizlemesinde içeriği gizler. */}
      <PrivacyScreen />
    </BrowserRouter>
  );
}

export default App;
