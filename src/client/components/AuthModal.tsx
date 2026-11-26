import { useState } from 'react';
import { KeyRound, Loader2, Mail, ShieldCheck, X } from 'lucide-react';
import type { UserProfile } from '../../shared/types';
import { apiRequest } from '../lib/api';

interface Props {
  open: boolean;
  allowRegistration: boolean;
  onClose: () => void;
  onSuccess: (user: UserProfile) => void;
}

export function AuthModal({ open, allowRegistration, onClose, onSuccess }: Props) {
  const [tab, setTab] = useState<'login' | 'register' | 'otp'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const isLocalhost =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (tab === 'login') {
        const res = await apiRequest<{ user: UserProfile }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        onSuccess(res.user);
        onClose();
      } else if (tab === 'register') {
        const res = await apiRequest<{ user: UserProfile }>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ email, password, nickname: nickname || undefined }),
        });
        onSuccess(res.user);
        onClose();
      } else {
        const res = await apiRequest<{ user: UserProfile }>('/api/auth/verify-code', {
          method: 'POST',
          body: JSON.stringify({ email, code: otpCode }),
        });
        onSuccess(res.user);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setLoading(false);
    }
  };

  const handleSendOtp = async () => {
    if (!email) {
      setError('请先输入邮箱地址');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ ok: boolean; devCode?: string }>('/api/auth/send-code', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setOtpSent(true);
      if (res.devCode) setDevOtpHint(res.devCode);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              {tab === 'register' ? '注册解锁 10GB 免费云盘' : '登录 FrogTransfer'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              游客快传无需登录；登录可管理个人云盘与管理员后台
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 grid grid-cols-3 gap-1 rounded-2xl bg-slate-100 p-1 text-xs font-medium">
          <button
            type="button"
            onClick={() => {
              setTab('login');
              setError(null);
            }}
            className={`rounded-xl py-2 transition ${
              tab === 'login' ? 'bg-white text-emerald-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            密码登录
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('otp');
              setError(null);
            }}
            className={`rounded-xl py-2 transition ${
              tab === 'otp' ? 'bg-white text-emerald-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            邮箱验证码
          </button>
          <button
            type="button"
            disabled={!allowRegistration}
            onClick={() => {
              setTab('register');
              setError(null);
            }}
            className={`rounded-xl py-2 transition ${
              tab === 'register'
                ? 'bg-white text-emerald-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40'
            }`}
          >
            免费注册
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-3.5">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">邮箱地址</label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-xl border border-slate-200 py-2.5 pl-10 pr-3.5 text-sm outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
              />
            </div>
          </div>

          {tab === 'register' && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">昵称（可选）</label>
              <input
                type="text"
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                placeholder="例如：小青蛙"
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
              />
            </div>
          )}

          {(tab === 'login' || tab === 'register') && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">密码</label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="至少 6 位密码"
                  className="w-full rounded-xl border border-slate-200 py-2.5 pl-10 pr-3.5 text-sm outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                />
              </div>
            </div>
          )}

          {tab === 'otp' && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">6 位邮箱验证码</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="输入 6 位数字"
                  className="flex-1 rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm tracking-widest outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                />
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleSendOtp}
                  className="shrink-0 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-700 transition hover:bg-emerald-100"
                >
                  {otpSent ? '重新发送' : '获取验证码'}
                </button>
              </div>
              {devOtpHint && (
                <p className="mt-1.5 text-xs text-emerald-700">
                  本地测试验证码：<span className="font-mono font-bold">{devOtpHint}</span>
                </p>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs text-rose-600">{error}</div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white shadow-sm shadow-emerald-600/20 transition hover:bg-emerald-700 disabled:opacity-60"
          >
            {loading && <Loader2 className="h-4 w-4 animate-spin" />}
            {tab === 'register' ? '注册并领取 10GB 空间' : '立即登录'}
          </button>
        </form>

        {isLocalhost && tab === 'login' && (
          <div className="mt-4 flex items-start gap-2 rounded-2xl bg-slate-50 p-3 text-xs text-slate-600">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            <div>
              <p className="font-medium text-slate-700">本地初始管理员账号（.dev.vars）</p>
              <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                admin@frogtransfer.local / admin123456
              </p>
              <button
                type="button"
                onClick={() => {
                  setEmail('admin@frogtransfer.local');
                  setPassword('admin123456');
                }}
                className="mt-1 text-emerald-700 underline hover:text-emerald-800"
              >
                一键填入本地管理员
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
