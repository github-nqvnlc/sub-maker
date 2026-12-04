import type { SceneStyle } from './config';

/** Kiểu dữ liệu dùng chung của bộ dựng hình video overlay (spec 005). Không phụ thuộc DOM, Node hay CSDL. */

/** Cue đã tính mốc áp dụng (overlay-engine §2). */
export type AppliedCue = {
  /** thứ tự trong các cue được hiện, bắt đầu từ 0 */
  i: number;
  startMs: number;
  endMs: number;
  /** lúc đọc xong: khoảng đọc của câu là [startMs, readEndMs) */
  readEndMs: number;
  text: string;
  /** câu gốc của cue song ngữ, vẽ phía trên `text` khi kiểu cảnh có khai báo dòng thứ hai (spec 006) */
  secondary?: string;
  /** kiểu chữ riêng của riêng cue này (nếu có); không bị ảnh hưởng bởi kiểu chung của video */
  style?: SceneStyle;
  /** lớp (layer) trên timeline: 0 = T1, 1 = T2...; lớp lớn hơn vẽ đè lên lớp nhỏ hơn */
  track?: number;
  /** mốc gốc: voice khớp mốc hay tệp phụ đề */
  origin: 'voice' | 'file';
};

export type OverlayWarning = { code: string; params?: Record<string, string | number> };

export type WordSpan = { text: string; startMs: number; endMs: number };
