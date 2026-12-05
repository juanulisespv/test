const isLetter = value => typeof value === 'string' && /^[A-D]$/.test(value);

export function parseBank(raw, filename, defaultTopic) {
  const clean = raw.replace(/^\uFEFF/, '');
  const questions = filename.toLowerCase().endsWith('.json')
    ? parseJson(clean, defaultTopic)
    : parseText(clean, defaultTopic);
  if (!questions.length) throw new Error('El banco no contiene preguntas.');
  for (const [index, question] of questions.entries()) {
    const { stem, options, key, solution, topic } = question;
    const validText = value => typeof value === 'string' && value.trim().length > 0;
    if (!validText(stem) || !validText(solution) || !validText(topic) || topic.length > 120
      || !isLetter(key) || !Array.isArray(options) || options.length < 2 || options.length > 4
      || options.some(option => !isLetter(option.key) || !validText(option.text))
      || new Set(options.map(option => option.key)).size !== options.length
      || !options.some(option => option.key === key)) {
      throw new Error(`Revisa el enunciado, las opciones, el tema o la solución de la pregunta ${index + 1}.`);
    }
    const input = [stem, ...options.map(optionSpeech)].join('\n\n');
    if (input.length > 4000) throw new Error(`La pregunta ${index + 1} supera los 4000 caracteres de lectura.`);
  }
  return questions;
}

function parseJson(raw, defaultTopic) {
  const data = JSON.parse(raw);
  if (!Array.isArray(data)) throw new Error('El JSON debe contener una lista de preguntas.');
  return data.map((item, index) => {
    if (!item || typeof item !== 'object' || !Array.isArray(item.options)
      || item.options.some(option => !option || typeof option !== 'object')) {
      throw new Error(`Formato de opciones no válido en la pregunta ${index + 1}.`);
    }
    return {
      stem: item.stem,
      options: item.options.map(({ key, text }) => ({ key, text })),
      key: item.key,
      solution: item.solution,
      topic: item.topic ?? defaultTopic,
    };
  });
}

function parseText(raw, topic) {
  const questions = [];
  let question;
  for (const [index, line] of raw.split(/\r\n|\n|\r/).entries()) {
    if (!line.trim()) continue;
    if (index === 0 && /^\s*Unidad\s+\d+\.?\s*$/i.test(line)) continue;
    const option = /^\s*([A-D])[.)]\s+\S/.exec(line);
    const solution = /^\s*Respuesta correcta:\s*([A-D])(?:[.)]|\s*$)/i.exec(line);
    if (/^\s*\d+[.)]\s+\S/.test(line)) {
      question = { stem: line, options: [], topic };
      questions.push(question);
    } else if (question && solution && !question.key) {
      question.key = solution[1].toUpperCase();
      question.solution = line;
    } else if (question && option && !question.key) {
      question.options.push({ key: option[1], text: line });
    } else {
      throw new Error(`Línea ${index + 1} no reconocida. Revisa el formato del TXT.`);
    }
  }
  return questions;
}

export function optionSpeech({ key, text }) {
  return text.trimStart().startsWith(key + '.') || text.trimStart().startsWith(key + ')')
    ? text : `Opción ${key}. ${text}`;
}
