# CodeForge — C Compiler as a Service (Zero-Based Multi-Tenant SaaS)

Built directly from [`codeforge-compiler_BRD_DFD.pdf`](./codeforge-compiler_BRD_DFD.pdf) (**v2.0 Zero-SaaS Baseline**) using **JavaScript (ES Modules)**, **React 19 + Vite 6**, **Node.js + Express**, and **PostgreSQL**.

## Key Features
- **Real Pure-JS C99/C11 Teaching-Subset Compiler Engine** (`server/src/cSubsetEngine.js`): Preprocessor → Lexer → Recursive-Descent Parser/AST → 3-Address IR Generator → Safe Bounded VM Interpreter (zero host `exec()`).
- **Zero-Trust Multi-Tenancy & RBAC**: Server-derived `tenant_id`, workspace switching, member invites, cross-tenant denial logging.
- **IDE Workspace**: Multi-file C projects, autosave/versioning, immutable snapshots, read-only share links, `stdin`, `stdout`/`stderr`, clickable line/column diagnostics with fix hints, AST/IR viewer, Tokens preview, and `Ctrl+Enter` run shortcut.
- **Learning Exercises**: Automated stdin/stdout test-case grader.
- **Atomic Quotas & Billing**: Pre-run credit reservation (`SELECT ... FOR UPDATE`), plans (`Free`, `Pro`, `Team`, `Enterprise`), HMAC-SHA256 verified idempotent webhook handler, invoices.
- **Platform Admin Console**: Tenant directory, suspend/activate, global execution kill-switch, job metrics, and append-only audit trail.

## Quick Start
```powershell
copy .env.example .env
# Update DATABASE_URL in .env with your PostgreSQL password
npm.cmd install
npm.cmd run db:migrate
npm.cmd run db:seed
npm.cmd run dev:api   # http://localhost:3006
npm.cmd run dev       # http://localhost:5180
```

## Demo Accounts
- **Platform Admin:** `admin@codeforge.local` / `Admin@123`
- **Team Owner:** `owner@codeforge.local` / `Owner@123`
- **Workspace Member:** `dev@codeforge.local` / `Dev@123`
