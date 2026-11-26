import { drizzle } from 'drizzle-orm/d1';
import { eq, sql } from 'drizzle-orm';
import { blobs, systemSettings, users } from '../db/schema';
import { DEFAULT_SETTINGS, type AppSettings } from '../../shared/types';
import type { AppBindings } from '../types';
import { hashPassword, randomId } from '../lib/crypto';

const SETTINGS_CACHE_KEY = 'settings:global:v1';

export async function getAppSettings(env: AppBindings): Promise<AppSettings> {
  try {
    const cached = await env.KV.get(SETTINGS_CACHE_KEY, 'json');
    if (cached && typeof cached === 'object') {
      return { ...DEFAULT_SETTINGS, ...(cached as Partial<AppSettings>) };
    }
  } catch {
    // Fallback to D1 if KV fails
  }

  const db = drizzle(env.DB);
  const rows = await db.select().from(systemSettings).all();
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    try {
      merged[row.key] = JSON.parse(row.value);
    } catch {
      merged[row.key] = row.value;
    }
  }
  const result = merged as unknown as AppSettings;

  try {
    await env.KV.put(SETTINGS_CACHE_KEY, JSON.stringify(result), { expirationTtl: 300 });
  } catch {
    // Non-fatal
  }

  return result;
}

export async function saveAppSettings(env: AppBindings, patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await getAppSettings(env);
  const next: AppSettings = { ...current, ...patch };
  const db = drizzle(env.DB);
  const now = Date.now();

  const entries = Object.entries(patch) as [keyof AppSettings, unknown][];
  for (const [key, value] of entries) {
    if (value === undefined) continue;
    await db
      .insert(systemSettings)
      .values({
        key,
        value: JSON.stringify(value),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: systemSettings.key,
        set: {
          value: JSON.stringify(value),
          updatedAt: now,
        },
      });
  }

  try {
    await env.KV.put(SETTINGS_CACHE_KEY, JSON.stringify(next), { expirationTtl: 300 });
  } catch {
    // Non-fatal
  }

  return next;
}

export async function getTotalStorageBytes(env: AppBindings): Promise<number> {
  const db = drizzle(env.DB);
  const row = await db
    .select({ total: sql<number>`COALESCE(SUM(${blobs.sizeBytes}), 0)` })
    .from(blobs)
    .where(eq(blobs.status, 'active'))
    .get();
  return Number(row?.total ?? 0);
}

let adminBootstrapped = false;

export async function ensureAdminBootstrap(env: AppBindings): Promise<void> {
  if (adminBootstrapped) return;
  const adminEmail = env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = env.ADMIN_PASSWORD?.trim();
  if (!adminEmail || !adminPassword) {
    adminBootstrapped = true;
    return;
  }

  const db = drizzle(env.DB);
  const existingAdmin = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, 'admin'))
    .get();

  if (existingAdmin) {
    adminBootstrapped = true;
    return;
  }

  const existingByEmail = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, adminEmail))
    .get();

  const passwordHash = await hashPassword(adminPassword);
  if (existingByEmail) {
    await db
      .update(users)
      .set({ role: 'admin', passwordHash, status: 'active' })
      .where(eq(users.id, existingByEmail.id));
  } else {
    await db.insert(users).values({
      id: randomId(),
      email: adminEmail,
      nickname: '管理员',
      passwordHash,
      role: 'admin',
      quotaBytes: DEFAULT_SETTINGS.defaultUserQuotaBytes,
      usedBytes: 0,
      status: 'active',
      createdAt: Date.now(),
    });
  }
  adminBootstrapped = true;
}
