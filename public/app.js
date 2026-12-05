'use strict';

const $ = id => document.getElementById(id);
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const synth = window.speechSynthesis;
let attempt;
let position = 0;
let correct = 0;
let feedback;
let saving = false;
let starting = false;
let pendingAnswer;
let epoch = 0;
let cancelMedia;
let listening = false;
let resumeListening = false;
let screenLock;
let requestingScreenLock = false;
let summaryVersion = 0;
let availableTopics = [];
let questionScores = [];
let mixReviewCounts = new Map();
let round = 0;
let registeredPosition = -1;
const isMixMode = mode => mode === 'mix' || mode === 'mix-review';
const modeName = mode => mode === 'mix-review' ? 'Mix repaso' : 'Mix';
const subjectName = subject => ({ ia: 'IA', filo: 'Filosofía' }[subject] ?? 'Sin materia');
const topicName = topic => /^([1-9]|1[0-2])$/.test(topic) ? 'Tema ' + topic : topic;

async function request(path, body, signal) {
  const options = body === undefined ? { signal } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal,
  };
  const response = await fetch('/api/' + path, options);
  if (!response.ok) {
    const { error } = await response.json();
    throw new Error(error);
  }
  return response;
}

function status(message) { $('status').textContent = message; }

function controls() {
  const hasQuestion = Boolean(attempt?.questions[position]);
  const subject = $('subject').value;
  $('start').disabled = starting || saving || hasQuestion
    || !availableTopics.some(topic => !subject || topic.subject === subject);
  const misses = filteredScores().filter(score => score.misses > 0).length;
  $('review').disabled = starting || saving || hasQuestion || !misses;
  $('review').textContent = misses ? `Repasar falladas (${misses})` : 'Repasar falladas';
  const reviewCount = mixReviewCounts.get(subject) ?? 0;
  $('mix').disabled = starting || saving || hasQuestion || !subject
    || !availableTopics.some(topic => topic.subject === subject);
  $('mix-review').disabled = starting || saving || hasQuestion || !reviewCount;
  $('mix-review').textContent = reviewCount ? `Mix repaso (${reviewCount})` : 'Mix repaso';
  $('subject').disabled = starting || hasQuestion;
  $('topic').disabled = starting || hasQuestion;
  $('import').querySelector('button').disabled = starting || hasQuestion || $('file').disabled;
  $('repeat').disabled = !hasQuestion || saving;
  $('listen').disabled = !hasQuestion || saving || !Recognition;
  $('stop').disabled = !cancelMedia;
  $('next').disabled = !hasQuestion || !feedback;
  $('leave').hidden = !hasQuestion;
  $('leave').disabled = saving || starting;
  for (const button of $('options').children) {
    button.disabled = saving || Boolean(feedback) || Boolean(pendingAnswer && pendingAnswer !== button.dataset.key);
  }
}

function cancel() {
  epoch += 1;
  cancelMedia?.();
  cancelMedia = undefined;
  listening = false;
  controls();
}

function mediaFinished(token) {
  if (token !== epoch || !cancelMedia) return false;
  cancelMedia = undefined;
  listening = false;
  controls();
  return true;
}

async function updateScreenLock() {
  const wantsLock = () => attempt?.questions[position] && $('keep-awake').checked && !document.hidden;
  if (!wantsLock()) {
    const current = screenLock;
    screenLock = undefined;
    if (navigator.wakeLock) $('wake-status').textContent = '';
    if (current && !current.released) await current.release().catch(() => {});
    return;
  }
  if (!navigator.wakeLock || requestingScreenLock || (screenLock && !screenLock.released)) return;
  requestingScreenLock = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!wantsLock()) {
      await lock.release();
      return;
    }
    screenLock = lock;
    $('wake-status').textContent = 'Pantalla activa durante el test.';
    lock.addEventListener('release', () => {
      if (screenLock !== lock) return;
      screenLock = undefined;
      $('wake-status').textContent = 'El sistema ha liberado el bloqueo de pantalla.';
    });
  } catch {
    $('wake-status').textContent = 'El navegador no ha podido mantener la pantalla encendida.';
  } finally {
    requestingScreenLock = false;
  }
}

function queueMicrophone(delay, options) {
  const token = epoch;
  const timer = setTimeout(() => {
    if (!mediaFinished(token)) return;
    if (!$('auto').checked) return;
    if (document.hidden) resumeListening = true;
    else listen(options);
  }, delay);
  cancelMedia = () => clearTimeout(timer);
  listening = true;
  controls();
}

function browserSpeech(text, finished, failed) {
  if (!synth) {
    failed();
    return;
  }
  const token = epoch;
  const line = new SpeechSynthesisUtterance(text);
  line.lang = 'es-ES';
  line.rate = Number($('rate').value);
  let timeout;
  const finish = callback => {
    clearTimeout(timeout);
    if (mediaFinished(token)) callback();
  };
  const recover = () => finish(() => {
    synth.cancel();
    failed();
  });
  const readingTimeout = Math.max(10000, text.length * 150 / line.rate);
  cancelMedia = () => {
    clearTimeout(timeout);
    synth.cancel();
  };
  line.onstart = () => {
    if (token !== epoch || !cancelMedia) return;
    clearTimeout(timeout);
    timeout = setTimeout(recover, readingTimeout);
  };
  line.onend = () => finish(finished);
  line.onerror = () => finish(failed);
  timeout = setTimeout(recover, 3500);
  controls();
  try { synth.speak(line); } catch { recover(); }
}

function optionLabel({ key, text }) {
  return text.trimStart().startsWith(key + '.') || text.trimStart().startsWith(key + ')')
    ? text : `${key}. ${text}`;
}

async function readQuestion() {
  const question = attempt?.questions[position];
  if (!question || saving) return;
  cancel();
  const token = epoch;
  const voice = $('voice').value;
  status('Preparando la lectura…');
  if (attempt.mode === 'mix' && registeredPosition !== position) {
    const currentPosition = position;
    const controller = new AbortController();
    cancelMedia = () => controller.abort();
    controls();
    try {
      await request('present', { attempt: attempt.id, position }, controller.signal);
      if (!mediaFinished(token)) return;
      registeredPosition = currentPosition;
    } catch (error) {
      if (mediaFinished(token)) status('No se pudo actualizar la cola. Pulsa Leer de nuevo o responde en pantalla.');
      return;
    }
  }
  if (voice === 'local') {
    browserSpeech([question.stem, ...question.options.map(optionLabel)].join('\n\n'),
      afterReading, () => status('La voz del navegador no está disponible. Puedes responder en pantalla.'));
    return;
  }
  const controller = new AbortController();
  cancelMedia = () => controller.abort();
  controls();
  try {
    const response = await request('speech', { id: question.id, voice }, controller.signal);
    const blob = await response.blob();
    if (token !== epoch) return;
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    const release = () => {
      audio.pause();
      audio.removeAttribute('src');
      URL.revokeObjectURL(url);
    };
    cancelMedia = release;
    audio.playbackRate = Number($('rate').value);
    audio.onended = () => { release(); if (mediaFinished(token)) afterReading(); };
    audio.onerror = () => { release(); if (mediaFinished(token)) status('No se pudo reproducir el MP3. Puedes volver a pulsar Leer de nuevo.'); };
    try {
      await audio.play();
      if (token === epoch && cancelMedia) status('Leyendo pregunta…');
    } catch (error) {
      release();
      throw error;
    }
  } catch (error) {
    if (mediaFinished(token)) status(error.message + ' Puedes usar la voz del navegador o responder en pantalla.');
  }
}

function afterReading() {
  status(feedback ? 'Di «repítemelo» para volver a escuchar o «siguiente» para avanzar.' : 'Responde con la letra de una opción.');
  if (!$('auto').checked || !Recognition) return;
  const openMicrophone = () => {
    if (!$('auto').checked) return;
    if (document.hidden) resumeListening = true;
    else {
      status('Activando el micrófono…');
      queueMicrophone(400, { automatic: true });
    }
  };
  if (feedback || document.hidden) openMicrophone();
  else browserSpeech('Puedes contestar ahora.', openMicrophone, openMicrophone);
}

const letterNames = { a: 'A', b: 'B', be: 'B', ve: 'B', c: 'C', ce: 'C', d: 'D', de: 'D' };
const phoneticOptions = {
  asturias: { letter: 'A', names: ['a'] },
  barcelona: { letter: 'B', names: ['b', 'be', 'v', 've'] },
  casa: { letter: 'C', names: ['c', 'ce', 'se'] },
  dedo: { letter: 'D', names: ['d', 'de'] },
};

function interpret(transcript, corrected) {
  const words = transcript.toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]+/g, ' ').trim()
    .replace(/^(?:(?:por favor|vale|pues|bueno|a ver) )+/, '')
    .replace(/(?: (?:por favor|gracias|creo))+$|^(?:por favor|gracias|creo)$/, '');
  if (/^(?:(?:(?:me|me la|la) )?(?:puedes|podrias)|quiero|quiero que)? ?(?:(?:repite|repetir|repitas|repiteme|vuelve a leer|volver a leer|vuelvas a leer|lee)(?: (?:la|esta|esa) pregunta)?|repitela|repetirla|repitemela|repitemelo|otra vez)(?: (?:otra vez|de nuevo))?$/.test(words)) return 'repeat';
  if (/^(?:(?:puedes|podrias|quiero) )?(?:para|parar|deten|detener|termina|terminar|sal del|salir del)(?: el)? (?:test|repaso)$/.test(words)) return 'stop';
  if (corrected && /^(?:siguiente|la siguiente|continua|avanza|pasa a la siguiente|no|no repetir|no repitas)$/.test(words)) return 'next';
  if (corrected && /^(?:si|si repite)$/.test(words)) return 'repeat';
  if (corrected) return undefined;
  const choice = words.replace(/^(?:(?:creo|pienso|diria) que )?(?:(?:mi respuesta|la respuesta|la correcta) (?:es|seria) |(?:me quedo con|elijo|escojo|selecciono|marco|pon|marca|digo|voy con|es|seria|respuesta) )?(?:la )?(?:(?:opcion|letra) )?/, '');
  const phonetic = /^(?:(a|b|be|v|ve|c|ce|se|d|de) (?:de )?)?(?:de )?(asturias|barcelona|casa|dedo)$/.exec(choice);
  if (phonetic) {
    const [, name, word] = phonetic;
    const { letter, names } = phoneticOptions[word];
    return !name || names.includes(name) ? letter : undefined;
  }
  return Object.hasOwn(letterNames, choice) ? letterNames[choice] : undefined;
}

function listen({ automatic = false, rapidEnds = 0, failures = 0 } = {}) {
  if (!Recognition || saving || !attempt?.questions[position] || document.hidden) return;
  cancel();
  const token = epoch;
  const recognition = new Recognition();
  const began = Date.now();
  let timeout;
  let finished = false;
  let inputStarted = false;
  recognition.lang = 'es-ES';
  recognition.continuous = true;
  recognition.interimResults = false;
  recognition.maxAlternatives = 3;

  const stop = () => {
    clearTimeout(timeout);
    try { recognition.abort(); } catch { /* Already stopped. */ }
  };
  const finish = (abort, callback) => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    if (!mediaFinished(token)) return;
    if (abort) stop();
    callback();
  };
  const retry = (message, failedToListen = false) => {
    const nextRapidEnds = Date.now() - began < 1500 ? rapidEnds + 1 : 0;
    const nextFailures = failedToListen ? failures + 1 : 0;
    if (!automatic || !$('auto').checked || nextRapidEnds >= 3 || nextFailures >= 3) {
      status(message + ' Pulsa Usar micrófono o usa los botones.');
      return;
    }
    if (document.hidden) {
      resumeListening = true;
      return;
    }
    status(message + ' Volviendo a escuchar…');
    queueMicrophone(nextFailures ? 700 * nextFailures : 500,
      { automatic, rapidEnds: nextRapidEnds, failures: nextFailures });
  };
  const noResponse = () => retry('No he oído ninguna respuesta.');
  const failedInput = () => retry('El micrófono no llegó a activarse.', true);
  recognition.onaudiostart = () => {
    if (finished || token !== epoch) return;
    inputStarted = true;
    clearTimeout(timeout);
    status(feedback ? 'Escuchando… Di «sí» para repetir o «no» para avanzar.' : 'Escuchando… Di, por ejemplo, «B de Barcelona» o «repítemelo».');
  };
  const validCommand = command => command === 'repeat' || command === 'next' || command === 'stop'
    || (!feedback && attempt.questions[position].options.some(option => option.key === command));
  recognition.onresult = event => {
    if (finished || token !== epoch || !cancelMedia) return;
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      if (result.isFinal === false || !result.length) continue;
      const transcript = result[0].transcript;
      const primary = interpret(transcript, Boolean(feedback));
      const alternatives = new Set(Array.from(result, item => interpret(item.transcript, Boolean(feedback))).filter(validCommand));
      if (!validCommand(primary) || alternatives.size > 1) {
        status(`No he entendido una respuesta clara («${transcript}»). Sigo escuchando. Prueba «B de Barcelona» o «repítemelo».`);
        continue;
      }
      finish(true, () => {
        if (primary === 'repeat') readQuestion();
        else if (primary === 'next') next();
        else if (primary === 'stop') leavePractice();
        else answer(primary, { spoken: true });
      });
      return;
    }
  };
  recognition.onerror = event => finish(true, () => {
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      status('El navegador pidió activar el micrófono manualmente. Pulsa Usar micrófono y permite el acceso.');
    } else if (event.error === 'no-speech') {
      noResponse();
    } else {
      retry('El navegador interrumpió el micrófono.', true);
    }
  });
  recognition.onend = () => finish(false, inputStarted ? noResponse : failedInput);
  cancelMedia = stop;
  listening = true;
  timeout = setTimeout(() => finish(true, failedInput), 6500);
  controls();
  status('Activando el micrófono…');
  try {
    recognition.start();
  } catch {
    finish(true, failedInput);
  }
}

function showProgress(answered = false) {
  const title = isMixMode(attempt.mode) ? `${modeName(attempt.mode)} · Vuelta ${round} · ` : '';
  $('count').textContent = `${title}Pregunta ${position + 1} de ${attempt.questions.length} · ${correct} aciertos`;
  $('progress').value = position + Number(answered);
}

function showQuestion() {
  const question = attempt.questions[position];
  feedback = undefined;
  pendingAnswer = undefined;
  $('exercise').hidden = false;
  $('progress').max = attempt.questions.length;
  showProgress();
  $('question').textContent = question.stem;
  $('feedback').textContent = '';
  $('options').replaceChildren(...question.options.map(option => {
    const button = document.createElement('button');
    button.dataset.key = option.key;
    button.textContent = optionLabel(option);
    button.setAttribute('aria-pressed', 'false');
    button.onclick = () => answer(option.key);
    return button;
  }));
  $('next').textContent = position === attempt.questions.length - 1 && !isMixMode(attempt.mode) ? 'Ver resultado' : 'Siguiente';
  controls();
  readQuestion();
}

async function answer(selected, { spoken = false } = {}) {
  if (saving || feedback || (pendingAnswer && selected !== pendingAnswer)) return;
  cancel();
  pendingAnswer = selected;
  saving = true;
  controls();
  status(`Registrando la respuesta ${selected}…`);
  try {
    const signal = AbortSignal.timeout(15000);
    const response = await request('answer', { attempt: attempt.id, position, selected }, signal);
    feedback = await response.json();
    if (feedback.correct) correct += 1;
    showProgress(true);
    $('feedback').textContent = `${feedback.correct ? 'Correcto.' : 'Incorrecto.'}\n${feedback.solution}`;
    for (const button of $('options').children) button.setAttribute('aria-pressed', String(button.dataset.key === selected));
    status('Puedes repetir la pregunta o avanzar.');
    refreshSummary();
  } catch (error) {
    status(error.message + ' Vuelve a elegir la misma opción para reintentar el guardado.');
  } finally {
    saving = false;
    controls();
  }
  if (!feedback) return;
  const verdict = feedback.correct ? 'Correcto.' : 'Incorrecto.';
  if (spoken || isMixMode(attempt.mode)) {
    status(position === attempt.questions.length - 1 && !isMixMode(attempt.mode)
      ? 'Respuesta corregida. Mostrando el resultado…'
      : 'Respuesta corregida. Pasando a la siguiente pregunta…');
    browserSpeech(verdict, () => advanceAfterFeedback(1200), () => advanceAfterFeedback(2400));
  } else if ($('auto').checked && Recognition) {
    status('Respuesta corregida. Di «sí» para repetir o «no» para avanzar cuando se active el micrófono. También puedes usar los botones.');
    browserSpeech(`${verdict} ¿Quieres repetir la pregunta?`, afterReading,
      () => status('Puedes repetir la pregunta o avanzar con los botones.'));
  }
}

function advanceAfterFeedback(delay) {
  const token = epoch;
  const timeout = setTimeout(() => {
    if (mediaFinished(token)) next();
  }, delay);
  cancelMedia = () => clearTimeout(timeout);
  controls();
}

function next() {
  if (!feedback) return;
  cancel();
  position += 1;
  if (position < attempt.questions.length) {
    showQuestion();
    return;
  }
  const { mode, questions } = attempt;
  attempt = undefined;
  if (isMixMode(mode)) {
    feedback = undefined;
    $('options').replaceChildren();
    $('feedback').textContent = '';
    $('count').textContent = `Vuelta ${round} completada · ${correct} de ${questions.length} aciertos`;
    status('Preparando la siguiente vuelta…');
    startPractice(mode, true);
    return;
  }
  const total = questions.length;
  feedback = undefined;
  resumeListening = false;
  updateScreenLock();
  $('count').textContent = 'Test finalizado';
  $('question').textContent = `${correct} aciertos de ${total} · ${percentage(correct, total)}`;
  $('options').replaceChildren();
  $('feedback').textContent = '';
  status('Resultado guardado en el historial.');
  controls();
}

function percentage(correctCount, answered) {
  return answered ? Math.round(correctCount * 100 / answered) + ' %' : '—';
}

function row(values) {
  const tr = document.createElement('tr');
  for (const value of values) {
    const td = document.createElement('td');
    td.textContent = value;
    tr.append(td);
  }
  return tr;
}

function filteredScores() {
  const subject = $('subject').value;
  const topic = $('topic').value;
  return questionScores.filter(score => (!subject || score.subject === subject) && (!topic || score.topic === topic));
}

function renderScores() {
  const scores = filteredScores();
  const shown = $('misses-only').checked ? scores.filter(score => score.misses > 0) : scores;
  $('scores-wrap').hidden = !shown.length;
  $('scores-empty').hidden = Boolean(shown.length);
  $('scores-empty').textContent = $('misses-only').checked
    ? 'No hay preguntas falladas para esta selección.'
    : 'Todavía no hay respuestas para esta selección.';
  $('question-scores').replaceChildren(...shown.map(score => {
    const entry = row([score.stem, score.hits, score.misses, score.lastCorrect ? 'Correcta' : 'Incorrecta']);
    const context = document.createElement('small');
    context.textContent = `${subjectName(score.subject)} · ${topicName(score.topic)}`;
    entry.firstElementChild.append(context);
    return entry;
  }));
}

function updateTopics() {
  const subject = $('subject').value;
  const previous = $('topic').value;
  const counts = new Map();
  for (const entry of availableTopics) {
    if (!subject || entry.subject === subject) {
      counts.set(entry.topic, (counts.get(entry.topic) ?? 0) + entry.questions);
    }
  }
  const topics = [...counts].sort(([first], [second]) =>
    first.localeCompare(second, 'es', { numeric: true }));
  $('topic').replaceChildren(new Option('Todos los temas', ''), ...topics.map(([topic, count]) =>
    new Option(`${topicName(topic)} (${count})`, topic)));
  if (counts.has(previous)) $('topic').value = previous;
}

function updateScoreSelection() {
  renderScores();
  controls();
}

$('subject').onchange = () => {
  updateTopics();
  updateScoreSelection();
};
$('topic').onchange = updateScoreSelection;
$('misses-only').onchange = renderScores;

async function refreshSummary() {
  const version = ++summaryVersion;
  try {
    const { topics, history, scores = [], mixReview = [] } = await (await request('summary')).json();
    if (version !== summaryVersion) return;
    availableTopics = topics;
    questionScores = scores;
    mixReviewCounts = new Map(mixReview.map(item => [item.subject, item.questions]));
    updateTopics();
    renderScores();
    const answered = topics.reduce((sum, topic) => sum + topic.answered, 0);
    const hits = topics.reduce((sum, topic) => sum + topic.correct, 0);
    $('totals').textContent = topics.length
      ? `${answered} respuestas · ${hits} aciertos · ${percentage(hits, answered)} de precisión global`
      : 'Importa un banco para empezar.';
    $('stats').replaceChildren(...topics.map(t => row([subjectName(t.subject), topicName(t.topic), t.questions, t.answered, t.correct, percentage(t.correct, t.answered)])));
    $('history').replaceChildren(...history.map(item => row([
      new Date(item.started).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }),
      item.subject ? subjectName(item.subject) : 'Todas las materias',
      item.mode ? modeName(item.mode) : item.topic ? topicName(item.topic) : 'Todos los temas', item.finished ? 'Completo' : 'Incompleto',
      `${item.answered}/${item.total}`, item.correct,
    ])));
    $('results-status').textContent = history.length ? '' : 'Aún no hay tests en el historial.';
    controls();
  } catch (error) {
    if (version === summaryVersion) $('results-status').textContent = error.message;
  }
}

$('import').onsubmit = async event => {
  event.preventDefault();
  const file = $('file').files[0];
  if (!file) return;
  $('file').disabled = true;
  controls();
  try {
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
    const response = await request('import', { filename: file.name, raw, topic: $('bank-topic').value.trim(), subject: $('bank-subject').value || null });
    const data = await response.json();
    $('import-status').textContent = data.duplicate
      ? `Este banco ya estaba guardado (${data.count} preguntas).`
      : `${data.count} preguntas importadas.`;
    await refreshSummary();
  } catch (error) {
    $('import-status').textContent = error instanceof TypeError && /encoding|decod/i.test(error.message)
      ? 'Guarda el archivo en UTF-8 antes de importarlo.' : error.message;
  } finally {
    $('file').disabled = false;
    controls();
  }
};

async function startPractice(mode, continuing = false) {
  if (starting) return;
  if (!continuing) round = 0;
  starting = true;
  controls();
  try {
    const response = await request('attempt', {
      topic: isMixMode(mode) ? null : $('topic').value || null, subject: $('subject').value || null, mode,
    }, AbortSignal.timeout(20000));
    attempt = await response.json();
    position = 0;
    registeredPosition = -1;
    round += 1;
    correct = 0;
    resumeListening = false;
    updateScreenLock();
    showQuestion();
    refreshSummary();
  } catch (error) {
    status(error.message);
    updateScreenLock();
  } finally {
    starting = false;
    controls();
  }
}
$('start').onclick = () => startPractice('all');
$('review').onclick = () => startPractice('review');
$('mix').onclick = () => startPractice('mix');
$('mix-review').onclick = () => startPractice('mix-review');
$('repeat').onclick = readQuestion;
$('listen').onclick = () => listen({ automatic: $('auto').checked });
$('keep-awake').disabled = !navigator.wakeLock;
if (!navigator.wakeLock) $('wake-status').textContent = 'Este navegador no permite mantener la pantalla encendida.';
$('keep-awake').onchange = () => {
  $('wake-status').textContent = '';
  updateScreenLock();
};
document.addEventListener('visibilitychange', () => {
  updateScreenLock();
  if (document.hidden && listening) {
    resumeListening = $('auto').checked;
    cancel();
    status('Escucha pausada mientras la página está en segundo plano.');
  } else if (!document.hidden && resumeListening) {
    resumeListening = false;
    if ($('auto').checked && attempt?.questions[position] && !saving && !cancelMedia) {
      status('Reactivando el micrófono…');
      queueMicrophone(400, { automatic: true });
    }
  }
});
$('next').onclick = next;
function leavePractice() {
  cancel();
  attempt = undefined;
  feedback = undefined;
  pendingAnswer = undefined;
  resumeListening = false;
  updateScreenLock();
  $('exercise').hidden = true;
  status('Las respuestas registradas están en el historial.');
  controls();
}
$('leave').onclick = leavePractice;
$('stop').onclick = () => {
  resumeListening = false;
  cancel();
  status('Audio detenido.');
};
$('auto').disabled = !Recognition;
if (!Recognition) status('El reconocimiento de voz no está disponible en este navegador. Puedes responder con los botones.');
try {
  const voice = localStorage.getItem('test-voz-voice');
  if ([...$('voice').options].some(option => option.value === voice)) $('voice').value = voice;
  $('voice').onchange = () => localStorage.setItem('test-voz-voice', $('voice').value);
} catch { /* Storage is optional for preferences. */ }
refreshSummary();
