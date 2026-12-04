'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { MonitorPlay, Pause, Play, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { fmtDuration } from '@/lib/format';
import { useSafeZoneHits } from '@/lib/hooks/use-safe-zones';
import { useSubtitleCanvas } from '@/lib/hooks/use-subtitle-canvas';
import type { VideoJobDetailDto } from '@/lib/hooks/use-video';
import { useT } from '@/lib/i18n/client';
import { fmt } from '@/lib/i18n/fmt';
import { isVerticalFrame, SAFE_PLATFORMS, SAFE_ZONES, type SafePlatform } from '@/lib/video/safe-zones';
import type { VideoStyle } from '@/lib/video/style';
import { localVideoUrl } from '@/lib/video/upload-client';
import type { Cue, VideoMedia } from '@/lib/video/types';
import { cn } from '@/lib/utils';

type SourceKind = 'local' | 'preview' | 'source' | 'audio';
type Source = { kind: SourceKind; url: string };

/**
 * Khung xem trước của trình biên tập (spec 006, FR-022; US2 kịch bản 7): video có phụ đề nổi. Thứ tự nguồn phát: tệp trên máy → bản
 * xem trước → video nguồn → chỉ âm thanh; nguồn lỗi thì chuyển sang nguồn kế tiếp. Một phần tử `<video>` phát cả âm thanh nên mốc
 * đang phát không đổi khi đổi nguồn.
 */
export function VideoPreview({
  job,
  media,
  cues,
  style,
  mediaRef,
}: {
  job: VideoJobDetailDto;
  media: VideoMedia;
  cues: readonly Cue[];
  /** kiểu đang chỉnh (có thể chưa lưu) */
  style: VideoStyle;
  mediaRef: React.RefObject<HTMLVideoElement | null>;
}) {
  const t = useT();
  const p = t.video.editor.preview;
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lastTime = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [playFailed, setPlayFailed] = useState(false);
  // tệp trên máy, nếu video được chọn trong phiên này và trình duyệt phát được (hoặc đang chờ đo từ định dạng trình duyệt hỗ trợ)
  const canTryLocal = media.browserPlayable || (media.videoCodec === 'pending' && ['mp4', 'm4v', 'mov', 'webm'].includes(job.ext));
  const local = useMemo(() => (canTryLocal ? localVideoUrl(job.id) : null), [canTryLocal, job.id]);
  const { fonts } = useSubtitleCanvas({ boxRef, canvasRef, mediaRef, style, cues });
  // vùng an toàn chỉ là lựa chọn của khung xem trước trên video dọc, không lưu và không vào video xuất ra
  const vertical = isVerticalFrame(media.width, media.height);
  const [zone, setZone] = useState<SafePlatform | 'none'>('none');
  const platform = vertical && zone !== 'none' ? zone : null;
  const hits = useSafeZoneHits(platform, style, cues, fonts);

  const alive = job.sourceState === 'ready' || job.sourceState === 'checking';
  const sources = useMemo(() => {
    const url = (kind: Exclude<SourceKind, 'local'>) => `/api/video/jobs/${job.id}/media?kind=${kind}`;
    const list: Source[] = [];
    if (local) list.push({ kind: 'local', url: local });
    if (job.previewState === 'ready') list.push({ kind: 'preview', url: url('preview') });
    if (alive && media.browserPlayable) list.push({ kind: 'source', url: url('source') });
    if (alive || (job.sourceState === 'uploading' && job.clientAudio)) list.push({ kind: 'audio', url: url('audio') });
    return list;
  }, [job.id, job.previewState, job.sourceState, job.clientAudio, alive, media.browserPlayable, local]);
  // lỗi phát được nhớ theo trạng thái video nguồn: tải lại video thì thử lại từ đầu
  const failKey = (url: string) => `${job.sourceState}:${url}`;
  const source = sources.find((s) => !failed.has(failKey(s.url))) ?? null;

  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    const onTime = () => {
      // đang đổi nguồn thì đồng hồ về 0: giữ mốc cũ để khôi phục
      if (el.readyState > 0) {
        lastTime.current = el.currentTime;
        setCurrent(el.currentTime);
      }
    };
    const onLoaded = () => {
      setLoading(false);
      if (lastTime.current > 0 && Math.abs(el.currentTime - lastTime.current) > 0.5) el.currentTime = lastTime.current;
    };
    const onStart = () => setLoading(true);
    const onPlay = () => {
      setPlaying(true);
      setPlayFailed(false);
    };
    const onPause = () => setPlaying(false);
    const events: Array<[string, () => void]> = [
      ['timeupdate', onTime],
      ['seeked', onTime],
      ['loadedmetadata', onLoaded],
      ['loadstart', onStart],
      ['play', onPlay],
      ['pause', onPause],
      ['ended', onPause],
      ['emptied', onPause],
    ];
    for (const [name, fn] of events) el.addEventListener(name, fn);
    if (el.readyState > 0) onLoaded();
    return () => {
      for (const [name, fn] of events) el.removeEventListener(name, fn);
    };
  }, [mediaRef]);

  const url = source?.url ?? null;
  const toggle = () => {
    const el = mediaRef.current;
    if (!el || !url) return;
    if (el.paused) void el.play().catch(() => setPlayFailed(true));
    else el.pause();
  };
  const duration = media.durationMs / 1000;
  const note = !source
    ? job.sourceState === 'uploading'
      ? p.notReady
      : !alive
        ? p.gone
        : null
    : source.kind === 'audio'
      ? job.sourceState === 'uploading'
        ? p.audioWhileUploading
        : job.previewState === 'pending'
          ? p.audioWhilePreview
          : p.audioOnly
      : null;
  const broken = (!source && alive) || playFailed;

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-background/40" aria-labelledby="video-preview-title">
      {/* Thanh tiêu đề Program Monitor kiểu Premiere */}
      <div className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <MonitorPlay className="size-3.5 shrink-0 text-muted-foreground" />
          <h2 id="video-preview-title" className="text-xs font-semibold tracking-wide">
            {p.title}
          </h2>
          <span className="hidden text-[11px] tabular-nums text-muted-foreground sm:inline">
            {media.width}×{media.height}
          </span>
        </div>

        {vertical ? (
          <div className="flex items-center gap-1.5" title={p.safeZoneHint}>
            <span className="hidden text-[11px] text-muted-foreground sm:inline">{p.safeZone}:</span>
            <Select value={zone} onValueChange={(v) => setZone(v as SafePlatform | 'none')}>
              <SelectTrigger className="h-7 w-auto min-w-28 text-xs" aria-label={p.safeZone}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(['none', ...SAFE_PLATFORMS] as const).map((z) => (
                  <SelectItem key={z} value={z}>
                    {p.safeZones[z]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>

      {/* Khung nền tối hiển thị video (Program Monitor stage) */}
      <div className="relative flex min-h-56 flex-1 items-center justify-center overflow-hidden bg-zinc-950/90 p-3">
        <div
          ref={boxRef}
          className="relative max-h-[38dvh] w-full overflow-hidden rounded-sm border border-white/10 bg-black shadow-lg lg:max-h-full"
          style={{
            aspectRatio: `${media.width} / ${media.height}`,
            width: 'auto',
            height: '100%',
            maxWidth: '100%',
          }}
        >
          <video
            ref={mediaRef}
            src={url ?? undefined}
            preload="auto"
            playsInline
            data-testid="video-preview-media"
            data-kind={source?.kind ?? 'none'}
            className="absolute inset-0 size-full object-contain"
            onError={() => {
              if (url) setFailed((old) => new Set(old).add(failKey(url)));
            }}
          />
          <canvas ref={canvasRef} role="img" aria-label={p.label} data-testid="video-preview-canvas" data-fonts={fonts} className={cn('pointer-events-none absolute inset-0 size-full', fonts !== 'ready' && 'opacity-40')} />
          {platform ? (
            <div aria-hidden className="pointer-events-none absolute inset-0" data-testid="video-safe-zones">
              {SAFE_ZONES[platform].map((z) => (
                <div
                  key={`${z.x}-${z.y}`}
                  className="absolute border border-dashed border-destructive bg-destructive/25"
                  style={{ left: `${z.x}%`, top: `${z.y}%`, width: `${z.width}%`, height: `${z.height}%` }}
                />
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {/* Thông báo trạng thái / vùng an toàn (chỉ hiện khi có) */}
      {(source && loading) || note || broken || fonts !== 'ready' || Boolean(platform) ? (
        <div className="shrink-0 space-y-0.5 border-t bg-muted/15 px-3 py-1.5 text-[11px]">
          {source && loading ? (
            <p role="status" className="text-muted-foreground">
              {p.loading}
            </p>
          ) : null}
          {note ? (
            <p role="status" className="text-muted-foreground">
              {note}
            </p>
          ) : null}
          {broken ? (
            <p role="alert" className="text-destructive">
              {p.playError}
            </p>
          ) : null}
          {fonts === 'loading' ? (
            <p role="status" className="text-muted-foreground">
              {t.overlay.previewLoading}
            </p>
          ) : null}
          {fonts === 'error' ? (
            <p role="alert" className="text-destructive">
              {p.fontError}
            </p>
          ) : null}
          {platform && fonts !== 'error' ? (
            hits === null ? (
              <p role="status" className="text-muted-foreground">
                {p.safeZoneChecking}
              </p>
            ) : hits.length > 0 ? (
              <p role="alert" className="flex items-center gap-1.5 text-destructive" data-testid="safe-zone-warning">
                <ShieldAlert className="size-3.5 shrink-0" />
                <span>{fmt(p.safeZoneHit, { platform: p.safeZones[platform], count: hits.length, cues: hits.slice(0, 10).join(', ') + (hits.length > 10 ? '…' : '') })}</span>
              </p>
            ) : (
              <p role="status" className="text-muted-foreground">
                {fmt(p.safeZoneClear, { platform: p.safeZones[platform] })}
              </p>
            )
          ) : null}
        </div>
      ) : null}

      {/* Thanh điều khiển phát (Transport bar) */}
      <div className="flex shrink-0 items-center gap-2.5 border-t bg-muted/20 px-3 py-2">
        <Button size="icon-sm" onClick={toggle} disabled={!source} aria-label={playing ? t.player.pause : t.player.play} data-testid="video-play">
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </Button>
        <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground" data-testid="video-time">
          {fmtDuration(current * 1000)} / {fmtDuration(media.durationMs)}
        </span>
        <Slider
          className="flex-1"
          min={0}
          max={Math.max(duration, 0.001)}
          step={0.1}
          value={[Math.min(current, duration)]}
          disabled={!source}
          onValueChange={([v]) => {
            const el = mediaRef.current;
            if (el && v !== undefined) {
              el.currentTime = v;
              lastTime.current = v;
              setCurrent(v);
            }
          }}
          aria-label={t.player.seek}
        />
      </div>
    </section>
  );
}
