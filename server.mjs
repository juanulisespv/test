import http from 'node:http';
import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { openDatabase } from './database.mjs';
import { optionSpeech, parseBank } from './bank.mjs';

const root = new URL('./', import.meta.url);
const cache = new URL('cache/', root);
const hosted = process.env.VERCEL === '1';
let database;
function useDb(callback, write = false) {
  database ??= openDatabase({ hosted }).catch(error => {
    database = undefined;
    throw error;
  });
  return database.then(db => db.use(callback, write));
}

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
    const job = loadAudio(key + '.mp3', settings);
    pending.set(key, job);
    job.finally(() => pending.delete(key)).catch(() => {});
  }
  return pending.get(key);
}

async function loadAudio(filename, settings) {
  if (!hosted) return loadOrGenerate(filename, settings);

  // The promise map only coordinates requests in the same Vercel instance.
  const owner = randomUUID();
  const deadline = Date.now() + 105000;
  const blob = await import('@vercel/blob');
  if (!process.env.BLOB_READ_WRITE_TOKEN) throw new HttpError(503, 'El almacenamiento de audio no está configurado.');
  while (Date.now() < deadline) {
    const stored = await readHostedAudio(blob, filename);
    if (stored) return stored;
    const lock = await useDb(db => db.execute(`
      INSERT INTO audio_locks (filename, owner, expires) VALUES (?, ?, ?)
      ON CONFLICT(filename) DO UPDATE SET owner = excluded.owner, expires = excluded.expires
      WHERE audio_locks.expires <= ?
    `, [filename, owner, Date.now() + 120000, Date.now()]));
    if (lock.changes) {
      try {
        const cached = await readHostedAudio(blob, filename);
        if (cached) return cached;
        if (Date.now() > deadline - 25000) throw new HttpError(503, 'Vuelve a pulsar Leer de nuevo para preparar el audio.');
        return await loadOrGenerate(filename, settings, blob);
      } finally {
        await useDb(db => db.execute('DELETE FROM audio_locks WHERE filename = ? AND owner = ?', [filename, owner]))
          .catch(error => console.error('Error al liberar la reserva de audio', error));
      }
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new HttpError(503, 'El audio sigue preparándose. Vuelve a pulsar Leer de nuevo.');
}

async function readHostedAudio(blob, filename) {
  const stored = await blob.get(filename, { access: 'private', useCache: false });
  if (stored?.statusCode === 200) return Buffer.from(await new Response(stored.stream).arrayBuffer());
}

async function loadOrGenerate(filename, settings, blob) {
  const path = new URL(filename, cache);
  if (!blob) {
    try {
      const data = await readFile(path);
      if (data.length) return data;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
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
  if (hosted) {
    await blob.put(filename, data, { access: 'private', contentType: 'audio/mpeg', allowOverwrite: true });
    return data;
  }
  await mkdir(cache, { recursive: true });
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
  return useDb(async db => {
    const bank = await db.execute('INSERT OR IGNORE INTO banks (filename, raw, digest) VALUES (?, ?, ?)', [filename, raw, hash]);
    if (!bank.changes) return { count: questions.length, duplicate: true };
    for (let offset = 0; offset < questions.length; offset += 25) {
      const group = questions.slice(offset, offset + 25);
      await db.execute(`INSERT INTO questions (bank_id, topic, stem, options, key, solution, subject)
        VALUES ${group.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}`, group.flatMap(question =>
        [bank.lastInsertRowid, question.topic, question.stem, JSON.stringify(question.options), question.key, question.solution, subject]));
    }
    return { count: questions.length, duplicate: false };
  }, true);
}

const questionScores = `
  WITH ranked AS (
    SELECT a.question_id, a.answered, a.selected = q.key AS correct,
      ROW_NUMBER() OVER (PARTITION BY a.question_id ORDER BY a.answered DESC, a.attempt_id DESC) AS recency
    FROM answers a JOIN questions q ON q.id = a.question_id
    WHERE a.selected IS NOT NULL
  ), scores AS (
    SELECT question_id, SUM(correct) AS hits, SUM(1 - correct) AS misses,
      MAX(CASE WHEN recency = 1 THEN correct END) AS lastCorrect,
      MAX(CASE WHEN correct = 0 THEN answered END) AS lastMiss
    FROM ranked GROUP BY question_id
  )
`;
const questionFilters = '(? IS NULL OR q.topic = ?) AND (? IS NULL OR q.subject = ?)';
const reviewOrder = 's.misses DESC, s.lastMiss DESC, q.id';

function startAttempt({ topic, subject, mode = 'all' }) {
  subject = readSubject(subject);
  if (topic !== null && typeof topic !== 'string') throw new HttpError(400, 'Tema no válido.');
  if (!['all', 'review', 'mix', 'mix-review'].includes(mode)) throw new HttpError(400, 'Modo de práctica no válido.');
  const mix = mode === 'mix' || mode === 'mix-review';
  if (mix && !subject) throw new HttpError(400, 'Elige IA o Filosofía para empezar un Mix.');
  return useDb(async db => {
    if (mode === 'mix') {
      await db.execute(`INSERT INTO mix_queue (subject, mode, question_id, ordinal)
        SELECT q.subject, 'mix', q.id,
          COALESCE((SELECT MAX(ordinal) FROM mix_queue WHERE subject = ? AND mode = 'mix'), 0)
          + ROW_NUMBER() OVER (ORDER BY random())
        FROM questions q WHERE q.subject = ?
          AND NOT EXISTS (SELECT 1 FROM mix_queue m WHERE m.subject = q.subject AND m.mode = 'mix' AND m.question_id = q.id)`,
      [subject, subject]);
    }
    const questions = mix ? await db.all(`
      SELECT q.id, q.stem, q.options FROM mix_queue m JOIN questions q ON q.id = m.question_id
      WHERE m.subject = ? AND m.mode = ? ORDER BY m.ordinal, q.id
    `, [subject, mode]) : await db.all(mode === 'review' ? `
      ${questionScores}
      SELECT q.id, q.stem, q.options FROM questions q JOIN scores s ON s.question_id = q.id
      WHERE s.misses > 0 AND ${questionFilters} ORDER BY ${reviewOrder}
    ` : `
      SELECT q.id, q.stem, q.options FROM questions q
      WHERE ${questionFilters} ORDER BY q.id
    `, [topic, topic, subject, subject]);
    if (!questions.length) {
      const emptyMessage = mode === 'mix-review' ? 'Todavía no hay preguntas falladas en Mix para esta materia.'
        : mode === 'review' ? 'Todavía no hay preguntas falladas para la selección.'
          : 'No hay preguntas para la selección.';
      throw new HttpError(400, emptyMessage);
    }
    const { lastInsertRowid: id } = await db.execute('INSERT INTO attempts (topic, started, subject) VALUES (?, ?, ?)',
      [mix ? null : topic, new Date().toISOString(), subject]);
    if (mix) await db.execute('INSERT INTO mix_attempts (attempt_id, mode) VALUES (?, ?)', [id, mode]);
    await db.execute(`INSERT INTO answers (attempt_id, position, question_id)
      SELECT ?, CAST(key AS INTEGER), value FROM json_each(?)`, [id, JSON.stringify(questions.map(q => q.id))]);
    return { id, mode, questions: questions.map(question => ({ ...question, options: JSON.parse(question.options) })) };
  }, true);
}

function rotateMix(db, { subject, mode, questionId }) {
  return db.execute(`UPDATE mix_queue SET ordinal =
    (SELECT MAX(ordinal) + 1 FROM mix_queue WHERE subject = ? AND mode = ?)
    WHERE subject = ? AND mode = ? AND question_id = ?`, [subject, mode, subject, mode, questionId]);
}

async function presentMix(db, attempt, position, entry) {
  if (entry.mode !== 'mix') return;
  const seen = await db.execute('INSERT OR IGNORE INTO mix_presented (attempt_id, position) VALUES (?, ?)', [attempt, position]);
  if (seen.changes) await rotateMix(db, entry);
}

function presentQuestion({ attempt, position }) {
  if (!Number.isSafeInteger(attempt) || !Number.isSafeInteger(position)) throw new HttpError(400, 'Pregunta no válida.');
  return useDb(async db => {
    const [entry] = await db.all(`
      SELECT a.question_id AS questionId, t.subject, m.mode FROM answers a
      JOIN attempts t ON t.id = a.attempt_id JOIN mix_attempts m ON m.attempt_id = t.id
      WHERE a.attempt_id = ? AND a.position = ?
    `, [attempt, position]);
    if (!entry || entry.mode !== 'mix') throw new HttpError(404, 'Pregunta de Mix no encontrada.');
    await presentMix(db, attempt, position, entry);
    return { presented: true };
  }, true);
}

function recordAnswer({ attempt, position, selected }) {
  if (!Number.isSafeInteger(attempt) || !Number.isSafeInteger(position) || typeof selected !== 'string') {
    throw new HttpError(400, 'Respuesta no válida.');
  }
  return useDb(async db => {
    const [entry] = await db.all(`
      SELECT a.selected, q.options, q.key, q.solution, a.question_id AS questionId, t.subject, m.mode
      FROM answers a JOIN questions q ON q.id = a.question_id JOIN attempts t ON t.id = a.attempt_id
      LEFT JOIN mix_attempts m ON m.attempt_id = t.id WHERE a.attempt_id = ? AND a.position = ?
    `, [attempt, position]);
    if (!entry) throw new HttpError(404, 'Pregunta del intento no encontrada.');
    if (entry.selected !== null && entry.selected !== selected) throw new HttpError(409, 'Esta pregunta ya está corregida.');
    if (!JSON.parse(entry.options).some(option => option.key === selected)) throw new HttpError(400, 'La opción no existe.');
    if (entry.selected === null) {
      if (entry.mode === 'mix') {
        await presentMix(db, attempt, position, entry);
        if (selected !== entry.key) {
          await db.execute(`INSERT OR IGNORE INTO mix_queue (subject, mode, question_id, ordinal)
            VALUES (?, 'mix-review', ?, COALESCE((SELECT MAX(ordinal) FROM mix_queue
               WHERE subject = ? AND mode = 'mix-review'), 0) + 1)`,
          [entry.subject, entry.questionId, entry.subject]);
        }
      } else if (entry.mode === 'mix-review') {
        await rotateMix(db, entry);
      }
      const now = new Date().toISOString();
      await db.execute('UPDATE answers SET selected = ?, answered = ? WHERE attempt_id = ? AND position = ?', [selected, now, attempt, position]);
      await db.execute(`UPDATE attempts SET finished = ? WHERE id = ? AND finished IS NULL
        AND NOT EXISTS (SELECT 1 FROM answers WHERE attempt_id = ? AND selected IS NULL)`, [now, attempt, attempt]);
    }
    return { correct: selected === entry.key, solution: entry.solution };
  }, true);
}

function summary() {
  return useDb(async db => {
    const topics = await db.all(`
      SELECT q.subject, q.topic, COUNT(DISTINCT q.id) AS questions, COUNT(a.selected) AS answered,
             SUM(CASE WHEN a.selected = q.key THEN 1 ELSE 0 END) AS correct
      FROM questions q LEFT JOIN answers a ON a.question_id = q.id GROUP BY q.subject, q.topic
      ORDER BY q.subject, CAST(q.topic AS INTEGER), q.topic
    `);
    const history = await db.all(`
      SELECT t.id, t.subject, t.topic, t.started, t.finished, m.mode, COUNT(*) AS total,
        COUNT(a.selected) AS answered, SUM(CASE WHEN a.selected = q.key THEN 1 ELSE 0 END) AS correct
      FROM attempts t JOIN answers a ON a.attempt_id = t.id JOIN questions q ON q.id = a.question_id
      LEFT JOIN mix_attempts m ON m.attempt_id = t.id
      GROUP BY t.id ORDER BY t.id DESC
    `);
    const scores = await db.all(`
      ${questionScores}
      SELECT q.id, q.stem, q.subject, q.topic, s.hits, s.misses, s.lastCorrect
      FROM scores s JOIN questions q ON q.id = s.question_id
      ORDER BY ${reviewOrder}
    `);
    const mixReview = await db.all(`SELECT subject, COUNT(*) AS questions FROM mix_queue
      WHERE mode = 'mix-review' GROUP BY subject`);
    return { topics, history, scores, mixReview };
  });
}

const files = {
  '/': ['public/index.html', 'text/html'],
  '/app.js': ['public/app.js', 'text/javascript'],
  '/style.css': ['public/style.css', 'text/css'],
};
const port = Number(process.env.PORT || 3000);
const validHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);

export default async function handleRequest(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const url = new URL(req.url, 'http://localhost');
    const operation = url.searchParams.get('operation');
    const path = url.pathname === '/api/quiz' ? (operation ? '/api/' + operation : '/') : url.pathname;
    if (hosted) {
      authenticate(req, res);
      if (req.method === 'POST' && req.headers.origin !== `https://${req.headers.host}`) {
        throw new HttpError(403, 'Origen no permitido.');
      }
    } else {
      if (!validHosts.has(req.headers.host)) throw new HttpError(403, 'Host no permitido.');
      if (req.method === 'POST' && req.headers.origin !== `http://${req.headers.host}`) {
        throw new HttpError(403, 'Origen no permitido.');
      }
    }
    if (req.method === 'GET' && Object.hasOwn(files, path)) {
      const [file, type] = files[path];
      res.setHeader('Content-Type', type + '; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.end(await readFile(new URL(file, root)));
    }
    if (req.method === 'GET' && path === '/api/summary') return json(res, await summary());
    if (req.method !== 'POST') throw new HttpError(404, 'Ruta no encontrada.');
    const body = await readJson(req);
    if (path === '/api/import') return json(res, await importBank(body));
    if (path === '/api/attempt') return json(res, await startAttempt(body), 201);
    if (path === '/api/present') return json(res, await presentQuestion(body));
    if (path === '/api/answer') return json(res, await recordAnswer(body));
    if (path === '/api/speech') {
      if (!Number.isSafeInteger(body.id) || !voices.includes(body.voice)) throw new HttpError(400, 'Pregunta o voz no válidas.');
      const [question] = await useDb(db => db.all('SELECT stem, options FROM questions WHERE id = ?', [body.id]));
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
}

async function importLocalBanks() {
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
      const result = await importBank({ raw, filename, subject, topic: String(unit) });
      count += result.count;
      if (!result.duplicate) added += result.count;
    }
    console.log(`${subject}: ${count} preguntas comprobadas, ${added} nuevas.`);
  }
  (await database)?.close();
}

function authenticate(req, res) {
  const username = process.env.APP_USERNAME || 'estudio';
  const password = process.env.APP_PASSWORD;
  if (!password) throw new HttpError(503, 'Configura APP_PASSWORD para habilitar el acceso.');
  const expected = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
  const actual = req.headers.authorization || '';
  if (!timingSafeEqual(Buffer.from(digest(expected), 'hex'), Buffer.from(digest(actual), 'hex'))) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Test por voz"');
    throw new HttpError(401, 'Identifícate para acceder a Test por voz.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--import-local-banks')) await importLocalBanks();
  else http.createServer(handleRequest).listen(port, '127.0.0.1', () => console.log(`Abre http://127.0.0.1:${port}`));
}
