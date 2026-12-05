import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createHostedClient, schema } from './database.mjs';

const root = new URL('./', import.meta.url);
const local = new DatabaseSync(process.env.TEST_DB || fileURLToPath(new URL('data/test.sqlite', root)), { readOnly: true });
const tables = {
  banks: ['id', 'filename', 'raw', 'digest'],
  questions: ['id', 'bank_id', 'topic', 'stem', 'options', 'key', 'solution', 'subject'],
  attempts: ['id', 'topic', 'started', 'finished', 'subject'],
  answers: ['attempt_id', 'position', 'question_id', 'selected', 'answered'],
};
const data = {};
try {
  local.exec('BEGIN');
  for (const [table, columns] of Object.entries(tables)) {
    data[table] = local.prepare(`SELECT ${columns.join(', ')} FROM ${table} ORDER BY 1, 2`).all();
  }
} finally {
  local.close();
}
const fingerprint = createHash('sha256').update(JSON.stringify(data)).digest('hex');
const remote = await createHostedClient();
try {
  await remote.batch([
    ...schema.split(';').map(part => part.trim()).filter(Boolean),
    'CREATE TABLE IF NOT EXISTS migration_source (id INTEGER PRIMARY KEY CHECK (id = 1), fingerprint TEXT NOT NULL)',
  ], 'write');
  const migration = await remote.execute('SELECT fingerprint FROM migration_source WHERE id = 1');
  if (migration.rows[0]?.fingerprint !== fingerprint) {
    if (migration.rows.length) throw new Error('La base remota ya tiene otra importación. Conserva sus datos y utiliza una base nueva para esta copia.');
    const contents = await remote.execute('SELECT EXISTS(SELECT 1 FROM banks) OR EXISTS(SELECT 1 FROM attempts) AS populated');
    if (contents.rows[0].populated) throw new Error('La base remota ya tiene datos. Usa una base vacía para la primera migración.');
    const statements = [{ sql: 'INSERT INTO migration_source (id, fingerprint) VALUES (1, ?)', args: [fingerprint] }];
    for (const [table, rows] of Object.entries(data)) {
      const columns = tables[table];
      const values = '(' + columns.map(() => '?').join(', ') + ')';
      for (let i = 0; i < rows.length; i += 25) {
        const batch = rows.slice(i, i + 25);
        statements.push({
          sql: `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${batch.map(() => values).join(', ')}`,
          args: batch.flatMap(row => columns.map(column => row[column])),
        });
      }
    }
    await remote.batch(statements, 'write');
  }
  console.log(`Base verificada: ${data.questions.length} preguntas, ${data.attempts.length} intentos.`);
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    const blob = await import('@vercel/blob');
    const directory = new URL('cache/', root);
    const files = await readdir(directory).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    let count = 0;
    for (const file of files.filter(name => /^[a-f0-9]{64}\.mp3$/.test(name))) {
      if (await blob.get(file, { access: 'private', useCache: false })) continue;
      const audio = await readFile(new URL(file, directory));
      if (!audio.length) continue;
      await blob.put(file, audio, { access: 'private', contentType: 'audio/mpeg' });
      count += 1;
    }
    console.log(`Audios copiados: ${count}.`);
  }
} finally {
  remote.close();
}
