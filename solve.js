// Fast drop-in replacement for makefun-diff 1.0.0: the same patch, faster.
//
// The rule, in brief: a text is cut after every "\n" (the only separator; a
// "\r" is part of its line) and a last line with no "\n" is a line too. The
// common prefix of lines is kept, then the common suffix of the lines left.
// Between them, Myers's greedy search from the first lines keeps on each
// diagonal the path reaching furthest into the old text; when a deletion and
// an insertion reach the same point, the deletion's path wins (jsdiff takes
// the insertion's); no edge diagonal is pruned; every run of equal lines is
// followed as far as it goes; the first path to reach both ends is the
// script. The patch is a header line, then hunks with 3 context lines and
// runs at most 6 kept lines apart sharing a hunk; deletions before
// insertions; a line with no trailing newline is written with one and
// followed by a "%" line; identical texts are the header alone.
//
// Speed comes from a faster implementation of that same algorithm, never a
// different one: lines are never materialised as strings (offset ranges into
// the two input texts plus one 32-bit hash each), the trim and the search
// compare integers, the search keeps its furthest-point table in one flat
// Int32Array with no per-step allocation, and the script is rebuilt by
// walking that table backwards. A hash match is always confirmed by an
// exact character comparison, so the output cannot differ from the
// reference on any input.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DEL = 1;
const INS = 2;

// One flat furthest-point table, reused across cases. Scratch only: no
// result is ever carried from one case to the next, and every entry the
// search reads was written by the same case's forward pass.
let V = new Int32Array(0);
let vCapD = -1;

function vBase(d) {
  return (d * (d + 1)) / 2;
}

function ensureV(d) {
  if (d <= vCapD) return;
  let nd = vCapD < 0 ? 1024 : vCapD * 2;
  while (nd < d) nd *= 2;
  const next = new Int32Array(((nd + 1) * (nd + 2)) / 2);
  next.set(V);
  V = next;
  vCapD = nd;
}

/** FNV-1a over a character range, one 32-bit hash per line. */
function hashRange(text, s, e) {
  let h = 0x811c9dc5;
  for (let i = s; i < e; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h | 0;
}

/** A text's lines as offset ranges, each with its hash. */
function splitLines(text) {
  const starts = [];
  const ends = [];
  let pos = 0;
  const len = text.length;
  while (pos < len) {
    const nl = text.indexOf('\n', pos);
    if (nl < 0) {
      starts.push(pos);
      ends.push(len);
      pos = len;
    } else {
      starts.push(pos);
      ends.push(nl + 1);
      pos = nl + 1;
    }
  }
  const n = starts.length;
  const hashes = new Int32Array(n);
  for (let i = 0; i < n; i++) hashes[i] = hashRange(text, starts[i], ends[i]);
  return { starts: new Int32Array(starts), ends: new Int32Array(ends), hashes, count: n };
}

/**
 * The edit script of the middle region (already prefix/suffix-trimmed) as
 * runs of { kind, count }, kinds KEEP/DEL/INS. Myers's greedy search with
 * the deletion tie-break, run on integer line hashes.
 */
function myersRuns(aHash, aStart, aEnd, aText, bHash, bStart, bEnd, bText, n, m) {
  if (n === 0) return m === 0 ? [] : [{ kind: INS, count: m }];
  if (m === 0) return [{ kind: DEL, count: n }];

  const eq = (x, y) => {
    if (aHash[x] !== bHash[y]) return false;
    return verifyEq(x, y);
  };

  // Exact character check, run only when the hashes already match.
  const verifyEq = (x, y) => {
    const s1 = aStart[x];
    const e1 = aEnd[x];
    const s2 = bStart[y];
    const e2 = bEnd[y];
    if (e1 - s1 !== e2 - s2) return false;
    for (let i = s1, j = s2; i < e1; i++, j++) {
      if (aText.charCodeAt(i) !== bText.charCodeAt(j)) return false;
    }
    return true;
  };

  // Forward: V[d][k] is the furthest old-lines-consumed count on diagonal
  // k after d edits, or -1 when no path reaches that diagonal.
  let D = -1;
  let x = 0;
  let y = 0;
  while (x < n && y < m && aHash[x] === bHash[y] && verifyEq(x, y)) {
    x++;
    y++;
  }
  ensureV(0);
  V[0] = x;
  if (x === n && y === m) D = 0;
  for (let d = 1; D < 0; d++) {
    ensureV(d);
    const Vt = V;
    const base = vBase(d);
    const prevBase = vBase(d - 1);
    // j is (k + d) / 2, rising by 1 per k step of 2, so no division is
    // needed to index the table: V[d-1][k-1] sits at prevBase + j - 1,
    // V[d-1][k+1] at prevBase + j, V[d][k] at base + j.
    let j = 0;
    for (let k = -d; k <= d; k += 2, j++) {
      let delX = -1;
      let insX = -1;
      if (k > -d) {
        const v = Vt[prevBase + j - 1];
        if (v >= 0 && v < n) delX = v + 1;
      }
      if (k < d) {
        const v = Vt[prevBase + j];
        if (v >= 0 && v - k <= m) insX = v;
      }
      if (delX < 0 && insX < 0) {
        Vt[base + j] = -1;
        continue;
      }
      x = delX >= insX ? delX : insX;
      y = x - k;
      while (x < n && y < m && aHash[x] === bHash[y] && verifyEq(x, y)) {
        x++;
        y++;
      }
      Vt[base + j] = x;
      if (x === n && y === m) {
        D = d;
        break;
      }
    }
  }

  // Backwards: from (n, m) at D, undo one edit and its snake per step.
  const segs = [];
  x = n;
  y = m;
  for (let d = D; d >= 1; d--) {
    const k = x - y;
    const prevBase = vBase(d - 1);
    let delX = -1;
    let insX = -1;
    if (k > -d) {
      const v = V[prevBase + (k + d - 2) / 2];
      if (v >= 0 && v < n) delX = v + 1;
    }
    if (k < d) {
      const v = V[prevBase + (k + d) / 2];
      if (v >= 0 && v - k <= m) insX = v;
    }
    if (delX < 0 && insX < 0) throw new Error('makefun-diff: backtrack lost the path');
    let xs;
    let isDel;
    if (delX >= insX) {
      xs = delX;
      isDel = true;
    } else {
      xs = insX;
      isDel = false;
    }
    const snake = x - xs;
    if (snake > 0) segs.push({ kind: KEEP, count: snake });
    if (isDel) {
      segs.push({ kind: DEL, count: 1 });
      x = xs - 1;
      y = xs - k;
    } else {
      segs.push({ kind: INS, count: 1 });
      x = xs;
      y = xs - k - 1;
    }
  }
  if (x > 0) segs.push({ kind: KEEP, count: x });
  segs.reverse();
  const runs = [];
  for (const s of segs) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === s.kind) last.count += s.count;
    else runs.push({ kind: s.kind, count: s.count });
  }
  return runs;
}

/** make.fun's own patch of input.old into input.new, as one string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const aText = input.old;
  const bText = input.new;
  const A = splitLines(aText);
  const B = splitLines(bText);
  const n = A.count;
  const m = B.count;

  // Identical texts: the header alone.
  if (aText === bText) {
    return `${FORMAT} old=${n} new=${m} hunks=0 deleted=0 inserted=0\n`;
  }

  const eqFull = (i, j) => {
    if (A.hashes[i] !== B.hashes[j]) return false;
    const s1 = A.starts[i];
    const e1 = A.ends[i];
    const s2 = B.starts[j];
    const e2 = B.ends[j];
    if (e1 - s1 !== e2 - s2) return false;
    for (let a = s1, b = s2; a < e1; a++, b++) {
      if (aText.charCodeAt(a) !== bText.charCodeAt(b)) return false;
    }
    return true;
  };

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && eqFull(prefix, prefix)) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && eqFull(n - 1 - suffix, m - 1 - suffix)) suffix++;

  const nMid = n - prefix - suffix;
  const mMid = m - prefix - suffix;
  const midRuns = myersRuns(
    A.hashes.subarray(prefix, prefix + nMid),
    A.starts.subarray(prefix, prefix + nMid),
    A.ends.subarray(prefix, prefix + nMid),
    aText,
    B.hashes.subarray(prefix, prefix + mMid),
    B.starts.subarray(prefix, prefix + mMid),
    B.ends.subarray(prefix, prefix + mMid),
    bText,
    nMid,
    mMid,
  );
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...midRuns);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between
  // two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DEL) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // A line as the patch writes it: its op, the line, a newline, and "%"
  // on a line of its own when the line had no newline.
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const pushLine = (op, text, s, e) => {
    if (e > s && text.charCodeAt(e - 1) === 10) out.push(op + text.slice(s, e));
    else out.push(op + text.slice(s, e) + '\n%\n');
  };
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) pushLine('=', aText, A.starts[at], A.ends[at]);
      for (let i = 0; i < c.dels; i++) pushLine('-', aText, A.starts[c.o + i], A.ends[c.o + i]);
      for (let i = 0; i < c.ins; i++) pushLine('+', bText, B.starts[c.p + i], B.ends[c.p + i]);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine('=', aText, A.starts[at], A.ends[at]);
  }
  return out.join('');
}
