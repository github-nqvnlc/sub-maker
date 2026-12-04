'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { FileVideo, HardDrive, Loader2, Pause, Play, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { FileDropzone } from '@/components/shared/file-dropzone';
import { ApiError, api, apiDelete, apiPost } from '@/lib/api-client';
import { fmtBytes, fmtDuration } from '@/lib/format';
import { useLiveUpload, useUploadVersion, videoKeys, type VideoJobDto, type VideoTabDto } from '@/lib/hooks/use-video';
import { useFormat, useT } from '@/lib/i18n/client';
import { fmt } from '@/lib/i18n/fmt';
import { fingerprintFile } from '@/lib/video/fingerprint';
import { abortClientAudioJob, canExtractClientAudio, clearClientAudioJob, extractClientAudio, trackClientAudioJob } from '@/lib/video/client-audio';
import { DIRECTIONS, VIDEO_EXTENSIONS, type Direction } from '@/lib/video/types';
import { rememberLocalVideo, uploadRegistry, VideoUpload } from '@/lib/video/upload-client';

const ACCEPT = VIDEO_EXTENSIONS.map((e) => `.${e}`).join(',');
const extensionOk = (name: string): boolean => (VIDEO_EXTENSIONS as readonly string[]).includes(/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '');
const errorText = (e: unknown, fallback: string): string => (e instanceof ApiError ? e.message : fallback);
const receivedPercent = (job: VideoJobDto): number => (job.upload ? Math.floor((job.upload.receivedBytes / Math.max(1, job.upload.sizeBytes)) * 100) : 0);

type UploadStateResponse = { id: string; partSize: number; partCount: number; parts: number[] };

function useRefreshUploads(projectId: string) {
  const qc = useQueryClient();
  return async () => {
    await qc.invalidateQueries({ queryKey: videoKeys.jobs(projectId) });
    await qc.invalidateQueries({ queryKey: videoKeys.tab(projectId) });
  };
}

/** Bắt đầu hoặc tiếp tục gửi tệp của một việc; lượt tải sống tiếp khi rời tab. */
export function useStartUpload(projectId: string) {
  const t = useT();
  const qc = useQueryClient();
  const refresh = useRefreshUploads(projectId);
  return (jobId: string, file: File, upload: { id: string; partSize: number; partCount: number }, received: number[] = []) => {
    const live = new VideoUpload({ uploadId: upload.id, file, partSize: upload.partSize, partCount: upload.partCount, received });
    uploadRegistry.add(jobId, live);
    rememberLocalVideo(jobId, file);
    let phase = live.getSnapshot().phase;
    live.subscribe(() => {
      const snap = live.getSnapshot();
      if (snap.phase === phase) return;
      phase = snap.phase;
      // máy chủ có thể đã bỏ việc (tệp ghép không khớp, phiên đóng): báo ngay vì hàng tiến độ có thể biến mất
      if (phase === 'failed') {
        toast.error(snap.error?.message ?? t.video.upload.failed);
        void refresh();
      }
      if (phase !== 'done') return;
      uploadRegistry.remove(jobId);
      toast.success(t.video.upload.done);
      void qc.invalidateQueries({ queryKey: videoKeys.job(jobId) });
      void refresh();
    });
    live.start();
  };
}

/** Một video đang được gửi từ thẻ trình duyệt này: tiến độ, tốc độ, thời gian còn lại, tạm dừng, tiếp tục, hủy (FR-005, FR-006). */
export function LiveUpload({ projectId, job }: { projectId: string; job: VideoJobDto }) {
  const t = useT();
  const refresh = useRefreshUploads(projectId);
  const snap = useLiveUpload(job.id);
  const [confirming, setConfirming] = useState(false);
  if (!snap) return null;
  const u = t.video.upload;
  const phase = snap.phase === 'paused' ? u.paused : snap.phase === 'completing' || snap.phase === 'done' ? u.completing : snap.phase === 'failed' ? u.failed : u.uploading;
  const code = snap.error?.code;
  const problem = snap.needsLogin ? u.loginNeeded : !snap.error ? null : code === 'NETWORK' ? u.networkError : (snap.error.message ?? u.unexpectedError);

  return (
    <div className="space-y-2" data-testid="video-live-upload">
      <p className="truncate text-sm font-medium" title={job.fileName}>
        {job.fileName}
      </p>
      <div className="flex items-center gap-2">
        <Progress value={snap.percent} className="h-1.5 flex-1" aria-label={u.progressLabel} />
        <span className="text-xs tabular-nums text-muted-foreground">{snap.percent}%</span>
      </div>
      <p className="text-xs tabular-nums text-muted-foreground">
        {/* chỉ tên giai đoạn được đọc to: số liệu đổi liên tục */}
        <span role="status">{phase}</span> · {fmtBytes(snap.sentBytes)} / {fmtBytes(snap.totalBytes)}
        {snap.bytesPerSecond !== null ? ` · ${fmt(u.speed, { speed: (snap.bytesPerSecond / 1048576).toFixed(1) })}` : null}
        {snap.remainingMs !== null ? ` · ${fmt(u.remaining, { time: fmtDuration(snap.remainingMs) })}` : null}
      </p>
      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1">
        {snap.phase === 'uploading' ? (
          <Button size="sm" variant="outline" onClick={() => uploadRegistry.get(job.id)?.pause()}>
            <Pause className="size-3.5" />
            {u.pause}
          </Button>
        ) : null}
        {snap.phase === 'paused' ? (
          <Button size="sm" variant="outline" onClick={() => uploadRegistry.get(job.id)?.resume()}>
            <Play className="size-3.5" />
            {u.resume}
          </Button>
        ) : null}
        {snap.phase === 'failed' ? (
          // bỏ lượt gửi hỏng nhưng giữ phần đã tải: việc chuyển sang "đang tải dở" để chọn lại tệp
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              uploadRegistry.remove(job.id);
              void refresh();
            }}
          >
            {u.pickAgain}
          </Button>
        ) : null}
        <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>
          {u.cancel}
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={u.cancelTitle}
        description={
          <>
            <p className="font-medium text-foreground">{fmt(u.cancelCount, { size: fmtBytes(snap.totalBytes) })}</p>
            <p className="break-all">{job.fileName}</p>
            <p>{u.cancelDesc}</p>
          </>
        }
        confirmLabel={u.cancelConfirm}
        onConfirm={async () => {
          abortClientAudioJob(job.id);
          const live = uploadRegistry.get(job.id);
          const uploadId = live?.uploadId ?? job.upload?.id;
          // giữ lượt tải (tạm dừng) tới khi máy chủ hủy xong, để việc không hiện lại ở mục "đang tải dở"
          live?.pause();
          try {
            if (uploadId) await apiDelete(`/api/video/uploads/${uploadId}`);
            uploadRegistry.remove(job.id);
            toast.success(u.cancelled);
          } catch (e) {
            toast.error(errorText(e, t.common.genericError));
          } finally {
            await refresh();
          }
        }}
      />
    </div>
  );
}

/** Việc tải dở (đã đóng trình duyệt hoặc tải lại trang): chọn lại đúng tệp để tải tiếp trong thời hạn giữ (FR-005). */
function UnfinishedUpload({ job, busy, error, onPick }: { job: VideoJobDto; busy: boolean; error: string | null; onPick: (file: File) => void }) {
  const t = useT();
  const fx = useFormat();
  const upload = job.upload!;
  const u = t.video.upload;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{fmt(u.unfinishedDesc, { name: job.fileName, size: fmtBytes(job.size), date: fx.dateTime(upload.expiresAt), percent: receivedPercent(job) })}</p>
      <FileDropzone accept={ACCEPT} label={`${u.resumePick}: ${job.fileName}`} inputLabel={`${u.resumePick}: ${job.fileName}`} title={u.resumePick} hint={job.fileName} buttonLabel={u.choose} icon={FileVideo} busy={busy} onPick={onPick} />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Thanh dung lượng gọn đặt trên thanh công cụ của không gian dịch video. */
export function VideoStorageMeter({ tab }: { tab: VideoTabDto }) {
  const t = useT();
  const u = t.video.upload;
  const pct = Math.min(100, ((tab.quota.usedBytes + tab.quota.reservedBytes) / Math.max(1, tab.quota.quotaBytes)) * 100);
  const retention = fmt(u.retention, { hours: tab.retention.sourceHours, days: tab.retention.idleDays, outputDays: tab.retention.outputDays });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" title={retention}>
      <div className="flex items-center gap-2">
        <HardDrive className="size-3.5 shrink-0" />
        <span className="tabular-nums" data-testid="upload-storage-used">
          {fmt(t.video.list.storage, { used: fmtBytes(tab.quota.usedBytes), quota: fmtBytes(tab.quota.quotaBytes) })}
          {tab.quota.reservedBytes > 0 ? ` ${fmt(t.video.list.storageReserved, { size: fmtBytes(tab.quota.reservedBytes) })}` : null}
        </span>
      </div>
      <Progress value={pct} className="h-1.5 w-24 shrink-0" aria-label={u.storageTitle} />
      <span className="hidden text-[11px] text-muted-foreground/80 xl:inline">{retention}</span>
    </div>
  );
}

/** Chọn video, hướng dịch và theo dõi việc tải lên (spec 006, US1). */
export function UploadPanel({ projectId, tab, jobs }: { projectId: string; tab: VideoTabDto; jobs: readonly VideoJobDto[] }) {
  const t = useT();
  const u = t.video.upload;
  const start = useStartUpload(projectId);
  const refresh = useRefreshUploads(projectId);
  useUploadVersion(); // lượt tải được thêm hoặc bỏ thì xếp lại hai danh sách
  const [file, setFile] = useState<File | null>(null);
  const [direction, setDirection] = useState<Direction>(tab.settings.direction);
  const [busy, setBusy] = useState(false);
  /** `jobId` rỗng: lỗi của biểu mẫu video mới */
  const [error, setError] = useState<{ jobId: string; text: string } | null>(null);
  const [other, setOther] = useState<{ file: File; job: VideoJobDto } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const pending = jobs.filter((j) => j.upload);
  const sending = pending.filter((j) => uploadRegistry.get(j.id));
  const unfinished = pending.filter((j) => !uploadRegistry.get(j.id));
  /** đã đủ số việc đang chạy: muốn dịch tệp khác phải bỏ bản đang tải dở */
  const full = tab.quota.activeJobs >= tab.quota.maxJobs;

  const problemOf = (f: File): string | null =>
    !extensionOk(f.name) ? u.badType : f.size === 0 ? u.emptyFile : f.size > tab.limits.maxBytes ? fmt(u.tooLarge, { size: fmtBytes(tab.limits.maxBytes) }) : null;

  function pick(f: File) {
    if (busy) return;
    const problem = problemOf(f);
    setError(problem ? { jobId: '', text: problem } : null);
    setFile(problem ? null : f);
  }

  /** Tải tiếp việc đã có bằng đúng tệp: hỏi máy chủ các phần đã nhận. */
  async function resumeJob(job: VideoJobDto, f: File, fingerprint: string) {
    const state = await api<UploadStateResponse>(`/api/video/uploads/${job.upload!.id}?size=${f.size}&fingerprint=${fingerprint}`);
    start(job.id, f, state, state.parts);
    toast.success(u.resumed);
  }

  async function startClientAudioFastPath(jobId: string, f: File) {
    const ctrl = trackClientAudioJob(jobId);
    const skip = () => apiPost(`/api/video/jobs/${jobId}/client-audio/skip`).catch(() => undefined);
    try {
      const extracted = await extractClientAudio(f, { signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      if (!extracted.ok) {
        await skip();
        return;
      }
      const fp = await fingerprintFile(extracted.blob);
      if (ctrl.signal.aborted) return;
      const session = await apiPost<{ id: string; partSize: number; partCount: number }>(`/api/video/jobs/${jobId}/client-audio`, {
        size: extracted.blob.size,
        fingerprint: fp,
        ext: extracted.ext,
        mime: extracted.mime,
      });
      const up = new VideoUpload({ uploadId: session.id, file: extracted.blob, partSize: session.partSize, partCount: session.partCount });
      const onAbort = () => up.cancel();
      ctrl.signal.addEventListener('abort', onAbort, { once: true });
      try {
        up.start();
        await up.running;
      } finally {
        ctrl.signal.removeEventListener('abort', onAbort);
      }
      if (ctrl.signal.aborted) return;
      if (up.getSnapshot().phase !== 'done') await skip();
      else void refresh();
    } catch {
      if (!ctrl.signal.aborted) await skip();
    } finally {
      clearClientAudioJob(jobId);
    }
  }

  async function createJob(f: File) {
    const fingerprint = await fingerprintFile(f);
    // chọn đúng tệp đang tải dở thì tải tiếp thay vì tạo việc mới
    const same = unfinished.find((j) => j.size === f.size && j.fingerprint === fingerprint);
    if (same) return resumeJob(same, f, fingerprint);
    const fastPath = canExtractClientAudio(f.name);
    const created = await apiPost<{ job: VideoJobDto; upload: { id: string; partSize: number; partCount: number } }>(`/api/projects/${projectId}/video/jobs`, {
      fileName: f.name,
      size: f.size,
      fingerprint,
      direction,
      clientAudio: fastPath,
    });
    start(created.job.id, f, created.upload);
    if (fastPath) void startClientAudioFastPath(created.job.id, f);
    toast.success(u.started);
  }

  async function run(jobId: string, action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      const text = errorText(e, t.common.genericError);
      // đã rời tab thì không còn chỗ hiện lỗi trong trang
      if (mounted.current) setError({ jobId, text });
      else toast.error(text);
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  function pickResume(job: VideoJobDto, f: File) {
    void run(job.id, async () => {
      const problem = problemOf(f);
      if (problem) throw new ApiError(422, 'VALIDATION', problem);
      const fingerprint = await fingerprintFile(f);
      // tệp được chọn có thể là của một bản tải dở khác
      const match = [job, ...unfinished].find((j) => j.size === f.size && j.fingerprint === fingerprint);
      if (!match) {
        setOther({ file: f, job });
        return;
      }
      await resumeJob(match, f, fingerprint);
    });
  }

  const formError = error && !unfinished.some((j) => j.id === error.jobId) ? error.text : null;

  return (
    <section className="shrink-0 border-b bg-card/50 p-3.5 sm:p-4" aria-labelledby="video-upload-title">
      <h2 id="video-upload-title" className="sr-only">
        {u.title}
      </h2>
      <div className="space-y-3">
        <FileDropzone
          variant="row"
          accept={ACCEPT}
          label={u.pick}
          inputLabel={u.pick}
          title={busy ? u.preparing : (file?.name ?? u.pick)}
          hint={file ? fmtBytes(file.size) : fmt(u.hint, { size: fmtBytes(tab.limits.maxBytes), minutes: tab.limits.maxMinutes })}
          buttonLabel={u.choose}
          icon={FileVideo}
          busy={busy}
          hasFile={!!file}
          truncateTitle
          onPick={pick}
        />

        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-xs font-medium text-muted-foreground">{u.direction}</span>
              <Select value={direction} onValueChange={(v) => setDirection(v as Direction)}>
                <SelectTrigger className="h-8 w-auto min-w-44 text-xs" aria-label={u.direction}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DIRECTIONS.map((d) => (
                    <SelectItem key={d} value={d}>
                      {u.directions[d]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {fmt(u.glossary, { n: tab.settings.glossary.length })}{' '}
              <a href="#video-glossary-title" className="underline underline-offset-4 hover:text-foreground">
                {u.glossaryLink}
              </a>
            </p>
          </div>

          <Button
            size="sm"
            className="shrink-0 gap-1.5"
            disabled={!file || busy}
            onClick={() =>
              file &&
              void run('', async () => {
                await createJob(file);
                setFile(null);
              })
            }
          >
            {busy ? (
              <>
                <Loader2 className="size-3.5 animate-spin" />
                {u.preparing}
              </>
            ) : (
              <>
                <Upload className="size-3.5" />
                {u.start}
              </>
            )}
          </Button>
        </div>

        <p className="text-[11px] text-muted-foreground/80">{t.video.providerNote}</p>

        {formError ? (
          <p role="alert" className="text-xs text-destructive">
            {formError}
          </p>
        ) : null}

        {sending.length > 0 || unfinished.length > 0 ? (
          <div className="max-h-48 space-y-3 overflow-y-auto rounded-lg border bg-background/60 p-3">
            {sending.map((j) => (
              <LiveUpload key={j.id} projectId={projectId} job={j} />
            ))}
            {unfinished.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{u.unfinishedTitle}</h3>
                  <Badge variant="secondary">{unfinished.length}</Badge>
                </div>
                {unfinished.map((j) => (
                  <UnfinishedUpload key={j.id} job={j} busy={busy} error={error?.jobId === j.id ? error.text : null} onPick={(f) => pickResume(j, f)} />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <ConfirmDialog
        open={!!other}
        onOpenChange={(o) => !o && setOther(null)}
        title={u.otherFileTitle}
        destructive={full}
        description={
          other ? (
            <>
              <p>{fmt(u.otherFileDesc, { chosen: other.file.name, name: other.job.fileName })}</p>
              {full ? <p>{fmt(u.otherFileFull, { name: other.job.fileName, percent: receivedPercent(other.job) })}</p> : null}
            </>
          ) : null
        }
        confirmLabel={full ? u.replaceUpload : u.createNew}
        onConfirm={async () => {
          if (!other) return;
          await run('', async () => {
            if (full) {
              // không bỏ bản dở khi biết chắc tệp mới vẫn không đủ hạn mức
              if (tab.quota.remainingBytes + other.job.upload!.sizeBytes < other.file.size) throw new ApiError(409, 'VIDEO_QUOTA_EXCEEDED', u.noRoom);
              // hủy phiên tải dở: việc chưa có phụ đề bị xóa, việc đã có phụ đề được giữ
              await apiDelete(`/api/video/uploads/${other.job.upload!.id}`);
            }
            await createJob(other.file);
          });
        }}
      />
    </section>
  );
}
