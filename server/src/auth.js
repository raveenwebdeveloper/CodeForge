import crypto from 'node:crypto';
import { config } from './config.js';
import { pool, writeAudit } from './db.js';

export const SESSION_COOKIE = 'codeforge_sid';

export function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export async function createSession(res, userId, activeTenantId = null) {
  const raw = crypto.randomBytes(32).toString('hex');
  await pool.query(
    `INSERT INTO app_sessions (token_hash, user_id, active_tenant_id, expires_at)
     VALUES ($1,$2,$3, now() + ($4 || ' hours')::interval)`,
    [sha256(raw), userId, activeTenantId, String(config.SESSION_TTL_HOURS)],
  );
  res.cookie(SESSION_COOKIE, raw, {
    httpOnly: true,
    sameSite: config.COOKIE_SAME_SITE,
    secure: config.COOKIE_SECURE,
    maxAge: config.SESSION_TTL_HOURS * 3600 * 1000,
    path: '/',
  });
  return sha256(raw);
}

export function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

export function publicUser(u) {
  if (!u) return null;
  const { password_hash, verify_token, reset_token, ...safe } = u;
  return safe;
}

export async function resolveSession(req) {
  const raw = req.cookies?.[SESSION_COOKIE];
  if (!raw) return null;
  const tokenHash = sha256(raw);
  const { rows } = await pool.query(
    `SELECT u.id, u.display_name, u.email, u.platform_role, u.email_verified, u.status, u.created_at,
            s.active_tenant_id, s.token_hash
     FROM app_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.status = 'active'`,
    [tokenHash],
  );
  if (!rows[0]) return null;
  const user = rows[0];
  const mRes = await pool.query(
    `SELECT t.id, t.name, t.slug, t.plan_code, t.subscription_status, t.runs_used_month, t.billing_period, t.status,
            m.role,
            p.name AS plan_name, p.monthly_runs, p.max_concurrency, p.max_time_ms, p.max_memory_mb, p.max_workspaces, p.max_seats, p.max_storage_mb
     FROM memberships m
     JOIN tenants t ON t.id = m.tenant_id
     JOIN plans p ON p.code = t.plan_code
     WHERE m.user_id = $1
     ORDER BY m.created_at ASC`,
    [user.id],
  );
  const workspaces = mRes.rows;
  let active = workspaces.find((w) => w.id === user.active_tenant_id) || workspaces[0] || null;
  // Support platform admins inspecting workspace metadata without cross-tenant spoofing
  return { user: publicUser(user), workspaces, activeTenant: active, tokenHash };
}

export function requireAuth(req, res, next) {
  resolveSession(req)
    .then((ctx) => {
      if (!ctx) return res.status(401).json({ error: 'Authentication required. Please sign in.' });
      req.auth = ctx;
      req.user = ctx.user;
      req.tenant = ctx.activeTenant;
      req.workspaces = ctx.workspaces;
      return next();
    })
    .catch(next);
}

// Strict Zero-Trust tenant ownership & RBAC guard (BR-001)
export function requireTenantRole(...roles) {
  return (req, res, next) => {
    if (!req.tenant) return res.status(403).json({ error: 'No active workspace selected.' });
    if (req.tenant.status !== 'active') return res.status(403).json({ error: 'This workspace is suspended.' });
    if (!roles.includes(req.tenant.role)) {
      writeAudit(pool, {
        tenantId: req.tenant.id,
        actorUserId: req.user.id,
        action: 'rbac.denied',
        entityType: 'route',
        entityId: req.originalUrl,
        requestId: req.requestId,
        meta: { required: roles, actual: req.tenant.role },
      }).catch(() => {});
      return res.status(403).json({ error: 'Insufficient workspace role for this action.' });
    }
    return next();
  };
}

export function requirePlatformRoles(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user?.platform_role)) {
      return res.status(403).json({ error: 'Platform admin or auditor access required.' });
    }
    return next();
  };
}
