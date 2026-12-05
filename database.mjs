import { mkdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const storage = new URL('./data/', import.meta.url);

export const mixSchema = `
  CREATE TABLE IF NOT EXISTS mix_attempts (
    attempt_id INTEGER PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK (mode IN ('mix', 'mix-review'))
  );
  CREATE TABLE IF NOT EXISTS mix_queue (
    subject TEXT NOT NULL, mode TEXT NOT NULL,
    question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE, ordinal INTEGER NOT NULL,
    PRIMARY KEY (subject, mode, question_id)
  );
  CREATE INDEX IF NOT EXISTS mix_queue_order ON mix_queue (subject, mode, ordinal);
  CREATE TABLE IF NOT EXISTS mix_presented (
    attempt_id INTEGER NOT NULL, position INTEGER NOT NULL,
    PRIMARY KEY (attempt_id, position),
    FOREIGN KEY (attempt_id, position) REFERENCES answers(attempt_id, position) ON DELETE CASCADE
  );
`;

export const schema = `
  CREATE TABLE IF NOT EXISTS banks (
    id INTEGER PRIMARY KEY, filename TEXT NOT NULL, raw TEXT NOT NULL, digest TEXT NOT NULL UNIQUE
  );
  CREATE TABLE IF NOT EXISTS questions (
    id INTEGER PRIMARY KEY, bank_id INTEGER NOT NULL REFERENCES banks(id), topic TEXT NOT NULL,
    stem TEXT NOT NULL, options TEXT NOT NULL, key TEXT NOT NULL, solution TEXT NOT NULL, subject TEXT
  );
  CREATE TABLE IF NOT EXISTS attempts (
    id INTEGER PRIMARY KEY, topic TEXT, started TEXT NOT NULL, finished TEXT, subject TEXT
  );
  CREATE TABLE IF NOT EXISTS audio_locks (
    filename TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS answers (
    attempt_id INTEGER NOT NULL REFERENCES attempts(id), position INTEGER NOT NULL,
    question_id INTEGER NOT NULL REFERENCES questions(id), selected TEXT, answered TEXT,
    PRIMARY KEY (attempt_id, position)
  );
  ${mixSchema}
`;

export async function openDatabase({ hosted = false } = {}) {
  if (hosted) return openHostedDatabase();
  await mkdir(storage, { recursive: true });
  const local = new DatabaseSync(process.env.TEST_DB || fileURLToPath(new URL('test.sqlite', storage)));
  local.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  local.exec(schema);
  local.exec('BEGIN IMMEDIATE');
  try {
    for (const table of ['questions', 'attempts']) {
      if (!local.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === 'subject')) {
        local.exec(`ALTER TABLE ${table} ADD COLUMN subject TEXT`);
      }
    }
    local.exec('COMMIT');
  } catch (error) {
    local.exec('ROLLBACK');
    local.close();
    throw error;
  }

  const connection = {
    execute: (sql, args = []) => local.prepare(sql).run(...args),
    all: (sql, args = []) => local.prepare(sql).all(...args),
  };
  let queue = Promise.resolve();
  return {
    use(callback, write = false) {
      const job = queue.then(async () => {
        if (!write) return callback(connection);
        local.exec('BEGIN IMMEDIATE');
        try {
          const result = await callback(connection);
          local.exec('COMMIT');
          return result;
        } catch (error) {
          local.exec('ROLLBACK');
          throw error;
        }
      });
      queue = job.catch(() => {});
      return job;
    },
    close: () => local.close(),
  };
}

export async function createHostedClient() {
  const { TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: authToken } = process.env;
  if (!url || !authToken) throw new Error('Configura TURSO_DATABASE_URL y TURSO_AUTH_TOKEN.');
  const { createClient } = await import('@libsql/client/web');
  return createClient({ url, authToken });
}

async function openHostedDatabase() {
  const client = await createHostedClient();
  return {
    async use(callback, write = false) {
      const tx = write ? await client.transaction('write') : null;
      const executor = tx || client;
      try {
        const result = await callback({
          execute: async (sql, args = []) => {
            const result = await executor.execute({ sql, args });
            return { changes: result.rowsAffected, lastInsertRowid: Number(result.lastInsertRowid) };
          },
          all: async (sql, args = []) => (await executor.execute({ sql, args })).rows,
        });
        if (tx) await tx.commit();
        return result;
      } finally {
        tx?.close();
      }
    },
    close: () => client.close(),
  };
}
