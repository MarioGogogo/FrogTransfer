import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Database,
  Eye,
  FileWarning,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Save,
  ScanSearch,
  Settings,
  Shield,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import {
  formatBytes,
  formatRelativeExpiry,
  type AppSettings,
  type UploadMode,
  type UserProfile,
} from '../../shared/types';
import { apiRequest } from '../lib/api';
import { FilePreviewModal } from '../components/FilePreviewModal';

interface Props {
  user: UserProfile | null;
  onConfigChanged: () => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

interface AdminStats {
  storage: {
    physicalBytes: number;
    logicalBytes: number;
    dedupSavedBytes: number;
    circuitBreakerBytes: number;
    freeTierBytes: number;
    usagePercentOfFreeTier: number;
    blobCount: number;
    pendingDeleteCount: number;
  };
  counts: {
    totalFiles: number;
    totalTransfers: number;
    activeTransfers: number;
    totalDownloads: number;
    totalUsers: number;
  };
  uploadMode: UploadMode;
  guestMaxFileBytes: number;
}

interface AdminFileRow {
  id: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  scope: string;
  isDeleted: number;
  createdAt: number;
  blobId: string;
  r2Key: string;
  refCount: number;
  blobStatus: string;
  ownerEmail: string | null;
}

interface AdminTransferRow {
  id: string;
  code: string;
  title: string;
  totalSizeBytes: number;
  downloadCount: number;
  maxDownloads: number | null;
  status: 'active' | 'expired' | 'banned';
  creatorIp: string | null;
  expiresAt: number | null;
  createdAt: number;
  ownerEmail: string | null;
}

interface AuditLogRow {
  id: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  detail: string | null;
  ip: string | null;
  createdAt: number;
}

const MB = 1024 * 1024;
const GB = 1024 * 1024 * 1024;

const UPLOAD_MODES: { value: UploadMode; title: string; desc: string; badge: string }[] = [
  {
    value: 'closed',
    title: '全局关闭上传',
    desc: '禁止全站新上传，已有分享仍可正常取件下载',
    badge: '最严',
  },
  {
    value: 'admin_only',
    title: '仅管理员可上传',
    desc: '个人自用推荐：仅你本人能传，别人免注册直下',
    badge: '个人推荐',
  },
  {
    value: 'passcode_required',
    title: '口令免注册上传',
    desc: '朋友互传推荐：免注册但需填写上传口令，防路人刷空间',
    badge: '小圈子',
  },
  {
    value: 'public',
    title: '公开免注册上传',
    desc: '开放全员上传，叠加单文件上限、限流与熔断保护',
    badge: '公开',
  },
];

export function AdminPage({ user, onConfigChanged, onNotify }: Props) {
  const [tab, setTab] = useState<'overview' | 'settings' | 'files' | 'transfers' | 'users' | 'logs'>('overview');
  const [loading, setLoading] = useState(false);

  const [stats, setStats] = useState<AdminStats | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const [files, setFiles] = useState<AdminFileRow[]>([]);
  const [fileQuery, setFileQuery] = useState('');
  const [fileSort, setFileSort] = useState<'newest' | 'largest'>('newest');
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);
  const [previewFile, setPreviewFile] = useState<AdminFileRow | null>(null);

  const [transfers, setTransfers] = useState<AdminTransferRow[]>([]);
  const [transferQuery, setTransferQuery] = useState('');
  const [usersList, setUsersList] = useState<UserProfile[]>([]);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);

  const [orphanReport, setOrphanReport] = useState<{
    totalR2Objects: number;
    orphanCount: number;
    orphanBytes: number;
    orphans: { key: string; size: number }[];
  } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const loadStats = async () => {
    const res = await apiRequest<AdminStats>('/api/admin/stats');
    setStats(res);
  };

  const loadSettings = async () => {
    const res = await apiRequest<{ settings: AppSettings }>('/api/admin/settings');
    setSettings(res.settings);
  };

  const loadFiles = async (q = fileQuery, sort = fileSort) => {
    const params = new URLSearchParams({ sort });
    if (q.trim()) params.set('q', q.trim());
    const res = await apiRequest<{ files: AdminFileRow[] }>(`/api/admin/files?${params.toString()}`);
    setFiles(res.files);
    setSelectedFileIds([]);
  };

  const loadTransfers = async (q = transferQuery) => {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    const res = await apiRequest<{ transfers: AdminTransferRow[] }>(`/api/admin/transfers?${params.toString()}`);
    setTransfers(res.transfers);
  };

  const loadUsers = async () => {
    const res = await apiRequest<{ users: UserProfile[] }>('/api/admin/users');
    setUsersList(res.users);
  };

  const loadLogs = async () => {
    const res = await apiRequest<{ logs: AuditLogRow[] }>('/api/admin/logs');
    setLogs(res.logs);
  };

  useEffect(() => {
    if (user?.role !== 'admin') return;
    setLoading(true);
    const task =
      tab === 'overview'
        ? Promise.all([loadStats(), loadSettings()])
        : tab === 'settings'
          ? loadSettings()
          : tab === 'files'
            ? loadFiles()
            : tab === 'transfers'
              ? loadTransfers()
              : tab === 'users'
                ? loadUsers()
                : loadLogs();

    task
      .catch((err) => onNotify(err instanceof Error ? err.message : '加载后台数据失败', 'error'))
      .finally(() => setLoading(false));
  }, [user, tab]);

  if (!user || user.role !== 'admin') {
    return (
      <div className="mx-auto max-w-md px-4 py-20 text-center">
        <div className="rounded-3xl border border-slate-200 bg-white p-8 shadow-sm">
          <Shield className="mx-auto h-12 w-12 text-rose-500" />
          <h2 className="mt-4 text-lg font-bold text-slate-900">需要管理员权限</h2>
          <p className="mt-2 text-xs text-slate-500">请使用管理员账号登录后访问后台控制台。</p>
        </div>
      </div>
    );
  }

  const handleSaveSettings = async (patch?: Partial<AppSettings>) => {
    if (!settings && !patch) return;
    const payload = patch ? { ...patch } : settings!;
    setSavingSettings(true);
    try {
      const res = await apiRequest<{ settings: AppSettings }>('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setSettings(res.settings);
      await loadStats();
      onConfigChanged();
      onNotify('系统配置已保存并实时生效！', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleBatchDeleteFiles = async (ids: string[]) => {
    if (ids.length === 0) return;
    if (
      !window.confirm(
        `确定彻底物理销毁选中的 ${ids.length} 个文件？\n这将直接从 Cloudflare R2 删除实体并解除所有关联分享，不可恢复！`
      )
    ) {
      return;
    }
    setBusyAction('delete-files');
    try {
      const res = await apiRequest<{
        deletedFiles: number;
        deletedBlobs: number;
        reclaimedBytes: number;
      }>('/api/admin/files', {
        method: 'DELETE',
        body: JSON.stringify({ fileIds: ids, forceDestroyBlobs: true }),
      });
      onNotify(
        `已物理删除 ${res.deletedFiles} 条记录 / ${res.deletedBlobs} 个 R2 实体，释放 ${formatBytes(res.reclaimedBytes)}`,
        'success'
      );
      await Promise.all([loadFiles(), loadStats()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '删除失败', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCleanupExpired = async () => {
    setBusyAction('cleanup');
    try {
      const res = await apiRequest<{
        summary: {
          expiredTransfers: number;
          deletedBlobs: number;
          reclaimedBytes: number;
          abortedSessions: number;
        };
      }>('/api/admin/storage/cleanup-expired', { method: 'POST' });
      const s = res.summary;
      onNotify(
        `清理完成：过期分享 ${s.expiredTransfers} 个，删 R2 实体 ${s.deletedBlobs} 个，中止僵尸分片 ${s.abortedSessions} 个，释放 ${formatBytes(s.reclaimedBytes)}`,
        'success'
      );
      await loadStats();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '清理失败', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleScanOrphans = async (purge: boolean) => {
    if (purge && !window.confirm('确定将 R2 中所有孤儿文件彻底物理删除？')) return;
    setBusyAction(purge ? 'purge-orphans' : 'scan-orphans');
    try {
      const res = await apiRequest<{
        totalR2Objects: number;
        orphanCount: number;
        orphanBytes: number;
        deletedCount: number;
        orphans: { key: string; size: number }[];
      }>(purge ? '/api/admin/storage/reconcile' : '/api/admin/storage/orphans', {
        method: purge ? 'POST' : 'GET',
      });
      setOrphanReport(res);
      if (purge) {
        onNotify(`已清理 ${res.deletedCount} 个孤儿对象，释放 ${formatBytes(res.orphanBytes)}`, 'success');
        await loadStats();
      } else {
        onNotify(
          res.orphanCount === 0
            ? `对账完美！R2 共 ${res.totalR2Objects} 个对象，0 孤儿文件`
            : `发现 ${res.orphanCount} 个孤儿对象，共占 ${formatBytes(res.orphanBytes)}`,
          res.orphanCount === 0 ? 'success' : 'error'
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '对账失败', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-extrabold text-slate-900">
            <Shield className="h-6 w-6 text-emerald-600" />
            管理控制台
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            控制全站上传开关、单文件体积上限（如 10MB / 100MB）、10GB 免费额度熔断与 R2 物理文件删除
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 rounded-2xl border border-slate-200 bg-white p-1 text-xs font-semibold shadow-sm">
          {[
            { id: 'overview', label: '概览与存储', icon: Database },
            { id: 'settings', label: '上传开关与限额', icon: Settings },
            { id: 'files', label: '文件物理管理', icon: HardDrive },
            { id: 'transfers', label: '快传审核', icon: FileWarning },
            { id: 'users', label: '用户配额', icon: Users },
            { id: 'logs', label: '审计日志', icon: Activity },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as typeof tab)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 transition ${
                  tab === item.id
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {loading && !stats && !settings ? (
        <div className="flex justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-emerald-600" />
        </div>
      ) : (
        <div className="mt-6">
          {/* TAB 1: OVERVIEW */}
          {tab === 'overview' && stats && (
            <div className="space-y-6">
              {/* Quick Upload Switch Banner */}
              <div className="rounded-3xl border border-emerald-200 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">一键切换全站上传权限</h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      防止陌生人白嫖免费额度：可随时切为「仅管理员可传」或「口令免注册」
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {UPLOAD_MODES.map((m) => (
                      <button
                        key={m.value}
                        type="button"
                        disabled={savingSettings}
                        onClick={() => void handleSaveSettings({ uploadMode: m.value })}
                        className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                          stats.uploadMode === m.value
                            ? 'bg-emerald-600 text-white shadow-sm'
                            : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {m.title}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Metrics Grid */}
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <p className="text-xs text-slate-500">R2 实际物理占用</p>
                  <p className="mt-1.5 text-2xl font-extrabold text-slate-900">
                    {formatBytes(stats.storage.physicalBytes)}
                  </p>
                  <p className="mt-1 text-[11px] text-emerald-700">
                    占 10GB 免费额度 {stats.storage.usagePercentOfFreeTier}%
                  </p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <p className="text-xs text-slate-500">秒传去重已节省</p>
                  <p className="mt-1.5 text-2xl font-extrabold text-emerald-600">
                    {formatBytes(stats.storage.dedupSavedBytes)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    R2 物理对象 {stats.storage.blobCount} 个
                  </p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <p className="text-xs text-slate-500">活跃快传 / 总文件数</p>
                  <p className="mt-1.5 text-2xl font-extrabold text-slate-900">
                    {stats.counts.activeTransfers} / {stats.counts.totalFiles}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    累计下载 {stats.counts.totalDownloads} 次
                  </p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <p className="text-xs text-slate-500">游客单文件上限</p>
                  <p className="mt-1.5 text-2xl font-extrabold text-slate-900">
                    {formatBytes(stats.guestMaxFileBytes, 0)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    注册用户 {stats.counts.totalUsers} 人
                  </p>
                </div>
              </div>

              {/* 10GB Free Tier & Circuit Breaker Gauge + Cleanup Tools */}
              <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      Cloudflare R2 10GB 免费水位 & 存储清理工具箱
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500">
                      已设置熔断保护线：<strong>{formatBytes(stats.storage.circuitBreakerBytes)}</strong>（触顶自动暂停上传防扣费）
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={handleCleanupExpired}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                    >
                      {busyAction === 'cleanup' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      立即清理过期 & 僵尸分片
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleScanOrphans(false)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                    >
                      {busyAction === 'scan-orphans' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ScanSearch className="h-3.5 w-3.5" />
                      )}
                      扫描 R2 孤儿文件
                    </button>
                  </div>
                </div>

                <div className="mt-5">
                  <div className="h-4 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className={`h-full rounded-full transition-all ${
                        stats.storage.usagePercentOfFreeTier >= 85
                          ? 'bg-rose-500'
                          : stats.storage.usagePercentOfFreeTier >= 60
                            ? 'bg-amber-500'
                            : 'bg-gradient-to-r from-emerald-500 to-teal-500'
                      }`}
                      style={{ width: `${Math.min(100, Math.max(1, stats.storage.usagePercentOfFreeTier))}%` }}
                    />
                  </div>
                  <div className="mt-2 flex justify-between text-xs text-slate-500">
                    <span>当前使用 {formatBytes(stats.storage.physicalBytes)}</span>
                    <span>免费上限 10 GB</span>
                  </div>
                </div>

                {orphanReport && (
                  <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        对账结果：R2 实有 {orphanReport.totalR2Objects} 个对象，孤儿文件{' '}
                        <strong className={orphanReport.orphanCount > 0 ? 'text-rose-600' : 'text-emerald-700'}>
                          {orphanReport.orphanCount}
                        </strong>{' '}
                        个（{formatBytes(orphanReport.orphanBytes)}）
                      </span>
                      {orphanReport.orphanCount > 0 && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleScanOrphans(true)}
                          className="rounded-lg bg-rose-600 px-3 py-1.5 font-semibold text-white hover:bg-rose-700"
                        >
                          一键物理清空孤儿文件
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: SETTINGS & UPLOAD SWITCH */}
          {tab === 'settings' && settings && (
            <div className="space-y-6 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
              {/* 4-Mode Upload Switch */}
              <div>
                <h3 className="text-base font-bold text-slate-900">1. 上传权限总开关（防陌生人恶意刷空间）</h3>
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {UPLOAD_MODES.map((m) => {
                    const active = settings.uploadMode === m.value;
                    return (
                      <button
                        key={m.value}
                        type="button"
                        onClick={() => setSettings({ ...settings, uploadMode: m.value })}
                        className={`rounded-2xl border-2 p-4 text-left transition ${
                          active
                            ? 'border-emerald-600 bg-emerald-50/70 shadow-sm'
                            : 'border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-bold text-slate-900">{m.title}</span>
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                              active ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {m.badge}
                          </span>
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-slate-500">{m.desc}</p>
                      </button>
                    );
                  })}
                </div>

                {settings.uploadMode === 'passcode_required' && (
                  <div className="mt-3 max-w-md rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
                    <label className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
                      <KeyRound className="h-4 w-4" />
                      设置「上传口令」（仅持有口令的人可免注册上传）
                    </label>
                    <input
                      type="text"
                      value={settings.uploadPasscode}
                      onChange={(e) => setSettings({ ...settings, uploadPasscode: e.target.value })}
                      placeholder="例如：frog2026"
                      className="mt-2 w-full rounded-xl border border-amber-300 bg-white px-3.5 py-2 text-sm outline-none focus:border-emerald-500"
                    />
                  </div>
                )}
              </div>

              {/* File Size Limits with 10MB / 100MB Quick Presets */}
              <div className="border-t border-slate-100 pt-6">
                <h3 className="text-base font-bold text-slate-900">
                  2. 单文件最大上传体积 & 免费额度熔断（后端预签名硬校验防绕过）
                </h3>
                <div className="mt-4 grid grid-cols-1 gap-5 md:grid-cols-2">
                  {/* Guest Max Size */}
                  <div className="rounded-2xl border border-slate-200 p-4">
                    <label className="text-xs font-bold text-slate-700">
                      游客单文件最大体积（MB）
                    </label>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {[10, 50, 100, 200, 500, 1024].map((mb) => (
                        <button
                          key={mb}
                          type="button"
                          onClick={() => setSettings({ ...settings, guestMaxFileBytes: mb * MB })}
                          className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                            Math.round(settings.guestMaxFileBytes / MB) === mb
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          {mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`}
                        </button>
                      ))}
                    </div>
                    <input
                      type="number"
                      min={1}
                      value={Math.round(settings.guestMaxFileBytes / MB)}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          guestMaxFileBytes: Math.max(1, Number(e.target.value) || 1) * MB,
                        })
                      }
                      className="mt-3 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-500"
                    />
                  </div>

                  {/* User & Admin Max Size */}
                  <div className="rounded-2xl border border-slate-200 p-4 space-y-3">
                    <div>
                      <label className="text-xs font-bold text-slate-700">
                        登录用户单文件上限（MB）
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={Math.round(settings.userMaxFileBytes / MB)}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            userMaxFileBytes: Math.max(1, Number(e.target.value) || 1) * MB,
                          })
                        }
                        className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-bold text-slate-700">
                        管理员本人单文件上限（MB）
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={Math.round(settings.adminMaxFileBytes / MB)}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            adminMaxFileBytes: Math.max(1, Number(e.target.value) || 1) * MB,
                          })
                        }
                        className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  {/* Global 10GB Circuit Breaker */}
                  <div className="rounded-2xl border border-amber-200 bg-amber-50/40 p-4">
                    <label className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
                      <AlertTriangle className="h-4 w-4 text-amber-600" />
                      全站总存储熔断上限（GB，推荐 9.0 GB 保免费）
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min={0.1}
                      value={Number((settings.globalStorageLimitBytes / GB).toFixed(2))}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          globalStorageLimitBytes: Math.max(0.1, Number(e.target.value) || 1) * GB,
                        })
                      }
                      className="mt-2 w-full rounded-xl border border-amber-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500"
                    />
                    <p className="mt-1.5 text-[11px] text-amber-800/80">
                      达到该容量时自动拒收新上传，确保绝不超出 Cloudflare R2 10GB 免费额度。
                    </p>
                  </div>

                  {/* Retention & Registration */}
                  <div className="rounded-2xl border border-slate-200 p-4 space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs font-bold text-slate-700">游客最长保留（天）</label>
                        <input
                          type="number"
                          min={1}
                          max={90}
                          value={settings.guestMaxExpireDays}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              guestMaxExpireDays: Math.max(1, Number(e.target.value) || 1),
                            })
                          }
                          className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-slate-700">单 IP 每小时限流</label>
                        <input
                          type="number"
                          min={1}
                          value={settings.rateLimitPerHour}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              rateLimitPerHour: Math.max(1, Number(e.target.value) || 10),
                            })
                          }
                          className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                        />
                      </div>
                    </div>
                    <label className="flex items-center gap-2 pt-1 text-xs font-semibold text-slate-700">
                      <input
                        type="checkbox"
                        checked={settings.allowRegistration}
                        onChange={(e) =>
                          setSettings({ ...settings, allowRegistration: e.target.checked })
                        }
                        className="h-4 w-4 accent-emerald-600"
                      />
                      开放新用户注册（个人纯自用建议取消勾选关闭注册）
                    </label>
                  </div>
                </div>
              </div>

              {/* Site Name, Announcement, Blocked Extensions */}
              <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-6 md:grid-cols-2">
                <div>
                  <label className="text-xs font-bold text-slate-700">站点名称</label>
                  <input
                    type="text"
                    value={settings.siteName}
                    onChange={(e) => setSettings({ ...settings, siteName: e.target.value })}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 px-3.5 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-700">顶部全局公告（留空不显示）</label>
                  <input
                    type="text"
                    value={settings.announcement}
                    onChange={(e) => setSettings({ ...settings, announcement: e.target.value })}
                    placeholder="例如：本站为个人文件快传工具，文件 3 天后自动清理"
                    className="mt-1.5 w-full rounded-xl border border-slate-200 px-3.5 py-2 text-sm"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="text-xs font-bold text-slate-700">
                    禁止上传的文件扩展名（逗号分隔）
                  </label>
                  <input
                    type="text"
                    value={settings.blockedExtensions.join(', ')}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        blockedExtensions: e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                    className="mt-1.5 w-full rounded-xl border border-slate-200 px-3.5 py-2 font-mono text-xs"
                  />
                </div>
              </div>

              <div className="flex justify-end border-t border-slate-100 pt-4">
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={() => void handleSaveSettings()}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-60"
                >
                  {savingSettings ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  保存配置并实时生效
                </button>
              </div>
            </div>
          )}

          {/* TAB 3: FILES (WITH PHYSICAL R2 DESTROY) */}
          {tab === 'files' && (
            <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={fileQuery}
                    onChange={(e) => setFileQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && void loadFiles()}
                    placeholder="搜索文件名或上传者邮箱..."
                    className="w-56 rounded-xl border border-slate-200 px-3 py-1.5 text-xs outline-none focus:border-emerald-500"
                  />
                  <select
                    value={fileSort}
                    onChange={(e) => {
                      const next = e.target.value as 'newest' | 'largest';
                      setFileSort(next);
                      void loadFiles(fileQuery, next);
                    }}
                    className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs"
                  >
                    <option value="newest">按最新上传排序</option>
                    <option value="largest">按体积最大排序（揪出大文件）</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void loadFiles()}
                    className="rounded-xl border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"
                  >
                    <RefreshCw className="h-4 w-4" />
                  </button>
                </div>

                {selectedFileIds.length > 0 && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleBatchDeleteFiles(selectedFileIds)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    彻底物理销毁选中 ({selectedFileIds.length})
                  </button>
                )}
              </div>

              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-slate-400">
                      <th className="py-2.5 pr-2">
                        <input
                          type="checkbox"
                          checked={files.length > 0 && selectedFileIds.length === files.length}
                          onChange={(e) =>
                            setSelectedFileIds(e.target.checked ? files.map((f) => f.id) : [])
                          }
                        />
                      </th>
                      <th className="py-2.5">文件名</th>
                      <th className="py-2.5">体积</th>
                      <th className="py-2.5">来源 / 引用数</th>
                      <th className="py-2.5">上传者</th>
                      <th className="py-2.5">上传时间</th>
                      <th className="py-2.5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {files.map((f) => (
                      <tr key={f.id} className="hover:bg-slate-50/70">
                        <td className="py-3 pr-2">
                          <input
                            type="checkbox"
                            checked={selectedFileIds.includes(f.id)}
                            onChange={(e) =>
                              setSelectedFileIds((prev) =>
                                e.target.checked ? [...prev, f.id] : prev.filter((x) => x !== f.id)
                              )
                            }
                          />
                        </td>
                        <td className="max-w-[240px] truncate py-3 font-medium text-slate-800" title={f.name}>
                          {f.name}
                        </td>
                        <td className="py-3 font-mono font-semibold text-slate-700">
                          {formatBytes(f.sizeBytes)}
                        </td>
                        <td className="py-3">
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                            {f.scope === 'drive' ? '云盘' : '快传'} · ref:{f.refCount}
                          </span>
                        </td>
                        <td className="py-3 text-slate-500">{f.ownerEmail || '游客'}</td>
                        <td className="py-3 text-slate-400">
                          {new Date(f.createdAt).toLocaleString()}
                        </td>
                        <td className="py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setPreviewFile(f)}
                              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-emerald-700"
                              title="在线审查预览"
                            >
                              <Eye className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleBatchDeleteFiles([f.id])}
                              className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50"
                              title="彻底物理销毁（同步清 R2）"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {files.length === 0 && (
                      <tr>
                        <td colSpan={7} className="py-12 text-center text-slate-400">
                          暂无文件记录
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: TRANSFERS */}
          {tab === 'transfers' && (
            <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center gap-2 pb-4 border-b border-slate-100">
                <input
                  type="text"
                  value={transferQuery}
                  onChange={(e) => setTransferQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void loadTransfers()}
                  placeholder="搜索取件码、标题或创建 IP..."
                  className="w-64 rounded-xl border border-slate-200 px-3 py-1.5 text-xs outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  onClick={() => void loadTransfers()}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  查询
                </button>
              </div>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-slate-400">
                      <th className="py-2.5">取件码</th>
                      <th className="py-2.5">标题</th>
                      <th className="py-2.5">大小 / 下载</th>
                      <th className="py-2.5">状态 / 有效期</th>
                      <th className="py-2.5">IP / 用户</th>
                      <th className="py-2.5 text-right">处置操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {transfers.map((t) => (
                      <tr key={t.id} className="hover:bg-slate-50/70">
                        <td className="py-3 font-mono font-bold text-emerald-700">{t.code}</td>
                        <td className="max-w-[200px] truncate py-3 font-medium text-slate-800">{t.title}</td>
                        <td className="py-3">
                          {formatBytes(t.totalSizeBytes)} · {t.downloadCount}次
                        </td>
                        <td className="py-3">
                          <span
                            className={`mr-1.5 rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                              t.status === 'active'
                                ? 'bg-emerald-100 text-emerald-800'
                                : t.status === 'banned'
                                  ? 'bg-rose-100 text-rose-700'
                                  : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {t.status}
                          </span>
                          <span className="text-slate-400">{formatRelativeExpiry(t.expiresAt)}</span>
                        </td>
                        <td className="py-3 text-slate-500">
                          {t.ownerEmail || '游客'} ({t.creatorIp || '-'})
                        </td>
                        <td className="py-3 text-right">
                          <div className="inline-flex gap-1">
                            {t.status === 'active' ? (
                              <button
                                type="button"
                                onClick={async () => {
                                  await apiRequest(`/api/admin/transfers/${t.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ status: 'banned' }),
                                  });
                                  onNotify('已软下架该分享', 'success');
                                  await loadTransfers();
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2 py-1 text-amber-700 hover:bg-amber-100"
                              >
                                <Ban className="h-3 w-3" /> 下架
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={async () => {
                                  await apiRequest(`/api/admin/transfers/${t.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ status: 'active', extendHours: 168 }),
                                  });
                                  onNotify('已恢复并延期 7 天', 'success');
                                  await loadTransfers();
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2 py-1 text-emerald-700 hover:bg-emerald-100"
                              >
                                <CheckCircle2 className="h-3 w-3" /> 恢复
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={async () => {
                                if (!window.confirm('彻底删除该分享并从 R2 物理清除其文件？')) return;
                                await apiRequest(`/api/admin/transfers/${t.id}?destroyFiles=1`, {
                                  method: 'DELETE',
                                });
                                onNotify('已连同文件彻底物理销毁', 'success');
                                await Promise.all([loadTransfers(), loadStats()]);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-2 py-1 text-rose-700 hover:bg-rose-100"
                            >
                              <Trash2 className="h-3 w-3" /> 销毁
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 5: USERS */}
          {tab === 'users' && (
            <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-400">
                    <th className="py-2.5">邮箱</th>
                    <th className="py-2.5">角色</th>
                    <th className="py-2.5">已用 / 配额</th>
                    <th className="py-2.5">状态</th>
                    <th className="py-2.5 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {usersList.map((u) => (
                    <tr key={u.id}>
                      <td className="py-3 font-medium text-slate-800">{u.email}</td>
                      <td className="py-3">
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">
                          {u.role}
                        </span>
                      </td>
                      <td className="py-3 font-mono">
                        {formatBytes(u.usedBytes)} / {formatBytes(u.quotaBytes, 1)}
                      </td>
                      <td className="py-3">
                        <span
                          className={`rounded-md px-2 py-0.5 font-semibold ${
                            u.status === 'active'
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {u.status}
                        </span>
                      </td>
                      <td className="py-3 text-right space-x-2">
                        <button
                          type="button"
                          onClick={async () => {
                            const gb = window.prompt(
                              `调整 ${u.email} 的云盘配额（单位 GB）：`,
                              String(Number((u.quotaBytes / GB).toFixed(2)))
                            );
                            if (!gb) return;
                            const num = Number(gb);
                            if (!Number.isFinite(num) || num < 0) return;
                            await apiRequest(`/api/admin/users/${u.id}`, {
                              method: 'PATCH',
                              body: JSON.stringify({ quotaBytes: Math.round(num * GB) }),
                            });
                            onNotify('配额已更新', 'success');
                            await loadUsers();
                          }}
                          className="rounded-lg border border-slate-200 px-2.5 py-1 text-slate-700 hover:bg-slate-50"
                        >
                          调配额
                        </button>
                        {u.role !== 'admin' && (
                          <button
                            type="button"
                            onClick={async () => {
                              const nextStatus = u.status === 'active' ? 'banned' : 'active';
                              await apiRequest(`/api/admin/users/${u.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ status: nextStatus }),
                              });
                              onNotify(nextStatus === 'banned' ? '已封禁该用户' : '已解封该用户', 'success');
                              await loadUsers();
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-2.5 py-1 text-rose-700 hover:bg-rose-100"
                          >
                            <Lock className="h-3 w-3" />
                            {u.status === 'active' ? '禁用' : '解封'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* TAB 6: AUDIT LOGS */}
          {tab === 'logs' && (
            <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="space-y-2.5 text-xs">
                {logs.map((log) => (
                  <div
                    key={log.id}
                    className="flex flex-col justify-between gap-1 rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 sm:flex-row sm:items-center"
                  >
                    <div>
                      <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-[11px] font-bold text-emerald-800">
                        {log.action}
                      </span>
                      <span className="ml-2 text-slate-600">{log.detail || '-'}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-slate-400">
                      {new Date(log.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
                {logs.length === 0 && (
                  <p className="py-10 text-center text-slate-400">暂无审计日志</p>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <FilePreviewModal
        file={previewFile}
        onClose={() => setPreviewFile(null)}
        onDownload={async (file) => {
          const res = await apiRequest<{ url: string }>(`/api/files/${file.id}/url?mode=download`);
          window.open(res.url, '_blank');
        }}
      />
    </div>
  );
}
