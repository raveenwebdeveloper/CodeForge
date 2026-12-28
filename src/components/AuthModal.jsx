import { useState } from 'react';
import { Eye, EyeOff, X } from 'lucide-react';
import { api } from '../api.js';

export default function AuthModal({ initialTab = 'login', onClose, onSuccess }) {
  const [tab, setTab] = useState(initialTab); // login | signup | forgot | reset
  const [showPwd, setShowPwd] = useState(false);
  const [form, setForm] = useState({
    display_name: '',
    workspace_name: '',
    email: 'owner@codeforge.local',
    password: 'Owner@123',
    token: '',
  });
  const [info, setInfo] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    setInfo('');
    setBusy(true);
    try {
      if (tab === 'login') {
        await api('/auth/login', { method: 'POST', body: { email: form.email, password: form.password } });
        await onSuccess();
        onClose();
      } else if (tab === 'signup') {
        const res = await api('/auth/register', { method: 'POST', body: form });
        if (res.dev_verify_token) {
          setInfo(`Account created! Dev verify token: ${res.dev_verify_token}`);
        }
        await onSuccess();
        onClose();
      } else if (tab === 'forgot') {
        const res = await api('/auth/forgot-password', { method: 'POST', body: { email: form.email } });
        setInfo(res.dev_reset_token ? `Dev Reset Token: ${res.dev_reset_token}` : res.message);
        if (res.dev_reset_token) {
          setForm((f) => ({ ...f, token: res.dev_reset_token, password: '' }));
          setTab('reset');
        }
      } else if (tab === 'reset') {
        const res = await api('/auth/reset-password', { method: 'POST', body: { token: form.token, new_password: form.password } });
        setInfo(res.message);
        setTab('login');
      }
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <img src="/icon.svg" alt="CodeForge" style={{ width: 42, height: 42, borderRadius: 10, flexShrink: 0 }} />
            <div>
              <h2 style={{ fontSize: 18, color: '#fff' }}>
                {tab === 'login' ? 'Sign In to CodeForge' : tab === 'signup' ? 'Create Account' : tab === 'forgot' ? 'Forgot Password' : 'Reset Password'}
              </h2>
              <p style={{ fontSize: 11.5, color: '#94a3b8' }}>Zero-SaaS isolated C compilation workspaces</p>
            </div>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}><X size={15} /></button>
        </div>

        {(tab === 'login' || tab === 'signup') && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <button type="button" className={`btn ${tab === 'login' ? 'btn-primary' : ''}`} onClick={() => setTab('login')}>Sign In</button>
            <button type="button" className={`btn ${tab === 'signup' ? 'btn-primary' : ''}`} onClick={() => { setTab('signup'); setForm({ display_name: '', workspace_name: '', email: '', password: '', token: '' }); }}>Create Account</button>
          </div>
        )}

        <form onSubmit={submit} style={{ display: 'grid', gap: 10 }}>
          {tab === 'signup' && (
            <>
              <div className="field"><label>Full Name</label><input required value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} placeholder="e.g. Raveen Kumar" /></div>
              <div className="field"><label>Workspace Name</label><input value={form.workspace_name} onChange={(e) => setForm({ ...form, workspace_name: e.target.value })} placeholder="e.g. My C Lab" /></div>
            </>
          )}
          {tab !== 'reset' && (
            <div className="field"><label>Email</label><input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="you@example.com" /></div>
          )}
          {tab === 'reset' && (
            <div className="field"><label>Reset Token</label><input required value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} placeholder="Paste reset token" /></div>
          )}
          {tab !== 'forgot' && (
            <div className="field">
              <label>{tab === 'reset' ? 'New Password' : 'Password'}</label>
              <div className="pwd-wrap">
                <input required minLength={6} type={showPwd ? 'text' : 'password'} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="Min 6 characters" />
                <button type="button" className="pwd-eye" onClick={() => setShowPwd((s) => !s)} aria-label="Toggle password">
                  {showPwd ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
          )}
          {info && <div style={{ color: '#6ee7b7', fontSize: 11.5, fontWeight: 700, wordBreak: 'break-all' }}>{info}</div>}
          {err && <div style={{ color: '#fca5a5', fontSize: 12.5, fontWeight: 700 }}>{err}</div>}
          <button className="btn btn-primary" disabled={busy}>
            {busy ? 'Please wait...' : tab === 'login' ? 'Sign In' : tab === 'signup' ? 'Create Account & Workspace' : tab === 'forgot' ? 'Generate Reset Token' : 'Update Password'}
          </button>
        </form>

        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
          {tab === 'login' ? (
            <button type="button" style={{ border: 'none', background: 'none', color: '#60a5fa', fontWeight: 700 }} onClick={() => { setErr(''); setInfo(''); setTab('forgot'); }}>
              Forgot Password?
            </button>
          ) : (
            <button type="button" style={{ border: 'none', background: 'none', color: '#60a5fa', fontWeight: 700 }} onClick={() => { setErr(''); setInfo(''); setTab('login'); }}>
              ← Back to Sign In
            </button>
          )}
          <span style={{ color: '#94a3b8' }}>Zero-SaaS Auth</span>
        </div>

        <div style={{ fontSize: 11, color: '#94a3b8', background: '#070d1a', padding: '8px 10px', borderRadius: 8, border: '1px solid #1e293b' }}>
          <b style={{ color: '#93c5fd' }}>Demo Logins:</b> Owner: <code>owner@codeforge.local</code> / <code>Owner@123</code> &bull; Admin: <code>admin@codeforge.local</code> / <code>Admin@123</code>
        </div>
      </div>
    </div>
  );
}
