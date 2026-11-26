import { downloadZip } from 'client-zip';
import type { FileItemDTO } from '../../shared/types';

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !(init.body instanceof FormData) && !(init.body instanceof Blob) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const resp = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });
  const data = (await resp.json().catch(() => ({}))) as { error?: string; code?: string } & T;
  if (!resp.ok) {
    throw new ApiError(data.error || `请求失败 (${resp.status})`, resp.status, data.code);
  }
  return data;
}

/**
 * Computes SHA-256 hex digest in browser for instant deduplication (for files <= 100MB to stay snappy).
 */
export async function computeFileSha256(file: File): Promise<string | undefined> {
  if (file.size > 100 * 1024 * 1024 || !crypto?.subtle) return undefined;
  try {
    const buffer = await file.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hashBuffer), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
}

/**
 * Generates a lightweight WebP thumbnail (< 100KB) in browser for image files.
 */
async function generateImageThumbnail(file: File): Promise<Blob | null> {
  if (!file.type.startsWith('image/') || file.type.includes('svg') || file.size > 30 * 1024 * 1024) {
    return null;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const maxDim = 420;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    return await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((blob) => resolve(blob), 'image/webp', 0.78)
    );
  } catch {
    return null;
  }
}

function xhrPut(
  url: string,
  body: Blob,
  contentType: string | null,
  onProgress?: (loaded: number) => void,
  signal?: AbortSignal
): Promise<{ etag: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url, true);
    if (contentType) {
      xhr.setRequestHeader('Content-Type', contentType);
    }
    if (url.startsWith('/')) {
      xhr.withCredentials = true;
    }

    const onAbort = () => {
      xhr.abort();
      reject(new Error('上传已取消'));
    };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && onProgress) {
        onProgress(evt.loaded);
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        let etag = xhr.getResponseHeader('etag') || xhr.getResponseHeader('ETag') || '';
        if (!etag && xhr.responseText) {
          try {
            const parsed = JSON.parse(xhr.responseText) as { etag?: string };
            etag = parsed.etag || '';
          } catch {
            // ignore
          }
        }
        resolve({ etag: etag.replace(/"/g, '') });
      } else {
        let message = `上传失败 (${xhr.status})`;
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: string };
          if (parsed.error) message = parsed.error;
        } catch {
          // ignore
        }
        reject(new Error(message));
      }
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('网络中断，上传失败'));
    };

    xhr.send(body);
  });
}

export interface UploadFileOptions {
  scope: 'temp_transfer' | 'drive';
  folderId?: string | null;
  uploadPasscode?: string;
  turnstileToken?: string;
  signal?: AbortSignal;
  onProgress?: (loadedBytes: number, totalBytes: number, instant?: boolean) => void;
}

export async function uploadSingleOrMultipartFile(
  file: File,
  options: UploadFileOptions
): Promise<{ file: FileItemDTO; instant: boolean }> {
  const sha256 = await computeFileSha256(file);

  const initRes = await apiRequest<{
    instant: boolean;
    file?: FileItemDTO;
    sessionId?: string;
    mode?: 'single' | 'multipart';
    transport?: 'presigned' | 'proxy';
    partSize?: number;
    uploadUrl?: string;
  }>('/api/upload/init', {
    method: 'POST',
    body: JSON.stringify({
      fileName: file.name,
      sizeBytes: file.size,
      mimeType: file.type || 'application/octet-stream',
      sha256,
      scope: options.scope,
      folderId: options.folderId ?? null,
      uploadPasscode: options.uploadPasscode,
      turnstileToken: options.turnstileToken,
    }),
  });

  if (initRes.instant && initRes.file) {
    options.onProgress?.(file.size, file.size, true);
    return { file: initRes.file, instant: true };
  }

  const sessionId = initRes.sessionId!;

  try {
    if (initRes.mode === 'single' && initRes.uploadUrl) {
      await xhrPut(
        initRes.uploadUrl,
        file,
        file.type || 'application/octet-stream',
        (loaded) => options.onProgress?.(loaded, file.size, false),
        options.signal
      );

      const done = await apiRequest<{ file: FileItemDTO }>('/api/upload/complete', {
        method: 'POST',
        body: JSON.stringify({ sessionId }),
      });

      // Best-effort async thumbnail upload for images
      void uploadThumbnailQuietly(file, done.file.id);
      return { file: done.file, instant: false };
    }

    // Multipart upload with 3x concurrency
    const partSize = initRes.partSize || 10 * 1024 * 1024;
    const totalParts = Math.ceil(file.size / partSize);
    const partLoaded = new Array<number>(totalParts).fill(0);
    const completedParts: { partNumber: number; etag: string }[] = [];

    const reportTotal = () => {
      const sum = partLoaded.reduce((a, b) => a + b, 0);
      options.onProgress?.(Math.min(sum, file.size), file.size, false);
    };

    const batchSize = 6;
    for (let start = 0; start < totalParts; start += batchSize) {
      const batchMeta: { partNumber: number; sizeBytes: number; slice: Blob }[] = [];
      for (let i = start; i < Math.min(totalParts, start + batchSize); i++) {
        const offset = i * partSize;
        const end = Math.min(file.size, offset + partSize);
        batchMeta.push({
          partNumber: i + 1,
          sizeBytes: end - offset,
          slice: file.slice(offset, end),
        });
      }

      const signed = await apiRequest<{ parts: { partNumber: number; url: string }[] }>(
        '/api/upload/sign-parts',
        {
          method: 'POST',
          body: JSON.stringify({
            sessionId,
            parts: batchMeta.map((p) => ({ partNumber: p.partNumber, sizeBytes: p.sizeBytes })),
          }),
        }
      );

      const urlMap = new Map(signed.parts.map((p) => [p.partNumber, p.url]));

      // Upload up to 3 chunks concurrently within this batch
      const queue = [...batchMeta];
      const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
        while (queue.length > 0) {
          const item = queue.shift()!;
          const url = urlMap.get(item.partNumber)!;
          const res = await xhrPut(
            url,
            item.slice,
            null,
            (loaded) => {
              partLoaded[item.partNumber - 1] = loaded;
              reportTotal();
            },
            options.signal
          );
          partLoaded[item.partNumber - 1] = item.sizeBytes;
          reportTotal();
          completedParts.push({ partNumber: item.partNumber, etag: res.etag });
        }
      });

      await Promise.all(workers);
    }

    const done = await apiRequest<{ file: FileItemDTO }>('/api/upload/complete', {
      method: 'POST',
      body: JSON.stringify({
        sessionId,
        parts: completedParts,
      }),
    });

    void uploadThumbnailQuietly(file, done.file.id);
    return { file: done.file, instant: false };
  } catch (err) {
    // Clean up aborted session on server
    void apiRequest('/api/upload/abort', {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    }).catch(() => {});
    throw err;
  }
}

async function uploadThumbnailQuietly(file: File, fileId: string) {
  try {
    const thumb = await generateImageThumbnail(file);
    if (!thumb) return;
    await fetch(`/api/upload/thumb/${fileId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/webp' },
      body: thumb,
      credentials: 'include',
    });
  } catch {
    // Non-fatal
  }
}

/**
 * Streams multiple files in the browser into a single ZIP download (0 server memory).
 */
export async function downloadFilesAsZip(
  zipName: string,
  items: { name: string; fetchUrl: () => Promise<string> }[],
  onProgress?: (completed: number, total: number) => void
) {
  const usedNames = new Map<string, number>();
  const uniqueName = (raw: string) => {
    const count = usedNames.get(raw) ?? 0;
    usedNames.set(raw, count + 1);
    if (count === 0) return raw;
    const dot = raw.lastIndexOf('.');
    return dot > 0 ? `${raw.slice(0, dot)} (${count})${raw.slice(dot)}` : `${raw} (${count})`;
  };

  let done = 0;
  async function* generator() {
    for (const item of items) {
      const url = await item.fetchUrl();
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`下载 ${item.name} 失败`);
      yield {
        name: uniqueName(item.name),
        lastModified: new Date(),
        input: resp,
      };
      done += 1;
      onProgress?.(done, items.length);
    }
  }

  const blob = await downloadZip(generator()).blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = zipName.endsWith('.zip') ? zipName : `${zipName}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
}
