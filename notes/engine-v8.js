/* Bass-clef note reader + label placer (browser port of sheet_labeler.py).
   Works on a grayscale page image; all sizes are measured in staff spaces (sp). */
(function (global) {
  'use strict';
  const LETTERS = 'CDEFGAB';
  const SHARP = '♯', FLAT = '♭';
  const CLEF_BOTTOM = { bass: 18, treble: 30, bass8vb: 11 };
  const SHARP_ORDER = 'FCGDAEB', FLAT_ORDER = 'BEADGCF';
  const ACC_TEXT = { '#': SHARP, 'b': FLAT, 'x': SHARP + SHARP, 'bb': FLAT + FLAT, 'n': '', '': '' };

  // ---------- basic image ops ----------
  function otsu(gray) {
    const hist = new Float64Array(256);
    for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
    const total = gray.length;
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t]; if (!wB) continue;
      const wF = total - wB; if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; thr = t; }
    }
    return Math.min(Math.max(thr, 100), 200);
  }
  function binarize(gray) {
    const thr = otsu(gray), b = new Uint8Array(gray.length);
    for (let i = 0; i < gray.length; i++) b[i] = gray[i] < thr ? 1 : 0;
    return b;
  }
  function dilate(b, W, H, rx, ry) {
    const t = new Uint8Array(b.length), o = new Uint8Array(b.length);
    for (let y = 0; y < H; y++) {
      let last = -1e9; const r = y * W;
      for (let x = 0; x < W; x++) { if (b[r + x]) last = x; if (x - last <= rx) t[r + x] = 1; }
      last = 1e9;
      for (let x = W - 1; x >= 0; x--) { if (b[r + x]) last = x; if (last - x <= rx) t[r + x] = 1; }
    }
    for (let x = 0; x < W; x++) {
      let last = -1e9;
      for (let y = 0; y < H; y++) { if (t[y * W + x]) last = y; if (y - last <= ry) o[y * W + x] = 1; }
      last = 1e9;
      for (let y = H - 1; y >= 0; y--) { if (t[y * W + x]) last = y; if (last - y <= ry) o[y * W + x] = 1; }
    }
    return o;
  }
  function erode(b, W, H, rx, ry) {
    const inv = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) inv[i] = b[i] ? 0 : 1;
    const d = dilate(inv, W, H, rx, ry);
    for (let i = 0; i < b.length; i++) d[i] = d[i] ? 0 : 1;
    return d;
  }
  function close3(b, W, H) { return erode(dilate(b, W, H, 1, 1), W, H, 1, 1); }
  // connected components of mask==val; conn 4 or 8
  function label(mask, W, H, val, conn) {
    const lab = new Int32Array(W * H), parent = [0];
    const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
    const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) { if (a < b) parent[b] = a; else parent[a] = b; } };
    let next = 1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x; if (mask[i] !== val) continue;
      const nb = [];
      if (x > 0 && lab[i - 1]) nb.push(lab[i - 1]);
      if (y > 0 && lab[i - W]) nb.push(lab[i - W]);
      if (conn === 8 && y > 0) {
        if (x > 0 && lab[i - W - 1]) nb.push(lab[i - W - 1]);
        if (x < W - 1 && lab[i - W + 1]) nb.push(lab[i - W + 1]);
      }
      if (!nb.length) { lab[i] = next; parent.push(next); next++; }
      else { let m = nb[0]; for (const n of nb) m = Math.min(m, find(n)); lab[i] = m; for (const n of nb) unite(m, n); }
    }
    const remap = new Int32Array(next); let cnt = 0;
    for (let k = 1; k < next; k++) { const r = find(k); if (!remap[r]) remap[r] = ++cnt; remap[k] = remap[r]; }
    const box = [];
    for (let k = 0; k <= cnt; k++) box.push({ x0: 1e9, y0: 1e9, x1: -1, y1: -1, area: 0, border: false });
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x; if (!lab[i]) continue;
      const k = remap[lab[i]]; lab[i] = k; const bx = box[k];
      if (x < bx.x0) bx.x0 = x; if (x > bx.x1) bx.x1 = x; if (y < bx.y0) bx.y0 = y; if (y > bx.y1) bx.y1 = y;
      bx.area++; if (x === 0 || y === 0 || x === W - 1 || y === H - 1) bx.border = true;
    }
    return { lab, box, count: cnt };
  }

  // ---------- staves ----------
  function findStaves(bin, W, H) {
    const klen = Math.max(30, Math.floor(W / 12));
    // scanned lines are ragged and broken: bridge short gaps before looking for
    // long horizontal runs
    const gap = Math.max(2, Math.round(W / 700));
    const hb = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const r = y * W; let last = -1e9;
      for (let x = 0; x < W; x++) {
        const on = bin[r + x] || (y > 0 && bin[r - W + x]) || (y < H - 1 && bin[r + W + x]);
        if (bin[r + x]) { if (x - last <= gap) for (let k = last + 1; k < x; k++) hb[r + k] = 1; last = x; hb[r + x] = 1; }
        else if (on && x - last <= gap) { hb[r + x] = 1; last = x; }
      }
    }
    const horiz = new Uint8Array(W * H), prof = new Int32Array(H);
    for (let y = 0; y < H; y++) {
      const r = y * W; let x = 0;
      while (x < W) {
        if (!hb[r + x]) { x++; continue; }
        let e = x; while (e < W && hb[r + e]) e++;
        if (e - x >= klen) { for (let k = x; k < e; k++) horiz[r + k] = 1; prof[y] += e - x; }
        x = e;
      }
    }
    let mx = 0; for (let y = 0; y < H; y++) mx = Math.max(mx, prof[y]);
    const rows = []; for (let y = 0; y < H; y++) if (prof[y] > Math.max(mx * 0.3, klen)) rows.push(y);
    const lines = [];
    for (let i = 0; i < rows.length;) {
      let j = i; while (j + 1 < rows.length && rows[j + 1] === rows[j] + 1) j++;
      lines.push({ c: (rows[i] + rows[j]) / 2, t: rows[j] - rows[i] + 1 }); i = j + 1;
    }
    const staves = [];
    for (let i = 0; i + 4 < lines.length;) {
      const g = lines.slice(i, i + 5), gaps = [];
      for (let k = 1; k < 5; k++) gaps.push(g[k].c - g[k - 1].c);
      const sp = median(gaps);
      if (sp > 4 && gaps.every(d => Math.abs(d - sp) < Math.max(2, 0.2 * sp))) {
        const ys = g.map(l => l.c);
        // thickness from the real pixels (the bridged mask above is a little fatter)
        const ts = [];
        for (const yc of ys) for (let x = Math.floor(W * 0.2); x < W * 0.8; x += 13) {
          let y = Math.round(yc), k = 0; while (!bin[y * W + x] && k < 2) { y += k % 2 ? -k : k; k++; }
          if (!bin[y * W + x]) continue;
          let a = y, b = y; while (a > 0 && bin[(a - 1) * W + x]) a--; while (b < H - 1 && bin[(b + 1) * W + x]) b++;
          if (b - a + 1 < sp * 0.5) ts.push(b - a + 1);
        }
        const thick = ts.length ? median(ts) : median(g.map(l => l.t));
        const ya = Math.max(0, Math.floor(ys[0]) - 1), yb = Math.min(H - 1, Math.floor(ys[4]) + 1);
        let x0 = W, x1 = 0;
        for (let x = 0; x < W; x++) { let s = 0; for (let y = ya; y <= yb; y++) s += horiz[y * W + x]; if (s >= 3) { if (x < x0) x0 = x; x1 = x; } }
        if (x0 > x1) { x0 = 0; x1 = W - 1; }
        staves.push({ lines: ys, sp, thick, x0, x1 }); i += 5;
      } else i++;
    }
    return staves;
  }
  function median(a) { const s = [...a].sort((p, q) => p - q); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; }

  function removeStaffLines(bin, W, H, staves) {
    const out = bin.slice();
    for (const st of staves) {
      const t = st.thick, pure = Math.ceil(t) + 1, maxrun = Math.ceil(t * 1.6 + 2), reach = Math.ceil(t + 3);
      for (const y of st.lines) {
        const yc = Math.round(y); let prev = yc;
        for (let x = st.x0; x <= st.x1; x++) {
          const lo = Math.max(prev - reach, 0), hi = Math.min(prev + reach, H - 1);
          let r = -1, bestd = 1e9;
          for (let yy = lo; yy <= hi; yy++) if (bin[yy * W + x] && Math.abs(yy - prev) < bestd) { bestd = Math.abs(yy - prev); r = yy; }
          if (r < 0) continue;
          let a = r, b = r;
          while (a > 0 && bin[(a - 1) * W + x]) a--;
          while (b < H - 1 && bin[(b + 1) * W + x]) b++;
          const run = b - a + 1;
          if (run <= pure) {
            for (let yy = a; yy <= b; yy++) out[yy * W + x] = 0;
            const c = (a + b) >> 1; if (Math.abs(c - yc) <= reach) prev = c;
          } else if (run <= maxrun) {
            const ha = Math.floor(prev - t / 2);
            for (let yy = Math.max(ha, a); yy < Math.min(ha + Math.ceil(t), b + 1); yy++) out[yy * W + x] = 0;
          }
        }
      }
    }
    return out;
  }
  function bridgeLines(nostaff, removed, W, H, maxrun) {
    const out = nostaff.slice();
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
      const i = y * W + x; if (!removed[i]) continue;
      let up = false, dn = false;
      for (let k = 1; k <= maxrun + 1 && !up; k++) if (y - k >= 0 && nostaff[i - k * W]) up = true;
      for (let k = 1; k <= maxrun + 1 && !dn; k++) if (y + k < H && nostaff[i + k * W]) dn = true;
      if (up && dn) out[i] = 1;
    }
    return out;
  }
  function groupSystems(bin, W, staves) {
    const systems = []; let cur = staves.length ? [0] : [];
    for (let i = 1; i < staves.length; i++) {
      const a = staves[i - 1], b = staves[i];
      const y0 = Math.floor(a.lines[4]), y1 = Math.floor(b.lines[0]);
      const xa = Math.min(a.x0, b.x0); let joined = false;
      const reach = Math.max(6, Math.round(0.5 * Math.min(a.sp, b.sp)));
      for (let x = Math.max(xa - 3, 0); x < xa + reach && !joined; x++) {
        let s = 0; for (let y = y0; y <= y1; y++) s += bin[y * W + x];
        if (s / (y1 - y0 + 1) > 0.95) joined = true;
      }
      if (joined) cur.push(i); else { systems.push(cur); cur = [i]; }
    }
    if (cur.length) systems.push(cur);
    return systems;
  }

  // ---------- noteheads ----------
  function tallAt(b, W, H, x, ym, sp) {
    if (x < 0 || x >= W || !b[ym * W + x]) return false;
    let up = ym, dn = ym;
    while (up > 0 && b[(up - 1) * W + x]) up--;
    while (dn < H - 1 && b[(dn + 1) * W + x]) dn++;
    return dn - up > 1.4 * sp;
  }
  function fillNoteHoles(nostaff, orig, W, H, sp) {
    const src = close3(orig, W, H);
    const { lab, box, count } = label(src, W, H, 0, 4);
    const out = nostaff.slice();
    for (let k = 1; k <= count; k++) {
      const bx = box[k]; if (bx.border) continue;
      const ww = bx.x1 - bx.x0 + 1, hh = bx.y1 - bx.y0 + 1, area = bx.area, ratio = area / (ww * hh);
      if (!(ww <= 1.5 * sp && hh <= 0.95 * sp && area <= 0.65 * sp * sp && ratio < 0.86)) continue;
      const ym = (bx.y0 + bx.y1) >> 1;
      let left = false, right = false;
      for (let x = bx.x0 - 2; x <= bx.x0; x++) if (tallAt(src, W, H, x, ym, sp)) left = true;
      for (let x = bx.x1; x <= bx.x1 + 2; x++) if (tallAt(src, W, H, x, ym, sp)) right = true;
      if (left && right) continue;
      if (!hasHeadWalls(nostaff, lab, k, bx, W, sp)) continue;
      for (let y = bx.y0; y <= bx.y1; y++) for (let x = bx.x0; x <= bx.x1; x++) if (lab[y * W + x] === k) out[y * W + x] = 1;
    }
    return out;
  }
  function hasHeadWalls(nostaff, lab, k, bx, W, sp) {
    let sy = 0, n = 0;
    for (let y = bx.y0; y <= bx.y1; y++) for (let x = bx.x0; x <= bx.x1; x++) if (lab[y * W + x] === k) { sy += y; n++; }
    const cy = Math.round(sy / n);
    for (const dy of [0, -1, 1, -2, 2]) {
      const y = cy + dy; if (y < bx.y0 || y > bx.y1) continue;
      let cmin = 1e9, cmax = -1;
      for (let x = bx.x0; x <= bx.x1; x++) if (lab[y * W + x] === k) { cmin = Math.min(cmin, x); cmax = Math.max(cmax, x); }
      if (cmax < 0) continue;
      let ok = true;
      for (const [start, dir] of [[cmin - 1, -1], [cmax + 1, 1]]) {
        let x = start, gap = 0;
        while (x >= 0 && x < W && !nostaff[y * W + x] && gap < 2) { x += dir; gap++; }
        let run = 0;
        while (x >= 0 && x < W && nostaff[y * W + x]) { x += dir; run++; }
        if (!(run >= 0.06 * sp && run <= 0.7 * sp)) { ok = false; break; }
      }
      if (ok) return true;
    }
    return false;
  }
  function headSpans(sp) {
    let w = Math.max(5, Math.round(1.16 * sp)), h = Math.max(3, Math.round(0.74 * sp));
    w |= 1; h |= 1;
    const a = w / 2, b = h / 2, phi = 18 * Math.PI / 180, c = Math.cos(phi), s = Math.sin(phi);
    const spans = []; let total = 0; const R = Math.ceil(Math.max(a, b)) + 1;
    for (let dy = -R; dy <= R; dy++) {
      let lo = null, hi = null;
      for (let dx = -R; dx <= R; dx++) {
        const u = dx * c - dy * s, v = dx * s + dy * c;
        if ((u * u) / (a * a) + (v * v) / (b * b) <= 1) { if (lo === null) lo = dx; hi = dx; }
      }
      if (lo !== null) { spans.push([dy, lo, hi]); total += hi - lo + 1; }
    }
    return { spans, total };
  }
  function rowPrefix(img, W, H) {
    const P = new Int32Array((W + 1) * H);
    for (let y = 0; y < H; y++) { let s = 0; const r = y * (W + 1); P[r] = 0; for (let x = 0; x < W; x++) { s += img[y * W + x]; P[r + x + 1] = s; } }
    return P;
  }
  function runLength(img, W, y, x, maxgap) {
    y = Math.round(y); const r = y * W; let best = null;
    for (let xx = Math.floor(x - maxgap); xx <= Math.floor(x + maxgap); xx++) if (xx >= 0 && xx < W && img[r + xx]) { if (best === null || Math.abs(xx - x) < Math.abs(best - x)) best = xx; }
    if (best === null) return 0;
    let a = best, b = best;
    while (a > 0 && img[r + a - 1]) a--;
    while (b < W - 1 && img[r + b + 1]) b++;
    return b - a + 1;
  }
  function hasStem(nostaff, W, H, x, y, sp) {
    const ya = Math.max(Math.floor(y - 0.5 * sp), 0), yb = Math.min(Math.floor(y + 0.5 * sp), H);
    for (let c = Math.floor(x - 0.9 * sp); c <= Math.floor(x + 0.9 * sp); c++) {
      if (c < 0 || c >= W) continue;
      const hits = []; for (let yy = ya; yy < yb; yy++) if (nostaff[yy * W + c]) hits.push(yy);
      if (!hits.length) continue;
      const r = hits[hits.length >> 1]; let up = r, dn = r;
      while (up > 0 && nostaff[(up - 1) * W + c]) up--;
      while (dn < H - 1 && nostaff[(dn + 1) * W + c]) dn++;
      if (dn - up >= 2.3 * sp) return true;
    }
    return false;
  }
  function isHollow(filled, nostaff, W, x, y, sp) {
    let n = 0;
    for (let yy = Math.floor(y - 0.45 * sp); yy < Math.floor(y + 0.45 * sp); yy++)
      for (let xx = Math.floor(x - 0.6 * sp); xx < Math.floor(x + 0.6 * sp); xx++) { const i = yy * W + xx; if (filled[i] && !nostaff[i]) n++; }
    return n > 0.06 * sp * sp;
  }
  function blobHeight(img, W, H, x, y, sp) {
    let best = 0; const r = Math.round(y);
    for (let c = Math.floor(x - 0.4 * sp); c <= Math.floor(x + 0.4 * sp); c++) {
      if (!img[r * W + c]) continue;
      let up = r, dn = r;
      while (up > 0 && img[(up - 1) * W + c]) up--;
      while (dn < H - 1 && img[(dn + 1) * W + c]) dn++;
      best = Math.max(best, dn - up + 1);
    }
    return best;
  }
  function hasLedgers(bin, W, staff, x, pos) {
    const sp = staff.sp, bottom = staff.lines[4], need = [];
    if (pos >= 10) for (let p = 10; p <= pos; p += 2) need.push(p); else for (let p = -2; p >= pos; p -= 2) need.push(p);
    const hw = Math.floor(0.55 * sp), ext = Math.floor(0.35 * sp);
    for (const lp of need) {
      const y = Math.round(bottom - lp * sp / 2); let found = false;
      for (const dy of [-1, 0, 1]) {
        const yy = y + dy;
        for (const [a, b] of [[x - hw - ext, x - hw], [x + hw, x + hw + ext]]) {
          let s = 0, n = 0; for (let xx = Math.max(a, 0); xx <= b; xx++) { s += bin[yy * W + xx]; n++; }
          if (n && s / n > 0.8) found = true;
        }
      }
      if (!found) return false;
    }
    return true;
  }
  // Beams: thick bars that keep the same thickness while running (straight or
  // slanted) for more than two staff spaces. Noteheads are ovals and never do.
  function detectBeams(img, W, H, sp) {
    const mask = new Uint8Array(W * H), tMin = 0.3 * sp, tMax = 1.75 * sp, maxSkip = Math.max(2, Math.round(0.35 * sp));
    let active = [];
    const close = t => {
      // drop followed/stepped-over columns at either end: they are stems or notes, not beam
      while (t.runs.length && t.runs[t.runs.length - 1][3]) t.runs.pop();
      while (t.runs.length && t.runs[0][3]) t.runs.shift();
      if (!t.runs.length) return;
      t.x0 = t.runs[0][0]; t.x1 = t.runs[t.runs.length - 1][0];
      if (t.x1 - t.x0 + 1 < 2.1 * sp) return;
      // keep only the columns whose thickness matches the bar's typical thickness;
      // ovals (whole notes, side-by-side heads) swell and shrink and fail this
      const th = t.runs.filter(r => !r[3]).map(r => r[2] - r[1] + 1).sort((a, b) => a - b);
      if (!th.length) return;
      const med = th[th.length >> 1], tol = Math.max(2, 0.2 * sp);
      const good = t.runs.filter(r => r[3] || Math.abs(r[2] - r[1] + 1 - med) <= tol);
      if (good.filter(r => !r[3]).length < 0.75 * th.length || good.length < 2.1 * sp || th.length < 1.4 * sp) return;
      for (const [x, a, b] of good) for (let y = a; y <= b; y++) mask[y * W + x] = 1;
    };
    for (let x = 0; x < W; x++) {
      const runs = [];
      for (let y = 0; y < H;) { if (!img[y * W + x]) { y++; continue; } let e = y; while (e < H && img[e * W + x]) e++; runs.push([y, e - 1]); y = e; }
      const next = [], used = new Set();
      for (const t of active) {
        let hit = -1;
        for (let i = 0; i < runs.length; i++) {
          if (used.has(i)) continue;
          const [a, b] = runs[i], th = b - a + 1, ov = Math.min(b, t.b) - Math.max(a, t.a) + 1;
          if (th >= tMin && th <= tMax && ov >= 0.6 * Math.min(th, t.b - t.a + 1) && Math.abs(th - (t.b - t.a + 1)) <= 0.22 * sp) { hit = i; break; }
        }
        if (hit >= 0) { used.add(hit); const [a, b] = runs[hit]; t.a = a; t.b = b; t.x1 = x; t.skip = 0; t.runs.push([x, a, b]); next.push(t); continue; }
        if (t.skip > 4 * sp) { close(t); continue; }
        // a stem crossing the beam, or the second beam merging into it, makes a taller
        // run that shares the beam's top or bottom edge: follow that edge
        const th0 = t.b - t.a + 1, e = Math.max(2, Math.round(0.12 * sp));
        let fol = null;
        for (const [a, b] of runs) {
          if (b - a + 1 < th0) continue;
          if (Math.abs(a - t.a) <= e) { fol = [a, a + th0 - 1]; break; }
          if (Math.abs(b - t.b) <= e) { fol = [b - th0 + 1, b]; break; }
        }
        if (!fol) { const sup = runs.find(([a, b]) => a <= t.a + 1 && b >= t.b - 1); if (sup && t.skip < maxSkip) fol = [t.a, t.b]; }
        if (fol) { t.skip++; t.a = fol[0]; t.b = fol[1]; t.x1 = x; t.runs.push([x, t.a, t.b, 1]); next.push(t); continue; }
        close(t);
      }
      runs.forEach(([a, b], i) => { const th = b - a + 1; if (!used.has(i) && th >= tMin && th <= tMax) next.push({ a, b, x0: x, x1: x, skip: 0, runs: [[x, a, b]] }); });
      active = next;
    }
    active.forEach(close);
    return mask;
  }
  function detectHeads(P, img, nostaff, bin, W, H, staff, allStaves, thr) {
    thr = thr || 0.86;
    const sp = staff.sp, { spans, total } = headSpans(sp), bottom = staff.lines[4], half = sp / 2;
    const xlo = staff.x0 + Math.floor(3.2 * sp), xhi = staff.x1;
    const cands = [];
    const score = (x, y) => {
      let s = 0;
      for (const [dy, lo, hi] of spans) {
        const yy = y + dy; if (yy < 0 || yy >= H) continue;
        const a = Math.max(x + lo, 0), b = Math.min(x + hi, W - 1); if (b < a) continue;
        s += P[yy * (W + 1) + b + 1] - P[yy * (W + 1) + a];
      }
      return s / total;
    };
    for (let pos = -10; pos <= 18; pos++) {
      const yc = bottom - pos * half; if (yc < 2 || yc > H - 3) continue;
      const ya = Math.round(yc - 0.12 * sp), yb = Math.round(yc + 0.12 * sp);
      const row = new Float32Array(W);
      for (let x = xlo; x < xhi; x++) { let m = 0; for (let y = ya; y <= yb; y++) { const v = score(x, y); if (v > m) m = v; } row[x] = m; }
      for (let x = xlo; x < xhi; x++) if (row[x] >= thr && row[x] >= row[x - 1] && row[x] >= row[x + 1]) cands.push([row[x], x, pos, yc]);
    }
    cands.sort((a, b) => a[1] - b[1]);
    const clusters = [];
    for (const c of cands) {
      const last = clusters[clusters.length - 1];
      if (last && Math.abs(c[1] - last.reduce((s, d) => s + d[1], 0) / last.length) < 0.75 * sp) last.push(c); else clusters.push([c]);
    }
    let picked = [];
    for (const cl of clusters) {
      const best = {};
      for (const c of cl) if (!(c[2] in best) || c[0] > best[c[2]][0]) best[c[2]] = c;
      const ps = Object.keys(best).map(Number).sort((a, b) => a - b), dp = [];
      ps.forEach((p, i) => {
        const gain = best[p][0] - thr + 0.05; let base = [0, []];
        for (let j = 0; j < i; j++) if (ps[j] < p - 1 && dp[j][0] > base[0]) base = dp[j];
        dp.push([base[0] + gain, base[1].concat([best[p]])]);
      });
      if (dp.length) picked = picked.concat(dp.reduce((a, b) => (b[0] > a[0] ? b : a))[1]);
    }
    picked.sort((a, b) => b[0] - a[0]);
    const kept = [];
    for (const c of picked) { if (kept.some(k => k[2] === c[2] && Math.abs(k[1] - c[1]) < 1.3 * sp)) continue; kept.push(c); }
    const out = [];
    for (const [s, x, pos, yc] of kept) {
      const wu = runLength(img, W, yc - 0.22 * sp, x, 0.2 * sp), wd = runLength(img, W, yc + 0.22 * sp, x, 0.2 * sp);
      if (Math.max(wu, wd) < 0.98 * sp) continue;
      // a notehead is an oval: near its top and bottom it is much narrower than a
      // beam, which stays a long bar above and below the centre line
      let eu = 0, ed = 0;
      for (let f = 0.24; f <= 0.43; f += 0.06) { eu = Math.max(eu, runLength(img, W, yc - f * sp, x, 0.15 * sp)); ed = Math.max(ed, runLength(img, W, yc + f * sp, x, 0.15 * sp)); }
      if (eu >= 2.2 * sp && ed >= 2.2 * sp) continue;
      if (!hasStem(nostaff, W, H, x, yc, sp)) { if (!isHollow(img, nostaff, W, x, yc, sp) || blobHeight(img, W, H, x, yc, sp) > 1.45 * sp) continue; }
      if ((pos >= 10 || pos <= -2) && !hasLedgers(bin, W, staff, x, pos)) continue;
      out.push({ x, y: yc, pos, score: s });
    }
    const mid = st => (st.lines[0] + st.lines[4]) / 2;
    return out.filter(n => { const m = Math.abs(n.y - mid(staff)); return allStaves.every(o => Math.abs(n.y - mid(o)) >= m); });
  }
  function detectBarlines(bin, W, staff, heads) {
    const sp = staff.sp, top = Math.round(staff.lines[0]), bot = Math.round(staff.lines[4]);
    const xs = [];
    for (let x = 0; x < W; x++) { let s = 0, n = 0; for (let y = top - 1; y <= bot + 1; y++) { s += bin[y * W + x]; n++; } if (s / n > 0.97) xs.push(x); }
    const bars = [];
    for (let i = 0; i < xs.length;) {
      let j = i; while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
      const w = xs[j] - xs[i] + 1, xc = (xs[i] + xs[j]) / 2; i = j + 1;
      if (w > 1.2 * sp) continue;
      if (xc < staff.x0 + sp) continue;
      if (heads.some(h => Math.abs(h.x - xc) < 1.1 * sp)) continue;
      if (bars.length && xc - bars[bars.length - 1] < 0.8 * sp) { bars[bars.length - 1] = xc; continue; }
      bars.push(xc);
    }
    return bars;
  }

  // ---------- accidentals & key ----------
  function components(nost, removed, W, H, x0, y0, x1, y1, thick, sp, ledgerRows) {
    x0 = Math.max(Math.floor(x0), 0); y0 = Math.max(Math.floor(y0), 0); x1 = Math.min(Math.floor(x1), W); y1 = Math.min(Math.floor(y1), H);
    const w = x1 - x0, h = y1 - y0; if (w <= 0 || h <= 0) return [];
    const sub = new Uint8Array(w * h), ledg = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sub[y * w + x] = nost[(y + y0) * W + x + x0];
    if (thick && sp) {
      // erase ledger lines (thin, long horizontals) so they don't glue onto accidentals
      const vr = new Uint8Array(w * h);
      for (let x = 0; x < w; x++) for (let y = 0; y < h;) {
        if (!sub[y * w + x]) { y++; continue; }
        let e = y; while (e < h && sub[e * w + x]) e++;
        if (e - y <= Math.ceil(thick) + 1) for (let k = y; k < e; k++) vr[k * w + x] = 1;
        y = e;
      }
      const onLedger = y => (ledgerRows || []).some(ly => Math.abs(y + y0 - ly) <= thick);
      for (let y = 0; y < h; y++) {
        const lr = onLedger(y);
        for (let x = 0; x < w;) {
          if (!vr[y * w + x]) { x++; continue; }
          let e = x; while (e < w && vr[y * w + e]) e++;
          if (lr || e - x >= 1.0 * sp) for (let k = x; k < e; k++) { sub[y * w + k] = 0; ledg[y * w + k] = 1; }
          x = e;
        }
      }
    }
    const { lab, box, count } = label(sub, w, h, 1, 8), out = [];
    // re-join pieces of one symbol that staff-line removal cut apart (e.g. a flat's
    // bowl from its stem): touching boxes whose union is still one symbol wide
    const grp = []; for (let k = 0; k <= count; k++) grp.push(k);
    const fg = k => { while (grp[k] !== k) k = grp[k] = grp[grp[k]]; return k; };
    const gb = box.map(b => ({ ...b }));
    if (thick && sp) {
      let changed = true;
      while (changed) {
        changed = false;
        for (let i = 1; i <= count; i++) for (let j = i + 1; j <= count; j++) {
          const A = fg(i), B = fg(j); if (A === B) continue;
          const a = gb[A], c = gb[B];
          const gx = Math.max(a.x0, c.x0) - Math.min(a.x1, c.x1), gy = Math.max(a.y0, c.y0) - Math.min(a.y1, c.y1);
          const uw = Math.max(a.x1, c.x1) - Math.min(a.x0, c.x0) + 1, uh = Math.max(a.y1, c.y1) - Math.min(a.y0, c.y0) + 1;
          if (gx <= 1 && gy <= Math.ceil(thick) + 2 && uw <= 1.15 * sp && uh <= 3.6 * sp && Math.min(a.area, c.area) > 0) {
            grp[B] = A; a.x0 = Math.min(a.x0, c.x0); a.x1 = Math.max(a.x1, c.x1); a.y0 = Math.min(a.y0, c.y0); a.y1 = Math.max(a.y1, c.y1); a.area += c.area; changed = true;
          }
        }
      }
    }
    for (let k = 1; k <= count; k++) {
      if (fg(k) !== k) continue;
      const b = gb[k], cw = b.x1 - b.x0 + 1, ch = b.y1 - b.y0 + 1, mask = new Uint8Array(cw * ch), lines = new Uint8Array(cw * ch);
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
        const l = lab[(y + b.y0) * w + x + b.x0];
        mask[y * cw + x] = l && fg(l) === k ? 1 : 0;
        lines[y * cw + x] = removed[(y + b.y0 + y0) * W + x + b.x0 + x0] | ledg[(y + b.y0) * w + x + b.x0];
      }
      out.push({ x0: x0 + b.x0, x1: x0 + b.x1 + 1, y0: y0 + b.y0, y1: y0 + b.y1 + 1, w: cw, h: ch, mask, lines });
    }
    return out;
  }
  function classifyAccidental(c, sp) {
    const w = c.w / sp, h = c.h / sp, m = c.mask;
    let fill = 0; for (const v of m) fill += v; fill /= m.length;
    if (w >= 0.5 && w <= 0.9 && h >= 0.5 && h <= 0.9 && fill > 0.3 && fill < 0.7) return ['x', (c.y0 + c.y1) / 2];
    if (h < 1.6 || h > 3.6 || w < 0.3 || w > 1.8) return null;
    const mm = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) mm[i] = m[i] | c.lines[i];
    const cl = close3(mm, c.w, c.h), { lab, box, count } = label(cl, c.w, c.h, 0, 4), holes = [];
    for (let k = 1; k <= count; k++) {
      const b = box[k]; if (b.border || b.area < 0.02 * sp * sp) continue;
      let sy = 0, sx = 0, n = 0;
      for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) if (lab[y * c.w + x] === k) { sy += y; sx += x; n++; }
      holes.push([c.y0 + sy / n, c.x0 + sx / n]);
    }
    if (!holes.length) return null;
    const strokes = [];
    for (let j = 0; j < c.w; j++) {
      let best = 0, cur = 0, s0 = 0, bs = [0, 0];
      for (let i = 0; i < c.h; i++) {
        if (m[i * c.w + j]) { if (!cur) s0 = i; cur++; if (cur > best) { best = cur; bs = [s0, i]; } } else cur = 0;
      }
      if (best >= 1.2 * sp) {
        const last = strokes[strokes.length - 1];
        if (last && j - last.j1 <= 1) { last.j1 = j; last.top = Math.min(last.top, bs[0]); last.bot = Math.max(last.bot, bs[1]); }
        else strokes.push({ j0: j, j1: j, top: bs[0], bot: bs[1] });
      }
    }
    const top = c.y0, bot = c.y1, mean = a => a.reduce((p, q) => p + q, 0) / a.length;
    const low = holes.filter(([hy]) => hy > top + 0.55 * (bot - top)).map(([hy]) => hy);
    if (strokes.length === 1 && low.length && w <= 1.0) return ['b', mean(low)];
    if (strokes.length === 2) {
      const lowx = holes.filter(([hy]) => hy > top + 0.55 * (bot - top)).map(([, hx]) => hx);
      if (low.length >= 2 && w > 1.3 && Math.max(...lowx) - Math.min(...lowx) > 0.45 * sp) return ['bb', mean(low)];
      const mid = holes.filter(([hy]) => Math.abs(hy - (top + bot) / 2) < 0.6 * sp).map(([hy]) => hy);
      if (!mid.length) return null;
      const [a, b] = strokes, dtop = (b.top - a.top) / sp, dbot = (b.bot - a.bot) / sp;
      if (dtop > 0.55 && dbot > 0.55 && w < 0.9) return ['n', mean(mid)];
      return ['#', mean(mid)];
    }
    return null;
  }
  function ledgerRowsOf(st) {
    const r = [];
    for (let p = 10; p <= 20; p += 2) r.push(st.lines[4] - p * st.sp / 2);
    for (let p = -2; p >= -12; p -= 2) r.push(st.lines[4] - p * st.sp / 2);
    return r;
  }
  function findAccidental(nost, removed, W, H, staff, head, used) {
    const sp = staff.sp, x = head.x, y = head.y;
    let best = null;
    for (const c of components(nost, removed, W, H, x - 4.6 * sp, y - 2.2 * sp, x + 1.2 * sp, y + 2.2 * sp, staff.thick, sp, ledgerRowsOf(staff))) {
      if (c.x1 > x - 0.45 * sp) continue;
      const r = classifyAccidental(c, sp); if (!r) continue;
      if (Math.abs(r[1] - y) > 0.3 * sp) continue;
      if (!best || c.x1 > best.c.x1) best = { kind: r[0], c, key: c.x0 + ',' + c.y0 };
    }
    if (best && !used.has(best.key)) { used.add(best.key); return best.kind; }
    return null;
  }
  function detectKey(nost, removed, W, H, staff) {
    const sp = staff.sp, top = staff.lines[0], bot = staff.lines[4];
    const comps = components(nost, removed, W, H, staff.x0 + 2.3 * sp, top - 2 * sp, staff.x0 + 12 * sp, bot + 1.5 * sp, staff.thick, sp)
      .filter(c => c.h >= 1.2 * sp && c.x0 >= staff.x0 + 2.9 * sp).sort((a, b) => a.x0 - b.x0);
    const kinds = []; let lastX = null;
    for (const c of comps) {
      const r = classifyAccidental(c, sp);
      if (lastX !== null && c.x0 - lastX > 1.4 * sp) break;
      if (!r || (r[0] !== '#' && r[0] !== 'b')) break;
      if (kinds.length && r[0] !== kinds[0]) break;
      kinds.push(r[0]); lastX = c.x1;
    }
    return kinds.length ? Math.min(kinds.length, 7) + kinds[0] : '';
  }

  // treble clef reaches well above and below the staff; bass clef sits in its upper part
  function detectClef(nost, removed, W, H, st) {
    const sp = st.sp, top = st.lines[0], bot = st.lines[4];
    const comps = components(nost, removed, W, H, st.x0, top - 4 * sp, st.x0 + 3.6 * sp, bot + 4 * sp)
      .filter(c => c.w >= 0.8 * sp && c.x0 < st.x0 + 2 * sp && c.h >= 1.8 * sp && c.h <= 8.5 * sp);
    if (!comps.length) return null;
    const c = comps.sort((a, b) => b.h - a.h)[0];
    if (c.h >= 5 * sp && c.y0 < top - 0.8 * sp && c.y1 > bot + 0.5 * sp) return 'treble';
    if (c.h <= 4.3 * sp && c.y0 >= top - 0.8 * sp && c.y1 <= bot - 0.3 * sp) return 'bass';
    return null;
  }

  // ---------- naming ----------
  function parseKey(k) {
    k = (k || '').trim(); if (!k || k === '0') return {};
    const n = parseInt(k, 10), t = k[k.length - 1], out = {};
    const order = t === '#' ? SHARP_ORDER : FLAT_ORDER;
    for (let i = 0; i < n; i++) out[order[i]] = t;
    return out;
  }
  function nameNotes(page) {
    for (const st of page.staves) {
      const notes = page.notes.filter(n => n.staff === st.id).sort((a, b) => a.x - b.x || b.pos - a.pos);
      const measAcc = {}, lastEff = {}, key = parseKey(st.key);
      for (const n of notes) {
        const step = CLEF_BOTTOM[st.clef || 'bass'] + n.pos;
        const letter = LETTERS[((step % 7) + 7) % 7], octave = Math.floor(step / 7);
        const m = st.barlines.filter(b => b < n.x).length;
        let eff;
        if (n.acc) { measAcc[m + ':' + step] = n.acc; eff = n.acc; }
        else if ((m + ':' + step) in measAcc) eff = measAcc[m + ':' + step];
        else if (n.tied && step in lastEff) eff = lastEff[step];
        else eff = key[letter] || '';
        lastEff[step] = eff;
        n.auto = letter + (ACC_TEXT[eff] || '') + octave;
        n.name = n.override || n.auto;
        n.measure = m + 1;
      }
    }
  }
  function chordGroups(notes, sp) {
    notes = [...notes].sort((a, b) => a.x - b.x);
    const groups = [];
    for (const n of notes) {
      let placed = false;
      for (const g of groups.slice(-3)) {
        const gx = g.reduce((s, m) => s + m.x, 0) / g.length;
        if (Math.abs(n.x - gx) <= 1.45 * sp && g.every(m => Math.abs(m.pos - n.pos) >= 1)) { g.push(n); placed = true; break; }
      }
      if (!placed) groups.push([n]);
    }
    groups.forEach(g => g.sort((a, b) => b.pos - a.pos));
    return groups;
  }

  // ---------- page analysis ----------
  function analyzePage(gray, W, H, pageNo, onStep) {
    const bin = binarize(gray);
    const staves = findStaves(bin, W, H);
    const systems = groupSystems(bin, W, staves);
    const nostaff = removeStaffLines(bin, W, H, staves);
    const removed = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) removed[i] = bin[i] && !nostaff[i] ? 1 : 0;
    const thick = staves.length ? Math.max(...staves.map(s => s.thick)) : 2;
    const page = { page: pageNo, W, H, staves: [], notes: [] };
    systems.forEach((idx, si) => idx.forEach((i, k) => {
      const st = staves[i], L = idx.length;
      const role = L >= 2 && k === L - 1 ? 'bass' : L >= 2 && k === L - 2 ? 'treble' : 'vocal';
      page.staves.push({ id: pageNo + '.' + (si + 1) + '.' + (k + 1), system: si + 1, role, lines: st.lines, sp: st.sp, thick: st.thick, x0: st.x0, x1: st.x1, label: role === 'bass', clef: role === 'bass' ? 'bass' : 'treble', key: '', barlines: [] });
    }));
    if (!page.staves.length) return { page, bin };
    onStep && onStep('Finding noteheads');
    const bridged = bridgeLines(nostaff, removed, W, H, Math.ceil(thick * 1.6 + 2));
    const sp0 = median(page.staves.map(s => s.sp));
    const filled = fillNoteHoles(nostaff, bin, W, H, sp0);
    const beams = detectBeams(filled, W, H, sp0);
    const img = new Uint8Array(filled.length); for (let i = 0; i < img.length; i++) img[i] = filled[i] && !beams[i] ? 1 : 0;
    const P = rowPrefix(img, W, H);
    for (const st of page.staves) {
      st.keyDetected = detectKey(bridged, removed, W, H, st);
      st.clef = detectClef(nostaff, removed, W, H, st) || st.clef;
    }
    for (const st of page.staves) {
      const heads = detectHeads(P, img, nostaff, bin, W, H, st, page.staves);
      st.barlines = detectBarlines(bin, W, st, heads);
      st.key = st.keyDetected;
      const used = new Set();
      heads.sort((a, b) => a.x - b.x || b.pos - a.pos).forEach((hd, j) => {
        hd.id = st.id + '.' + (j + 1); hd.staff = st.id;
        hd.acc = findAccidental(bridged, removed, W, H, st, hd, used);
        page.notes.push(hd);
      });
    }
    nameNotes(page);
    return { page, bin };
  }

  // ---------- label placement ----------
  function integral(b, W, H) {
    const I = new Int32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) { let s = 0; for (let x = 0; x < W; x++) { s += b[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + s; } }
    return I;
  }
  function boxSum(I, W, x0, y0, x1, y1) { const w = W + 1; return I[y1 * w + x1] - I[y0 * w + x1] - I[y1 * w + x0] + I[y0 * w + x0]; }

  function placeLabels(page, bin, measure, dpi, opt) {
    const W = page.W, H = page.H, placed = [], warnings = [];
    const minPt = opt.minPt || 7, maxPt = opt.maxPt || 11, scale = opt.scale || 1.4;
    const bass = page.staves.filter(s => s.label); if (!bass.length) return { placed, warnings };
    const margin = Math.max(1, Math.round(0.12 * median(bass.map(s => s.sp))));
    const inkI = integral(dilate(bin, W, H, margin, margin), W, H), rawI = integral(bin, W, H);
    const occ = [];
    const occHit = (x0, y0, x1, y1) => { let a = 0; for (const r of occ) { const ix = Math.min(x1, r[2]) - Math.max(x0, r[0]), iy = Math.min(y1, r[3]) - Math.max(y0, r[1]); if (ix > 0 && iy > 0) a += ix * iy; } return a; };
    for (const st of bass) {
      const sp = st.sp, notes = page.notes.filter(n => n.staff === st.id);
      const above = page.staves.filter(s => s.lines[4] < st.lines[0]);
      // labels stay close to their own staff: never past the staff above, and
      // never more than ~6.5 spaces over this staff's top line (unless the note itself is higher)
      const prevLimit = above.length ? Math.max(...above.map(s => s.lines[4])) + 0.4 * sp : 0, capStaff = st.lines[0] - 6.5 * sp;
      const pt = Math.min(Math.max(sp * 72 / dpi * scale, minPt), maxPt);
      const groups = chordGroups(notes, sp).sort((a, b) => b.length - a.length || a[0].x - b[0].x);
      for (const g of groups) {
        const texts = g.map(n => { const t = opt.fmt ? opt.fmt(n.name) : n.name; return n.tied ? '(' + t + ')' : t; });
        const cx = g.reduce((s, n) => s + n.x, 0) / g.length, noteTop = Math.min(...g.map(n => n.y)) - 0.55 * sp;
        const upper = Math.max(prevLimit, Math.min(capStaff, noteTop - 4 * sp));
        const geom = size => { const px = size * dpi / 72, tw = Math.max(...texts.map(t => measure(t, px))), lh = px * 1.02, pad = g.length > 1 ? px * 0.16 : px * 0.05; return { size, px, lh, pad, bw: tw + 2 * pad, bh: lh * g.length + 2 * pad }; };
        const dxs = [0, -0.25, 0.25, -0.5, 0.5, -0.8, 0.8, -1.1, 1.1];
        let best = null;
        // closest row first (labels must read as belonging to their note); at each
        // row try full size, then a little smaller, before moving further up
        const sizes = [...new Set([pt, Math.max(pt * 0.88, minPt), minPt])].sort((a, b) => b - a);
        const Gs = sizes.map(geom), row = sp * 0.45, base = st.lines[0] - 0.35 * sp;
        let yb = base - Math.max(0, Math.ceil((base - noteTop) / row)) * row;
        // pass 1: full size within a few rows of the note; pass 2: closest row, any size
        const yb0 = yb, nearLimit = noteTop - 3 * sp;
        while (!best && yb - Gs[0].bh > Math.max(upper, nearLimit - Gs[0].bh)) {
          const G = Gs[0];
          for (const dx of dxs) {
            const bx0 = cx + dx * sp - G.bw / 2, by0 = yb - G.bh;
            const x0 = Math.floor(bx0), y0 = Math.floor(by0), x1 = Math.floor(bx0 + G.bw) + 1, y1 = Math.floor(yb) + 1;
            if (x0 < 0 || x1 >= W || y0 < 0 || by0 <= upper) continue;
            if (!boxSum(inkI, W, x0, y0, x1, y1) && !occHit(x0, y0, x1, y1)) { best = { G, box: [bx0, by0, G.bw, G.bh] }; break; }
          }
          yb -= row;
        }
        yb = yb0;
        while (!best && yb - Gs[Gs.length - 1].bh > upper) {
          for (const G of Gs) {
            if (yb - G.bh <= upper) continue;
            for (const dx of dxs) {
              const bx0 = cx + dx * sp - G.bw / 2, by0 = yb - G.bh;
              const x0 = Math.floor(bx0), y0 = Math.floor(by0), x1 = Math.floor(bx0 + G.bw) + 1, y1 = Math.floor(yb) + 1;
              if (x0 < 0 || x1 >= W || y0 < 0) continue;
              if (!boxSum(inkI, W, x0, y0, x1, y1) && !occHit(x0, y0, x1, y1)) { best = { G, box: [bx0, by0, G.bw, G.bh] }; break; }
            }
            if (best) break;
          }
          yb -= row;
        }
        if (!best) {
          const G = geom(minPt), step = Math.max(1, sp * 0.15); let cand = null, yb = noteTop;
          while (yb - G.bh > upper - 0.5 * sp) {
            for (const dx of dxs) {
              const bx0 = cx + dx * sp - G.bw / 2, by0 = yb - G.bh;
              const x0 = Math.floor(bx0), y0 = Math.floor(by0), x1 = Math.floor(bx0 + G.bw) + 1, y1 = Math.floor(yb) + 1;
              if (x0 < 0 || x1 >= W || y0 < 0) continue;
              const cost = boxSum(rawI, W, x0, y0, x1, y1) + 50 * occHit(x0, y0, x1, y1) + Math.abs(dx) * 5 + (noteTop - yb) / sp;
              if (!cand || cost < cand[0]) cand = [cost, [bx0, by0, G.bw, G.bh]];
            }
            yb -= step;
          }
          best = { G, box: cand ? cand[1] : [cx - G.bw / 2, noteTop - G.bh, G.bw, G.bh], crowded: true };
          warnings.push({ staff: st.id, ids: g.map(n => n.id), x: cx, y: noteTop });
        }
        const [bx0, by0, bw, bh] = best.box;
        occ.push([bx0 - margin, by0 - margin, bx0 + bw + margin, by0 + bh + margin]);
        placed.push({ box: best.box, texts, size: best.G.size, px: best.G.px, lh: best.G.lh, pad: best.G.pad, chord: g.length > 1, cx: bx0 + bw / 2, crowded: !!best.crowded, ids: g.map(n => n.id) });
      }
    }
    return { placed, warnings };
  }

  global.BassEngine = { detectBeams, findStaves, binarize, analyzePage, nameNotes, chordGroups, placeLabels, parseKey, CLEF_BOTTOM, LETTERS };
})(window);
