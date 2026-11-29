// Captions: transcribe speech, turn it into short Hinglish caption lines, and burn them in with libass.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const db = require('./db');

const FONTS_DIR = path.join(db.DATA_DIR, 'fonts');
const MODELS_DIR = path.join(db.DATA_DIR, 'models');
const WIN_FONTS = ['ariblk.ttf', 'seguibl.ttf', 'segoeuib.ttf', 'arialbd.ttf'];

// libass needs real font files; borrow the bold Windows fonts into data/fonts (not committed).
function ensureFonts() {
  fs.mkdirSync(FONTS_DIR, { recursive: true });
  for (const f of WIN_FONTS) {
    const src = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts', f);
    const dst = path.join(FONTS_DIR, f);
    if (!fs.existsSync(dst) && fs.existsSync(src)) fs.copyFileSync(src, dst);
  }
}

const groqKey = () => db.get().settings.groqKey || process.env.GROQ_API_KEY || '';

function run(args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, opts);
    const out = [];
    let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-3000)));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error('ffmpeg: ' + err.split('\n').slice(-4).join(' ')))));
  });
}

// ---------- transcription ----------
let localAsr = null;
async function transcribeLocal(videoFile, onPhase = () => {}) {
  if (!localAsr) {
    onPhase('Loading the offline speech model (first time downloads ~250 MB)…');
    const { pipeline, env } = await import('@huggingface/transformers');
    env.cacheDir = MODELS_DIR;
    localAsr = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-small', {
      dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
    });
  }
  onPhase('Listening to the video…');
  const pcm = await run(['-v', 'error', '-i', videoFile, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1']);
  const audio = new Float32Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 4));
  const duration = audio.length / 16000;
  const out = await localAsr(audio, { language: 'english', task: 'transcribe', chunk_length_s: 30, stride_length_s: 5, return_timestamps: true });
  return (out.chunks || [])
    .map((c) => ({ start: c.timestamp[0] ?? 0, end: c.timestamp[1] ?? duration, text: c.text.trim() }))
    .filter((s) => s.text && s.end > s.start);
}

// The free plan has per-minute limits, so wait and retry when Groq says "slow down" (429).
async function groq(pathname, init, tries = 4) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch('https://api.groq.com/openai/v1/' + pathname, {
      ...init,
      headers: { Authorization: `Bearer ${groqKey()}`, ...(init.headers || {}) },
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok) return json;
    if (res.status === 429 && attempt < tries) {
      const wait = Math.min(60, parseFloat(res.headers.get('retry-after')) || 10 * attempt);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    const err = new Error(`Groq: ${json.error?.message || res.statusText}`);
    err.status = res.status;
    throw err;
  }
}

async function verifyGroq() {
  await groq('models', { method: 'GET' });
}

// Returns speech segments plus every word with its own start/end. The word times drive caption timing.
// Each Flow clip is sent on its own: on the merged file Whisper sometimes stops early and silently
// drops the last clip(s) (it skipped everything after 20s of a 28s video). Per clip it hears all of it.
async function transcribeGroq(videoFile, workDir, onPhase = () => {}, { bounds = [], duration = 0 } = {}) {
  fs.mkdirSync(workDir, { recursive: true });
  const cuts = [0, ...bounds.filter((b) => b > 0 && (!duration || b < duration)), duration || null];
  const pieces = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    if (cuts[k + 1] == null || cuts[k + 1] - cuts[k] > 0.3) pieces.push([cuts[k], cuts[k + 1]]);
  }
  const segments = [], words = [];
  for (let k = 0; k < pieces.length; k++) {
    const [from, to] = pieces[k];
    onPhase(pieces.length > 1 ? `Listening to clip ${k + 1} of ${pieces.length} (Whisper large-v3)…` : 'Listening to the video (Whisper large-v3)…');
    const part = await transcribeRange(videoFile, workDir, from, to);
    const base = segments.length;
    for (const s of part.segments) segments.push({ ...s, start: s.start + from, end: Math.min(s.end + from, to ?? Infinity) });
    for (const w of part.words) words.push({ ...w, start: w.start + from, end: w.end + from, seg: w.seg + base });
  }
  return { segments, words };
}

async function transcribeRange(videoFile, workDir, from, to) {
  const audioFile = path.join(workDir, 'speech.flac');
  const range = ['-ss', from.toFixed(3), ...(to != null ? ['-t', (to - from).toFixed(3)] : [])];
  await run(['-y', '-v', 'error', ...range, '-i', videoFile, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'flac', audioFile]);
  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(audioFile)], { type: 'audio/flac' }), 'speech.flac');
  form.append('model', 'whisper-large-v3');
  form.append('language', 'hi');
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'word');
  form.append('timestamp_granularities[]', 'segment');
  form.append('temperature', '0');
  const json = await groq('audio/transcriptions', { method: 'POST', body: form });
  const segments = (json.segments || [])
    .filter((s) => (s.no_speech_prob ?? 0) < 0.85 && s.text.trim())
    .map((s) => ({ start: s.start, end: s.end, text: s.text.trim() }));
  // Keep only words inside segments we trust, and tag each with its segment so lines never span a long pause.
  const words = [];
  for (const w of json.words || []) {
    // Match on the word's midpoint: word and segment edges often overlap by a few ms.
    const mid = (w.start + w.end) / 2;
    let si = segments.findIndex((s) => mid >= s.start - 0.05 && mid < s.end + 0.05);
    // A word that spills past its segment's edge (the last "hai?" often does) belongs to the nearest one.
    if (si === -1) {
      const gap = (s) => (mid < s.start ? s.start - mid : mid - s.end);
      const near = segments.reduce((b, s, k) => (b === -1 || gap(s) < gap(segments[b]) ? k : b), -1);
      if (near !== -1 && gap(segments[near]) <= 0.6) si = near;
    }
    // Whisper often glues the silence before a word onto that word ("tumhare" 5.64→6.90 when it's
    // really said at ~6.4). One word rarely lasts over 0.8s, so pull a too-early start up to the speech.
    const start = w.end - w.start > 0.8 ? Math.max(w.start, w.end - 0.55) : w.start;
    if (si !== -1 && w.word.trim()) words.push({ w: w.word.trim(), start, end: Math.max(w.end, start + 0.05), seg: si });
  }
  return { segments, words };
}

const HINGLISH_PROMPT = `You prepare on-screen captions for short Indian educational videos (Reels / Shorts). The speaker talks in Hinglish.

You get a numbered list of the words that were spoken, in order, as transcribed by Whisper: Hindi words in Devanagari, English words in Latin letters. You also get the full sentences for context.

Return the SAME words in Roman-script Hinglish, exactly one output item for each input item, in the same order:
- Transliterate Hindi the way Indians type on WhatsApp/Instagram: तुम्हारी → tumhari, नहीं → nahi, है → hai, भाई → bhai, क्यों → kyun, में → mein.
- English words stay in normal English spelling. This includes English words that Whisper wrote in Devanagari: एक्चुली → actually, स्कल → skull, रिकॉर्ड → record, साउंड → sound, फोन → phone. Never phonetically romanise an English word ("akshili" and "sakal" are wrong).
- If a word is clearly misheard, write the word the speaker obviously meant (e.g. "हवा के थुड़ू" → "hawa ke through").
- Keep the punctuation from the input (commas, ?, .) attached to the word, and use sentence case: capitalise the first word of each sentence ("Bro,", "Problem").
- Never merge, split, add or drop items. The output list must have exactly the same length as the input.
- Wrap about one word in every 8 to 10 in *asterisks* so it gets highlighted. Pick the word that carries the idea: a key noun, concept or surprising word (*skull*, *vibrations*, *brain*, *crazy*). NEVER highlight small words like hai, ke, ki, ka, nahi, na, ye, wo, tum, tumhari, aur, se, mein, the, is, and.

Reply with JSON only: {"words":["Bro,","tumhari","voice", ...]}`;

async function chatJSON(system, user, { reasoning = 'low', temperature = 0.2 } = {}) {
  const body = {
    model: 'openai/gpt-oss-120b', // on Groq's free plan (Llama 3.3 70B no longer is)
    temperature,
    reasoning_effort: reasoning,
    include_reasoning: false,
    response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  };
  const send = (b) => groq('chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  let json;
  try {
    json = await send(body);
  } catch (e) {
    // If JSON mode is refused for this model, ask for plain text and parse the JSON out of it.
    if (e.status !== 400) throw e;
    const { response_format, ...plain } = body;
    json = await send(plain);
  }
  const content = json.choices?.[0]?.message?.content || '';
  return JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1));
}

/** Romanise word-for-word so every Hinglish word keeps Whisper's exact timing. */
async function hinglishWords(words, segments, onPhase = () => {}) {
  const SIZE = 110; // keeps each request well under the free plan's 8K tokens/minute
  const out = [];
  for (let i = 0; i < words.length; i += SIZE) {
    onPhase(`Writing Hinglish captions… (${Math.min(i + SIZE, words.length)}/${words.length} words)`);
    const batch = words.slice(i, i + SIZE);
    const context = [...new Set(batch.map((w) => w.seg))].map((si) => segments[si].text).join('\n');
    const user = `Sentences:\n${context}\n\nWords (${batch.length}):\n${batch.map((w, k) => `${k + 1}. ${w.w}`).join('\n')}`;
    let roman = null;
    for (let attempt = 0; attempt < 2 && !roman; attempt++) {
      try {
        const r = (await chatJSON(HINGLISH_PROMPT, user)).words;
        if (Array.isArray(r) && r.length) roman = r.map((x) => String(x ?? '').trim());
      } catch (e) {
        if (e.status) throw e; // a real API error: surface it
      }
    }
    if (!roman) throw new Error('The AI did not return captions. Try Generate again.');
    out.push(...mapOnto(roman.filter(Boolean).map(unstarFiller), batch));
  }
  return out;
}

// Highlighting "*hai*" or "*ke*" looks random. Only meaningful words keep their stars.
const FILLER = new Set(('hai hain ho tha thi the ke ki ka ko se me mein mai main na nahi nhi ye yeh wo woh vo tum tumhe tumhari tumhara tumhare ' +
  'aur bhi to toh hi bas ek is us jab ab a an the is are was and or of to in on it its that this you your i my').split(' '));
function unstarFiller(w) {
  const bare = w.replace(/\*/g, '').replace(/[^\p{L}\p{N}'-]/gu, '').toLowerCase();
  return FILLER.has(bare) ? w.replace(/\*/g, '') : w;
}

/**
 * Give each of `texts` a time by laying it over the timed `words` in order.
 * Same count → exact word times. Different count → spread proportionally across those words.
 */
function mapOnto(texts, words, flags = []) {
  const N = words.length, M = texts.length;
  if (!N || !M) return [];
  const at = (pos) => { // fractional word index → seconds
    const i = Math.min(N - 1, Math.floor(pos));
    const f = Math.min(1, pos - i);
    return words[i].start + f * (words[i].end - words[i].start);
  };
  return texts.map((w, j) => {
    const a = (j * N) / M, b = ((j + 1) * N) / M;
    const i = Math.min(N - 1, Math.floor(a));
    const last = Math.min(N - 1, Math.ceil(b) - 1);
    return { w, start: at(a), end: M === N ? words[j].end : Math.min(at(b), words[last].end), seg: words[i].seg, ...flags[j] };
  });
}

// ---------- chunking + timing ----------
const clean = (w) => w.replace(/\*/g, '');

function wordWeights(words) {
  return words.map((w) => clean(w).length + 2);
}

/** Split timed segments into short caption lines, timing each by its share of characters. */
function chunk(segments, maxChars = 18, maxWords = 4) {
  const out = [];
  for (const s of segments) {
    const words = s.text.split(/\s+/).filter(Boolean);
    const weights = wordWeights(words);
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    let t = s.start, line = [], lineW = 0, lineStart = s.start;
    const flush = () => {
      if (!line.length) return;
      out.push({ start: lineStart, end: t, text: line.join(' ') });
      line = []; lineW = 0; lineStart = t;
    };
    words.forEach((w, i) => {
      const len = line.join(' ').length + (line.length ? 1 : 0) + clean(w).length;
      if (line.length && (len > maxChars || line.length >= maxWords)) flush();
      line.push(w);
      t += ((s.end - s.start) * weights[i]) / total;
      if (/[.?!,]$/.test(w) && line.length >= 2) flush();
    });
    t = s.end;
    flush();
  }
  return tidy(mergeOrphans(out, maxChars));
}

/**
 * Group timed words into short caption lines. Each line keeps its words' own times (wt)
 * so the highlight follows the voice exactly.
 * A line breaks on: too long, 4 words, end of a sentence/clause, a pause in speech, or a script line break.
 */
const hasText = (w) => /[\p{L}\p{N}]/u.test(w);

function linesFromWords(timed, maxChars = 18, maxWords = 4) {
  const out = [];
  let line = [];
  const flush = () => {
    if (!line.length) return;
    out.push({
      start: line[0].start,
      end: line[line.length - 1].end,
      text: line.map((x) => x.w).join(' '),
      wt: line.map((x) => [+x.start.toFixed(2), +x.end.toFixed(2)]),
      words: line,
    });
    line = [];
  };
  for (const x of timed) {
    if (!hasText(x.w)) continue; // "...", stray punctuation
    const prev = line[line.length - 1];
    const len = line.map((y) => clean(y.w)).join(' ').length + 1 + clean(x.w).length;
    if (prev && (len > maxChars || line.length >= maxWords || x.start - prev.end > 0.6 || x.seg !== prev.seg)) flush();
    line.push(x);
    if (x.lineEnd || /[.?!]$/.test(x.w) || (/,$/.test(x.w) && line.length >= 2)) flush();
  }
  flush();
  for (let k = 1; k < out.length; k++) {
    const a = out[k - 1], b = out[k];
    if (b.words.length === 1 && a.words.length >= 3 && a.words.at(-1).seg === b.words[0].seg
        && !/[.?!,]$/.test(a.words.at(-1).w) && b.start - a.end < 0.4) {
      const moved = a.words.pop();
      const make = (ws) => ({ start: ws[0].start, end: ws.at(-1).end, text: ws.map((x) => x.w).join(' '), wt: ws.map((x) => [+x.start.toFixed(2), +x.end.toFixed(2)]), words: ws });
      const nb = [moved, ...b.words];
      if (nb.map((x) => clean(x.w)).join(' ').length <= maxChars + 4) { out[k - 1] = make(a.words); out[k] = make(nb); }
      else a.words.push(moved);
    }
  }
  return tidy(mergeOrphans(out.map(({ words, ...c }) => c), maxChars));
}

/**
 * Time a script the user wrote against the speech in the video.
 * With Whisper word times (Groq), script words are laid over the spoken words in order.
 * Without them, words are spread across the detected speech segments.
 */
function alignScript(script, speech, duration, maxChars = 18, maxWords = 4, spokenWords = []) {
  const lines = script.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const words = [];
  lines.forEach((l, li) => l.split(/\s+/).filter(Boolean).forEach((w, i, arr) => words.push({ w, lineEnd: i === arr.length - 1, line: li })));
  if (!words.length) return [];

  if (spokenWords.length >= 3) {
    const timed = mapOnto(words.map((x) => x.w), spokenWords, words.map((x) => ({ lineEnd: x.lineEnd })));
    // The user's own line breaks decide the lines, not Whisper's segments.
    timed.forEach((t, i) => (t.seg = words[i].line));
    return linesFromWords(timed, maxChars, maxWords);
  }

  let spans = speech.map((s) => [Math.max(0, s.start), Math.min(duration, s.end)]).filter(([a, b]) => b - a > 0.05).sort((a, b) => a[0] - b[0]);
  if (!spans.length) spans = [[0.2, Math.max(0.5, duration - 0.2)]];
  const speechTotal = spans.reduce((s, [a, b]) => s + (b - a), 0);
  const at = (k) => { // k in [0,1] of speech time → absolute seconds
    let left = k * speechTotal;
    for (const [a, b] of spans) {
      if (left <= b - a) return a + left;
      left -= b - a;
    }
    return spans[spans.length - 1][1];
  };
  const weights = wordWeights(words.map((x) => x.w));
  const total = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  const timed = words.map((x, i) => {
    const start = at(acc / total);
    acc += weights[i];
    return { ...x, seg: x.line, start, end: at(acc / total) };
  });
  return linesFromWords(timed, maxChars, maxWords);
}

// A lone short word ("hai.") looks odd on its own, so fold it into the line before.
function mergeOrphans(caps, maxChars) {
  const out = [];
  for (const c of caps) {
    const prev = out[out.length - 1];
    if (prev && c.text.split(/\s+/).length === 1 && clean(c.text).length <= 4 && prev.text.split(/\s+/).length < 4
        && clean(prev.text).length + 1 + clean(c.text).length <= maxChars + 5 && c.start - prev.end < 0.4) {
      prev.text += ' ' + c.text;
      prev.end = c.end;
      prev.wt = prev.wt && c.wt ? [...prev.wt, ...c.wt] : undefined;
    } else out.push({ ...c });
  }
  return out;
}

// Sort, remove overlaps, hold each caption until the next one if the gap is tiny.
function tidy(caps) {
  caps = caps.filter((c) => c.text.trim()).sort((a, b) => a.start - b.start);
  for (let i = 0; i < caps.length; i++) {
    const next = caps[i + 1];
    if (next) {
      if (caps[i].end > next.start) caps[i].end = next.start;
      if (next.start - caps[i].end < 0.7) caps[i].end = next.start; // stay on through short pauses, no flicker
    }
    caps[i].start = +caps[i].start.toFixed(2);
    caps[i].end = +Math.max(caps[i].start + 0.25, caps[i].end).toFixed(2);
  }
  return caps.map((c, i) => {
    const out = { id: i + 1, ...c };
    if (!out.wt) delete out.wt;
    return out;
  });
}

async function generate({ mode, videoFile, workDir, duration, script, vertical, bounds }, onPhase) {
  const clips = { bounds, duration };
  const maxChars = vertical ? 18 : 28;
  if (mode === 'script') {
    let speech = [], words = [];
    try {
      if (groqKey()) ({ segments: speech, words } = await transcribeGroq(videoFile, workDir, onPhase, clips));
      else speech = await transcribeLocal(videoFile, onPhase);
    } catch (e) {
      console.warn('speech detection failed, spreading script evenly:', e.message);
    }
    onPhase('Timing your script to the speech…');
    const engine = words.length ? 'script-words' : speech.length ? 'script-timed' : 'script-even';
    return { captions: alignScript(script, speech, duration, maxChars, 4, words), engine };
  }
  if (groqKey()) {
    const { segments, words } = await transcribeGroq(videoFile, workDir, onPhase, clips);
    if (!words.length) return { captions: [], engine: 'groq' };
    const roman = await hinglishWords(words, segments, onPhase);
    onPhase('Splitting into short lines…');
    return { captions: linesFromWords(roman, maxChars), engine: 'groq' };
  }
  const segs = await transcribeLocal(videoFile, onPhase);
  onPhase('Splitting into short lines…');
  return { captions: chunk(segs, maxChars), engine: 'local-english' };
}

// ---------- rendering (ASS subtitles) ----------
const STYLES = {
  // Big bold white with a thick outline; the spoken word turns yellow and grows a little.
  pop: { font: 'Arial Black', outline: 0.09, shadow: 0.02, box: false, karaoke: true },
  // White text on a dark box. Compact and easy to read on busy footage.
  box: { font: 'Segoe UI Black', outline: 0.16, shadow: 0, box: true, karaoke: true },
  // Quiet: smaller weight, soft outline, no word-by-word highlight.
  clean: { font: 'Segoe UI', bold: true, outline: 0.05, shadow: 0.035, box: false, karaoke: false },
};
const SIZES = { s: 0.056, m: 0.068, l: 0.084 };
const ACTIVE = '&H004DE1FF&'; // #FFE14D (ASS colours are &HAABBGGRR)
const EMPH = '&H008DFF5C&';   // #5CFF8D
const WHITE = '&H00FFFFFF&';

const assTime = (t) => {
  t = Math.max(0, t);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
};
const assEsc = (s) => s.replace(/\\/g, '\\\\').replace(/[{}]/g, '').replace(/\n/g, ' ');

function captionY(position, W, H) {
  const vertical = W < H;
  if (position === 'top') return H * (vertical ? 0.2 : 0.14);
  if (position === 'middle') return H * 0.5;
  // Lower third, but above the area Reels/Shorts cover with their caption + buttons.
  return H * (vertical ? 0.66 : 0.84);
}

function buildAss(captions, W, H, opts = {}) {
  const st = STYLES[opts.style] || STYLES.pop;
  const fs = Math.round(Math.min(W, H) * (SIZES[opts.size] || SIZES.m));
  const outline = Math.max(1, Math.round(fs * st.outline));
  const shadow = Math.round(fs * st.shadow);
  const upper = opts.uppercase !== false && opts.style !== 'clean';
  const x = Math.round(W / 2), y = Math.round(captionY(opts.position, W, H));
  const margin = Math.round(W * 0.07);
  const lines = [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${W}`, `PlayResY: ${H}`, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Cap,${st.font},${fs},${WHITE},${WHITE},${st.box ? '&H59000000&' : '&H00000000&'},&H99000000&,${st.bold ? -1 : 0},0,0,0,100,100,${upper ? 1 : 0},0,${st.box ? 3 : 1},${outline},${shadow},5,${margin},${margin},0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  for (const c of captions) {
    const words = c.text.split(/\s+/).filter(Boolean).map((w) => ({ raw: w, text: assEsc(clean(upper ? w.toUpperCase() : w)), emph: w.includes('*') }));
    if (!words.length || c.end <= c.start) continue;
    const pos = `\\an5\\pos(${x},${y})`;
    const word = (w, active) => {
      if (active && st.karaoke) return `{\\c${ACTIVE}\\fscx106\\fscy106}${w.text}{\\c${WHITE}\\fscx100\\fscy100}`;
      if (w.emph) return `{\\c${EMPH}}${w.text}{\\c${WHITE}}`;
      return w.text;
    };
    const pop = `\\fscx82\\fscy82\\t(0,90,\\fscx100\\fscy100)`;
    if (!st.karaoke) {
      lines.push(`Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Cap,,0,0,0,,{${pos}${pop}\\fad(40,60)}${words.map((w) => word(w, false)).join(' ')}`);
      continue;
    }
    // One event per spoken word so the highlight moves along the line.
    // Use the real word times when we have them (and the text still has that many words).
    const wt = Array.isArray(c.wt) && c.wt.length === words.length ? c.wt : null;
    const weights = wordWeights(words.map((w) => w.raw));
    const total = weights.reduce((a, b) => a + b, 0);
    let t = c.start;
    words.forEach((_, k) => {
      const end = k === words.length - 1 ? c.end
        : wt ? Math.max(t + 0.05, Math.min(c.end, wt[k + 1][0]))
        : t + ((c.end - c.start) * weights[k]) / total;
      const lead = k === 0 ? pop : '';
      lines.push(`Dialogue: 0,${assTime(t)},${assTime(end)},Cap,,0,0,0,,{${pos}${lead}}${words.map((w, i) => word(w, i === k)).join(' ')}`);
      t = end;
    });
  }
  return lines.join('\n') + '\n';
}

module.exports = { ensureFonts, FONTS_DIR, groqKey, verifyGroq, chatJSON, generate, buildAss, alignScript, chunk, linesFromWords, mapOnto, hinglishWords };
