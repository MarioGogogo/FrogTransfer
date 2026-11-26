import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import { users } from '../db/schema';
import type { AppBindings, AppEnv } from '../types';
import { verifyJwt } from '../lib/crypto';
import { ensureAdminBootstrap } from '../services/settings';

export const AUTH_COOKIE_NAME = 'frog_token';

export const attachAuthContext: MiddlewareHandler<AppEnv> = async (c, next) => {
  const clientIp =
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    '127.0.0.1';
  c.set('clientIp', clientIp);
  c.set('user', null);

  await ensureAdminBootstrap(c.env);

  const token = getCookie(c, AUTH_COOKIE_NAME);
  if (token) {
    const payload = await verifyJwt<{ sub: string }>(token, c.env.JWT_SECRET);
    if (payload?.sub) {
      const db = drizzle(c.env.DB);
      const u = await db.select().from(users).where(eq(users.id, payload.sub)).get();
      if (u && u.status === 'active') {
        c.set('user', {
          id: u.id,
          email: u.email,
          nickname: u.nickname,
          role: u.role,
          quotaBytes: u.quotaBytes,
          usedBytes: u.usedBytes,
          status: u.status,
          createdAt: u.createdAt,
        });
      }
    }
  }

  await next();
};

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: '请先登录账号' }, 401);
  }
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: '请先登录管理员账号' }, 401);
  }
  if (user.role !== 'admin') {
    return c.json({ error: '权限不足，仅管理员可访问' }, 403);
  }
  await next();
};

export async function checkRateLimit(
  env: AppBindings,
  bucketKey: string,
  limitPerHour: number
): Promise<{ allowed: boolean; remaining: number }> {
  if (limitPerHour <= 0) return { allowed: true, remaining: 9999 };
  const hourBucket = Math.floor(Date.now() / (1000 * 60 * 60));
  const key = `rl:${bucketKey}:${hourBucket}`;
  try {
    const raw = await env.KV.get(key);
    const current = raw ? parseInt(raw, 10) : 0;
    if (current >= limitPerHour) {
      return { allowed: false, remaining: 0 };
    }
    await env.KV.put(key, String(current + 1), { expirationTtl: 3700 });
    return { allowed: true, remaining: Math.max(0, limitPerHour - current - 1) };
  } catch {
    return { allowed: true, remaining: limitPerHour };
  }
}

export async function verifyTurnstileToken(
  env: AppBindings,
  token: string | undefined,
  ip: string
): Promise<boolean> {
  if (!env.TURNSTILE_SECRET_KEY) return true;
  if (!token) return false;
  try {
    const form = new FormData();
    form.append('secret', env.TURNSTILE_SECRET_KEY);
    form.append('response', token);
    form.append('remoteip', ip);

    const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form,
    });
    const data = (await resp.json()) as { success?: boolean };
    return Boolean(data.success);
  } catch {
    return false;
  }
}
