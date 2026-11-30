#!/usr/bin/env node
// Copies a SQLite database consistently while another process (the live server) has it open.
//
//   node ops/backup-db.mjs <source.db> <backup.db>
//
// auth.db runs in WAL mode: recent commits live in auth.db-wal until a checkpoint,
// so `cp auth.db` can copy a stale or torn file. SQLite's online backup reads a
// committed snapshot through the WAL into one self-contained file. (sqlite3 is not
// installed here; this uses the app's own better-sqlite3.)
import Database from 'better-sqlite3';

const [source, target] = process.argv.slice(2);
if (!source || !target) {
  console.error('usage: node ops/backup-db.mjs <source.db> <backup.db>');
  process.exit(2);
}

const db = new Database(source, { readonly: true, fileMustExist: true });
await db.backup(target);
db.close();
