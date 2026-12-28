import crypto from 'node:crypto';
import { config } from './config.js';

export function signWebhookPayload(rawJson) {
  return crypto
    .createHmac('sha256', config.BILLING_WEBHOOK_SECRET)
    .update(String(rawJson))
    .digest('hex');
}

export function verifyWebhookSignature(rawJson, providedSig) {
  if (!providedSig || typeof providedSig !== 'string') return false;
  const expected = signWebhookPayload(rawJson);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(providedSig.replace(/^sha256=/, ''), 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
