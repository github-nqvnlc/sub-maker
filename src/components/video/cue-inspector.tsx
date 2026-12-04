'use client';

import { ChevronLeft, ChevronRight, MousePointerClick, Play, RotateCcw, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { CueFields, CueTools, type CueActions } from '@/components/video/cue-editing';
import { StylePanel } from '@/components/video/style-panel';
import { useT } from '@/lib/i18n/client';
import { fmt } from '@/lib/i18n/fmt';
import type { VideoStyle } from '@/lib/video/style';
import { formatCueTime } from '@/lib/video/time';
import type { Cue } from '@/lib/video/types';

/**
 * Thanh Inspector cho MỘT đoạn phụ đề đang chọn (bấm trên Timeline để chọn):
 * - Chỉnh câu gốc / bản dịch, mốc thời gian, tách / gộp / thêm / xóa.
 * - Bật/tắt "Kiểu chữ riêng" để tùy chỉnh kiểu chữ độc lập cho riêng đoạn đó (không bị ảnh hưởng bởi tab Kiểu chữ chung).
 */
export function CueInspector({
  cues,
  selectedId,
  readOnly,
  actions,
  globalStyle,
  onSelect,
  onSeek,
  onPlayFrom,
  onStyleChange,
}: {
  cues: readonly Cue[];
  selectedId: string | null;
  readOnly: boolean;
  actions: CueActions;
  globalStyle: VideoStyle;
  onSelect: (id: string) => void;
  onSeek: (index: number) => void;
  onPlayFrom: (index: number) => void;
  onStyleChange: (id: string, style: VideoStyle | undefined) => void;
}) {
  const t = useT();
  const l = t.video.editor.list;
  const ins = t.video.editor.inspector;
  const index = cues.findIndex((c) => c.id === selectedId);
  const cue = index >= 0 ? cues[index]! : null;

  if (!cue) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="flex size-10 items-center justify-center rounded-full bg-muted/60 text-muted-foreground">
          <MousePointerClick className="size-5" />
        </div>
        <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">{ins.pickHint}</p>
        {cues.length > 0 ? (
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => {
              onSelect(cues[0]!.id);
              onSeek(0);
            }}
          >
            {ins.pickFirst}
          </Button>
        ) : null}
      </div>
    );
  }

  const n = index + 1;
  const trackNum = (cue.flags.track ?? 0) + 1;
  const customStyle = cue.flags.style;
  const hasCustom = Boolean(customStyle);

  const stepTo = (nextIndex: number) => {
    const target = cues[nextIndex];
    if (!target) return;
    onSelect(target.id);
    onSeek(nextIndex);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="cue-inspector">
      {/* Thanh điều hướng & thông tin đoạn đang chọn */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/15 px-3 py-2">
        <div className="flex items-center gap-1">
          <Button type="button" size="icon-sm" variant="ghost" className="size-6" disabled={index <= 0} aria-label={ins.prev} onClick={() => stepTo(index - 1)}>
            <ChevronLeft className="size-3.5" />
          </Button>
          <span className="min-w-14 text-center font-mono text-xs font-semibold tabular-nums">
            #{n} / {cues.length}
          </span>
          <Badge variant="outline" className="h-5 px-1.5 font-mono text-[10px]">
            T{trackNum}
          </Badge>
          <Button type="button" size="icon-sm" variant="ghost" className="size-6" disabled={index >= cues.length - 1} aria-label={ins.next} onClick={() => stepTo(index + 1)}>
            <ChevronRight className="size-3.5" />
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 px-2 font-mono text-xs text-muted-foreground" aria-label={fmt(l.playFrom, { n })} onClick={() => onPlayFrom(index)}>
            <Play className="size-3" />
            {formatCueTime(cue.startMs)} – {formatCueTime(cue.endMs)}
          </Button>
          {hasCustom ? (
            <Badge className="h-5 gap-1 bg-amber-500/15 px-1.5 text-[10px] text-amber-600 hover:bg-amber-500/20 dark:text-amber-400" data-testid="cue-custom-style-badge">
              <Sparkles className="size-2.5" />
              {ins.customStyleBadge}
            </Badge>
          ) : null}
          {cue.flags.untranslated ? <Badge variant="secondary">{l.untranslated}</Badge> : null}
          {cue.flags.fast ? <Badge variant="secondary">{l.fast}</Badge> : null}
        </div>
      </div>

      {/* Nội dung cuộn của đoạn đang chọn */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3.5">
        {/* Sửa nội dung chữ */}
        <div className="space-y-2">
          <div className="hidden grid-cols-2 gap-2 text-[11px] font-medium text-muted-foreground sm:grid" aria-hidden>
            <span>{l.source}</span>
            <span>{l.target}</span>
          </div>
          <CueFields cue={cue} number={n} readOnly={readOnly} actions={actions} />
        </div>

        {/* Công cụ mốc thời gian, tách, gộp, thêm, xóa */}
        {!readOnly ? <CueTools cue={cue} number={n} isLast={index === cues.length - 1} actions={actions} /> : null}

        <Separator />

        {/* Tùy chỉnh kiểu chữ riêng cho đoạn phụ đề này */}
        <div className="space-y-3" data-testid="cue-custom-style-section">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Sparkles className={hasCustom ? 'size-3.5 text-amber-500' : 'size-3.5 text-muted-foreground'} />
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{ins.customStyle}</h3>
            </div>
            <div className="flex items-center gap-2">
              {hasCustom && !readOnly ? (
                <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => onStyleChange(cue.id, undefined)}>
                  <RotateCcw className="size-3" />
                  {ins.resetToGlobal}
                </Button>
              ) : null}
              <Switch
                id="cue-custom-style-switch"
                aria-label={ins.customStyleToggle}
                disabled={readOnly}
                checked={hasCustom}
                onCheckedChange={(checked) => {
                  if (checked) onStyleChange(cue.id, structuredClone(globalStyle));
                  else onStyleChange(cue.id, undefined);
                }}
              />
            </div>
          </div>

          <p className="text-[11px] leading-relaxed text-muted-foreground">{hasCustom ? ins.customStyleOnHint : ins.customStyleOffHint}</p>

          {hasCustom && customStyle ? (
            <div className={readOnly ? 'pointer-events-none opacity-60' : undefined}>
              <StylePanel style={customStyle} status="saved" hideHeader onChange={(next) => onStyleChange(cue.id, next)} />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
