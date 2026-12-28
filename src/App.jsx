import { useEffect, useRef, useState } from 'react';
import {
  Activity, BookOpen, Code2, CreditCard, LogOut, Play, Plus,
  Shield, Terminal, Users, Zap,
} from 'lucide-react';
import { api } from './api.js';
import AuthModal from './components/AuthModal.jsx';
import IdeView from './components/IdeView.jsx';

export default function App() {
  const [view, setView] = useState('landing'); // landing | ide | exercises | team | billing | admin | shared
  const [user, setUser] = useState(null);
  const [workspaces, setWorkspaces] = useState([]);
  const [tenant, setTenant] = useState(null);
  const [plans, setPlans] = useState([]);
  const [exercises, setExercises] = useState([]);
  const [authModal, setAuthModal] = useState(null); // null | 'login' | 'signup'
  const [toast, setToast] = useState('');

  // Workspace / IDE state
  const [projects, setProjects] = useState([]);
  const [activeProject, setActiveProject] = useState(null);
  const [activeFiles, setActiveFiles] = useState([]);
  const [activeFile, setActiveFile] = useState(null);
  const [snapshots, setSnapshots] = useState([]);
  const [code, setCode] = useState('');
  const [stdin, setStdin] = useState('');
  const [jobResult, setJobResult] = useState(null);
  const [tokensPreview, setTokensPreview] = useState([]);
  const [running, setRunning] = useState(false);
  const [activeExercise, setActiveExercise] = useState(null);
  const [gradeResult, setGradeResult] = useState(null);
  const [recentJobs, setRecentJobs] = useState([]);
  const [saveStatus, setSaveStatus] = useState('');
  const [inviteAcceptTok, setInviteAcceptTok] = useState('');
  const [reportForm, setReportForm] = useState({ category: 'support', subject: '', details: '' });
  const [verifyTokenInput, setVerifyTokenInput] = useState('');
  const [printInvoice, setPrintInvoice] = useState(null);
  const [demoCode, setDemoCode] = useState(`#include <stdio.h>
#include <string.h>

struct User {
    int id;
    int score;
};

int main() {
    struct User u;
    u.id = 1;
    u.score = 98;
    char msg[32] = "CodeForge";
    printf("%s len=%d score=%d\\n", msg, strlen(msg), u.score);
    switch (u.id) {
        case 1: printf("Zero-SaaS Active!\\n"); break;
        default: printf("Other\\n");
    }
    return 0;
}`);
  const [demoOut, setDemoOut] = useState(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const autoSaveTimer = useRef(null);
  const skipAutoSaveRef = useRef(true);

  // Team / Billing / Admin
  const [members, setMembers] = useState([]);
  const [invites, setInvites] = useState([]);
  const [inviteForm, setInviteForm] = useState({ email: '', role: 'member' });
  const [newWsName, setNewWsName] = useState('');
  const [usage, setUsage] = useState(null);
  const [adminData, setAdminData] = useState(null);
  const [newProjModal, setNewProjModal] = useState(false);
  const [newProjForm, setNewProjForm] = useState({ name: '', description: '' });
  const [sharedData, setSharedData] = useState(null);

  const showToast = (msg) => {
    setToast(msg);
    window.clearTimeout(window.__cfToast);
    window.__cfToast = window.setTimeout(() => setToast(''), 3000);
  };

  const loadWorkspaceData = async () => {
    const pRes = await api('/projects');
    setProjects(pRes.projects || []);
    if (pRes.projects?.[0]) {
      await openProject(pRes.projects[0].id);
    } else {
      setActiveProject(null); setActiveFiles([]); setActiveFile(null); setCode('');
    }
  };

  const openProject = async (projId) => {
    skipAutoSaveRef.current = true;
    const res = await api(`/projects/${projId}`);
    setActiveProject(res.project);
    setActiveFiles(res.files || []);
    setSnapshots(res.snapshots || []);
    setRecentJobs(res.jobs || []);
    setActiveExercise(null);
    setGradeResult(null);
    setSaveStatus('');
    if (res.files?.[0]) {
      setActiveFile(res.files[0]);
      setCode(res.files[0].content);
    }
    window.setTimeout(() => { skipAutoSaveRef.current = false; }, 100);
  };

  const hydrateSession = async () => {
    const [pl, ex, me] = await Promise.all([
      api('/plans').catch(() => ({ plans: [] })),
      api('/exercises').catch(() => ({ exercises: [] })),
      api('/auth/me').catch(() => ({ user: null, workspaces: [], activeTenant: null })),
    ]);
    setPlans(pl.plans || []);
    setExercises(ex.exercises || []);
    setUser(me.user);
    setWorkspaces(me.workspaces || []);
    setTenant(me.activeTenant);
    if (me.user && me.activeTenant) {
      await loadWorkspaceData();
      if (view === 'landing') setView('ide');
    }
  };

  useEffect(() => {
    const shareTok = new URLSearchParams(window.location.search).get('share');
    if (shareTok) {
      api(`/share/${shareTok}`)
        .then((d) => { setSharedData(d); setView('shared'); })
        .catch(() => showToast('Shared link expired or revoked.'));
    }
    void hydrateSession();
  }, []);

  const loadTabData = async (nextView) => {
    setView(nextView);
    if (!user) return;
    try {
      if (nextView === 'team') {
        const res = await api('/tenants/members');
        setMembers(res.members || []);
        setInvites(res.invites || []);
      } else if (nextView === 'billing') {
        const u = await api('/usage/summary');
        setUsage(u);
      } else if (nextView === 'admin') {
        const a = await api('/admin/overview');
        setAdminData(a);
      }
    } catch (e) { showToast(e.message); }
  };

  // Debounced IDE Autosave (FR-WSP-002!)
  useEffect(() => {
    if (skipAutoSaveRef.current || !activeProject || !activeFile || activeExercise) return undefined;
    if (tenant?.role === 'viewer') return undefined;
    if (code === activeFile.content) return undefined;
    setSaveStatus('Saving...');
    window.clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = window.setTimeout(async () => {
      try {
        const res = await api(`/projects/${activeProject.id}/files`, {
          method: 'PUT',
          body: { file_path: activeFile.file_path, content: code },
        });
        setActiveFile(res.file);
        setActiveFiles((arr) => arr.map((f) => (f.id === res.file.id ? res.file : f)));
        setSaveStatus(`Saved ✓ v${res.file.version_num}`);
      } catch {
        setSaveStatus('Save failed');
      }
    }, 1500);
    return () => window.clearTimeout(autoSaveTimer.current);
  }, [code]);

  const handleRenameProject = async () => {
    if (!activeProject) return;
    const next = window.prompt('Rename project:', activeProject.name);
    if (!next || next.trim().length < 2) return;
    try {
      await api(`/projects/${activeProject.id}`, { method: 'PATCH', body: { name: next.trim() } });
      await loadWorkspaceData();
      await openProject(activeProject.id);
      showToast('Project renamed!');
    } catch (e) { showToast(e.message); }
  };

  const handleDuplicateProject = async () => {
    if (!activeProject) return;
    try {
      const res = await api(`/projects/${activeProject.id}/duplicate`, { method: 'POST' });
      await loadWorkspaceData();
      await openProject(res.project.id);
      showToast(`Duplicated: ${res.project.name}`);
    } catch (e) { showToast(e.message); }
  };

  const handleDeleteFile = async (f) => {
    if (!activeProject || !window.confirm(`Delete file ${f.file_path}?`)) return;
    try {
      await api(`/projects/${activeProject.id}/files/${f.id}`, { method: 'DELETE' });
      await openProject(activeProject.id);
      showToast(`Deleted ${f.file_path}`);
    } catch (e) { showToast(e.message); }
  };

  const handleRestoreSnapshot = async (s) => {
    if (!activeProject || !window.confirm(`Restore snapshot "${s.label}"?`)) return;
    try {
      await api(`/projects/${activeProject.id}/snapshots/${s.id}/restore`, { method: 'POST' });
      await openProject(activeProject.id);
      showToast('Snapshot restored!');
    } catch (e) { showToast(e.message); }
  };

  const handleAcceptInvite = async (e) => {
    e.preventDefault();
    try {
      const res = await api('/tenants/invites/accept', { method: 'POST', body: { invite_token: inviteAcceptTok } });
      setInviteAcceptTok('');
      await hydrateSession();
      await loadTabData('team');
      showToast(`Joined ${res.tenant_name} as ${res.role}!`);
    } catch (e2) { showToast(e2.message); }
  };

  const handleExportWorkspace = async () => {
    try {
      const data = await api('/tenants/export.json');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `codeforge-${tenant?.slug || 'workspace'}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Workspace JSON exported!');
    } catch (e) { showToast(e.message); }
  };

  const handleVerifyEmail = async () => {
    try {
      const tok = verifyTokenInput.trim() || (await api('/auth/resend-verify', { method: 'POST' })).dev_verify_token;
      await api('/auth/verify-email', { method: 'POST', body: { token: tok } });
      setVerifyTokenInput('');
      await hydrateSession();
      showToast('Email verified ✓');
    } catch (e) { showToast(e.message); }
  };

  const handleSubmitReport = async (e) => {
    e.preventDefault();
    try {
      await api('/reports', { method: 'POST', body: reportForm });
      setReportForm({ category: 'support', subject: '', details: '' });
      showToast('Support / abuse ticket submitted!');
    } catch (e2) { showToast(e2.message); }
  };

  const handleDeleteWorkspace = async () => {
    if (!window.confirm(`Permanently delete workspace "${tenant?.name}" and ALL its projects?`)) return;
    try {
      await api('/tenants/current', { method: 'DELETE' });
      await hydrateSession();
      showToast('Workspace deleted.');
    } catch (e) { showToast(e.message); }
  };

  const handleDeleteAccount = async () => {
    if (!window.confirm('Permanently delete your CodeForge account? This cannot be undone.')) return;
    try {
      await api('/auth/me', { method: 'DELETE' });
      setUser(null); setTenant(null); setWorkspaces([]); setProjects([]); setView('landing');
      showToast('Account permanently deleted.');
    } catch (e) { showToast(e.message); }
  };

  const runPublicDemo = async () => {
    setDemoBusy(true);
    try {
      const res = await api('/demo/run', { method: 'POST', body: { source: demoCode } });
      setDemoOut(res.result);
    } catch (e) {
      setDemoOut({ status: 'error', stderr: e.message, stdout: '', execMs: 0, exitCode: 1 });
    } finally {
      setDemoBusy(false);
    }
  };

  const handleRun = async () => {
    if (!user) return setAuthModal('login');
    setRunning(true);
    try {
      const res = await api('/jobs/compile-run', {
        method: 'POST',
        body: {
          project_id: activeProject?.id || null,
          entry_file: activeFile?.file_path || 'main.c',
          source: code,
          stdin,
        },
      });
      setJobResult(res.job);
      setTokensPreview(res.tokens_preview || []);
      if (res.quota) {
        setTenant((t) => t ? { ...t, runs_used_month: res.quota.used, monthly_runs: res.quota.limit } : t);
      }
      setRecentJobs((arr) => [res.job, ...arr].slice(0, 15));
      showToast(res.job.status === 'succeeded' ? `Run OK (${res.job.exec_ms} ms)` : `Status: ${res.job.status}`);
    } catch (e) {
      showToast(e.message);
    } finally {
      setRunning(false);
    }
  };

  const handleGrade = async () => {
    if (!activeExercise) return;
    setRunning(true);
    try {
      const res = await api(`/exercises/${activeExercise.slug}/grade`, { method: 'POST', body: { source: code } });
      setGradeResult(res);
      showToast(`${res.passed}/${res.total} tests passed!`);
    } catch (e) { showToast(e.message); } finally { setRunning(false); }
  };

  const handleSaveFile = async () => {
    if (!activeProject || !activeFile) return;
    try {
      const res = await api(`/projects/${activeProject.id}/files`, {
        method: 'PUT',
        body: { file_path: activeFile.file_path, content: code },
      });
      setActiveFile(res.file);
      setActiveFiles((arr) => arr.map((f) => (f.id === res.file.id ? res.file : f)));
      showToast(`Saved ${res.file.file_path} (v${res.file.version_num})`);
    } catch (e) { showToast(e.message); }
  };

  const handleNewFile = async (fileName) => {
    if (!activeProject) return;
    try {
      const res = await api(`/projects/${activeProject.id}/files`, {
        method: 'PUT',
        body: { file_path: fileName, content: `// ${fileName}\n` },
      });
      await openProject(activeProject.id);
      setActiveFile(res.file);
      setCode(res.file.content);
      showToast(`Created ${res.file.file_path}`);
    } catch (e) { showToast(e.message); }
  };

  const handleCreateProject = async (e) => {
    e.preventDefault();
    try {
      const res = await api('/projects', { method: 'POST', body: newProjForm });
      setNewProjModal(false);
      setNewProjForm({ name: '', description: '' });
      await loadWorkspaceData();
      await openProject(res.project.id);
      showToast(`Created project: ${res.project.name}`);
    } catch (e2) { showToast(e2.message); }
  };

  const handleSnapshot = async () => {
    if (!activeProject) return;
    try {
      await handleSaveFile();
      await api(`/projects/${activeProject.id}/snapshots`, { method: 'POST', body: { label: `v${activeFile?.version_num || 1} — ${new Date().toLocaleTimeString()}` } });
      await openProject(activeProject.id);
      showToast('Snapshot created!');
    } catch (e) { showToast(e.message); }
  };

  const handleToggleShare = async () => {
    if (!activeProject) return;
    try {
      const res = await api(`/projects/${activeProject.id}/share`, { method: 'POST', body: { enabled: !activeProject.is_shared } });
      setActiveProject((p) => ({ ...p, ...res.share }));
      if (res.share.is_shared && res.share.share_token) {
        const link = `${window.location.origin}/?share=${res.share.share_token}`;
        await navigator.clipboard?.writeText(link).catch(() => {});
        showToast('Read-only share link copied!');
      } else showToast('Share link revoked.');
    } catch (e) { showToast(e.message); }
  };

  const handleDeleteProject = async () => {
    if (!activeProject || !window.confirm(`Delete project "${activeProject.name}" permanently?`)) return;
    try {
      await api(`/projects/${activeProject.id}`, { method: 'DELETE' });
      await loadWorkspaceData();
      showToast('Project deleted.');
    } catch (e) { showToast(e.message); }
  };

  const handleSwitchTenant = async (tenantId) => {
    try {
      await api('/tenants/switch', { method: 'POST', body: { tenant_id: tenantId } });
      await hydrateSession();
      showToast('Switched workspace.');
    } catch (e) { showToast(e.message); }
  };

  const handleCreateTenant = async (e) => {
    e.preventDefault();
    try {
      await api('/tenants', { method: 'POST', body: { name: newWsName } });
      setNewWsName('');
      await hydrateSession();
      await loadTabData('team');
      showToast('New workspace created!');
    } catch (e2) { showToast(e2.message); }
  };

  const handleInvite = async (e) => {
    e.preventDefault();
    try {
      await api('/tenants/invites', { method: 'POST', body: inviteForm });
      setInviteForm({ email: '', role: 'member' });
      await loadTabData('team');
      showToast('Member invite created!');
    } catch (e2) { showToast(e2.message); }
  };

  const handleUpgradePlan = async (planCode) => {
    try {
      const res = await api('/billing/checkout', { method: 'POST', body: { plan_code: planCode } });
      showToast(res.message);
      await hydrateSession();
      await loadTabData('billing');
    } catch (e) { showToast(e.message); }
  };

  const handleKillSwitch = async (paused) => {
    try {
      await api('/admin/kill-switch', { method: 'PATCH', body: { paused, reason: paused ? 'Scheduled maintenance' : '' } });
      await loadTabData('admin');
      showToast(paused ? 'Execution paused globally.' : 'Execution resumed.');
    } catch (e) { showToast(e.message); }
  };

  const handleTenantStatus = async (id, status) => {
    try {
      await api(`/admin/tenants/${id}/status`, { method: 'PATCH', body: { status } });
      await loadTabData('admin');
      showToast(`Tenant marked ${status}.`);
    } catch (e) { showToast(e.message); }
  };

  const logout = async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    setUser(null); setTenant(null); setWorkspaces([]); setProjects([]); setView('landing');
    showToast('Signed out.');
  };

  const isOwner = tenant?.role === 'owner';
  const canEdit = tenant?.role === 'owner' || tenant?.role === 'member';
  const isPlatformAdmin = ['platform_admin', 'support'].includes(user?.platform_role);

  return (
    <div className="app-root">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand" onClick={() => setView(user ? 'ide' : 'landing')}>
          <img src="/icon.svg" alt="CodeForge" className="brand-logo-img" />
          <span>CodeForge</span>
          <span className="badge" style={{ fontSize: 10 }}>Zero-SaaS</span>
        </div>

        <nav className="nav-tabs">
          {user && (
            <>
              <button type="button" className={`nav-btn ${view === 'ide' ? 'active' : ''}`} onClick={() => setView('ide')}><Code2 size={14} /> IDE</button>
              <button type="button" className={`nav-btn ${view === 'exercises' ? 'active' : ''}`} onClick={() => setView('exercises')}><BookOpen size={14} /> Exercises</button>
              <button type="button" className={`nav-btn ${view === 'team' ? 'active' : ''}`} onClick={() => void loadTabData('team')}><Users size={14} /> Team</button>
              <button type="button" className={`nav-btn ${view === 'billing' ? 'active' : ''}`} onClick={() => void loadTabData('billing')}><CreditCard size={14} /> Usage &amp; Billing</button>
              {isPlatformAdmin && (
                <button type="button" className={`nav-btn ${view === 'admin' ? 'active' : ''}`} onClick={() => void loadTabData('admin')}><Shield size={14} /> Admin</button>
              )}
            </>
          )}
        </nav>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {user && tenant && (
            <select
              value={tenant.id}
              onChange={(e) => void handleSwitchTenant(e.target.value)}
              style={{ padding: '5px 8px', borderRadius: 7, background: '#0f172a', color: '#93c5fd', border: '1px solid #334155', fontSize: 12, fontWeight: 700 }}
              title="Active Workspace"
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>{w.name} ({w.role})</option>
              ))}
            </select>
          )}
          {user ? (
            <button type="button" className="btn btn-sm" onClick={logout} title="Sign Out"><LogOut size={13} /> Logout</button>
          ) : (
            <>
              <button type="button" className="btn btn-sm" onClick={() => setAuthModal('login')}>Sign In</button>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => setAuthModal('signup')}>Get Started Free</button>
            </>
          )}
        </div>
      </header>

      {/* Public Read-Only Shared Project */}
      {view === 'shared' && sharedData && (
        <div className="section-wrap">
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <div>
                <h2>{sharedData.project.name}</h2>
                <p>Read-only snapshot shared from <b>{sharedData.project.workspace_name}</b></p>
              </div>
              <button type="button" className="btn btn-primary" onClick={() => setView('landing')}>Back to CodeForge</button>
            </div>
            {(sharedData.files || []).map((f) => (
              <div key={f.file_path} style={{ marginTop: 10 }}>
                <span className="badge">{f.file_path}</span>
                <pre className="out-box" style={{ marginTop: 6 }}>{f.content}</pre>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Public Landing Page */}
      {view === 'landing' && (
        <>
          <section className="hero">
            <div>
              <div className="badge-row">
                <span className="badge">Zero-Based Multi-Tenant SaaS</span>
                <span className="badge green">Pure-JS C99/C11 Compiler Engine</span>
              </div>
              <h1>Compile &amp; Learn <span>C Code</span> Inside an Isolated Cloud IDE.</h1>
              <p>
                Write C programs, inspect live Lexer tokens, AST, 3-Address IR, and plain-English diagnostics,
                and run inside a bounded sandbox with atomic quotas, team RBAC, and HMAC-verified billing.
              </p>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-primary" style={{ padding: '11px 20px', fontSize: 14.5 }} onClick={() => setAuthModal('signup')}>
                  <Play size={15} fill="currentColor" /> Launch Free Workspace
                </button>
                <button type="button" className="btn" style={{ padding: '11px 18px', fontSize: 14.5 }} onClick={() => setAuthModal('login')}>
                  Try Demo Login
                </button>
              </div>
            </div>

            <div className="code-preview">
              <div className="code-preview-bar">
                <div className="dots"><i style={{ background: '#ef4444' }} /><i style={{ background: '#f59e0b' }} /><i style={{ background: '#10b981' }} />demo.c — Live Public Sandbox</div>
                <button type="button" className="btn btn-sm btn-green" style={{ padding: '3px 10px', fontSize: 11 }} disabled={demoBusy} onClick={() => void runPublicDemo()}>
                  <Play size={11} fill="currentColor" /> {demoBusy ? 'Running...' : 'Run Demo'}
                </button>
              </div>
              <textarea
                value={demoCode}
                onChange={(e) => setDemoCode(e.target.value)}
                spellCheck={false}
                rows={13}
                style={{ width: '100%', background: '#070d1a', color: '#e2e8f0', border: 'none', outline: 'none', padding: '12px 14px', fontFamily: 'var(--mono)', fontSize: 12.2, lineHeight: 1.5, resize: 'vertical' }}
              />
              <div style={{ borderTop: '1px solid #1e293b', background: '#040812', padding: '9px 12px', fontFamily: 'var(--mono)', fontSize: 12, color: demoOut?.status === 'succeeded' ? '#6ee7b7' : demoOut ? '#fca5a5' : '#64748b' }}>
                {demoOut
                  ? (demoOut.stdout || demoOut.stderr || '(no output)')
                  : 'Click "Run Demo" to compile struct, switch & string.h right in the browser without login!'}
              </div>
            </div>
          </section>

          <section className="section-wrap">
            <div className="grid-3">
              <div className="card"><h3><Terminal size={15} color="#60a5fa" /> Real Compiler Pipeline</h3><p>Preprocess &rarr; Lex &rarr; Parse/AST &rarr; 3-Address IR &rarr; Safe Bounded VM. Zero host OS execution.</p></div>
              <div className="card"><h3><Shield size={15} color="#10b981" /> Zero-Trust Multi-Tenancy</h3><p>Every project, file, job, and quota check enforces server-derived <code>tenant_id</code> and RBAC.</p></div>
              <div className="card"><h3><Zap size={15} color="#f59e0b" /> Quotas &amp; Billing Ready</h3><p>Atomic pre-run credit reservation, HMAC-verified idempotent webhooks, and append-only audit logs.</p></div>
            </div>

            <h2 style={{ margin: '32px 0 12px', fontSize: 22 }}>Transparent SaaS Plans</h2>
            <div className="grid-4">
              {plans.map((p) => (
                <div key={p.code} className="card" style={{ borderColor: p.code === 'pro' ? '#3b82f6' : undefined }}>
                  <span className="badge">{p.code.toUpperCase()}</span>
                  <h3 style={{ marginTop: 8 }}>{p.name}</h3>
                  <div style={{ fontSize: 26, fontWeight: 900, margin: '6px 0' }}>${(p.price_cents / 100).toFixed(0)}<small style={{ fontSize: 12, color: '#94a3b8' }}>/mo</small></div>
                  <p>{p.monthly_runs.toLocaleString()} runs/mo &bull; {p.max_seats} seats &bull; {p.max_storage_mb} MB storage</p>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      {/* Email Verification Banner (FR-IDN-002!) */}
      {user && !user.email_verified && (
        <div style={{ background: 'rgba(245,158,11,0.16)', borderBottom: '1px solid #f59e0b', padding: '6px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, fontSize: 12.5 }}>
          <span style={{ color: '#fde68a' }}>Please verify your email (<b>{user.email}</b>) to unlock full workspace security.</span>
          <button type="button" className="btn btn-sm btn-amber" onClick={() => void handleVerifyEmail()}>Verify Email Now</button>
        </div>
      )}

      {/* Main IDE View */}
      {view === 'ide' && user && (
        <IdeView
          projects={projects}
          activeProject={activeProject}
          activeFiles={activeFiles}
          activeFile={activeFile}
          snapshots={snapshots}
          recentJobs={recentJobs}
          code={code}
          setCode={setCode}
          stdin={stdin}
          setStdin={setStdin}
          jobResult={jobResult}
          tokensPreview={tokensPreview}
          running={running}
          saveStatus={saveStatus}
          activeExercise={activeExercise}
          gradeResult={gradeResult}
          onSelectProject={(id) => void openProject(id)}
          onSelectFile={(f) => { skipAutoSaveRef.current = true; setActiveFile(f); setCode(f.content); window.setTimeout(() => { skipAutoSaveRef.current = false; }, 100); }}
          onNewProject={() => setNewProjModal(true)}
          onRenameProject={() => void handleRenameProject()}
          onDuplicateProject={() => void handleDuplicateProject()}
          onNewFile={(name) => void handleNewFile(name)}
          onDeleteFile={(f) => void handleDeleteFile(f)}
          onSaveFile={() => void handleSaveFile()}
          onSnapshot={() => void handleSnapshot()}
          onRestoreSnapshot={(s) => void handleRestoreSnapshot(s)}
          onToggleShare={() => void handleToggleShare()}
          onDeleteProject={() => void handleDeleteProject()}
          onRun={handleRun}
          onGrade={() => void handleGrade()}
          canEdit={canEdit}
          canDelete={isOwner}
        />
      )}

      {/* Exercises View */}
      {view === 'exercises' && user && (
        <div className="section-wrap">
          <h2 style={{ marginBottom: 14 }}>C Practice Exercises (Automated Grading)</h2>
          <div className="grid-2">
            {exercises.map((ex) => (
              <div key={ex.id} className="card" style={{ display: 'grid', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h3>{ex.title}</h3>
                  <span className={`badge ${ex.difficulty === 'Beginner' ? 'green' : 'amber'}`}>{ex.difficulty}</span>
                </div>
                <p>{ex.prompt}</p>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ justifySelf: 'start' }}
                  onClick={() => {
                    setActiveExercise(ex);
                    setGradeResult(null);
                    setCode(ex.starter_code);
                    setStdin(ex.tests_json?.[0]?.stdin || '');
                    setView('ide');
                  }}
                >
                  Open in IDE ({ex.tests_json?.length || 0} Tests)
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Team & RBAC View */}
      {view === 'team' && user && (
        <div className="section-wrap" style={{ display: 'grid', gap: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h2>Workspace: {tenant?.name}</h2>
              <p style={{ color: '#94a3b8', fontSize: 13 }}>Role: <b>{tenant?.role}</b> &bull; Plan: <b>{tenant?.plan_name}</b> &bull; Max Seats: {tenant?.max_seats}</p>
            </div>
            <form onSubmit={handleCreateTenant} style={{ display: 'flex', gap: 6 }}>
              <input value={newWsName} onChange={(e) => setNewWsName(e.target.value)} placeholder="New workspace name" required style={{ padding: '7px 10px', borderRadius: 8, background: '#070d1a', border: '1px solid #334155', color: '#fff' }} />
              <button className="btn btn-primary btn-sm"><Plus size={14} /> Create Workspace</button>
            </form>
          </div>

          <div className="card">
            <h3>Active Members ({members.length})</h3>
            <div className="table-wrap" style={{ marginTop: 8 }}>
              <table>
                <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Joined</th></tr></thead>
                <tbody>
                  {members.map((m) => (
                    <tr key={m.id}>
                      <td><b>{m.display_name}</b></td>
                      <td>{m.email}</td>
                      <td>
                        {isOwner && m.id !== user.id ? (
                          <select
                            value={m.role}
                            onChange={async (e) => {
                              try {
                                await api(`/tenants/members/${m.id}/role`, { method: 'PATCH', body: { role: e.target.value } });
                                await loadTabData('team'); showToast('Role updated!');
                              } catch (err) { showToast(err.message); }
                            }}
                            style={{ padding: '4px 6px', borderRadius: 6, background: '#070d1a', color: '#93c5fd', border: '1px solid #334155', fontSize: 12 }}
                          >
                            <option value="owner">owner</option>
                            <option value="member">member</option>
                            <option value="viewer">viewer</option>
                          </select>
                        ) : (
                          <span className={`badge ${m.role === 'owner' ? 'amber' : ''}`}>{m.role}</span>
                        )}
                      </td>
                      <td style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span>{new Date(m.created_at).toLocaleDateString()}</span>
                        {isOwner && m.id !== user.id && (
                          <button type="button" className="btn btn-sm btn-danger" style={{ padding: '2px 7px' }} onClick={async () => {
                            if (!window.confirm(`Remove ${m.display_name}?`)) return;
                            try { await api(`/tenants/members/${m.id}`, { method: 'DELETE' }); await loadTabData('team'); showToast('Removed!'); } catch (err) { showToast(err.message); }
                          }}>Remove</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <h3>Join a Workspace via Invite Token</h3>
            <form onSubmit={handleAcceptInvite} style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <input value={inviteAcceptTok} onChange={(e) => setInviteAcceptTok(e.target.value)} placeholder="Paste invite token" required style={{ flex: 1, padding: '8px 10px', borderRadius: 8, background: '#070d1a', border: '1px solid #334155', color: '#fff' }} />
              <button className="btn btn-green btn-sm">Accept Invite</button>
            </form>
          </div>

          {isOwner && (
            <div className="card">
              <h3>Invite Team Member</h3>
              <form onSubmit={handleInvite} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                <input required type="email" value={inviteForm.email} onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })} placeholder="colleague@company.com" style={{ flex: 1, minWidth: 220, padding: '8px 10px', borderRadius: 8, background: '#070d1a', border: '1px solid #334155', color: '#fff' }} />
                <select value={inviteForm.role} onChange={(e) => setInviteForm({ ...inviteForm, role: e.target.value })} style={{ padding: '8px 10px', borderRadius: 8, background: '#070d1a', border: '1px solid #334155', color: '#fff' }}>
                  <option value="member">Member (Read/Write/Run)</option>
                  <option value="viewer">Viewer (Read/Run)</option>
                </select>
                <button className="btn btn-green">Send Invite</button>
              </form>
              {invites.length > 0 && (
                <div style={{ marginTop: 10, display: 'grid', gap: 5 }}>
                  {invites.map((inv) => (
                    <div key={inv.id} style={{ fontSize: 12, color: '#cbd5e1', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '6px 8px', background: '#070d1a', borderRadius: 6, flexWrap: 'wrap' }}>
                      <span>{inv.email} ({inv.role}) &bull; Token: <code>{inv.invite_token}</code></span>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span className="badge amber">{inv.status}</span>
                        {inv.status === 'pending' && (
                          <button type="button" className="btn btn-sm btn-danger" style={{ padding: '2px 7px' }} onClick={async () => {
                            await api(`/tenants/invites/${inv.id}/revoke`, { method: 'PATCH' });
                            await loadTabData('team'); showToast('Invite revoked.');
                          }}>Revoke</button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Support / Abuse Report + GDPR Data Export / Delete (AC-12!) */}
          <div className="grid-2">
            <div className="card">
              <h3>Submit Support / Abuse Ticket</h3>
              <form onSubmit={handleSubmitReport} style={{ display: 'grid', gap: 8, marginTop: 8 }}>
                <select value={reportForm.category} onChange={(e) => setReportForm({ ...reportForm, category: e.target.value })} style={{ padding: '7px 10px', borderRadius: 8, background: '#070d1a', border: '1px solid #334155', color: '#fff' }}>
                  <option value="support">Support</option><option value="bug">Bug</option><option value="abuse">Abuse</option><option value="security">Security</option><option value="billing">Billing</option>
                </select>
                <input required placeholder="Subject" value={reportForm.subject} onChange={(e) => setReportForm({ ...reportForm, subject: e.target.value })} style={{ padding: '7px 10px', borderRadius: 8, background: '#070d1a', border: '1px solid #334155', color: '#fff' }} />
                <textarea rows={2} required placeholder="Describe issue or report..." value={reportForm.details} onChange={(e) => setReportForm({ ...reportForm, details: e.target.value })} style={{ padding: '7px 10px', borderRadius: 8, background: '#070d1a', border: '1px solid #334155', color: '#fff' }} />
                <button className="btn btn-primary btn-sm">Submit Ticket</button>
              </form>
            </div>
            <div className="card" style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
              <h3>Data Governance &amp; GDPR (AC-12)</h3>
              <p>Export all workspace projects, source files, snapshots, compile logs, and billing records as JSON, or permanently delete data.</p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {isOwner && <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleExportWorkspace()}>Export Workspace JSON</button>}
                {isOwner && <button type="button" className="btn btn-danger btn-sm" onClick={() => void handleDeleteWorkspace()}>Delete Workspace</button>}
                <button type="button" className="btn btn-danger btn-sm" onClick={() => void handleDeleteAccount()}>Delete My Account</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Usage & Billing View */}
      {view === 'billing' && user && usage && (
        <div className="section-wrap" style={{ display: 'grid', gap: 16 }}>
          <div className="grid-3">
            <div className="stat-card">
              <small>Monthly Compile Runs ({usage.period})</small>
              <b>{usage.runs_used} / {usage.runs_limit}</b>
              <div className="quota-bar"><div className={`quota-fill ${usage.runs_used / usage.runs_limit > 0.8 ? 'warn' : ''}`} style={{ width: `${Math.min(100, (usage.runs_used / Math.max(1, usage.runs_limit)) * 100)}%` }} /></div>
            </div>
            <div className="stat-card">
              <small>Active Plan</small>
              <b>{usage.plan_name}</b>
              <span className="badge green" style={{ marginTop: 6 }}>{usage.subscription_status}</span>
            </div>
            <div className="stat-card">
              <small>Source Storage Used</small>
              <b>{(usage.storage_bytes / 1024).toFixed(1)} KB</b>
              <p style={{ fontSize: 11.5, color: '#94a3b8' }}>Limit: {usage.storage_limit_mb} MB</p>
            </div>
          </div>

          <div className="card">
            <h3>Plans &amp; Instant Upgrade (HMAC-Verified Webhook Flow)</h3>
            <div className="grid-4" style={{ marginTop: 10 }}>
              {plans.map((p) => {
                const isCur = p.code === usage.plan_code;
                return (
                  <div key={p.code} className="card" style={{ borderColor: isCur ? '#10b981' : undefined, display: 'grid', gap: 6 }}>
                    <b>{p.name}</b>
                    <div style={{ fontSize: 22, fontWeight: 900 }}>${(p.price_cents / 100).toFixed(0)}/mo</div>
                    <small style={{ color: '#94a3b8' }}>{p.monthly_runs.toLocaleString()} runs &bull; {p.max_seats} seats</small>
                    <button type="button" className={`btn btn-sm ${isCur ? 'btn-green' : 'btn-primary'}`} disabled={isCur || !isOwner} onClick={() => void handleUpgradePlan(p.code)}>
                      {isCur ? 'Current Plan' : isOwner ? 'Switch Plan' : 'Owner Only'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="card">
            <h3>Recent Compile Usage Meter</h3>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 84, marginTop: 10, padding: '8px 10px', background: '#070d1a', borderRadius: 8, border: '1px solid #1e293b' }}>
              {(usage.records || []).slice(0, 14).reverse().map((rec) => (
                <div key={rec.id} title={`${rec.metric_type}: ${rec.note}`} style={{ flex: 1, background: rec.metric_type === 'credit_refund' ? '#10b981' : '#3b82f6', borderRadius: '4px 4px 0 0', height: `${Math.min(100, Math.max(22, Math.abs(rec.amount) * 35))}%` }} />
              ))}
              {(!usage.records || usage.records.length === 0) && <span style={{ color: '#64748b', fontSize: 12 }}>Run a C program to populate metering bars.</span>}
            </div>
          </div>

          <div className="card">
            <h3>Billing Invoices</h3>
            <div className="table-wrap" style={{ marginTop: 8 }}>
              <table>
                <thead><tr><th>Date</th><th>Plan</th><th>Amount</th><th>Status</th><th>Webhook Ref</th><th>Action</th></tr></thead>
                <tbody>
                  {usage.invoices.length === 0 ? <tr><td colSpan={6} style={{ color: '#64748b' }}>No invoices yet.</td></tr> : usage.invoices.map((inv) => (
                    <tr key={inv.id}>
                      <td>{new Date(inv.created_at).toLocaleString()}</td>
                      <td>{inv.plan_code.toUpperCase()}</td>
                      <td>${(inv.amount_cents / 100).toFixed(2)}</td>
                      <td><span className="badge green">{inv.status}</span></td>
                      <td><code>{inv.provider_ref}</code></td>
                      <td>
                        <button type="button" className="btn btn-sm" style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => setPrintInvoice(inv)}>
                          Print / PDF
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Platform Admin View */}
      {view === 'admin' && user && adminData && (
        <div className="section-wrap" style={{ display: 'grid', gap: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <h2><Activity size={20} color="#60a5fa" /> Platform Operations &amp; Audit Console</h2>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className={`badge ${adminData.kill_switch.paused ? 'red' : 'green'}`}>
                Execution: {adminData.kill_switch.paused ? 'PAUSED' : 'ONLINE'}
              </span>
              {user.platform_role === 'platform_admin' && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm btn-amber"
                    onClick={async () => {
                      try {
                        const r = await api('/admin/cleanup-retention', { method: 'POST' });
                        showToast(`Retention cleanup pruned ${r.deleted_jobs} expired jobs.`);
                        await loadTabData('admin');
                      } catch (e) { showToast(e.message); }
                    }}
                  >
                    Run TTL Cleanup
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${adminData.kill_switch.paused ? 'btn-green' : 'btn-danger'}`}
                    onClick={() => void handleKillSwitch(!adminData.kill_switch.paused)}
                  >
                    {adminData.kill_switch.paused ? 'Resume Execution' : 'Emergency Kill-Switch'}
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="grid-4">
            <div className="stat-card"><small>Users</small><b>{adminData.stats.total_users}</b></div>
            <div className="stat-card"><small>Tenants</small><b>{adminData.stats.total_tenants}</b></div>
            <div className="stat-card"><small>Total Compile Jobs</small><b>{adminData.stats.total_jobs}</b></div>
            <div className="stat-card"><small>Success / Errors</small><b>{adminData.stats.jobs_ok} / {adminData.stats.jobs_err}</b></div>
          </div>

          <div className="card">
            <h3>Tenants Directory</h3>
            <div className="table-wrap" style={{ marginTop: 8 }}>
              <table>
                <thead><tr><th>Workspace</th><th>Plan</th><th>Runs Used</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>
                  {adminData.tenants.map((t) => (
                    <tr key={t.id}>
                      <td><b>{t.name}</b><br /><small style={{ color: '#64748b' }}>{t.slug}</small></td>
                      <td>
                        {user.platform_role === 'platform_admin' ? (
                          <select
                            value={t.plan_code}
                            onChange={async (e) => {
                              await api(`/admin/tenants/${t.id}/plan`, { method: 'PATCH', body: { plan_code: e.target.value } });
                              await loadTabData('admin'); showToast('Plan overridden!');
                            }}
                            style={{ padding: '3px 6px', borderRadius: 6, background: '#070d1a', color: '#93c5fd', border: '1px solid #334155', fontSize: 11.5 }}
                          >
                            <option value="free">FREE</option><option value="pro">PRO</option><option value="team">TEAM</option><option value="enterprise">ENTERPRISE</option>
                          </select>
                        ) : t.plan_code.toUpperCase()}
                      </td>
                      <td>{t.runs_used_month}</td>
                      <td><span className={`badge ${t.status === 'active' ? 'green' : 'red'}`}>{t.status}</span></td>
                      <td>
                        {user.platform_role === 'platform_admin' && (
                          <button type="button" className={`btn btn-sm ${t.status === 'active' ? 'btn-danger' : 'btn-green'}`} onClick={() => void handleTenantStatus(t.id, t.status === 'active' ? 'suspended' : 'active')}>
                            {t.status === 'active' ? 'Suspend' : 'Activate'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <h3>Abuse &amp; Support Tickets ({adminData.reports?.length || 0})</h3>
            <div className="table-wrap" style={{ marginTop: 8 }}>
              <table>
                <thead><tr><th>Category</th><th>Subject &amp; Details</th><th>Reporter</th><th>Status</th><th>Resolve</th></tr></thead>
                <tbody>
                  {(!adminData.reports || adminData.reports.length === 0) ? (
                    <tr><td colSpan={5} style={{ color: '#64748b' }}>No open tickets.</td></tr>
                  ) : adminData.reports.map((r) => (
                    <tr key={r.id}>
                      <td><span className="badge">{r.category}</span></td>
                      <td><b>{r.subject}</b><br /><small style={{ color: '#94a3b8' }}>{r.details}</small></td>
                      <td>{r.reporter_email || '—'}</td>
                      <td><span className={`badge ${r.status === 'open' ? 'amber' : 'green'}`}>{r.status}</span></td>
                      <td style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        {['reviewed', 'actioned', 'dismissed'].map((st) => (
                          <button key={st} type="button" className="btn btn-sm" style={{ padding: '2px 7px', fontSize: 11 }} onClick={async () => {
                            await api(`/admin/reports/${r.id}`, { method: 'PATCH', body: { status: st, resolution_note: `Marked ${st}` } });
                            await loadTabData('admin'); showToast(`Ticket ${st}!`);
                          }}>{st}</button>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <h3>Append-Only Audit Trail (Latest 30)</h3>
            <div className="table-wrap" style={{ marginTop: 8 }}>
              <table>
                <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th>Request ID</th></tr></thead>
                <tbody>
                  {adminData.audit.map((a) => (
                    <tr key={a.id}>
                      <td>{new Date(a.created_at).toLocaleString()}</td>
                      <td>{a.actor_email || 'system'}</td>
                      <td><code>{a.action}</code></td>
                      <td>{a.entity_type}</td>
                      <td><code>{a.request_id || '—'}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* New Project Modal */}
      {newProjModal && (
        <div className="modal-bg" onClick={() => setNewProjModal(false)}>
          <form className="modal-card" onSubmit={handleCreateProject} onClick={(e) => e.stopPropagation()}>
            <h3>Create New C Project</h3>
            <div className="field"><label>Project Name</label><input required value={newProjForm.name} onChange={(e) => setNewProjForm({ ...newProjForm, name: e.target.value })} placeholder="e.g. Prime Checker" /></div>
            <div className="field"><label>Description</label><input value={newProjForm.description} onChange={(e) => setNewProjForm({ ...newProjForm, description: e.target.value })} placeholder="Optional summary" /></div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setNewProjModal(false)}>Cancel</button>
              <button className="btn btn-primary">Create Project</button>
            </div>
          </form>
        </div>
      )}

      {/* Printable SaaS Invoice Modal */}
      {printInvoice && (
        <div className="modal-bg" onClick={() => setPrintInvoice(null)}>
          <div className="modal-card" style={{ width: 'min(520px, 100%)', background: '#ffffff', color: '#0f172a', borderColor: '#1d4ed8' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '2px solid #1d4ed8', paddingBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <img src="/icon.svg" alt="CodeForge" style={{ width: 40, height: 40 }} />
                <div>
                  <h2 style={{ color: '#0f172a', fontSize: 19 }}>CodeForge SaaS Invoice</h2>
                  <small style={{ color: '#475569' }}>Raveen Labs &bull; C Compiler as a Service</small>
                </div>
              </div>
              <span style={{ background: '#dcfce7', color: '#166534', fontWeight: 800, padding: '3px 9px', borderRadius: 6, fontSize: 11 }}>{printInvoice.status.toUpperCase()}</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 12.5 }}>
              <div><small style={{ color: '#64748b', display: 'block' }}>Invoice ID</small><b>{String(printInvoice.id).slice(0, 12).toUpperCase()}</b></div>
              <div><small style={{ color: '#64748b', display: 'block' }}>Date</small><b>{new Date(printInvoice.created_at).toLocaleDateString()}</b></div>
              <div><small style={{ color: '#64748b', display: 'block' }}>Workspace</small><b>{tenant?.name || 'Workspace'}</b></div>
              <div><small style={{ color: '#64748b', display: 'block' }}>Webhook Ref</small><code style={{ color: '#1e40af', background: '#eff6ff' }}>{printInvoice.provider_ref}</code></div>
            </div>
            <div style={{ border: '1px solid #cbd5e1', borderRadius: 8, padding: 12, display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
              <span><b>{printInvoice.plan_code.toUpperCase()} Plan</b> (Monthly Subscription)</span>
              <b>${(printInvoice.amount_cents / 100).toFixed(2)}</b>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" style={{ background: '#f1f5f9', color: '#0f172a', borderColor: '#cbd5e1' }} onClick={() => setPrintInvoice(null)}>Close</button>
              <button type="button" className="btn btn-primary" onClick={() => window.print()}>Print / Save PDF</button>
            </div>
          </div>
        </div>
      )}

      {authModal && (
        <AuthModal initialTab={authModal} onClose={() => setAuthModal(null)} onSuccess={hydrateSession} />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
