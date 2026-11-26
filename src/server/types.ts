import type { UserProfile } from '../shared/types';

export interface AppBindings {
  DB: D1Database;
  BUCKET: R2Bucket;
  KV: KVNamespace;
  ASSETS?: Fetcher;

  APP_NAME?: string;
  R2_BUCKET_NAME?: string;

  // Secrets (from .dev.vars locally or `wrangler secret put` in production)
  JWT_SECRET?: string;
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;

  // Optional R2 S3 Presigned URL credentials (auto-enables direct browser <-> R2 transfer)
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_PUBLIC_BASE_URL?: string;

  // Optional Cloudflare Turnstile
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;

  // Optional Resend email OTP
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
}

export interface AppVariables {
  user: UserProfile | null;
  clientIp: string;
}

export type AppEnv = {
  Bindings: AppBindings;
  Variables: AppVariables;
};
