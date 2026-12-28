import dotenv from 'dotenv';
dotenv.config();

export const config = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: Number(process.env.PORT || 3006),
  DATABASE_URL: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/codeforge',
  DATABASE_SSL: String(process.env.DATABASE_SSL || 'false') === 'true',
  SESSION_TTL_HOURS: Number(process.env.SESSION_TTL_HOURS || 24),
  COOKIE_SAME_SITE: process.env.COOKIE_SAME_SITE || 'lax',
  COOKIE_SECURE: process.env.COOKIE_SECURE === 'true' || process.env.COOKIE_SECURE === '1',
  CORS_ORIGINS: (process.env.CORS_ORIGINS || 'http://localhost:5180,http://127.0.0.1:5180').split(',').map((s) => s.trim()),
  BILLING_WEBHOOK_SECRET: process.env.BILLING_WEBHOOK_SECRET || 'codeforge_dev_webhook_secret_change_in_prod',
  COMPILER_MODE: process.env.COMPILER_MODE || 'builtin_js_sandbox',
  MAX_EXEC_STEPS: Number(process.env.MAX_EXEC_STEPS || 50000),
  MAX_OUTPUT_BYTES: Number(process.env.MAX_OUTPUT_BYTES || 65536),
  // Optional plug-and-play third-party keys (zero code change to go live!)
  RESEND_API_KEY: process.env.RESEND_API_KEY || '',
  EMAIL_FROM: process.env.EMAIL_FROM || 'CodeForge <noreply@codeforge.local>',
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY || '',
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET || '',
  RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID || '',
  RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET || '',
  S3_ENDPOINT: process.env.S3_ENDPOINT || '',
  S3_BUCKET: process.env.S3_BUCKET || '',
  S3_REGION: process.env.S3_REGION || 'auto',
  S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID || '',
  S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY || '',
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || '',
};
