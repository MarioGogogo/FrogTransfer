import { Hono } from 'hono';
import { setCookie, deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import { users } from '../db/schema';
import type { AppEnv } from '../types';
import { hashPassword, randomId, randomNumericCode, signJwt, verifyPassword } from '../lib/crypto';
import { AUTH_COOKIE_NAME, checkRateLimit } from '../middleware/auth';
import { getAppSettings, getTotalStorageBytes } from '../services/settings';
import type { PublicSiteConfig } from '../../shared/types';

export const authRoutes = new Hono<AppEnv>();

const loginSchema = z.object({
  email: z.string().email('请输入有效邮箱'),
  password: z.string().min(6, '密码至少 6 位'),
});

const registerSchema = z.object({
  email: z.string().email('请输入有效邮箱'),
  password: z.string().min(6, '密码至少 6 位').max(100),
  nickname: z.string().min(1, '请输入昵称').max(40).optional(),
});

const sendCodeSchema = z.object({
  email: z.string().email('请输入有效邮箱'),
});

const verifyCodeSchema = z.object({
  email: z.string().email('请输入有效邮箱'),
  code: z.string().length(6, '请输入 6 位验证码'),
});

function setAuthCookie(c: Parameters<typeof setCookie>[0], token: string) {
  const isHttps = c.req.url.startsWith('https://');
  setCookie(c, AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'Lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 7,
  });
}

authRoutes.get('/config', async (c) => {
  const settings = await getAppSettings(c.env);
  const user = c.get('user');
  const totalStorage = await getTotalStorageBytes(c.env);

  let maxFileBytes = settings.guestMaxFileBytes;
  if (user?.role === 'admin') maxFileBytes = settings.adminMaxFileBytes;
  else if (user) maxFileBytes = settings.userMaxFileBytes;

  const config: PublicSiteConfig = {
    siteName: settings.siteName,
    announcement: settings.announcement,
    uploadMode: settings.uploadMode,
    allowRegistration: settings.allowRegistration,
    maxFileBytes,
    guestMaxExpireDays: settings.guestMaxExpireDays,
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || null,
    storageFull: totalStorage >= settings.globalStorageLimitBytes,
    blockedExtensions: settings.blockedExtensions,
  };

  return c.json({ config, user });
});

authRoutes.get('/auth/me', (c) => {
  return c.json({ user: c.get('user') });
});

authRoutes.post('/auth/login', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数无效' }, 400);
  }

  const email = parsed.data.email.trim().toLowerCase();
  const db = drizzle(c.env.DB);
  const user = await db.select().from(users).where(eq(users.email, email)).get();

  if (!user || !user.passwordHash) {
    return c.json({ error: '邮箱或密码错误' }, 401);
  }
  if (user.status !== 'active') {
    return c.json({ error: '账号已被禁用，请联系管理员' }, 403);
  }

  const ok = await verifyPassword(parsed.data.password, user.passwordHash);
  if (!ok) {
    return c.json({ error: '邮箱或密码错误' }, 401);
  }

  const token = await signJwt({ sub: user.id, role: user.role }, c.env.JWT_SECRET);
  setAuthCookie(c, token);

  return c.json({
    user: {
      id: user.id,
      email: user.email,
      nickname: user.nickname,
      role: user.role,
      quotaBytes: user.quotaBytes,
      usedBytes: user.usedBytes,
      status: user.status,
      createdAt: user.createdAt,
    },
  });
});

authRoutes.post('/auth/register', async (c) => {
  const settings = await getAppSettings(c.env);
  if (!settings.allowRegistration) {
    return c.json({ error: '管理员已关闭新用户注册' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数无效' }, 400);
  }

  const rl = await checkRateLimit(c.env, `reg:${c.get('clientIp')}`, 10);
  if (!rl.allowed) {
    return c.json({ error: '操作过于频繁，请稍后再试' }, 429);
  }

  const email = parsed.data.email.trim().toLowerCase();
  const db = drizzle(c.env.DB);
  const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).get();
  if (existing) {
    return c.json({ error: '该邮箱已注册，请直接登录' }, 409);
  }

  const id = randomId();
  const now = Date.now();
  const passwordHash = await hashPassword(parsed.data.password);
  const nickname = parsed.data.nickname?.trim() || email.split('@')[0];

  await db.insert(users).values({
    id,
    email,
    nickname,
    passwordHash,
    role: 'user',
    quotaBytes: settings.defaultUserQuotaBytes,
    usedBytes: 0,
    status: 'active',
    createdAt: now,
  });

  const token = await signJwt({ sub: id, role: 'user' }, c.env.JWT_SECRET);
  setAuthCookie(c, token);

  return c.json(
    {
      user: {
        id,
        email,
        nickname,
        role: 'user',
        quotaBytes: settings.defaultUserQuotaBytes,
        usedBytes: 0,
        status: 'active',
        createdAt: now,
      },
    },
    201
  );
});

authRoutes.post('/auth/send-code', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = sendCodeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '邮箱格式错误' }, 400);
  }

  const email = parsed.data.email.trim().toLowerCase();
  const rl = await checkRateLimit(c.env, `otp:${c.get('clientIp')}`, 15);
  if (!rl.allowed) {
    return c.json({ error: '验证码发送过于频繁，请稍后再试' }, 429);
  }

  const code = randomNumericCode(6);
  await c.env.KV.put(`otp:${email}`, code, { expirationTtl: 300 });

  if (c.env.RESEND_API_KEY) {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${c.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: c.env.RESEND_FROM || 'FrogTransfer <onboarding@resend.dev>',
        to: [email],
        subject: `【FrogTransfer】登录验证码：${code}`,
        html: `<p>您好，您的青蛙快传登录验证码为：<strong>${code}</strong>，5 分钟内有效。</p>`,
      }),
    });
    if (!resp.ok) {
      return c.json({ error: '邮件发送失败，请检查邮件服务配置' }, 502);
    }
    return c.json({ ok: true, message: '验证码已发送至邮箱' });
  }

  // Dev fallback when RESEND_API_KEY is not configured
  console.log(`[FrogTransfer OTP] ${email} -> ${code}`);
  return c.json({
    ok: true,
    message: '本地开发模式：未配置 Resend，验证码已输出到终端日志',
    devCode: c.req.url.startsWith('http://localhost') || c.req.url.startsWith('http://127.0.0.1') ? code : undefined,
  });
});

authRoutes.post('/auth/verify-code', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = verifyCodeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '参数无效' }, 400);
  }

  const email = parsed.data.email.trim().toLowerCase();
  const stored = await c.env.KV.get(`otp:${email}`);
  if (!stored || stored !== parsed.data.code) {
    return c.json({ error: '验证码错误或已过期' }, 400);
  }
  await c.env.KV.delete(`otp:${email}`);

  const db = drizzle(c.env.DB);
  let user = await db.select().from(users).where(eq(users.email, email)).get();

  if (!user) {
    const settings = await getAppSettings(c.env);
    if (!settings.allowRegistration) {
      return c.json({ error: '管理员已关闭新用户注册' }, 403);
    }
    const id = randomId();
    const now = Date.now();
    await db.insert(users).values({
      id,
      email,
      nickname: email.split('@')[0],
      role: 'user',
      quotaBytes: settings.defaultUserQuotaBytes,
      usedBytes: 0,
      status: 'active',
      createdAt: now,
    });
    user = await db.select().from(users).where(eq(users.id, id)).get();
  }

  if (!user || user.status !== 'active') {
    return c.json({ error: '账号已被禁用' }, 403);
  }

  const token = await signJwt({ sub: user.id, role: user.role }, c.env.JWT_SECRET);
  setAuthCookie(c, token);

  return c.json({
    user: {
      id: user.id,
      email: user.email,
      nickname: user.nickname,
      role: user.role,
      quotaBytes: user.quotaBytes,
      usedBytes: user.usedBytes,
      status: user.status,
      createdAt: user.createdAt,
    },
  });
});

authRoutes.post('/auth/logout', (c) => {
  deleteCookie(c, AUTH_COOKIE_NAME, { path: '/' });
  return c.json({ ok: true });
});
