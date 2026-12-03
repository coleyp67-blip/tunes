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

/* ============ STEP 4: engraving: drawing it like printed piano music ============
   Pages like a published piano score: title and composer, tempo mark, grand staff with a brace,
   clef and key signature on every line, beamed eighths and sixteenths, measures spaced by how
   much happens in them, and page numbers. Two page shapes: upright (portrait) or wide (landscape). */
const INK = '#111';
const PAGES = {
  tall: { W: 1050, H: 1485, L: 82, R: 62, maxPerLine: 5 },   // A4 upright
  wide: { W: 1485, H: 1050, L: 90, R: 70, maxPerLine: 7 },   // A4 on its side
};
const GAP = 66;                      // space between the treble and bass staff
const SYS_BODY = 40 + GAP + 40;      // top line of treble staff to bottom line of bass staff
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6], FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3];   // F C G D A E B / B E A D G C F
const LETTER_PC = [0, 2, 4, 5, 7, 9, 11];
// staff steps of each sharp/flat in the key signature (step = 7*octave + letter, E4 = 30 is the treble bottom line)
const KEY_STEPS = { T: { s: [38, 35, 39, 36, 33, 37, 34], f: [34, 37, 33, 36, 32, 35, 31] },
                    B: { s: [24, 21, 25, 22, 19, 23, 20], f: [20, 23, 19, 22, 18, 21, 17] } };
const KEY_NAMES = { '-6': ['G♭ major', 'E♭ minor'], '-5': ['D♭ major', 'B♭ minor'], '-4': ['A♭ major', 'F minor'], '-3': ['E♭ major', 'C minor'],
  '-2': ['B♭ major', 'G minor'], '-1': ['F major', 'D minor'], '0': ['C major', 'A minor'], '1': ['G major', 'E minor'], '2': ['D major', 'B minor'],
  '3': ['A major', 'F♯ minor'], '4': ['E major', 'C♯ minor'], '5': ['B major', 'G♯ minor'], '6': ['F♯ major', 'D♯ minor'] };

function keyAlters(f){
  const a = [0, 0, 0, 0, 0, 0, 0];
  if (f > 0) SHARP_ORDER.slice(0, f).forEach(l => a[l] = 1); else FLAT_ORDER.slice(0, -f).forEach(l => a[l] = -1);
  return a;
}
/* Guess the key from which notes are played most (and longest), using standard key profiles */
function detectKey(S, useFlats){
  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const h = new Array(12).fill(0);
  for (const hand of ['R', 'L']) for (const bar of S[hand]) for (const it of bar) if (it.type === 'note') for (const m of it.midis) h[m % 12] += it.len;
  if (h.every(v => v === 0)) return { fifths: 0, minor: false };
  const corr = (p, t) => { const mh = h.reduce((a, b) => a + b) / 12, mp = p.reduce((a, b) => a + b) / 12; let n = 0, dh = 0, dp = 0;
    for (let i = 0; i < 12; i++){ const x = h[(i + t) % 12] - mh, y = p[i] - mp; n += x * y; dh += x * x; dp += y * y; } return n / Math.sqrt(dh * dp || 1); };
  let best = { r: -2 };
  for (let t = 0; t < 12; t++) for (const [p, minor] of [[MAJ, false], [MIN, true]]){ const r = corr(p, t); if (r > best.r) best = { r, t, minor }; }
  const major = best.minor ? (best.t + 3) % 12 : best.t;
  let fifths = ((major * 7) % 12 + 12) % 12; if (fifths > 6) fifths -= 12;        // circle of fifths
  if (fifths === 6 && useFlats) fifths = -6;
  if (fifths === -6 && !useFlats) fifths = 6;
  return { fifths, minor: best.minor };
}
/* How a key is written in this key: letter, sharp/flat, octave and staff step */
function spellIn(m, ka, f, useFlats){
  const pc = m % 12, sharpish = f > 0 || (f === 0 && !useFlats);
  let best = null;
  for (let L = 0; L < 7; L++) for (const a of [-1, 0, 1]){
    if ((LETTER_PC[L] + a + 12) % 12 !== pc) continue;
    let sc = a === ka[L] ? -10 : Math.abs(a) + 0.1;
    if (a !== ka[L] && ((a === -1 && sharpish) || (a === 1 && !sharpish))) sc += 0.5;
    if (!best || sc < best.sc) best = { L, a, sc };
  }
  const oct = Math.round((m - LETTER_PC[best.L] - best.a) / 12) - 1;
  return { m, step: oct * 7 + best.L, alter: best.a, letter: best.L, oct };
}
const spelledName = (s, withOct) => 'CDEFGAB'[s.letter] + (s.alter > 0 ? '#' : s.alter < 0 ? 'b' : '') + (withOct ? s.oct : '');

// shapes for the parts of a note
function noteHead(g, x, y, kind){
  if (kind === 'whole'){
    el('ellipse', { cx: x, cy: y, rx: 7.6, ry: 4.9, fill: INK }, g);
    el('ellipse', { cx: x, cy: y, rx: 3.6, ry: 2.9, transform: `rotate(55 ${x} ${y})`, fill: '#fff' }, g);
    return;
  }
  el('ellipse', { cx: x, cy: y, rx: 6.3, ry: 4.6, transform: `rotate(-20 ${x} ${y})`, fill: INK }, g);
  if (kind === 'half') el('ellipse', { cx: x, cy: y, rx: 4.9, ry: 2.0, transform: `rotate(-32 ${x} ${y})`, fill: '#fff' }, g);
}
function accidental(g, kind, x, y){
  if (kind === 1) glyph(g, 'sharp', x - 4, y - 10, 20);
  else if (kind === -1) glyph(g, 'flat', x - 3, y - 13, 17);
  else {                                                     // natural sign: two offset uprights and two slanted bars
    el('path', { d: `M${x-3.6} ${y-12} h1.4 v17 h-1.4 Z M${x+2.2} ${y-5} h1.4 v17 h-1.4 Z` +
      ` M${x-3.6} ${y-3.5} L${x+3.6} ${y-5.5} v2.6 L${x-3.6} ${y-0.9} Z M${x-3.6} ${y+2.5} L${x+3.6} ${y+0.5} v2.6 L${x-3.6} ${y+5.1} Z`, fill: INK }, g);
  }
}
function flag(g, sx, y, up, n){
  for (let f = 0; f < n; f++){
    const fy = up ? y + f * 7.5 : y - f * 7.5;
    el('path', { d: up ? `M${sx} ${fy} c1 7 11 9 8.5 21 c1.2 -8 -4 -12 -8.5 -14 z` : `M${sx} ${fy} c1 -7 11 -9 8.5 -21 c1.2 8 -4 12 -8.5 14 z`, fill: INK }, g);
  }
}

/* Lays the whole song out on pages. Returns one SVG per page. */
function engrave(S, o){
  const P = PAGES[o.shape] || PAGES.tall;
  const ka = keyAlters(o.fifths), nKey = Math.abs(o.fifths);
  const dotted = len => [3, 6, 12].includes(len);
  // 1. spell every note in the key and decide which sharps, flats and naturals to print
  for (const hand of ['R', 'L']) for (const bar of S[hand]){
    const cur = {};
    for (const it of bar){
      if (it.type !== 'note') continue;
      it.sp = it.midis.map(m => {
        const s = spellIn(m, ka, o.fifths, o.useFlats), was = s.step in cur ? cur[s.step] : ka[s.letter];
        s.show = it.first && s.alter !== was ? s.alter : null;
        if (it.first) cur[s.step] = s.alter;
        return s;
      }).sort((a, b) => a.step - b.step);
    }
  }
  // 2. how wide each measure wants to be: a column for every moment a note or rest starts
  const meas = [];
  for (let m = 0; m < S.measures; m++){
    const its = [...S.R[m], ...S.L[m]].filter(it => !it.whole);
    const pos = [...new Set(its.map(it => it.pos))].sort((a, b) => a - b);
    const slots = pos.map((p, i) => {
      const dur = (i + 1 < pos.length ? pos[i + 1] : S.MU) - p, here = its.filter(it => it.pos === p);
      const flagged = here.some(it => it.type === 'note' && it.len < 4 && !its.some(o2 => o2 !== it && o2.type === 'note' && o2.len < 4 &&
        Math.floor(o2.pos / 4) === Math.floor(it.pos / 4) && (o2.pos === it.pos + it.len || o2.pos + o2.len === it.pos) && (S.R[m].includes(o2) === S.R[m].includes(it))));
      const accs = Math.max(0, ...here.map(it => it.type === 'note' ? it.sp.filter(s => s.show !== null).length : 0));
      const second = here.some(it => it.type === 'note' && it.sp.some((s, k) => k && s.step - it.sp[k - 1].step === 1));
      return { p, pre: accs ? 11 + 7 * Math.min(2, accs - 1) : 0, w: 9 + 12 * Math.log2(1 + dur) + (here.some(it => dotted(it.len)) ? 5 : 0) + (second ? 9 : 0) + (flagged ? 7 : 0) };
    });
    const fixed = 16 + 6 + slots.reduce((a, s) => a + s.pre, 0), stretch = slots.length ? slots.reduce((a, s) => a + s.w, 0) : 70;
    meas.push({ m, slots, fixed, stretch });
  }
  // 3. break into lines
  const header = first => 44 + (nKey ? nKey * 9 + 6 : 0) + (first ? 28 : 6);
  const avail = first => P.W - P.R - P.L - header(first);
  const lines = [];
  const per = o.mpl === 'auto' ? 0 : +o.mpl;
  for (let m = 0; m < meas.length;){
    const first = lines.length === 0, room = avail(first);
    let n = 0, sum = 0;
    if (per) n = Math.min(per, meas.length - m);
    else {
      while (m + n < meas.length && n < P.maxPerLine){
        const w = meas[m + n].fixed + meas[m + n].stretch;
        if (n > 0 && sum + w > room * 1.1) break;
        sum += w; n++;
      }
    }
    lines.push(meas.slice(m, m + n)); m += n;
  }
  // 4. pages: as many lines as fit, spread evenly down the page
  const TOP1 = o.title ? 250 : 150, TOP = 125, BOTTOM = 90, MINPITCH = 215;
  const fitOn = top => Math.max(1, Math.floor((P.H - BOTTOM - SYS_BODY - 40 - top) / MINPITCH) + 1);
  const pages = []; let li = 0;
  while (li < lines.length){ const top = pages.length ? TOP : TOP1, n = Math.min(fitOn(top), lines.length - li); pages.push({ top, idx: lines.slice(li, li + n).map((_, k) => li + k) }); li += n; }
  const fullPitch = top => { const n = fitOn(top); return n > 1 ? (P.H - BOTTOM - SYS_BODY - 40 - top) / (n - 1) : 0; };

  const notePos = {}, svgs = [], lineInfo = [];
  pages.forEach((pg, pi) => {
    const svg = el('svg', { xmlns: NS, viewBox: `0 0 ${P.W} ${P.H}`, width: P.W, height: P.H });
    el('rect', { x: 0, y: 0, width: P.W, height: P.H, fill: '#fff' }, svg);
    if (pi === 0 && o.title){
      el('text', { x: P.W / 2, y: 112, 'text-anchor': 'middle', 'font-size': 34, 'font-weight': 700, 'font-family': 'Helvetica Neue,Helvetica,Arial,sans-serif', fill: INK }, svg, o.title);
      if (o.composer) el('text', { x: P.W - P.R, y: 160, 'text-anchor': 'end', 'font-size': 15, 'font-family': 'Helvetica Neue,Helvetica,Arial,sans-serif', fill: INK }, svg, o.composer.toUpperCase());
    }
    if (pi > 0) el('text', { x: (pi + 1) % 2 === 0 ? P.L - 30 : P.W - P.R, y: 62, 'text-anchor': (pi + 1) % 2 === 0 ? 'start' : 'end', 'font-size': 16, 'font-family': 'Times New Roman,Times,serif', fill: INK }, svg, String(pi + 1));
    const pitch = pg.idx.length > 1 || pages.length > 1 ? fullPitch(pg.top) : 0;
    pg.idx.forEach((L, k) => {
      const T = pg.top + k * pitch, B = T + 40 + GAP, bot = B + 40;
      lineInfo[L] = drawLine(svg, lines[L], L, T, B, bot, pi === 0 && k === 0);
    });
    svgs.push(svg);
  });

  // 5. ties: a thin curved slur-shape from a note to the next piece of the same note
  for (const hand of ['R', 'L']) for (const bar of S[hand]) for (const it of bar){
    if (it.type !== 'note' || it.tieTo === null) continue;
    const a = notePos[it.id], b = notePos[it.tieTo]; if (!a || !b) continue;
    const ks = Object.keys(a.heads), lo = Math.min(...ks.map(Number)), hi = Math.max(...ks.map(Number));
    for (const k of ks){
      const h1 = a.heads[k], h2 = b.heads[k]; if (!h2) continue;
      const dir = ks.length > 1 ? (+k === lo ? 1 : +k === hi ? -1 : (a.up ? 1 : -1)) : (a.up ? 1 : -1);
      const arc = (g, x1, x2, y) => { const mx = (x1 + x2) / 2, d1 = dir * Math.min(10, 4 + (x2 - x1) * 0.08), d2 = d1 * 0.62;
        el('path', { d: `M${x1} ${y} Q${mx} ${y + d1} ${x2} ${y} Q${mx} ${y + d2} ${x1} ${y} Z`, fill: INK, stroke: INK, 'stroke-width': 0.4 }, g); };
      if (a.g === b.g) arc(a.g, h1.x + 5, h2.x - 5, h1.y + dir * 5.5);
      else { arc(a.g, h1.x + 5, a.lineEnd - 2, h1.y + dir * 5.5); arc(b.g, b.lineStart + 2, h2.x - 5, h2.y + dir * 5.5); }
    }
  }
  return svgs;

  // draws one line of music (a "system") and returns nothing important
  function drawLine(svg, ms, L, T, B, bot, first){
    const g = el('g', {}, svg), top = { T, B };
    const x0 = P.L, isLastLine = L === lines.length - 1;
    const room = avail(first), fixed = ms.reduce((a, q) => a + q.fixed, 0), stretch = ms.reduce((a, q) => a + q.stretch, 0);
    let factor = (room - fixed) / stretch;
    if (isLastLine && factor > 1.6 && o.mpl === 'auto') factor = 1.25;     // a short last line isn't stretched across the page
    const lineEnd = x0 + header(first) + fixed + stretch * factor;
    // staff lines, start line, brace
    for (const k of ['T', 'B']) for (let i = 0; i < 5; i++) el('line', { x1: x0, x2: lineEnd, y1: top[k] + i * 10, y2: top[k] + i * 10, stroke: INK, 'stroke-width': 1.05 }, g);
    el('line', { x1: x0, x2: x0, y1: T, y2: bot, stroke: INK, 'stroke-width': 1.6 }, g);
    const h = bot - T, mid = (T + bot) / 2, bx = x0 - 4;
    el('path', { d: `M${bx} ${T} C${bx-11} ${T+h*0.1} ${bx-5} ${mid-h*0.16} ${bx-13} ${mid} C${bx-5} ${mid+h*0.16} ${bx-11} ${bot-h*0.1} ${bx} ${bot} C${bx-7} ${bot-h*0.12} ${bx-1} ${mid+h*0.14} ${bx-13} ${mid} C${bx-1} ${mid-h*0.14} ${bx-7} ${T+h*0.12} ${bx} ${T} Z`, fill: INK }, g);
    // clefs, key signature, time signature
    glyph(g, 'treble', x0 + 7, T - 15, 68);
    glyph(g, 'bass', x0 + 9, B - 1, 32);
    for (const k of ['T', 'B']){
      const steps = KEY_STEPS[k][o.fifths > 0 ? 's' : 'f'], bs = k === 'T' ? 30 : 18;
      for (let i = 0; i < nKey; i++) accidental(g, o.fifths > 0 ? 1 : -1, x0 + 48 + i * 9, top[k] + 40 - (steps[i] - bs) * 5);
      if (first) for (const [txt, dy] of [[S.beats, 19], [S.beatType || 4, 39]])
        el('text', { x: x0 + 44 + (nKey ? nKey * 9 + 6 : 0) + 11, y: top[k] + dy, 'font-size': 23, 'font-weight': 700, 'font-family': 'Times New Roman,Times,serif', 'text-anchor': 'middle', fill: INK }, g, txt);
    }
    if (first && S.bpm){                                       // tempo mark: a quarter note "= 100"
      const tx = x0 + 40, ty = T - 34;
      el('ellipse', { cx: tx, cy: ty, rx: 4.4, ry: 3.2, transform: `rotate(-20 ${tx} ${ty})`, fill: INK }, g);
      el('line', { x1: tx + 3.9, x2: tx + 3.9, y1: ty, y2: ty - 19, stroke: INK, 'stroke-width': 1.1 }, g);
      el('text', { x: tx + 11, y: ty + 4, 'font-size': 15, 'font-family': 'Times New Roman,Times,serif', fill: INK }, g, '= ' + S.bpm);
    }
    // measures
    let x = x0 + header(first);
    ms.forEach(q => {
      const mx0 = x, xs = {};
      let cx = mx0 + 16;
      for (const s of q.slots){ cx += s.pre; xs[s.p] = cx; cx += s.w * factor; }
      const mEnd = mx0 + q.fixed + q.stretch * factor;
      const isLast = q.m === S.measures - 1;
      if (isLast){
        el('line', { x1: mEnd - 6, x2: mEnd - 6, y1: T, y2: bot, stroke: INK, 'stroke-width': 1.2 }, g);
        el('rect', { x: mEnd - 3, y: T, width: 4, height: bot - T, fill: INK }, g);
      } else el('line', { x1: mEnd, x2: mEnd, y1: T, y2: bot, stroke: INK, 'stroke-width': 1.2 }, g);
      for (const [hand, k] of [['R', 'T'], ['L', 'B']]) drawBar(g, S[hand][q.m], xs, top[k], k, mx0, mEnd, x0, lineEnd);
      x = mEnd;
    });
    return { g, lineEnd };
  }

  // one hand's notes in one measure: works out beams first, then draws
  function drawBar(g, items, xs, top, clef, mx0, mEnd, lineStart, lineEnd){
    const bs = clef === 'T' ? 30 : 18, yOf = st => top + 40 - (st - bs) * 5, midY = top + 20;
    // beam groups: eighths and sixteenths in the same beat (two beats of plain eighths join up in 4/4 and 2/4)
    const groups = []; let cur = null, prevEnd = -1;
    for (const it of items){
      const beamable = it.type === 'note' && it.len < 4;
      if (beamable && cur && Math.floor(it.pos / 4) === cur.beat && it.pos === prevEnd) cur.its.push(it);
      else { cur = beamable ? { beat: Math.floor(it.pos / 4), its: [it] } : null; if (cur) groups.push(cur); }
      prevEnd = it.pos + it.len;
    }
    if (S.beats % 2 === 0) for (let i = 0; i + 1 < groups.length; i++){
      const a = groups[i], b = groups[i + 1], eighths = x => x.its.length === 2 && x.its.every(t => t.len === 2) && x.its[0].pos === x.beat * 4;
      if (a.beat % 2 === 0 && b.beat === a.beat + 1 && eighths(a) && eighths(b)){ a.its.push(...b.its); groups.splice(i + 1, 1); }
    }
    const inGroup = new Map();
    for (const gr of groups.filter(x => x.its.length > 1)){
      const ys = gr.its.map(it => it.sp.map(s => yOf(s.step)));
      const above = Math.max(0, ...ys.flat().map(y => midY - y)), below = Math.max(0, ...ys.flat().map(y => y - midY));
      const up = below > above;
      const sx = gr.its.map(it => xs[it.pos] + (up ? 5.6 : -5.6));
      const ref = ys.map(a => up ? Math.min(...a) - 32 : Math.max(...a) + 32);
      const n = gr.its.length, dx = sx[n - 1] - sx[0] || 1;
      const slope = Math.max(-0.16, Math.min(0.16, (ref[n - 1] - ref[0]) / dx * 0.5));
      let b0 = up ? Infinity : -Infinity;
      for (let i = 0; i < n; i++){ const v = ref[i] - slope * (sx[i] - sx[0]); b0 = up ? Math.min(b0, v) : Math.max(b0, v); }
      if (up) b0 = Math.min(b0, midY - slope * 0); else b0 = Math.max(b0, midY);  // beams reach at least the middle line
      const yAt = xx => b0 + slope * (xx - sx[0]);
      gr.up = up; gr.sx = sx; gr.yAt = yAt;
      gr.its.forEach((it, i) => inGroup.set(it, { up, end: yAt(sx[i]) }));
    }
    for (const it of items){
      if (it.type === 'rest'){ drawRest(g, it.whole ? (mx0 + mEnd) / 2 : xs[it.pos], top, it.whole ? 'whole' : it.len); continue; }
      drawChord(g, it, xs[it.pos], top, bs, yOf, midY, inGroup.get(it), lineStart, lineEnd);
    }
    // the beams themselves
    for (const gr of groups.filter(x => x.its.length > 1)){
      const t = 4.6, dir = gr.up ? 1 : -1, n = gr.its.length;
      const bar = (xa, xb, off) => { const ya = gr.yAt(xa) + dir * off, yb = gr.yAt(xb) + dir * off;
        el('path', { d: `M${xa} ${ya} L${xb} ${yb} L${xb} ${yb + dir * t} L${xa} ${ya + dir * t} Z`, fill: INK }, g); };
      bar(gr.sx[0] - 0.6, gr.sx[n - 1] + 0.6, 0);
      const two = gr.its.map(it => it.len === 1);
      for (let i = 0; i < n; i++){
        if (!two[i]) continue;
        let j = i; while (j + 1 < n && two[j + 1]) j++;
        if (j > i) bar(gr.sx[i] - 0.6, gr.sx[j] + 0.6, 7.5);
        else {                                                   // a lone sixteenth gets a short stub
          const left = i === n - 1 || (i > 0 && gr.its[i - 1].len === 3);
          bar(left ? gr.sx[i] - 10 : gr.sx[i] - 0.6, left ? gr.sx[i] + 0.6 : gr.sx[i] + 10, 7.5);
        }
        i = j;
      }
    }
  }

  function drawChord(g, it, x, top, bs, yOf, midY, beam, lineStart, lineEnd){
    const sp = it.sp, ys = sp.map(s => yOf(s.step));
    const up = beam ? beam.up : (ys.reduce((a, y) => a + (y - midY), 0) >= 0);
    const kind = it.len >= 16 ? 'whole' : it.len >= 8 ? 'half' : 'black';
    const heads = {}; let prev = -99, shifted = false, accCol = [], maxRight = x;
    // ledger lines
    const lo = Math.min(...sp.map(s => s.step)), hi = Math.max(...sp.map(s => s.step));
    for (let s = bs - 2; s >= lo; s -= 2) el('line', { x1: x - 10, x2: x + 10, y1: yOf(s), y2: yOf(s), stroke: INK, 'stroke-width': 1.2 }, g);
    for (let s = bs + 10; s <= hi; s += 2) el('line', { x1: x - 10, x2: x + 10, y1: yOf(s), y2: yOf(s), stroke: INK, 'stroke-width': 1.2 }, g);
    // accidentals, stacked into columns when they would bump into each other (top note first)
    const withAcc = sp.filter(s => s.show !== null).sort((a, b) => b.step - a.step);
    const cols = [];
    for (const s of withAcc){
      let c = 0; while (cols[c] !== undefined && cols[c] - s.step < 6) c++;
      cols[c] = s.step; accidental(g, s.show, x - 15 - c * 9, yOf(s.step));
    }
    sp.forEach((s, i) => {
      const y = ys[i];
      shifted = s.step - prev === 1 && !shifted; prev = s.step;
      const hx = x + (shifted ? (up ? 12 : -12) : 0);
      noteHead(g, hx, y, kind);
      heads[s.m] = { x: hx, y };
      maxRight = Math.max(maxRight, hx);
    });
    if (dotted(it.len)) sp.forEach((s, i) => el('circle', { cx: maxRight + 11, cy: ys[i] - ((s.step - bs) % 2 === 0 ? 5 : 0), r: 1.9, fill: INK }, g));
    let stemEnd = null;
    if (kind !== 'whole'){
      const sx = up ? x + 5.6 : x - 5.6, far = up ? Math.max(...ys) : Math.min(...ys), near = up ? Math.min(...ys) : Math.max(...ys);
      stemEnd = beam ? beam.end : (up ? Math.min(near - 34, midY) : Math.max(near + 34, midY));
      el('line', { x1: sx, x2: sx, y1: far, y2: stemEnd, stroke: INK, 'stroke-width': 1.25 }, g);
      if (!beam && it.len < 4) flag(g, sx, stemEnd, up, it.len === 1 ? 2 : 1);
    }
    notePos[it.id] = { heads, up, g, lineStart, lineEnd };
    // optional blue letter names: right hand in a row above the staff, left hand below
    if (!o.letters || !it.first) return;
    const style = { 'font-size': 12, 'font-weight': 700, fill: '#0047d9', 'text-anchor': 'middle', 'font-family': 'Helvetica,Arial,sans-serif' };
    if (bs === 30){
      const topY = Math.min(top - 12, Math.min(...ys) - 10, stemEnd !== null && up ? stemEnd - 8 : Infinity);
      sp.forEach((s, i) => el('text', { x, y: topY - i * 13, ...style }, g, spelledName(s, o.showOct)));
    } else {
      const botY = Math.max(top + 40 + 20, Math.max(...ys) + 16, stemEnd !== null && !up ? stemEnd + 16 : -Infinity);
      [...sp].reverse().forEach((s, i) => el('text', { x, y: botY + i * 13, ...style }, g, spelledName(s, o.showOct)));
    }
  }
}

function scoreOptions(){
  const S = state.score, useFlats = $('accidentals').value === 'flat';
  const det = detectKey(S, useFlats), kv = $('key').value;
  const fifths = kv === 'auto' ? det.fifths : +kv;
  return { shape: $('shape').value, mpl: $('mpl').value, fifths, minor: kv === 'auto' ? det.minor : false, useFlats,
    letters: $('letters').checked, showOct: $('showOct').checked,
    title: $('songTitle').value.trim() || 'Untitled', composer: $('composer').value.trim() };
}
function renderScore(){
  const box = $('scoreBox');
  if (!state.score){ box.innerHTML = '<p class="help" style="padding:20px">Your sheet music will show up here.</p>'; return; }
  const o = scoreOptions();
  state.keyName = KEY_NAMES[o.fifths][o.minor ? 1 : 0] + (o.fifths ? ` (${Math.abs(o.fifths)} ${o.fifths > 0 ? 'sharp' : 'flat'}${Math.abs(o.fifths) > 1 ? 's' : ''})` : '');
  box.innerHTML = '';
  box.classList.toggle('wide', o.shape === 'wide');
  for (const svg of engrave(state.score, o)){ svg.removeAttribute('width'); svg.removeAttribute('height'); box.appendChild(svg); }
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
  $('scoreInfo').textContent = !ok ? '' : state.score.measures + ' measures' + (state.keyName ? ', ' + state.keyName : '') +
    (state.source === 'picture' ? ' (from your picture)' : '') + (state.score.bpm ? ' at ' + state.score.bpm + ' BPM' : '');
  if (typeof updatePicButtons === 'function') updatePicButtons();
};
['bpm', 'timeSig', 'grid', 'shift', 'mpl', 'accidentals', 'showOct', 'key', 'shape', 'letters'].forEach(id => $(id).addEventListener('change', rebuild));
let retitle = null;
['songTitle', 'composer'].forEach(id => $(id).addEventListener('input', () => { clearTimeout(retitle); retitle = setTimeout(() => { if (state.score) renderScore(); }, 300); }));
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

// Turns one page (SVG) into JPEG bytes by drawing it on a canvas
function svgToJpeg(svg, w, h){
  return new Promise((resolve, reject) => {
    svg.setAttribute('width', w); svg.setAttribute('height', h);
    const xml = new XMLSerializer().serializeToString(svg);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      c.toBlob(b => b ? b.arrayBuffer().then(a => resolve(new Uint8Array(a))) : reject(new Error('could not draw page')), 'image/jpeg', 0.93);
    };
    img.onerror = () => reject(new Error('could not draw page'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  });
}

// The PDF: A4 pages, upright or on their side, drawn at 300 dots per inch so they print sharp
async function buildPdf(){
  const S = state.score; if (!S) return null;
  const o = scoreOptions();
  if (window.__noLabels) o.letters = false;
  const tall = o.shape !== 'wide';
  const pw = tall ? 595.28 : 841.89, ph = tall ? 841.89 : 595.28;
  const pxW = Math.round(pw / 72 * 300), pxH = Math.round(ph / 72 * 300);
  const { PDFDocument } = window.PDFLib;
  const doc = await PDFDocument.create();
  doc.setTitle(o.title); if (o.composer) doc.setAuthor(o.composer);
  doc.setCreator('Sheet Music Note Labeler'); doc.setProducer('Sheet Music Note Labeler');
  for (const svg of engrave(S, o)){
    const img = await doc.embedJpg(await svgToJpeg(svg, pxW, pxH));
    doc.addPage([pw, ph]).drawImage(img, { x: 0, y: 0, width: pw, height: ph });
  }
  return new Blob([await doc.save()], { type: 'application/pdf' });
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
window.__transcribe = { state, analyze, buildScore, piano, rebuild: () => rebuild(), buildPdf };
})();
