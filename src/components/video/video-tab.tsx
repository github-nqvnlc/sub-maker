'use client';

import { useEffect, useRef } from 'react';
import { Clapperboard } from 'lucide-react';
import { ErrorState, LoadingList } from '@/components/shared/states';
import { GlossaryEditor } from '@/components/video/glossary-editor';
import { UploadPanel, VideoStorageMeter } from '@/components/video/upload-panel';
import { VideoJobList } from '@/components/video/video-job-list';
import { isVideoActive, useVideoJobs, useVideoRefresh, useVideoTab } from '@/lib/hooks/use-video';
import { useT } from '@/lib/i18n/client';

/** Vì sao chưa tạo được việc mới: thiếu quyền hoặc chưa cấu hình nhà cung cấp (FR-008, FR-013). */
function Blocked({ title, description }: { title: string; description: string }) {
  return (
    <div className="shrink-0 border-b bg-muted/20 px-4 py-3.5">
      <p className="text-sm font-medium">{title}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
    </div>
  );
}

/** Tab "Dịch Video" của Project (spec 006, FR-001) — bố cục studio gọn theo kiểu phần mềm dựng video. */
export function VideoTab({ projectId }: { projectId: string }) {
  const t = useT();
  const tab = useVideoTab(projectId);
  const jobs = useVideoJobs(projectId);

  // một việc kết thúc làm thay đổi hạn mức và số việc đang chạy: làm mới số liệu
  const refresh = useVideoRefresh(projectId);
  const active = jobs.data?.filter(isVideoActive).length;
  const seen = useRef(active);
  useEffect(() => {
    if (seen.current !== undefined && active !== undefined && active < seen.current) refresh();
    seen.current = active;
  }, [active, refresh]);

  if (tab.isPending) return <LoadingList rows={4} />;
  // lỗi khi hỏi lại không được gỡ khung đang có (đang tải video, phiên vừa hết hạn)
  if (!tab.data) return <ErrorState message={t.video.loadError} onRetry={() => void tab.refetch()} />;

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border bg-card/30 lg:h-[calc(100dvh-15rem)] lg:min-h-[540px]">
      {/* Thanh công cụ trên cùng: tiêu đề + hạn mức dung lượng */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b bg-muted/30 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <Clapperboard className="size-4" />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold leading-tight">{t.video.title}</h2>
            <p className="truncate text-[11px] text-muted-foreground">{t.video.desc}</p>
          </div>
        </div>
        <VideoStorageMeter tab={tab.data} />
      </div>

      {/* Không gian làm việc 2 cột kiểu editor: Trái (Nhập video + Danh sách việc) | Phải (Thanh Từ điển) */}
      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y lg:grid-cols-12 lg:divide-x lg:divide-y-0">
        <div className="flex min-h-0 min-w-0 flex-col lg:col-span-8">
          {!tab.data.allowed ? (
            <Blocked title={t.video.notAllowedTitle} description={t.video.notAllowedDesc} />
          ) : !tab.data.sttConfigured ? (
            <Blocked title={t.video.notConfiguredTitle} description={t.video.notConfiguredDesc} />
          ) : (
            <UploadPanel projectId={projectId} tab={tab.data} jobs={jobs.data ?? []} />
          )}
          <VideoJobList projectId={projectId} allowed={tab.data.allowed} quota={tab.data.quota} />
        </div>

        <aside className="flex min-h-0 min-w-0 flex-col bg-card/40 lg:col-span-4">
          <GlossaryEditor projectId={projectId} variant="panel" />
        </aside>
      </div>
    </div>
  );
}
