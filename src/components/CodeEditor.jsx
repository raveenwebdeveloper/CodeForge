import { forwardRef, useImperativeHandle, useRef } from 'react';

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Fast zero-dependency C99/C11 syntax highlighter
function highlightC(src) {
  const rx = /(\/\*[\s\S]*?\*\/|\/\/.*$|^\s*#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:int|float|double|char|void|const|if|else|while|for|do|return|break|continue|switch|case|default|struct)\b|\b(?:printf|scanf|puts|putchar|sqrt|pow|abs|fabs|strlen|strcmp|strcpy|main)\b|\b\d+(?:\.\d+)?\b)/gm;
  let out = '';
  let last = 0;
  let m;
  while ((m = rx.exec(src)) !== null) {
    out += escapeHtml(src.slice(last, m.index));
    const tok = m[0];
    let cls = 'tok-num';
    if (tok.startsWith('//') || tok.startsWith('/*')) cls = 'tok-cmt';
    else if (/^\s*#/.test(tok)) cls = 'tok-dir';
    else if (tok.startsWith('"') || tok.startsWith("'")) cls = 'tok-str';
    else if (/^(int|float|double|char|void|const|if|else|while|for|do|return|break|continue|switch|case|default|struct)$/.test(tok)) cls = 'tok-kw';
    else if (/^(printf|scanf|puts|putchar|sqrt|pow|abs|fabs|strlen|strcmp|strcpy|main)$/.test(tok)) cls = 'tok-fn';
    out += `<span class="${cls}">${escapeHtml(tok)}</span>`;
    last = rx.lastIndex;
  }
  out += escapeHtml(src.slice(last));
  if (src.endsWith('\n')) out += ' ';
  return out;
}

const CodeEditor = forwardRef(function CodeEditor(
  { value, onChange, onRun, errorLines = new Set(), readOnly = false },
  ref,
) {
  const taRef = useRef(null);
  const preRef = useRef(null);
  const gutterRef = useRef(null);
  const lineCount = Math.max(1, String(value || '').split('\n').length);

  useImperativeHandle(ref, () => ({
    jumpToLine(line = 1, col = 1) {
      const ta = taRef.current;
      if (!ta) return;
      const lines = String(value || '').split('\n');
      let pos = 0;
      for (let i = 0; i < Math.min(lines.length, Math.max(0, line - 1)); i += 1) {
        pos += lines[i].length + 1;
      }
      pos += Math.max(0, col - 1);
      ta.focus();
      ta.setSelectionRange(pos, pos);
      const scrollY = Math.max(0, (line - 4) * 21);
      ta.scrollTop = scrollY;
      if (preRef.current) preRef.current.scrollTop = scrollY;
      if (gutterRef.current) gutterRef.current.scrollTop = scrollY;
    },
  }));

  const handleKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      onRun?.();
      return;
    }
    if (e.key === 'Tab' && !readOnly) {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${value.slice(0, start)}    ${value.slice(end)}`;
      onChange(next);
      window.requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 4;
      });
    }
  };

  const syncScroll = (e) => {
    if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
    if (preRef.current) {
      preRef.current.scrollTop = e.currentTarget.scrollTop;
      preRef.current.scrollLeft = e.currentTarget.scrollLeft;
    }
  };

  return (
    <div className="editor-wrap">
      <div className="editor-gutter" ref={gutterRef}>
        {Array.from({ length: lineCount }, (_, i) => {
          const ln = i + 1;
          return (
            <div key={ln} className={errorLines.has(ln) ? 'err-line' : ''}>
              {ln}
            </div>
          );
        })}
      </div>
      <div className="editor-stack">
        <pre
          ref={preRef}
          className="editor-highlight"
          aria-hidden="true"
          dangerouslySetInnerHTML={{ __html: highlightC(String(value || '')) }}
        />
        <textarea
          ref={taRef}
          className="editor-textarea-overlay"
          spellCheck={false}
          readOnly={readOnly}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onScroll={syncScroll}
          placeholder="// Write your C program here (Ctrl+Enter to compile & run)"
        />
      </div>
    </div>
  );
});

export default CodeEditor;
