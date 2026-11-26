import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  Clock,
  Copy,
  File as FileIcon,
  Film,
  Gauge,
  Image as ImageIcon,
  KeyRound,
  Link2,
  Lock,
  Music,
  PlayCircle,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  formatBytes,
  getFileCategory,
  type FileItemDTO,
  type PublicSiteConfig,
  type UserProfile,
} from '../../shared/types';
import frogLogo from '../../assets/Logo.png';
import { apiRequest, uploadSingleOrMultipartFile } from '../lib/api';

interface Props {
  config: PublicSiteConfig | null;
  user: UserProfile | null;
  onNavigate: (path: string) => void;
  onOpenAuth: () => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

interface SelectedFileState {
  id: string;
  file: File;
  progress: number;
  status: 'queued' | 'uploading' | 'done' | 'error';
  instant?: boolean;
  error?: string;
}

interface CompletedTransfer {
  code: string;
  title: string;
  totalSizeBytes: number;
  fileCount: number;
  firstFileId?: string;
  firstFileName?: string;
  expiresAt: number | null;
  hasPassword: boolean;
  createdAt: number;
}

const HISTORY_KEY = 'frog_recent_transfers_v1';

function loadRecentHistory(): CompletedTransfer[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    return raw ? (JSON.parse(raw) as CompletedTransfer[]) : [];
  } catch {
    return [];
  }
}

function saveRecentHistory(item: CompletedTransfer) {
  try {
    const list = [item, ...loadRecentHistory().filter((i) => i.code !== item.code)].slice(0, 6);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

function FileTypeIcon({ mime, name }: { mime: string; name: string }) {
  const cat = getFileCategory(mime, name);
  if (cat === 'image') return <ImageIcon className="h-4 w-4 text-emerald-600" />;
  if (cat === 'video') return <Film className="h-4 w-4 text-emerald-600" />;
  if (cat === 'audio') return <Music className="h-4 w-4 text-emerald-600" />;
  return <FileIcon className="h-4 w-4 text-emerald-600" />;
}

export function HomePage({ config, user, onNavigate, onOpenAuth, onNotify }: Props) {
  const [mode, setMode] = useState<'send' | 'receive'>('send');
  const [receiveCode, setReceiveCode] = useState('');
  const [selected, setSelected] = useState<SelectedFileState[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  // Transfer options (aligned with mockup controls)
  const [expireHours, setExpireHours] = useState<number>(168); // 默认 7 天
  const [generateCode, setGenerateCode] = useState(true);
  const [burnAfterRead, setBurnAfterRead] = useState(false);
  const [showExtraOptions, setShowExtraOptions] = useState(false);
  const [title, setTitle] = useState('');
  const [password, setPassword] = useState('');
  const [uploadPasscode, setUploadPasscode] = useState('');

  // Active upload state
  const [uploading, setUploading] = useState(false);
  const [speedBytesPerSec, setSpeedBytesPerSec] = useState(0);
  const [completed, setCompleted] = useState<CompletedTransfer | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [recentHistory, setRecentHistory] = useState<CompletedTransfer[]>(() => loadRecentHistory());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const isAdmin = user?.role === 'admin';
  const uploadBlockedReason = (() => {
    if (!config) return null;
    if (config.storageFull) return '站点总存储已触发免费额度熔断上限，暂时停止上传';
    if (config.uploadMode === 'closed') return '站长已暂时关闭全站上传功能（已有分享仍可正常取件下载）';
    if (config.uploadMode === 'admin_only' && !isAdmin)
      return '当前站长已设为「仅管理员可上传」模式，访客可直接输入取件码提取文件';
    return null;
  })();

  const needsPasscode = config?.uploadMode === 'passcode_required' && !isAdmin;
  const maxDays = config?.guestMaxExpireDays ?? 7;

  // Clamp default expireHours to guestMaxExpireDays if not logged in
  useEffect(() => {
    if (!user && expireHours > maxDays * 24) {
      setExpireHours(maxDays * 24);
    }
  }, [user, maxDays, expireHours]);

  // Global window drag & drop overlay
  useEffect(() => {
    let dragCounter = 0;
    const onDragEnter = (e: DragEvent) => {
      e.preventDefault();
      dragCounter++;
      if (e.dataTransfer?.types.includes('Files')) setIsDragging(true);
    };
    const onDragLeave = (e: DragEvent) => {
      e.preventDefault();
      dragCounter--;
      if (dragCounter <= 0) {
        dragCounter = 0;
        setIsDragging(false);
      }
    };
    const onDragOver = (e: DragEvent) => e.preventDefault();
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragCounter = 0;
      setIsDragging(false);
      if (e.dataTransfer?.files?.length) {
        setMode('send');
        addFiles(Array.from(e.dataTransfer.files));
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [config]);

  useEffect(() => {
    if (!completed) {
      setQrDataUrl(null);
      return;
    }
    const shareUrl = `${window.location.origin}/s/${completed.code}`;
    QRCode.toDataURL(shareUrl, { width: 168, margin: 1, color: { dark: '#064e3b', light: '#ffffff' } })
      .then(setQrDataUrl)
      .catch(() => {});
  }, [completed]);

  const addFiles = (newFiles: File[]) => {
    if (uploading) return;
    setCompleted(null);
    const maxBytes = config?.maxFileBytes ?? 100 * 1024 * 1024;
    const accepted: SelectedFileState[] = [];

    for (const f of newFiles) {
      if (f.size === 0) {
        onNotify(`跳过空文件：${f.name}`, 'error');
        continue;
      }
      if (f.size > maxBytes) {
        onNotify(`${f.name} 超过当前单文件上限 (${formatBytes(maxBytes, 0)})`, 'error');
        continue;
      }
      accepted.push({
        id: `${f.name}-${f.size}-${Math.random().toString(36).slice(2)}`,
        file: f,
        progress: 0,
        status: 'queued',
      });
    }

    if (accepted.length > 0) {
      setSelected((prev) => [...prev, ...accepted].slice(0, 50));
    }
  };

  const handleStartUpload = async () => {
    if (selected.length === 0 || uploading) return;
    if (uploadBlockedReason) {
      onNotify(uploadBlockedReason, 'error');
      return;
    }
    if (needsPasscode && !uploadPasscode.trim()) {
      onNotify('请输入站长设定的上传口令', 'error');
      return;
    }

    setUploading(true);
    setSpeedBytesPerSec(0);
    const controller = new AbortController();
    abortRef.current = controller;

    const uploadedFileIds: string[] = [];
    const totalBytesAll = selected.reduce((s, item) => s + item.file.size, 0);
    const loadedMap = new Map<string, number>();
    const startTime = Date.now();

    try {
      for (const item of selected) {
        setSelected((prev) =>
          prev.map((x) => (x.id === item.id ? { ...x, status: 'uploading', error: undefined } : x))
        );

        const res: { file: FileItemDTO; instant: boolean } = await uploadSingleOrMultipartFile(
          item.file,
          {
            scope: 'temp_transfer',
            uploadPasscode: uploadPasscode.trim() || undefined,
            signal: controller.signal,
            onProgress: (loaded, total, instant) => {
              loadedMap.set(item.id, loaded);
              const totalLoaded = Array.from(loadedMap.values()).reduce((a, b) => a + b, 0);
              const elapsedSec = Math.max(0.25, (Date.now() - startTime) / 1000);
              setSpeedBytesPerSec(totalLoaded / elapsedSec);
              const pct = Math.min(100, Math.round((loaded / Math.max(1, total)) * 100));
              setSelected((prev) =>
                prev.map((x) => (x.id === item.id ? { ...x, progress: pct, instant } : x))
              );
            },
          }
        );

        uploadedFileIds.push(res.file.id);
        setSelected((prev) =>
          prev.map((x) =>
            x.id === item.id ? { ...x, progress: 100, status: 'done', instant: res.instant } : x
          )
        );
      }

      const transferRes = await apiRequest<{
        transfer: {
          code: string;
          title: string;
          totalSizeBytes: number;
          expiresAt: number | null;
          hasPassword: boolean;
          createdAt: number;
        };
      }>('/api/transfers', {
        method: 'POST',
        body: JSON.stringify({
          fileIds: uploadedFileIds,
          title: title.trim() || selected[0].file.name,
          password: password.trim() || undefined,
          expireHours: expireHours === -1 ? null : expireHours,
          maxDownloads: burnAfterRead ? 1 : null,
        }),
      });

      const doneItem: CompletedTransfer = {
        code: transferRes.transfer.code,
        title: transferRes.transfer.title,
        totalSizeBytes: transferRes.transfer.totalSizeBytes || totalBytesAll,
        fileCount: uploadedFileIds.length,
        firstFileId: uploadedFileIds[0],
        firstFileName: selected[0]?.file.name,
        expiresAt: transferRes.transfer.expiresAt,
        hasPassword: transferRes.transfer.hasPassword,
        createdAt: transferRes.transfer.createdAt,
      };
      setCompleted(doneItem);
      saveRecentHistory(doneItem);
      setRecentHistory(loadRecentHistory());
      onNotify('传输完成！已生成直链地址与 6 位取件码', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '上传失败';
      onNotify(msg, 'error');
      setSelected((prev) =>
        prev.map((x) => (x.status === 'uploading' ? { ...x, status: 'error', error: msg } : x))
      );
    } finally {
      setUploading(false);
      abortRef.current = null;
    }
  };

  const handleCopy = async (text: string, key: string, msg = '已复制到剪贴板') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onNotify(msg, 'success');
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      onNotify('复制失败，请手动复制', 'error');
    }
  };

  const overallProgress =
    selected.length === 0
      ? 0
      : Math.round(selected.reduce((sum, item) => sum + item.progress, 0) / selected.length);

  const shareUrl = completed ? `${window.location.origin}/s/${completed.code}` : '';
  const directUrl =
    completed && completed.fileCount === 1 && !completed.hasPassword
      ? `${window.location.origin}/d/${completed.code}${
          completed.firstFileName ? `/${encodeURIComponent(completed.firstFileName)}` : ''
        }`
      : '';

  const channelLabel = (() => {
    if (!config) return '边缘满速双通道';
    if (config.uploadMode === 'closed') return '上传已暂停';
    if (config.uploadMode === 'admin_only') return '仅管理员上传模式';
    if (config.uploadMode === 'passcode_required') return '口令免登通道';
    return '边缘满速双通道';
  })();

  const channelDotClass =
    config?.uploadMode === 'closed'
      ? 'bg-rose-500'
      : config?.uploadMode === 'admin_only' || config?.uploadMode === 'passcode_required'
        ? 'bg-amber-500'
        : 'bg-emerald-500';

  return (
    <div className="relative mx-auto flex w-full max-w-4xl flex-col items-center px-4 pb-16 pt-10 sm:pt-14">
      {/* Full-window drag overlay */}
      {isDragging && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-emerald-950/35 backdrop-blur-sm">
          <div className="rounded-3xl border-2 border-dashed border-emerald-400 bg-white/95 px-12 py-10 text-center shadow-2xl">
            <img
              src={frogLogo}
              alt="青蛙快传"
              className="frog-float mx-auto h-24 w-24 object-contain drop-shadow-[0_10px_20px_rgba(34,197,94,0.28)]"
            />
            <p className="mt-3 text-lg font-bold text-slate-900">松开鼠标，交给青蛙一跃传出！</p>
            <p className="mt-1 text-xs text-slate-500">支持 4K 视频、无损音频、图片与压缩包直传</p>
          </div>
        </div>
      )}

      {/* Centered Hero Heading with Leaping Frog Mascot */}
      <div className="flex flex-col items-center gap-3 text-center sm:flex-row sm:items-center sm:gap-5 sm:text-left">
        <img
          src={frogLogo}
          alt="青蛙快传吉祥物"
          className="frog-float h-20 w-20 shrink-0 object-contain drop-shadow-[0_12px_24px_rgba(34,197,94,0.22)] sm:h-24 sm:w-24"
        />
        <div>
          <h1 className="text-4xl font-extrabold tracking-tight text-slate-900 sm:text-[46px] sm:leading-[1.15]">
            大文件传输，
            <span className="bg-gradient-to-r from-[#10b981] via-[#22c55e] to-[#65a30d] bg-clip-text text-transparent">
              一跃即达
            </span>
          </h1>
          <p className="mt-2.5 text-xs text-slate-500 sm:text-[13px]">
            免登录直接用 · Cloudflare 全球边缘极速传输 · 4K/无损音视频在线即览
          </p>
        </div>
      </div>

      {/* Main Centered Floating Transfer Card */}
      <div className="frog-card-shadow mt-8 w-full max-w-[660px] rounded-[28px] border border-slate-200/70 bg-white p-5 sm:p-7">
        {/* Card Header: Segmented Pill Tabs + Channel Status */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-full bg-slate-100/90 p-1">
            <button
              type="button"
              onClick={() => setMode('send')}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                mode === 'send'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <ArrowUpFromLine className={`h-3.5 w-3.5 ${mode === 'send' ? 'text-emerald-600' : ''}`} />
              我要发送
            </button>
            <button
              type="button"
              onClick={() => setMode('receive')}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                mode === 'receive'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <ArrowDownToLine className={`h-3.5 w-3.5 ${mode === 'receive' ? 'text-emerald-600' : ''}`} />
              我要提取
            </button>
          </div>

          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
            <span className={`h-1.5 w-1.5 rounded-full ${channelDotClass}`} />
            {channelLabel}
          </span>
        </div>

        {/* Card Body */}
        <div className="mt-5">
          {mode === 'receive' ? (
            /* Receive / Pickup Tab */
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cleaned = receiveCode.replace(/\s+/g, '');
                if (cleaned.length < 4) {
                  onNotify('请输入完整的 6 位取件码', 'error');
                  return;
                }
                onNavigate(`/s/${cleaned}`);
              }}
              className="rounded-2xl border border-dashed border-slate-200 bg-[#fbfdfc] px-6 py-12 text-center"
            >
              <p className="text-base font-bold text-slate-900">输入 6 位取件码，不限速直接提取</p>
              <p className="mt-1 text-xs text-slate-400">
                支持在线预览 4K 视频、无损音频与图片，并提供直链下载地址
              </p>
              <div className="mx-auto mt-6 max-w-sm">
                <input
                  type="text"
                  value={receiveCode}
                  onChange={(e) =>
                    setReceiveCode(e.target.value.replace(/[^0-9a-zA-Z]/g, '').slice(0, 10))
                  }
                  placeholder="例如：353039"
                  autoFocus
                  className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-center font-mono text-2xl font-extrabold tracking-[0.35em] text-slate-900 shadow-xs outline-none transition focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/15"
                />
                <button
                  type="submit"
                  className="frog-cta-btn mt-4 flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-sm font-bold text-[#052e16] transition"
                >
                  立即提取文件
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </form>
          ) : completed ? (
            /* Completed Transfer Result View */
            <div className="rounded-2xl border border-emerald-200/70 bg-emerald-50/30 p-6">
              <div className="flex flex-col items-center gap-6 sm:flex-row sm:items-start">
                <div className="flex-1 text-center sm:text-left">
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">
                    <Check className="h-3.5 w-3.5" />
                    传输成功 · 一跃即达
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    共 {completed.fileCount} 个文件 · {formatBytes(completed.totalSizeBytes)}
                  </p>

                  {/* 6-digit pickup code */}
                  <div className="mt-4 flex items-center justify-between rounded-2xl border border-emerald-200 bg-white px-4 py-3">
                    <div>
                      <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        6 位取件码
                      </span>
                      <span className="font-mono text-2xl font-extrabold tracking-[0.22em] text-slate-900">
                        {completed.code.slice(0, 3)} {completed.code.slice(3)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy(completed.code, 'code', '已复制 6 位取件码')}
                      className="inline-flex items-center gap-1 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                    >
                      {copiedKey === 'code' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      复制取件码
                    </button>
                  </div>

                  {/* Direct Link (when single unpassworded file) */}
                  {directUrl && (
                    <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 py-2">
                      <span className="shrink-0 rounded-md bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                        直链
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-xs text-emerald-950">
                        {directUrl}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(directUrl, 'direct', '已复制文件直链地址')}
                        className="shrink-0 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                      >
                        {copiedKey === 'direct' ? '已复制' : '复制直链'}
                      </button>
                    </div>
                  )}

                  {/* Share Page Link */}
                  <div className="mt-2 flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                    <Link2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-600">
                      {shareUrl}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy(shareUrl, 'url', '已复制取件页面链接')}
                      className="shrink-0 rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800"
                    >
                      {copiedKey === 'url' ? '已复制' : '复制分享页'}
                    </button>
                  </div>
                </div>

                {/* QR Code */}
                {qrDataUrl && (
                  <div className="flex shrink-0 flex-col items-center rounded-2xl border border-slate-200/80 bg-white p-3">
                    <img src={qrDataUrl} alt="扫码取件" className="h-32 w-32 rounded-lg" />
                    <span className="mt-1.5 text-[10px] text-slate-400">手机扫码直接下载</span>
                  </div>
                )}
              </div>

              <div className="mt-5 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => onNavigate(`/s/${completed.code}`)}
                  className="rounded-xl border border-slate-200 bg-white py-2.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  打开取件页查看直链
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCompleted(null);
                    setSelected([]);
                    setTitle('');
                    setPassword('');
                  }}
                  className="frog-cta-btn inline-flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-bold text-[#052e16]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  继续传输新文件
                </button>
              </div>
            </div>
          ) : (
            /* Send Files View (Exact Match to Mockup!) */
            <div>
              {uploadBlockedReason && (
                <div className="mb-4 flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50/90 p-3.5 text-xs text-amber-800">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div>
                    <p className="font-semibold">当前暂不可上传</p>
                    <p className="mt-0.5 leading-relaxed">{uploadBlockedReason}</p>
                    {!user && config?.uploadMode === 'admin_only' && (
                      <button
                        type="button"
                        onClick={onOpenAuth}
                        className="mt-1 font-semibold text-emerald-700 underline"
                      >
                        管理员登录
                      </button>
                    )}
                  </div>
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    addFiles(Array.from(e.target.files));
                    e.target.value = '';
                  }
                }}
              />

              {/* Dashed Dropzone Box with Glowing Green Plus Squircle */}
              <button
                type="button"
                disabled={Boolean(uploadBlockedReason) || uploading}
                onClick={() => fileInputRef.current?.click()}
                className="group flex w-full flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200/95 bg-[#fbfdfc] px-6 py-9 text-center transition hover:border-emerald-400 hover:bg-emerald-50/30 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <div className="frog-plus-glow flex h-14 w-14 items-center justify-center rounded-2xl text-[#052e16] transition duration-200 group-hover:scale-105">
                  <Plus className="h-7 w-7 stroke-[2.6]" />
                </div>
                <p className="mt-4 text-[15px] font-bold text-slate-900">
                  点击选择 或 将文件/文件夹拖拽至此
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  当前单文件上限{' '}
                  <span className="font-semibold text-slate-600">
                    {formatBytes(config?.maxFileBytes ?? 100 * 1024 * 1024, 0)}
                  </span>{' '}
                  · 自动识别 4K 原画与高解析音频在线预览
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  {['4K 视频 / MOV', 'RAW / PSD / AI', 'FLAC / WAV', 'ZIP / 文件夹直传'].map(
                    (tag) => (
                      <span
                        key={tag}
                        className="rounded-md bg-slate-100/90 px-2.5 py-1 text-[11px] font-medium text-slate-500"
                      >
                        {tag}
                      </span>
                    )
                  )}
                </div>
              </button>

              {/* Queued / Uploading Files List (Mockup File Row Card Style) */}
              {selected.length > 0 && (
                <div className="mt-4 max-h-52 space-y-2.5 overflow-y-auto pr-0.5">
                  {selected.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-2xl border border-slate-100 bg-white px-4 py-3 shadow-[0_2px_10px_rgba(15,23,42,0.03)]"
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50">
                          <FileTypeIcon mime={item.file.type} name={item.file.name} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <p className="truncate text-sm font-semibold text-slate-800">
                              {item.file.name}
                            </p>
                            {item.status === 'queued' && (
                              <span className="shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                                就绪
                              </span>
                            )}
                            {item.instant && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                                <Zap className="h-2.5 w-2.5" /> 秒传
                              </span>
                            )}
                            {item.status === 'uploading' && (
                              <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-800">
                                {item.progress}%
                              </span>
                            )}
                            {item.status === 'done' && !item.instant && (
                              <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                                已上传
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-400">
                            {formatBytes(item.file.size)} · 支持直链下载 · 免服务器转码秒开
                            {item.status === 'error' && (
                              <span className="ml-2 text-rose-500">{item.error}</span>
                            )}
                          </p>
                        </div>
                        {!uploading && (
                          <button
                            type="button"
                            onClick={() =>
                              setSelected((prev) => prev.filter((x) => x.id !== item.id))
                            }
                            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                            aria-label="移除文件"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                      {(item.status === 'uploading' || item.status === 'done') && (
                        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
                          <div
                            className="h-full rounded-full bg-[#00c453] transition-all duration-200"
                            style={{ width: `${item.progress}%` }}
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Upload Passcode Input when passcode_required */}
              {needsPasscode && (
                <div className="mt-3.5 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2">
                  <KeyRound className="h-4 w-4 shrink-0 text-amber-600" />
                  <input
                    type="password"
                    value={uploadPasscode}
                    onChange={(e) => setUploadPasscode(e.target.value)}
                    placeholder="当前站长已开启口令保护，请输入上传口令"
                    className="flex-1 bg-transparent text-xs text-slate-800 placeholder:text-amber-700/70 outline-none"
                  />
                </div>
              )}

              {/* Compact Horizontal Options Row (Exact Match to Mockup!) */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-y-2 text-xs text-slate-600">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                  {/* Expiry Select */}
                  <label className="relative inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
                    <Clock className="h-3.5 w-3.5 text-slate-400" />
                    <select
                      value={expireHours}
                      onChange={(e) => setExpireHours(Number(e.target.value))}
                      className="cursor-pointer appearance-none bg-transparent pr-4 font-medium text-slate-700 outline-none"
                    >
                      <option value={24}>有效期 24小时</option>
                      {maxDays >= 3 && <option value={72}>有效期 3天</option>}
                      {maxDays >= 7 && <option value={168}>有效期 7天</option>}
                      {user && <option value={-1}>永久有效</option>}
                    </select>
                    <ChevronDown className="pointer-events-none -ml-3.5 h-3.5 w-3.5 text-slate-400" />
                  </label>

                  {/* Generate 6-digit code */}
                  <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
                    <input
                      type="checkbox"
                      checked={generateCode}
                      onChange={(e) => setGenerateCode(e.target.checked)}
                      className="h-3.5 w-3.5 rounded accent-[#00c052]"
                    />
                    <span className="font-medium text-slate-700">生成6位取件码</span>
                  </label>

                  {/* Burn after first download */}
                  <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
                    <input
                      type="checkbox"
                      checked={burnAfterRead}
                      onChange={(e) => setBurnAfterRead(e.target.checked)}
                      className="h-3.5 w-3.5 rounded accent-[#00c052]"
                    />
                    <span className="text-slate-600">阅后即焚 (首下自毁)</span>
                  </label>
                </div>

                <button
                  type="button"
                  onClick={() => setShowExtraOptions((v) => !v)}
                  className="text-[11px] font-medium text-slate-400 transition hover:text-emerald-600"
                >
                  {showExtraOptions ? '收起密码/留言' : '+ 提取密码 / 留言'}
                </button>
              </div>

              {showExtraOptions && (
                <div className="mt-3 grid grid-cols-1 gap-2 rounded-xl bg-slate-50 p-3 sm:grid-cols-2">
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="传输标题或留言（可选）"
                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-emerald-500"
                  />
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="设置提取密码（可选）"
                      className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-8 pr-3 text-xs outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              )}

              {/* Full-Width High-Contrast Vibrant Green CTA Button (Exact Match!) */}
              {uploading ? (
                <div className="mt-4 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-2 font-bold text-emerald-700">
                      <img src={frogLogo} alt="" className="frog-float h-6 w-6 object-contain" />
                      青蛙全速搬运中... {overallProgress}%
                    </span>
                    <span className="font-mono text-slate-500">
                      {formatBytes(speedBytesPerSec)}/s
                    </span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded-full bg-emerald-100">
                    <div
                      className="h-full rounded-full bg-[#00c453] transition-all"
                      style={{ width: `${overallProgress}%` }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="w-full rounded-xl border border-rose-200 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50"
                  >
                    取消本次传输
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={selected.length === 0 || Boolean(uploadBlockedReason)}
                  onClick={handleStartUpload}
                  className="frog-cta-btn mt-4 flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-sm font-bold text-[#052e16] transition disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none"
                >
                  <Zap className="h-4 w-4 stroke-[2.4]" />
                  开始传输 (青蛙一跃 · 生成链接与短码)
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 4 Bottom Feature Pills (Exact Match to Mockup!) */}
      <div className="mt-7 flex flex-wrap items-center justify-center gap-2.5 sm:gap-3">
        {[
          { icon: Gauge, label: '千兆无限制满速' },
          { icon: PlayCircle, label: '4K/无损在线秒播' },
          { icon: Lock, label: '直链与防绕过校验' },
          { icon: ShieldCheck, label: '过期物理彻底抹除' },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.label}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/75 bg-white/85 px-3.5 py-2 text-xs font-medium text-slate-600 shadow-[0_2px_8px_rgba(0,0,0,0.02)] backdrop-blur-sm"
            >
              <Icon className="h-3.5 w-3.5 text-emerald-600" />
              {item.label}
            </div>
          );
        })}
      </div>

      {/* Subtle Local History Strip (only visible when user has sent files on this browser) */}
      {recentHistory.length > 0 && (
        <div className="mt-8 w-full max-w-[660px] rounded-2xl border border-slate-200/60 bg-white/70 px-4 py-3 backdrop-blur-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-500">本机最近发送</span>
            <button
              type="button"
              onClick={() => {
                localStorage.removeItem(HISTORY_KEY);
                setRecentHistory([]);
              }}
              className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-rose-500"
            >
              <Trash2 className="h-3 w-3" />
              清空
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {recentHistory.slice(0, 4).map((item) => (
              <button
                key={item.code}
                type="button"
                onClick={() => onNavigate(`/s/${item.code}`)}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-100 bg-white px-3 py-1.5 text-xs transition hover:border-emerald-300 hover:bg-emerald-50/40"
              >
                <span className="max-w-[140px] truncate font-medium text-slate-700">
                  {item.title}
                </span>
                <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] font-bold text-emerald-700">
                  {item.code}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
