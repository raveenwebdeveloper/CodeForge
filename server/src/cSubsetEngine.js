// CodeForge Built-In Pure-JS C99/C11 Teaching-Subset Compiler & Sandboxed VM
// Real Pipeline: Preprocessor -> Lexer -> Recursive-Descent Parser (AST) -> Semantic Checks -> 3-Address IR -> Bounded Safe Interpreter
// ZERO host OS exec(), ZERO child_process, ZERO filesystem/network access!

const KEYWORDS = new Set([
  'int', 'float', 'double', 'char', 'void', 'const',
  'if', 'else', 'while', 'for', 'do', 'return', 'break', 'continue',
  'switch', 'case', 'default', 'struct',
]);

const HINT_MAP = [
  [/Expected ';'/i, 'Every C statement must end with a semicolon (;). Check the previous line too.'],
  [/Expected '\)'/i, 'A closing parenthesis ) is missing in your expression, condition, or function call.'],
  [/Expected '\}'/i, 'Check that every opening brace { has a matching closing brace }.'],
  [/Undefined variable/i, 'Declare the variable with a type (e.g., int x = 0;) before using it.'],
  [/Undefined function/i, 'Define the function above main(), or check the spelling of printf/scanf.'],
  [/Division by zero/i, 'Guard division/modulo with if (b != 0) to prevent runtime division by zero.'],
  [/Array index/i, 'Keep array indices within 0 to size-1 to stay inside safe bounds.'],
  [/Step limit/i, 'Your loop may be infinite (e.g., missing i++ or exit condition).'],
];

function makeDiag(severity, line, col, message, file = 'main.c') {
  const hint = HINT_MAP.find(([rx]) => rx.test(message))?.[1] || null;
  return { file, line: Math.max(1, line), col: Math.max(1, col), severity, message, hint };
}

// ---------- 1. LEXER (with comment stripping & #include / #define handling) ----------
export function tokenizeC(source) {
  const tokens = [];
  const diagnostics = [];
  const defines = new Map();
  let line = 1;
  let col = 1;
  let i = 0;

  while (i < source.length) {
    const ch = source[i];
    if (ch === '\r') { i += 1; continue; }
    if (ch === '\n') { line += 1; col = 1; i += 1; continue; }
    if (ch === ' ' || ch === '\t') { col += 1; i += 1; continue; }

    // Line comment
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') { i += 1; }
      continue;
    }
    // Block comment
    if (ch === '/' && source[i + 1] === '*') {
      const startL = line; const startC = col;
      i += 2; col += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') { line += 1; col = 1; } else col += 1;
        i += 1;
      }
      if (i >= source.length) {
        diagnostics.push(makeDiag('error', startL, startC, 'Unterminated block comment /* ... */'));
        break;
      }
      i += 2; col += 2;
      continue;
    }
    // Preprocessor directives (#include <stdio.h>, #define MAX 10)
    if (ch === '#') {
      const startL = line;
      let dir = '';
      while (i < source.length && source[i] !== '\n') { dir += source[i]; i += 1; }
      const defMatch = dir.match(/^#\s*define\s+([A-Za-z_]\w*)\s+(.+)$/);
      if (defMatch) defines.set(defMatch[1], defMatch[2].trim());
      else if (/^#\s*include\b/.test(dir)) {
        // Supported standard headers are built in; note informational check
        const inc = dir.match(/[<"]([^>"]+)[>"]/);
        if (inc && !['stdio.h', 'stdlib.h', 'math.h', 'stdbool.h', 'string.h', 'limits.h'].includes(inc[1])) {
          diagnostics.push(makeDiag('warning', startL, 1, `Header <${inc[1]}> is outside the C teaching subset; standard I/O/math built-ins remain available.`));
        }
      }
      continue;
    }
    // String literal
    if (ch === '"') {
      const startL = line; const startC = col;
      i += 1; col += 1;
      let val = '';
      let closed = false;
      while (i < source.length) {
        if (source[i] === '\\' && i + 1 < source.length) {
          const esc = source[i + 1];
          const map = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', '0': '\0' };
          val += map[esc] ?? esc;
          i += 2; col += 2;
          continue;
        }
        if (source[i] === '"') { i += 1; col += 1; closed = true; break; }
        if (source[i] === '\n') { line += 1; col = 1; val += '\n'; i += 1; continue; }
        val += source[i]; i += 1; col += 1;
      }
      if (!closed) diagnostics.push(makeDiag('error', startL, startC, 'Unterminated string literal'));
      tokens.push({ type: 'STR', value: val, line: startL, col: startC });
      continue;
    }
    // Char literal
    if (ch === "'") {
      const startL = line; const startC = col;
      i += 1; col += 1;
      let chVal = '';
      if (source[i] === '\\' && i + 1 < source.length) {
        const map = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '0': '\0' };
        chVal = map[source[i + 1]] ?? source[i + 1];
        i += 2; col += 2;
      } else {
        chVal = source[i] || '';
        i += 1; col += 1;
      }
      if (source[i] === "'") { i += 1; col += 1; }
      else diagnostics.push(makeDiag('error', startL, startC, "Expected closing single quote '"));
      tokens.push({ type: 'CHAR', value: chVal.charCodeAt(0) || 0, line: startL, col: startC });
      continue;
    }
    // Numbers
    if (/[0-9]/.test(ch)) {
      const startL = line; const startC = col;
      let num = '';
      let isFloat = false;
      while (i < source.length && /[0-9.]/.test(source[i])) {
        if (source[i] === '.') isFloat = true;
        num += source[i]; i += 1; col += 1;
      }
      tokens.push({ type: 'NUM', value: isFloat ? parseFloat(num) : parseInt(num, 10), isFloat, line: startL, col: startC });
      continue;
    }
    // Identifiers & Keywords
    if (/[A-Za-z_]/.test(ch)) {
      const startL = line; const startC = col;
      let id = '';
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i])) { id += source[i]; i += 1; col += 1; }
      if (defines.has(id)) {
        const rep = defines.get(id);
        if (/^-?[0-9]+(\.[0-9]+)?$/.test(rep)) {
          tokens.push({ type: 'NUM', value: Number(rep), isFloat: rep.includes('.'), line: startL, col: startC });
          continue;
        }
      }
      if (KEYWORDS.has(id)) tokens.push({ type: 'KW', value: id, line: startL, col: startC });
      else tokens.push({ type: 'ID', value: id, line: startL, col: startC });
      continue;
    }
    // Multi-char operators
    const two = source.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '%='].includes(two)) {
      tokens.push({ type: 'OP', value: two, line, col });
      i += 2; col += 2;
      continue;
    }
    if ('+-*/%<>=!&|;:,()[]{}.'.includes(ch)) {
      tokens.push({ type: 'OP', value: ch, line, col });
      i += 1; col += 1;
      continue;
    }
    diagnostics.push(makeDiag('error', line, col, `Unexpected character '${ch}'`));
    i += 1; col += 1;
  }

  tokens.push({ type: 'EOF', value: '', line, col });
  return { tokens, diagnostics };
}

// ---------- 2. RECURSIVE-DESCENT PARSER -> AST ----------
function isTypeKw(t) {
  return t?.type === 'KW' && ['int', 'float', 'double', 'char', 'void'].includes(t.value);
}

export function parseC(tokens, diagnostics) {
  let pos = 0;
  const peek = (off = 0) => tokens[pos + off] || tokens[tokens.length - 1];
  const eat = () => tokens[pos++];
  const match = (type, value) => {
    const t = peek();
    if (t.type === type && (value === undefined || t.value === value)) { pos += 1; return t; }
    return null;
  };
  const expect = (type, value, msg) => {
    const t = match(type, value);
    if (!t) {
      const cur = peek();
      diagnostics.push(makeDiag('error', cur.line, cur.col, msg || `Expected '${value || type}', got '${cur.value || cur.type}'`));
      throw new Error('PARSE_ABORT');
    }
    return t;
  };

  function parseProgram() {
    const globals = [];
    const funcs = [];
    const structs = [];
    while (peek().type !== 'EOF') {
      if (match('KW', 'const')) continue;
      if (match('KW', 'struct')) {
        const sName = expect('ID', undefined, 'Expected struct name').value;
        if (peek().value === '{') {
          eat(); // {
          const fields = [];
          while (peek().value !== '}' && peek().type !== 'EOF') {
            const ft = isTypeKw(peek()) ? eat().value : 'int';
            const fn = expect('ID', undefined, 'Expected struct field name').value;
            let fArr = null;
            if (match('OP', '[')) { fArr = parseExpr(); expect('OP', ']', "Expected ']'"); }
            expect('OP', ';', "Expected ';' after struct field");
            fields.push({ type: ft, name: fn, arrSize: fArr });
          }
          expect('OP', '}', "Expected '}' after struct body");
          expect('OP', ';', "Expected ';' after struct definition");
          structs.push({ kind: 'StructDef', name: sName, fields });
          continue;
        }
        // Global struct variable declaration
        const vName = expect('ID', undefined, 'Expected struct variable name');
        globals.push(parseVarDeclRest(`struct:${sName}`, vName));
        continue;
      }
      if (!isTypeKw(peek())) {
        const t = peek();
        diagnostics.push(makeDiag('error', t.line, t.col, `Expected type declaration at top level, got '${t.value || t.type}'`));
        break;
      }
      const retType = eat().value;
      const nameTok = expect('ID', undefined, 'Expected function or variable name');
      if (peek().value === '(') {
        eat(); // (
        const params = [];
        while (peek().value !== ')' && peek().type !== 'EOF') {
          if (peek().type === 'KW' && peek().value === 'void' && peek(1).value === ')') { eat(); break; }
          if (match('KW', 'const')) continue;
          const pType = isTypeKw(peek()) ? eat().value : 'int';
          const pName = expect('ID', undefined, 'Expected parameter name').value;
          let isArr = false;
          if (match('OP', '[')) { expect('OP', ']', "Expected ']'"); isArr = true; }
          params.push({ type: pType, name: pName, isArr });
          if (!match('OP', ',')) break;
        }
        expect('OP', ')', "Expected ')' after parameter list");
        if (match('OP', ';')) {
          continue; // prototype declaration
        }
        const body = parseBlock();
        funcs.push({ kind: 'FuncDecl', retType, name: nameTok.value, params, body, line: nameTok.line });
      } else {
        const decl = parseVarDeclRest(retType, nameTok);
        globals.push(decl);
      }
    }
    return { kind: 'Program', globals, funcs, structs };
  }

  function parseVarDeclRest(varType, firstNameTok) {
    const items = [];
    let nameTok = firstNameTok;
    while (true) {
      let arrSize = null;
      let init = null;
      if (match('OP', '[')) {
        if (peek().type !== 'OP' || peek().value !== ']') {
          arrSize = parseExpr();
        }
        expect('OP', ']', "Expected ']' after array size");
      }
      if (match('OP', '=')) {
        if (match('OP', '{')) {
          const vals = [];
          while (peek().value !== '}' && peek().type !== 'EOF') {
            vals.push(parseExpr());
            if (!match('OP', ',')) break;
          }
          expect('OP', '}', "Expected '}'");
          init = { kind: 'ArrayInit', vals, line: nameTok.line };
        } else {
          init = parseExpr();
        }
      }
      items.push({ name: nameTok.value, varType, arrSize, init, line: nameTok.line, col: nameTok.col });
      if (match('OP', ',')) {
        nameTok = expect('ID', undefined, 'Expected variable name after comma');
      } else break;
    }
    expect('OP', ';', "Expected ';' after declaration");
    return { kind: 'VarDecl', items, line: firstNameTok.line };
  }

  function parseBlock() {
    const open = expect('OP', '{', "Expected '{'");
    const stmts = [];
    while (peek().value !== '}' && peek().type !== 'EOF') {
      stmts.push(parseStmt());
    }
    expect('OP', '}', "Expected '}'");
    return { kind: 'Block', stmts, line: open.line };
  }

  function parseStmt() {
    const t = peek();
    if (t.value === '{') return parseBlock();
    if (match('KW', 'const')) {
      const vt = isTypeKw(peek()) ? eat().value : 'int';
      return parseVarDeclRest(vt, expect('ID', undefined, 'Expected variable name'));
    }
    if (isTypeKw(t)) {
      const vt = eat().value;
      return parseVarDeclRest(vt, expect('ID', undefined, 'Expected variable name'));
    }
    if (match('KW', 'struct')) {
      const sName = expect('ID', undefined, 'Expected struct name').value;
      const vTok = expect('ID', undefined, 'Expected struct variable name');
      return parseVarDeclRest(`struct:${sName}`, vTok);
    }
    if (match('KW', 'switch')) {
      expect('OP', '(', "Expected '(' after switch");
      const expr = parseExpr();
      expect('OP', ')', "Expected ')' after switch expression");
      expect('OP', '{', "Expected '{' for switch body");
      const cases = [];
      let defaultStmts = null;
      while (peek().value !== '}' && peek().type !== 'EOF') {
        if (match('KW', 'case')) {
          const val = parseExpr();
          expect('OP', ':', "Expected ':' after case value");
          const stmts = [];
          while (!['case', 'default'].includes(peek().value) && peek().value !== '}' && peek().type !== 'EOF') {
            stmts.push(parseStmt());
          }
          cases.push({ value: val, stmts });
        } else if (match('KW', 'default')) {
          expect('OP', ':', "Expected ':' after default");
          const stmts = [];
          while (!['case', 'default'].includes(peek().value) && peek().value !== '}' && peek().type !== 'EOF') {
            stmts.push(parseStmt());
          }
          defaultStmts = stmts;
        } else break;
      }
      expect('OP', '}', "Expected '}' to close switch");
      return { kind: 'Switch', expr, cases, defaultStmts, line: t.line };
    }
    if (match('KW', 'if')) {
      expect('OP', '(', "Expected '(' after if");
      const cond = parseExpr();
      expect('OP', ')', "Expected ')' after if condition");
      const thenBranch = parseStmt();
      const elseBranch = match('KW', 'else') ? parseStmt() : null;
      return { kind: 'If', cond, thenBranch, elseBranch, line: t.line };
    }
    if (match('KW', 'while')) {
      expect('OP', '(', "Expected '(' after while");
      const cond = parseExpr();
      expect('OP', ')', "Expected ')' after while condition");
      return { kind: 'While', cond, body: parseStmt(), line: t.line };
    }
    if (match('KW', 'do')) {
      const body = parseStmt();
      expect('KW', 'while', "Expected 'while' after do block");
      expect('OP', '(', "Expected '(' after while");
      const cond = parseExpr();
      expect('OP', ')', "Expected ')'");
      expect('OP', ';', "Expected ';'");
      return { kind: 'DoWhile', body, cond, line: t.line };
    }
    if (match('KW', 'for')) {
      expect('OP', '(', "Expected '(' after for");
      let init = null;
      if (peek().value !== ';') {
        if (isTypeKw(peek())) {
          const vt = eat().value;
          init = parseVarDeclRest(vt, expect('ID', undefined, 'Expected loop variable'));
        } else {
          init = { kind: 'ExprStmt', expr: parseExpr(), line: t.line };
          expect('OP', ';', "Expected ';' in for loop");
        }
      } else eat();
      const cond = peek().value !== ';' ? parseExpr() : null;
      expect('OP', ';', "Expected ';' in for loop");
      const step = peek().value !== ')' ? parseExpr() : null;
      expect('OP', ')', "Expected ')' after for clauses");
      return { kind: 'For', init, cond, step, body: parseStmt(), line: t.line };
    }
    if (match('KW', 'return')) {
      const expr = peek().value !== ';' ? parseExpr() : null;
      expect('OP', ';', "Expected ';' after return");
      return { kind: 'Return', expr, line: t.line };
    }
    if (match('KW', 'break')) { expect('OP', ';', "Expected ';' after break"); return { kind: 'Break', line: t.line }; }
    if (match('KW', 'continue')) { expect('OP', ';', "Expected ';' after continue"); return { kind: 'Continue', line: t.line }; }
    if (match('OP', ';')) return { kind: 'Empty', line: t.line };
    const expr = parseExpr();
    expect('OP', ';', "Expected ';' after statement");
    return { kind: 'ExprStmt', expr, line: t.line };
  }

  function parseExpr() { return parseAssign(); }
  function parseAssign() {
    const left = parseOr();
    const opTok = peek();
    if (opTok.type === 'OP' && ['=', '+=', '-=', '*=', '/=', '%='].includes(opTok.value)) {
      eat();
      return { kind: 'Assign', op: opTok.value, left, right: parseAssign(), line: opTok.line, col: opTok.col };
    }
    return left;
  }
  function parseBinary(nextFn, ops) {
    let left = nextFn();
    while (peek().type === 'OP' && ops.includes(peek().value)) {
      const op = eat();
      left = { kind: 'Binary', op: op.value, left, right: nextFn(), line: op.line, col: op.col };
    }
    return left;
  }
  const parseOr = () => parseBinary(parseAnd, ['||']);
  const parseAnd = () => parseBinary(parseEq, ['&&']);
  const parseEq = () => parseBinary(parseRel, ['==', '!=']);
  const parseRel = () => parseBinary(parseAdd, ['<', '<=', '>', '>=']);
  const parseAdd = () => parseBinary(parseMul, ['+', '-']);
  const parseMul = () => parseBinary(parseUnary, ['*', '/', '%']);

  function parseUnary() {
    const t = peek();
    if (t.type === 'OP' && ['-', '+', '!', '&', '++', '--'].includes(t.value)) {
      eat();
      return { kind: 'Unary', op: t.value, expr: parseUnary(), line: t.line, col: t.col };
    }
    return parsePostfix();
  }

  function parsePostfix() {
    let node = parsePrimary();
    while (true) {
      const t = peek();
      if (match('OP', '(')) {
        const args = [];
        while (peek().value !== ')' && peek().type !== 'EOF') {
          args.push(parseExpr());
          if (!match('OP', ',')) break;
        }
        expect('OP', ')', "Expected ')' after arguments");
        node = { kind: 'Call', callee: node.name || '', args, line: t.line, col: t.col };
      } else if (match('OP', '[')) {
        const idx = parseExpr();
        expect('OP', ']', "Expected ']'");
        node = { kind: 'Index', target: node, index: idx, line: t.line, col: t.col };
      } else if (match('OP', '.')) {
        const member = expect('ID', undefined, 'Expected struct member name').value;
        node = { kind: 'Member', target: node, member, line: t.line, col: t.col };
      } else if (t.type === 'OP' && (t.value === '++' || t.value === '--')) {
        eat();
        node = { kind: 'Postfix', op: t.value, target: node, line: t.line, col: t.col };
      } else break;
    }
    return node;
  }

  function parsePrimary() {
    const t = peek();
    if (match('NUM')) return { kind: 'Literal', value: t.value, isFloat: t.isFloat, line: t.line, col: t.col };
    if (match('CHAR')) return { kind: 'Literal', value: t.value, isChar: true, line: t.line, col: t.col };
    if (match('STR')) return { kind: 'StringLit', value: t.value, line: t.line, col: t.col };
    if (match('ID')) return { kind: 'Ident', name: t.value, line: t.line, col: t.col };
    if (match('OP', '(')) {
      // Handle simple type cast e.g. (double)a
      if (isTypeKw(peek()) && peek(1).value === ')') {
        const ct = eat().value;
        eat();
        return { kind: 'Cast', toType: ct, expr: parseUnary(), line: t.line, col: t.col };
      }
      const expr = parseExpr();
      expect('OP', ')', "Expected ')'");
      return expr;
    }
    diagnostics.push(makeDiag('error', t.line, t.col, `Unexpected token '${t.value || t.type}' in expression`));
    throw new Error('PARSE_ABORT');
  }

  try {
    return parseProgram();
  } catch (e) {
    if (e.message === 'PARSE_ABORT') return null;
    diagnostics.push(makeDiag('error', peek().line, peek().col, e.message));
    return null;
  }
}

// ---------- 3. IR GENERATOR (3-Address Intermediate Representation) ----------
function generateIR(ast) {
  if (!ast) return '';
  const lines = [];
  let tmp = 0;
  const newTmp = () => `t${++tmp}`;
  function emitExpr(e) {
    if (!e) return '0';
    if (e.kind === 'Literal') return String(e.value);
    if (e.kind === 'StringLit') return JSON.stringify(e.value);
    if (e.kind === 'Ident') return e.name;
    if (e.kind === 'Binary') {
      const a = emitExpr(e.left); const b = emitExpr(e.right);
      const t = newTmp();
      lines.push(`  ${t} = ${a} ${e.op} ${b}`);
      return t;
    }
    if (e.kind === 'Call') {
      const args = e.args.map(emitExpr).join(', ');
      const t = newTmp();
      lines.push(`  ${t} = call ${e.callee}(${args})`);
      return t;
    }
    if (e.kind === 'Assign') {
      const r = emitExpr(e.right);
      const lhs = e.left.name || (e.left.target?.name ? `${e.left.target.name}[...]` : 'var');
      lines.push(`  ${lhs} ${e.op} ${r}`);
      return lhs;
    }
    return e.kind;
  }
  function emitStmt(s) {
    if (!s) return;
    if (s.kind === 'Block') s.stmts.forEach(emitStmt);
    else if (s.kind === 'VarDecl') s.items.forEach((it) => lines.push(`  alloc ${it.varType} ${it.name}${it.arrSize ? `[${emitExpr(it.arrSize)}]` : ''}${it.init && it.init.kind !== 'ArrayInit' ? ` = ${emitExpr(it.init)}` : ''}`));
    else if (s.kind === 'ExprStmt') emitExpr(s.expr);
    else if (s.kind === 'Return') lines.push(`  ret ${s.expr ? emitExpr(s.expr) : 'void'}`);
    else if (s.kind === 'If') { lines.push(`  if (${emitExpr(s.cond)}) goto L_then`); emitStmt(s.thenBranch); if (s.elseBranch) { lines.push('  else:'); emitStmt(s.elseBranch); } }
    else if (s.kind === 'While' || s.kind === 'For') { lines.push(`  loop (${s.cond ? emitExpr(s.cond) : 'true'})`); emitStmt(s.body); }
  }
  ast.funcs.forEach((f) => {
    lines.push(`func ${f.retType} ${f.name}(${f.params.map((p) => `${p.type} ${p.name}`).join(', ')}):`);
    emitStmt(f.body);
    lines.push('');
  });
  return lines.join('\n').trim();
}

// ---------- 4. SAFE BOUNDED INTERPRETER ----------
const BREAK_SIG = Symbol('BREAK');
const CONT_SIG = Symbol('CONT');
class ReturnSig { constructor(val) { this.val = val; } }

function formatPrintf(fmt, args) {
  let ai = 0;
  return fmt.replace(/%(?:([-+0 ]*)(\d*)(?:\.(\d+))?)([diufcxsg%])/g, (match, _flags, width, prec, spec) => {
    if (spec === '%') return '%';
    const raw = args[ai++];
    let out = '';
    if (spec === 'd' || spec === 'i' || spec === 'u') out = String(Math.trunc(Number(raw ?? 0)));
    else if (spec === 'f' || spec === 'g') {
      const n = Number(raw ?? 0);
      out = prec !== undefined ? n.toFixed(Number(prec)) : (spec === 'f' ? n.toFixed(6) : String(n));
    } else if (spec === 'c') out = String.fromCharCode(Number(raw ?? 0));
    else if (spec === 'x') out = Math.trunc(Number(raw ?? 0)).toString(16);
    else if (spec === 's') out = String(raw ?? '');
    if (width && out.length < Number(width)) out = out.padStart(Number(width), ' ');
    return out;
  });
}

export function compileAndRunC(source, { stdin = '', maxSteps = 50000, maxOutputBytes = 65536, maxTimeMs = 4000, entryFile = 'main.c' } = {}) {
  const tCompileStart = Date.now();
  const { tokens, diagnostics } = tokenizeC(String(source || ''));
  const ast = diagnostics.some((d) => d.severity === 'error') ? null : parseC(tokens, diagnostics);
  const irText = generateIR(ast);
  const compileMs = Math.max(1, Date.now() - tCompileStart);

  const astSummary = ast
    ? {
      functions: ast.funcs.map((f) => ({ name: f.name, returnType: f.retType, params: f.params.length, line: f.line })),
      globals: ast.globals.reduce((acc, g) => acc + g.items.length, 0),
    }
    : {};

  if (diagnostics.some((d) => d.severity === 'error') || !ast) {
    return {
      status: 'compile_error',
      stdout: '',
      stderr: diagnostics.filter((d) => d.severity === 'error').map((d) => `${entryFile}:${d.line}:${d.col}: error: ${d.message}`).join('\n'),
      exitCode: 1,
      diagnostics,
      tokensCount: Math.max(0, tokens.length - 1),
      astSummary,
      irText,
      compileMs,
      execMs: 0,
      stepsExecuted: 0,
    };
  }

  const structDefs = new Map((ast.structs || []).map((s) => [s.name, s]));
  const funcMap = new Map(ast.funcs.map((f) => [f.name, f]));
  if (!funcMap.has('main')) {
    const d = makeDiag('error', 1, 1, "Undefined function 'main' — every C program needs int main() { ... }", entryFile);
    diagnostics.push(d);
    return {
      status: 'compile_error',
      stdout: '',
      stderr: `${entryFile}:1:1: error: ${d.message}`,
      exitCode: 1,
      diagnostics,
      tokensCount: Math.max(0, tokens.length - 1),
      astSummary,
      irText,
      compileMs,
      execMs: 0,
      stepsExecuted: 0,
    };
  }

  // Execution state
  const stdinQueue = String(stdin || '').trim() ? String(stdin).trim().split(/\s+/) : [];
  let stdinIdx = 0;
  let stdout = '';
  let steps = 0;
  let callDepth = 0;
  const tExecStart = Date.now();
  const globalEnv = new Map();

  function tick(line = 1, col = 1) {
    steps += 1;
    if (steps > maxSteps) throw { runtime: true, status: 'time_limit', line, col, msg: `Step limit exceeded (${maxSteps} steps). Possible infinite loop.` };
    if (steps % 200 === 0 && Date.now() - tExecStart > maxTimeMs) {
      throw { runtime: true, status: 'time_limit', line, col, msg: `Execution time limit exceeded (${maxTimeMs} ms).` };
    }
  }
  function pushOut(txt) {
    stdout += txt;
    if (stdout.length > maxOutputBytes) {
      stdout = stdout.slice(0, maxOutputBytes) + '\n[Output truncated at limit]';
      throw { runtime: true, status: 'runtime_error', line: 1, col: 1, msg: `Output exceeded ${maxOutputBytes} bytes limit.` };
    }
  }
  function lookup(envStack, name, line, col) {
    for (let i = envStack.length - 1; i >= 0; i -= 1) {
      if (envStack[i].has(name)) return envStack[i].get(name);
    }
    throw { runtime: true, status: 'compile_error', line, col, msg: `Undefined variable '${name}'` };
  }
  function setVar(envStack, name, val, line, col) {
    for (let i = envStack.length - 1; i >= 0; i -= 1) {
      if (envStack[i].has(name)) {
        const cur = envStack[i].get(name);
        cur.val = cur.type === 'int' ? Math.trunc(val) : cur.type === 'char' ? (Math.trunc(val) & 255) : Number(val);
        return cur.val;
      }
    }
    throw { runtime: true, status: 'compile_error', line, col, msg: `Undefined variable '${name}'` };
  }

  function evalExpr(e, envs) {
    if (!e) return 0;
    tick(e.line, e.col);
    if (e.kind === 'Literal') return e.value;
    if (e.kind === 'StringLit') return e.value;
    if (e.kind === 'Cast') {
      const v = evalExpr(e.expr, envs);
      return e.toType === 'int' ? Math.trunc(Number(v)) : Number(v);
    }
    if (e.kind === 'Ident') {
      const cell = lookup(envs, e.name, e.line, e.col);
      return cell.isArr ? cell.arr : cell.isStruct ? cell.fields : cell.val;
    }
    if (e.kind === 'Member') {
      const cell = lookup(envs, e.target.name, e.line, e.col);
      if (!cell.isStruct || !cell.fields.has(e.member)) {
        throw { runtime: true, status: 'runtime_error', line: e.line, col: e.col, msg: `Struct '${e.target.name}' has no member '${e.member}'` };
      }
      const fc = cell.fields.get(e.member);
      return fc.isArr ? fc.arr : fc.val;
    }
    if (e.kind === 'Index') {
      const arrCell = lookup(envs, e.target.name, e.line, e.col);
      if (!arrCell.isArr) throw { runtime: true, status: 'runtime_error', line: e.line, col: e.col, msg: `'${e.target.name}' is not an array` };
      const idx = Math.trunc(evalExpr(e.index, envs));
      if (idx < 0 || idx >= arrCell.arr.length) throw { runtime: true, status: 'runtime_error', line: e.line, col: e.col, msg: `Array index ${idx} out of bounds (0..${arrCell.arr.length - 1})` };
      return arrCell.arr[idx];
    }
    if (e.kind === 'Unary') {
      if (e.op === '-') return -Number(evalExpr(e.expr, envs));
      if (e.op === '+') return +Number(evalExpr(e.expr, envs));
      if (e.op === '!') return evalExpr(e.expr, envs) ? 0 : 1;
      if (e.op === '&') return { __ref: e.expr };
      if (e.op === '++' || e.op === '--') {
        const delta = e.op === '++' ? 1 : -1;
        return applyMutation(e.expr, (v) => v + delta, envs, e.line, e.col);
      }
    }
    if (e.kind === 'Postfix') {
      const old = evalExpr(e.target, envs);
      const delta = e.op === '++' ? 1 : -1;
      applyMutation(e.target, (v) => v + delta, envs, e.line, e.col);
      return old;
    }
    if (e.kind === 'Binary') {
      if (e.op === '&&') return evalExpr(e.left, envs) && evalExpr(e.right, envs) ? 1 : 0;
      if (e.op === '||') return evalExpr(e.left, envs) || evalExpr(e.right, envs) ? 1 : 0;
      const a = Number(evalExpr(e.left, envs));
      const b = Number(evalExpr(e.right, envs));
      if (e.op === '+') return a + b;
      if (e.op === '-') return a - b;
      if (e.op === '*') return a * b;
      if (e.op === '/') {
        if (b === 0) throw { runtime: true, status: 'runtime_error', line: e.line, col: e.col, msg: 'Division by zero' };
        return Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(a / b) : a / b;
      }
      if (e.op === '%') {
        if (b === 0) throw { runtime: true, status: 'runtime_error', line: e.line, col: e.col, msg: 'Division by zero (modulo)' };
        return Math.trunc(a) % Math.trunc(b);
      }
      if (e.op === '<') return a < b ? 1 : 0;
      if (e.op === '<=') return a <= b ? 1 : 0;
      if (e.op === '>') return a > b ? 1 : 0;
      if (e.op === '>=') return a >= b ? 1 : 0;
      if (e.op === '==') return a === b ? 1 : 0;
      if (e.op === '!=') return a !== b ? 1 : 0;
    }
    if (e.kind === 'Assign') {
      const rval = Number(evalExpr(e.right, envs));
      const fn = (cur) => {
        if (e.op === '=') return rval;
        if (e.op === '+=') return cur + rval;
        if (e.op === '-=') return cur - rval;
        if (e.op === '*=') return cur * rval;
        if (e.op === '/=') { if (rval === 0) throw { runtime: true, status: 'runtime_error', line: e.line, col: e.col, msg: 'Division by zero' }; return cur / rval; }
        if (e.op === '%=') return Math.trunc(cur) % Math.trunc(rval);
        return rval;
      };
      return applyMutation(e.left, fn, envs, e.line, e.col);
    }
    if (e.kind === 'Call') {
      const name = e.callee;
      if (name === 'printf') {
        const vals = e.args.map((a) => evalExpr(a, envs));
        pushOut(formatPrintf(String(vals[0] ?? ''), vals.slice(1)));
        return 0;
      }
      if (name === 'puts') {
        const v = evalExpr(e.args[0], envs);
        pushOut(`${String(v ?? '')}\n`);
        return 0;
      }
      if (name === 'putchar') {
        const v = evalExpr(e.args[0], envs);
        pushOut(String.fromCharCode(Number(v ?? 0)));
        return v;
      }
      if (name === 'scanf') {
        const fmt = String(evalExpr(e.args[0], envs));
        const specs = [...fmt.matchAll(/%[diufcs]/g)].map((m) => m[0]);
        let count = 0;
        for (let k = 0; k < specs.length && k + 1 < e.args.length; k += 1) {
          const rawArg = evalExpr(e.args[k + 1], envs);
          const target = rawArg?.__ref || e.args[k + 1];
          if (stdinIdx >= stdinQueue.length) break;
          const tok = stdinQueue[stdinIdx++];
          const parsed = specs[k] === '%c' ? tok.charCodeAt(0) : Number(tok);
          applyMutation(target, () => (Number.isNaN(parsed) ? 0 : parsed), envs, e.line, e.col);
          count += 1;
        }
        return count;
      }
      if (name === 'sqrt') return Math.sqrt(Number(evalExpr(e.args[0], envs)));
      if (name === 'pow') return Math.pow(Number(evalExpr(e.args[0], envs)), Number(evalExpr(e.args[1], envs)));
      if (name === 'abs' || name === 'fabs') return Math.abs(Number(evalExpr(e.args[0], envs)));
      // string.h built-ins!
      if (name === 'strlen') return String(evalExpr(e.args[0], envs) ?? '').length;
      if (name === 'strcmp') {
        const a = String(evalExpr(e.args[0], envs) ?? '');
        const b = String(evalExpr(e.args[1], envs) ?? '');
        return a === b ? 0 : a < b ? -1 : 1;
      }
      if (name === 'strcpy') {
        const srcStr = String(evalExpr(e.args[1], envs) ?? '');
        const dstNode = e.args[0];
        if (dstNode?.kind === 'Ident') {
          const cell = lookup(envs, dstNode.name, e.line, e.col);
          cell.val = srcStr;
          cell.isArr = false;
        }
        return srcStr;
      }

      const fnDef = funcMap.get(name);
      if (!fnDef) throw { runtime: true, status: 'compile_error', line: e.line, col: e.col, msg: `Undefined function '${name}'` };
      callDepth += 1;
      if (callDepth > 120) throw { runtime: true, status: 'runtime_error', line: e.line, col: e.col, msg: 'Stack overflow (recursion depth > 120).' };
      const fnEnv = new Map();
      fnDef.params.forEach((p, idx) => {
        const v = e.args[idx] ? evalExpr(e.args[idx], envs) : 0;
        if (p.isArr && Array.isArray(v)) fnEnv.set(p.name, { type: p.type, isArr: true, arr: v });
        else fnEnv.set(p.name, { type: p.type, isArr: false, val: p.type === 'int' ? Math.trunc(Number(v)) : Number(v) });
      });
      let retVal = 0;
      try {
        execBlock(fnDef.body, [globalEnv, fnEnv]);
      } catch (sig) {
        if (sig instanceof ReturnSig) retVal = sig.val ?? 0;
        else { callDepth -= 1; throw sig; }
      }
      callDepth -= 1;
      return retVal;
    }
    return 0;
  }

  function applyMutation(lhs, fn, envs, line, col) {
    if (lhs.kind === 'Ident') {
      const cell = lookup(envs, lhs.name, line, col);
      return setVar(envs, lhs.name, fn(cell.val), line, col);
    }
    if (lhs.kind === 'Index') {
      const cell = lookup(envs, lhs.target.name, line, col);
      const idx = Math.trunc(evalExpr(lhs.index, envs));
      if (idx < 0 || idx >= cell.arr.length) throw { runtime: true, status: 'runtime_error', line, col, msg: `Array index ${idx} out of bounds (0..${cell.arr.length - 1})` };
      const nv = fn(cell.arr[idx]);
      cell.arr[idx] = cell.type === 'int' ? Math.trunc(nv) : nv;
      return cell.arr[idx];
    }
    if (lhs.kind === 'Member') {
      const cell = lookup(envs, lhs.target.name, line, col);
      if (!cell.isStruct || !cell.fields.has(lhs.member)) {
        throw { runtime: true, status: 'runtime_error', line, col, msg: `Struct '${lhs.target.name}' has no member '${lhs.member}'` };
      }
      const fc = cell.fields.get(lhs.member);
      const nv = fn(fc.val);
      fc.val = fc.type === 'int' ? Math.trunc(nv) : nv;
      return fc.val;
    }
    throw { runtime: true, status: 'compile_error', line, col, msg: 'Invalid assignment target' };
  }

  function execDecl(decl, envs) {
    const scope = envs[envs.length - 1];
    for (const it of decl.items) {
      if (String(it.varType).startsWith('struct:')) {
        const sName = it.varType.slice(7);
        const sDef = structDefs.get(sName);
        if (!sDef) throw { runtime: true, status: 'compile_error', line: it.line, col: it.col, msg: `Undefined struct '${sName}'` };
        const fields = new Map();
        sDef.fields.forEach((f) => fields.set(f.name, { type: f.type, isArr: false, val: f.type === 'char' ? '' : 0 }));
        scope.set(it.name, { type: it.varType, isStruct: true, fields });
      } else if (it.varType === 'char' && it.init?.kind === 'StringLit') {
        scope.set(it.name, { type: 'string', isArr: false, val: it.init.value });
      } else if (it.arrSize || it.init?.kind === 'ArrayInit') {
        const initVals = it.init?.kind === 'ArrayInit' ? it.init.vals.map((v) => evalExpr(v, envs)) : [];
        const len = it.arrSize ? Math.max(0, Math.min(2000, Math.trunc(evalExpr(it.arrSize, envs)))) : initVals.length;
        const arr = Array.from({ length: Math.max(len, initVals.length) }, (_, idx) => (idx < initVals.length ? (it.varType === 'int' ? Math.trunc(initVals[idx]) : initVals[idx]) : 0));
        scope.set(it.name, { type: it.varType, isArr: true, arr });
      } else {
        const val = it.init ? evalExpr(it.init, envs) : 0;
        scope.set(it.name, { type: it.varType, isArr: false, val: it.varType === 'int' ? Math.trunc(Number(val)) : Number(val) });
      }
    }
  }

  function execBlock(block, envs) {
    const nextEnvs = [...envs, new Map()];
    for (const s of block.stmts) execStmt(s, nextEnvs);
  }

  function execStmt(s, envs) {
    if (!s || s.kind === 'Empty') return;
    tick(s.line, 1);
    if (s.kind === 'Block') execBlock(s, envs);
    else if (s.kind === 'VarDecl') execDecl(s, envs);
    else if (s.kind === 'ExprStmt') evalExpr(s.expr, envs);
    else if (s.kind === 'Return') throw new ReturnSig(s.expr ? evalExpr(s.expr, envs) : 0);
    else if (s.kind === 'Break') throw BREAK_SIG;
    else if (s.kind === 'Continue') throw CONT_SIG;
    else if (s.kind === 'If') {
      if (evalExpr(s.cond, envs)) execStmt(s.thenBranch, envs);
      else if (s.elseBranch) execStmt(s.elseBranch, envs);
    } else if (s.kind === 'While') {
      while (evalExpr(s.cond, envs)) {
        try { execStmt(s.body, envs); } catch (sig) { if (sig === BREAK_SIG) break; if (sig === CONT_SIG) continue; throw sig; }
      }
    } else if (s.kind === 'DoWhile') {
      do {
        try { execStmt(s.body, envs); } catch (sig) { if (sig === BREAK_SIG) break; if (sig === CONT_SIG) continue; throw sig; }
      } while (evalExpr(s.cond, envs));
    } else if (s.kind === 'Switch') {
      const targetVal = evalExpr(s.expr, envs);
      let matched = false;
      for (const c of s.cases) {
        if (!matched && evalExpr(c.value, envs) === targetVal) matched = true;
        if (matched) {
          try { for (const cs of c.stmts) execStmt(cs, envs); }
          catch (sig) { if (sig === BREAK_SIG) return; throw sig; }
        }
      }
      if (!matched && s.defaultStmts) {
        try { for (const ds of s.defaultStmts) execStmt(ds, envs); }
        catch (sig) { if (sig === BREAK_SIG) return; throw sig; }
      }
    } else if (s.kind === 'For') {
      const fEnvs = [...envs, new Map()];
      if (s.init) execStmt(s.init, fEnvs);
      while (!s.cond || evalExpr(s.cond, fEnvs)) {
        try { execStmt(s.body, fEnvs); } catch (sig) { if (sig === BREAK_SIG) break; if (sig === CONT_SIG) { if (s.step) evalExpr(s.step, fEnvs); continue; } throw sig; }
        if (s.step) evalExpr(s.step, fEnvs);
      }
    }
  }

  let exitCode = 0;
  let status = 'succeeded';
  let stderr = '';
  try {
    ast.globals.forEach((g) => execDecl(g, [globalEnv]));
    const mainFn = funcMap.get('main');
    try {
      execBlock(mainFn.body, [globalEnv]);
    } catch (sig) {
      if (sig instanceof ReturnSig) exitCode = Math.trunc(Number(sig.val ?? 0));
      else throw sig;
    }
  } catch (err) {
    if (err?.runtime) {
      status = err.status || 'runtime_error';
      exitCode = status === 'time_limit' ? 124 : 1;
      const d = makeDiag('error', err.line || 1, err.col || 1, err.msg, entryFile);
      diagnostics.push(d);
      stderr = `${entryFile}:${d.line}:${d.col}: ${status}: ${d.message}`;
    } else {
      status = 'runtime_error';
      exitCode = 1;
      stderr = String(err?.message || err);
    }
  }

  return {
    status,
    stdout,
    stderr,
    exitCode,
    diagnostics,
    tokensCount: Math.max(0, tokens.length - 1),
    astSummary,
    irText,
    compileMs,
    execMs: Math.max(1, Date.now() - tExecStart),
    stepsExecuted: steps,
  };
}
