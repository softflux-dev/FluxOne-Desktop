import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectDb, closeDb } from '../config/database.js';
import { unifyInvoiceUids } from './migrations/020_unify_invoice_uids.js';
import { canonicalizeInvoiceOutbox } from './migrations/021_canonical_invoice_outbox.js';
import { addInvoiceDocuments } from './migrations/026_invoice_documents.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isMain = path.resolve(process.argv[1] || '') === __filename;
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const CODE_MIGRATIONS = {
  '020_unify_invoice_uids.js': unifyInvoiceUids,
  '021_canonical_invoice_outbox.js': canonicalizeInvoiceOutbox,
  '026_invoice_documents.js': addInvoiceDocuments,
};
const RENAMED_MIGRATIONS = {
  '031_product_discount_overrides.sql': '030_product_discount_overrides.sql',
};

function ensureMigrationsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function listMigrationFiles() {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql') || Object.hasOwn(CODE_MIGRATIONS, file))
    .sort();
}

export function migrate() {
  const db = connectDb();
  ensureMigrationsTable(db);
  const applied = new Set(
    db.prepare('SELECT id FROM schema_migrations').all().map((row) => row.id)
  );
  const files = listMigrationFiles();
  const insert = db.prepare(
    'INSERT INTO schema_migrations (id) VALUES (?)'
  );
  const hasApplied = db.prepare('SELECT 1 FROM schema_migrations WHERE id = ?');
  const recordRenamed = db.prepare(
    'INSERT INTO schema_migrations (id, applied_at) SELECT ?, applied_at FROM schema_migrations WHERE id = ?'
  );
  const applyOne = db.transaction((fileName) => {
    if (hasApplied.get(fileName)) return false;
    const previousName = RENAMED_MIGRATIONS[fileName];
    if (previousName && recordRenamed.run(fileName, previousName).changes) return true;
    if (Object.hasOwn(CODE_MIGRATIONS, fileName)) CODE_MIGRATIONS[fileName](db);
    else db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, fileName), 'utf8'));
    insert.run(fileName);
    return true;
  });
  let count = 0;
  for (const fileName of files) {
    if (applied.has(fileName)) {
      continue;
    }
    if (!applyOne.immediate(fileName)) continue;
    count += 1;
    console.log(`Applied ${fileName}`);
  }
  if (count === 0) {
    console.log('No new migrations.');
  } else {
    console.log(`Applied ${count} migration(s).`);
  }
}

if (isMain) {
  try {
    migrate();
  } catch (error) {
    console.error('Migration failed:', error.message);
    process.exitCode = 1;
  } finally {
    closeDb();
  }
}
