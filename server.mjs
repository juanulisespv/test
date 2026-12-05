import http from 'node:http';
import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { optionSpeech, parseBank } from './bank.mjs';

const root = new URL('./', import.meta.url);
const cache = new URL('cache/', root);
const storage = new URL('data/', root);
await Promise.all([mkdir(cache, { recursive: true }), mkdir(storage, { recursive: true })]);
const db = new DatabaseSync(process.env.TEST_DB || fileURLToPath(new URL('test.sqlite', storage)));
db.exec(`
  PRAGMA foreign_keys = ON;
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
  CREATE TABLE IF NOT EXISTS answers (
    attempt_id INTEGER NOT NULL REFERENCES attempts(id), position INTEGER NOT NULL,
    question_id INTEGER NOT NULL REFERENCES questions(id), selected TEXT, answered TEXT,
    PRIMARY KEY (attempt_id, position)
  );
`);

function transaction(callback) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

transaction(() => {
  for (const table of ['questions', 'attempts']) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === 'subject')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN subject TEXT`);
    }
  }
});

const digest = value => createHash('sha256').update(value).digest('hex');
const model = process.env.TTS_MODEL || 'gpt-4o-mini-tts';
const voices = ['marin', 'cedar', 'alloy', 'coral', 'nova', 'sage', 'shimmer'];
const originalInstructions = 'Lee exclusivamente el texto proporcionado, sin añadir, omitir ni reformular palabras. Castellano de España, tono docente natural, pausas claras entre opciones.';
const pending = new Map();

async function generateAudio(input, voice) {
  const instructions = voice === 'cedar' ? originalInstructions + ' Usa un tono grave.' : originalInstructions;
  const settings = { model, voice, input, response_format: 'mp3' };
  const supportsInstructions = !/^tts-1(?:-|$)/.test(model);
  if (supportsInstructions) settings.instructions = instructions;
  const key = digest(JSON.stringify([model, voice, settings.instructions ?? null, input]));
  if (!pending.has(key)) {
    const job = loadAudio(new URL(key + '.mp3', cache), settings);
    pending.set(key, job);
    job.finally(() => pending.delete(key)).catch(() => {});
  }
  return pending.get(key);
}

async function loadAudio(path, settings) {
  try {
    const data = await readFile(path);
    if (data.length) return data;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey || apiKey === 'pega_tu_clave_aqui') {
    throw new HttpError(503, 'Configura OPENAI_API_KEY para generar audio nuevo o selecciona la voz del navegador.');
  }
  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
    signal: AbortSignal.timeout(90000),
  });
  if (!response.ok) throw new HttpError(502, `OpenAI devolvió HTTP ${response.status} al generar el audio.`);
  const data = Buffer.from(await response.arrayBuffer());
  if (!data.length) throw new HttpError(502, 'OpenAI devolvió un audio vacío.');
  const temp = new URL(path.href + '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temp, data);
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
  return data;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new HttpError(413, 'El banco supera el límite de importación.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new HttpError(400, 'Solicitud JSON no válida.');
  }
}

function readSubject(subject = null) {
  if (subject !== null && !['ia', 'filo'].includes(subject)) throw new HttpError(400, 'Materia no válida.');
  return subject;
}

function importBank({ raw, filename, topic, subject }) {
  subject = readSubject(subject);
  if (typeof raw !== 'string' || typeof filename !== 'string' || !/\.(txt|json|bak)$/i.test(filename)
    || filename.length > 255 || typeof topic !== 'string' || !topic.trim() || topic.length > 120) {
    throw new HttpError(400, 'Selecciona un TXT o JSON e indica un tema de hasta 120 caracteres.');
  }
  let questions;
  try {
    questions = parseBank(raw, filename, topic);
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  const identity = [raw, questions.map(question => question.topic)];
  if (subject) identity.push(subject);
  const hash = digest(JSON.stringify(identity));
  return transaction(() => {
    const bank = db.prepare('INSERT OR IGNORE INTO banks (filename, raw, digest) VALUES (?, ?, ?)').run(filename, raw, hash);
    if (!bank.changes) return { count: questions.length, duplicate: true };
    const insert = db.prepare('INSERT INTO questions (bank_id, topic, stem, options, key, solution, subject) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const question of questions) {
      insert.run(bank.lastInsertRowid, question.topic, question.stem, JSON.stringify(question.options), question.key, question.solution, subject);
    }
    return { count: questions.length, duplicate: false };
  });
}

function startAttempt({ topic, subject }) {
  subject = readSubject(subject);
  if (topic !== null && typeof topic !== 'string') throw new HttpError(400, 'Tema no válido.');
  return transaction(() => {
    const questions = db.prepare(`
      SELECT id, stem, options FROM questions
      WHERE (? IS NULL OR topic = ?) AND (? IS NULL OR subject = ?) ORDER BY id
    `).all(topic, topic, subject, subject);
    if (!questions.length) throw new HttpError(400, 'No hay preguntas para el tema seleccionado.');
    const { lastInsertRowid: id } = db.prepare('INSERT INTO attempts (topic, started, subject) VALUES (?, ?, ?)').run(topic, new Date().toISOString(), subject);
    const insert = db.prepare('INSERT INTO answers (attempt_id, position, question_id) VALUES (?, ?, ?)');
    questions.forEach((question, index) => insert.run(id, index, question.id));
    return { id, questions: questions.map(question => ({ ...question, options: JSON.parse(question.options) })) };
  });
}

function recordAnswer({ attempt, position, selected }) {
  if (!Number.isSafeInteger(attempt) || !Number.isSafeInteger(position) || typeof selected !== 'string') {
    throw new HttpError(400, 'Respuesta no válida.');
  }
  return transaction(() => {
    const entry = db.prepare(`
      SELECT a.selected, q.options, q.key, q.solution FROM answers a
      JOIN questions q ON q.id = a.question_id WHERE a.attempt_id = ? AND a.position = ?
    `).get(attempt, position);
    if (!entry) throw new HttpError(404, 'Pregunta del intento no encontrada.');
    if (entry.selected !== null && entry.selected !== selected) throw new HttpError(409, 'Esta pregunta ya está corregida.');
    if (!JSON.parse(entry.options).some(option => option.key === selected)) throw new HttpError(400, 'La opción no existe.');
    if (entry.selected === null) {
      const now = new Date().toISOString();
      db.prepare('UPDATE answers SET selected = ?, answered = ? WHERE attempt_id = ? AND position = ?').run(selected, now, attempt, position);
      db.prepare(`UPDATE attempts SET finished = ? WHERE id = ? AND finished IS NULL
        AND NOT EXISTS (SELECT 1 FROM answers WHERE attempt_id = ? AND selected IS NULL)`).run(now, attempt, attempt);
    }
    return { correct: selected === entry.key, solution: entry.solution };
  });
}

function summary() {
  const topics = db.prepare(`
    SELECT q.subject, q.topic, COUNT(DISTINCT q.id) AS questions, COUNT(a.selected) AS answered,
           SUM(CASE WHEN a.selected = q.key THEN 1 ELSE 0 END) AS correct
    FROM questions q LEFT JOIN answers a ON a.question_id = q.id GROUP BY q.subject, q.topic
    ORDER BY q.subject, CAST(q.topic AS INTEGER), q.topic
  `).all();
  const history = db.prepare(`
    SELECT t.id, t.subject, t.topic, t.started, t.finished, COUNT(*) AS total,
      COUNT(a.selected) AS answered, SUM(CASE WHEN a.selected = q.key THEN 1 ELSE 0 END) AS correct
    FROM attempts t JOIN answers a ON a.attempt_id = t.id JOIN questions q ON q.id = a.question_id
    GROUP BY t.id ORDER BY t.id DESC
  `).all();
  return { topics, history };
}

const files = {
  '/': ['public/index.html', 'text/html'],
  '/app.js': ['public/app.js', 'text/javascript'],
  '/style.css': ['public/style.css', 'text/css'],
};
const port = Number(process.env.PORT || 3000);
const validHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);

const server = http.createServer(async (req, res) => {
  try {
    if (!validHosts.has(req.headers.host)) throw new HttpError(403, 'Host no permitido.');
    if (req.method === 'GET' && Object.hasOwn(files, req.url)) {
      const [path, type] = files[req.url];
      res.setHeader('Content-Type', type + '; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.end(await readFile(new URL(path, root)));
    }
    if (req.method === 'GET' && req.url === '/api/summary') return json(res, summary());
    if (req.method !== 'POST') throw new HttpError(404, 'Ruta no encontrada.');
    if (req.headers.origin !== `http://${req.headers.host}`) throw new HttpError(403, 'Origen no permitido.');
    const body = await readJson(req);
    if (req.url === '/api/import') return json(res, importBank(body));
    if (req.url === '/api/attempt') return json(res, startAttempt(body), 201);
    if (req.url === '/api/answer') return json(res, recordAnswer(body));
    if (req.url === '/api/speech') {
      if (!Number.isSafeInteger(body.id) || !voices.includes(body.voice)) throw new HttpError(400, 'Pregunta o voz no válidas.');
      const question = db.prepare('SELECT stem, options FROM questions WHERE id = ?').get(body.id);
      if (!question) throw new HttpError(404, 'Pregunta no encontrada.');
      const input = [question.stem, ...JSON.parse(question.options).map(optionSpeech)].join('\n\n');
      const data = await generateAudio(input, body.voice);
      res.setHeader('Content-Type', 'audio/mpeg');
      return res.end(data);
    }
    throw new HttpError(404, 'Ruta no encontrada.');
  } catch (error) {
    if (!(error instanceof HttpError)) console.error(error);
    if (!res.headersSent) json(res, { error: error.status ? error.message : 'La operación no pudo completarse.' }, error.status || 500);
  }
});
if (process.argv.includes('--import-local-banks')) {
  for (const [subject, directory] of [['ia', '../Tests_ia/'], ['filo', '../Tests_filo/']]) {
    let count = 0;
    let added = 0;
    for (let unit = 1; unit <= 12; unit += 1) {
      const extension = subject === 'filo' && unit === 7 ? 'bak' : 'txt';
      const filename = `Unidad ${String(unit).padStart(2, '0')}.${extension}`;
      const raw = await readFile(new URL(directory + filename, root), 'utf8');
      if (!new RegExp(`^Unidad +${unit}\\.\\s*$`, 'im').test(raw.split(/\r?\n/, 1)[0].replace(/^\uFEFF/, ''))) {
        throw new Error(`La cabecera de ${directory}${filename} no coincide con su tema.`);
      }
      const result = importBank({ raw, filename, subject, topic: String(unit) });
      count += result.count;
      if (!result.duplicate) added += result.count;
    }
    console.log(`${subject}: ${count} preguntas comprobadas, ${added} nuevas.`);
  }
  db.close();
} else {
  server.listen(port, '127.0.0.1', () => console.log(`Abre http://127.0.0.1:${port}`));
}
