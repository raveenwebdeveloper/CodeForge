// CodeForge Plug-and-Play Third-Party Provider Layer (Zero Extra Dependencies!)
// Defaults safely to local/mock modes when external keys are omitted in .env.
// Drop real keys into .env to go live instantly — zero code changes required!
import crypto from 'node:crypto';
import { config } from './config.js';

export function getProviderStatus() {
  return {
    email: config.RESEND_API_KEY ? 'resend' : 'dev_preview',
    billing: config.STRIPE_SECRET_KEY
      ? 'stripe'
      : (config.RAZORPAY_KEY_ID && config.RAZORPAY_KEY_SECRET ? 'razorpay' : 'mock_hmac'),
    storage: (config.S3_ENDPOINT && config.S3_BUCKET && config.S3_ACCESS_KEY_ID && config.S3_SECRET_ACCESS_KEY)
      ? 's3_r2'
      : 'local_pg',
    oauth: config.GOOGLE_CLIENT_ID ? 'google' : 'disabled',
  };
}

// ---------- 1. EMAIL (Resend HTTP API -> dev_preview fallback) ----------
export async function sendEmail({ to, subject, text, html }) {
  if (!config.RESEND_API_KEY) {
    return { sent: false, provider: 'dev_preview' };
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: config.EMAIL_FROM,
      to: Array.isArray(to) ? to : [to],
      subject,
      text,
      html: html || `<pre style="font-family:sans-serif">${String(text || '').replace(/</g, '&lt;')}</pre>`,
    }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend email failed (${res.status}): ${data?.message || 'unknown error'}`);
  return { sent: true, provider: 'resend', id: data.id || null };
}

// ---------- 2. BILLING (Stripe / Razorpay / Mock HMAC) ----------
export async function createCheckout({ tenantId, plan, returnUrl }) {
  if (config.STRIPE_SECRET_KEY && plan.price_cents > 0) {
    const params = new URLSearchParams({
      mode: 'subscription',
      success_url: `${returnUrl}?billing=success`,
      cancel_url: `${returnUrl}?billing=cancelled`,
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': String(plan.price_cents),
      'line_items[0][price_data][recurring][interval]': 'month',
      'line_items[0][price_data][product_data][name]': `CodeForge ${plan.name}`,
      'metadata[tenant_id]': tenantId,
      'metadata[plan_code]': plan.code,
    });
    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Stripe checkout error (${res.status}): ${data?.error?.message || 'unknown'}`);
    return { mode: 'stripe', checkout_url: data.url, session_id: data.id };
  }

  if (config.RAZORPAY_KEY_ID && config.RAZORPAY_KEY_SECRET && plan.price_cents > 0) {
    const auth = Buffer.from(`${config.RAZORPAY_KEY_ID}:${config.RAZORPAY_KEY_SECRET}`).toString('base64');
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: plan.price_cents,
        currency: 'USD',
        receipt: `cf_${tenantId.slice(0, 8)}_${Date.now()}`,
        notes: { tenant_id: tenantId, plan_code: plan.code },
      }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Razorpay order error (${res.status}): ${data?.error?.description || 'unknown'}`);
    return { mode: 'razorpay', order_id: data.id, key_id: config.RAZORPAY_KEY_ID, amount: data.amount };
  }

  return { mode: 'mock_hmac' };
}

export function verifyStripeSignature(rawBody, sigHeader) {
  if (!config.STRIPE_WEBHOOK_SECRET || !sigHeader || typeof sigHeader !== 'string') return false;
  const parts = Object.fromEntries(sigHeader.split(',').map((kv) => kv.trim().split('=')));
  if (!parts.t || !parts.v1) return false;
  const expected = crypto
    .createHmac('sha256', config.STRIPE_WEBHOOK_SECRET)
    .update(`${parts.t}.${rawBody}`)
    .digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(parts.v1, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- 3. S3 / CLOUDFLARE R2 (AWS SigV4 PUT — Zero SDK Dependency!) ----------
function hmac(key, msg) { return crypto.createHmac('sha256', key).update(msg).digest(); }
function sha256Hex(val) { return crypto.createHash('sha256').update(val).digest('hex'); }

export async function uploadObjectS3R2({ key, body, contentType = 'application/octet-stream' }) {
  if (!config.S3_ENDPOINT || !config.S3_BUCKET || !config.S3_ACCESS_KEY_ID || !config.S3_SECRET_ACCESS_KEY) {
    return { uploaded: false, provider: 'local_pg' };
  }
  const cleanKey = String(key).replace(/^\/+/, '');
  const endpointUrl = new URL(config.S3_ENDPOINT);
  const host = `${config.S3_BUCKET}.${endpointUrl.host}`;
  const path = `/${cleanKey}`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = config.S3_REGION || 'auto';
  const payloadHash = sha256Hex(body);
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';
  const canonicalReq = ['PUT', path, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const strToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalReq)].join('\n');
  const kDate = hmac(`AWS4${config.S3_SECRET_ACCESS_KEY}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const sig = crypto.createHmac('sha256', kSigning).update(strToSign).digest('hex');
  const auth = `AWS4-HMAC-SHA256 Credential=${config.S3_ACCESS_KEY_ID}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}`;

  const res = await fetch(`${endpointUrl.protocol}//${host}${path}`, {
    method: 'PUT',
    headers: {
      Host: host,
      'Content-Type': contentType,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      Authorization: auth,
    },
    body,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`S3/R2 upload failed (${res.status})`);
  return { uploaded: true, provider: 's3_r2', key: cleanKey };
}

// ---------- 4. GOOGLE OAUTH ID-TOKEN VERIFY ----------
export async function verifyGoogleIdToken(idToken) {
  if (!config.GOOGLE_CLIENT_ID) throw new Error('Google OAuth is not configured (set GOOGLE_CLIENT_ID in .env).');
  const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(String(idToken || ''))}`, {
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.aud !== config.GOOGLE_CLIENT_ID || data.email_verified !== 'true') {
    throw new Error('Invalid Google ID token.');
  }
  return { email: String(data.email).toLowerCase(), name: data.name || data.email.split('@')[0] };
}
