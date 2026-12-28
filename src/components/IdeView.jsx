import { useRef, useState } from 'react';
import {
  Camera, CheckCircle2, Copy, Edit3, FileCode2, FolderPlus, History,
  Play, Plus, RotateCcw, Save, Share2, Terminal, Trash2, X, XCircle,
} from 'lucide-react';
import CodeEditor from './CodeEditor.jsx';

export default function IdeView({
  projects,
  activeProject,
  activeFiles,
  activeFile,
  snapshots,
  recentJobs,
  code,
  setCode,
  stdin,
  setStdin,
  jobResult,
  tokensPreview,
  running,
  saveStatus,
  activeExercise,
  gradeResult,
  onSelectProject,
  onSelectFile,
  onNewProject,
  onRenameProject,
  onDuplicateProject,
  onNewFile,
  onDeleteFile,
  onSaveFile,
  onSnapshot,
  onRestoreSnapshot,
  onToggleShare,
  onDeleteProject,
  onRun,
  onGrade,
  canEdit,
  canDelete,
}) {
  const [rightTab, setRightTab] = useState('output');
  const [newFileName, setNewFileName] = useState('');
  const editorRef = useRef(null);

  const diags = jobResult?.diagnostics_json || [];
  const errorLines = new Set(diags.filter((d) => d.severity === 'error').map((d) => d.line));

  const runNow = async () => {
    await onRun();
    setRightTab('output');
  };

  return (
    <div className="ide-shell">
      {/* Left Explorer */}
      <aside className="ide-sidebar">
        <div className="ide-side-title">
          <span>Projects ({projects.length})</span>
          {canEdit && (
            <button type="button" className="btn btn-sm" style={{ padding: '2px 6px' }} onClick={onNewProject} title="New Project">
              <FolderPlus size={13} />
            </button>
          )}
        </div>
        <div style={{ display: 'grid', gap: 4 }}>
          {projects.map((p) => (
            <div
              key={p.id}
              className={`file-row ${activeProject?.id === p.id ? 'active' : ''}`}
              onClick={() => onSelectProject(p.id)}
            >
              <FileCode2 size={14} color={activeProject?.id === p.id ? '#60a5fa' : '#94a3b8'} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{p.name}</span>
            </div>
          ))}
        </div>

        {activeProject && (
          <>
            <div className="ide-side-title" style={{ marginTop: 8 }}><span>Files ({activeFiles.length})</span></div>
            <div style={{ display: 'grid', gap: 3 }}>
              {activeFiles.map((f) => (
                <div key={f.id} className={`file-row ${activeFile?.id === f.id ? 'active' : ''}`} onClick={() => onSelectFile(f)}>
                  <code style={{ background: 'none', color: 'inherit', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.file_path}</code>
                  <small style={{ fontSize: 10, color: '#64748b' }}>v{f.version_num}</small>
                  {canEdit && activeFiles.length > 1 && (
                    <button
                      type="button"
                      style={{ border: 'none', background: 'transparent', color: '#f87171', display: 'grid', placeItems: 'center' }}
                      onClick={(e) => { e.stopPropagation(); onDeleteFile(f); }}
                      title={`Delete ${f.file_path}`}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              ))}
            </div>
            {canEdit && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newFileName.trim()) return;
                  onNewFile(newFileName.trim());
                  setNewFileName('');
                }}
                style={{ display: 'flex', gap: 4 }}
              >
                <input
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  placeholder="helper.h"
                  style={{ flex: 1, minWidth: 0, padding: '5px 7px', borderRadius: 6, border: '1px solid #334155', background: '#070d1a', color: '#fff', fontSize: 12 }}
                />
                <button className="btn btn-sm" style={{ padding: '4px 7px' }} title="Add File"><Plus size={13} /></button>
              </form>
            )}

            <div className="ide-side-title" style={{ marginTop: 8 }}><span>Snapshots ({snapshots.length})</span></div>
            <div style={{ display: 'grid', gap: 4 }}>
              {snapshots.slice(0, 6).map((s) => (
                <div key={s.id} style={{ fontSize: 11, color: '#cbd5e1', padding: '5px 6px', background: '#0f172a', borderRadius: 5, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <Camera size={11} style={{ marginRight: 4 }} />{s.label}
                  </span>
                  {canEdit && (
                    <button
                      type="button"
                      style={{ border: 'none', background: 'transparent', color: '#60a5fa', display: 'grid', placeItems: 'center', flexShrink: 0 }}
                      onClick={() => onRestoreSnapshot(s)}
                      title="Restore Snapshot"
                    >
                      <RotateCcw size={12} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </aside>

      {/* Center Editor */}
      <main className="ide-center">
        <div className="ide-toolbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <b style={{ fontSize: 13.5 }}>{activeExercise ? `Exercise: ${activeExercise.title}` : (activeProject?.name || 'Scratchpad')}</b>
            <span className="badge">{activeFile?.file_path || 'main.c'}</span>
            {activeProject?.is_shared && <span className="badge green">Shared</span>}
            {activeProject && saveStatus && (
              <span style={{ fontSize: 11, color: saveStatus === 'Saving...' ? '#fde68a' : '#6ee7b7', fontWeight: 700 }}>{saveStatus}</span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {activeProject && canEdit && (
              <>
                <button type="button" className="btn btn-sm" onClick={onRenameProject} title="Rename Project"><Edit3 size={13} /></button>
                <button type="button" className="btn btn-sm" onClick={onDuplicateProject} title="Duplicate Project"><Copy size={13} /></button>
                <button type="button" className="btn btn-sm" onClick={onSaveFile}><Save size={13} /> Save</button>
                <button type="button" className="btn btn-sm" onClick={onSnapshot}><Camera size={13} /> Snap</button>
                <button type="button" className="btn btn-sm" onClick={onToggleShare}><Share2 size={13} /> {activeProject.is_shared ? 'Unshare' : 'Share'}</button>
              </>
            )}
            {activeProject && canDelete && (
              <button type="button" className="btn btn-sm btn-danger" onClick={onDeleteProject} title="Delete Project"><Trash2 size={13} /></button>
            )}
            {activeExercise && (
              <button type="button" className="btn btn-sm btn-amber" disabled={running} onClick={() => { onGrade(); setRightTab('tests'); }}>
                <CheckCircle2 size={13} /> Grade Tests
              </button>
            )}
            <button type="button" className="btn btn-sm btn-green" disabled={running} onClick={runNow}>
              <Play size={13} fill="currentColor" /> {running ? 'Running...' : 'Compile & Run'}
            </button>
          </div>
        </div>

        {activeExercise && (
          <div style={{ background: 'rgba(37,99,235,0.12)', borderBottom: '1px solid #1e3a8a', padding: '7px 14px', fontSize: 12.5, color: '#dbeafe' }}>
            <b>Prompt ({activeExercise.difficulty}):</b> {activeExercise.prompt}
          </div>
        )}

        <CodeEditor ref={editorRef} value={code} onChange={setCode} onRun={runNow} errorLines={errorLines} readOnly={!canEdit && Boolean(activeProject)} />

        <div style={{ background: '#070d1a', borderTop: '1px solid #1e293b', padding: '5px 12px', fontSize: 11.5, color: '#64748b', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
          <span><code>Ctrl+Enter</code> Run &bull; Auto-save ON &bull; Supports <code>#include "helper.h"</code> multi-file</span>
          <span>Lines: {String(code || '').split('\n').length}</span>
        </div>
      </main>

      {/* Right Console */}
      <section className="ide-right">
        <div className="console-tabs">
          <button type="button" className={`ctab ${rightTab === 'output' ? 'active' : ''}`} onClick={() => setRightTab('output')}>Output</button>
          <button type="button" className={`ctab ${rightTab === 'diagnostics' ? 'active' : ''}`} onClick={() => setRightTab('diagnostics')}>
            Errors {diags.length > 0 ? `(${diags.length})` : ''}
          </button>
          <button type="button" className={`ctab ${rightTab === 'ir' ? 'active' : ''}`} onClick={() => setRightTab('ir')}>IR/AST</button>
          <button type="button" className={`ctab ${rightTab === 'tokens' ? 'active' : ''}`} onClick={() => setRightTab('tokens')}>Tokens</button>
          <button type="button" className={`ctab ${rightTab === 'history' ? 'active' : ''}`} onClick={() => setRightTab('history')}><History size={11} style={{ marginRight: 3 }} />Jobs</button>
          {activeExercise && (
            <button type="button" className={`ctab ${rightTab === 'tests' ? 'active' : ''}`} onClick={() => setRightTab('tests')}>Tests</button>
          )}
        </div>

        <div className="console-body">
          {rightTab === 'output' && (
            <>
              <b style={{ fontSize: 12, color: '#93c5fd', display: 'flex', alignItems: 'center', gap: 5 }}><Terminal size={13} /> Standard Input (stdin)</b>
              <textarea className="stdin-box" rows={2} value={stdin} onChange={(e) => setStdin(e.target.value)} placeholder="Space-separated inputs for scanf (e.g. 12 30)" />

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <b style={{ fontSize: 12, color: '#93c5fd' }}>Program Output (stdout / stderr)</b>
                {jobResult && (
                  <span className={`badge ${jobResult.status === 'succeeded' ? 'green' : 'red'}`}>
                    {jobResult.status} &bull; exit {jobResult.exit_code}
                  </span>
                )}
              </div>
              <div className={`out-box ${jobResult && jobResult.status !== 'succeeded' ? 'err' : ''}`}>
                {jobResult
                  ? (jobResult.stdout_text || jobResult.stderr_text || '(Program exited with no output)')
                  : 'Click "Compile & Run" (or Ctrl+Enter) to execute safely inside the Zero-SaaS sandbox.'}
              </div>

              {jobResult && (
                <div style={{ fontSize: 11, color: '#94a3b8', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, background: '#0f172a', padding: '8px 10px', borderRadius: 8, border: '1px solid #1e293b' }}>
                  <div><b>Request ID:</b> <code>{jobResult.request_id}</code></div>
                  <div><b>Tokens:</b> {jobResult.tokens_count}</div>
                  <div><b>Compile:</b> {jobResult.compile_ms} ms</div>
                  <div><b>Exec:</b> {jobResult.exec_ms} ms ({jobResult.steps_executed} steps)</div>
                </div>
              )}
            </>
          )}

          {rightTab === 'diagnostics' && (
            <>
              {diags.length === 0 ? (
                <div style={{ color: '#6ee7b7', fontSize: 12.5 }}>✓ Zero diagnostics — clean compile!</div>
              ) : (
                diags.map((d, i) => (
                  <div
                    key={i}
                    className={`diag-item ${d.severity === 'warning' ? 'warn' : ''}`}
                    onClick={() => editorRef.current?.jumpToLine(d.line, d.col)}
                    title="Click to jump directly to this line"
                  >
                    <b style={{ fontSize: 12, color: d.severity === 'warning' ? '#fde68a' : '#fca5a5' }}>
                      {d.severity.toUpperCase()} &bull; {d.file}:{d.line}:{d.col} (jump ↗)
                    </b>
                    <span style={{ fontSize: 12.5 }}>{d.message}</span>
                    {d.hint && <small style={{ color: '#93c5fd' }}>💡 Fix hint: {d.hint}</small>}
                  </div>
                ))
              )}
            </>
          )}

          {rightTab === 'ir' && (
            <>
              <b style={{ fontSize: 12, color: '#93c5fd' }}>AST Summary</b>
              <pre className="out-box" style={{ minHeight: 70, fontSize: 11.5 }}>
                {jobResult?.ast_summary_json ? JSON.stringify(jobResult.ast_summary_json, null, 2) : 'Run code to inspect AST summary.'}
              </pre>
              <b style={{ fontSize: 12, color: '#93c5fd' }}>3-Address Intermediate Representation (IR)</b>
              <pre className="out-box" style={{ minHeight: 160, fontSize: 11.5 }}>
                {jobResult?.ir_text || 'Run code to generate IR.'}
              </pre>
            </>
          )}

          {rightTab === 'tokens' && (
            <>
              <b style={{ fontSize: 12, color: '#93c5fd' }}>Lexer Tokens Preview (first 60)</b>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {(tokensPreview || []).map((t, i) => (
                  <span key={i} className="badge" style={{ fontFamily: 'var(--mono)', fontSize: 10.5 }}>
                    {t.type}:{String(t.value)}
                  </span>
                ))}
                {(!tokensPreview || tokensPreview.length === 0) && (
                  <span style={{ color: '#64748b', fontSize: 12 }}>Run code to inspect lexical tokens.</span>
                )}
              </div>
            </>
          )}

          {rightTab === 'history' && (
            <>
              <b style={{ fontSize: 12, color: '#93c5fd' }}>Recent Compile Jobs ({recentJobs?.length || 0})</b>
              {(!recentJobs || recentJobs.length === 0) ? (
                <span style={{ color: '#64748b', fontSize: 12 }}>No compile jobs yet in this workspace.</span>
              ) : (
                recentJobs.map((j) => (
                  <div key={j.id} className="card" style={{ padding: 9, display: 'grid', gap: 3 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <code style={{ fontSize: 11 }}>{j.entry_file}</code>
                      <span className={`badge ${j.status === 'succeeded' ? 'green' : 'red'}`} style={{ fontSize: 10 }}>{j.status}</span>
                    </div>
                    <div style={{ fontSize: 10.5, color: '#94a3b8' }}>
                      {j.request_id} &bull; {j.compile_ms}ms / {j.exec_ms}ms &bull; {new Date(j.created_at).toLocaleTimeString()}
                    </div>
                  </div>
                ))
              )}
            </>
          )}

          {rightTab === 'tests' && (
            <>
              {!gradeResult ? (
                <div style={{ color: '#94a3b8', fontSize: 12.5 }}>Click <b>Grade Tests</b> to run automated stdin/stdout checks.</div>
              ) : (
                <>
                  <div className={`badge ${gradeResult.all_passed ? 'green' : 'amber'}`} style={{ justifyContent: 'center', padding: '6px 10px' }}>
                    {gradeResult.passed}/{gradeResult.total} Test Cases Passed
                  </div>
                  {gradeResult.results.map((tc, i) => (
                    <div key={i} className="card" style={{ padding: 10, borderColor: tc.passed ? '#10b981' : '#ef4444' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 12.5 }}>
                        {tc.passed ? <CheckCircle2 size={14} color="#10b981" /> : <XCircle size={14} color="#ef4444" />}
                        {tc.name}
                      </div>
                      <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 4 }}>
                        stdin: <code>{tc.stdin}</code> &middot; expected: <code>{tc.expected}</code> &middot; actual: <code>{tc.actual}</code>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
