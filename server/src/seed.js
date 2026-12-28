import { hashPassword } from './auth.js';
import { currentPeriod, pool } from './db.js';

const PLANS = [
  ['free', 'Free (Starter)', 0, 150, 1, 5000, 128, 1, 1, 20, 7],
  ['pro', 'Pro Developer', 900, 2500, 3, 10000, 256, 3, 5, 250, 30],
  ['team', 'Team / Classroom', 2900, 12000, 10, 15000, 512, 10, 15, 2048, 90],
  ['enterprise', 'Enterprise', 9900, 100000, 25, 20000, 1024, 50, 100, 10240, 365],
];

for (const p of PLANS) {
  await pool.query(
    `INSERT INTO plans (code, name, price_cents, monthly_runs, max_concurrency, max_time_ms, max_memory_mb, max_workspaces, max_seats, max_storage_mb, log_retention_days)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (code) DO UPDATE SET
       name = EXCLUDED.name, price_cents = EXCLUDED.price_cents, monthly_runs = EXCLUDED.monthly_runs,
       max_concurrency = EXCLUDED.max_concurrency, max_time_ms = EXCLUDED.max_time_ms,
       max_memory_mb = EXCLUDED.max_memory_mb, max_workspaces = EXCLUDED.max_workspaces,
       max_seats = EXCLUDED.max_seats, max_storage_mb = EXCLUDED.max_storage_mb`,
    p,
  );
}

await pool.query(
  `INSERT INTO platform_settings (key, value_json)
   VALUES ('kill_switch', '{"paused": false, "reason": ""}'::jsonb)
   ON CONFLICT (key) DO NOTHING`,
);

// Seed demo users
async function ensureUser(displayName, email, password, role = 'user') {
  const existing = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  if (existing.rows[0]) return existing.rows[0].id;
  const ins = await pool.query(
    `INSERT INTO users (display_name, email, password_hash, platform_role, email_verified)
     VALUES ($1,$2,$3,$4,true) RETURNING id`,
    [displayName, email, hashPassword(password), role],
  );
  return ins.rows[0].id;
}

const adminId = await ensureUser('Platform Admin', 'admin@codeforge.local', 'Admin@123', 'platform_admin');
const ownerId = await ensureUser('Raveen Owner', 'owner@codeforge.local', 'Owner@123', 'user');
const devId = await ensureUser('Aanya Dev', 'dev@codeforge.local', 'Dev@123', 'user');

// Seed Team Workspace
let teamTenantId;
const tFound = await pool.query(`SELECT id FROM tenants WHERE slug = 'raveen-labs-team'`);
if (tFound.rows[0]) {
  teamTenantId = tFound.rows[0].id;
} else {
  const tIns = await pool.query(
    `INSERT INTO tenants (name, slug, plan_code, owner_user_id, billing_period)
     VALUES ('Raveen Labs Workspace', 'raveen-labs-team', 'pro', $1, $2) RETURNING id`,
    [ownerId, currentPeriod()],
  );
  teamTenantId = tIns.rows[0].id;
}

await pool.query(
  `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1,$2,'owner') ON CONFLICT DO NOTHING`,
  [teamTenantId, ownerId],
);
await pool.query(
  `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1,$2,'member') ON CONFLICT DO NOTHING`,
  [teamTenantId, devId],
);
await pool.query(
  `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1,$2,'owner') ON CONFLICT DO NOTHING`,
  [teamTenantId, adminId],
);

// Starter C Projects
const STARTER_PROJECTS = [
  {
    name: 'Hello CodeForge',
    desc: 'Your first C program running inside the isolated Zero-SaaS sandbox.',
    key: 'hello_world',
    code: `#include <stdio.h>\n\nint main() {\n    int year = 2026;\n    printf("Welcome to CodeForge CaaS (%d)!\\n", year);\n    printf("Zero-SaaS multi-tenant sandbox is active.\\n");\n    return 0;\n}\n`,
  },
  {
    name: 'Fibonacci Recursion',
    desc: 'Demonstrates recursive functions, loops, and stack depth limits.',
    key: 'fibonacci',
    code: `#include <stdio.h>\n\nint fib(int n) {\n    if (n <= 1) return n;\n    return fib(n - 1) + fib(n - 2);\n}\n\nint main() {\n    int count = 10;\n    printf("First %d Fibonacci numbers:\\n", count);\n    for (int i = 0; i < count; i++) {\n        printf("%d ", fib(i));\n    }\n    printf("\\n");\n    return 0;\n}\n`,
  },
  {
    name: 'Bubble Sort Arrays',
    desc: 'Classic array sorting algorithm with bounds-checked indexing.',
    key: 'bubble_sort',
    code: `#include <stdio.h>\n\nint main() {\n    int arr[6] = {42, 15, 8, 23, 4, 16};\n    int n = 6;\n    for (int i = 0; i < n - 1; i++) {\n        for (int j = 0; j < n - i - 1; j++) {\n            if (arr[j] > arr[j + 1]) {\n                int tmp = arr[j];\n                arr[j] = arr[j + 1];\n                arr[j + 1] = tmp;\n            }\n        }\n    }\n    printf("Sorted array: ");\n    for (int i = 0; i < n; i++) {\n        printf("%d ", arr[i]);\n    }\n    printf("\\n");\n    return 0;\n}\n`,
  },
];

for (const pr of STARTER_PROJECTS) {
  const ex = await pool.query('SELECT id FROM projects WHERE tenant_id = $1 AND name = $2', [teamTenantId, pr.name]);
  if (ex.rows[0]) continue;
  const pIns = await pool.query(
    `INSERT INTO projects (tenant_id, name, description, template_key, created_by)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [teamTenantId, pr.name, pr.desc, pr.key, ownerId],
  );
  await pool.query(
    `INSERT INTO source_files (tenant_id, project_id, file_path, content, version_num, updated_by)
     VALUES ($1,$2,'main.c',$3,1,$4)`,
    [teamTenantId, pIns.rows[0].id, pr.code, ownerId],
  );
}

// Learning Exercises with Automated Test Cases
const EXERCISES = [
  {
    slug: 'sum-two-numbers',
    title: 'Sum of Two Numbers',
    difficulty: 'Beginner',
    prompt: 'Read two integers a and b from stdin using scanf, and print their sum.',
    starter_code: `#include <stdio.h>\n\nint main() {\n    int a = 0, b = 0;\n    scanf("%d %d", &a, &b);\n    printf("%d\\n", a + b);\n    return 0;\n}\n`,
    tests: [
      { name: 'Positive integers', stdin: '12 30', expected: '42' },
      { name: 'With negative', stdin: '-5 19', expected: '14' },
    ],
  },
  {
    slug: 'factorial-n',
    title: 'Factorial Calculator',
    difficulty: 'Beginner',
    prompt: 'Read integer n from stdin and print n! (factorial of n).',
    starter_code: `#include <stdio.h>\n\nint fact(int n) {\n    if (n <= 1) return 1;\n    return n * fact(n - 1);\n}\n\nint main() {\n    int n = 0;\n    scanf("%d", &n);\n    printf("%d\\n", fact(n));\n    return 0;\n}\n`,
    tests: [
      { name: 'fact(5)', stdin: '5', expected: '120' },
      { name: 'fact(0)', stdin: '0', expected: '1' },
    ],
  },
  {
    slug: 'even-or-odd',
    title: 'Even or Odd Classifier',
    difficulty: 'Beginner',
    prompt: 'Read integer n. Print "EVEN" if divisible by 2, else print "ODD".',
    starter_code: `#include <stdio.h>\n\nint main() {\n    int n = 0;\n    scanf("%d", &n);\n    if (n % 2 == 0) printf("EVEN\\n");\n    else printf("ODD\\n");\n    return 0;\n}\n`,
    tests: [
      { name: 'Even case', stdin: '18', expected: 'EVEN' },
      { name: 'Odd case', stdin: '7', expected: 'ODD' },
    ],
  },
  {
    slug: 'array-max',
    title: 'Maximum in 5 Numbers',
    difficulty: 'Intermediate',
    prompt: 'Read 5 integers into an array and print the largest value.',
    starter_code: `#include <stdio.h>\n\nint main() {\n    int a[5];\n    for (int i = 0; i < 5; i++) {\n        scanf("%d", &a[i]);\n    }\n    int mx = a[0];\n    for (int i = 1; i < 5; i++) {\n        if (a[i] > mx) mx = a[i];\n    }\n    printf("%d\\n", mx);\n    return 0;\n}\n`,
    tests: [
      { name: 'Mixed array', stdin: '3 91 12 44 18', expected: '91' },
      { name: 'Negative array', stdin: '-12 -4 -99 -2 -8', expected: '-2' },
    ],
  },
];

for (const ex of EXERCISES) {
  await pool.query(
    `INSERT INTO exercises (slug, title, difficulty, prompt, starter_code, tests_json)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)
     ON CONFLICT (slug) DO UPDATE SET title = EXCLUDED.title, prompt = EXCLUDED.prompt, starter_code = EXCLUDED.starter_code, tests_json = EXCLUDED.tests_json`,
    [ex.slug, ex.title, ex.difficulty, ex.prompt, ex.starter_code, JSON.stringify(ex.tests)],
  );
}

console.log('Seed complete! Demo accounts:');
console.log('  Platform Admin: admin@codeforge.local / Admin@123');
console.log('  Team Owner:     owner@codeforge.local / Owner@123');
console.log('  Member Dev:     dev@codeforge.local   / Dev@123');
await pool.end();
