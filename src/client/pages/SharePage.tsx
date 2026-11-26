import { useEffect, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  File as FileIcon,
  Film,
  FolderPlus,
  Image as ImageIcon,
  Link2,
  Loader2,
  Lock,
  Music,
  Share2,
} from 'lucide-react';
import {
  formatBytes,
  formatRelativeExpiry,
  getFileCategory,
  type FileItemDTO,
  type TransferSummaryDTO,
  type UserProfile,
} from '../../shared/types';
import { apiRequest, downloadFilesAsZip } from '../lib/api';
import { FilePreviewModal } from '../components/FilePreviewModal';

interface Props {
  code: string;
  user: UserProfile | null;
  onNavigate: (path: string) => void;
  onOpenAuth: () => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function SharePage({ code, user, onNavigate, onOpenAuth, onNotify }: Props) {
  const [transfer, setTransfer] = useState<TransferSummaryDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [unlockToken, setUnlockToken] = useState<string | undefined>(undefined);
  const [unlocking, setUnlocking] = useState(false);
  const [previewFile, setPreviewFile] = useState<FileItemDTO | null>(null);
  const [zipping, setZipping] = useState<string | null>(null);
  const [savingDrive, setSavingDrive] = useState(false);
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const buildDirectUrl = (file: FileItemDTO, isSingleFile: boolean) => {
    const origin = window.location.origin;
    const base = isSingleFile
      ? `${origin}/d/${code}/${encodeURIComponent(file.name)}`
      : `${origin}/d/${code}/${file.id}/${encodeURIComponent(file.name)}`;
    if (transfer?.hasPassword && unlockToken) {
      return `${base}?token=${encodeURIComponent(unlockToken)}`;
    }
    return base;
  };

  const handleCopyText = async (text: string, key: string, toastMsg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      onNotify(toastMsg, 'success');
      setTimeout(() => setCopiedId((curr) => (curr === key ? null : curr)), 2000);
    } catch {
      onNotify('复制失败，请手动复制', 'error');
    }
  };

  const loadTransfer = async (token?: string) => {
    setLoading(true);
    setError(null);
    try {
      const headers: Record<string, string> = {};
      if (token) headers['x-unlock-token'] = token;
      const res = await apiRequest<{ transfer: TransferSummaryDTO }>(`/api/transfers/${code}`, {
        headers,
      });
      setTransfer(res.transfer);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
      setTransfer(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTransfer(unlockToken);
  }, [code, unlockToken]);

  // Fetch thumbnail URLs for images
  useEffect(() => {
    if (!transfer || transfer.locked) return;
    const imageFiles = transfer.files.filter((f) => f.hasThumb);
    if (imageFiles.length === 0) return;

    imageFiles.forEach((f) => {
      const params = new URLSearchParams({ mode: 'preview', code: transfer.code });
      if (unlockToken) params.set('unlockToken', unlockToken);
      apiRequest<{ thumbUrl: string | null }>(`/api/files/${f.id}/url?${params.toString()}`)
        .then((res) => {
          if (res.thumbUrl) {
            setThumbUrls((prev) => ({ ...prev, [f.id]: res.thumbUrl! }));
          }
        })
        .catch(() => {});
    });
  }, [transfer, unlockToken]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) return;
    setUnlocking(true);
    try {
      const res = await apiRequest<{ unlockToken: string }>(`/api/transfers/${code}/unlock`, {
        method: 'POST',
        body: JSON.stringify({ password: password.trim() }),
      });
      setUnlockToken(res.unlockToken);
      onNotify('密码验证通过', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '密码错误', 'error');
    } finally {
      setUnlocking(false);
    }
  };

  const getDownloadUrl = async (fileId: string) => {
    const params = new URLSearchParams({ mode: 'download', code });
    if (unlockToken) params.set('unlockToken', unlockToken);
    const res = await apiRequest<{ url: string }>(`/api/files/${fileId}/url?${params.toString()}`);
    return res.url;
  };

  const handleDownloadOne = async (file: { id: string; name: string }) => {
    try {
      const url = await getDownloadUrl(file.id);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '获取下载链接失败', 'error');
    }
  };

  const handleDownloadAllZip = async () => {
    if (!transfer || transfer.files.length === 0) return;
    if (transfer.files.length === 1) {
      return handleDownloadOne(transfer.files[0]);
    }
    setZipping(`正在打包 0/${transfer.files.length}`);
    try {
      await downloadFilesAsZip(
        `${transfer.title || `FrogTransfer-${transfer.code}`}.zip`,
        transfer.files.map((f) => ({
          name: f.name,
          fetchUrl: () => getDownloadUrl(f.id),
        })),
        (done, total) => setZipping(`正在打包 ${done}/${total}`)
      );
      onNotify('打包下载完成！', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '打包失败', 'error');
    } finally {
      setZipping(null);
    }
  };

  const handleSaveToDrive = async () => {
    if (!user) {
      onOpenAuth();
      return;
    }
    setSavingDrive(true);
    try {
      const headers: Record<string, string> = {};
      if (unlockToken) headers['x-unlock-token'] = unlockToken;
      const res = await apiRequest<{ savedCount: number }>(`/api/transfers/${code}/save-to-drive`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      onNotify(`已秒速转存 ${res.savedCount} 个文件到你的 10GB 云盘！`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '转存失败', 'error');
    } finally {
      setSavingDrive(false);
    }
  };

  const copyLink = async () => {
    await navigator.clipboard.writeText(window.location.href).catch(() => {});
    onNotify('已复制分享链接', 'success');
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-emerald-600" />
      </div>
    );
  }

  if (error || !transfer) {
    return (
      <div className="mx-auto max-w-md px-4 py-20 text-center">
        <div className="rounded-3xl border border-slate-200 bg-white p-8 shadow-sm">
          <p className="text-lg font-bold text-slate-900">无法提取文件</p>
          <p className="mt-2 text-sm text-slate-500">{error || '该分享不存在或已失效'}</p>
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            <ArrowLeft className="h-4 w-4" />
            返回首页
          </button>
        </div>
      </div>
    );
  }

  if (transfer.locked) {
    return (
      <div className="mx-auto max-w-md px-4 py-16">
        <form
          onSubmit={handleUnlock}
          className="rounded-3xl border border-emerald-900/10 bg-white p-8 text-center shadow-xl"
        >
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
            <Lock className="h-7 w-7" />
          </div>
          <h2 className="mt-4 text-lg font-bold text-slate-900">{transfer.title || '加密分享'}</h2>
          <p className="mt-1 text-xs text-slate-500">
            取件码 <span className="font-mono font-bold text-slate-700">{transfer.code}</span> 需要提取密码
          </p>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="请输入提取密码"
            autoFocus
            className="mt-5 w-full rounded-xl border border-slate-200 px-4 py-3 text-center text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
          />
          <button
            type="submit"
            disabled={unlocking}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
          >
            {unlocking && <Loader2 className="h-4 w-4 animate-spin" />}
            解锁查看文件
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <button
        type="button"
        onClick={() => onNavigate('/')}
        className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-emerald-700"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        返回首页
      </button>

      {/* Header Card */}
      <div className="rounded-3xl border border-slate-200/80 bg-white p-6 shadow-sm">
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="rounded-lg bg-emerald-100 px-2.5 py-1 font-mono text-xs font-bold text-emerald-800">
                取件码 {transfer.code}
              </span>
              <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                <Clock className="h-3.5 w-3.5" />
                {formatRelativeExpiry(transfer.expiresAt)}
              </span>
            </div>
            <h1 className="mt-2 text-xl font-bold text-slate-900">{transfer.title || '文件分享'}</h1>
            <p className="mt-1 text-xs text-slate-500">
              共 {transfer.files.length} 个文件 · 总计 {formatBytes(transfer.totalSizeBytes)} · 已下载{' '}
              {transfer.downloadCount} 次
              {transfer.maxDownloads ? ` / 上限 ${transfer.maxDownloads} 次` : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={copyLink}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Share2 className="h-4 w-4" />
              复制分享页
            </button>
            <button
              type="button"
              disabled={savingDrive}
              onClick={handleSaveToDrive}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60"
            >
              {savingDrive ? <Loader2 className="h-4 w-4 animate-spin" /> : <FolderPlus className="h-4 w-4" />}
              转存到我的 10GB 云盘
            </button>
            <button
              type="button"
              disabled={Boolean(zipping)}
              onClick={handleDownloadAllZip}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm shadow-emerald-600/20 hover:bg-emerald-700 disabled:opacity-60"
            >
              {zipping ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              {zipping || (transfer.files.length > 1 ? '全部打包下载 (ZIP)' : '不限速下载')}
            </button>
          </div>
        </div>

        {/* Direct Download Link Bar (Single-file shortcut) */}
        {transfer.files.length === 1 && (() => {
          const singleFile = transfer.files[0];
          const directUrl = buildDirectUrl(singleFile, true);
          return (
            <div className="mt-4 flex flex-col gap-2 rounded-2xl border border-emerald-200/80 bg-emerald-50/50 p-3 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white">
                  <Link2 className="h-3 w-3" />
                  直链地址
                </span>
                <input
                  type="text"
                  readOnly
                  value={directUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  className="min-w-0 flex-1 truncate bg-transparent font-mono text-xs text-emerald-950 outline-none"
                />
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleCopyText(directUrl, 'main-direct', '已复制文件直链下载地址！')}
                  className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700"
                >
                  {copiedId === 'main-direct' ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      已复制直链
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      复制直链
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleCopyText(
                      `curl -L -o "${singleFile.name}" "${directUrl}"`,
                      'main-curl',
                      '已复制 curl 下载命令！'
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 font-mono text-[11px] font-semibold text-emerald-800 transition hover:bg-emerald-100"
                  title="复制 curl 终端下载命令"
                >
                  {copiedId === 'main-curl' ? '已复制' : 'curl'}
                </button>
              </div>
            </div>
          );
        })()}
      </div>

      {/* File Grid / List */}
      <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {transfer.files.map((file) => {
          const cat = getFileCategory(file.mimeType, file.name);
          const thumb = thumbUrls[file.id];
          const directUrl = buildDirectUrl(file, transfer.files.length === 1);
          const copyKey = `file-${file.id}`;
          return (
            <div
              key={file.id}
              className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white transition hover:border-emerald-300 hover:shadow-md"
            >
              <button
                type="button"
                onClick={() => setPreviewFile(file)}
                className="relative flex h-36 w-full items-center justify-center bg-slate-50 transition group-hover:bg-emerald-50/40"
              >
                {thumb ? (
                  <img src={thumb} alt={file.name} className="h-full w-full object-cover" />
                ) : cat === 'image' ? (
                  <ImageIcon className="h-10 w-10 text-emerald-500" />
                ) : cat === 'video' ? (
                  <Film className="h-10 w-10 text-teal-600" />
                ) : cat === 'audio' ? (
                  <Music className="h-10 w-10 text-cyan-600" />
                ) : cat === 'archive' ? (
                  <Archive className="h-10 w-10 text-amber-500" />
                ) : (
                  <FileIcon className="h-10 w-10 text-slate-400" />
                )}
                <span className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-lg bg-slate-900/70 px-2 py-1 text-[11px] font-medium text-white opacity-0 transition group-hover:opacity-100">
                  <Eye className="h-3 w-3" />
                  预览
                </span>
              </button>

              <div className="flex flex-1 flex-col justify-between gap-2.5 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-800" title={file.name}>
                      {file.name}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-400">{formatBytes(file.sizeBytes)}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyText(directUrl, copyKey, `已复制 ${file.name} 的直链地址`)}
                      className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-white px-2.5 py-2 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-50"
                      title="复制直链下载地址"
                    >
                      {copiedId === copyKey ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Link2 className="h-3.5 w-3.5" />
                      )}
                      {copiedId === copyKey ? '已复制' : '直链'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadOne(file)}
                      className="rounded-xl bg-emerald-50 p-2 text-emerald-700 transition hover:bg-emerald-600 hover:text-white"
                      title="不限速下载"
                    >
                      <Download className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <FilePreviewModal
        file={previewFile}
        transferCode={transfer.code}
        unlockToken={unlockToken}
        onClose={() => setPreviewFile(null)}
        onDownload={handleDownloadOne}
      />
    </div>
  );
}
