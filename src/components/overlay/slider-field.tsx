'use client';

import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';

/** Hàng thanh trượt: nhãn bên trái, giá trị bên phải, thanh trượt bên dưới. */
export function SliderField({
  id,
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  unit = '',
  hint,
  disabled,
  layout = 'stack',
}: {
  id: string;
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  hint?: string;
  disabled?: boolean;
  layout?: 'stack' | 'row';
}) {
  if (layout === 'row') {
    return (
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[minmax(8.5rem,38%)_1fr] sm:items-center sm:gap-3">
        <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
          {label}
        </Label>
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2.5">
            <Slider
              id={id}
              className="flex-1"
              min={min}
              max={max}
              step={step}
              value={[value]}
              disabled={disabled}
              aria-label={label}
              onValueChange={([v]) => {
                if (v !== undefined) onChange(v);
              }}
            />
            <span className="w-14 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
              {value}
              {unit}
            </span>
          </div>
          {hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex justify-between">
        <Label htmlFor={id}>{label}</Label>
        <span className="text-sm tabular-nums text-muted-foreground">
          {value}
          {unit}
        </span>
      </div>
      <Slider
        id={id}
        min={min}
        max={max}
        step={step}
        value={[value]}
        disabled={disabled}
        aria-label={label}
        onValueChange={([v]) => {
          if (v !== undefined) onChange(v);
        }}
      />
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
