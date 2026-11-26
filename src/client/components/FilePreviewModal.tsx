import { useEffect, useState } from 'react';
import { Download, FileText, Loader2, Music, X } from 'lucide-react';
import { formatBytes, getFileCategory, isDangerousInlineFile } from '../../shared/types';
import { apiRequest } from '../lib/api';

interface PreviewTarget {
  id: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
}

interface Props {
  file: PreviewTarget | null;
  transferCode?: string;
  unlockToken?: string;
  onClose: () => void;
  onDownload: (file: PreviewTarget) => void;
}

export function FilePreviewModal({ file, transferCode, unlockToken, onClose, onDownload }: Props) {
  const [url, setUrl] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setUrl(null);
    setTextContent(null);

    const params = new URLSearchParams({ mode: 'preview' });
    if (transferCode) params.set('code', transferCode);
    if (unlockToken) params.set('unlockToken', unlockToken);

    const category = getFileCategory(file.mimeType, file.name);

    apiRequest<{ url: string }>(`/api/files/${file.id}/url?${params.toString()}`)
      .then(async (res) => {
        if (cancelled) return;
        setUrl(res.url);
        if (category === 'text' && file.sizeBytes <= 512 * 1024) {
          const textResp = await fetch(res.url);
          const txt = await textResp.text();
          if (!cancelled) setTextContent(txt);
        }
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [file, transferCode, unlockToken]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (file) window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [file, onClose]);

  if (!file) return null;

  const category = getFileCategory(file.mimeType, file.name);
  const blockedInline = isDangerousInlineFile(file.mimeType, file.name);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-slate-950/88 backdrop-blur-md"
      onClick={onClose}
    >
      {/* Top Bar */}
      <div
        className="flex items-center justify-between border-b border-white/10 px-5 py-3.5 text-white"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 pr-4">
          <p className="truncate text-sm font-medium">{file.name}</p>
          <p className="text-xs text-slate-400">
            {formatBytes(file.sizeBytes)} · {file.mimeType || '未知格式'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onDownload(file)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-emerald-500"
          >
            <Download className="h-4 w-4" />
            不限速下载
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-300 transition hover:bg-white/10 hover:text-white"
            aria-label="关闭预览"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Main Preview Body */}
      <div
        className="flex flex-1 items-center justify-center overflow-auto p-4 md:p-8"
        onClick={(e) => e.stopPropagation()}
      >
        {loading && (
          <div className="flex flex-col items-center gap-3 text-slate-300">
            <Loader2 className="h-8 w-8 animate-spin text-emerald-400" />
            <span className="text-sm">正在加载边缘节点流...</span>
          </div>
        )}

        {!loading && error && (
          <div className="rounded-2xl border border-rose-500/30 bg-rose-950/40 px-6 py-5 text-center text-rose-200">
            <p className="text-sm font-medium">预览加载失败</p>
            <p className="mt-1 text-xs text-rose-300/80">{error}</p>
          </div>
        )}

        {!loading && !error && url && (
          <>
            {blockedInline ? (
              <div className="max-w-md rounded-2xl border border-white/10 bg-slate-900/90 p-8 text-center text-slate-200">
                <FileText className="mx-auto h-12 w-12 text-amber-400" />
                <h3 className="mt-4 text-base font-semibold">出于安全考虑已禁用在线渲染</h3>
                <p className="mt-2 text-xs text-slate-400">
                  HTML / SVG / 脚本类文件为防止 XSS 风险仅支持下载到本地查看。
                </p>
                <button
                  type="button"
                  onClick={() => onDownload(file)}
                  className="mt-5 inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-500"
                >
                  <Download className="h-4 w-4" />
                  下载文件
                </button>
              </div>
            ) : category === 'image' ? (
              <img
                src={url}
                alt={file.name}
                className="max-h-[82vh] max-w-[92vw] rounded-xl object-contain shadow-2xl"
              />
            ) : category === 'video' ? (
              <video
                src={url}
                controls
                autoPlay
                playsInline
                className="max-h-[82vh] w-full max-w-5xl rounded-xl bg-black shadow-2xl"
              />
            ) : category === 'audio' ? (
              <div className="w-full max-w-lg rounded-3xl border border-white/10 bg-slate-900/90 p-8 text-center shadow-2xl">
                <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-lg shadow-emerald-500/20">
                  <Music className="h-10 w-10" />
                </div>
                <p className="mt-5 truncate text-base font-semibold text-white">{file.name}</p>
                <p className="mt-1 text-xs text-slate-400">{formatBytes(file.sizeBytes)}</p>
                <audio src={url} controls autoPlay className="mt-6 w-full" />
              </div>
            ) : category === 'pdf' ? (
              <iframe
                src={url}
                title={file.name}
                className="h-[82vh] w-full max-w-5xl rounded-xl bg-white shadow-2xl"
              />
            ) : category === 'text' && textContent !== null ? (
              <pre className="max-h-[82vh] w-full max-w-4xl overflow-auto rounded-2xl border border-white/10 bg-slate-900 p-6 text-left text-xs leading-relaxed text-emerald-100 shadow-2xl">
                {textContent}
              </pre>
            ) : (
              <div className="max-w-md rounded-2xl border border-white/10 bg-slate-900/90 p-8 text-center text-slate-200">
                <FileText className="mx-auto h-12 w-12 text-emerald-400" />
                <h3 className="mt-4 text-base font-semibold">该格式暂不支持在线预览</h3>
                <p className="mt-2 text-xs text-slate-400">
                  请直接点击下方按钮享受不限速原文件下载。
                </p>
                <button
                  type="button"
                  onClick={() => onDownload(file)}
                  className="mt-5 inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-500"
                >
                  <Download className="h-4 w-4" />
                  立即下载 ({formatBytes(file.sizeBytes)})
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
