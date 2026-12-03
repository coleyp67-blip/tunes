/* Video / audio -> piano sheet music, for the Sheet Music Note Labeler website.
   Built from the "Song to Piano Sheet Music" page: it pulls the sound out of the video,
   finds the piano notes (both hands and chords), guesses the tempo, and draws a treble +
   bass score with the letter name above every note. Everything runs in the browser. */
(function () {
'use strict';
// ---------- Small helpers ----------
const $ = id => document.getElementById('tr-' + id);
const SHARP_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const FLAT_NAMES  = ['C','Db','D','Eb','E','F','Gb','G','Ab','A','Bb','B'];
const LETTERS = 'CDEFGAB';

// Everything the page remembers lives here
const state = {
  audioBuffer: null,   // the decoded song
  analysis: null,      // detected notes in seconds: [{midi, start, end, strength}]
  score: null,         // the notes snapped to the beat grid, ready to draw
  playCtx: null,       // the sound player for "Play what's written"
  source: 'audio',     // where the sheet music came from: 'audio' (song file) or 'picture'
  picScore: null       // sheet music built from a picture
};

/* Turn a MIDI number (60 = middle C) into a name like "C#4" */
function noteName(midi, useFlats, withOctave){
  const names = useFlats ? FLAT_NAMES : SHARP_NAMES;
  const name = names[midi % 12];
  const octave = Math.floor(midi / 12) - 1;
  return withOctave ? name + octave : name;
}

/* Where a note sits on the staff: counts white-key "steps" from C0.
   Returns the step number and whether it needs a sharp or flat sign. */
function spell(midi, useFlats){
  const name = (useFlats ? FLAT_NAMES : SHARP_NAMES)[midi % 12];
  const octave = Math.floor(midi / 12) - 1;
  const letter = name[0];
  const acc = name.length > 1 ? (name[1] === '#' ? 'sharp' : 'flat') : null;
  return { step: octave * 7 + LETTERS.indexOf(letter), acc };
}

/* ============ STEP 1: loading the file ============ */
const drop = $('drop'), fileInput = $('fileInput');
drop.addEventListener('click', () => fileInput.click());
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('hover'); });
drop.addEventListener('dragleave', () => drop.classList.remove('hover'));
drop.addEventListener('drop', e => {
  e.preventDefault(); drop.classList.remove('hover');
  if (e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener('change', () => { if (fileInput.files[0]) loadFile(fileInput.files[0]); });
$('sens').addEventListener('input', () => $('sensVal').textContent = $('sens').value);

async function loadFile(file){
  setStatus('Reading "' + file.name + '"…');
  try {
    const bytes = await file.arrayBuffer();
    // An "offline" audio context can decode audio without needing to play it
    const ctx = new OfflineAudioContext(1, 1, 44100);
    state.audioBuffer = await ctx.decodeAudioData(bytes);
  } catch (err) {
    setStatus('Sorry, the sound in that file could not be read. Try an MP4 or MOV video, or an MP3 / WAV / M4A audio file.');
    return;
  }
  // Show a player so you can listen and pick a section
  $('songTitle').value = file.name.replace(/\.[^.]+$/, '');
  const player = $('player');
  player.src = URL.createObjectURL(file);
  player.hidden = false;
  const dur = state.audioBuffer.duration;
  $('startSec').value = 0;
  $('endSec').value = Math.floor(dur);
  $('endSec').max = Math.ceil(dur);
  $('analyzeBtn').disabled = false;
  $('section').hidden = false;
  setStatus('Loaded "' + file.name + '" (' + formatTime(dur) + '). Pick a section if you want, then press "Make sheet music".');
}

function setStatus(msg){ $('status').textContent = msg; }
function formatTime(s){ const m = Math.floor(s/60); return m + ':' + String(Math.floor(s%60)).padStart(2,'0'); }
function setProgress(frac){
  $('progress').style.display = frac === null ? 'none' : 'block';
  $('progress').firstElementChild.style.width = ((frac||0)*100).toFixed(1) + '%';
}

$('analyzeBtn').addEventListener('click', async () => {
  const buf = state.audioBuffer; if (!buf) return;
  let start = Math.max(0, +$('startSec').value || 0);
  let end = Math.min(buf.duration, +$('endSec').value || buf.duration);
  if (end - start < 1) { setStatus('Pick a section that is at least 1 second long.'); return; }
  $('analyzeBtn').disabled = true;
  try {
    state.analysis = await analyze(buf, start, end, $('mode').value, +$('sens').value);
    state.source = 'audio';
    $('bpm').value = state.analysis.bpm;
    $('shift').value = 0;
    rebuild();
    const n = state.analysis.notes.length;
    setStatus(n ? 'Found ' + n + ' notes. Guessed tempo: ' + state.analysis.bpm + ' BPM — change it in step 2 if the rhythm looks off.'
                : 'No clear notes were found. Try raising the sensitivity or choosing a different section.');
  } catch (err) {
    console.error(err);
    setStatus('Something went wrong while listening: ' + err.message);
  }
  setProgress(null);
  $('analyzeBtn').disabled = false;
});

/* ============ STEP 2: listening for notes ============ */

/* FFT = Fast Fourier Transform. It takes a slice of sound and tells us
   how strong every frequency (pitch) is inside it. Standard textbook version. */
function makeFFT(n){
  const levels = Math.log2(n);
  const rev = new Uint32Array(n);           // bit-reversal order
  for (let i = 0; i < n; i++){
    let r = 0; for (let b = 0; b < levels; b++) r = (r << 1) | ((i >>> b) & 1);
    rev[i] = r;
  }
  const cos = new Float64Array(n/2), sin = new Float64Array(n/2);
  for (let i = 0; i < n/2; i++){ cos[i] = Math.cos(2*Math.PI*i/n); sin[i] = Math.sin(2*Math.PI*i/n); }
  return function fft(re, im){
    for (let i = 0; i < n; i++){ const j = rev[i]; if (j > i){ let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size *= 2){
      const half = size/2, step = n/size;
      for (let i = 0; i < n; i += size){
        for (let j = i, k = 0; j < i + half; j++, k += step){
          const tre = re[j+half]*cos[k] + im[j+half]*sin[k];
          const tim = -re[j+half]*sin[k] + im[j+half]*cos[k];
          re[j+half] = re[j] - tre; im[j+half] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
  };
}

async function analyze(buffer, startSec, endSec, mode, sens){
  setProgress(0);
  setStatus('Listening to the song… (this can take a little while for long sections)');

  // --- 1) Squash the audio to one channel at 22,050 samples per second (faster, still plenty for piano) ---
  const SR = 22050;
  const len = Math.max(1, Math.floor((endSec - startSec) * SR));
  const off = new OfflineAudioContext(1, len, SR);
  const src = off.createBufferSource();
  src.buffer = buffer; src.connect(off.destination);
  src.start(0, startSec, endSec - startSec);
  const x = (await off.startRendering()).getChannelData(0);

  // --- 2) Settings for slicing the sound ---
  const N = 8192;                 // slice size (big = better at telling low notes apart)
  const HOP = 441;                // move 441 samples each time = 50 slices per second
  const FPS = SR / HOP;
  const frames = Math.max(1, Math.floor(len / HOP));
  const fft = makeFFT(N);
  const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5*Math.cos(2*Math.PI*i/(N-1)); // Hann window = smooth edges
  const re = new Float64Array(N), im = new Float64Array(N);
  const mag = new Float32Array(N/2), work = new Float32Array(N/2), prevLog = new Float32Array(N/2);

  // Which piano keys to look for (MIDI numbers). Melody mode skips the deep bass.
  const LO = mode === 'melody' ? 52 : 33;   // E3 or A1
  const HI = 96;                           // C7
  const MAXPOLY = mode === 'melody' ? 1 : 4;
  const REL = Math.max(0.06, 0.5 - 0.05 * sens);           // how loud a 2nd/3rd note must be vs the loudest one
  const FLOOR = 0.12 - 0.011 * sens;       // how loud a note must be vs the loudest moment in the song

  // For each piano key, pre-calculate where its harmonics (overtones) land in the FFT
  const H = 6, binHz = SR / N;
  const pitchBins = [];
  for (let p = LO; p <= HI; p++){
    const f0 = 440 * Math.pow(2, (p - 69)/12);
    const hs = [];
    for (let h = 1; h <= H; h++){
      const f = f0*h; if (f > SR/2 - 100) break;
      const k = f / binHz, tol = Math.max(1, k*0.012);  // allow ~a fifth of a semitone of wiggle
      hs.push([Math.max(1, Math.floor(k - tol)), Math.ceil(k + tol), Math.pow(0.8, h-1)]);
    }
    pitchBins[p] = hs;
  }
  const harmMax = (spec, b) => { let m = 0; for (let k = b[0]; k <= b[1]; k++) if (spec[k] > m) m = spec[k]; return m; };

  const picks = new Array(frames);      // per slice: which keys were heard and how strongly
  const rms = new Float32Array(frames); // loudness of each slice
  const flux = new Float32Array(frames);// how much "new sound" starts in each slice (helps find note starts)
  const fluxTop = Math.floor(5000 / binHz);
  let globalMax = 0;

  for (let t = 0; t < frames; t++){
    // Copy one windowed slice of sound, centred on this moment
    const c = t * HOP - N/2;
    let e = 0;
    for (let i = 0; i < N; i++){
      const s = (c + i >= 0 && c + i < len) ? x[c + i] : 0;
      re[i] = s * win[i]; im[i] = 0;
      if (i >= N/2 - 512 && i < N/2 + 512) e += s*s;
    }
    rms[t] = Math.sqrt(e / 1024);
    fft(re, im);
    let fMax = 0, fl = 0;
    for (let k = 0; k < N/2; k++){
      const m = Math.hypot(re[k], im[k]);
      mag[k] = m; work[k] = m;
      if (m > fMax) fMax = m;
      if (k < fluxTop){ const lg = Math.log1p(m); const d = lg - prevLog[k]; if (d > 0) fl += d; prevLog[k] = lg; }
    }
    flux[t] = fl;

    // Find the strongest key, remove its sound, then look again (for chords)
    const found = [];
    let first = 0;
    for (let it = 0; it < MAXPOLY; it++){
      let best = -1, bestS = 0, bestM1 = 0;
      for (let p = LO; p <= HI; p++){
        if (found.some(f => f.p === p)) continue;
        const hs = pitchBins[p]; if (!hs.length) continue;
        const m1 = harmMax(work, hs[0]);
        if (m1 < 0.08 * fMax) continue;          // its main pitch has to actually be there
        let s = 0, peak = 0;
        for (const b of hs){ const m = harmMax(work, b); s += b[2]*m; if (m > peak) peak = m; }
        if (m1 < 0.25 * peak) continue;          // stops "ghost" notes an octave too low
        if (s > bestS){ bestS = s; best = p; bestM1 = m1; }
      }
      if (best < 0) break;
      if (it === 0) first = bestS; else if (bestS < REL * first) break;
      found.push({ p: best, s: bestS });
      if (bestS > globalMax) globalMax = bestS;
      // Remove this note's sound so its overtones aren't mistaken for other notes.
      // Its main pitch is wiped; for the overtones we only take away about what
      // this note would make, so a different note sharing that pitch survives.
      pitchBins[best].forEach((b, h) => {
        const est = bestM1 * Math.pow(0.9, h) * 1.1;
        for (let k = b[0]-1; k <= b[1]+1; k++)
          work[k] = h === 0 ? work[k] * 0.1 : Math.max(work[k] * 0.1, work[k] - est);
      });
    }
    picks[t] = found;

    // Let the page breathe so it doesn't freeze, and update the progress bar
    if (t % 80 === 0){ setProgress(t / frames * 0.9); await new Promise(r => setTimeout(r, 0)); }
  }

  // --- 3) Turn slices into real notes ---
  const maxRms = Math.max(...rms) || 1;
  const sal = {};  // sal[p] = strength of key p in every slice
  for (let t = 0; t < frames; t++){
    if (rms[t] < 0.015 * maxRms) continue;                // silent slice
    for (const f of picks[t]){
      if (f.s < FLOOR * globalMax) continue;              // too quiet compared to the rest of the song
      (sal[f.p] = sal[f.p] || new Float32Array(frames))[t] = f.s;
    }
  }
  const onset = findOnsets(flux);
  const notes = [];
  const MIN_FRAMES = 3, GAP = 2;
  const RESTRIKE = window.__RESTRIKE || 1.25;   // how much louder a key must get to count as played again   // a note must last 60ms; tiny 40ms dropouts are ignored
  for (const pKey in sal){
    const p = +pKey, a = sal[p];
    let t = 0;
    while (t < frames){
      if (!a[t]){ t++; continue; }
      let s = t, last = t, peak = a[t];
      let u = t + 1;
      while (u < frames){
        if (a[u]){
          // Same key hit again? (a fresh attack while it was already sounding)
          // (the sound gets suddenly louder at the same moment a new note starts somewhere)
          const before = Math.min(a[u-1] || 0, a[u-2] || 0, a[u-3] || 0, a[u-4] || 0);
          const ahead = Math.max(a[u] || 0, a[u+1] || 0, a[u+2] || 0, a[u+3] || 0);
          if (u - s > 4 && (onset[u] || onset[u-1]) && ahead > RESTRIKE * before){ break; }
          last = u; if (a[u] > peak) peak = a[u]; u++;
        } else if (u - last <= GAP){ u++; } else break;
      }
      if (last - s + 1 >= MIN_FRAMES) notes.push({ midi: p, start: s / FPS, end: (last + 1) / FPS, strength: peak / globalMax });
      t = Math.max(last + 1, u);
    }
  }
  notes.sort((a, b) => a.start - b.start || a.midi - b.midi);

  // --- 4) Guess the tempo and where beat 1 is ---
  setProgress(0.95);
  const tempo = guessTempo(flux, FPS, notes);
  const downbeat = tempo.downbeat;
  return { notes, bpm: tempo.bpm, downbeat, duration: endSec - startSec };
}

/* Finds the moments where new notes are struck (sudden jumps in sound) */
function findOnsets(flux){
  const n = flux.length, on = new Uint8Array(n);
  for (let t = 1; t < n - 1; t++){
    let sum = 0, cnt = 0;
    for (let u = Math.max(0, t - 25); u < Math.min(n, t + 25); u++){ sum += flux[u]; cnt++; }
    const mean = sum / cnt;
    let isPeak = true;
    for (let u = Math.max(0, t - 3); u <= Math.min(n - 1, t + 3); u++) if (flux[u] > flux[t]) { isPeak = false; break; }
    if (isPeak && flux[t] > mean * 1.3) on[t] = 1;
  }
  return on;
}

/* Guesses the BPM by looking for a repeating pattern in the note attacks */
function guessTempo(flux, fps, notes){
  const n = flux.length;
  // Keep only the "spiky" part of the attack signal
  const env = new Float32Array(n);
  for (let t = 0; t < n; t++){
    let sum = 0, cnt = 0;
    for (let u = Math.max(0, t - 10); u < Math.min(n, t + 10); u++){ sum += flux[u]; cnt++; }
    env[t] = Math.max(0, flux[t] - sum / cnt);
  }
  let bestLag = Math.round(fps * 0.6), bestScore = -1;
  const lagMin = Math.floor(fps * 60 / 180), lagMax = Math.ceil(fps * 60 / 60);
  for (let L = lagMin; L <= lagMax && L < n; L++){
    let ac = 0; for (let t = 0; t + L < n; t++) ac += env[t] * env[t + L];
    const bpm = 60 * fps / L;
    const w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 105) / 0.8, 2)); // gently prefer normal tempos
    if (ac * w > bestScore){ bestScore = ac * w; bestLag = L; }
  }
  let bpm = Math.round(60 * fps / bestLag);
  bpm = Math.min(200, Math.max(50, bpm));
  // Find which slice the beats line up with
  const period = fps * 60 / bpm;
  let bestPhase = 0, bestPS = -1;
  for (let ph = 0; ph < period; ph++){
    let s = 0; for (let k = ph; k < n; k += period) s += env[Math.round(k)] || 0;
    if (s > bestPS){ bestPS = s; bestPhase = ph; }
  }
  const beat = 60 / bpm;
  let downbeat = bestPhase / fps;
  const firstNote = notes.length ? notes[0].start : 0;
  // Start measure 1 on the beat at (or just before) the first note
  if (downbeat > firstNote + beat * 0.25) downbeat -= Math.ceil((downbeat - firstNote - beat * 0.25) / beat) * beat;
  else downbeat += Math.floor((firstNote + beat * 0.25 - downbeat) / beat) * beat;
  return { bpm, downbeat };
}

/* ============ STEP 3: snapping notes to the beat grid ============ */
const DURS = [16, 12, 8, 6, 4, 3, 2, 1]; // note lengths in 16ths: whole, dotted half, half, dotted quarter, quarter, dotted 8th, 8th, 16th

function splitLength(len){            // e.g. 5 sixteenths -> quarter (4) + sixteenth (1), tied
  const out = []; let left = len;
  while (left > 0){ const d = DURS.find(v => v <= left); out.push(d); left -= d; }
  return out;
}

function buildScore(){
  if (state.source === 'picture') return state.picScore;   // sheet music read from a picture
  const A = state.analysis; if (!A) return null;
  const bpm = Math.max(30, +$('bpm').value || A.bpm);
  const beats = +$('timeSig').value;
  const grid = +$('grid').value;                   // 1 = 16th grid, 2 = 8th grid
  const unit = 60 / bpm / 4;                       // seconds per 16th note
  const t0 = A.downbeat + (+$('shift').value || 0) * unit;
  const MU = beats * 4;                            // 16ths per measure

  // Snap every note to the grid
  let snapped = [];
  for (const nt of A.notes){
    if (nt.end - nt.start < 0.4 * grid * unit) continue;   // too short for this grid: skip
    let s = Math.round((nt.start - t0) / unit / grid) * grid;
    let e = Math.round((nt.end - t0) / unit / grid) * grid;
    if (e <= s) e = s + grid;
    if (e <= 0) continue;
    if (s < 0) s = 0;
    // Middle C (MIDI 60 = C4) and up go on the treble clef; everything lower on the bass clef
    snapped.push({ midi: nt.midi, s, e, hand: nt.midi >= 60 ? 'R' : 'L' });
  }
  // Merge overlapping copies of the same key
  snapped.sort((a, b) => a.midi - b.midi || a.s - b.s);
  const merged = [];
  for (const n of snapped){
    const prev = merged[merged.length - 1];
    if (prev && prev.midi === n.midi && n.s < prev.e) prev.e = Math.max(prev.e, n.e);
    else merged.push({ ...n });
  }
  const lastEnd = merged.reduce((m, n) => Math.max(m, n.e), 0);
  const measures = Math.max(1, Math.ceil(lastEnd / MU));

  // Group notes that start together into chords. Each hand is drawn as one "voice".
  function events(list){
    const byStart = new Map();
    for (const n of list){ if (!byStart.has(n.s)) byStart.set(n.s, []); byStart.get(n.s).push(n); }
    const starts = [...byStart.keys()].sort((a, b) => a - b);
    return starts.map((s, i) => {
      const group = byStart.get(s);
      const next = i + 1 < starts.length ? starts[i + 1] : Infinity;
      const end = Math.min(Math.max(...group.map(g => g.e)), next);
      return { s, e: end, midis: [...new Set(group.map(g => g.midi))].sort((a, b) => a - b) };
    });
  }
  const hands = { R: events(merged.filter(n => n.hand === 'R')), L: events(merged.filter(n => n.hand === 'L')) };
  const all = events(merged); // both hands together, used for the "mixed" text option

  // Cut each hand into measures, with rests filling the gaps, and ties across barlines
  let pieceId = 0;
  function layout(evts){
    const bars = Array.from({ length: measures }, () => []);
    let cursor = 0;
    const addRest = (from, to) => {
      while (from < to){
        const m = Math.floor(from / MU), mEnd = (m + 1) * MU, stop = Math.min(to, mEnd);
        let pos = from - m * MU;
        for (const d of splitLength(stop - from)){ bars[m].push({ type: 'rest', pos, len: d }); pos += d; }
        from = stop;
      }
    };
    for (const ev of evts){
      if (ev.s > cursor) addRest(cursor, ev.s);
      let from = ev.s; const pieces = [];
      while (from < ev.e){
        const m = Math.floor(from / MU), stop = Math.min(ev.e, (m + 1) * MU);
        let pos = from - m * MU;
        for (const d of splitLength(stop - from)){
          const p = { type: 'note', pos, len: d, midis: ev.midis, id: pieceId++, tieTo: null, first: pieces.length === 0 };
          bars[m].push(p); pieces.push(p); pos += d;
        }
        from = stop;
      }
      for (let i = 0; i + 1 < pieces.length; i++) pieces[i].tieTo = pieces[i + 1].id;
      cursor = ev.e;
    }
    addRest(cursor, measures * MU);
    // A measure with nothing but rests becomes one whole-measure rest
    return bars.map(b => b.every(it => it.type === 'rest') ? [{ type: 'rest', pos: 0, len: MU, whole: true }] : b);
  }
  return { bpm, beats, MU, measures, R: layout(hands.R), L: layout(hands.L), handsEvents: hands, allEvents: all, unit };
}

/* ============ STEP 4: drawing the sheet music (SVG) ============ */
const GLYPHS = {"treble":{"d":"M434 -2Q464 103 464 170Q464 223 427.0 257.0Q390 291 337 291Q287 291 250.0 261.5Q213 232 213 190Q213 160 233.5 133.5Q254 107 283.5 107.0Q313 107 331.5 128.5Q350 150 350 178Q350 240 280 240Q298 268 338 268Q353 268 368.5 263.5Q384 259 401.0 248.0Q418 237 428.5 213.5Q439 190 439 157Q439 136 411 6Q389 12 356 12Q259 12 189.5 -60.0Q120 -132 120 -232Q120 -267 131.5 -303.0Q143 -339 157.5 -366.5Q172 -394 200.5 -428.5Q229 -463 248.5 -483.5Q268 -504 303 -539Q280 -621 280 -689Q280 -779 313.0 -839.5Q346 -900 379 -900Q389 -900 401.5 -887.0Q414 -874 426.0 -851.0Q438 -828 446.5 -790.5Q455 -753 455 -710Q455 -551 342 -447L368 -329Q384 -332 397 -332Q458 -332 500.0 -282.5Q542 -233 542 -162Q542 -44 434 -2ZM426 -746Q426 -801 394 -801Q358 -801 333.0 -748.0Q308 -695 308 -630Q308 -588 321 -557Q359 -580 392.5 -639.5Q426 -699 426 -746ZM498 -128Q498 -183 466.0 -216.0Q434 -249 383 -249L428 -23Q498 -52 498 -128ZM407 -17 361 -247Q334 -241 311.5 -214.0Q289 -187 289 -158Q289 -143 295.0 -128.5Q301 -114 309.5 -104.0Q318 -94 327.0 -86.0Q336 -78 342.0 -74.5Q348 -71 348 -71L340 -66Q307 -75 277.5 -106.0Q248 -137 248 -184Q248 -231 277.5 -270.5Q307 -310 343 -323L325 -430Q168 -299 168 -177Q168 -104 223.0 -55.0Q278 -6 348 -6Q365 -6 407 -17Z","x":120,"y":-900,"w":422,"h":1191},"bass":{"d":"M564 -704Q582 -704 594.5 -691.0Q607 -678 607.0 -661.0Q607 -644 593.0 -631.0Q579 -618 563 -618Q521 -618 521 -663Q521 -681 534.0 -692.5Q547 -704 564 -704ZM607 -469Q607 -450 594.0 -437.0Q581 -424 564 -424Q521 -424 521 -469Q521 -485 533.5 -498.0Q546 -511 564.0 -511.0Q582 -511 594.5 -497.0Q607 -483 607 -469ZM285 -757Q366 -757 421.0 -701.5Q476 -646 476 -569Q476 -531 465.5 -495.0Q455 -459 432.0 -426.5Q409 -394 386.0 -367.0Q363 -340 326.0 -313.0Q289 -286 264.0 -267.5Q239 -249 196.5 -226.0Q154 -203 135.5 -193.5Q117 -184 80 -166L75 -182Q76 -183 102.0 -200.0Q128 -217 144.0 -227.5Q160 -238 191.5 -263.0Q223 -288 244.0 -309.5Q265 -331 291.5 -363.5Q318 -396 334.0 -427.0Q350 -458 361.5 -498.0Q373 -538 373 -578Q373 -735 262 -735Q225 -735 199.0 -725.5Q173 -716 161.5 -702.0Q150 -688 145.0 -677.5Q140 -667 140 -659Q140 -644 160 -644Q168 -644 179.0 -647.5Q190 -651 194 -651Q221 -651 239.0 -634.0Q257 -617 257 -592Q257 -563 235.0 -544.0Q213 -525 183 -525Q144 -525 119.0 -548.0Q94 -571 94 -607Q94 -673 150.5 -715.0Q207 -757 285 -757Z","x":75,"y":-757,"w":532.0,"h":591},"sharp":{"d":"M365 -24 319 -6V193L275 209V10L138 63V262L94 279V80L50 96V0L94 -17V-262L50 -245V-341L94 -358V-589L138 -606V-376L275 -429V-659L319 -675V-446L365 -464V-366L319 -348V-104L365 -122ZM275 -88V-332L138 -279V-34Z","x":50,"y":-675,"w":315,"h":954},"flat":{"d":"M222 -441Q275 -441 302.0 -408.0Q329 -375 329 -317Q329 -273 299.5 -234.0Q270 -195 192.5 -117.0Q115 -39 56 34V-783L99 -802V-402Q148 -441 222 -441ZM232 -308Q232 -373 183 -373Q159 -373 134.5 -358.5Q110 -344 99 -319V-87Q159 -155 195.5 -214.5Q232 -274 232 -308Z","x":56,"y":-802,"w":273,"h":836}};
/* Draws a music symbol (clef, sharp, flat) as a shape so it looks the same everywhere, including the PDF.
   (x, top) = top-left corner, height = how tall it should be. */
function glyph(parent, name, x, top, height){
  const G = GLYPHS[name], sc = height / G.h;
  return el('path', { d: G.d, fill: '#1d1b18', transform: `translate(${x - G.x*sc} ${top - G.y*sc}) scale(${sc})` }, parent);
}

const NS = 'http://www.w3.org/2000/svg';
function el(tag, attrs, parent, text){
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text !== undefined) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

function renderScore(){
  const box = $('scoreBox');
  if (!state.score){ box.innerHTML = '<div class="empty">Your sheet music will show up here.</div>'; return; }
  const { svg } = drawScore(state.score);
  box.innerHTML = ''; box.appendChild(svg);
}

/* Builds the whole score as an SVG picture. Each line of music ("system") is its own group,
   so the PDF maker can put a few lines on each page. */
const SYS_H = 300, SCORE_W = 1000;
function drawScore(S){
  const useFlats = $('accidentals').value === 'flat';
  const showOct = $('showOct').checked;
  const W = SCORE_W, MPL = +$('mpl').value, LEFT = 82;
  const lines = Math.ceil(S.measures / MPL);
  const svg = el('svg', { viewBox: `0 0 ${W} ${lines * SYS_H + 10}`, xmlns: NS });
  const mw = (W - 12 - LEFT) / MPL;      // width of one measure
  const notePos = {};                    // remembers where each note was drawn (for ties)
  const systems = [];                    // one <g> per line of music

  for (let L = 0; L < lines; L++){
    const y0 = L * SYS_H + 10;
    const staffTop = { T: y0 + 82, B: y0 + 82 + 40 + 100 };
    const g = el('g', {}, svg);
    systems.push(g);
    // five lines per staff
    // the last line stops right after the song's final measure
    const lineEnd = LEFT + Math.min(MPL, S.measures - L * MPL) * mw + (L === lines - 1 ? 5 : 0);
    for (const k of ['T', 'B']) for (let i = 0; i < 5; i++)
      el('line', { x1: 10, x2: lineEnd, y1: staffTop[k] + i * 10, y2: staffTop[k] + i * 10, stroke: '#333', 'stroke-width': 1 }, g);
    // left line joining the two staves + a simple brace
    el('line', { x1: 10, x2: 10, y1: staffTop.T, y2: staffTop.B + 40, stroke: '#333', 'stroke-width': 1.5 }, g);
    el('path', { d: `M7 ${staffTop.T} C -4 ${staffTop.T+40}, 8 ${(staffTop.T+staffTop.B+40)/2-10}, 0 ${(staffTop.T+staffTop.B+40)/2} C 8 ${(staffTop.T+staffTop.B+40)/2+10}, -4 ${staffTop.B}, 7 ${staffTop.B+40}`, fill: 'none', stroke: '#333', 'stroke-width': 2 }, g);
    // clefs: treble clef curls around the G line, bass clef's dots sit around the F line
    glyph(g, 'treble', 16, staffTop.T - 15, 68);
    glyph(g, 'bass', 18, staffTop.B - 1, 32);
    // time signature on the first line only
    if (L === 0) for (const k of ['T', 'B']){
      el('text', { x: 62, y: staffTop[k] + 19, 'font-size': 22, 'font-weight': 700, 'font-family': 'Georgia,serif', 'text-anchor': 'middle' }, g, S.beats);
      el('text', { x: 62, y: staffTop[k] + 39, 'font-size': 22, 'font-weight': 700, 'font-family': 'Georgia,serif', 'text-anchor': 'middle' }, g, S.beatType || 4);
    }
    const lastLabel = { T: { x: -99, row: 0 }, B: { x: -99, row: 0 } };
    for (let j = 0; j < MPL; j++){
      const m = L * MPL + j; if (m >= S.measures) break;
      const x0 = LEFT + j * mw;
      // barline at the end of the measure (thick double line at the very end of the song)
      const isLast = m === S.measures - 1;
      el('line', { x1: x0 + mw, x2: x0 + mw, y1: staffTop.T, y2: staffTop.B + 40, stroke: '#333', 'stroke-width': isLast ? 1 : 1.2 }, g);
      if (isLast) el('line', { x1: x0 + mw + 4, x2: x0 + mw + 4, y1: staffTop.T, y2: staffTop.B + 40, stroke: '#333', 'stroke-width': 4 }, g);
      // measure number
      el('text', { x: x0 + 3, y: y0 + 10, 'font-size': 12, fill: '#8a8378', 'font-family': 'Inter,sans-serif' }, g, 'm' + (m + (S.mStart || 1)));
      const xAt = pos => x0 + 16 + pos / S.MU * (mw - 28);
      for (const [hand, clef] of [['R', 'T'], ['L', 'B']]){
        for (const it of S[hand][m]){
          if (it.type === 'rest') drawRest(g, it.whole ? x0 + mw / 2 : xAt(it.pos), staffTop[clef], it.whole ? 'whole' : it.len);
          else drawNote(g, it, xAt(it.pos), staffTop[clef], clef, useFlats, showOct, notePos, lastLabel[clef], L);
        }
      }
    }
  }
  // ties: a curved line from a note to the next piece of the same note
  for (const hand of ['R', 'L']) for (const bar of S[hand]) for (const it of bar){
    if (it.type !== 'note' || it.tieTo === null) continue;
    const a = notePos[it.id], b = notePos[it.tieTo]; if (!a || !b) continue;
    for (const k in a.heads){
      const h1 = a.heads[k], h2 = b.heads[k]; if (!h2) continue;
      const dir = a.up ? 1 : -1;
      const x1 = h1.x + 7, x2 = a.line === b.line ? h2.x - 7 : h1.x + 28, y = h1.y + dir * 6;
      el('path', { d: `M${x1} ${y} Q ${(x1+x2)/2} ${y + dir*9} ${x2} ${y}`, fill: 'none', stroke: '#333', 'stroke-width': 1.4 }, systems[a.line]);
    }
  }
  return { svg, systems };
}

/* Draws one note (or chord): note heads, ledger lines, sharps/flats, stem, flags, dots, and the letter labels */
function drawNote(g, it, x, top, clef, useFlats, showOct, notePos, lastLabel, line){
  const bottomStep = clef === 'T' ? 30 : 18;           // E4 is the bottom line of treble, G2 of bass
  const yOf = step => top + 40 - (step - bottomStep) * 5;
  const notes = it.midis.map(m => ({ m, ...spell(m, useFlats) })).sort((a, b) => a.step - b.step);
  notes.forEach(n => n.y = yOf(n.step));
  const middle = bottomStep + 4;
  const avg = notes.reduce((s, n) => s + n.step, 0) / notes.length;
  const up = avg < middle;                              // stems go up for low notes, down for high notes
  const filled = it.len < 8, hasStem = it.len < 16, dotted = [3, 6, 12].includes(it.len);
  const flags = it.len === 1 ? 2 : (it.len <= 3 ? 1 : 0);
  const heads = {};
  let prevStep = -99, shifted = false;
  for (const n of notes){
    // ledger lines (short extra lines for notes above or below the staff)
    for (let s = bottomStep - 2; s >= n.step; s -= 2) el('line', { x1: x - 10, x2: x + 10, y1: yOf(s), y2: yOf(s), stroke: '#333', 'stroke-width': 1.2 }, g);
    for (let s = bottomStep + 10; s <= n.step; s += 2) el('line', { x1: x - 10, x2: x + 10, y1: yOf(s), y2: yOf(s), stroke: '#333', 'stroke-width': 1.2 }, g);
    // two notes right next to each other: nudge one sideways so they don't overlap
    shifted = (n.step - prevStep === 1 && !shifted);
    const hx = x + (shifted ? (up ? 11 : -11) : 0);
    prevStep = n.step;
    el('ellipse', { cx: hx, cy: n.y, rx: 6.2, ry: 4.4, transform: `rotate(-20 ${hx} ${n.y})`, fill: filled ? '#1d1b18' : '#fff', stroke: '#1d1b18', 'stroke-width': filled ? 0 : 1.8 }, g);
    if (n.acc && it.first){
      if (n.acc === 'sharp') glyph(g, 'sharp', x - 17, n.y - 10, 20);   // sharp is centred on the note
      else glyph(g, 'flat', x - 16, n.y - 13, 17);                      // flat's round part sits on the note
    }
    if (dotted) el('circle', { cx: x + 12, cy: n.y - (n.step % 2 === bottomStep % 2 ? 2.5 : 0), r: 1.8, fill: '#1d1b18' }, g);
    heads[n.m] = { x: hx, y: n.y };
  }
  const lowY = notes[0].y, highY = notes[notes.length - 1].y;
  let stemEnd = null;
  if (hasStem){
    const sx = up ? x + 5.6 : x - 5.6;
    const y1 = up ? lowY : highY, y2 = up ? highY - 34 : lowY + 34;
    el('line', { x1: sx, x2: sx, y1, y2, stroke: '#1d1b18', 'stroke-width': 1.3 }, g);
    stemEnd = y2;
    for (let f = 0; f < flags; f++){
      const fy = up ? y2 + f * 7 : y2 - f * 7;
      el('path', { d: up ? `M${sx} ${fy} c 1 6 10 8 7 18` : `M${sx} ${fy} c 1 -6 10 -8 7 -18`, fill: 'none', stroke: '#1d1b18', 'stroke-width': 1.8 }, g);
    }
  }
  notePos[it.id] = { heads, up, line };
  // Letter labels above the note (only on the first piece of a tied note, so you don't see the same letter twice)
  if (!it.first || window.__noLabels) return;
  let baseY = Math.min(highY - 12, top - 9);
  if (hasStem && up) baseY = Math.min(stemEnd - 6, top - 9);
  const row = (x - lastLabel.x < 30) ? (lastLabel.row + 1) % 2 : 0;
  lastLabel.x = x; lastLabel.row = row;
  baseY -= row * 12 * Math.max(1, notes.length);
  notes.forEach((n, i) => {
    el('text', { x, y: baseY - i * 12, 'font-size': 11.5, 'font-weight': 700, fill: '#0047d9', 'text-anchor': 'middle', 'font-family': 'Inter,sans-serif' }, g, noteName(n.m, useFlats, showOct) + (it.unsure && it.unsure.includes(n.m) ? '?' : ''));
  });
}

/* Draws a rest symbol. len is in 16ths (or 'whole' for a whole empty measure) */
function drawRest(g, x, top, len){
  const ink = { fill: '#1d1b18' };
  if (len === 'whole' || len === 16){ el('rect', { x: x - 7, y: top + 10, width: 14, height: 5, ...ink }, g); return; }
  const dotted = [3, 6, 12].includes(len);
  const base = dotted ? { 3: 2, 6: 4, 12: 8 }[len] : len;
  if (base === 8) el('rect', { x: x - 7, y: top + 15, width: 14, height: 5, ...ink }, g);
  else if (base === 4) el('path', { d: `M${x-2} ${top+6} l6 7 l-5 6 l6 7 c-6 -2 -8 2 -3 7 c-9 -4 -7 -10 -1 -8 l-6 -6 l5 -6 z`, ...ink }, g);
  else {
    // eighth (one blob) or sixteenth (two blobs) rest
    const blobs = base === 2 ? 1 : 2;
    el('line', { x1: x + 4, y1: top + 13, x2: x - 1, y2: top + 30 + (blobs - 1) * 6, stroke: '#1d1b18', 'stroke-width': 1.4 }, g);
    for (let b = 0; b < blobs; b++){
      const cy = top + 14 + b * 7;
      el('circle', { cx: x - 2 - b * 1.5, cy, r: 2.6, ...ink }, g);
      el('path', { d: `M${x-2-b*1.5} ${cy+1} q 4 2 ${6.5 - b*1.5} -2`, fill: 'none', stroke: '#1d1b18', 'stroke-width': 1.4 }, g);
    }
  }
  if (dotted) el('circle', { cx: x + 10, cy: top + 15, r: 1.8, ...ink }, g);
}

/* ============ STEP 5: the copy-and-paste note list ============ */
function buildText(){
  const S = state.score; if (!S) return '';
  const useFlats = $('accidentals').value === 'flat';
  const oct = $('txtOct').checked, rests = $('txtRests').checked;
  const byMeasure = $('fmt').value === 'measure';
  // Chords are written low-to-high joined with +, like D#4+G4
  const name = (midis, unsure) => midis.map(m => noteName(m, useFlats, oct) + (unsure && unsure.includes(m) ? '?' : '')).join('+');

  // Lists ONE staff (treble or bass) exactly the way it's drawn on the sheet music:
  // every note and rest in order, the octave number from where it sits on that staff,
  // and "(tied)" on a note that is just held over from the note before it.
  function describeStaff(bars){
    const perMeasure = bars.map(items => items
      .filter(it => rests || it.type !== 'rest')
      .map(it => it.type === 'rest' ? 'rest' : name(it.midis, it.unsure) + (it.first ? '' : ' (tied)')));
    if (byMeasure) return perMeasure.map((items, i) => 'm' + (i + (S.mStart || 1)) + '-' + (items.length ? items.join(', ') : '—')).join('\n');
    return perMeasure.flat().join(', ');
  }

  // "Both mixed together": every note from both staves in one list
  function describeMixed(evts){
    const perMeasure = Array.from({ length: S.measures }, () => []);
    let cursor = 0;
    for (const ev of evts){
      if (rests && ev.s > cursor) perMeasure[Math.floor(cursor / S.MU)].push('rest');
      perMeasure[Math.floor(ev.s / S.MU)].push(name(ev.midis));
      cursor = Math.max(cursor, ev.e);
    }
    if (rests && cursor < S.measures * S.MU) perMeasure[Math.min(S.measures - 1, Math.floor(cursor / S.MU))].push('rest');
    if (byMeasure) return perMeasure.map((items, i) => 'm' + (i + (S.mStart || 1)) + '-' + (items.length ? items.join(', ') : (rests ? 'rest' : '—'))).join('\n');
    return perMeasure.flat().join(', ');
  }

  const h = $('hands').value;
  if (h === 'both') return describeMixed(S.allEvents);
  const treble = 'TREBLE CLEF (top staff, right hand)\n' + describeStaff(S.R);
  const bass = 'BASS CLEF (bottom staff, left hand)\n' + describeStaff(S.L);
  if (h === 'rh') return treble;
  if (h === 'lh') return bass;
  return treble + '\n\n' + bass;
}

function updateText(){ $('notesText').value = buildText(); }

/* Re-snap + redraw whenever a setting changes (no need to listen to the song again) */
var rebuild = function(){
  stopPlayback();
  state.score = buildScore();
  renderScore();
  updateText();
  const ok = !!state.score;
  $('playBtn').disabled = !ok;
  $('pdfBtn').disabled = !ok;
  $('scoreInfo').textContent = !ok ? '' : state.score.measures + ' measures' +
    (state.source === 'picture' ? ' (from your picture)' : '') + (state.score.bpm ? ' at ' + state.score.bpm + ' BPM' : '');
  if (typeof updatePicButtons === 'function') updatePicButtons();
};
['bpm', 'timeSig', 'grid', 'shift', 'mpl', 'accidentals', 'showOct'].forEach(id => $(id).addEventListener('change', rebuild));
['fmt', 'hands', 'txtOct', 'txtRests'].forEach(id => $(id).addEventListener('change', updateText));

$('copyBtn').addEventListener('click', async () => {
  const t = $('notesText'); if (!t.value) return;
  try { await navigator.clipboard.writeText(t.value); }
  catch (e) { t.focus(); t.select(); try { document.execCommand('copy'); } catch (_) {} }
  $('copyMsg').style.display = 'inline-block';
  setTimeout(() => $('copyMsg').style.display = 'none', 1500);
});

/* ============ Playback: hear what was written, on a real piano ============ */
/* Recordings of a real grand piano (piano/*.mp3), one every three keys. Each note is played from
   the nearest recording, tuned up or down a key or so. Only the recordings a song needs are
   downloaded, the first time Play is pressed. If they can't load, a built-in synth plays instead. */
const PIANO_SAMPLES = [];                                   // [midi, file]
[['C', 0], ['Ds', 3], ['Fs', 6], ['A', 9]].forEach(([n, k]) => { for (let o = 1; o <= 8; o++){ const m = 12 * (o + 1) + k; if (m >= 33 && m <= 108) PIANO_SAMPLES.push([m, n + o]); } });
const piano = { ctx: null, buffers: {}, loading: {}, out: null, live: [] };
function pianoCtx(){
  if (piano.ctx) return piano.ctx;
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  // a soft room echo, so it sounds like a piano in a room rather than in a box
  const len = Math.floor(ctx.sampleRate * 1.8), ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++){ const d = ir.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2); }
  const verb = ctx.createConvolver(); verb.buffer = ir;
  const wet = ctx.createGain(); wet.gain.value = 0.16;
  const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 3;
  const master = ctx.createGain(); master.gain.value = 0.7;
  master.connect(comp); master.connect(verb); verb.connect(wet); wet.connect(comp); comp.connect(ctx.destination);
  piano.ctx = ctx; piano.out = master;
  return ctx;
}
const nearestSample = m => PIANO_SAMPLES.reduce((b, x) => Math.abs(x[0] - m) < Math.abs(b[0] - m) ? x : b);
function loadSample(file){
  if (piano.buffers[file]) return Promise.resolve(piano.buffers[file]);
  if (!piano.loading[file]) piano.loading[file] = fetch('piano/' + file + '.mp3')
    .then(r => { if (!r.ok) throw new Error('missing ' + file); return r.arrayBuffer(); })
    .then(a => new Promise((res, rej) => piano.ctx.decodeAudioData(a, res, rej)))
    .then(buf => (piano.buffers[file] = buf))
    .catch(e => { delete piano.loading[file]; throw e; });
  return piano.loading[file];
}
// One piano key: struck at time t, held for d seconds, then the damper stops it
function pianoNote(ctx, m, t, d, vel){
  const [sm, file] = nearestSample(m), buf = piano.buffers[file];
  const src = ctx.createBufferSource(), gn = ctx.createGain(), pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
  src.buffer = buf; src.playbackRate.value = Math.pow(2, (m - sm) / 12);
  const end = Math.min(t + d, t + buf.duration / src.playbackRate.value);
  gn.gain.setValueAtTime(vel, t);
  gn.gain.setValueAtTime(vel, end);
  gn.gain.setTargetAtTime(0, end, m < 50 ? 0.12 : 0.07);   // damper: low strings take a moment to stop
  src.connect(gn);
  if (pan){ pan.pan.value = Math.max(-0.5, Math.min(0.5, (m - 64) / 60)); gn.connect(pan); pan.connect(piano.out); } // low notes left, high right, like sitting at the keys
  else gn.connect(piano.out);
  src.start(t); src.stop(end + 0.6);
  piano.live.push(src);
}
// Fallback when the recordings can't be loaded: a simple piano-like synth
function synthNote(ctx, m, t, d, vel){
  const real = new Float32Array([0, 1, 0.55, 0.35, 0.22, 0.14, 0.09, 0.05, 0.03]);
  const o = ctx.createOscillator(), gn = ctx.createGain(), f = 440 * Math.pow(2, (m - 69) / 12);
  o.setPeriodicWave(ctx.createPeriodicWave(real.map(() => 0), real)); o.frequency.value = f;
  const ring = Math.max(0.6, 3.5 - (m - 40) * 0.05);
  gn.gain.setValueAtTime(0, t); gn.gain.linearRampToValueAtTime(0.25 * vel, t + 0.005);
  gn.gain.setTargetAtTime(0, t + 0.005, ring / 4); gn.gain.setTargetAtTime(0, t + d, 0.06);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
  lp.frequency.setValueAtTime(Math.min(9000, f * 10), t); lp.frequency.setTargetAtTime(Math.min(4000, f * 3), t, 0.3);
  o.connect(lp); lp.connect(gn); gn.connect(piano.out); o.start(t); o.stop(t + d + 0.5);
  piano.live.push(o);
}
$('playBtn').addEventListener('click', async () => {
  const S = state.score; if (!S) return;
  stopPlayback();
  let ctx;
  try { ctx = pianoCtx(); if (ctx.state === 'suspended') await ctx.resume(); } catch (e) { return; }
  const run = state.playRun = (state.playRun || 0) + 1;
  const unit = S.unit || 0.15, notes = [];
  for (const hand of ['R', 'L']) for (const ev of S.handsEvents[hand]) for (const m of ev.midis)
    notes.push({ m, s: ev.s * unit, d: Math.max(0.12, (ev.e - ev.s) * unit), vel: hand === 'R' ? 0.95 : 0.75 }); // melody a little louder
  const btn = $('playBtn'), label = btn.textContent;
  $('stopBtn').disabled = false;
  let real = true;
  const files = [...new Set(notes.map(n => nearestSample(n.m)[1]))];
  if (files.some(f => !piano.buffers[f])){
    btn.disabled = true; btn.textContent = 'Loading piano…';
    try { await Promise.all(files.map(loadSample)); } catch (e) { real = false; }
    btn.disabled = !state.score; btn.textContent = label;
    if (run !== state.playRun) return;                    // Stop was pressed while loading
  }
  const now = ctx.currentTime + 0.12;
  for (const n of notes) (real ? pianoNote : synthNote)(ctx, n.m, now + n.s, n.d, n.vel);
  const last = notes.reduce((x, n) => Math.max(x, n.s + n.d), 0);
  clearTimeout(state.playTimer);
  state.playTimer = setTimeout(() => { if (run === state.playRun) $('stopBtn').disabled = true; }, (last + 1.5) * 1000);
});
$('stopBtn').addEventListener('click', stopPlayback);
function stopPlayback(){
  state.playRun = (state.playRun || 0) + 1;
  clearTimeout(state.playTimer);
  for (const src of piano.live){ try { src.stop(); } catch (e) {} }
  piano.live = [];
  $('stopBtn').disabled = true;
}

const PAGE_W = 8.5, PAGE_H = 11, DPI = 200;          // inches, and dots per inch for the pictures
const SYS_PER_PAGE = 4;                              // lines of music on each page

// Draws one page as an SVG: title on page 1, then up to 4 lines of music
function pageSVG(systems, pageNo, pageCount, S){
  const W = SCORE_W + 80;                            // a little side margin around the music
  const H = W * PAGE_H / PAGE_W;
  const svg = el('svg', { xmlns: NS, viewBox: `0 0 ${W} ${H}`, width: PAGE_W * DPI, height: PAGE_H * DPI });
  el('rect', { x: 0, y: 0, width: W, height: H, fill: '#fff' }, svg);
  let top = 50;
  if (pageNo === 0){
    const title = $('songTitle').value.trim() || 'Untitled';
    el('text', { x: W/2, y: 75, 'text-anchor': 'middle', 'font-size': 34, 'font-weight': 700, 'font-family': 'Georgia,serif', fill: '#1d1b18' }, svg, title);
    if (S.bpm) el('text', { x: 40, y: 112, 'font-size': 15, 'font-family': 'Helvetica,Arial,sans-serif', fill: '#555' }, svg, 'Tempo: ' + S.bpm + ' BPM (beats per minute)');
    top = 115;
  }
  systems.forEach((g, i) => {
    const copy = g.cloneNode(true);
    const L = pageNo * SYS_PER_PAGE + i;              // which line of the score this was
    copy.setAttribute('transform', `translate(40 ${top + i * SYS_H - L * SYS_H})`);
    svg.appendChild(copy);
  });
  el('text', { x: W/2, y: H - 30, 'text-anchor': 'middle', 'font-size': 13, 'font-family': 'Helvetica,Arial,sans-serif', fill: '#888' }, svg, `Page ${pageNo + 1} of ${pageCount}`);
  return svg;
}

// Turns an SVG into JPEG bytes by drawing it on a canvas
function svgToJpeg(svg){
  return new Promise((resolve, reject) => {
    const xml = new XMLSerializer().serializeToString(svg);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = PAGE_W * DPI; c.height = PAGE_H * DPI;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(b => b ? b.arrayBuffer().then(a => resolve(new Uint8Array(a))) : reject(new Error('could not draw page')), 'image/jpeg', 0.92);
    };
    img.onerror = () => reject(new Error('could not draw page'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  });
}

// A tiny PDF writer: one full-page JPEG picture per page
function makePdf(jpegs){
  const enc = new TextEncoder(), parts = [], offsets = [];
  let size = 0;
  const add = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); size += b.length; };
  const pw = PAGE_W * 72, ph = PAGE_H * 72;            // PDF measures in points (72 per inch)
  const n = jpegs.length;
  // object numbers: 1 catalog, 2 page list, then for each page: page, picture, drawing instructions
  const pageObj = i => 3 + i * 3;
  add('%PDF-1.4\n');
  offsets[1] = size; add('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  offsets[2] = size; add(`2 0 obj\n<< /Type /Pages /Count ${n} /Kids [${jpegs.map((_, i) => pageObj(i) + ' 0 R').join(' ')}] >>\nendobj\n`);
  jpegs.forEach((jpg, i) => {
    const p = pageObj(i), im = p + 1, ct = p + 2;
    const draw = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    offsets[p] = size; add(`${p} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${ct} 0 R >>\nendobj\n`);
    offsets[im] = size; add(`${im} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${PAGE_W * DPI} /Height ${PAGE_H * DPI} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`);
    add(jpg); add('\nendstream\nendobj\n');
    offsets[ct] = size; add(`${ct} 0 obj\n<< /Length ${draw.length} >>\nstream\n${draw}\nendstream\nendobj\n`);
  });
  const total = 3 + n * 3, xref = size;
  let table = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) table += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  add(table + `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}

async function buildPdf(){
  const S = state.score; if (!S) return null;
  const { systems } = drawScore(S);
  const pages = Math.ceil(systems.length / SYS_PER_PAGE);
  const jpegs = [];
  for (let p = 0; p < pages; p++){
    jpegs.push(await svgToJpeg(pageSVG(systems.slice(p * SYS_PER_PAGE, (p + 1) * SYS_PER_PAGE), p, pages, S)));
  }
  return makePdf(jpegs);
}

// ---------- website glue ----------
function download(blob, filename){
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const safeName = () => ($('songTitle').value.trim() || 'sheet-music').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-');
$('pdfBtn').addEventListener('click', async () => {
  const msg = $('pdfMsg'); $('pdfBtn').disabled = true; msg.textContent = 'Making the PDF…';
  try { download(await buildPdf(), safeName() + '.pdf'); msg.textContent = 'Saved. Open the PDF and print it.'; }
  catch (e) { msg.textContent = 'The PDF wasn’t made' + (e && e.message ? ' (' + e.message + ')' : '') + '.'; }
  $('pdfBtn').disabled = !state.score;
});
// Send the new sheet music to the labeler above: same music, drawn without letters, then read
// like any uploaded PDF, so it gets the clear-rows layout, Double-check and the library.
$('sendBtn').addEventListener('click', async () => {
  if (!state.score || !window.openScorePdf) return;
  const msg = $('pdfMsg'); msg.textContent = 'Sending to the labeler…';
  const keep = $('showOct').checked;
  try {
    window.__noLabels = true;
    const blob = await buildPdf();
    window.__noLabels = false;
    await window.openScorePdf(new Uint8Array(await blob.arrayBuffer()), $('songTitle').value.trim() || 'My song');
    msg.textContent = 'Opened in the labeler at the top of the page.';
  } catch (e) { window.__noLabels = false; msg.textContent = 'Could not send it: ' + (e && e.message ? e.message : e); }
});
const _rebuild = rebuild;
rebuild = function () { _rebuild(); $('sendBtn').disabled = !state.score; };
$('fileInput').setAttribute('accept', 'video/*,audio/*,.mp4,.mov,.m4v,.webm,.mkv,.mp3,.wav,.m4a,.ogg,.flac');
window.__transcribe = { state, analyze, buildScore, piano };
})();
