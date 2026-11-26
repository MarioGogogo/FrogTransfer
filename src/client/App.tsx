import { useCallback, useEffect, useState } from 'react';
import { Cloud, Grip, LogOut, Megaphone, Shield, User } from 'lucide-react';
import type { PublicSiteConfig, UserProfile } from '../shared/types';
import frogLogo from '../assets/Logo.png';
import { apiRequest } from './lib/api';
import { AuthModal } from './components/AuthModal';
import { HomePage } from './pages/HomePage';
import { SharePage } from './pages/SharePage';
import { DrivePage } from './pages/DrivePage';
import { AdminPage } from './pages/AdminPage';

interface ToastState {
  id: number;
  message: string;
  type: 'success' | 'error';
}

function FrogLogoMark() {
  return (
    <div className="relative flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-50/90 p-1 ring-1 ring-emerald-200/70 shadow-[0_4px_14px_rgba(34,197,94,0.18)]">
      <img
        src={frogLogo}
        alt="青蛙快传 Logo"
        className="h-full w-full object-contain drop-shadow-[0_2px_4px_rgba(16,185,129,0.22)]"
      />
    </div>
  );
}

export function App() {
  const [path, setPath] = useState(() => window.location.pathname);
  const [config, setConfig] = useState<PublicSiteConfig | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [quickCode, setQuickCode] = useState('');

  const notify = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    const id = Date.now();
    setToast({ id, message, type });
    setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 3600);
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const res = await apiRequest<{ config: PublicSiteConfig; user: UserProfile | null }>('/api/config');
      setConfig(res.config);
      setUser(res.user);
    } catch {
      // ignore initial offline
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [loadBootstrap]);

  const navigate = useCallback((nextPath: string) => {
    if (nextPath !== window.location.pathname) {
      window.history.pushState({}, '', nextPath);
      setPath(nextPath);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const handleLogout = async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setUser(null);
    await loadBootstrap();
    notify('已退出登录', 'success');
    if (path.startsWith('/admin')) navigate('/');
  };

  const handleQuickPickup = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = quickCode.replace(/\s+/g, '');
    if (cleaned.length < 4) {
      notify('请输入完整的 6 位取件码', 'error');
      return;
    }
    setQuickCode('');
    navigate(`/s/${cleaned}`);
  };

  const shareMatch = /^\/s\/([a-zA-Z0-9]+)$/.exec(path);

  return (
    <div className="frog-bg flex min-h-screen flex-col">
      {/* Announcement Banner */}
      {config?.announcement && (
        <div className="bg-emerald-950 px-4 py-2 text-center text-xs font-medium text-emerald-50">
          <span className="inline-flex items-center gap-1.5">
            <Megaphone className="h-3.5 w-3.5 text-emerald-400" />
            {config.announcement}
          </span>
        </div>
      )}

      {/* Top Navigation — FrogDrop Clean Minimalist Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200/50 bg-white/75 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          {/* Left: Logo + Brand + Status Pill */}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="flex items-center gap-2.5 text-left transition hover:opacity-90"
            >
              <FrogLogoMark />
              <div className="flex items-baseline gap-1.5">
                <span className="text-[17px] font-extrabold tracking-tight text-slate-900">
                  青蛙快传
                </span>
                <span className="hidden text-xs font-medium text-slate-400 sm:inline">
                  FrogDrop
                </span>
              </div>
            </button>

            <span className="hidden items-center gap-1.5 rounded-full border border-emerald-200/70 bg-emerald-50/90 px-2.5 py-1 text-[11px] font-medium text-emerald-700 md:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              免登直连 · 不限速
            </span>
          </div>

          {/* Right: Inline Pickup Input + 10GB Drive + Admin + Login */}
          <div className="flex items-center gap-2 sm:gap-3">
            {/* Inline Pickup Code Pill (just like mockup!) */}
            <form
              onSubmit={handleQuickPickup}
              className="hidden items-center rounded-full border border-slate-200/90 bg-white py-1 pl-3 pr-1 shadow-[0_1px_3px_rgba(0,0,0,0.03)] transition focus-within:border-emerald-400 focus-within:ring-2 focus-within:ring-emerald-500/15 md:flex"
            >
              <Grip className="mr-1.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={quickCode}
                onChange={(e) => setQuickCode(e.target.value.replace(/[^0-9a-zA-Z]/g, '').slice(0, 10))}
                placeholder="输入取件码"
                className="w-24 bg-transparent text-xs text-slate-800 placeholder:text-slate-400 outline-none"
              />
              <button
                type="submit"
                className="rounded-full bg-slate-900 px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-slate-800"
              >
                取件
              </button>
            </form>

            {/* 10GB Drive Link */}
            <button
              type="button"
              onClick={() => navigate('/drive')}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                path === '/drive'
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Cloud className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">免费10GB云盘</span>
              <span className="sm:hidden">云盘</span>
            </button>

            {/* Admin Link */}
            {user?.role === 'admin' && (
              <button
                type="button"
                onClick={() => navigate('/admin')}
                className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                  path.startsWith('/admin')
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                }`}
              >
                <Shield className="h-3.5 w-3.5" />
                管理后台
              </button>
            )}

            {/* Auth Pill */}
            {user ? (
              <div className="flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-white py-1 pl-3 pr-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
                <span className="max-w-[84px] truncate text-xs font-semibold text-slate-700">
                  {user.nickname}
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="rounded-full p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                  title="退出登录"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAuthOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-800 shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition hover:border-emerald-300 hover:bg-emerald-50/40"
              >
                <User className="h-3.5 w-3.5 text-emerald-600" />
                登录 / 注册
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1">
        {shareMatch ? (
          <SharePage
            code={shareMatch[1]}
            user={user}
            onNavigate={navigate}
            onOpenAuth={() => setAuthOpen(true)}
            onNotify={notify}
          />
        ) : path === '/drive' ? (
          <DrivePage
            user={user}
            config={config}
            onNavigate={navigate}
            onOpenAuth={() => setAuthOpen(true)}
            onNotify={notify}
          />
        ) : path.startsWith('/admin') ? (
          <AdminPage
            user={user}
            onConfigChanged={() => void loadBootstrap()}
            onNotify={notify}
          />
        ) : (
          <HomePage
            config={config}
            user={user}
            onNavigate={navigate}
            onOpenAuth={() => setAuthOpen(true)}
            onNotify={notify}
          />
        )}
      </main>

      {/* Minimalist Bottom Footer (matching mockup) */}
      <footer className="border-t border-slate-200/60 bg-white/70 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-2 px-4 py-3.5 text-[11px] text-slate-400 sm:flex-row sm:px-6">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-slate-600">青蛙快传 FrogDrop</span>
            <span>© {new Date().getFullYear()} · 纯净极简文件传输中枢</span>
          </div>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => notify('本站仅提供临时文件传输中转，请勿上传违法违规内容', 'success')}
              className="hover:text-slate-700"
            >
              免责声明
            </button>
            <button
              type="button"
              onClick={() => notify('过期文件自动从 Cloudflare R2 物理彻底抹除，不留存副本', 'success')}
              className="hover:text-slate-700"
            >
              隐私保护
            </button>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              Cloudflare Edge
            </span>
          </div>
        </div>
      </footer>

      {/* Auth Modal */}
      <AuthModal
        open={authOpen}
        allowRegistration={config?.allowRegistration ?? true}
        onClose={() => setAuthOpen(false)}
        onSuccess={(u) => {
          setUser(u);
          void loadBootstrap();
          notify(`欢迎回来，${u.nickname}！`, 'success');
        }}
      />

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50">
          <div
            className={`rounded-2xl px-4 py-3 text-xs font-semibold text-white shadow-xl ${
              toast.type === 'error' ? 'bg-rose-600' : 'bg-slate-900'
            }`}
          >
            {toast.message}
          </div>
        </div>
      )}
    </div>
  );
}
