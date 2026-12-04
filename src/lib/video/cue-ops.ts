import { graphemes } from '../overlay/layout';
import { splitWords, wordWeight } from '../overlay/words';
import { isFastText, isUnspaced } from './segmentation';
import { CUE_LIMITS, type Cue, type CueFlags } from './types';
import type { VideoStyle } from './style';

/**
 * Lô thao tác sửa cue (spec 006, contracts/subtitle-pipeline.md §3; FR-023, FR-024). Hàm thuần, dùng chung trình duyệt và máy chủ.
 * Danh sách cue luôn sắp theo mốc bắt đầu.
 */

/** `timing` và `flags` chỉ cần khi hoàn tác; vắng thì suy ra từ thay đổi. */
export type CuePatch = Partial<Pick<Cue, 'startMs' | 'endMs' | 'sourceText' | 'targetText' | 'timing' | 'flags'>>;
export type CueOp = { type: 'update'; id: string; patch: CuePatch } | { type: 'insert'; cue: Cue } | { type: 'delete'; id: string };
export type CueBatch = { baseRevision: number; ops: CueOp[] };

export const MAX_CUE_OPS = 20_000;
/** Thời lượng của cue thêm mới khi khoảng trống đủ chỗ. */
const NEW_CUE_MS = 2000;

export type CueViolationReason = 'missing' | 'duplicate' | 'range' | 'too_short' | 'past_end' | 'overlap' | 'text' | 'too_many';
export type CueViolation = { id: string; reason: CueViolationReason };

export type ApplyResult =
  | {
      ok: true;
      cues: Cue[];
      /** Áp dụng lô này lên kết quả sẽ trở lại danh sách ban đầu. */
      inverse: CueOp[];
      /** cue mới hoặc đã đổi, ở trạng thái cuối */
      changed: Cue[];
      /** id có trong danh sách ban đầu và không còn nữa */
      removed: string[];
    }
  | { ok: false; violation: CueViolation };

const MIN = CUE_LIMITS.minDurationMs;

export const trackOf = (c: Pick<Cue, 'flags'>): number => c.flags.track ?? 0;

const sameFlags = (a: CueFlags, b: CueFlags) =>
  !!a.untranslated === !!b.untranslated &&
  !!a.fast === !!b.fast &&
  !!a.review === !!b.review &&
  (a.track ?? 0) === (b.track ?? 0) &&
  JSON.stringify(a.style ?? null) === JSON.stringify(b.style ?? null);

/** Cờ sau khi người dùng đổi chữ hoặc mốc: đã có câu dịch thì hết "chưa dịch"; tốc độ đọc tính lại; giữ nguyên kiểu chữ riêng & lớp track nếu có. */
function flagsAfterEdit(prev: Cue, next: Cue): CueFlags {
  const retranslated = next.targetText !== prev.targetText;
  const flags: CueFlags = {};
  if (prev.flags.untranslated && !(retranslated && next.targetText.trim())) flags.untranslated = true;
  if (prev.flags.review && !retranslated) flags.review = true;
  if (isFastText(next.targetText, next.endMs - next.startMs)) flags.fast = true;
  if (prev.flags.style) flags.style = prev.flags.style;
  if (prev.flags.track) flags.track = prev.flags.track;
  return flags;
}

function patched(prev: Cue, patch: CuePatch): Cue {
  const next: Cue = {
    ...prev,
    startMs: patch.startMs ?? prev.startMs,
    endMs: patch.endMs ?? prev.endMs,
    sourceText: patch.sourceText?.normalize('NFC') ?? prev.sourceText,
    targetText: patch.targetText?.normalize('NFC') ?? prev.targetText,
  };
  const moved = next.startMs !== prev.startMs || next.endMs !== prev.endMs;
  const retext = next.sourceText !== prev.sourceText || next.targetText !== prev.targetText;
  next.timing = patch.timing ?? (moved ? 'manual' : prev.timing);
  next.flags = patch.flags ?? (moved || retext ? flagsAfterEdit(prev, next) : prev.flags);
  const unchanged = !moved && !retext && next.timing === prev.timing && sameFlags(next.flags, prev.flags);
  return unchanged ? prev : next;
}

/** Thao tác trả một cue về giá trị cũ; luôn kèm kiểu mốc và cờ để không bị suy ra lại. */
function revert(prev: Cue, next: Cue): CueOp {
  const patch: CuePatch = { timing: prev.timing, flags: prev.flags };
  if (next.startMs !== prev.startMs) patch.startMs = prev.startMs;
  if (next.endMs !== prev.endMs) patch.endMs = prev.endMs;
  if (next.sourceText !== prev.sourceText) patch.sourceText = prev.sourceText;
  if (next.targetText !== prev.targetText) patch.targetText = prev.targetText;
  return { type: 'update', id: prev.id, patch };
}

const badText = (s: string) => s.includes('\u0000') || (s.length > CUE_LIMITS.maxTextChars && [...s].length > CUE_LIMITS.maxTextChars);

function invalid(c: Cue, durationMs: number): CueViolationReason | null {
  if (!Number.isInteger(c.startMs) || !Number.isInteger(c.endMs) || c.startMs < 0) return 'range';
  if (c.endMs - c.startMs < MIN) return 'too_short';
  if (c.endMs > durationMs) return 'past_end';
  return badText(c.sourceText) || badText(c.targetText) ? 'text' : null;
}

export const byStart = (a: Cue, b: Cue): number => a.startMs - b.startMs || a.endMs - b.endMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Áp dụng cả lô hoặc không gì cả. Chỉ trạng thái cuối được kiểm, và chỉ với cue bị đụng tới (một cue cũ sai sẵn không chặn việc sửa
 * cue khác).
 */
export function applyOps(cues: readonly Cue[], ops: readonly CueOp[], durationMs: number): ApplyResult {
  const map = new Map(cues.map((c) => [c.id, c]));
  const originals = new Set(map.keys());
  const touched = new Set<string>();
  const inverse: CueOp[] = [];
  const fail = (id: string, reason: CueViolationReason): ApplyResult => ({ ok: false, violation: { id, reason } });

  for (const op of ops) {
    if (op.type === 'insert') {
      if (map.has(op.cue.id)) return fail(op.cue.id, 'duplicate');
      const cue = { ...op.cue, sourceText: op.cue.sourceText.normalize('NFC'), targetText: op.cue.targetText.normalize('NFC') };
      map.set(cue.id, cue);
      touched.add(cue.id);
      inverse.push({ type: 'delete', id: cue.id });
      continue;
    }
    const prev = map.get(op.id);
    if (!prev) return fail(op.id, 'missing');
    if (op.type === 'delete') {
      map.delete(op.id);
      touched.delete(op.id);
      inverse.push({ type: 'insert', cue: prev });
      continue;
    }
    const next = patched(prev, op.patch);
    if (next === prev) continue;
    map.set(op.id, next);
    touched.add(op.id);
    inverse.push(revert(prev, next));
  }

  if (map.size > CUE_LIMITS.maxCues) return fail([...touched][0] ?? '', 'too_many');
  const list = [...map.values()].sort(byStart);
  // kiểm hợp lệ và kiểm không chồng lấn theo từng lớp (track): các lớp khác nhau được phép chồng thời gian
  const lastByTrack = new Map<number, Cue>();
  for (const c of list) {
    const mine = touched.has(c.id);
    if (mine) {
      const reason = invalid(c, durationMs);
      if (reason) return fail(c.id, reason);
    }
    const tr = trackOf(c);
    const prev = lastByTrack.get(tr);
    if (prev && prev.endMs > c.startMs && (mine || touched.has(prev.id))) return fail(mine ? c.id : prev.id, 'overlap');
    lastByTrack.set(tr, c);
  }
  return {
    ok: true,
    cues: list,
    inverse: inverse.reverse(),
    changed: list.filter((c) => touched.has(c.id)),
    removed: [...originals].filter((id) => !map.has(id)),
  };
}

// ---- Chỉnh mốc ----------------------------------------------------------------------------------

export type Edge = 'start' | 'end';

/** Tìm cue liền trước và liền sau cùng lớp (track) với `cues[index]`. */
function trackNeighbors(cues: readonly Cue[], index: number): { prev?: Cue; next?: Cue } {
  const tr = trackOf(cues[index]!);
  let prev: Cue | undefined;
  for (let i = index - 1; i >= 0; i--) {
    if (trackOf(cues[i]!) === tr) {
      prev = cues[i];
      break;
    }
  }
  let next: Cue | undefined;
  for (let i = index + 1; i < cues.length; i++) {
    if (trackOf(cues[i]!) === tr) {
      next = cues[i];
      break;
    }
  }
  return { prev, next };
}

/** Khoảng được phép của một mép: không vượt cue liền kề cùng lớp, cue vẫn dài ít nhất 100 ms, không ra ngoài video. */
export function edgeBounds(cues: readonly Cue[], index: number, edge: Edge, durationMs: number): { min: number; max: number } {
  const c = cues[index]!;
  const { prev, next } = trackNeighbors(cues, index);
  return edge === 'start' ? { min: prev?.endMs ?? 0, max: c.endMs - MIN } : { min: c.startMs + MIN, max: next?.startMs ?? durationMs };
}

/** Đặt một mép tới giá trị mong muốn, đã kẹp; `null` khi không có gì đổi. */
export function setEdgeOp(cues: readonly Cue[], id: string, edge: Edge, valueMs: number, durationMs: number): CueOp | null {
  const index = cues.findIndex((c) => c.id === id);
  if (index < 0 || !Number.isFinite(valueMs)) return null;
  const { min, max } = edgeBounds(cues, index, edge, durationMs);
  if (min > max) return null;
  const value = Math.min(max, Math.max(min, Math.round(valueMs)));
  const key = edge === 'start' ? 'startMs' : 'endMs';
  return value === cues[index]![key] ? null : { type: 'update', id, patch: { [key]: value } };
}

export function nudgeOp(cues: readonly Cue[], id: string, edge: Edge, deltaMs: number, durationMs: number): CueOp | null {
  const c = cues.find((x) => x.id === id);
  return c ? setEdgeOp(cues, id, edge, (edge === 'start' ? c.startMs : c.endMs) + deltaMs, durationMs) : null;
}

/**
 * Kéo thả một block phụ đề tới vị trí bất kỳ (kể cả vượt qua block khác hoặc đổi sang lớp khác):
 * - Nếu khoảng [desiredStartMs, desiredStartMs + len] đang trống trên `targetTrack`, đặt thẳng vào đó.
 * - Nếu chạm block khác, tự xác định vị trí chèn trước/sau block đó, dồn nhẹ các block kế cận (ripple) để mở chỗ không chồng lấn.
 * - Trả về mảng `CueOp[]` nguyên tử (hoàn tác bằng 1 lần Undo).
 */
export function relocateCueOps(cues: readonly Cue[], id: string, targetTrack: number, desiredStartMs: number, durationMs: number): CueOp[] | null {
  const cue = cues.find((c) => c.id === id);
  if (!cue || !Number.isFinite(desiredStartMs)) return null;
  const len = cue.endMs - cue.startMs;
  if (len < MIN || len > durationMs) return null;

  const tr = Math.max(0, Math.min(20, Math.round(targetTrack)));
  const clampedStart = Math.max(0, Math.min(durationMs - len, Math.round(desiredStartMs)));
  const others = cues.filter((c) => c.id !== id && trackOf(c) === tr).sort(byStart);

  const buildFlags = (): CueFlags | undefined => {
    if (trackOf(cue) === tr) return undefined;
    const next: CueFlags = { ...cue.flags };
    if (tr > 0) next.track = tr;
    else delete next.track;
    return next;
  };
  const flagsPatch = buildFlags();
  const makeSelfOp = (startMs: number, endMs: number): CueOp | null => {
    if (startMs === cue.startMs && endMs === cue.endMs && !flagsPatch) return null;
    return { type: 'update', id, patch: { startMs, endMs, ...(flagsPatch ? { flags: flagsPatch } : {}) } };
  };

  // 1. Nếu vùng đích hoàn toàn trống trên targetTrack -> đặt thẳng vào đó
  const fitsDirectly = others.every((o) => o.endMs <= clampedStart || o.startMs >= clampedStart + len);
  if (fitsDirectly) {
    const op = makeSelfOp(clampedStart, clampedStart + len);
    return op ? [op] : null;
  }

  // 2. Xác định vị trí chèn `insertIdx` (trước hay sau block bị đè dựa theo tâm của block đang kéo)
  const center = clampedStart + len / 2;
  let insertIdx = others.length;
  for (let i = 0; i < others.length; i++) {
    const o = others[i]!;
    if (center < (o.startMs + o.endMs) / 2) {
      insertIdx = i;
      break;
    }
  }

  // Xây dãy vị trí mới cho toàn bộ các block trên `targetTrack` theo đúng thứ tự: others[0..insertIdx-1], cue, others[insertIdx..]
  const seq = [
    ...others.slice(0, insertIdx).map((c) => ({ id: c.id, origStart: c.startMs, origEnd: c.endMs, start: c.startMs, end: c.endMs, isSelf: false })),
    { id: cue.id, origStart: cue.startMs, origEnd: cue.endMs, start: clampedStart, end: clampedStart + len, isSelf: true },
    ...others.slice(insertIdx).map((c) => ({ id: c.id, origStart: c.startMs, origEnd: c.endMs, start: c.startMs, end: c.endMs, isSelf: false })),
  ];

  // Thử kẹp block đang kéo vào khe giữa hai block lân cận nếu khe đủ rộng
  const leftBound = insertIdx > 0 ? seq[insertIdx - 1]!.end : 0;
  const rightBound = insertIdx + 1 < seq.length ? seq[insertIdx + 1]!.start : durationMs;
  if (rightBound - leftBound >= len) {
    const snapped = Math.min(rightBound - len, Math.max(leftBound, clampedStart));
    const op = makeSelfOp(snapped, snapped + len);
    return op ? [op] : null;
  }

  // Không đủ khe trống -> dồn nhẹ sang phải trước, nếu chạm biên cuối video thì dồn ngược sang trái
  const selfItem = seq[insertIdx]!;
  if (insertIdx > 0 && selfItem.start < seq[insertIdx - 1]!.end) {
    selfItem.start = seq[insertIdx - 1]!.end;
    selfItem.end = selfItem.start + len;
  }
  for (let i = insertIdx + 1; i < seq.length; i++) {
    const prev = seq[i - 1]!;
    const cur = seq[i]!;
    if (cur.start < prev.end) {
      const w = cur.end - cur.start;
      cur.start = prev.end;
      cur.end = cur.start + w;
    }
  }
  // Nếu phần tử cuối vượt quá `durationMs`, đẩy ngược về trái
  if (seq[seq.length - 1]!.end > durationMs) {
    const last = seq[seq.length - 1]!;
    const w = last.end - last.start;
    last.end = durationMs;
    last.start = durationMs - w;
    for (let i = seq.length - 2; i >= 0; i--) {
      const next = seq[i + 1]!;
      const cur = seq[i]!;
      if (cur.end > next.start) {
        const cw = cur.end - cur.start;
        cur.end = next.start;
        cur.start = cur.end - cw;
      }
    }
  }
  // Kiểm tra tổng thời lượng có vượt quá video không
  if (seq[0]!.start < 0 || seq[seq.length - 1]!.end > durationMs) return null;

  const ops: CueOp[] = [];
  for (const item of seq) {
    if (item.isSelf) {
      const op = makeSelfOp(item.start, item.end);
      if (op) ops.push(op);
    } else if (item.start !== item.origStart || item.end !== item.origEnd) {
      ops.push({ type: 'update', id: item.id, patch: { startMs: item.start, endMs: item.end } });
    }
  }
  return ops.length > 0 ? ops : null;
}

// ---- Gộp, tách, thêm ----------------------------------------------------------------------------

const joinText = (a: string, b: string): string => [a.trim(), b.trim()].filter(Boolean).join(' ');

/** Gộp cue với cue liền sau trên cùng lớp. */
export function mergeOps(cues: readonly Cue[], id: string): CueOp[] | null {
  const index = cues.findIndex((c) => c.id === id);
  const first = cues[index];
  if (!first) return null;
  const { next: second } = trackNeighbors(cues, index);
  if (!second) return null;
  return [
    { type: 'update', id, patch: { endMs: second.endMs, sourceText: joinText(first.sourceText, second.sourceText), targetText: joinText(first.targetText, second.targetText) } },
    { type: 'delete', id: second.id },
  ];
}

export type CueColumn = 'source' | 'target';
/** Vị trí con trỏ chữ trong một cột (đơn vị chỉ số chuỗi của ô nhập). */
export type Caret = { column: CueColumn; offset: number };

const weightOf = (text: string): number =>
  isUnspaced(text) ? graphemes(text.trim()).length : splitWords(text).reduce((n, w) => n + wordWeight(w), 0);

/** Chia chữ thành hai phần sao cho phần đầu chiếm gần đúng `ratio` trọng số, cắt ở ranh giới từ (chữ viết liền: ký tự). */
function splitByWeight(text: string, ratio: number): [string, string] {
  const unspaced = isUnspaced(text);
  const items = unspaced ? graphemes(text.trim()) : splitWords(text);
  if (items.length < 2) return [text.trim(), ''];
  const weights = items.map((x) => (unspaced ? 1 : wordWeight(x)));
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  let best = 1;
  let bestGap = Number.POSITIVE_INFINITY;
  for (let k = 1; k < items.length; k++) {
    acc += weights[k - 1]!;
    const gap = Math.abs(acc / total - ratio);
    if (gap < bestGap) {
      best = k;
      bestGap = gap;
    }
  }
  const sep = unspaced ? '' : ' ';
  return [items.slice(0, best).join(sep), items.slice(best).join(sep)];
}

/**
 * Tách một cue thành hai. Mốc tách theo trọng số chữ ở hai bên con trỏ; không có con trỏ (hoặc con trỏ ở mép chữ) thì chia giữa.
 * `null` khi cue ngắn hơn 200 ms.
 */
export function splitOps(cues: readonly Cue[], id: string, newId: string, caret?: Caret): CueOp[] | null {
  const c = cues.find((x) => x.id === id);
  if (!c || c.endMs - c.startMs < MIN * 2) return null;
  const column: CueColumn = caret?.column ?? (c.targetText.trim() ? 'target' : 'source');
  const text = column === 'target' ? c.targetText : c.sourceText;
  let first = caret ? text.slice(0, Math.max(0, caret.offset)).trim() : '';
  let second = caret ? text.slice(Math.max(0, caret.offset)).trim() : '';
  if (!first || !second) [first, second] = splitByWeight(text, 0.5);
  const total = weightOf(first) + weightOf(second);
  const ratio = total > 0 && second ? weightOf(first) / total : 0.5;
  const at = Math.min(c.endMs - MIN, Math.max(c.startMs + MIN, Math.round(c.startMs + (c.endMs - c.startMs) * ratio)));
  const [otherFirst, otherSecond] = splitByWeight(column === 'target' ? c.sourceText : c.targetText, ratio);
  const sourceTexts = column === 'target' ? [otherFirst, otherSecond] : [first, second];
  const targetTexts = column === 'target' ? [first, second] : [otherFirst, otherSecond];
  const tailFlags: CueFlags = {};
  if (c.flags.track) tailFlags.track = c.flags.track;
  if (c.flags.style) tailFlags.style = c.flags.style;
  const tail: Cue = { ...c, id: newId, startMs: at, timing: 'manual', sourceText: sourceTexts[1]!, targetText: targetTexts[1]!, flags: tailFlags };
  if (c.flags.untranslated && !tail.targetText) tail.flags.untranslated = true;
  if (isFastText(tail.targetText, tail.endMs - tail.startMs)) tail.flags.fast = true;
  return [
    { type: 'update', id, patch: { endMs: at, sourceText: sourceTexts[0]!, targetText: targetTexts[0]! } },
    { type: 'insert', cue: tail },
  ];
}

/** Thêm một cue trống vào khoảng trống ngay sau `afterId` trên cùng lớp (`null` = trước cue đầu của lớp 0); `null` khi không đủ 100 ms. */
export function insertAfterOp(cues: readonly Cue[], afterId: string | null, newId: string, durationMs: number): CueOp | null {
  const index = afterId === null ? -1 : cues.findIndex((c) => c.id === afterId);
  if (afterId !== null && index < 0) return null;
  const tr = index >= 0 ? trackOf(cues[index]!) : 0;
  const startMs = index >= 0 ? cues[index]!.endMs : 0;
  const nextSame = index >= 0 ? trackNeighbors(cues, index).next : cues.find((c) => trackOf(c) === 0);
  const endMs = Math.min(startMs + NEW_CUE_MS, nextSame?.startMs ?? durationMs, durationMs);
  if (endMs - startMs < MIN) return null;
  const flags: CueFlags = tr > 0 ? { track: tr } : {};
  return { type: 'insert', cue: { id: newId, startMs, endMs, timing: 'manual', sourceText: '', targetText: '', sourceLang: null, speaker: null, flags } };
}

/** Thêm một block phụ đề mới lên lớp `track` tại mốc `atMs` (hoặc khoảng trống gần nhất sau đó trên cùng lớp). */
export function insertOnTrackOp(cues: readonly Cue[], track: number, atMs: number, newId: string, durationMs: number, initialStyle?: VideoStyle): CueOp | null {
  const onTrack = cues.filter((c) => trackOf(c) === track).sort(byStart);
  const clamped = Math.max(0, Math.min(durationMs - MIN, Math.round(atMs)));
  // Danh sách các khoảng trống [from, to] >= MIN trên track này
  const gaps: Array<{ from: number; to: number }> = [];
  let cursor = 0;
  for (const c of onTrack) {
    if (c.startMs - cursor >= MIN) gaps.push({ from: cursor, to: c.startMs });
    cursor = Math.max(cursor, c.endMs);
  }
  if (durationMs - cursor >= MIN) gaps.push({ from: cursor, to: durationMs });
  if (gaps.length === 0) return null;

  // Ưu tiên khoảng trống chứa `clamped`, sau đó khoảng trống gần nhất phía sau, cuối cùng khoảng trống gần nhất phía trước
  const containing = gaps.find((g) => clamped >= g.from && clamped <= g.to - MIN);
  const after = gaps.find((g) => g.from >= clamped);
  const chosen = containing ?? after ?? gaps[gaps.length - 1]!;
  const startMs = containing ? clamped : chosen.from;
  const endMs = Math.min(startMs + NEW_CUE_MS, chosen.to, durationMs);
  if (endMs - startMs < MIN) return null;
  const flags: CueFlags = {};
  if (track > 0) flags.track = track;
  if (initialStyle) flags.style = initialStyle;
  return { type: 'insert', cue: { id: newId, startMs, endMs, timing: 'manual', sourceText: '', targetText: '', sourceLang: null, speaker: null, flags } };
}

/** Chỉ số cue đang hiện tại `ms` (tìm nhị phân), -1 nếu rơi vào khoảng trống. */
export function cueIndexAt(cues: readonly Pick<Cue, 'startMs' | 'endMs'>[], ms: number): number {
  let low = 0;
  let high = cues.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (cues[mid]!.startMs <= ms) low = mid + 1;
    else high = mid - 1;
  }
  return high >= 0 && ms < cues[high]!.endMs ? high : -1;
}
