'use client';

import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

/** Các hàng điều khiển lặp lại trong những bảng cấu hình của overlay. */

export type Option<T extends string> = { value: T; label: string; disabled?: boolean };

export function SelectField<T extends string>({
  label,
  value,
  onChange,
  options,
  hint,
  layout = 'stack',
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: ReadonlyArray<Option<T>>;
  hint?: string;
  layout?: 'stack' | 'row';
}) {
  if (layout === 'row') {
    return (
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[minmax(8.5rem,38%)_1fr] sm:items-center sm:gap-3">
        <Label className="text-xs font-normal text-muted-foreground">{label}</Label>
        <div className="min-w-0 space-y-1">
          <Select value={value} onValueChange={(v) => onChange(v as T)}>
            <SelectTrigger className="h-8 w-full text-xs" aria-label={label}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((o) => (
                <SelectItem key={o.value} value={o.value} disabled={o.disabled}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <Select value={value} onValueChange={(v) => onChange(v as T)}>
        <SelectTrigger className="w-full" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function SwitchRow({
  id,
  label,
  hint,
  checked,
  onChange,
  layout = 'stack',
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  layout?: 'stack' | 'row';
}) {
  if (layout === 'row') {
    return (
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[minmax(8.5rem,38%)_1fr] sm:items-center sm:gap-3">
        <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
          {label}
        </Label>
        <div className="min-w-0 space-y-1">
          <div className="flex items-center">
            <Switch id={id} checked={checked} onCheckedChange={onChange} />
          </div>
          {hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={id}>{label}</Label>
        <Switch id={id} checked={checked} onCheckedChange={onChange} />
      </div>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
