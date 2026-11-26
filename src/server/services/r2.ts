import { AwsClient } from 'aws4fetch';
import type { AppBindings } from '../types';
import { isDangerousInlineFile } from '../../shared/types';

export function isPresignedR2Enabled(env: AppBindings): boolean {
  return Boolean(
    env.R2_ACCOUNT_ID &&
      env.R2_ACCESS_KEY_ID &&
      env.R2_SECRET_ACCESS_KEY &&
      env.R2_BUCKET_NAME
  );
}

function getAwsClient(env: AppBindings): AwsClient {
  return new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID!,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
    service: 's3',
    region: 'auto',
  });
}

function getR2ObjectUrl(env: AppBindings, r2Key: string): string {
  const encodedKey = r2Key
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET_NAME}/${encodedKey}`;
}

export function buildContentDisposition(fileName: string, mode: 'preview' | 'download', mimeType: string): string {
  const safeMode = mode === 'preview' && !isDangerousInlineFile(mimeType, fileName) ? 'inline' : 'attachment';
  const asciiFallback = fileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  const encodedUtf8 = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${safeMode}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

/**
 * Generates an S3 V4 Presigned PUT URL with exact Content-Length locked in the signature.
 * If a malicious client attempts to upload a different byte length, R2 rejects with 403.
 */
export async function createPresignedPutUrl(
  env: AppBindings,
  r2Key: string,
  contentLength: number,
  contentType: string,
  expiresSeconds = 900
): Promise<string> {
  const aws = getAwsClient(env);
  const url = new URL(getR2ObjectUrl(env, r2Key));
  url.searchParams.set('X-Amz-Expires', String(expiresSeconds));

  const signed = await aws.sign(
    new Request(url.toString(), {
      method: 'PUT',
      headers: {
        'Content-Type': contentType || 'application/octet-stream',
        'Content-Length': String(contentLength),
      },
    }),
    { aws: { signQuery: true, allHeaders: true } }
  );
  return signed.url;
}

export async function createPresignedPartUrl(
  env: AppBindings,
  r2Key: string,
  uploadId: string,
  partNumber: number,
  contentLength: number,
  expiresSeconds = 900
): Promise<string> {
  const aws = getAwsClient(env);
  const url = new URL(getR2ObjectUrl(env, r2Key));
  url.searchParams.set('partNumber', String(partNumber));
  url.searchParams.set('uploadId', uploadId);
  url.searchParams.set('X-Amz-Expires', String(expiresSeconds));

  const signed = await aws.sign(
    new Request(url.toString(), {
      method: 'PUT',
      headers: {
        'Content-Length': String(contentLength),
      },
    }),
    { aws: { signQuery: true, allHeaders: true } }
  );
  return signed.url;
}

export async function createPresignedGetUrl(
  env: AppBindings,
  r2Key: string,
  fileName: string,
  mode: 'preview' | 'download',
  mimeType: string,
  expiresSeconds = 3600
): Promise<string> {
  const aws = getAwsClient(env);
  const url = new URL(getR2ObjectUrl(env, r2Key));
  url.searchParams.set('X-Amz-Expires', String(expiresSeconds));
  url.searchParams.set('response-content-disposition', buildContentDisposition(fileName, mode, mimeType));
  if (mimeType && !isDangerousInlineFile(mimeType, fileName)) {
    url.searchParams.set('response-content-type', mimeType);
  }

  const signed = await aws.sign(
    new Request(url.toString(), {
      method: 'GET',
    }),
    { aws: { signQuery: true } }
  );
  return signed.url;
}

/**
 * Streams an R2 object directly via Worker Binding with full HTTP Range (206) support.
 * Used in local dev / zero-config proxy mode and for thumbnail delivery.
 */
export async function streamR2Object(
  env: AppBindings,
  request: Request,
  r2Key: string,
  fileName: string,
  mode: 'preview' | 'download',
  mimeType: string
): Promise<Response> {
  const rangeHeader = request.headers.get('range');
  const head = await env.BUCKET.head(r2Key);
  if (!head) {
    return new Response(JSON.stringify({ error: '文件实体不存在或已被清理' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const totalSize = head.size;
  const dangerous = isDangerousInlineFile(mimeType, fileName);
  const contentType = dangerous ? 'application/octet-stream' : mimeType || head.httpMetadata?.contentType || 'application/octet-stream';

  const baseHeaders = new Headers();
  baseHeaders.set('Accept-Ranges', 'bytes');
  baseHeaders.set('Content-Type', contentType);
  baseHeaders.set('Content-Disposition', buildContentDisposition(fileName, mode, mimeType));
  baseHeaders.set('X-Content-Type-Options', 'nosniff');
  baseHeaders.set('ETag', head.httpEtag);
  baseHeaders.set('Cache-Control', 'private, max-age=300');

  if (rangeHeader) {
    const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
    if (match) {
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(parseInt(match[2], 10), totalSize - 1) : totalSize - 1;
      if (start >= totalSize || start > end) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${totalSize}` },
        });
      }
      const length = end - start + 1;
      const obj = await env.BUCKET.get(r2Key, { range: { offset: start, length } });
      if (!obj) {
        return new Response(null, { status: 404 });
      }
      baseHeaders.set('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      baseHeaders.set('Content-Length', String(length));
      return new Response(obj.body, { status: 206, headers: baseHeaders });
    }
  }

  const obj = await env.BUCKET.get(r2Key);
  if (!obj) {
    return new Response(null, { status: 404 });
  }
  baseHeaders.set('Content-Length', String(totalSize));
  return new Response(obj.body, { status: 200, headers: baseHeaders });
}

export async function deleteR2KeysSafely(env: AppBindings, keys: string[]): Promise<boolean> {
  const validKeys = keys.filter(Boolean);
  if (validKeys.length === 0) return true;
  try {
    await env.BUCKET.delete(validKeys);
    return true;
  } catch (err) {
    console.error('[R2] Failed to delete keys:', validKeys, err);
    return false;
  }
}
