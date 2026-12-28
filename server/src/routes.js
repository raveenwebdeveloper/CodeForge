import crypto from 'node:crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import {
  clearSessionCookie, createSession, hashPassword, publicUser,
  requireAuth, requirePlatformRoles, requireTenantRole, resolveSession, verifyPassword,
} from './auth.js';
import { signWebhookPayload, verifyWebhookSignature } from './billingAdapter.js';
import { config } from './config.js';
import { compileAndRunC, tokenizeC } from './cSubsetEngine.js';
import { currentPeriod, pool, writeAudit } from './db.js';
import { createCheckout, getProviderStatus, sendEmail, verifyGoogleIdToken, verifyStripeSignature } from './providers.js';

export const router = express.Router();

const authLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Try again shortly.' },
});

const compileLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Compile rate limit reached. Please wait a few seconds.' },
});

function slugify(name) {
  const base = String(name || 'workspace').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'workspace';
  return `${base}-${crypto.randomBytes(3).toString('hex')}`;
}

async function getKillSwitch() {
  const { rows } = await pool.query(`SELECT value_json FROM platform_settings WHERE key = 'kill_switch'`);
  return rows[0]?.value_json || { paused: false, reason: '' };
}

// ---------- 0.0 PUBLIC HEALTH, PLANS, EXERCISES & SHARED SNIPPETS ----------
router.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    const ks = await getKillSwitch();
    return res.json({ status: 'ok', product: 'CodeForge', compiler_mode: config.COMPILER_MODE, providers: getProviderStatus(), kill_switch: ks });
  } catch (err) {
    return res.status(500).json({ status: 'error', error: err.message });
  }
});

router.get('/plans', async (_req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM plans ORDER BY price_cents ASC');
    return res.json({ plans: rows });
  } catch (err) { return next(err); }
});

router.get('/exercises', async (_req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM exercises ORDER BY difficulty ASC, title ASC');
    return res.json({ exercises: rows });
  } catch (err) { return next(err); }
});

// Public rate-limited Landing Demo Sandbox (no login required, strict 1.5s / 10k steps cap!)
const demoLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demo sandbox rate limit reached (15 runs/min). Sign up free for higher quota!' },
});

router.post('/demo/run', demoLimiter, (req, res) => {
  const source = String(req.body?.source ?? '');
  if (!source.trim()) return res.status(400).json({ error: 'Code cannot be empty.' });
  if (source.length > 8000) return res.status(413).json({ error: 'Demo code limit is 8 KB.' });
  const out = compileAndRunC(source, {
    stdin: String(req.body?.stdin ?? ''),
    maxSteps: 10000,
    maxOutputBytes: 8192,
    maxTimeMs: 1500,
    entryFile: 'demo.c',
  });
  return res.json({ result: out });
});

// Public read-only shared snippet
router.get('/share/:token', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT p.id, p.name, p.description, p.updated_at, t.name AS workspace_name
       FROM projects p JOIN tenants t ON t.id = p.tenant_id
       WHERE p.share_token = $1 AND p.is_shared = true AND p.archived = false`,
      [req.params.token],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Shared project not found or revoked.' });
    const files = await pool.query('SELECT file_path, content, version_num FROM source_files WHERE project_id = $1 ORDER BY file_path ASC', [rows[0].id]);
    return res.json({ project: rows[0], files: files.rows });
  } catch (err) { return next(err); }
});

// Multi-file local header/source bundler (#include "helper.h" — circular-safe!)
function bundleMultiFileSource(entryFile, entrySource, projectFiles = []) {
  const fileMap = new Map(projectFiles.map((f) => [f.file_path, f.content]));
  const included = new Set([entryFile]);
  function expand(code, depth = 0) {
    if (depth > 8) return code;
    return String(code || '').replace(/^\s*#\s*include\s+"([^"]+)"\s*$/gm, (match, incPath) => {
      const clean = incPath.trim();
      if (included.has(clean) || !fileMap.has(clean)) return `/* included or external: ${clean} */`;
      included.add(clean);
      return `/* === BEGIN ${clean} === */\n${expand(fileMap.get(clean), depth + 1)}\n/* === END ${clean} === */`;
    });
  }
  return expand(entrySource, 0);
}

// ---------- 1.0 IDENTITY, AUTH, TENANCY & RBAC ----------
router.get('/auth/me', async (req, res, next) => {
  try {
    const ctx = await resolveSession(req);
    if (!ctx) return res.json({ user: null, workspaces: [], activeTenant: null });
    return res.json({ user: ctx.user, workspaces: ctx.workspaces, activeTenant: ctx.activeTenant });
  } catch (err) { return next(err); }
});

router.post('/auth/register', authLimiter, async (req, res, next) => {
  const client = await pool.connect();
  try {
    const display_name = String(req.body?.display_name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const workspace_name = String(req.body?.workspace_name || `${display_name}'s Workspace`).trim();
    if (display_name.length < 2) return res.status(400).json({ error: 'Display name must be at least 2 characters.' });
    if (!email.includes('@')) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });

    await client.query('BEGIN');
    const exists = await client.query('SELECT 1 FROM users WHERE email = $1', [email]);
    if (exists.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }
    const verifyToken = crypto.randomBytes(16).toString('hex');
    const uIns = await client.query(
      `INSERT INTO users (display_name, email, password_hash, verify_token)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [display_name, email, hashPassword(password), verifyToken],
    );
    const user = uIns.rows[0];
    const tIns = await client.query(
      `INSERT INTO tenants (name, slug, plan_code, owner_user_id, billing_period)
       VALUES ($1,$2,'free',$3,$4) RETURNING *`,
      [workspace_name, slugify(workspace_name), user.id, currentPeriod()],
    );
    const tenant = tIns.rows[0];
    await client.query(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1,$2,'owner')`, [tenant.id, user.id]);
    // Starter project for instant Time-to-Value (BO-001!)
    const pIns = await client.query(
      `INSERT INTO projects (tenant_id, name, description, template_key, created_by)
       VALUES ($1,'Hello World','Starter C project','hello_world',$2) RETURNING id`,
      [tenant.id, user.id],
    );
    await client.query(
      `INSERT INTO source_files (tenant_id, project_id, file_path, content, version_num, updated_by)
       VALUES ($1,$2,'main.c',$3,1,$4)`,
      [tenant.id, pIns.rows[0].id, `#include <stdio.h>\n\nint main() {\n    printf("Hello, ${display_name.replace(/"/g, '')}!\\n");\n    return 0;\n}\n`, user.id],
    );
    await writeAudit(client, { tenantId: tenant.id, actorUserId: user.id, action: 'auth.register', entityType: 'user', entityId: user.id, requestId: req.requestId });
    await client.query('COMMIT');

    await createSession(res, user.id, tenant.id);
    const mail = await sendEmail({
      to: user.email,
      subject: 'Verify your CodeForge email',
      text: `Your CodeForge verification token is: ${verifyToken}`,
    }).catch(() => ({ sent: false, provider: 'dev_preview' }));
    return res.status(201).json({
      user: publicUser(user),
      activeTenantId: tenant.id,
      email_provider: mail.provider,
      ...(mail.sent ? {} : { dev_verify_token: verifyToken }),
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally { client.release(); }
});

router.post('/auth/login', authLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
    const u = rows[0];
    if (!u || !verifyPassword(password, u.password_hash)) {
      await writeAudit(pool, { action: 'auth.login_failed', entityType: 'user', entityId: email, requestId: req.requestId });
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    if (u.status !== 'active') return res.status(403).json({ error: 'Your account is suspended.' });
    const mRes = await pool.query('SELECT tenant_id FROM memberships WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1', [u.id]);
    const activeTenantId = mRes.rows[0]?.tenant_id || null;
    await createSession(res, u.id, activeTenantId);
    await writeAudit(pool, { tenantId: activeTenantId, actorUserId: u.id, action: 'auth.login', entityType: 'user', entityId: u.id, requestId: req.requestId });
    return res.json({ user: publicUser(u), activeTenantId });
  } catch (err) { return next(err); }
});

router.post('/auth/logout', async (req, res) => {
  const ctx = await resolveSession(req).catch(() => null);
  if (ctx?.tokenHash) {
    await pool.query('DELETE FROM app_sessions WHERE token_hash = $1', [ctx.tokenHash]).catch(() => {});
  }
  clearSessionCookie(res);
  return res.json({ ok: true });
});

router.post('/auth/verify-email', async (req, res, next) => {
  try {
    const token = String(req.body?.token || '').trim();
    if (!token) return res.status(400).json({ error: 'Verification token required.' });
    const { rows } = await pool.query(
      `UPDATE users SET email_verified = true, verify_token = NULL, updated_at = now()
       WHERE verify_token = $1 RETURNING *`,
      [token],
    );
    if (!rows[0]) return res.status(400).json({ error: 'Invalid or already-used verification token.' });
    await writeAudit(pool, { actorUserId: rows[0].id, action: 'auth.email_verified', entityType: 'user', entityId: rows[0].id, requestId: req.requestId });
    return res.json({ ok: true, user: publicUser(rows[0]) });
  } catch (err) { return next(err); }
});

router.post('/auth/resend-verify', requireAuth, async (req, res, next) => {
  try {
    const tok = crypto.randomBytes(16).toString('hex');
    await pool.query(`UPDATE users SET verify_token = $1 WHERE id = $2`, [tok, req.user.id]);
    return res.json({ ok: true, dev_verify_token: tok });
  } catch (err) { return next(err); }
});

router.post('/auth/forgot-password', authLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
    if (!rows[0]) return res.json({ ok: true, message: 'If the email exists, a reset token has been generated.' });
    const resetTok = crypto.randomBytes(12).toString('hex');
    await pool.query(
      `UPDATE users SET reset_token = $1, reset_expires_at = now() + interval '30 minutes' WHERE id = $2`,
      [resetTok, rows[0].id],
    );
    await writeAudit(pool, { actorUserId: rows[0].id, action: 'auth.password_reset_requested', entityType: 'user', entityId: rows[0].id, requestId: req.requestId });
    const mail = await sendEmail({
      to: email,
      subject: 'CodeForge Password Reset Token',
      text: `Use this reset token within 30 minutes: ${resetTok}`,
    }).catch(() => ({ sent: false, provider: 'dev_preview' }));
    return res.json({
      ok: true,
      email_provider: mail.provider,
      message: mail.sent ? 'Password reset token sent via email.' : 'Password reset token generated (valid 30 min).',
      ...(mail.sent ? {} : { dev_reset_token: resetTok }),
    });
  } catch (err) { return next(err); }
});

router.post('/auth/reset-password', authLimiter, async (req, res, next) => {
  const client = await pool.connect();
  try {
    const token = String(req.body?.token || '').trim();
    const newPassword = String(req.body?.new_password || '');
    if (!token || newPassword.length < 6) return res.status(400).json({ error: 'Token and password (min 6 chars) required.' });
    await client.query('BEGIN');
    const uRes = await client.query(
      `SELECT id FROM users WHERE reset_token = $1 AND reset_expires_at > now() FOR UPDATE`,
      [token],
    );
    if (!uRes.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Invalid or expired reset token.' });
    }
    const uid = uRes.rows[0].id;
    await client.query(
      `UPDATE users SET password_hash = $1, reset_token = NULL, reset_expires_at = NULL, updated_at = now() WHERE id = $2`,
      [hashPassword(newPassword), uid],
    );
    // Revoke all active sessions on password reset (security baseline!)
    await client.query('DELETE FROM app_sessions WHERE user_id = $1', [uid]);
    await writeAudit(client, { actorUserId: uid, action: 'auth.password_reset', entityType: 'user', entityId: uid, requestId: req.requestId });
    await client.query('COMMIT');
    clearSessionCookie(res);
    return res.json({ ok: true, message: 'Password updated! Please sign in with your new password.' });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally { client.release(); }
});

router.delete('/auth/me', requireAuth, async (req, res, next) => {
  try {
    await writeAudit(pool, { actorUserId: req.user.id, action: 'account.deleted', entityType: 'user', entityId: req.user.id, requestId: req.requestId });
    await pool.query('DELETE FROM users WHERE id = $1', [req.user.id]);
    clearSessionCookie(res);
    return res.json({ ok: true });
  } catch (err) { return next(err); }
});

router.post('/tenants', requireAuth, async (req, res, next) => {
  const client = await pool.connect();
  try {
    const name = String(req.body?.name || '').trim();
    if (name.length < 2) return res.status(400).json({ error: 'Workspace name must be at least 2 characters.' });
    await client.query('BEGIN');
    const tIns = await client.query(
      `INSERT INTO tenants (name, slug, plan_code, owner_user_id, billing_period)
       VALUES ($1,$2,'free',$3,$4) RETURNING *`,
      [name, slugify(name), req.user.id, currentPeriod()],
    );
    await client.query(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1,$2,'owner')`, [tIns.rows[0].id, req.user.id]);
    await client.query(`UPDATE app_sessions SET active_tenant_id = $1 WHERE token_hash = $2`, [tIns.rows[0].id, req.auth.tokenHash]);
    await writeAudit(client, { tenantId: tIns.rows[0].id, actorUserId: req.user.id, action: 'tenant.create', entityType: 'tenant', entityId: tIns.rows[0].id, requestId: req.requestId });
    await client.query('COMMIT');
    return res.status(201).json({ tenant: tIns.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally { client.release(); }
});

router.post('/tenants/switch', requireAuth, async (req, res, next) => {
  try {
    const tenantId = String(req.body?.tenant_id || '');
    const allowed = req.workspaces.some((w) => w.id === tenantId);
    if (!allowed) return res.status(403).json({ error: 'Cross-tenant workspace switch denied.' });
    await pool.query('UPDATE app_sessions SET active_tenant_id = $1 WHERE token_hash = $2', [tenantId, req.auth.tokenHash]);
    return res.json({ ok: true, active_tenant_id: tenantId });
  } catch (err) { return next(err); }
});

router.get('/tenants/members', requireAuth, requireTenantRole('owner', 'member', 'viewer'), async (req, res, next) => {
  try {
    const [members, invites] = await Promise.all([
      pool.query(
        `SELECT u.id, u.display_name, u.email, m.role, m.created_at
         FROM memberships m JOIN users u ON u.id = m.user_id
         WHERE m.tenant_id = $1 ORDER BY m.created_at ASC`,
        [req.tenant.id],
      ),
      pool.query(`SELECT id, email, role, status, invite_token, created_at FROM tenant_invites WHERE tenant_id = $1 ORDER BY created_at DESC`, [req.tenant.id]),
    ]);
    return res.json({ members: members.rows, invites: invites.rows });
  } catch (err) { return next(err); }
});

router.post('/tenants/invites', requireAuth, requireTenantRole('owner'), async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const role = req.body?.role === 'viewer' ? 'viewer' : 'member';
    if (!email.includes('@')) return res.status(400).json({ error: 'Enter a valid email address.' });
    const countRes = await pool.query('SELECT COUNT(*)::int AS c FROM memberships WHERE tenant_id = $1', [req.tenant.id]);
    if (countRes.rows[0].c >= req.tenant.max_seats) {
      return res.status(429).json({ error: `Seat limit reached (${req.tenant.max_seats} on ${req.tenant.plan_name}). Upgrade plan to invite more members.` });
    }
    const token = crypto.randomBytes(12).toString('hex');
    const { rows } = await pool.query(
      `INSERT INTO tenant_invites (tenant_id, email, role, invite_token, invited_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [req.tenant.id, email, role, token, req.user.id],
    );
    await writeAudit(pool, { tenantId: req.tenant.id, actorUserId: req.user.id, action: 'tenant.invite', entityType: 'invite', entityId: rows[0].id, requestId: req.requestId, meta: { email, role } });
    return res.status(201).json({ invite: rows[0] });
  } catch (err) { return next(err); }
});

router.post('/tenants/invites/accept', requireAuth, async (req, res, next) => {
  const client = await pool.connect();
  try {
    const token = String(req.body?.invite_token || '').trim();
    if (!token) return res.status(400).json({ error: 'Invite token required.' });
    await client.query('BEGIN');
    const iRes = await client.query(
      `SELECT i.*, p.max_seats, t.name AS tenant_name
       FROM tenant_invites i
       JOIN tenants t ON t.id = i.tenant_id
       JOIN plans p ON p.code = t.plan_code
       WHERE i.invite_token = $1 AND i.status = 'pending' FOR UPDATE`,
      [token],
    );
    const inv = iRes.rows[0];
    if (!inv) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Invite token not found or already used/revoked.' });
    }
    const cRes = await client.query('SELECT COUNT(*)::int AS c FROM memberships WHERE tenant_id = $1', [inv.tenant_id]);
    if (cRes.rows[0].c >= inv.max_seats) {
      await client.query('ROLLBACK');
      return res.status(429).json({ error: 'Workspace seat limit reached.' });
    }
    await client.query(
      `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [inv.tenant_id, req.user.id, inv.role],
    );
    await client.query(`UPDATE tenant_invites SET status = 'accepted' WHERE id = $1`, [inv.id]);
    await client.query(`UPDATE app_sessions SET active_tenant_id = $1 WHERE token_hash = $2`, [inv.tenant_id, req.auth.tokenHash]);
    await writeAudit(client, { tenantId: inv.tenant_id, actorUserId: req.user.id, action: 'tenant.invite_accepted', entityType: 'invite', entityId: inv.id, requestId: req.requestId });
    await client.query('COMMIT');
    return res.json({ ok: true, tenant_id: inv.tenant_id, tenant_name: inv.tenant_name, role: inv.role });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally { client.release(); }
});

router.patch('/tenants/invites/:id/revoke', requireAuth, requireTenantRole('owner'), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE tenant_invites SET status = 'revoked' WHERE id = $1 AND tenant_id = $2 RETURNING id, status`,
      [req.params.id, req.tenant.id],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Invite not found.' });
    return res.json({ invite: rows[0] });
  } catch (err) { return next(err); }
});

router.patch('/tenants/members/:userId/role', requireAuth, requireTenantRole('owner'), async (req, res, next) => {
  try {
    const nextRole = ['owner', 'member', 'viewer'].includes(req.body?.role) ? req.body.role : 'member';
    if (req.params.userId === req.user.id && nextRole !== 'owner') {
      return res.status(400).json({ error: 'Owner cannot demote themselves directly.' });
    }
    const { rows } = await pool.query(
      `UPDATE memberships SET role = $1 WHERE tenant_id = $2 AND user_id = $3 RETURNING *`,
      [nextRole, req.tenant.id, req.params.userId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Member not found in workspace.' });
    await writeAudit(pool, { tenantId: req.tenant.id, actorUserId: req.user.id, action: 'tenant.role_changed', entityType: 'membership', entityId: req.params.userId, requestId: req.requestId, meta: { role: nextRole } });
    return res.json({ membership: rows[0] });
  } catch (err) { return next(err); }
});

router.delete('/tenants/members/:userId', requireAuth, requireTenantRole('owner'), async (req, res, next) => {
  try {
    if (req.params.userId === req.user.id) return res.status(400).json({ error: 'Cannot remove yourself as owner.' });
    const { rows } = await pool.query(
      `DELETE FROM memberships WHERE tenant_id = $1 AND user_id = $2 RETURNING user_id`,
      [req.tenant.id, req.params.userId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Member not found.' });
    await writeAudit(pool, { tenantId: req.tenant.id, actorUserId: req.user.id, action: 'tenant.member_removed', entityType: 'membership', entityId: req.params.userId, requestId: req.requestId });
    return res.json({ ok: true });
  } catch (err) { return next(err); }
});

// GDPR Workspace Data Export (AC-12!)
router.get('/tenants/export.json', requireAuth, requireTenantRole('owner'), async (req, res, next) => {
  try {
    const [projects, files, snapshots, jobs, usage, invoices] = await Promise.all([
      pool.query('SELECT * FROM projects WHERE tenant_id = $1', [req.tenant.id]),
      pool.query('SELECT * FROM source_files WHERE tenant_id = $1', [req.tenant.id]),
      pool.query('SELECT * FROM file_snapshots WHERE tenant_id = $1', [req.tenant.id]),
      pool.query('SELECT id, request_id, entry_file, status, exit_code, compile_ms, exec_ms, created_at FROM compile_jobs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 200', [req.tenant.id]),
      pool.query('SELECT * FROM usage_records WHERE tenant_id = $1 ORDER BY id DESC LIMIT 200', [req.tenant.id]),
      pool.query('SELECT * FROM billing_invoices WHERE tenant_id = $1', [req.tenant.id]),
    ]);
    await writeAudit(pool, { tenantId: req.tenant.id, actorUserId: req.user.id, action: 'tenant.exported', entityType: 'tenant', entityId: req.tenant.id, requestId: req.requestId });
    return res.json({
      exported_at: new Date().toISOString(),
      workspace: req.tenant,
      projects: projects.rows,
      source_files: files.rows,
      snapshots: snapshots.rows,
      compile_jobs: jobs.rows,
      usage_records: usage.rows,
      invoices: invoices.rows,
    });
  } catch (err) { return next(err); }
});

router.delete('/tenants/current', requireAuth, requireTenantRole('owner'), async (req, res, next) => {
  try {
    await writeAudit(pool, { tenantId: req.tenant.id, actorUserId: req.user.id, action: 'tenant.deleted', entityType: 'tenant', entityId: req.tenant.id, requestId: req.requestId });
    await pool.query('DELETE FROM tenants WHERE id = $1', [req.tenant.id]);
    return res.json({ ok: true });
  } catch (err) { return next(err); }
});

// ---------- 2.0 WORKSPACE PROJECTS, FILES & SNAPSHOTS ----------
router.get('/projects', requireAuth, requireTenantRole('owner', 'member', 'viewer'), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT p.*, (SELECT COUNT(*)::int FROM source_files sf WHERE sf.project_id = p.id) AS file_count
       FROM projects p
       WHERE p.tenant_id = $1 AND p.archived = false
       ORDER BY p.updated_at DESC`,
      [req.tenant.id],
    );
    return res.json({ projects: rows });
  } catch (err) { return next(err); }
});

router.post('/projects', requireAuth, requireTenantRole('owner', 'member'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    const starterCode = String(req.body?.starter_code || `#include <stdio.h>\n\nint main() {\n    printf("Hello from ${name.replace(/"/g, '') || 'CodeForge'}!\\n");\n    return 0;\n}\n`);
    if (name.length < 2) return res.status(400).json({ error: 'Project name required.' });
    await client.query('BEGIN');
    const pIns = await client.query(
      `INSERT INTO projects (tenant_id, name, description, template_key, created_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [req.tenant.id, name, description, String(req.body?.template_key || 'custom'), req.user.id],
    );
    await client.query(
      `INSERT INTO source_files (tenant_id, project_id, file_path, content, version_num, updated_by)
       VALUES ($1,$2,'main.c',$3,1,$4)`,
      [req.tenant.id, pIns.rows[0].id, starterCode, req.user.id],
    );
    await writeAudit(client, { tenantId: req.tenant.id, actorUserId: req.user.id, action: 'project.create', entityType: 'project', entityId: pIns.rows[0].id, requestId: req.requestId });
    await client.query('COMMIT');
    return res.status(201).json({ project: pIns.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally { client.release(); }
});

router.get('/projects/:id', requireAuth, requireTenantRole('owner', 'member', 'viewer'), async (req, res, next) => {
  try {
    const pRes = await pool.query('SELECT * FROM projects WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenant.id]);
    if (!pRes.rows[0]) {
      await writeAudit(pool, { tenantId: req.tenant.id, actorUserId: req.user.id, action: 'cross_tenant.blocked', entityType: 'project', entityId: req.params.id, requestId: req.requestId });
      return res.status(404).json({ error: 'Project not found in active workspace.' });
    }
    const [files, snaps, jobs] = await Promise.all([
      pool.query('SELECT * FROM source_files WHERE project_id = $1 AND tenant_id = $2 ORDER BY file_path ASC', [req.params.id, req.tenant.id]),
      pool.query('SELECT id, label, created_at FROM file_snapshots WHERE project_id = $1 AND tenant_id = $2 ORDER BY created_at DESC LIMIT 12', [req.params.id, req.tenant.id]),
      pool.query('SELECT id, request_id, status, exit_code, compile_ms, exec_ms, steps_executed, created_at FROM compile_jobs WHERE project_id = $1 AND tenant_id = $2 ORDER BY created_at DESC LIMIT 10', [req.params.id, req.tenant.id]),
    ]);
    return res.json({ project: pRes.rows[0], files: files.rows, snapshots: snaps.rows, jobs: jobs.rows });
  } catch (err) { return next(err); }
});

router.put('/projects/:id/files', requireAuth, requireTenantRole('owner', 'member'), async (req, res, next) => {
  try {
    const filePath = String(req.body?.file_path || 'main.c').trim().replace(/[^a-zA-Z0-9._-]/g, '_');
    const content = String(req.body?.content ?? '');
    if (content.length > 200000) return res.status(413).json({ error: 'File exceeds 200 KB MVP limit.' });
    // Enforce plan storage_mb quota (BR-001 / Entitlements!)
    const stRes = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN project_id = $2 AND file_path = $3 THEN 0 ELSE LENGTH(content) END), 0)::int AS used_other
       FROM source_files WHERE tenant_id = $1`,
      [req.tenant.id, req.params.id, filePath],
    );
    const maxBytes = (req.tenant.max_storage_mb || 20) * 1024 * 1024;
    if (stRes.rows[0].used_other + content.length > maxBytes) {
      return res.status(413).json({ error: `Workspace storage limit (${req.tenant.max_storage_mb} MB) exceeded.` });
    }
    const pRes = await pool.query('SELECT 1 FROM projects WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenant.id]);
    if (!pRes.rows[0]) return res.status(404).json({ error: 'Project not found in active workspace.' });
    const { rows } = await pool.query(
      `INSERT INTO source_files (tenant_id, project_id, file_path, content, version_num, updated_by)
       VALUES ($1,$2,$3,$4,1,$5)
       ON CONFLICT (project_id, file_path) DO UPDATE SET
         content = EXCLUDED.content, version_num = source_files.version_num + 1, updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING *`,
      [req.tenant.id, req.params.id, filePath, content, req.user.id],
    );
    await pool.query('UPDATE projects SET updated_at = now() WHERE id = $1', [req.params.id]);
    return res.json({ file: rows[0] });
  } catch (err) { return next(err); }
});

router.post('/projects/:id/snapshots', requireAuth, requireTenantRole('owner', 'member'), async (req, res, next) => {
  try {
    const label = String(req.body?.label || `Snapshot ${new Date().toLocaleTimeString()}`).trim();
    const files = await pool.query('SELECT file_path, content, version_num FROM source_files WHERE project_id = $1 AND tenant_id = $2', [req.params.id, req.tenant.id]);
    if (!files.rows.length) return res.status(404).json({ error: 'No files found to snapshot.' });
    const { rows } = await pool.query(
      `INSERT INTO file_snapshots (tenant_id, project_id, label, files_json, created_by)
       VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING id, label, created_at`,
      [req.tenant.id, req.params.id, label, JSON.stringify(files.rows), req.user.id],
    );
    return res.status(201).json({ snapshot: rows[0] });
  } catch (err) { return next(err); }
});

router.post('/projects/:id/share', requireAuth, requireTenantRole('owner', 'member'), async (req, res, next) => {
  try {
    const enable = Boolean(req.body?.enabled);
    const token = enable ? crypto.randomBytes(8).toString('hex') : null;
    const { rows } = await pool.query(
      `UPDATE projects SET is_shared = $1, share_token = COALESCE($2, CASE WHEN $1 THEN share_token ELSE NULL END), updated_at = now()
       WHERE id = $3 AND tenant_id = $4 RETURNING id, is_shared, share_token`,
      [enable, token, req.params.id, req.tenant.id],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Project not found.' });
    return res.json({ share: rows[0] });
  } catch (err) { return next(err); }
});

router.patch('/projects/:id', requireAuth, requireTenantRole('owner', 'member'), async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    const description = req.body?.description !== undefined ? String(req.body.description).trim() : undefined;
    if (name.length < 2) return res.status(400).json({ error: 'Project name must be at least 2 characters.' });
    const { rows } = await pool.query(
      `UPDATE projects SET name = $1, description = COALESCE($2, description), updated_at = now()
       WHERE id = $3 AND tenant_id = $4 RETURNING *`,
      [name, description ?? null, req.params.id, req.tenant.id],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Project not found.' });
    await writeAudit(pool, { tenantId: req.tenant.id, actorUserId: req.user.id, action: 'project.rename', entityType: 'project', entityId: rows[0].id, requestId: req.requestId });
    return res.json({ project: rows[0] });
  } catch (err) { return next(err); }
});

router.post('/projects/:id/duplicate', requireAuth, requireTenantRole('owner', 'member'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const orig = await client.query('SELECT * FROM projects WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenant.id]);
    if (!orig.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Project not found.' });
    }
    const p = orig.rows[0];
    const pIns = await client.query(
      `INSERT INTO projects (tenant_id, name, description, template_key, created_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [req.tenant.id, `${p.name} (Copy)`, p.description, p.template_key, req.user.id],
    );
    const files = await client.query('SELECT file_path, content FROM source_files WHERE project_id = $1 AND tenant_id = $2', [p.id, req.tenant.id]);
    for (const f of files.rows) {
      await client.query(
        `INSERT INTO source_files (tenant_id, project_id, file_path, content, version_num, updated_by)
         VALUES ($1,$2,$3,$4,1,$5)`,
        [req.tenant.id, pIns.rows[0].id, f.file_path, f.content, req.user.id],
      );
    }
    await client.query('COMMIT');
    return res.status(201).json({ project: pIns.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally { client.release(); }
});

router.post('/projects/:id/snapshots/:snapId/restore', requireAuth, requireTenantRole('owner', 'member'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const sRes = await client.query(
      `SELECT files_json FROM file_snapshots WHERE id = $1 AND project_id = $2 AND tenant_id = $3`,
      [req.params.snapId, req.params.id, req.tenant.id],
    );
    if (!sRes.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Snapshot not found.' });
    }
    const files = Array.isArray(sRes.rows[0].files_json) ? sRes.rows[0].files_json : [];
    for (const f of files) {
      await client.query(
        `INSERT INTO source_files (tenant_id, project_id, file_path, content, version_num, updated_by)
         VALUES ($1,$2,$3,$4,1,$5)
         ON CONFLICT (project_id, file_path) DO UPDATE SET
           content = EXCLUDED.content, version_num = source_files.version_num + 1, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [req.tenant.id, req.params.id, f.file_path, f.content, req.user.id],
      );
    }
    await writeAudit(client, { tenantId: req.tenant.id, actorUserId: req.user.id, action: 'snapshot.restore', entityType: 'project', entityId: req.params.id, requestId: req.requestId });
    await client.query('COMMIT');
    return res.json({ ok: true, restored_files: files.length });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally { client.release(); }
});

router.delete('/projects/:id/files/:fileId', requireAuth, requireTenantRole('owner', 'member'), async (req, res, next) => {
  try {
    const cnt = await pool.query('SELECT COUNT(*)::int AS c FROM source_files WHERE project_id = $1 AND tenant_id = $2', [req.params.id, req.tenant.id]);
    if (cnt.rows[0].c <= 1) return res.status(400).json({ error: 'Cannot delete the last file in a project.' });
    const { rows } = await pool.query('DELETE FROM source_files WHERE id = $1 AND project_id = $2 AND tenant_id = $3 RETURNING id', [req.params.fileId, req.params.id, req.tenant.id]);
    if (!rows[0]) return res.status(404).json({ error: 'File not found.' });
    return res.json({ ok: true });
  } catch (err) { return next(err); }
});

router.delete('/projects/:id', requireAuth, requireTenantRole('owner'), async (req, res, next) => {
  try {
    const { rows } = await pool.query('DELETE FROM projects WHERE id = $1 AND tenant_id = $2 RETURNING id', [req.params.id, req.tenant.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Project not found.' });
    await writeAudit(pool, { tenantId: req.tenant.id, actorUserId: req.user.id, action: 'project.delete', entityType: 'project', entityId: req.params.id, requestId: req.requestId });
    return res.json({ ok: true });
  } catch (err) { return next(err); }
});

// ---------- 3.0–6.0 COMPILE / RUN ENGINE + ATOMIC QUOTA GATE ----------
router.post('/jobs/compile-run', compileLimiter, requireAuth, requireTenantRole('owner', 'member', 'viewer'), async (req, res, next) => {
  const ks = await getKillSwitch();
  if (ks.paused) return res.status(503).json({ error: `Execution temporarily paused by Platform Admin: ${ks.reason || 'Maintenance'}` });

  const client = await pool.connect();
  const requestId = req.requestId || `cf-${crypto.randomBytes(6).toString('hex')}`;
  const period = currentPeriod();
  let jobId = null;

  try {
    const source = String(req.body?.source ?? '');
    const stdinText = String(req.body?.stdin ?? '');
    const entryFile = String(req.body?.entry_file || 'main.c');
    const projectId = req.body?.project_id || null;
    if (!source.trim()) return res.status(400).json({ error: 'Source code cannot be empty.' });
    if (source.length > 200000) return res.status(413).json({ error: 'Source exceeds 200 KB limit.' });

    // 7.1 Atomic Pre-Run Quota Reservation (BR-003!)
    await client.query('BEGIN');
    const tRes = await client.query(
      `SELECT t.id, t.runs_used_month, t.billing_period, t.subscription_status, p.monthly_runs, p.max_time_ms, p.name AS plan_name
       FROM tenants t JOIN plans p ON p.code = t.plan_code
       WHERE t.id = $1 FOR UPDATE`,
      [req.tenant.id],
    );
    const t = tRes.rows[0];
    if (t.subscription_status === 'past_due') {
      await client.query('ROLLBACK');
      return res.status(402).json({ error: 'Workspace subscription is past due. Renew plan to run new jobs (your code remains safe).' });
    }
    const used = t.billing_period === period ? t.runs_used_month : 0;
    if (used >= t.monthly_runs) {
      await client.query('ROLLBACK');
      return res.status(429).json({ error: `Monthly quota reached (${used}/${t.monthly_runs} runs on ${t.plan_name}). Upgrade your plan.` });
    }
    const nextUsed = used + 1;
    await client.query('UPDATE tenants SET runs_used_month = $1, billing_period = $2, updated_at = now() WHERE id = $3', [nextUsed, period, req.tenant.id]);

    const jIns = await client.query(
      `INSERT INTO compile_jobs (request_id, tenant_id, project_id, user_id, entry_file, source_snapshot, stdin_text, compiler_mode, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'running') RETURNING id`,
      [requestId, req.tenant.id, projectId, req.user.id, entryFile, source, stdinText, config.COMPILER_MODE],
    );
    jobId = jIns.rows[0].id;
    await client.query(
      `INSERT INTO usage_records (tenant_id, job_id, metric_type, amount, billing_period, note)
       VALUES ($1,$2,'compile_run',1,$3,$4)`,
      [req.tenant.id, jobId, period, `Run ${entryFile}`],
    );
    await client.query('COMMIT');

    // 5.0 Multi-file #include "helper.h" bundler + safe pure-JS C99/C11 sandbox VM!
    let bundledSource = source;
    if (projectId) {
      const pf = await pool.query('SELECT file_path, content FROM source_files WHERE project_id = $1 AND tenant_id = $2', [projectId, req.tenant.id]);
      bundledSource = bundleMultiFileSource(entryFile, source, pf.rows);
    }

    let result;
    try {
      result = compileAndRunC(bundledSource, {
        stdin: stdinText,
        entryFile,
        maxSteps: config.MAX_EXEC_STEPS,
        maxOutputBytes: config.MAX_OUTPUT_BYTES,
        maxTimeMs: Math.min(t.max_time_ms, 5000),
      });
    } catch (infraErr) {
      // BR-003: Automatically refund 1 run credit on unexpected infra/engine failure!
      await pool.query('UPDATE tenants SET runs_used_month = GREATEST(0, runs_used_month - 1) WHERE id = $1', [req.tenant.id]);
      await pool.query(
        `INSERT INTO usage_records (tenant_id, job_id, metric_type, amount, billing_period, note)
         VALUES ($1,$2,'credit_refund',-1,$3,'Auto-refund: unexpected engine error')`,
        [req.tenant.id, jobId, period],
      );
      await pool.query(`UPDATE compile_jobs SET status = 'failed', stderr_text = $1, completed_at = now() WHERE id = $2`, [String(infraErr?.message || infraErr), jobId]);
      throw infraErr;
    }
    const tokPreview = tokenizeC(bundledSource).tokens.slice(0, 60);

    const upd = await pool.query(
      `UPDATE compile_jobs SET
         status = $1, stdout_text = $2, stderr_text = $3, exit_code = $4,
         diagnostics_json = $5::jsonb, tokens_count = $6, ast_summary_json = $7::jsonb,
         ir_text = $8, compile_ms = $9, exec_ms = $10, steps_executed = $11, completed_at = now()
       WHERE id = $12 RETURNING *`,
      [
        result.status, result.stdout, result.stderr, result.exitCode,
        JSON.stringify(result.diagnostics), result.tokensCount, JSON.stringify(result.astSummary),
        result.irText, result.compileMs, result.execMs, result.stepsExecuted, jobId,
      ],
    );

    return res.json({
      job: upd.rows[0],
      tokens_preview: tokPreview,
      quota: { used: nextUsed, limit: t.monthly_runs, period },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return next(err);
  } finally { client.release(); }
});

// Automated Exercise Test-Case Grader (FR-LRN-001!)
router.post('/exercises/:slug/grade', compileLimiter, requireAuth, requireTenantRole('owner', 'member', 'viewer'), async (req, res, next) => {
  try {
    const exRes = await pool.query('SELECT * FROM exercises WHERE slug = $1', [req.params.slug]);
    const ex = exRes.rows[0];
    if (!ex) return res.status(404).json({ error: 'Exercise not found.' });
    const source = String(req.body?.source ?? '');
    const tests = Array.isArray(ex.tests_json) ? ex.tests_json : [];
    const results = tests.map((tc) => {
      const out = compileAndRunC(source, { stdin: tc.stdin, maxSteps: config.MAX_EXEC_STEPS, maxTimeMs: 3000 });
      const actual = out.stdout.trim();
      const expected = String(tc.expected).trim();
      return {
        name: tc.name,
        stdin: tc.stdin,
        expected,
        actual: out.status === 'succeeded' ? actual : out.stderr,
        passed: out.status === 'succeeded' && actual === expected,
        status: out.status,
      };
    });
    const passedCount = results.filter((r) => r.passed).length;
    return res.json({ exercise: ex.title, passed: passedCount, total: results.length, all_passed: passedCount === results.length, results });
  } catch (err) { return next(err); }
});

router.get('/jobs', requireAuth, requireTenantRole('owner', 'member', 'viewer'), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, request_id, entry_file, status, exit_code, compile_ms, exec_ms, steps_executed, created_at
       FROM compile_jobs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 25`,
      [req.tenant.id],
    );
    return res.json({ jobs: rows });
  } catch (err) { return next(err); }
});

// ---------- 7.0 USAGE, BILLING & HMAC-SIGNED IDEMPOTENT WEBHOOKS ----------
router.get('/usage/summary', requireAuth, requireTenantRole('owner', 'member', 'viewer'), async (req, res, next) => {
  try {
    const period = currentPeriod();
    const [usageRows, invoices, storage] = await Promise.all([
      pool.query('SELECT id, metric_type, amount, note, created_at FROM usage_records WHERE tenant_id = $1 AND billing_period = $2 ORDER BY id DESC LIMIT 25', [req.tenant.id, period]),
      pool.query('SELECT * FROM billing_invoices WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 12', [req.tenant.id]),
      pool.query('SELECT COALESCE(SUM(LENGTH(content)), 0)::int AS bytes FROM source_files WHERE tenant_id = $1', [req.tenant.id]),
    ]);
    return res.json({
      period,
      runs_used: req.tenant.billing_period === period ? req.tenant.runs_used_month : 0,
      runs_limit: req.tenant.monthly_runs,
      storage_bytes: storage.rows[0].bytes,
      storage_limit_mb: req.tenant.max_storage_mb,
      plan_code: req.tenant.plan_code,
      plan_name: req.tenant.plan_name,
      subscription_status: req.tenant.subscription_status,
      records: usageRows.rows,
      invoices: invoices.rows,
    });
  } catch (err) { return next(err); }
});

// Demo Checkout -> Generates HMAC-signed webhook event locally (simulates Stripe/Razorpay!)
router.post('/billing/checkout', requireAuth, requireTenantRole('owner'), async (req, res, next) => {
  try {
    const planCode = String(req.body?.plan_code || '');
    const pRes = await pool.query('SELECT * FROM plans WHERE code = $1', [planCode]);
    const plan = pRes.rows[0];
    if (!plan) return res.status(400).json({ error: 'Invalid plan selected.' });

    const returnUrl = String(req.body?.return_url || config.CORS_ORIGINS[0] || 'http://localhost:5180');
    const checkout = await createCheckout({ tenantId: req.tenant.id, plan, returnUrl });
    if (checkout.mode === 'stripe' || checkout.mode === 'razorpay') {
      return res.json({ ok: true, ...checkout, plan_code: plan.code, message: `Redirecting to ${checkout.mode} checkout...` });
    }

    const eventId = `evt_${crypto.randomBytes(8).toString('hex')}`;
    const payload = JSON.stringify({ event_id: eventId, provider: 'mock_stripe', event_type: 'subscription.updated', tenant_id: req.tenant.id, plan_code: plan.code, amount_cents: plan.price_cents });
    const signature = signWebhookPayload(payload);

    // Apply immediately through our verified webhook helper
    await processVerifiedWebhook(payload, signature, req.user.id);
    return res.json({ ok: true, mode: 'mock_hmac', plan_code: plan.code, event_id: eventId, message: `Upgraded workspace to ${plan.name} (HMAC-verified mock webhook).` });
  } catch (err) { return next(err); }
});

async function processVerifiedWebhook(rawBody, sig, actorUserId = null) {
  if (!verifyWebhookSignature(rawBody, sig)) {
    const err = new Error('Invalid HMAC webhook signature.');
    err.status = 401;
    throw err;
  }
  const evt = JSON.parse(rawBody);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Idempotency guard (BR-006!)
    const ins = await client.query(
      `INSERT INTO webhook_events (event_id, provider, event_type, payload_json)
       VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
      [evt.event_id, evt.provider || 'stripe', evt.event_type || 'subscription.updated', rawBody],
    );
    if (!ins.rows[0]) {
      await client.query('ROLLBACK');
      return { duplicate: true };
    }
    if (evt.tenant_id && evt.plan_code) {
      await client.query(`UPDATE tenants SET plan_code = $1, subscription_status = 'active', updated_at = now() WHERE id = $2`, [evt.plan_code, evt.tenant_id]);
      await client.query(
        `INSERT INTO billing_invoices (tenant_id, plan_code, amount_cents, status, provider_ref)
         VALUES ($1,$2,$3,'paid',$4)`,
        [evt.tenant_id, evt.plan_code, Number(evt.amount_cents || 0), evt.event_id],
      );
      await writeAudit(client, { tenantId: evt.tenant_id, actorUserId, action: 'billing.plan_change', entityType: 'tenant', entityId: evt.tenant_id, meta: { plan_code: evt.plan_code, event_id: evt.event_id } });
    }
    await client.query('COMMIT');
    return { duplicate: false };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally { client.release(); }
}

router.get('/providers/status', (_req, res) => res.json({ providers: getProviderStatus() }));

router.post('/auth/google', authLimiter, async (req, res, next) => {
  try {
    const info = await verifyGoogleIdToken(req.body?.id_token);
    let u = (await pool.query('SELECT * FROM users WHERE email = $1', [info.email])).rows[0];
    if (!u) {
      const randPw = crypto.randomBytes(24).toString('hex');
      u = (await pool.query(
        `INSERT INTO users (display_name, email, password_hash, email_verified) VALUES ($1,$2,$3,true) RETURNING *`,
        [info.name, info.email, hashPassword(randPw)],
      )).rows[0];
      const t = (await pool.query(
        `INSERT INTO tenants (name, slug, plan_code, owner_user_id, billing_period) VALUES ($1,$2,'free',$3,$4) RETURNING id`,
        [`${info.name}'s Workspace`, slugify(info.name), u.id, currentPeriod()],
      )).rows[0];
      await pool.query(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1,$2,'owner')`, [t.id, u.id]);
    }
    const tid = (await pool.query('SELECT tenant_id FROM memberships WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1', [u.id])).rows[0]?.tenant_id || null;
    await createSession(res, u.id, tid);
    return res.json({ user: publicUser(u), activeTenantId: tid });
  } catch (err) { return res.status(400).json({ error: err.message }); }
});

router.post('/webhooks/payments', async (req, res, next) => {
  try {
    const stripeSig = req.headers['stripe-signature'];
    const raw = JSON.stringify(req.body || {});
    if (stripeSig && config.STRIPE_WEBHOOK_SECRET) {
      if (!verifyStripeSignature(raw, stripeSig)) return res.status(401).json({ error: 'Invalid Stripe signature.' });
      const evt = req.body || {};
      const meta = evt?.data?.object?.metadata || {};
      if (meta.tenant_id && meta.plan_code) {
        const mapped = JSON.stringify({ event_id: evt.id || `evt_${Date.now()}`, provider: 'stripe', event_type: evt.type || 'checkout.session.completed', tenant_id: meta.tenant_id, plan_code: meta.plan_code, amount_cents: evt?.data?.object?.amount_total || 0 });
        const out = await processVerifiedWebhook(mapped, signWebhookPayload(mapped));
        return res.json({ received: true, duplicate: out.duplicate });
      }
      return res.json({ received: true, ignored: true });
    }
    const sig = req.headers['x-codeforge-signature'] || stripeSig || '';
    const out = await processVerifiedWebhook(raw, sig);
    return res.json({ received: true, duplicate: out.duplicate });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// ---------- 8.0 SUPPORT / ABUSE REPORTS, PLATFORM ADMIN, KILL-SWITCH & RETENTION ----------
router.post('/reports', requireAuth, async (req, res, next) => {
  try {
    const category = ['abuse', 'security', 'bug', 'billing', 'support'].includes(req.body?.category) ? req.body.category : 'support';
    const subject = String(req.body?.subject || '').trim();
    const details = String(req.body?.details || '').trim();
    if (subject.length < 3 || details.length < 5) return res.status(400).json({ error: 'Enter a subject and details (min 5 chars).' });
    const { rows } = await pool.query(
      `INSERT INTO abuse_reports (tenant_id, reporter_id, category, subject, details)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [req.tenant?.id || null, req.user.id, category, subject, details],
    );
    await writeAudit(pool, { tenantId: req.tenant?.id || null, actorUserId: req.user.id, action: 'report.created', entityType: 'abuse_report', entityId: rows[0].id, requestId: req.requestId });
    return res.status(201).json({ report: rows[0] });
  } catch (err) { return next(err); }
});

router.get('/admin/overview', requireAuth, requirePlatformRoles('platform_admin', 'support'), async (_req, res, next) => {
  try {
    const [stats, tenants, jobs, audit, reports, ks] = await Promise.all([
      pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM users) AS total_users,
          (SELECT COUNT(*)::int FROM tenants) AS total_tenants,
          (SELECT COUNT(*)::int FROM projects) AS total_projects,
          (SELECT COUNT(*)::int FROM compile_jobs) AS total_jobs,
          (SELECT COUNT(*)::int FROM compile_jobs WHERE status = 'succeeded') AS jobs_ok,
          (SELECT COUNT(*)::int FROM compile_jobs WHERE status IN ('compile_error','runtime_error','time_limit')) AS jobs_err,
          (SELECT COUNT(*)::int FROM abuse_reports WHERE status = 'open') AS open_reports
      `),
      pool.query(`SELECT id, name, slug, plan_code, subscription_status, runs_used_month, status, created_at FROM tenants ORDER BY created_at DESC LIMIT 30`),
      pool.query(`SELECT id, request_id, tenant_id, entry_file, status, exit_code, compile_ms, exec_ms, steps_executed, created_at FROM compile_jobs ORDER BY created_at DESC LIMIT 20`),
      pool.query(`SELECT a.*, u.email AS actor_email FROM audit_events a LEFT JOIN users u ON u.id = a.actor_user_id ORDER BY a.id DESC LIMIT 30`),
      pool.query(`SELECT r.*, u.email AS reporter_email FROM abuse_reports r LEFT JOIN users u ON u.id = r.reporter_id ORDER BY r.created_at DESC LIMIT 30`),
      getKillSwitch(),
    ]);
    return res.json({ stats: stats.rows[0], tenants: tenants.rows, recent_jobs: jobs.rows, audit: audit.rows, reports: reports.rows, kill_switch: ks });
  } catch (err) { return next(err); }
});

router.patch('/admin/reports/:id', requireAuth, requirePlatformRoles('platform_admin', 'support'), async (req, res, next) => {
  try {
    const status = ['reviewed', 'actioned', 'dismissed'].includes(req.body?.status) ? req.body.status : 'reviewed';
    const resolution_note = String(req.body?.resolution_note || '').trim();
    const { rows } = await pool.query(
      `UPDATE abuse_reports SET status = $1, resolution_note = $2, reviewed_by = $3, updated_at = now() WHERE id = $4 RETURNING *`,
      [status, resolution_note || null, req.user.id, req.params.id],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Report not found.' });
    await writeAudit(pool, { tenantId: rows[0].tenant_id, actorUserId: req.user.id, action: 'admin.report_resolved', entityType: 'abuse_report', entityId: req.params.id, meta: { status }, requestId: req.requestId });
    return res.json({ report: rows[0] });
  } catch (err) { return next(err); }
});

router.patch('/admin/tenants/:id/plan', requireAuth, requirePlatformRoles('platform_admin'), async (req, res, next) => {
  try {
    const planCode = ['free', 'pro', 'team', 'enterprise'].includes(req.body?.plan_code) ? req.body.plan_code : null;
    if (!planCode) return res.status(400).json({ error: 'Invalid plan code.' });
    const { rows } = await pool.query(`UPDATE tenants SET plan_code = $1, subscription_status = 'active', updated_at = now() WHERE id = $2 RETURNING id, name, plan_code`, [planCode, req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Tenant not found.' });
    await writeAudit(pool, { tenantId: req.params.id, actorUserId: req.user.id, action: 'admin.plan_override', entityType: 'tenant', entityId: req.params.id, meta: { plan_code: planCode }, requestId: req.requestId });
    return res.json({ tenant: rows[0] });
  } catch (err) { return next(err); }
});

// BR-007 TTL Retention Cleanup Job
router.post('/admin/cleanup-retention', requireAuth, requirePlatformRoles('platform_admin'), async (req, res, next) => {
  try {
    const del = await pool.query(`
      DELETE FROM compile_jobs j
      USING tenants t, plans p
      WHERE j.tenant_id = t.id AND t.plan_code = p.code
        AND j.created_at < now() - make_interval(days => p.log_retention_days)
      RETURNING j.id
    `);
    await writeAudit(pool, { actorUserId: req.user.id, action: 'admin.retention_cleanup', entityType: 'compile_jobs', meta: { deleted_count: del.rowCount }, requestId: req.requestId });
    return res.json({ ok: true, deleted_jobs: del.rowCount });
  } catch (err) { return next(err); }
});

router.patch('/admin/kill-switch', requireAuth, requirePlatformRoles('platform_admin'), async (req, res, next) => {
  try {
    const paused = Boolean(req.body?.paused);
    const reason = String(req.body?.reason || '').trim();
    const val = { paused, reason };
    await pool.query(
      `INSERT INTO platform_settings (key, value_json, updated_at) VALUES ('kill_switch', $1::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = now()`,
      [JSON.stringify(val)],
    );
    await writeAudit(pool, { actorUserId: req.user.id, action: 'admin.kill_switch', entityType: 'platform', meta: val, requestId: req.requestId });
    return res.json({ kill_switch: val });
  } catch (err) { return next(err); }
});

router.patch('/admin/tenants/:id/status', requireAuth, requirePlatformRoles('platform_admin'), async (req, res, next) => {
  try {
    const status = req.body?.status === 'suspended' ? 'suspended' : 'active';
    const { rows } = await pool.query(`UPDATE tenants SET status = $1, updated_at = now() WHERE id = $2 RETURNING id, name, status`, [status, req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Tenant not found.' });
    await writeAudit(pool, { tenantId: req.params.id, actorUserId: req.user.id, action: 'admin.tenant_status', entityType: 'tenant', entityId: req.params.id, meta: { status }, requestId: req.requestId });
    return res.json({ tenant: rows[0] });
  } catch (err) { return next(err); }
});
