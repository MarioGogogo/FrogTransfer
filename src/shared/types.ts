export type UploadMode = 'closed' | 'admin_only' | 'passcode_required' | 'public';

export interface AppSettings {
  siteName: string;
  announcement: string;
  uploadMode: UploadMode;
  uploadPasscode: string;
  allowRegistration: boolean;
  guestMaxFileBytes: number;
  userMaxFileBytes: number;
  adminMaxFileBytes: number;
  defaultUserQuotaBytes: number;
  globalStorageLimitBytes: number; // e.g. 9GB circuit breaker for 10GB free tier
  guestMaxExpireDays: number;
  trashRetentionDays: number;
  rateLimitPerHour: number;
  blockedExtensions: string[];
}

export const DEFAULT_SETTINGS: AppSettings = {
  siteName: '青蛙快传',
  announcement: '',
  uploadMode: 'public',
  uploadPasscode: '',
  allowRegistration: true,
  guestMaxFileBytes: 100 * 1024 * 1024, // 100 MB (adjustable to 10MB / 100MB / etc. in Admin)
  userMaxFileBytes: 500 * 1024 * 1024, // 500 MB
  adminMaxFileBytes: 5 * 1024 * 1024 * 1024, // 5 GB
  defaultUserQuotaBytes: 10 * 1024 * 1024 * 1024, // 10 GB
  globalStorageLimitBytes: 9 * 1024 * 1024 * 1024, // 9.0 GB circuit breaker
  guestMaxExpireDays: 7,
  trashRetentionDays: 7,
  rateLimitPerHour: 60,
  blockedExtensions: ['.exe', '.bat', '.cmd', '.sh', '.msi', '.scr', '.com'],
};

export interface PublicSiteConfig {
  siteName: string;
  announcement: string;
  uploadMode: UploadMode;
  allowRegistration: boolean;
  maxFileBytes: number;
  guestMaxExpireDays: number;
  turnstileSiteKey: string | null;
  storageFull: boolean;
  blockedExtensions: string[];
}

export interface UserProfile {
  id: string;
  email: string;
  nickname: string;
  role: 'user' | 'admin';
  quotaBytes: number;
  usedBytes: number;
  status: 'active' | 'banned';
  createdAt: number;
}

export interface FileItemDTO {
  id: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  scope: 'drive' | 'temp_transfer';
  folderId: string | null;
  hasThumb: boolean;
  isDeleted: boolean;
  deletedAt: number | null;
  createdAt: number;
}

export interface FolderItemDTO {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: number;
}

export interface TransferSummaryDTO {
  id: string;
  code: string;
  title: string;
  hasPassword: boolean;
  locked: boolean;
  maxDownloads: number | null;
  downloadCount: number;
  totalSizeBytes: number;
  status: 'active' | 'expired' | 'banned';
  expiresAt: number | null;
  createdAt: number;
  files: FileItemDTO[];
}

export function formatBytes(bytes: number, decimals = 2): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

export function formatRelativeExpiry(expiresAt: number | null): string {
  if (!expiresAt) return '永久有效';
  const diff = expiresAt - Date.now();
  if (diff <= 0) return '已过期';
  const hours = Math.floor(diff / (1000 * 60 * 60));
  const days = Math.floor(hours / 24);
  if (days >= 1) return `${days} 天 ${hours % 24} 小时后过期`;
  const mins = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
  if (hours >= 1) return `${hours} 小时 ${mins} 分钟后过期`;
  return `${Math.max(1, mins)} 分钟后过期`;
}

export function getFileCategory(mimeType: string, fileName: string): 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'archive' | 'other' {
  const lower = fileName.toLowerCase();
  if (mimeType.startsWith('image/') && !mimeType.includes('svg')) return 'image';
  if (mimeType.startsWith('video/') || /\.(mp4|webm|mov|m4v|mkv)$/.test(lower)) return 'video';
  if (mimeType.startsWith('audio/') || /\.(mp3|wav|ogg|flac|m4a|aac)$/.test(lower)) return 'audio';
  if (mimeType === 'application/pdf' || lower.endsWith('.pdf')) return 'pdf';
  if (
    mimeType.startsWith('text/plain') ||
    mimeType === 'application/json' ||
    /\.(txt|md|json|csv|log|ts|tsx|js|py|go|rs|css|yml|yaml)$/.test(lower)
  ) {
    return 'text';
  }
  if (/\.(zip|rar|7z|tar|gz|bz2|xz)$/.test(lower)) return 'archive';
  return 'other';
}

export const DANGEROUS_INLINE_MIME_PREFIXES = [
  'text/html',
  'application/xhtml',
  'image/svg',
  'application/javascript',
  'text/javascript',
  'application/xml',
  'text/xml',
];

export function isDangerousInlineFile(mimeType: string, fileName: string): boolean {
  const lowerMime = mimeType.toLowerCase();
  const lowerName = fileName.toLowerCase();
  if (DANGEROUS_INLINE_MIME_PREFIXES.some((p) => lowerMime.startsWith(p))) return true;
  if (/\.(html?|xhtml|svg|js|mjs|xml|swf)$/.test(lowerName)) return true;
  return false;
}
