import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import dotenv from 'dotenv';

dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sqlDir = path.resolve(__dirname, '../sql');

// Auto-create database `codeforge` on local Postgres if it does not exist yet
const dbUrl = new URL(process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/codeforge');
const targetDb = dbUrl.pathname.replace(/^\//, '') || 'codeforge';
const adminUrl = new URL(dbUrl.toString());
adminUrl.pathname = '/postgres';

if (process.env.DATABASE_SSL !== 'true') {
  const adminClient = new pg.Client({ connectionString: adminUrl.toString(), ssl: false });
  await adminClient.connect();
  const exists = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [targetDb]);
  if (!exists.rows[0]) {
    await adminClient.query(`CREATE DATABASE "${targetDb.replace(/"/g, '""')}"`);
    console.log(`Created PostgreSQL database: ${targetDb}`);
  }
  await adminClient.end();
}

const pool = new pg.Pool({
  connectionString: dbUrl.toString(),
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
});

const files = (await fs.readdir(sqlDir)).filter((f) => f.endsWith('.sql')).sort();
for (const file of files) {
  const sql = await fs.readFile(path.join(sqlDir, file), 'utf8');
  await pool.query(sql);
  console.log(`Applied ${file}`);
}
console.log('CodeForge PostgreSQL schema is up to date.');
await pool.end();
