import React, { useEffect, useState, useRef } from 'react';
import { LessonSummaryData } from '../../types';
import { sound, SpeechPlaybackStatus } from '../../services/soundService';
import { repairTruncatedVietnameseText } from '../../services/geminiClientService';
import {
  Volume2,
  Pause,
  Play,
  RotateCcw,
  Square,
  Save,
  CheckCircle2,
  Maximize2,
  Minimize2,
  X,
  BookOpen,
  Sparkles,
  Type,
} from 'lucide-react';

interface LessonSummaryFullscreenModalProps {
  isOpen: boolean;
  summary: LessonSummaryData | null;
  weekNumber?: number;
  className?: string;
  isSaved?: boolean;
  autoPlayOnOpen?: boolean;
  onClose: () => void;
  onSaveSummary?: () => void;
  onStartQuizGame?: () => void;
}

type FontScaleMode = 'medium' | 'large' | 'xlarge';

export const LessonSummaryFullscreenModal: React.FC<LessonSummaryFullscreenModalProps> = ({
  isOpen,
  summary,
  weekNumber,
  className,
  isSaved = false,
  autoPlayOnOpen = true,
  onClose,
  onSaveSummary,
  onStartQuizGame,
}) => {
  const [speechStatus, setSpeechStatus] = useState<SpeechPlaybackStatus>(() =>
    sound.getSpeechStatus()
  );
  const [fontScale, setFontScale] = useState<FontScaleMode>('large');
  const [speechRate, setSpeechRate] = useState<number>(() => sound.getSpeechRate());
  const [isBrowserFullscreen, setIsBrowserFullscreen] = useState<boolean>(
    typeof document !== 'undefined' && Boolean(document.fullscreenElement)
  );
  const activeSegmentRef = useRef<HTMLDivElement | HTMLLIElement | null>(null);

  useEffect(() => {
    const unsubscribe = sound.subscribeSpeechStatus((status) => {
      setSpeechStatus(status);
    });
    return unsubscribe;
  }, []);

  // Tự động phát âm thanh tóm tắt bài học khi mở màn hình trình chiếu nếu autoPlayOnOpen = true
  useEffect(() => {
    if (!isOpen || !summary) return;
    if (autoPlayOnOpen && !sound.isSpeechPlaying() && !sound.isSpeechPaused()) {
      sound.unlockAudio();
      sound.speakLessonSummary(summary);
    }
  }, [isOpen, summary, autoPlayOnOpen]);

  // Tự động cuộn mượt đến đoạn văn bản đang được đọc
  useEffect(() => {
    if (speechStatus.isPlaying && activeSegmentRef.current) {
      activeSegmentRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }, [speechStatus.activeSegmentIndex, speechStatus.isPlaying]);

  if (!isOpen || !summary) return null;

  const cleanLessonTitle = repairTruncatedVietnameseText(
    String(summary.lessonTitle || 'BÀI HỌC').normalize('NFC').trim()
  ).toUpperCase();
  const cleanOverview = summary.overview
    ? repairTruncatedVietnameseText(summary.overview.trim())
    : '';
  const cleanKeyTakeaway = summary.keyTakeaway
    ? repairTruncatedVietnameseText(summary.keyTakeaway.trim())
    : '';

  // Tính chỉ số segment tương ứng với buildLessonSummarySegments trong soundService.ts:
  // Segment 0: Tên bài học
  // Segment 1: Cụm tiêu đề "Nội dung tóm tắt bài học."
  // Segment 2 (nếu có overview): overview
  // Tiếp theo: từng heading và từng point trong sections
  // Cuối cùng (nếu có keyTakeaway): keyTakeaway
  let runningSegmentCursor = 2;
  const overviewSegmentIdx = cleanOverview ? runningSegmentCursor++ : -1;

  const sectionSegmentMap = (summary.sections || []).map((sec) => {
    const headingText = repairTruncatedVietnameseText(String(sec.heading || '').trim());
    const headingIdx = headingText ? runningSegmentCursor++ : -1;
    const pointsList = (sec.points || [])
      .map((pt) => repairTruncatedVietnameseText(String(pt || '').trim()))
      .filter(Boolean)
      .map((ptText) => ({
        text: ptText,
        segmentIdx: runningSegmentCursor++,
      }));
    return {
      heading: headingText,
      headingIdx,
      points: pointsList,
    };
  });

  const takeawaySegmentIdx = cleanKeyTakeaway ? runningSegmentCursor++ : -1;

  const handleStartFromBeginning = () => {
    sound.unlockAudio();
    sound.speakLessonSummary(summary);
  };

  const handlePauseSpeech = () => {
    sound.pauseSpeech();
  };

  const handleResumeSpeech = () => {
    sound.unlockAudio();
    sound.resumeSpeech();
  };

  const handleStopSpeech = () => {
    sound.stopSpeech();
  };

  const handleChangeRate = (nextRate: number) => {
    sound.unlockAudio();
    sound.setSpeechRate(nextRate);
    setSpeechRate(nextRate);
  };

  const handleToggleBrowserFullscreen = () => {
    if (typeof document === 'undefined') return;
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
      setIsBrowserFullscreen(true);
    } else {
      document.exitFullscreen?.().catch(() => {});
      setIsBrowserFullscreen(false);
    }
  };

  // Cấu hình kích thước chữ cực lớn, rõ ràng để học sinh ngồi cuối lớp vẫn đọc rõ 100%
  const titleSizeClass =
    fontScale === 'xlarge'
      ? 'text-3xl sm:text-5xl lg:text-6xl'
      : fontScale === 'large'
      ? 'text-2xl sm:text-4xl lg:text-5xl'
      : 'text-xl sm:text-3xl lg:text-4xl';

  const sectionHeadingSizeClass =
    fontScale === 'xlarge'
      ? 'text-2xl sm:text-4xl lg:text-[42px]'
      : fontScale === 'large'
      ? 'text-xl sm:text-3xl lg:text-4xl'
      : 'text-lg sm:text-2xl lg:text-3xl';

  const bodyTextSizeClass =
    fontScale === 'xlarge'
      ? 'text-xl sm:text-3xl lg:text-[38px]'
      : fontScale === 'large'
      ? 'text-lg sm:text-2xl lg:text-[32px]'
      : 'text-base sm:text-xl lg:text-2xl';

  const isSpeaking = speechStatus.isPlaying && !speechStatus.isPaused;
  const isPaused = speechStatus.isPaused;

  return (
    <div className="fixed inset-0 z-[90] w-screen h-[100dvh] bg-slate-950 text-white flex flex-col overflow-hidden select-none animate-in fade-in duration-200">
      {/* 1. THANH ĐIỀU KHIỂN TRÌNH CHIẾU TOÀN MÀN HÌNH & ĐIỀU KHIỂN ÂM THANH (PHÁT / TẠM DỪNG / TIẾP TỤC / LƯU) */}
      <header className="shrink-0 bg-slate-900/95 border-b-2 border-emerald-500/70 px-3 py-2.5 sm:px-6 sm:py-3 flex flex-wrap items-center justify-between gap-2.5 shadow-2xl z-20">
        {/* Bên trái: Thương hiệu & Thông tin lớp/tuần/môn */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-gradient-to-tr from-emerald-400 to-teal-300 text-slate-950 flex items-center justify-center font-black text-xl shadow-lg shrink-0">
            📖
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="px-2.5 py-0.5 rounded-lg bg-emerald-400 text-slate-950 font-black text-xs sm:text-sm uppercase tracking-wider">
                TRÌNH CHIẾU TÓM TẮT BÀI HỌC TOÀN MÀN HÌNH
              </span>
              {weekNumber && (
                <span className="px-2 py-0.5 rounded-lg bg-amber-400 text-slate-950 font-black text-xs">
                  TUẦN {weekNumber}
                </span>
              )}
              {summary.subject && (
                <span className="px-2.5 py-0.5 rounded-lg bg-indigo-500/30 border border-indigo-400/50 text-indigo-200 font-bold text-xs">
                  Môn {summary.subject}
                </span>
              )}
              {className && (
                <span className="px-2 py-0.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 font-bold text-xs">
                  {className}
                </span>
              )}
              {isSaved && (
                <span className="px-2.5 py-0.5 rounded-lg bg-amber-400/20 border border-amber-400 text-amber-300 font-black text-xs flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>★ ĐÃ LƯU DÙNG LẦN SAU</span>
                </span>
              )}
            </div>
            <p className="text-xs text-emerald-200/85 font-semibold truncate mt-0.5">
              Hiển thị toàn màn hình chữ to rõ ràng cho học sinh đọc • Kết hợp phát âm thanh chuẩn Tiếng Việt & Tiếng Anh
            </p>
          </div>
        </div>

        {/* Chính giữa & Bên phải: Cụm nút Phát âm thanh (Bắt đầu đọc / Tạm dừng / Tiếp tục / Dừng) + Cỡ chữ + Lưu + Chuyển sang trò chơi */}
        <div className="flex flex-wrap items-center gap-2">
          {/* CỤM ĐIỀU KHIỂN PHÁT ÂM THANH: BẮT ĐẦU / TẠM DỪNG / TIẾP TỤC / ĐỌC LẠI */}
          <div className="flex flex-wrap items-center gap-1.5 bg-slate-950/90 border-2 border-indigo-500/60 rounded-2xl p-1.5 shadow-inner">
            {/* Nút Tạm dừng / Tiếp tục / Bắt đầu đọc */}
            {isSpeaking ? (
              <button
                type="button"
                onClick={handlePauseSpeech}
                className="px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs sm:text-sm flex items-center gap-1.5 shadow-lg cursor-pointer transition-all"
                title="Tạm dừng ngay đoạn văn bản đang đọc"
              >
                <Pause className="w-4 h-4 fill-slate-950" />
                <span>⏸️ TẠM DỪNG</span>
              </button>
            ) : isPaused ? (
              <button
                type="button"
                onClick={handleResumeSpeech}
                className="px-3.5 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-xs sm:text-sm flex items-center gap-1.5 shadow-lg ring-2 ring-white animate-pulse cursor-pointer transition-all"
                title="Tiếp tục phát đoạn văn bản còn lại từ vị trí vừa tạm dừng"
              >
                <Play className="w-4 h-4 fill-slate-950" />
                <span>▶️ TIẾP TỤC ĐỌC</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStartFromBeginning}
                className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-indigo-500 to-purple-500 hover:from-indigo-400 hover:to-purple-400 text-white font-black text-xs sm:text-sm flex items-center gap-1.5 shadow-lg cursor-pointer transition-all"
                title="Phát âm thanh đọc toàn bộ nội dung tóm tắt bài học"
              >
                <Volume2 className="w-4 h-4" />
                <span>🔊 ĐỌC TÓM TẮT BÀI HỌC</span>
              </button>
            )}

            {/* Nút Đọc lại từ đầu (hiển thị khi đang đọc hoặc đang tạm dừng) */}
            {(isSpeaking || isPaused) && (
              <button
                type="button"
                onClick={handleStartFromBeginning}
                className="px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border border-slate-700 font-bold text-xs flex items-center gap-1 cursor-pointer transition-colors"
                title="Đọc lại từ đầu bài tóm tắt"
              >
                <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline">Đọc lại từ đầu</span>
              </button>
            )}

            {/* Nút Dừng hẳn */}
            {(isSpeaking || isPaused) && (
              <button
                type="button"
                onClick={handleStopSpeech}
                className="px-2.5 py-2 rounded-xl bg-rose-900/90 hover:bg-rose-800 text-rose-100 border border-rose-500/60 font-bold text-xs flex items-center gap-1 cursor-pointer transition-colors"
                title="Dừng hẳn phát âm thanh"
              >
                <Square className="w-3.5 h-3.5 fill-rose-200" />
                <span className="hidden md:inline">Dừng hẳn</span>
              </button>
            )}

            {/* Tốc độ đọc */}
            <div className="hidden xl:flex items-center gap-1 pl-1.5 border-l border-slate-800">
              {[
                { label: 'Rất chậm', val: 0.65 },
                { label: 'Chậm rõ', val: 0.72 },
                { label: 'Vừa', val: 0.84 },
              ].map((preset) => {
                const active = Math.abs(speechRate - preset.val) < 0.04;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => handleChangeRate(preset.val)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-all ${
                      active
                        ? 'bg-amber-400 text-slate-950 font-black'
                        : 'text-slate-300 hover:text-white hover:bg-slate-800'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tùy chỉnh Cỡ chữ hiển thị cho học sinh */}
          <div className="flex items-center gap-1 bg-slate-950/85 border border-slate-700 rounded-2xl p-1">
            <Type className="w-4 h-4 text-amber-400 ml-1.5 hidden sm:inline" />
            {(
              [
                { id: 'medium', label: 'Chữ Vừa' },
                { id: 'large', label: 'Chữ Lớn' },
                { id: 'xlarge', label: 'Chữ Cực Lớn' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFontScale(item.id)}
                className={`px-2.5 py-1.5 rounded-xl text-xs font-black cursor-pointer transition-all ${
                  fontScale === item.id
                    ? 'bg-emerald-400 text-slate-950 shadow'
                    : 'text-slate-300 hover:text-white hover:bg-slate-800'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Nút Lưu tóm tắt để dùng lần sau */}
          {onSaveSummary && (
            <button
              type="button"
              onClick={onSaveSummary}
              className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-300/60 font-black text-xs sm:text-sm flex items-center gap-1.5 shadow-md cursor-pointer transition-all"
              title="Lưu nội dung tóm tắt bài học này để sử dụng những lần sau"
            >
              <Save className="w-4 h-4" />
              <span>{isSaved ? 'Đã lưu (Bấm cập nhật)' : 'Lưu tóm tắt'}</span>
            </button>
          )}

          {/* Nút Phóng toàn màn hình trình duyệt */}
          <button
            type="button"
            onClick={handleToggleBrowserFullscreen}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 hover:text-white cursor-pointer hidden sm:flex items-center justify-center"
            title="Phóng toàn màn hình (F11)"
          >
            {isBrowserFullscreen ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Maximize2 className="w-4 h-4" />
            )}
          </button>

          {/* Nút Đóng chế độ trình chiếu tóm tắt */}
          <button
            type="button"
            onClick={() => {
              sound.stopSpeech();
              onClose();
            }}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-rose-700 border border-slate-600 hover:border-rose-400 text-white font-black text-xs sm:text-sm flex items-center gap-1.5 cursor-pointer transition-all"
            title="Đóng màn hình trình chiếu tóm tắt"
          >
            <X className="w-4 h-4" />
            <span>Đóng</span>
          </button>
        </div>
      </header>

      {/* Thanh trạng thái âm thanh đang đọc / đang tạm dừng */}
      {(isSpeaking || isPaused) && (
        <div
          className={`shrink-0 px-4 py-2 border-b flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm font-black transition-colors ${
            isPaused
              ? 'bg-amber-950/90 border-amber-400/60 text-amber-200'
              : 'bg-indigo-950/90 border-indigo-400/60 text-indigo-100'
          }`}
        >
          <div className="flex items-center gap-2">
            <span
              className={`w-3 h-3 rounded-full ${
                isPaused ? 'bg-amber-400' : 'bg-emerald-400 animate-ping'
              }`}
            />
            <span>
              {isPaused
                ? '⏸️ ĐANG TẠM DỪNG PHÁT ÂM THANH — Bấm "▶️ TIẾP TỤC ĐỌC" để nghe tiếp đoạn văn bản còn lại!'
                : '🔊 ĐANG PHÁT ÂM THANH TÓM TẮT BÀI HỌC — Bấm "⏸️ TẠM DỪNG" nếu muốn dừng ngay tại câu hiện tại.'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {isSpeaking ? (
              <button
                type="button"
                onClick={handlePauseSpeech}
                className="px-3 py-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs cursor-pointer"
              >
                ⏸️ Tạm dừng ngay
              </button>
            ) : (
              <button
                type="button"
                onClick={handleResumeSpeech}
                className="px-3 py-1 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-xs cursor-pointer"
              >
                ▶️ Tiếp tục đọc phần còn lại
              </button>
            )}
          </div>
        </div>
      )}

      {/* 2. NỘI DUNG TÓM TẮT BÀI HỌC TOÀN MÀN HÌNH — CHỮ CỰC TO, RÕ RÀNG, ĐẦY ĐỦ 100% KIẾN THỨC */}
      <main className="flex-1 overflow-y-auto px-4 py-5 sm:px-8 sm:py-7 lg:px-14 lg:py-9 space-y-6 sm:space-y-8 bg-gradient-to-b from-slate-950 via-slate-900 to-slate-950">
        <div className="max-w-7xl mx-auto space-y-6 sm:space-y-8">
          {/* PHẦN 1: TÊN BÀI HỌC */}
          <div
            ref={speechStatus.activeSegmentIndex === 0 ? (el) => { activeSegmentRef.current = el; } : undefined}
            onClick={() => {
              sound.unlockAudio();
              sound.speakVietnameseText(`Tên bài học: ${cleanLessonTitle}.`, { interrupt: true });
            }}
            title="Bấm vào khung để nghe đọc lại Tên bài học"
            className={`rounded-3xl p-5 sm:p-7 lg:p-8 border-2 transition-all cursor-pointer shadow-2xl ${
              speechStatus.activeSegmentIndex === 0 && (isSpeaking || isPaused)
                ? 'bg-amber-950/60 border-amber-400 ring-4 ring-amber-400/30'
                : 'bg-slate-900/95 border-amber-400/70 hover:border-amber-300'
            }`}
          >
            <div className="flex items-center justify-between gap-3 mb-2">
              <span className="inline-flex items-center gap-2 px-3.5 py-1 rounded-xl bg-amber-400 text-slate-950 font-black text-xs sm:text-sm uppercase tracking-wider">
                <BookOpen className="w-4 h-4" />
                <span>1. TÊN BÀI HỌC</span>
              </span>
              <span className="text-xs font-bold text-amber-300/90 flex items-center gap-1">
                <Volume2 className="w-4 h-4" />
                <span>Bấm vào đoạn bất kỳ để nghe đọc đoạn đó</span>
              </span>
            </div>
            <h1
              className={`${titleSizeClass} font-black text-white uppercase tracking-wide leading-snug break-words`}
            >
              {cleanLessonTitle}
            </h1>
          </div>

          {/* PHẦN 2: NỘI DUNG TÓM TẮT TRỌNG TÂM BÀI HỌC */}
          <div className="space-y-6 sm:space-y-7">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-emerald-500/50 pb-3">
              <div className="inline-flex items-center gap-2.5 px-4 py-1.5 rounded-2xl bg-emerald-400 text-slate-950 font-black text-sm sm:text-base uppercase tracking-wider shadow-lg">
                <Sparkles className="w-5 h-5 fill-slate-950" />
                <span>2. NỘI DUNG TÓM TẮT TRỌNG TÂM BÀI HỌC (ĐẦY ĐỦ 100% KIẾN THỨC)</span>
              </div>
            </div>

            {/* Khái quát mục tiêu bài học (Overview) */}
            {cleanOverview && (
              <div
                ref={
                  speechStatus.activeSegmentIndex === overviewSegmentIdx
                    ? (el) => {
                        activeSegmentRef.current = el;
                      }
                    : undefined
                }
                onClick={() => {
                  sound.unlockAudio();
                  sound.speakVietnameseText(cleanOverview, { interrupt: true });
                }}
                className={`rounded-3xl p-5 sm:p-7 border-2 transition-all cursor-pointer shadow-xl ${
                  speechStatus.activeSegmentIndex === overviewSegmentIdx && (isSpeaking || isPaused)
                    ? 'bg-emerald-950/75 border-amber-400 ring-4 ring-amber-400/30'
                    : 'bg-emerald-950/40 border-emerald-400/60 hover:border-emerald-300'
                }`}
              >
                <div className="text-xs sm:text-sm font-black text-emerald-300 uppercase tracking-wider mb-2">
                  📌 KHÁI QUÁT MỤC TIÊU BÀI HỌC:
                </div>
                <p
                  className={`${bodyTextSizeClass} font-bold text-white leading-relaxed break-words`}
                >
                  {cleanOverview}
                </p>
              </div>
            )}

            {/* Các mục kiến thức trọng tâm (Sections) */}
            {sectionSegmentMap.length > 0 && (
              <div className="space-y-6 sm:space-y-7">
                {sectionSegmentMap.map((sec, sIdx) => {
                  const isHeadingActive =
                    speechStatus.activeSegmentIndex === sec.headingIdx && (isSpeaking || isPaused);
                  return (
                    <div
                      key={sIdx}
                      className="rounded-3xl bg-slate-900/95 border-2 border-slate-700/90 p-5 sm:p-7 lg:p-8 space-y-4 sm:space-y-5 shadow-2xl"
                    >
                      {sec.heading && (
                        <div
                          ref={
                            isHeadingActive
                              ? (el) => {
                                  activeSegmentRef.current = el;
                                }
                              : undefined
                          }
                          onClick={() => {
                            sound.unlockAudio();
                            sound.speakVietnameseText(sec.heading, { interrupt: true });
                          }}
                          className={`rounded-2xl px-4 py-3 border transition-all cursor-pointer ${
                            isHeadingActive
                              ? 'bg-amber-400/20 border-amber-400 ring-2 ring-amber-400/40'
                              : 'bg-slate-950/90 border-amber-500/40 hover:border-amber-400'
                          }`}
                        >
                          <h2
                            className={`${sectionHeadingSizeClass} font-black text-amber-300 leading-snug break-words`}
                          >
                            {sec.heading}
                          </h2>
                        </div>
                      )}

                      <ul className="space-y-3.5 sm:space-y-4">
                        {sec.points.map((ptItem, pIdx) => {
                          const isPointActive =
                            speechStatus.activeSegmentIndex === ptItem.segmentIdx &&
                            (isSpeaking || isPaused);
                          return (
                            <li
                              key={pIdx}
                              ref={
                                isPointActive
                                  ? (el) => {
                                      activeSegmentRef.current = el;
                                    }
                                  : undefined
                              }
                              onClick={() => {
                                sound.unlockAudio();
                                sound.speakVietnameseText(ptItem.text, { interrupt: true });
                              }}
                              className={`rounded-2xl p-4 sm:p-5 border-2 transition-all cursor-pointer flex items-start gap-3.5 sm:gap-4 ${
                                isPointActive
                                  ? 'bg-emerald-950/85 border-amber-400 ring-4 ring-amber-400/30 shadow-lg'
                                  : 'bg-slate-950/75 border-slate-800 hover:border-emerald-500/60'
                              }`}
                            >
                              <span
                                className={`mt-1.5 w-7 h-7 sm:w-8 sm:h-8 rounded-xl font-black text-sm sm:text-base flex items-center justify-center shrink-0 ${
                                  isPointActive
                                    ? 'bg-amber-400 text-slate-950'
                                    : 'bg-emerald-500/25 border border-emerald-400/50 text-emerald-300'
                                }`}
                              >
                                {pIdx + 1}
                              </span>
                              <span
                                className={`${bodyTextSizeClass} font-semibold text-slate-100 leading-relaxed break-words flex-1`}
                              >
                                {ptItem.text}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Ghi nhớ trọng tâm & Yêu cầu cần đạt (Key Takeaway) */}
            {cleanKeyTakeaway && (
              <div
                ref={
                  speechStatus.activeSegmentIndex === takeawaySegmentIdx
                    ? (el) => {
                        activeSegmentRef.current = el;
                      }
                    : undefined
                }
                onClick={() => {
                  sound.unlockAudio();
                  sound.speakVietnameseText(
                    `Ghi nhớ trọng tâm và yêu cầu cần đạt: ${cleanKeyTakeaway}`,
                    { interrupt: true }
                  );
                }}
                className={`rounded-3xl p-5 sm:p-7 lg:p-8 border-2 transition-all cursor-pointer shadow-2xl ${
                  speechStatus.activeSegmentIndex === takeawaySegmentIdx && (isSpeaking || isPaused)
                    ? 'bg-amber-950/90 border-amber-300 ring-4 ring-amber-400/40'
                    : 'bg-gradient-to-r from-amber-950/80 via-orange-950/70 to-amber-950/80 border-amber-400/80 hover:border-amber-300'
                }`}
              >
                <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-xl bg-amber-400 text-slate-950 font-black text-xs sm:text-sm uppercase tracking-wider mb-3">
                  <span>🎯 GHI NHỚ TRỌNG TÂM & YÊU CẦU CẦN ĐẠT</span>
                </div>
                <p
                  className={`${bodyTextSizeClass} font-black text-amber-200 leading-relaxed break-words`}
                >
                  {cleanKeyTakeaway}
                </p>
              </div>
            )}
          </div>
        </div>
      </main>

      {/* 3. THANH CHÂN TRANG (FOOTER): ĐIỀU KHIỂN NHANH TẠM DỪNG / TIẾP TỤC & CHUYỂN SANG BẮT ĐẦU TRÒ CHƠI */}
      <footer className="shrink-0 bg-slate-900/95 border-t-2 border-slate-800 px-4 py-3 sm:px-8 flex flex-wrap items-center justify-between gap-3 z-20">
        <div className="flex flex-wrap items-center gap-2">
          {isSpeaking ? (
            <button
              type="button"
              onClick={handlePauseSpeech}
              className="px-5 py-2.5 rounded-2xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-sm sm:text-base flex items-center gap-2 shadow-lg cursor-pointer"
            >
              <Pause className="w-5 h-5 fill-slate-950" />
              <span>⏸️ TẠM DỪNG PHÁT ÂM</span>
            </button>
          ) : isPaused ? (
            <button
              type="button"
              onClick={handleResumeSpeech}
              className="px-5 py-2.5 rounded-2xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-sm sm:text-base flex items-center gap-2 shadow-lg ring-2 ring-white animate-pulse cursor-pointer"
            >
              <Play className="w-5 h-5 fill-slate-950" />
              <span>▶️ TIẾP TỤC PHÁT ĐOẠN CÒN LẠI</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStartFromBeginning}
              className="px-5 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white font-black text-sm sm:text-base flex items-center gap-2 shadow-lg cursor-pointer"
            >
              <Volume2 className="w-5 h-5" />
              <span>🔊 PHÁT ÂM THANH TÓM TẮT</span>
            </button>
          )}

          {(isSpeaking || isPaused) && (
            <button
              type="button"
              onClick={handleStartFromBeginning}
              className="px-4 py-2.5 rounded-2xl bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 font-bold text-xs sm:text-sm flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4 text-amber-400" />
              <span>Đọc lại từ đầu</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {onStartQuizGame && (
            <button
              type="button"
              onClick={() => {
                sound.stopSpeech();
                onClose();
                onStartQuizGame();
              }}
              className="px-5 py-2.5 rounded-2xl bg-gradient-to-r from-amber-400 via-orange-500 to-amber-400 hover:from-amber-300 hover:to-orange-400 text-slate-950 font-black text-sm sm:text-base flex items-center gap-2 shadow-xl cursor-pointer"
            >
              <Play className="w-5 h-5 fill-slate-950" />
              <span>BẮT ĐẦU VÀO TRÒ CHƠI CÂU HỎI</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              sound.stopSpeech();
              onClose();
            }}
            className="px-4 py-2.5 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border border-slate-700 font-bold text-xs sm:text-sm cursor-pointer"
          >
            Thu nhỏ / Quay lại
          </button>
        </div>
      </footer>
    </div>
  );
};
