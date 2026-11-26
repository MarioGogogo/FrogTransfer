import { useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  CloudUpload,
  Download,
  Eye,
  File as FileIcon,
  Film,
  Folder,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  Music,
  RotateCcw,
  Search,
  Share2,
  Trash2,
} from 'lucide-react';
import {
  formatBytes,
  getFileCategory,
  type FileItemDTO,
  type FolderItemDTO,
  type PublicSiteConfig,
  type UserProfile,
} from '../../shared/types';
import { apiRequest, uploadSingleOrMultipartFile } from '../lib/api';
import { FilePreviewModal } from '../components/FilePreviewModal';

interface Props {
  user: UserProfile | null;
  config: PublicSiteConfig | null;
  onNavigate: (path: string) => void;
  onOpenAuth: () => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function DrivePage({ user, config, onNavigate, onOpenAuth, onNotify }: Props) {
  const [section, setSection] = useState<'all' | 'image' | 'video' | 'audio' | 'doc' | 'trash'>('all');
  const [folderId, setFolderId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);

  const [quotaBytes, setQuotaBytes] = useState(user?.quotaBytes ?? 10 * 1024 * 1024 * 1024);
  const [usedBytes, setUsedBytes] = useState(user?.usedBytes ?? 0);
  const [breadcrumbs, setBreadcrumbs] = useState<{ id: string; name: string }[]>([]);
  const [folders, setFolders] = useState<FolderItemDTO[]>([]);
  const [files, setFiles] = useState<FileItemDTO[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [previewFile, setPreviewFile] = useState<FileItemDTO | null>(null);
  const [uploadingText, setUploadingText] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadDrive = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (section === 'trash') {
        params.set('trash', '1');
      } else if (section !== 'all') {
        params.set('category', section);
      } else if (folderId) {
        params.set('folderId', folderId);
      }
      if (search.trim()) params.set('q', search.trim());

      const res = await apiRequest<{
        quotaBytes: number;
        usedBytes: number;
        breadcrumbs: { id: string; name: string }[];
        folders: FolderItemDTO[];
        files: FileItemDTO[];
      }>(`/api/drive/items?${params.toString()}`);

      setQuotaBytes(res.quotaBytes);
      setUsedBytes(res.usedBytes);
      setBreadcrumbs(res.breadcrumbs);
      setFolders(res.folders);
      setFiles(res.files);
      setSelectedIds([]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '加载云盘失败', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDrive();
  }, [user, section, folderId]);

  if (!user) {
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <div className="rounded-3xl border border-slate-200 bg-white p-10 shadow-sm">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
            <HardDrive className="h-7 w-7" />
          </div>
          <h2 className="mt-4 text-xl font-bold text-slate-900">10GB 免费个人云盘</h2>
          <p className="mt-2 text-sm text-slate-500">
            登录后即可免费使用 10GB 永久云盘空间，支持多级文件夹管理、回收站保护、一键生成快传取件码。
          </p>
          <button
            type="button"
            onClick={onOpenAuth}
            className="mt-6 rounded-xl bg-emerald-600 px-6 py-3 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            立即登录 / 注册
          </button>
        </div>
      </div>
    );
  }

  const handleUploadDriveFiles = async (fileList: File[]) => {
    if (fileList.length === 0) return;
    let pass = '';
    if (config?.uploadMode === 'passcode_required' && user.role !== 'admin') {
      pass = window.prompt('请输入站长设定的上传口令：') || '';
      if (!pass) return;
    }

    try {
      for (let i = 0; i < fileList.length; i++) {
        const f = fileList[i];
        setUploadingText(`正在上传 (${i + 1}/${fileList.length}) ${f.name} 0%`);
        await uploadSingleOrMultipartFile(f, {
          scope: 'drive',
          folderId: section === 'all' ? folderId : null,
          uploadPasscode: pass || undefined,
          onProgress: (loaded, total) => {
            const pct = Math.round((loaded / Math.max(1, total)) * 100);
            setUploadingText(`正在上传 (${i + 1}/${fileList.length}) ${f.name} ${pct}%`);
          },
        });
      }
      onNotify(`成功上传 ${fileList.length} 个文件到云盘`, 'success');
      await loadDrive();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '上传失败', 'error');
    } finally {
      setUploadingText(null);
    }
  };

  const handleCreateFolder = async () => {
    const name = window.prompt('请输入新建文件夹名称：');
    if (!name?.trim()) return;
    try {
      await apiRequest('/api/drive/folders', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), parentId: folderId }),
      });
      onNotify('文件夹已创建', 'success');
      await loadDrive();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '创建失败', 'error');
    }
  };

  const handleDownload = async (file: { id: string; name: string }) => {
    try {
      const res = await apiRequest<{ url: string }>(`/api/files/${file.id}/url?mode=download`);
      const a = document.createElement('a');
      a.href = res.url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '下载失败', 'error');
    }
  };

  const handleShareSelected = async (ids: string[]) => {
    if (ids.length === 0) return;
    try {
      const res = await apiRequest<{ transfer: { code: string } }>('/api/transfers', {
        method: 'POST',
        body: JSON.stringify({ fileIds: ids, expireHours: 168 }),
      });
      const url = `${window.location.origin}/s/${res.transfer.code}`;
      await navigator.clipboard.writeText(url).catch(() => {});
      onNotify(`已生成快传码 ${res.transfer.code}，分享链接已复制！`, 'success');
      onNavigate(`/s/${res.transfer.code}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '创建分享失败', 'error');
    }
  };

  const handleDeleteFile = async (id: string, permanent: boolean) => {
    if (permanent && !window.confirm('彻底删除后将立刻从 R2 物理清除并退还云盘空间，不可恢复，确定吗？')) {
      return;
    }
    try {
      await apiRequest(`/api/drive/files/${id}${permanent ? '?permanent=1' : ''}`, {
        method: 'DELETE',
      });
      onNotify(permanent ? '已彻底删除并释放空间' : '已移入回收站', 'success');
      await loadDrive();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '删除失败', 'error');
    }
  };

  const handleRestoreFile = async (id: string) => {
    try {
      await apiRequest(`/api/drive/files/${id}/restore`, { method: 'POST' });
      onNotify('文件已还原', 'success');
      await loadDrive();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '还原失败', 'error');
    }
  };

  const handleEmptyTrash = async () => {
    if (!window.confirm('确定清空回收站？所有文件将从 R2 物理删除并释放空间。')) return;
    try {
      const res = await apiRequest<{ reclaimedBytes: number }>('/api/drive/trash/empty', {
        method: 'POST',
      });
      onNotify(`回收站已清空，共释放 ${formatBytes(res.reclaimedBytes)}`, 'success');
      await loadDrive();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '清空失败', 'error');
    }
  };

  const usagePercent = Math.min(100, quotaBytes > 0 ? (usedBytes / quotaBytes) * 100 : 0);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 md:flex-row">
      {/* Left Sidebar */}
      <aside className="w-full shrink-0 md:w-60">
        <div className="rounded-3xl border border-slate-200/80 bg-white p-4 shadow-sm">
          <div className="space-y-1 text-sm">
            {[
              { id: 'all', label: '全部文件', icon: HardDrive },
              { id: 'image', label: '图片相册', icon: ImageIcon },
              { id: 'video', label: '视频文件', icon: Film },
              { id: 'audio', label: '音频文件', icon: Music },
              { id: 'doc', label: '文档资料', icon: FileIcon },
              { id: 'trash', label: '回收站', icon: Trash2 },
            ].map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSection(item.id as typeof section);
                    setFolderId(null);
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-xs font-semibold transition ${
                    active
                      ? 'bg-emerald-50 text-emerald-800'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </button>
              );
            })}
          </div>

          {/* 10GB Storage Quota Meter */}
          <div className="mt-6 rounded-2xl bg-slate-50 p-3.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-700">云盘空间</span>
              <span className="font-mono text-[11px] text-emerald-700">
                {usagePercent.toFixed(1)}%
              </span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200">
              <div
                className={`h-full rounded-full transition-all ${
                  usagePercent > 90 ? 'bg-rose-500' : 'bg-emerald-500'
                }`}
                style={{ width: `${usagePercent}%` }}
              />
            </div>
            <p className="mt-2 text-[11px] text-slate-500">
              已用 {formatBytes(usedBytes)} / {formatBytes(quotaBytes, 0)}
            </p>
          </div>
        </div>
      </aside>

      {/* Main Drive Panel */}
      <section className="flex-1 rounded-3xl border border-slate-200/80 bg-white p-5 shadow-sm">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-1.5 text-sm font-bold text-slate-800">
            <button
              type="button"
              onClick={() => setFolderId(null)}
              className="hover:text-emerald-700"
            >
              {section === 'trash' ? '回收站' : section === 'all' ? '我的云盘' : '分类视图'}
            </button>
            {section === 'all' &&
              breadcrumbs.map((b) => (
                <span key={b.id} className="inline-flex items-center gap-1">
                  <ChevronRight className="h-4 w-4 text-slate-400" />
                  <button
                    type="button"
                    onClick={() => setFolderId(b.id)}
                    className="hover:text-emerald-700"
                  >
                    {b.name}
                  </button>
                </span>
              ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void loadDrive()}
                placeholder="搜索文件名..."
                className="w-40 rounded-xl border border-slate-200 py-1.5 pl-8 pr-3 text-xs outline-none focus:border-emerald-500 sm:w-48"
              />
            </div>

            {section === 'trash' ? (
              <button
                type="button"
                onClick={handleEmptyTrash}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-700"
              >
                <Trash2 className="h-3.5 w-3.5" />
                清空回收站
              </button>
            ) : (
              <>
                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleShareSelected(selectedIds)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-700"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    分享选中 ({selectedIds.length})
                  </button>
                )}
                {section === 'all' && (
                  <button
                    type="button"
                    onClick={handleCreateFolder}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                    新建文件夹
                  </button>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void handleUploadDriveFiles(Array.from(e.target.files));
                      e.target.value = '';
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={Boolean(uploadingText)}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  <CloudUpload className="h-3.5 w-3.5" />
                  上传文件
                </button>
              </>
            )}
          </div>
        </div>

        {uploadingText && (
          <div className="mt-3 flex items-center gap-2 rounded-xl bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-800">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {uploadingText}
          </div>
        )}

        {loading ? (
          <div className="flex py-20 justify-center">
            <Loader2 className="h-7 w-7 animate-spin text-emerald-600" />
          </div>
        ) : folders.length === 0 && files.length === 0 ? (
          <div className="py-20 text-center text-sm text-slate-400">
            {section === 'trash' ? '回收站空空如也' : '这里还没有文件，点击右上角上传吧'}
          </div>
        ) : (
          <div className="mt-3 divide-y divide-slate-100">
            {/* Folders */}
            {folders.map((folder) => (
              <div
                key={folder.id}
                className="flex items-center justify-between gap-3 py-3 hover:bg-slate-50/70 px-2 rounded-xl"
              >
                <button
                  type="button"
                  onClick={() => section !== 'trash' && setFolderId(folder.id)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <Folder className="h-5 w-5 shrink-0 fill-amber-100 text-amber-500" />
                  <span className="truncate text-sm font-medium text-slate-800">{folder.name}</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await apiRequest(`/api/drive/folders/${folder.id}${section === 'trash' ? '?permanent=1' : ''}`, {
                      method: 'DELETE',
                    });
                    onNotify('文件夹已删除', 'success');
                    await loadDrive();
                  }}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  title="删除文件夹"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}

            {/* Files */}
            {files.map((file) => {
              const cat = getFileCategory(file.mimeType, file.name);
              const checked = selectedIds.includes(file.id);
              return (
                <div
                  key={file.id}
                  className="flex items-center justify-between gap-3 rounded-xl px-2 py-3 hover:bg-slate-50/80"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    {section !== 'trash' && (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSelectedIds((prev) =>
                            e.target.checked ? [...prev, file.id] : prev.filter((x) => x !== file.id)
                          )
                        }
                        className="h-4 w-4 rounded border-slate-300 accent-emerald-600"
                      />
                    )}
                    {cat === 'image' ? (
                      <ImageIcon className="h-5 w-5 shrink-0 text-emerald-600" />
                    ) : cat === 'video' ? (
                      <Film className="h-5 w-5 shrink-0 text-teal-600" />
                    ) : cat === 'audio' ? (
                      <Music className="h-5 w-5 shrink-0 text-cyan-600" />
                    ) : (
                      <FileIcon className="h-5 w-5 shrink-0 text-slate-400" />
                    )}
                    <button
                      type="button"
                      onClick={() => setPreviewFile(file)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="truncate text-sm font-medium text-slate-800 hover:text-emerald-700">
                        {file.name}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {formatBytes(file.sizeBytes)} · {new Date(file.createdAt).toLocaleString()}
                      </p>
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    {section === 'trash' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => handleRestoreFile(file.id)}
                          className="rounded-lg p-2 text-emerald-600 hover:bg-emerald-50"
                          title="还原"
                        >
                          <RotateCcw className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteFile(file.id, true)}
                          className="rounded-lg p-2 text-rose-600 hover:bg-rose-50"
                          title="彻底物理删除"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => setPreviewFile(file)}
                          className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-emerald-700"
                          title="预览"
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleShareSelected([file.id])}
                          className="rounded-lg p-2 text-slate-500 hover:bg-emerald-50 hover:text-emerald-700"
                          title="一键生成快传码"
                        >
                          <Share2 className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownload(file)}
                          className="rounded-lg p-2 text-slate-500 hover:bg-emerald-50 hover:text-emerald-700"
                          title="下载"
                        >
                          <Download className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteFile(file.id, false)}
                          className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          title="移入回收站"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <FilePreviewModal
        file={previewFile}
        onClose={() => setPreviewFile(null)}
        onDownload={handleDownload}
      />
    </div>
  );
}
