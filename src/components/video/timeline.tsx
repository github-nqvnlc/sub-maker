'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Layers, Maximize2, Plus, Sparkles, Trash2, ZoomIn, ZoomOut } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useMediaTime } from '@/lib/hooks/use-media-clock';
import { useT } from '@/lib/i18n/client';
import { fmt } from '@/lib/i18n/fmt';
import { trackOf, type Edge } from '@/lib/video/cue-ops';
import { formatCueTime } from '@/lib/video/time';
import type { Cue } from '@/lib/video/types';
import { cn } from '@/lib/utils';

const MIN_PX_PER_SEC = 2;
const MAX_PX_PER_SEC = 400;
const TRACK_HEADER_W = 88;
const TRACK_ROW_H = 36;
const END_PAD_PX = 16;
const DRAG_THRESHOLD_PX = 4;

/** Chọn bước chia vạch thước thời gian sao cho nhãn không đè nhau (~76-120 px mỗi vạch chính). */
function rulerStepSec(pxPerSec: number): number {
  const candidates = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  for (const s of candidates) {
    if (s * pxPerSec >= 76) return s;
  }
  return 600;
}

function fmtRuler(sec: number): string {
  const total = Math.max(0, Math.round(sec * 10) / 10);
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  const whole = Math.floor(s);
  const frac = Math.round((s - whole) * 10);
  const base = `${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}`;
  return frac > 0 ? `${base}.${frac}` : base;
}

type ClipDrag = {
  id: string;
  startX: number;
  startY: number;
  initialStartMs: number;
  initialTrackIdx: number;
  lenMs: number;
  moved: boolean;
  targetTrack: number;
  targetStartMs: number;
  label: string;
  globalIndex: number;
};

type PanDrag = {
  startX: number;
  startY: number;
  scrollLeft: number;
  scrollTop: number;
  moved: boolean;
  track: number | null;
};

/**
 * Dòng thời gian đa lớp kiểu Adobe Premiere (spec 006, FR-023):
 * - Mỗi lớp phụ đề (T1, T2, T3...) gọn (36 px), hỗ trợ thêm/xóa lớp.
 * - Kéo thả vùng trống trên Timeline (hoặc chuột giữa) để cuộn ngang & cuộn dọc tự do.
 * - Kéo thả block phụ đề vượt qua các block khác (chèn trước/sau, tự dồn không chồng lấn) hoặc kéo sang lớp khác (T1 ↔ T2).
 * - Kéo hai mép trái/phải của block đang chọn (hoặc phím mũi tên ±100 ms, Shift ±500 ms) để chỉnh mốc.
 */
export function Timeline({
  cues,
  selectedId,
  durationMs,
  mediaRef,
  disabled,
  onChange,
  onRelocate,
  onSelect,
  onSeek,
  onAddCue,
  onRemoveTrack,
}: {
  cues: readonly Cue[];
  selectedId: string | null;
  durationMs: number;
  mediaRef: React.RefObject<HTMLVideoElement | null>;
  disabled: boolean;
  onChange: (id: string, edge: Edge, ms: number) => void;
  onRelocate?: (id: string, targetTrack: number, desiredStartMs: number) => void;
  onSelect?: (id: string) => void;
  onSeek?: (ms: number) => void;
  onAddCue?: (track: number, atMs: number) => void;
  onRemoveTrack?: (track: number) => void;
}) {
  const t = useT();
  const l = t.video.editor.timeline;
  const now = useMediaTime(mediaRef);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const durationSec = Math.max(1, durationMs / 1000);
  const [viewportW, setViewportW] = useState(0);
  const [manualZoom, setManualZoom] = useState<number | null>(null);
  const [extraTracks, setExtraTracks] = useState<number[]>([]);
  const [activeTrack, setActiveTrack] = useState(0);
  const [draggingEdge, setDraggingEdge] = useState<{ id: string; edge: Edge; startX: number; initialMs: number } | null>(null);
  const [dragGhost, setDragGhost] = useState<{ id: string; track: number; startMs: number; lenMs: number; label: string; globalIndex: number } | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const draggingClip = useRef<ClipDrag | null>(null);
  const panRef = useRef<PanDrag | null>(null);
  const scrubbing = useRef(false);

  // Danh sách các lớp hiện có: luôn có T1 (0) + mọi track đang có cue + các lớp trống người dùng vừa thêm
  const tracks = useMemo(() => {
    const set = new Set<number>([0, ...extraTracks]);
    for (const c of cues) set.add(trackOf(c));
    return [...set].sort((a, b) => a - b);
  }, [cues, extraTracks]);

  // Đo bề rộng thực tế của khung Timeline để mặc định tự giãn vừa khít 100% chiều ngang
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const update = () => setViewportW(el.clientWidth);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const availW = Math.max(320, (viewportW || 1200) - TRACK_HEADER_W - END_PAD_PX);
  const fitPxPerSec = Math.max(MIN_PX_PER_SEC, Math.min(MAX_PX_PER_SEC, availW / durationSec));
  const pxPerSec = manualZoom ?? fitPxPerSec;

  const selectedIndex = cues.findIndex((c) => c.id === selectedId);
  const selectedCue = selectedIndex >= 0 ? cues[selectedIndex]! : null;
  const trackWidth = Math.max(availW + END_PAD_PX, Math.ceil(durationSec * pxPerSec) + END_PAD_PX);
  const msToPx = (ms: number) => (ms / 1000) * pxPerSec;

  // Khi đổi đoạn đang chọn, cuộn ngang nhẹ để đoạn đó nằm trong vùng nhìn thấy
  useEffect(() => {
    if (!selectedCue || !scrollerRef.current) return;
    const el = scrollerRef.current;
    const left = msToPx(selectedCue.startMs);
    const right = msToPx(selectedCue.endMs);
    const viewW = el.clientWidth - TRACK_HEADER_W;
    if (left < el.scrollLeft + 24 || right > el.scrollLeft + viewW - 24) {
      el.scrollTo({ left: Math.max(0, left - viewW * 0.25), behavior: 'smooth' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const clientXToMs = (clientX: number): number => {
    const el = scrollerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + el.scrollLeft - TRACK_HEADER_W;
    return Math.max(0, Math.min(durationMs, Math.round((x / pxPerSec) * 1000)));
  };

  const seekFromClientX = (clientX: number) => {
    const ms = clientXToMs(clientX);
    if (onSeek) onSeek(ms);
    else if (mediaRef.current) mediaRef.current.currentTime = ms / 1000;
  };

  const stepSec = rulerStepSec(pxPerSec);
  const ticks = useMemo(() => {
    const arr: number[] = [];
    for (let s = 0; s <= durationSec + 0.001; s += stepSec) arr.push(s);
    return arr;
  }, [durationSec, stepSec]);

  const zoom = (factor: number) => setManualZoom((z) => Math.max(MIN_PX_PER_SEC, Math.min(MAX_PX_PER_SEC, (z ?? fitPxPerSec) * factor)));
  const fitAll = () => setManualZoom(null);

  const addLayer = () => {
    const next = Math.max(...tracks) + 1;
    if (next > 20) return;
    setExtraTracks((old) => (old.includes(next) ? old : [...old, next]));
    setActiveTrack(next);
  };

  const removeLayer = (tr: number) => {
    if (tr === 0) return;
    setExtraTracks((old) => old.filter((x) => x !== tr));
    if (activeTrack === tr) setActiveTrack(0);
    onRemoveTrack?.(tr);
  };

  const startPan = (e: React.PointerEvent, track: number | null) => {
    const el = scrollerRef.current;
    if (!el) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    panRef.current = { startX: e.clientX, startY: e.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop, moved: false, track };
  };

  const movePan = (e: React.PointerEvent) => {
    const p = panRef.current;
    const el = scrollerRef.current;
    if (!p || !el) return;
    const dx = e.clientX - p.startX;
    const dy = e.clientY - p.startY;
    if (!p.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    if (!p.moved) {
      p.moved = true;
      setIsPanning(true);
    }
    el.scrollLeft = p.scrollLeft - dx;
    el.scrollTop = p.scrollTop - dy;
  };

  const endPan = (e: React.PointerEvent) => {
    const p = panRef.current;
    if (!p) return;
    panRef.current = null;
    setIsPanning(false);
    if (!p.moved && p.track !== null) {
      setActiveTrack(p.track);
      seekFromClientX(e.clientX);
    }
  };

  const playheadX = msToPx(Math.min(durationMs, Math.max(0, now)));
  const effectiveActiveTrack = tracks.includes(activeTrack) ? activeTrack : 0;

  return (
    <section className="flex h-44 shrink-0 flex-col bg-background/60 lg:h-48" aria-labelledby="video-timeline-title" data-testid="video-timeline">
      {/* Thanh tiêu đề, thêm lớp/phụ đề & công cụ zoom của Timeline */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <h2 id="video-timeline-title" className="text-xs font-semibold tracking-wide">
            {l.title}
          </h2>
          <span className="font-mono text-xs tabular-nums text-primary">{formatCueTime(now)}</span>
          {selectedCue ? (
            <Badge variant="secondary" className="hidden h-5 gap-1 px-1.5 font-mono text-[10px] sm:inline-flex">
              T{trackOf(selectedCue) + 1} · #{selectedIndex + 1} · {formatCueTime(selectedCue.startMs)} – {formatCueTime(selectedCue.endMs)}
            </Badge>
          ) : (
            <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">{l.none}</span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {!disabled ? (
            <>
              <Button type="button" size="sm" variant="outline" className="h-6 gap-1 px-2 text-[11px]" onClick={addLayer}>
                <Layers className="size-3" />
                {l.addLayer}
              </Button>
              {onAddCue ? (
                <Button type="button" size="sm" variant="outline" className="h-6 gap-1 px-2 text-[11px]" onClick={() => onAddCue(effectiveActiveTrack, now)}>
                  <Plus className="size-3" />
                  {l.addCue} (T{effectiveActiveTrack + 1})
                </Button>
              ) : null}
              <div className="mx-0.5 h-3.5 w-px bg-border" aria-hidden />
            </>
          ) : null}
          <Button type="button" size="icon-sm" variant="ghost" className="size-6" aria-label="Zoom out" onClick={() => zoom(0.75)}>
            <ZoomOut className="size-3.5" />
          </Button>
          <span className="w-10 text-center font-mono text-[10px] tabular-nums text-muted-foreground">{Math.round((pxPerSec / fitPxPerSec) * 100)}%</span>
          <Button type="button" size="icon-sm" variant="ghost" className="size-6" aria-label="Zoom in" onClick={() => zoom(1.35)}>
            <ZoomIn className="size-3.5" />
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" className="size-6" aria-label="Fit timeline" onClick={fitAll}>
            <Maximize2 className="size-3" />
          </Button>
        </div>
      </div>

      {/* Vùng thước thời gian & các lớp Track: hỗ trợ cuộn bánh xe & kéo thả cuộn ngang/dọc */}
      <div
        ref={scrollerRef}
        className={cn('relative min-h-0 flex-1 overflow-auto select-none', isPanning && 'cursor-grabbing')}
        onWheel={(e) => {
          const el = scrollerRef.current;
          if (!el) return;
          const canScrollY = el.scrollHeight > el.clientHeight + 1;
          if (e.shiftKey || (!canScrollY && Math.abs(e.deltaY) > Math.abs(e.deltaX))) {
            el.scrollLeft += e.deltaY;
            e.preventDefault();
          }
        }}
        onPointerDown={(e) => {
          // Chuột giữa ở bất cứ đâu trên timeline để kéo cuộn ngang/dọc
          if (e.button === 1) {
            e.preventDefault();
            startPan(e, null);
          }
        }}
        onPointerMove={movePan}
        onPointerUp={endPan}
        onPointerCancel={endPan}
      >
        <div className="relative flex min-h-full min-w-full flex-col" style={{ width: TRACK_HEADER_W + trackWidth }}>
          {/* Hàng thước thời gian ghim ở trên cùng */}
          <div className="sticky top-0 z-30 flex h-6 shrink-0 border-b bg-muted/30 backdrop-blur-sm">
            <div className="sticky left-0 z-40 flex shrink-0 items-center justify-center border-r bg-muted/50 font-mono text-[10px] text-muted-foreground" style={{ width: TRACK_HEADER_W }}>
              TC
            </div>
            <div
              className="relative flex-1 cursor-ew-resize"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                scrubbing.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                seekFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (scrubbing.current) seekFromClientX(e.clientX);
              }}
              onPointerUp={() => {
                scrubbing.current = false;
              }}
              onPointerCancel={() => {
                scrubbing.current = false;
              }}
            >
              {ticks.map((s) => (
                <div key={s} className="pointer-events-none absolute top-0 bottom-0 flex flex-col justify-between" style={{ left: s * pxPerSec }}>
                  <span className="pl-1 font-mono text-[10px] leading-none text-muted-foreground/80">{fmtRuler(s)}</span>
                  <div className="h-2 w-px bg-border" />
                </div>
              ))}
            </div>
          </div>

          {/* Danh sách các lớp phụ đề (T1, T2, T3...) — mỗi lớp gọn 36 px */}
          <div className="relative flex flex-1 flex-col">
            {tracks.map((tr, trackIdx) => {
              const isActiveLayer = tr === effectiveActiveTrack;
              const isDropTarget = dragGhost?.track === tr;
              const trackCues = cues
                .map((c, globalIndex) => ({ c, globalIndex }))
                .filter(({ c }) => trackOf(c) === tr);
              return (
                <div key={tr} className="relative flex h-9 shrink-0 border-b border-border/60">
                  {/* Đầu lớp dính bên trái */}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setActiveTrack(tr)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setActiveTrack(tr);
                      }
                    }}
                    className={cn(
                      'sticky left-0 z-20 flex shrink-0 items-center justify-between border-r px-2 text-[11px] font-medium backdrop-blur-sm transition-colors',
                      isDropTarget
                        ? 'bg-primary/25 text-primary'
                        : isActiveLayer
                          ? 'bg-primary/15 text-primary'
                          : 'bg-muted/35 text-muted-foreground hover:bg-muted/50',
                    )}
                    style={{ width: TRACK_HEADER_W }}
                    aria-label={fmt(l.layerLabel, { n: tr + 1 })}
                  >
                    <span className="font-mono font-semibold">T{tr + 1}</span>
                    {!disabled ? (
                      <div className="flex items-center gap-0.5">
                        {onAddCue ? (
                          <button
                            type="button"
                            className="flex size-5 items-center justify-center rounded hover:bg-background/70 hover:text-foreground"
                            title={fmt(l.addCueOnLayer, { n: tr + 1 })}
                            aria-label={fmt(l.addCueOnLayer, { n: tr + 1 })}
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveTrack(tr);
                              onAddCue(tr, now);
                            }}
                          >
                            <Plus className="size-3" />
                          </button>
                        ) : null}
                        {tr > 0 ? (
                          <button
                            type="button"
                            className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                            title={fmt(l.removeLayer, { n: tr + 1 })}
                            aria-label={fmt(l.removeLayer, { n: tr + 1 })}
                            onClick={(e) => {
                              e.stopPropagation();
                              removeLayer(tr);
                            }}
                          >
                            <Trash2 className="size-3" />
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  {/* Đường ray chứa các block phụ đề — kéo thả vùng trống để cuộn ngang/dọc */}
                  <div
                    className={cn(
                      'relative flex-1 transition-colors',
                      isPanning ? 'cursor-grabbing' : 'cursor-grab',
                      isDropTarget ? 'bg-primary/10' : isActiveLayer ? 'bg-background/50' : 'bg-background/25',
                    )}
                    onPointerDown={(e) => {
                      if (e.button !== 0 || e.target !== e.currentTarget) return;
                      startPan(e, tr);
                    }}
                    onPointerMove={movePan}
                    onPointerUp={endPan}
                    onPointerCancel={endPan}
                    onDoubleClick={(e) => {
                      if (disabled || !onAddCue || e.target !== e.currentTarget) return;
                      setActiveTrack(tr);
                      onAddCue(tr, clientXToMs(e.clientX));
                    }}
                  >
                    {/* Đường kẻ lưới dọc theo thước */}
                    {ticks.map((s) => (
                      <div key={s} className="pointer-events-none absolute top-0 bottom-0 w-px bg-border/25" style={{ left: s * pxPerSec }} />
                    ))}

                    {trackCues.map(({ c, globalIndex }) => {
                      const left = msToPx(c.startMs);
                      const width = Math.max(8, msToPx(c.endMs - c.startMs));
                      const isSelected = c.id === selectedId;
                      const isActive = now >= c.startMs && now < c.endMs;
                      const isBeingDragged = dragGhost?.id === c.id;
                      const hasCustomStyle = Boolean(c.flags.style);
                      const label = c.targetText || c.sourceText;
                      return (
                        <div
                          key={c.id}
                          role="button"
                          tabIndex={0}
                          data-custom-style={hasCustomStyle ? 'true' : undefined}
                          title={`T${tr + 1} · #${globalIndex + 1} (${formatCueTime(c.startMs)} – ${formatCueTime(c.endMs)})${hasCustomStyle ? ` · ${t.video.editor.inspector.customStyleBadge}` : ''}: ${label}`}
                          onPointerDown={(e) => {
                            if (disabled || !onRelocate || e.button !== 0) return;
                            e.stopPropagation();
                            e.currentTarget.setPointerCapture(e.pointerId);
                            draggingClip.current = {
                              id: c.id,
                              startX: e.clientX,
                              startY: e.clientY,
                              initialStartMs: c.startMs,
                              initialTrackIdx: trackIdx,
                              lenMs: c.endMs - c.startMs,
                              moved: false,
                              targetTrack: tr,
                              targetStartMs: c.startMs,
                              label,
                              globalIndex,
                            };
                          }}
                          onPointerMove={(e) => {
                            const d = draggingClip.current;
                            if (!d || d.id !== c.id || !onRelocate) return;
                            const dx = e.clientX - d.startX;
                            const dy = e.clientY - d.startY;
                            if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
                            d.moved = true;
                            e.stopPropagation();

                            // Tự động cuộn ngang khi kéo block sát mép trái/phải của khung timeline
                            const el = scrollerRef.current;
                            if (el) {
                              const rect = el.getBoundingClientRect();
                              if (e.clientX > rect.right - 36) el.scrollLeft += 12;
                              else if (e.clientX < rect.left + TRACK_HEADER_W + 36) el.scrollLeft -= 12;
                            }

                            const deltaMs = Math.round((dx / pxPerSec) * 1000);
                            const targetStartMs = Math.max(0, Math.min(durationMs - d.lenMs, d.initialStartMs + deltaMs));
                            const nextTrackIdx = Math.max(0, Math.min(tracks.length - 1, d.initialTrackIdx + Math.round(dy / TRACK_ROW_H)));
                            const targetTrack = tracks[nextTrackIdx] ?? tr;
                            d.targetStartMs = targetStartMs;
                            d.targetTrack = targetTrack;
                            setDragGhost({ id: d.id, track: targetTrack, startMs: targetStartMs, lenMs: d.lenMs, label: d.label, globalIndex: d.globalIndex });
                          }}
                          onPointerUp={(e) => {
                            const d = draggingClip.current;
                            if (!d || d.id !== c.id) return;
                            draggingClip.current = null;
                            setDragGhost(null);
                            if (d.moved) {
                              e.stopPropagation();
                              setActiveTrack(d.targetTrack);
                              onRelocate?.(d.id, d.targetTrack, d.targetStartMs);
                              onSelect?.(d.id);
                              return;
                            }
                            setActiveTrack(tr);
                            onSelect?.(c.id);
                            onSeek?.(c.startMs);
                          }}
                          onPointerCancel={() => {
                            draggingClip.current = null;
                            setDragGhost(null);
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!onRelocate) {
                              setActiveTrack(tr);
                              onSelect?.(c.id);
                              onSeek?.(c.startMs);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setActiveTrack(tr);
                              onSelect?.(c.id);
                              onSeek?.(c.startMs);
                            }
                          }}
                          className={cn(
                            'group absolute top-1 bottom-1 flex items-center overflow-hidden rounded border px-1.5 text-left transition-colors',
                            !disabled && onRelocate ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
                            isBeingDragged
                              ? 'border-dashed border-primary/50 bg-primary/10 opacity-40'
                              : isSelected
                                ? 'z-10 border-primary bg-primary/25 text-foreground shadow-sm ring-1 ring-primary/60'
                                : isActive
                                  ? 'border-primary/60 bg-primary/15 text-foreground'
                                  : hasCustomStyle
                                    ? 'border-amber-500/60 bg-amber-500/15 text-foreground hover:border-amber-400 hover:bg-amber-500/20'
                                    : 'border-border/80 bg-muted/60 text-muted-foreground hover:border-muted-foreground/60 hover:bg-muted',
                            hasCustomStyle && 'border-t-2 border-t-amber-400',
                          )}
                          style={{ left, width }}
                        >
                          <div className="pointer-events-none flex min-w-0 items-center gap-1 overflow-hidden">
                            {hasCustomStyle ? <Sparkles className="size-2.5 shrink-0 text-amber-400" aria-hidden /> : null}
                            <span className="shrink-0 font-mono text-[10px] font-semibold opacity-75">#{globalIndex + 1}</span>
                            {width > 40 ? <span className="truncate text-[10px] leading-tight">{label}</span> : null}
                          </div>

                          {/* Tay nắm kéo mép trái / phải cho đoạn đang chọn */}
                          {isSelected && !isBeingDragged ? (
                            <>
                              {(['start', 'end'] as const).map((edge) => {
                                const value = edge === 'start' ? c.startMs : c.endMs;
                                const edgeLabel = edge === 'start' ? l.start : l.end;
                                return (
                                  <div
                                    key={edge}
                                    role="slider"
                                    tabIndex={disabled ? -1 : 0}
                                    aria-label={edgeLabel}
                                    aria-valuemin={0}
                                    aria-valuemax={durationMs}
                                    aria-valuenow={value}
                                    aria-valuetext={formatCueTime(value)}
                                    aria-disabled={disabled || undefined}
                                    onClick={(e) => e.stopPropagation()}
                                    onKeyDown={(e) => {
                                      const sign = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : 0;
                                      if (sign === 0 || disabled) return;
                                      e.preventDefault();
                                      e.stopPropagation();
                                      onChange(c.id, edge, value + sign * (e.shiftKey ? 500 : 100));
                                    }}
                                    onPointerDown={(e) => {
                                      if (disabled) return;
                                      e.stopPropagation();
                                      e.currentTarget.setPointerCapture(e.pointerId);
                                      setDraggingEdge({ id: c.id, edge, startX: e.clientX, initialMs: value });
                                    }}
                                    onPointerMove={(e) => {
                                      if (!draggingEdge || draggingEdge.id !== c.id || draggingEdge.edge !== edge) return;
                                      e.stopPropagation();
                                      const deltaMs = Math.round(((e.clientX - draggingEdge.startX) / pxPerSec) * 1000);
                                      onChange(c.id, edge, draggingEdge.initialMs + deltaMs);
                                    }}
                                    onPointerUp={(e) => {
                                      if (draggingEdge?.id === c.id && draggingEdge.edge === edge) {
                                        e.stopPropagation();
                                        setDraggingEdge(null);
                                      }
                                    }}
                                    onPointerCancel={() => setDraggingEdge(null)}
                                    className={cn(
                                      'absolute top-0 bottom-0 z-20 flex w-2 items-center justify-center bg-primary/85 transition-colors hover:bg-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                                      disabled ? 'cursor-not-allowed opacity-50' : 'cursor-ew-resize',
                                      edge === 'start' ? 'left-0 rounded-l-sm' : 'right-0 rounded-r-sm',
                                    )}
                                  >
                                    <div className="h-3 w-0.5 rounded-full bg-primary-foreground/80" />
                                  </div>
                                );
                              })}
                            </>
                          ) : null}
                        </div>
                      );
                    })}

                    {/* Bóng xem trước (ghost preview) vị trí thả khi đang kéo block */}
                    {dragGhost && dragGhost.track === tr ? (
                      <div
                        className="pointer-events-none absolute top-1 bottom-1 z-30 flex items-center overflow-hidden rounded border-2 border-primary bg-primary/35 px-1.5 text-foreground shadow-lg"
                        style={{ left: msToPx(dragGhost.startMs), width: Math.max(12, msToPx(dragGhost.lenMs)) }}
                      >
                        <span className="shrink-0 font-mono text-[10px] font-semibold">#{dragGhost.globalIndex + 1}</span>
                        <span className="ml-1 truncate text-[10px] leading-tight">{dragGhost.label}</span>
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Kim phát (Playhead) chạy dọc từ thước qua mọi lớp track */}
          <div className="pointer-events-none absolute top-0 bottom-0 z-30" style={{ left: TRACK_HEADER_W + playheadX }}>
            <div className="-ml-1.5 h-2.5 w-3 rounded-b-sm bg-primary" />
            <div className="h-full w-0.5 -translate-x-px bg-primary" />
          </div>
        </div>
      </div>
    </section>
  );
}
