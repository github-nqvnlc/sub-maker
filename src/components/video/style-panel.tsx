'use client';

import { RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { SelectField, SwitchRow } from '@/components/overlay/fields';
import { SliderField } from '@/components/overlay/slider-field';
import { ColorField } from '@/components/shared/color-field';
import { useT } from '@/lib/i18n/client';
import { FONT_FAMILIES, FONT_LABELS, hasWeight } from '@/lib/overlay/fonts';
import type { StyleSaveStatus } from '@/lib/video/style-store';
import {
  DEFAULT_VIDEO_STYLE,
  DISPLAYS,
  normalizeStyle,
  STYLE_ALIGNS,
  STYLE_ANCHOR_Y,
  STYLE_ANCHORS,
  STYLE_ENTERS,
  STYLE_LIMITS,
  STYLE_SYNCS,
  STYLE_WEIGHTS,
  STYLE_WORD_EFFECTS_OF,
  type VideoStyle,
} from '@/lib/video/style';

type WeightKey = '400' | '600' | '700' | '800';

/** Kiểu chữ, chế độ hiển thị và vị trí của phụ đề trên video (spec 006, US4; FR-026..FR-029, FR-031). */
export function StylePanel({
  style,
  status,
  onChange,
  hideHeader = false,
}: {
  style: VideoStyle;
  status: StyleSaveStatus;
  onChange: (style: VideoStyle) => void;
  hideHeader?: boolean;
}) {
  const t = useT();
  const e = t.video.editor;
  const s = e.style;
  const o = t.overlay;
  const { font, sourceLine, stroke, shadow, box } = style;
  const textSwatches = [
    { value: '#FFFFFF', label: o.swatches.white },
    { value: '#FFE600', label: o.swatches.yellow },
    { value: '#000000', label: o.swatches.black },
  ];
  const saveText = { saved: e.save.saved, pending: e.save.dirty, saving: e.save.saving, error: null }[status];
  const highlights = [
    { value: '#FFE600', label: o.swatches.yellow },
    { value: '#00FF66', label: o.swatches.neonGreen },
    { value: '#FF4500', label: o.swatches.orange },
    { value: '#FF8AC4', label: o.swatches.pink },
  ];
  /** Đổi chế độ hoặc hiệu ứng: tổ hợp không hợp được đưa về mặc định của chế độ; báo khi hiệu ứng người dùng đã chọn bị thay. */
  const applyEffects = (next: VideoStyle) => {
    const r = normalizeStyle(next);
    // chế độ Karaoke tự khóa một lựa chọn duy nhất nên rời Karaoke không coi là ghi đè lựa chọn hiệu ứng từ của người dùng
    const userPickedWordEffect = STYLE_WORD_EFFECTS_OF[style.sync].length > 1 && style.wordEffect !== 'none';
    if (r.changed.includes('enter') || (r.changed.includes('wordEffect') && userPickedWordEffect)) toast.info(o.configAdjusted);
    onChange(r.style);
  };
  const usesDuration = (style.sync !== 'word' && style.enter !== 'cut') || style.wordEffect === 'pop' || style.wordEffect === 'solo';
  const usesHighlight = style.sync === 'karaoke' || (style.sync !== 'word' && style.enter === 'glow');
  /** Đè cả kiểu của việc và kiểu gần nhất của Project nên phải hoàn tác được. */
  const reset = () => {
    const before = style;
    if (JSON.stringify(before) === JSON.stringify(DEFAULT_VIDEO_STYLE)) return;
    onChange(structuredClone(DEFAULT_VIDEO_STYLE));
    toast.success(s.resetDone, { action: { label: e.tools.undo, onClick: () => onChange(before) } });
  };

  return (
    <section className="space-y-3" aria-labelledby={hideHeader ? undefined : 'video-style-title'}>
      {hideHeader ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="video-style-title" className="text-sm font-semibold">
            {s.title}
          </h2>
          {saveText ? (
            <span role="status" className="ml-auto text-xs text-muted-foreground" data-testid="style-save-status">
              {saveText}
            </span>
          ) : null}
          <Button size="sm" variant="outline" className={saveText ? 'h-7 text-xs' : 'ml-auto h-7 text-xs'} onClick={reset}>
            <RotateCcw className="size-3.5" />
            {s.reset}
          </Button>
        </div>
      )}
      <Card>
        <CardContent className="space-y-3 p-3.5">
          <SelectField layout="row" label={s.display} value={style.display} onChange={(display) => onChange({ ...style, display })} options={DISPLAYS.map((d) => ({ value: d, label: s.displays[d] }))} />

          <Separator />
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{o.textGroup}</h3>
          <div className="space-y-2.5">
            <SelectField
              layout="row"
              label={o.font}
              value={font.family}
              onChange={(family) => onChange({ ...style, font: { ...font, family, weight: hasWeight(family, font.weight) ? font.weight : 700 } })}
              options={FONT_FAMILIES.map((f) => ({ value: f, label: FONT_LABELS[f] }))}
            />
            <SelectField
              layout="row"
              label={o.fontWeight}
              value={String(font.weight) as WeightKey}
              onChange={(w) => onChange({ ...style, font: { ...font, weight: Number(w) as VideoStyle['font']['weight'] } })}
              options={STYLE_WEIGHTS.map((w) => {
                const key = String(w) as WeightKey;
                const ok = hasWeight(font.family, w);
                return { value: key, label: ok ? s.weights[key] : `${s.weights[key]} (${o.weightMissing})`, disabled: !ok };
              })}
            />
            <SliderField layout="row" id="vs-size" label={o.fontSize} value={font.size} {...STYLE_LIMITS.size} unit=" px" hint={s.sizeHint} onChange={(size) => onChange({ ...style, font: { ...font, size } })} />
            <ColorField layout="row" id="vs-color" label={o.textColor} value={style.color} swatches={textSwatches} onChange={(color) => onChange({ ...style, color })} />
          </div>

          {style.display === 'bilingual' ? (
            <>
              <Separator />
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{s.sourceGroup}</h3>
              <div className="space-y-2.5">
                <SliderField layout="row" id="vs-source-size" label={s.sourceSize} value={sourceLine.size} {...STYLE_LIMITS.size} unit=" px" onChange={(size) => onChange({ ...style, sourceLine: { ...sourceLine, size } })} />
                <ColorField layout="row" id="vs-source-color" label={s.sourceColor} value={sourceLine.color} swatches={textSwatches} onChange={(color) => onChange({ ...style, sourceLine: { ...sourceLine, color } })} />
                <SliderField layout="row" id="vs-source-opacity" label={s.sourceOpacity} value={sourceLine.opacity} {...STYLE_LIMITS.opacity} unit="%" onChange={(opacity) => onChange({ ...style, sourceLine: { ...sourceLine, opacity } })} />
              </div>
            </>
          ) : null}

          <Separator />
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{o.decorGroup}</h3>
          <div className="space-y-2.5">
            <SwitchRow layout="row" id="vs-stroke" label={o.stroke} checked={stroke.enabled} onChange={(enabled) => onChange({ ...style, stroke: { ...stroke, enabled } })} />
            {stroke.enabled ? (
              <>
                <ColorField layout="row" id="vs-stroke-color" label={o.strokeColor} value={stroke.color} onChange={(color) => onChange({ ...style, stroke: { ...stroke, color } })} />
                <SliderField layout="row" id="vs-stroke-width" label={o.strokeWidth} value={stroke.width} {...STYLE_LIMITS.strokeWidth} unit=" px" onChange={(width) => onChange({ ...style, stroke: { ...stroke, width } })} />
              </>
            ) : null}
            <SwitchRow layout="row" id="vs-shadow" label={o.shadow} checked={shadow.enabled} onChange={(enabled) => onChange({ ...style, shadow: { ...shadow, enabled } })} />
            {shadow.enabled ? (
              <>
                <ColorField layout="row" id="vs-shadow-color" label={o.shadowColor} value={shadow.color} onChange={(color) => onChange({ ...style, shadow: { ...shadow, color } })} />
                <SliderField layout="row" id="vs-shadow-blur" label={o.shadowBlur} value={shadow.blur} {...STYLE_LIMITS.shadowBlur} unit=" px" onChange={(blur) => onChange({ ...style, shadow: { ...shadow, blur } })} />
                <SliderField layout="row" id="vs-shadow-distance" label={s.shadowDistance} value={shadow.distance} {...STYLE_LIMITS.shadowDistance} unit=" px" onChange={(distance) => onChange({ ...style, shadow: { ...shadow, distance } })} />
                <SliderField layout="row" id="vs-shadow-opacity" label={s.shadowOpacity} value={shadow.opacity} {...STYLE_LIMITS.opacity} unit="%" onChange={(opacity) => onChange({ ...style, shadow: { ...shadow, opacity } })} />
              </>
            ) : null}
            <SwitchRow layout="row" id="vs-box" label={o.box} hint={s.boxHint} checked={box.enabled} onChange={(enabled) => onChange({ ...style, box: { ...box, enabled } })} />
            {box.enabled ? (
              <>
                <ColorField layout="row" id="vs-box-color" label={o.boxColor} value={box.color} onChange={(color) => onChange({ ...style, box: { ...box, color } })} />
                <SliderField layout="row" id="vs-box-opacity" label={o.boxOpacity} value={box.opacity} {...STYLE_LIMITS.opacity} unit="%" onChange={(opacity) => onChange({ ...style, box: { ...box, opacity } })} />
                <SliderField layout="row" id="vs-box-radius" label={o.boxRadius} value={box.radius} {...STYLE_LIMITS.boxRadius} unit=" px" onChange={(radius) => onChange({ ...style, box: { ...box, radius } })} />
              </>
            ) : null}
          </div>

          <Separator />
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{o.effectsTitle}</h3>
          <div className="space-y-2.5">
            <SelectField layout="row" label={o.sync} value={style.sync} onChange={(sync) => applyEffects({ ...style, sync })} options={STYLE_SYNCS.map((x) => ({ value: x, label: s.syncs[x] }))} />
            {STYLE_WORD_EFFECTS_OF[style.sync].length > 1 ? (
              <SelectField
                layout="row"
                label={o.wordEffect}
                value={style.wordEffect}
                onChange={(wordEffect) => applyEffects({ ...style, wordEffect })}
                options={STYLE_WORD_EFFECTS_OF[style.sync].map((w) => ({ value: w, label: s.wordEffects[w] }))}
              />
            ) : null}
            {style.sync !== 'word' ? (
              <SelectField layout="row" label={o.enter} value={style.enter} onChange={(enter) => applyEffects({ ...style, enter })} options={STYLE_ENTERS.map((x) => ({ value: x, label: s.enters[x] }))} />
            ) : null}
            {usesDuration ? (
              <SliderField layout="row" id="vs-effect-ms" label={o.effectMs} value={style.effectMs} {...STYLE_LIMITS.effectMs} step={10} unit=" ms" hint={s.effectHint} onChange={(effectMs) => onChange({ ...style, effectMs })} />
            ) : null}
            {usesHighlight ? (
              <ColorField layout="row" id="vs-highlight" label={o.highlightColor} value={style.highlightColor} swatches={highlights} onChange={(highlightColor) => onChange({ ...style, highlightColor })} />
            ) : null}
          </div>
          {style.sync !== 'cue' ? (
            <p className="text-[11px] text-muted-foreground">
              {s.wordNote}
              {style.display === 'bilingual' ? ` ${s.bilingualNote}` : null}
            </p>
          ) : null}

          <Separator />
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{o.positionTitle}</h3>
          <div className="space-y-2.5">
            <SelectField
              layout="row"
              label={o.anchor}
              value={style.position.anchor}
              onChange={(anchor) => onChange({ ...style, position: { anchor, y: STYLE_ANCHOR_Y[anchor] } })}
              options={STYLE_ANCHORS.map((a) => ({ value: a, label: o.anchors[a] }))}
            />
            <SelectField layout="row" label={o.align} value={style.align} onChange={(align) => onChange({ ...style, align })} options={STYLE_ALIGNS.map((a) => ({ value: a, label: o.aligns[a] }))} />
            <SliderField layout="row" id="vs-y" label={o.y} value={style.position.y} {...STYLE_LIMITS.y} unit="%" onChange={(y) => onChange({ ...style, position: { ...style.position, y } })} />
            <SliderField layout="row" id="vs-width" label={o.maxWidth} value={style.maxWidthPct} {...STYLE_LIMITS.maxWidthPct} unit="%" onChange={(maxWidthPct) => onChange({ ...style, maxWidthPct })} />
          </div>
        </CardContent>
      </Card>
    </section>
  );
}
