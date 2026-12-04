import { BACKGROUND_COLOR, isTransparent, outputSize, overlaySceneStyle, type OverlayConfig, type SceneStyle } from './config';
import { BOUNCE_PEAK, cueEffect, DROP_Y, PLAIN, POP_PEAK, shakeAmplitude, SLIDE_Y, wordStates, type WordState } from './effects';
import { graphemes, layoutCue, SHADOW_DROP, type CueLayout, type Measure, type Segment } from './layout';
import type { AppliedCue, WordSpan } from './types';
import { wordSpans } from './words';

/**
 * Bộ vẽ khung của video overlay (overlay-engine §5) và của dịch video (spec 006, contracts/render-and-media.md §1): cùng mã cho khung
 * xem trước (canvas của trình duyệt) và tiến trình dựng hình (@napi-rs/canvas). Luôn vẽ ở KÍCH THƯỚC ĐÍCH của cảnh; không nhập DOM,
 * Node hay CSDL. Chữ chỉ đi vào fillText/strokeText (FR-046).
 */

/** Phần API Canvas 2D mà bộ vẽ dùng; cả hai môi trường đều có. */
export interface Ctx2D {
  font: string;
  textAlign: string;
  textBaseline: string;
  lineJoin: string;
  miterLimit: number;
  lineWidth: number;
  strokeStyle: unknown;
  fillStyle: unknown;
  globalAlpha: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: string;
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  beginPath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  roundRect(x: number, y: number, w: number, h: number, r: number): void;
  clip(): void;
  fill(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  strokeText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  drawImage(image: unknown, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void;
}

export type Layer = { canvas: unknown; ctx: Ctx2D; width: number; height: number };
export type CreateLayer = (width: number, height: number) => Layer;

type Block = { layer: Layer; x: number; y: number; w: number; h: number };

export type Scene = {
  /** kiểu cảnh trên khung chuẩn: bố cục tính từ đây */
  style: SceneStyle;
  /** cùng kiểu với mọi thông số điểm ảnh đã nhân `k`: dùng khi vẽ */
  config: SceneStyle;
  /** kiểu cảnh của cue thứ `i` (ưu tiên kiểu riêng của cue nếu có) */
  styleOf(i: number): SceneStyle;
  /** thông số điểm ảnh đã nhân `k` của cue thứ `i` */
  configOf(i: number): SceneStyle;
  width: number;
  height: number;
  cues: readonly AppliedCue[];
  layoutOf(i: number): CueLayout;
  spansOf(i: number): WordSpan[];
  createLayer: CreateLayer;
  /** lớp tạm dùng lại giữa các khung; `key` là nội dung đang có; `faded` vẽ riêng dòng thứ hai khi nó trong suốt một phần */
  scratch: { main: { block: Block; key: string } | null; tintA: Block | null; tintB: Block | null; tintKey: string; glow: { block: Block; cue: number } | null; faded: Layer | null };
};

/** Giới hạn bộ nhớ đệm bố cục (video dài có hàng nghìn câu). */
const LAYOUT_CACHE = 64;

/** Thông số điểm ảnh của chữ ở khung đích. */
function paintStyle(s: SceneStyle): SceneStyle {
  if (s.k === 1) return s;
  return {
    ...s,
    stroke: { ...s.stroke, width: s.stroke.width * s.k },
    shadow: { ...s.shadow, blur: s.shadow.blur * s.k, ...(s.shadow.distance === undefined ? {} : { distance: s.shadow.distance * s.k }) },
    box: { ...s.box, radius: s.box.radius * s.k },
    ...(s.secondary ? { secondary: { ...s.secondary, size: s.secondary.size * s.k } } : {}),
  };
}

type SceneOptions = { cues: readonly AppliedCue[]; measure: Measure; createLayer: CreateLayer } & ({ style: SceneStyle; config?: never } | { config: OverlayConfig; style?: never });

export function createScene(opts: SceneOptions): Scene {
  const { cues, measure, createLayer } = opts;
  const style = opts.style ?? overlaySceneStyle(opts.config!);
  const layouts = new Map<number, CueLayout>();
  const spans = new Map<number, WordSpan[]>();
  const remember = <T>(map: Map<number, T>, i: number, make: () => T): T => {
    const hit = map.get(i);
    if (hit !== undefined) return hit;
    if (map.size >= LAYOUT_CACHE) map.delete(map.keys().next().value!);
    const v = make();
    map.set(i, v);
    return v;
  };
  const defaultConfig = paintStyle(style);
  const customConfigs = new Map<number, SceneStyle>();
  const styleOf = (i: number): SceneStyle => cues[i]?.style ?? style;
  const configOf = (i: number): SceneStyle => {
    const own = cues[i]?.style;
    if (!own) return defaultConfig;
    let hit = customConfigs.get(i);
    if (!hit) {
      hit = paintStyle(own);
      customConfigs.set(i, hit);
    }
    return hit;
  };
  return {
    style,
    config: defaultConfig,
    styleOf,
    configOf,
    ...outputSize(style),
    cues,
    layoutOf: (i) => remember(layouts, i, () => layoutCue(cues[i]!.text, styleOf(i), measure, cues[i]!.secondary)),
    spansOf: (i) => remember(spans, i, () => wordSpans(cues[i]!)),
    createLayer,
    scratch: { main: null, tintA: null, tintB: null, tintKey: '', glow: null, faded: null },
  };
}

/** Hàm đo chữ dùng một ngữ cảnh canvas bất kỳ. */
export function measureWith(ctx: Pick<Ctx2D, 'font' | 'measureText'>): Measure {
  return (text, font) => {
    if (ctx.font !== font) ctx.font = font;
    return ctx.measureText(text).width;
  };
}

// ---- Vẽ khối chữ lên lớp tạm ---------------------------------------------------------------------

type Tint = { color: string } | null;

const clearShadow = (ctx: Ctx2D) => {
  ctx.shadowColor = 'rgba(0,0,0,0)';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
};

/** Chữ của một mẩu theo trạng thái từ (máy đánh chữ chỉ hiện một phần). Trả '' khi chưa hiện. */
function visibleText(seg: Segment, st: WordState, before: number): string {
  if (!st.visible) return '';
  if (st.chars === null) return seg.text;
  const g = graphemes(seg.text);
  return g.slice(0, Math.max(0, st.chars - before)).join('');
}

/** `#RRGGBB` kèm độ đục 0–1. */
const withAlpha = (hex: string, alpha: number): string => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',')},${alpha})`;

function composeText(ctx: Ctx2D, c: SceneStyle, layout: Pick<CueLayout, 'font' | 'fontSize' | 'lines'>, states: readonly WordState[], tint: Tint): void {
  ctx.font = layout.font;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  const strokeOn = c.stroke.enabled;
  const drop = c.shadow.distance ?? Math.round(layout.fontSize * SHADOW_DROP);
  const opacity = c.shadow.opacity ?? 100;
  const shadowColor = opacity >= 100 ? c.shadow.color : withAlpha(c.shadow.color, opacity / 100);

  type Item = { seg: Segment; y: number; text: string; st: WordState; wipeFrom: number; wipeTo: number };
  const items: Item[] = [];
  // cụm ký tự và bề rộng của các mẩu trước trong cùng một từ (từ bị ngắt thành nhiều mẩu)
  const charsBefore = new Map<number, number>();
  const widthBefore = new Map<number, number>();
  const wordWidth = new Map<number, number>();
  for (const line of layout.lines) for (const seg of line.segments) wordWidth.set(seg.word, (wordWidth.get(seg.word) ?? 0) + seg.width);
  for (const line of layout.lines) {
    for (const seg of line.segments) {
      const st = states[seg.word]!;
      const cb = charsBefore.get(seg.word) ?? 0;
      const wb = widthBefore.get(seg.word) ?? 0;
      const total = wordWidth.get(seg.word) ?? seg.width;
      const text = visibleText(seg, st, cb);
      if (text) items.push({ seg, y: line.baseline, text, st, wipeFrom: total > 0 ? wb / total : 0, wipeTo: total > 0 ? (wb + seg.width) / total : 1 });
      if (st.chars !== null) charsBefore.set(seg.word, cb + graphemes(seg.text).length);
      widthBefore.set(seg.word, wb + seg.width);
    }
  }
  // Từ đang phóng to vẽ sau cùng để nằm trên
  items.sort((a, b) => (a.st.scale === 1 ? 0 : 1) - (b.st.scale === 1 ? 0 : 1));

  const at = (it: Item, paint: () => void) => {
    if (it.st.scale === 1) return paint();
    const cx = it.seg.x + it.seg.width / 2;
    const cy = it.y - layout.fontSize * 0.35;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(it.st.scale, it.st.scale);
    ctx.translate(-cx, -cy);
    paint();
    ctx.restore();
  };
  const fillOf = (it: Item) => tint?.color ?? (it.st.highlight ? c.highlightColor : c.text.color);
  const strokeColor = tint?.color ?? c.stroke.color;

  if (c.shadow.enabled && opacity > 0 && !tint) {
    for (const it of items) {
      ctx.save();
      ctx.shadowColor = shadowColor;
      ctx.shadowBlur = c.shadow.blur;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = drop;
      at(it, () => {
        if (strokeOn) {
          ctx.lineWidth = c.stroke.width * 2;
          ctx.strokeStyle = strokeColor;
          ctx.strokeText(it.text, it.seg.x, it.y);
        } else {
          ctx.fillStyle = fillOf(it);
          ctx.fillText(it.text, it.seg.x, it.y);
        }
      });
      ctx.restore();
    }
  }
  clearShadow(ctx);
  // Hai lượt (chữ đứng yên trước, chữ phóng to sau) để viền của từ sau không đè lên thân chữ của từ trước
  for (const group of [items.filter((i) => i.st.scale === 1), items.filter((i) => i.st.scale !== 1)]) {
    if (strokeOn) {
      ctx.lineWidth = c.stroke.width * 2;
      ctx.strokeStyle = strokeColor;
      for (const it of group) at(it, () => ctx.strokeText(it.text, it.seg.x, it.y));
    }
    for (const it of group) {
      at(it, () => {
        ctx.fillStyle = fillOf(it);
        ctx.fillText(it.text, it.seg.x, it.y);
      });
      if (it.st.wipe > 0 && !tint) {
        const span = it.wipeTo - it.wipeFrom;
        const p = span > 0 ? Math.min(1, Math.max(0, (it.st.wipe - it.wipeFrom) / span)) : 1;
        if (p <= 0) continue;
        ctx.save();
        ctx.beginPath();
        // mép trái mở rộng để không cắt phần chữ nhô ra trước điểm đầu
        const lead = layout.fontSize * 0.2;
        ctx.rect(it.seg.x - lead, it.y - layout.fontSize * 1.2, lead + it.seg.width * p + (p >= 1 ? lead : 0), layout.fontSize * 1.8);
        ctx.clip();
        ctx.fillStyle = c.highlightColor;
        ctx.fillText(it.text, it.seg.x, it.y);
        ctx.restore();
      }
    }
  }
}

/** Hình chữ nhật của lớp chữ một câu: mọi điểm ảnh của câu (chưa tính chuyển động) nằm trong đó. */
function blockRect(c: SceneStyle, layout: CueLayout): { x: number; y: number; w: number; h: number } {
  // từ đang phóng to (tối đa 120%) vượt khối mỗi bên 10% bề rộng của nó; chỉ khối chính có từ phóng to
  const grow = c.sync === 'cue' ? 0 : layout.lines.reduce((m, l) => l.segments.reduce((n, s) => Math.max(n, s.width), m), 0) * 0.1;
  const margin = Math.ceil(layout.bleed + layout.fontSize * 0.4 + grow + Math.max(2, 4 * c.k));
  return {
    x: Math.floor(layout.box.x - margin),
    y: Math.floor(layout.box.y - margin),
    w: Math.ceil(layout.box.width + 2 * margin),
    h: Math.ceil(layout.box.height + 2 * margin),
  };
}

/** Khi dùng hiệu ứng `solo`, căn giữa (hoặc theo `align`) riêng từ đang hiện vào tâm khối chữ và thu gọn hộp nền theo từ đó. */
function soloLayout(c: SceneStyle, layout: CueLayout, states: readonly WordState[]): { lines: CueLayout['lines']; box: CueLayout['box'] | null } {
  const activeLines = layout.lines
    .map((line) => ({ line, segs: line.segments.filter((s) => states[s.word]?.visible) }))
    .filter((entry) => entry.segs.length > 0);
  if (activeLines.length === 0) return { lines: [], box: null };

  const padX = Math.round(layout.fontSize * 0.35);
  const padY = Math.round(layout.fontSize * 0.2);
  const totalH = activeLines.length * layout.lineHeight;
  const maxW = Math.max(...activeLines.map(({ segs }) => segs.reduce((sum, s) => sum + s.width, 0)));

  // Nếu có dòng phụ song ngữ phía trên, căn từ đơn vào phần dưới hộp dành cho khối chính
  const secH = layout.secondary ? layout.secondary.lines.length * layout.secondary.lineHeight + Math.round(layout.fontSize * 0.1) : 0;
  const areaTop = layout.box.y + padY + secH;
  const areaH = Math.max(layout.lineHeight, layout.box.height - 2 * padY - secH);
  const topY = areaTop + (areaH - totalH) / 2;

  const lines = activeLines.map(({ segs }, idx) => {
    const w = segs.reduce((sum, s) => sum + s.width, 0);
    const startX =
      c.align === 'left'
        ? layout.box.x + padX
        : c.align === 'right'
          ? layout.box.x + layout.box.width - padX - w
          : layout.box.x + (layout.box.width - w) / 2;
    let cursor = startX;
    const positioned = segs.map((s) => {
      const next = { ...s, x: cursor };
      cursor += s.width;
      return next;
    });
    const baseline = topY + idx * layout.lineHeight + layout.lineHeight / 2 + layout.fontSize * 0.35;
    return { segments: positioned, x: startX, width: w, baseline };
  });

  if (layout.secondary) return { lines, box: layout.box };
  const boxX =
    c.align === 'left'
      ? layout.box.x
      : c.align === 'right'
        ? layout.box.x + layout.box.width - (maxW + 2 * padX)
        : layout.box.x + (layout.box.width - (maxW + 2 * padX)) / 2;
  return {
    lines,
    box: { x: boxX, y: topY - padY, width: maxW + 2 * padX, height: totalH + 2 * padY },
  };
}

function composeBlock(scene: Scene, c: SceneStyle, layout: CueLayout, states: readonly WordState[], reuse: Block | null, tint: Tint): Block {
  const { x, y, w, h } = blockRect(c, layout);
  // Lớp phải đúng kích thước khối: lớp lớn hơn làm kết quả thu nhỏ (nhòe, lật) phụ thuộc câu đã vẽ trước đó, tức là phụ thuộc thứ tự vẽ
  const layer = reuse && reuse.layer.width === w && reuse.layer.height === h ? reuse.layer : scene.createLayer(w, h);
  const ctx = layer.ctx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  clearShadow(ctx);
  ctx.clearRect(0, 0, layer.width, layer.height);
  const solo = c.sync === 'word' && c.wordEffect === 'solo' ? soloLayout(c, layout, states) : null;
  const activeBox = solo ? solo.box : layout.box;
  const activeLines = solo ? solo.lines : layout.lines;
  ctx.save();
  ctx.translate(-x, -y);
  if (c.box.enabled && c.box.opacity > 0 && !tint && activeBox) {
    ctx.globalAlpha = c.box.opacity / 100;
    ctx.fillStyle = c.box.color;
    ctx.beginPath();
    const r = Math.min(c.box.radius, activeBox.width / 2, activeBox.height / 2);
    ctx.roundRect(activeBox.x, activeBox.y, activeBox.width, activeBox.height, r);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  if (layout.secondary) composeSecondary(ctx, scene, c, layout.secondary, { x, y, w, h }, tint);
  composeText(ctx, c, { font: layout.font, fontSize: layout.fontSize, lines: activeLines }, states, tint);
  ctx.restore();
  return { layer, x, y, w, h };
}

/**
 * Dòng thứ hai của cue song ngữ: màu và độ đục riêng, không có hiệu ứng theo từ. Trong suốt một phần thì vẽ đặc lên lớp riêng rồi mới
 * ghép, để viền không hiện xuyên qua thân chữ.
 */
function composeSecondary(ctx: Ctx2D, scene: Scene, c: SceneStyle, sub: NonNullable<CueLayout['secondary']>, at: { x: number; y: number; w: number; h: number }, tint: Tint): void {
  const { color, opacity } = c.secondary!;
  if (opacity <= 0) return;
  const style: SceneStyle = { ...c, text: { color }, sync: 'cue' };
  const states = Array.from({ length: sub.wordCount }, () => PLAIN);
  if (opacity >= 100) return composeText(ctx, style, sub, states, tint);
  const reuse = scene.scratch.faded;
  const layer = reuse && reuse.width === at.w && reuse.height === at.h ? reuse : scene.createLayer(at.w, at.h);
  scene.scratch.faded = layer;
  const g = layer.ctx;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  clearShadow(g);
  g.clearRect(0, 0, at.w, at.h);
  g.save();
  g.translate(-at.x, -at.y);
  composeText(g, style, sub, states, tint);
  g.restore();
  ctx.save();
  ctx.globalAlpha = opacity / 100;
  ctx.drawImage(layer.canvas, 0, 0, at.w, at.h, at.x, at.y, at.w, at.h);
  ctx.restore();
}

// ---- Vẽ khung ------------------------------------------------------------------------------------

const BLUR_SCALE = 9;
const GLOW_PX = 48;
const TINT_A = '#FF0040';
const TINT_B = '#00A0FF';

/** Lề quanh khối chữ của quầng phát sáng. */
const glowPad = (scene: Scene): number => Math.ceil(GLOW_PX * 2 * scene.style.k);

/**
 * Quầng sáng của một câu ở mức mạnh nhất, tính MỘT lần mỗi câu rồi mờ dần bằng độ đục: tính bóng mờ lớn cho từng khung quá chậm
 * (đo được khoảng 87 ms/khung trong ảnh worker).
 */
function composeGlow(scene: Scene, i: number, c: SceneStyle, layout: CueLayout, plain: readonly WordState[]): Block {
  const hit = scene.scratch.glow;
  if (hit?.cue === i) return hit.block;
  const text = composeBlock(scene, c, layout, plain, null, null);
  const pad = glowPad(scene);
  const layer = scene.createLayer(text.w + 2 * pad, text.h + 2 * pad);
  const g = layer.ctx;
  g.shadowColor = c.highlightColor;
  g.shadowBlur = GLOW_PX * c.k;
  for (let k = 0; k < 2; k++) g.drawImage(text.layer.canvas, 0, 0, text.w, text.h, pad, pad, text.w, text.h);
  clearShadow(g);
  const block: Block = { layer, x: text.x - pad, y: text.y - pad, w: layer.width, h: layer.height };
  scene.scratch.glow = { block, cue: i };
  return block;
}

function paintBackground(ctx: Ctx2D, scene: Scene, origin: Origin): void {
  ctx.setTransform(1, 0, 0, 1, -origin.x, -origin.y);
  ctx.globalAlpha = 1;
  clearShadow(ctx);
  ctx.clearRect(0, 0, scene.width, scene.height);
  const bg = scene.config.background;
  if (!isTransparent(scene.config) && bg !== 'transparent') {
    ctx.fillStyle = BACKGROUND_COLOR[bg];
    ctx.fillRect(0, 0, scene.width, scene.height);
  }
}

/** Điểm của khung đích nằm ở góc trên trái canvas (dựng hình dịch video chỉ vẽ dải chữ). */
export type Origin = { x: number; y: number };

/** Mọi cue đang hiện tại thời điểm `tMs`, xếp theo lớp (`track`) tăng dần để lớp trên vẽ đè lên lớp dưới. */
export function activeCueIndices(cues: readonly AppliedCue[], tMs: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i]!;
    if (c.startMs <= tMs && tMs < c.endMs) out.push(i);
  }
  if (out.length > 1) out.sort((a, b) => (cues[a]!.track ?? 0) - (cues[b]!.track ?? 0) || a - b);
  return out;
}

function paintCue(ctx: Ctx2D, i: number, tMs: number, scene: Scene, useScratch: boolean): string | null {
  const c = scene.configOf(i);
  const cue = scene.cues[i]!;
  const layout = scene.layoutOf(i);
  const { states, key: wordKey } = wordStates(c, cue, scene.spansOf(i), tMs);
  const fx = cueEffect(c, cue, layout, scene, tMs);
  if (fx.alpha <= 0) return fx.settled ? 'bg' : null;

  const blockKey = wordKey === null ? null : `${i}|${wordKey}`;
  let block: Block;
  if (useScratch && blockKey !== null && scene.scratch.main?.key === blockKey) block = scene.scratch.main.block;
  else {
    block = composeBlock(scene, c, layout, states, useScratch ? (scene.scratch.main?.block ?? null) : null, null);
    if (useScratch) scene.scratch.main = { block, key: blockKey ?? '' };
  }

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.globalAlpha = fx.alpha;
  if (fx.scaleX !== 1 || fx.scaleY !== 1) {
    ctx.translate(layout.center.x, layout.center.y);
    ctx.scale(fx.scaleX, fx.scaleY);
    ctx.translate(-layout.center.x, -layout.center.y);
  }
  // Đứng yên thì vẽ ở tọa độ nguyên để chữ sắc nét
  const px = fx.settled ? block.x : block.x + fx.dx;
  const py = fx.settled ? block.y : block.y + fx.dy;
  const put = (b: Block, x: number, y: number) => ctx.drawImage(b.layer.canvas, 0, 0, b.w, b.h, x, y, b.w, b.h);

  if (fx.glitch !== 0) {
    const tintKey = blockKey ?? '';
    if (!useScratch || !scene.scratch.tintA || !scene.scratch.tintB || scene.scratch.tintKey !== tintKey || tintKey === '') {
      const tintA = composeBlock(scene, c, layout, states, useScratch ? scene.scratch.tintA : null, { color: TINT_A });
      const tintB = composeBlock(scene, c, layout, states, useScratch ? scene.scratch.tintB : null, { color: TINT_B });
      if (useScratch) {
        scene.scratch.tintA = tintA;
        scene.scratch.tintB = tintB;
        scene.scratch.tintKey = tintKey;
      }
      put(tintA, px - fx.glitch, py);
      put(tintB, px + fx.glitch, py);
    } else {
      put(scene.scratch.tintA, px - fx.glitch, py);
      put(scene.scratch.tintB, px + fx.glitch, py);
    }
  }
  if (fx.glow > 0) {
    const spans = scene.spansOf(i);
    const halo = composeGlow(scene, i, c, layout, wordStates({ ...c, sync: 'cue' }, cue, spans, tMs).states);
    ctx.save();
    ctx.globalAlpha = fx.alpha * fx.glow;
    put(halo, px + (halo.x - block.x), py + (halo.y - block.y));
    ctx.restore();
  }
  if (fx.blur > 0) {
    // Nhòe bằng cách thu nhỏ rồi phóng to (research R2): nhanh hơn nhiều so với bộ lọc blur và không phụ thuộc ctx.filter
    const k = 1 + BLUR_SCALE * fx.blur;
    const sw = Math.max(1, Math.ceil(block.w / k));
    const sh = Math.max(1, Math.ceil(block.h / k));
    const small = scene.createLayer(sw, sh);
    small.ctx.imageSmoothingEnabled = true;
    small.ctx.imageSmoothingQuality = 'high';
    small.ctx.drawImage(block.layer.canvas, 0, 0, block.w, block.h, 0, 0, sw, sh);
    ctx.drawImage(small.canvas, 0, 0, sw, sh, px, py, block.w, block.h);
  } else put(block, px, py);
  ctx.restore();

  return fx.settled && blockKey !== null ? blockKey : null;
}

/**
 * Vẽ một khung tại thời điểm `tMs`. Trả khóa khung: hai khung cùng khóa khác `null` thì giống hệt nhau; `null` khi đang chuyển động.
 * Hỗ trợ nhiều lớp phụ đề (track) đồng thời: vẽ theo thứ tự lớp tăng dần.
 */
export function drawFrame(ctx: Ctx2D, tMs: number, scene: Scene, origin: Origin = { x: 0, y: 0 }): string | null {
  paintBackground(ctx, scene, origin);
  const active = activeCueIndices(scene.cues, tMs);
  if (active.length === 0) return 'bg';
  if (active.length === 1) return paintCue(ctx, active[0]!, tMs, scene, true);
  let allStatic = true;
  const keys: string[] = [];
  for (const idx of active) {
    const k = paintCue(ctx, idx, tMs, scene, false);
    if (k === null) allStatic = false;
    else if (k !== 'bg') keys.push(k);
  }
  if (!allStatic) return null;
  return keys.length === 0 ? 'bg' : keys.join('+');
}

// ---- Dải chữ (dịch video) ------------------------------------------------------------------------

/** Dải cao hơn phần này của khung thì vẽ cả khung (research R1). */
const BAND_MAX_SHARE = 0.6;

/** Quãng dọc mà một câu có thể chiếm trong suốt thời gian hiện, kể cả chuyển động của hiệu ứng. */
function verticalExtent(scene: Scene, c: SceneStyle, layout: CueLayout): [number, number] {
  const rect = blockRect(c, layout);
  let top = rect.y;
  let bottom = rect.y + rect.h;
  const fs = layout.fontSize;
  if (c.sync !== 'word') {
    if (c.enter === 'pop' || c.enter === 'bounce') {
      const peak = (c.enter === 'pop' ? POP_PEAK : BOUNCE_PEAK)[c.intensity];
      const cy = layout.center.y;
      top = Math.min(top, cy - (cy - rect.y) * peak);
      bottom = Math.max(bottom, cy + (rect.y + rect.h - cy) * peak);
    }
    if (c.enter === 'slideUp') bottom += SLIDE_Y * fs;
    if (c.enter === 'dropDown') top -= DROP_Y * fs;
    if (c.enter === 'glow') {
      top -= glowPad(scene);
      bottom += glowPad(scene);
    }
  }
  if (c.enter === 'shake') {
    top -= shakeAmplitude(c.intensity, fs);
    bottom += shakeAmplitude(c.intensity, fs);
  }
  if (c.exit === 'slideDown') bottom += SLIDE_Y * fs;
  // 2 px cho phần làm mịn khi vẽ ở tọa độ lẻ
  return [top - 2, bottom + 2];
}

/**
 * Dải ngang (tọa độ và chiều cao chẵn) chứa mọi điểm ảnh của mọi câu trong cảnh: tiến trình dựng hình chỉ vẽ và ghép dải này.
 * Dải lớn hơn 60% khung thì trả cả khung; không có câu nào thì trả dải tối thiểu.
 */
export function sceneBand(scene: Scene): { y: number; height: number } {
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < scene.cues.length; i++) {
    const layout = scene.layoutOf(i);
    if (layout.lines.length === 0) continue;
    const [a, b] = verticalExtent(scene, scene.configOf(i), layout);
    top = Math.min(top, a);
    bottom = Math.max(bottom, b);
  }
  if (bottom <= top) return { y: 0, height: 2 };
  const y = Math.max(0, Math.floor(top / 2) * 2);
  const end = Math.min(scene.height, Math.ceil(bottom / 2) * 2);
  if (end - y > scene.height * BAND_MAX_SHARE) return { y: 0, height: scene.height };
  return { y, height: end - y };
}
