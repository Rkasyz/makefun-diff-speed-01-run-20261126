// solve.js — a faster drop-in for makefun-diff 1.0.0.
//
// For an input { old, new } of two texts, run(input) returns make.fun's own
// patch of the old text into the new one, as one string: exactly what
// makefun-diff 1.0.0 returns for the same input.
//
// The rule, in short. A text is cut into lines after every "\n" (a "\r" stays
// part of its line), and a last line without a "\n" is a line too; two lines
// are equal only when they are the same code units, newline or its absence
// included. The edit script keeps the common prefix of lines, then the
// common suffix of what is left; between them Myers's greedy search runs
// from the first lines, keeping on each diagonal the path that reaches
// furthest into the old text, and when a deletion and an insertion reach the
// same point it takes the deletion's path. It never moves past either text's
// end, prunes no edge diagonal, and follows every run of lines equal in
// both as far as it goes; the first path to reach both ends is the script.
// The patch starts with "makefun-diff/1 old=N new=M hunks=H deleted=D
// inserted=I", then each hunk holds every change run with up to 3 kept lines
// before and after it, two runs at most 6 kept lines apart sharing a hunk,
// deletions listed before insertions inside a run. A line that ends its text
// with no newline is written with one and followed by a line "%". Identical
// texts give the header line alone.
//
// How this file is faster than the house baseline while returning the same
// answer on every case:
//   - Lines are numbered once per case (a Map from line content to a small
//     integer), so the whole search compares integers in typed arrays
//     instead of re-comparing strings at every step.
//   - The Myers search keeps its trace in one flat Int32Array, indexed by
//     d*d + 2 + k + d, instead of one object per diagonal per depth, and
//     walks the search back from that trace instead of carrying a linked
//     list of path components.
//   - The trace array is scratch workspace kept between calls: every slot
//     the search reads was written earlier in the same call, except slots
//     no call ever writes, which stay zero; no case's data is ever read
//     while answering another case.
//   - The patch is rendered from slices of the two input texts, so no line
//     string is built twice.

// The patch's first word, and the kept lines a hunk shows around a change.
const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

// The kinds of run in an edit script.
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

// ---------------------------------------------------------------------------
// The Myers trace workspace.
//
// The search keeps, for every depth d and diagonal k, the furthest old line
// a path of d edits reaches on k. The table is (D + 1) squared entries for
// an edit distance D, so it lives in one flat array: the entry for (d, k)
// sits at d*d + 2 + k + d, and a stored value is that furthest old position
// plus two, so that zero means no path reached the diagonal. The two cells
// before index 2 are never written; they only guard the reads at the
// diamond's edges, which land on slots no depth ever writes and so read
// zero. The array is grown, never shrunk, as deeper searches need it.
let trace = null;
let traceDepth = 0;

/** The trace array sized for searches up to `depth`, grown when it must. */
function traceFor(depth) {
  if (trace !== null && traceDepth >= depth) return trace;
  const grown = new Int32Array((depth + 1) * (depth + 1) + 4);
  if (trace !== null) grown.set(trace.subarray(0, trace.length));
  trace = grown;
  traceDepth = depth;
  return trace;
}

// ---------------------------------------------------------------------------
// Line numbering.
//
// A text's lines are cut after every "\n". The content of a line is what
// goes into the shared table, without its "\n": every line but possibly the
// last ends in one, so two such lines are equal exactly when their contents
// are. A last line with no "\n" is never equal to a line that has one, so it
// is numbered apart from the table, and two bare last lines share a number
// only when their contents are the same string. Offsets into the text let
// the patch writer slice each line out again instead of building it twice.
function indexLines(oldText, newText) {
  const table = new Map();
  let nextId = 1;
  const indexOne = (text) => {
    const parts = text.split('\n');
    const last = parts.length - 1;
    const bare = parts[last] !== '';
    const count = bare ? parts.length : last;
    const ids = new Int32Array(count);
    const starts = new Int32Array(count + 1);
    let at = 0;
    for (let i = 0; i < count; i += 1) {
      const isBare = bare && i === last;
      if (!isBare) {
        let id = table.get(parts[i]);
        if (id === undefined) {
          id = nextId;
          nextId += 1;
          table.set(parts[i], id);
        }
        ids[i] = id;
      }
      starts[i] = at;
      at += parts[i].length + (isBare ? 0 : 1);
    }
    starts[count] = at;
    return { ids, starts, bare, lastLine: bare ? parts[last] : null, count };
  };
  const oldLines = indexOne(oldText);
  const newLines = indexOne(newText);
  if (oldLines.bare || newLines.bare) {
    if (oldLines.bare && newLines.bare && oldLines.lastLine === newLines.lastLine) {
      oldLines.ids[oldLines.count - 1] = nextId;
      newLines.ids[newLines.count - 1] = nextId;
    } else {
      if (oldLines.bare) {
        oldLines.ids[oldLines.count - 1] = nextId;
        nextId += 1;
      }
      if (newLines.bare) {
        newLines.ids[newLines.count - 1] = nextId;
        nextId += 1;
      }
    }
  }
  return { oldLines, newLines };
}

// ---------------------------------------------------------------------------
// Myers's greedy search, and the walk back to the edit script.
//
// `a` and `b` are the numbered lines of the middle slice (prefix and suffix
// already taken off), `n` and `m` their lengths. The search returns the runs
// of the script: { kind, count } in order, kind KEEP, DELETE or INSERT.
//
// Forward, the furthest point on a diagonal is either one old line past the
// furthest point on the diagonal below it (a deletion) or one new line past
// the furthest point on the diagonal above it (an insertion), whichever lies
// further into the old text, and the deletion when both reach the same
// point; a step past the end of either text is no candidate at all. From
// that point the path follows every line equal in both as far as it goes.
// The first depth whose diagonal reaches both ends ends the search.
//
// Back, the same comparison at each depth says which diagonal the winning
// path came from, and the lines between the step it took and the point it
// reached are the kept run that step's snake followed.
function editScript(a, b, n, m) {
  let table = traceFor(8192);
  let x = -1;
  let y = -1;
  while (x + 1 < n && y + 1 < m && a[x + 1] === b[y + 1]) {
    x += 1;
    y += 1;
  }
  table[2] = x + 2;
  if (x + 1 >= n && y + 1 >= m) {
    return x + 1 > 0 ? [{ kind: KEEP, count: x + 1 }] : [];
  }
  let depth = -1;
  let endDiagonal = 0;
  search: for (let d = 1; d <= n + m; d += 1) {
    if (d > traceDepth) table = traceFor(traceDepth * 2);
    const row = d * d + 2;
    const prevRow = (d - 1) * (d - 1) + 2;
    for (let k = -d, w = row, r = prevRow - 2; k <= d; k += 2, w += 2, r += 2) {
      const fromDeletion = table[r];
      const fromInsertion = table[r + 2];
      const canDelete = fromDeletion !== 0 && fromDeletion - 1 < n;
      const canInsert = fromInsertion !== 0 && fromInsertion - 2 - k < m;
      if (!canDelete && !canInsert) {
        table[w] = 0;
        continue;
      }
      const reachByDeletion = canDelete ? fromDeletion - 1 : -2;
      const reachByInsertion = canInsert ? fromInsertion - 2 : -2;
      let px = reachByDeletion >= reachByInsertion ? fromDeletion - 1 : fromInsertion - 2;
      let py = px - k;
      while (px + 1 < n && py + 1 < m && a[px + 1] === b[py + 1]) {
        px += 1;
        py += 1;
      }
      table[w] = px + 2;
      if (px + 1 >= n && py + 1 >= m) {
        depth = d;
        endDiagonal = k;
        break search;
      }
    }
  }
  const segments = [];
  let k = endDiagonal;
  for (let d = depth; d >= 1; d -= 1) {
    const prevRow = (d - 1) * (d - 1) + 2;
    const fromDeletion = table[prevRow + (k - 1) + (d - 1)];
    const fromInsertion = table[prevRow + (k + 1) + (d - 1)];
    const canDelete = fromDeletion !== 0 && fromDeletion - 1 < n;
    const canInsert = fromInsertion !== 0 && fromInsertion - 2 - k < m;
    const reachByDeletion = canDelete ? fromDeletion - 1 : -2;
    const reachByInsertion = canInsert ? fromInsertion - 2 : -2;
    let beforeEdit;
    let kind;
    if (reachByDeletion >= reachByInsertion) {
      beforeEdit = fromDeletion - 2;
      kind = DELETE;
    } else {
      beforeEdit = fromInsertion - 2;
      kind = INSERT;
    }
    const afterEdit = kind === DELETE ? beforeEdit + 1 : beforeEdit;
    const endX = table[d * d + 2 + k + d] - 2;
    const kept = endX - afterEdit;
    if (kept > 0) segments.push({ kind: KEEP, count: kept });
    segments.push({ kind, count: 1 });
    k = kind === DELETE ? k - 1 : k + 1;
  }
  const firstX = table[2] - 2;
  if (firstX + 1 > 0) segments.push({ kind: KEEP, count: firstX + 1 });
  segments.reverse();
  const runs = [];
  for (const segment of segments) {
    const lastRun = runs[runs.length - 1];
    if (lastRun !== undefined && lastRun.kind === segment.kind) lastRun.count += segment.count;
    else runs.push({ kind: segment.kind, count: segment.count });
  }
  return runs;
}

// ---------------------------------------------------------------------------
// The patch.
//
// The runs are turned into change runs (each a stretch of deletions and
// insertions between two kept lines), the change runs into hunks (runs at
// most 2 * CONTEXT kept lines apart share one), and each hunk is written
// out: a header line, then one line per line it covers.
function diffPatch(oldText, newText) {
  const { oldLines, newLines } = indexLines(oldText, newText);
  const a = oldLines.ids;
  const b = newLines.ids;
  const n = a.length;
  const m = b.length;
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix += 1;
  const midRuns = editScript(
    a.subarray(prefix, n - suffix),
    b.subarray(prefix, m - suffix),
    n - prefix - suffix,
    m - prefix - suffix,
  );
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of midRuns) runs.push(r);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  const changes = [];
  let oldAt = 0;
  let newAt = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      oldAt += r.count;
      newAt += r.count;
      continue;
    }
    let change = changes[changes.length - 1];
    if (
      change === undefined ||
      change.startOld + change.deleted !== oldAt ||
      change.startNew + change.inserted !== newAt
    ) {
      change = { startOld: oldAt, startNew: newAt, deleted: 0, inserted: 0 };
      changes.push(change);
    }
    if (r.kind === DELETE) {
      change.deleted += r.count;
      oldAt += r.count;
      deleted += r.count;
    } else {
      change.inserted += r.count;
      newAt += r.count;
      inserted += r.count;
    }
  }

  const hunks = [];
  for (const c of changes) {
    const hunk = hunks[hunks.length - 1];
    const prev = hunk === undefined ? undefined : hunk[hunk.length - 1];
    if (prev !== undefined && c.startOld - (prev.startOld + prev.deleted) <= 2 * CONTEXT) hunk.push(c);
    else hunks.push([c]);
  }

  const lineAt = (text, lines, i) => text.slice(lines.starts[i], lines.starts[i + 1]);
  // One line as the patch writes it: its op, the line, and, when the line
  // ends its text with no newline, one added newline and a line "%".
  const write = (op, text, lines, i) => {
    const line = lineAt(text, lines, i);
    if (line.endsWith('\n')) out.push(op, line);
    else out.push(op, line, '\n%\n');
  };
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const hunk of hunks) {
    const first = hunk[0];
    const last = hunk[hunk.length - 1];
    const oldStart = Math.max(0, first.startOld - CONTEXT);
    const newStart = first.startNew - (first.startOld - oldStart);
    const after = Math.min(CONTEXT, n - (last.startOld + last.deleted));
    const oldEnd = last.startOld + last.deleted + after;
    const newEnd = last.startNew + last.inserted + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of hunk) {
      for (; at < c.startOld; at += 1) write('=', oldText, oldLines, at);
      for (let i = 0; i < c.deleted; i += 1) write('-', oldText, oldLines, c.startOld + i);
      for (let i = 0; i < c.inserted; i += 1) write('+', newText, newLines, c.startNew + i);
      at = c.startOld + c.deleted;
    }
    for (; at < oldEnd; at += 1) write('=', oldText, oldLines, at);
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  return diffPatch(input.old, input.new);
}
