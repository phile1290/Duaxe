import React, { useState } from 'react';
import { useGameStore } from '../../store/gameStore';
import { ChickPickerArena } from './ChickPickerArena';
import { AncientForestRopeClimb } from './AncientForestRopeClimb';
import { QuestionHUD } from './QuestionHUD';
import { FeedbackModal } from './FeedbackModal';
import { VictoryPodium } from './VictoryPodium';
import { RaceSetupModal } from './RaceSetupModal';
import { LessonSummaryFullscreenModal } from './LessonSummaryFullscreenModal';
import { WeeklyLeaderboard } from '../TeacherDashboard/WeeklyLeaderboard';
import { SettingsModal } from '../SettingsModal';
import {
  Volume2,
  VolumeX,
  Play,
  Pause,
  RotateCcw,
  LayoutDashboard,
  Maximize2,
  Minimize2,
  Settings,
  SlidersHorizontal,
  Flag,
  Save,
  Trash2,
  CheckCircle2,
  BarChart3,
  X,
  BookOpen,
  RefreshCw,
} from 'lucide-react';
import {
  saveQuizForLessonAndClass,
  deleteSavedQuizForLesson,
  saveLessonSummaryForLessonAndClass,
  deleteSavedLessonSummaryForLesson,
  findSavedQuizForLesson,
  findGradeGroupForClass,
  getActiveClassId,
  extractGradeFromClass,
} from '../../services/classroomStorageService';
import { summarizeLessonWithGemini } from '../../services/geminiClientService';
import { sound } from '../../services/soundService';
import { LessonSummaryData } from '../../types';

export const ClassroomGameView: React.FC = () => {
  const {
    selectedWeek,
    currentQuiz,
    currentClass,
    activeQuestionIndex,
    gameState,
    currentQuestion,
    gameMode,
    racers,
    students,
    currentRacerIndex,
    selectedStudentName,
    studentCallCounts,
    sessionStudentRecords,
    lastFeedback,
    winnerRacer,
    isMuted,
    isSettingsOpen,
    isSetupOpen,
    openSettings,
    closeSettings,
    openSetup,
    closeSetup,
    setViewMode,
    selectStudentToAnswer,
    resetCalledStudents,
    setCurrentRacerIndex,
    setCurrentQuiz,
    setupRace,
    startRace,
    resetRace,
    answerQuestion,
    closeFeedback,
    toggleSound,
  } = useGameStore();

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isStatsModalOpen, setIsStatsModalOpen] = useState(false);
  const [quizToast, setQuizToast] = useState<{ text: string; type: 'success' | 'info' } | null>(null);
  const [isSummarizingIdle, setIsSummarizingIdle] = useState(false);
  const [isSpeakingIdleSummary, setIsSpeakingIdleSummary] = useState(false);
  const [isPausedIdleSummary, setIsPausedIdleSummary] = useState(false);
  const [isSummaryFullscreenOpen, setIsSummaryFullscreenOpen] = useState(false);
  const [localSummary, setLocalSummary] = useState<LessonSummaryData | null>(null);
  const [summarySavedRevision, setSummarySavedRevision] = useState(0);

  React.useEffect(() => {
    const unsub = sound.subscribeSpeechStatus((st) => {
      setIsSpeakingIdleSummary(st.isPlaying);
      setIsPausedIdleSummary(st.isPaused);
    });
    return unsub;
  }, []);

  const classIdForLookup = currentClass?.id || getActiveClassId() || 'class-active';
  const savedRecordForCurrentLesson = React.useMemo(() => {
    void summarySavedRevision;
    if (!currentQuiz?.lessonTitle && !selectedWeek) return null;
    return findSavedQuizForLesson(
      classIdForLookup,
      currentQuiz?.lessonTitle || '',
      currentClass?.name,
      selectedWeek,
      currentQuiz?.subject
    );
  }, [
    classIdForLookup,
    currentQuiz?.lessonTitle,
    currentQuiz?.subject,
    currentClass?.name,
    selectedWeek,
    summarySavedRevision,
  ]);

  const activeLessonSummary =
    currentQuiz?.lessonSummary || localSummary || savedRecordForCurrentLesson?.lessonSummary || null;
  const hasSavedSummaryInStorage = Boolean(savedRecordForCurrentLesson?.lessonSummary);

  const handleSaveCurrentQuiz = () => {
    if (!currentQuiz || !currentQuiz.questions || currentQuiz.questions.length === 0) {
      return;
    }
    const classId = currentClass?.id || getActiveClassId() || 'class-active';
    const upperTitle = (currentQuiz.lessonTitle || 'BÀI HỌC').toUpperCase();
    const res = saveQuizForLessonAndClass(
      classId,
      upperTitle,
      currentQuiz.questions,
      currentQuiz.subject,
      upperTitle,
      selectedWeek,
      currentClass?.name,
      undefined,
      activeLessonSummary || undefined
    );
    setSummarySavedRevision((v) => v + 1);
    setQuizToast({ text: res.message, type: 'success' });
    setTimeout(() => setQuizToast(null), 4500);
  };

  const handleDeleteCurrentSavedQuiz = () => {
    if (!currentQuiz || !currentQuiz.lessonTitle) return;
    const classId = currentClass?.id || getActiveClassId() || 'class-active';
    const upperTitle = currentQuiz.lessonTitle.toUpperCase();
    const res = deleteSavedQuizForLesson(
      classId,
      upperTitle,
      currentClass?.name,
      selectedWeek,
      currentQuiz.subject
    );
    setSummarySavedRevision((v) => v + 1);
    setQuizToast({ text: res.message, type: res.success ? 'info' : 'info' });
    setTimeout(() => setQuizToast(null), 4500);
  };

  const handleSaveCurrentLessonSummary = () => {
    if (!activeLessonSummary) return;
    const classId = currentClass?.id || getActiveClassId() || 'class-active';
    const matchedGrp = findGradeGroupForClass(classId, currentClass?.name);
    const upperTitle = (
      activeLessonSummary.lessonTitle ||
      currentQuiz?.lessonTitle ||
      'BÀI HỌC'
    ).toUpperCase();
    const res = saveLessonSummaryForLessonAndClass(
      classId,
      upperTitle,
      activeLessonSummary,
      currentQuiz?.subject || activeLessonSummary.subject || 'Kỹ năng số',
      upperTitle,
      selectedWeek,
      currentClass?.name,
      matchedGrp?.gradeId
    );
    if (currentQuiz) {
      setCurrentQuiz({
        ...currentQuiz,
        lessonSummary: activeLessonSummary,
      });
    }
    setSummarySavedRevision((v) => v + 1);
    setQuizToast({ text: res.message, type: res.success ? 'success' : 'info' });
    setTimeout(() => setQuizToast(null), 4500);
  };

  const handleDeleteCurrentSavedLessonSummary = () => {
    const targetTitle =
      activeLessonSummary?.lessonTitle || currentQuiz?.lessonTitle || '';
    if (!targetTitle && !selectedWeek) return;
    const classId = currentClass?.id || getActiveClassId() || 'class-active';
    const matchedGrp = findGradeGroupForClass(classId, currentClass?.name);
    const res = deleteSavedLessonSummaryForLesson(
      classId,
      targetTitle,
      currentClass?.name,
      selectedWeek,
      currentQuiz?.subject || activeLessonSummary?.subject,
      matchedGrp?.gradeId
    );
    setLocalSummary(null);
    if (currentQuiz && currentQuiz.lessonSummary) {
      setCurrentQuiz({
        ...currentQuiz,
        lessonSummary: undefined,
      });
    }
    setSummarySavedRevision((v) => v + 1);
    setQuizToast({ text: res.message, type: 'info' });
    setTimeout(() => setQuizToast(null), 4500);
  };

  const handleExtractAndSpeakIdleSummary = async () => {
    sound.unlockAudio();
    const targetLesson = (currentQuiz?.lessonTitle || '').trim();
    if (!targetLesson) {
      openSetup();
      return;
    }

    setIsSummarizingIdle(true);
    try {
      const gradeNum =
        currentQuiz?.grade || extractGradeFromClass(currentClass?.name, currentClass?.id) || 4;
      const res = await summarizeLessonWithGemini({
        lessonTitle: targetLesson,
        subject: currentQuiz?.subject || 'Kỹ năng số',
        grade: gradeNum,
        className: currentClass?.name || 'Lớp học',
        content: `Tóm tắt toàn bộ nội dung trọng tâm bài học "${targetLesson.toUpperCase()}" môn ${currentQuiz?.subject || 'Kỹ năng số'} (Khối ${gradeNum}) không bỏ sót bất kỳ nội dung nào.`,
      });

      if (res.success && res.summary) {
        setLocalSummary(res.summary);
        if (currentQuiz) {
          setCurrentQuiz({
            ...currentQuiz,
            lessonSummary: res.summary,
          });
        }
        sound.speakLessonSummary(res.summary, {
          onStart: () => setIsSpeakingIdleSummary(true),
          onEnd: () => setIsSpeakingIdleSummary(false),
        });
      } else {
        setQuizToast({
          text: res.message || 'Không thể trích xuất tóm tắt bài học. Vui lòng kiểm tra API Key!',
          type: 'info',
        });
        setTimeout(() => setQuizToast(null), 4500);
      }
    } catch (err: any) {
      setQuizToast({
        text: err?.message || 'Lỗi khi trích xuất tóm tắt bài học!',
        type: 'info',
      });
      setTimeout(() => setQuizToast(null), 4500);
    } finally {
      setIsSummarizingIdle(false);
    }
  };

  const handleStartIdleSummaryAudio = () => {
    sound.unlockAudio();
    if (!activeLessonSummary) {
      void handleExtractAndSpeakIdleSummary();
      return;
    }
    sound.speakLessonSummary(activeLessonSummary, {
      onStart: () => {
        setIsSpeakingIdleSummary(true);
        setIsPausedIdleSummary(false);
      },
      onPause: () => {
        setIsSpeakingIdleSummary(false);
        setIsPausedIdleSummary(true);
      },
      onResume: () => {
        setIsSpeakingIdleSummary(true);
        setIsPausedIdleSummary(false);
      },
      onEnd: () => {
        setIsSpeakingIdleSummary(false);
        setIsPausedIdleSummary(false);
      },
    });
  };

  const handlePauseIdleSummaryAudio = () => {
    sound.pauseSpeech();
  };

  const handleResumeIdleSummaryAudio = () => {
    sound.unlockAudio();
    sound.resumeSpeech();
  };

  const handleStopIdleSummaryAudio = () => {
    sound.stopSpeech();
    setIsSpeakingIdleSummary(false);
    setIsPausedIdleSummary(false);
  };

  const handleSaveAndStartFullscreenSummary = () => {
    if (!activeLessonSummary) return;
    handleSaveCurrentLessonSummary();
    sound.unlockAudio();
    setIsSummaryFullscreenOpen(true);
    if (!sound.isSpeechPlaying() && !sound.isSpeechPaused()) {
      sound.speakLessonSummary(activeLessonSummary);
    }
  };

  const handleStartFullscreenSummary = () => {
    if (!activeLessonSummary) return;
    sound.unlockAudio();
    setIsSummaryFullscreenOpen(true);
    if (!sound.isSpeechPlaying() && !sound.isSpeechPaused()) {
      sound.speakLessonSummary(activeLessonSummary);
    }
  };

  const handleStartRaceClean = () => {
    sound.stopSpeech();
    setIsSpeakingIdleSummary(false);
    setIsPausedIdleSummary(false);
    setIsSummaryFullscreenOpen(false);
    startRace();
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
        setIsFullscreen(false);
      }
    }
  };

  const activeRacer = racers[currentRacerIndex] || racers[0];
  const displayLessonTitle = (currentQuiz?.lessonTitle || 'ÔN TẬP BÀI HỌC').toUpperCase();

  const handleReturnToStartScreen = () => {
    sound.stopSpeech();
    setIsSpeakingIdleSummary(false);
    setIsStatsModalOpen(false);
    closeSetup();
    closeSettings();
    resetRace();
    setViewMode('classroom');
  };

  return (
    <div className="relative w-full h-[100dvh] max-h-[100dvh] bg-slate-950 overflow-hidden flex flex-col font-sans select-none">
      {/* Toast Notification when user saves or deletes current quiz */}
      {quizToast && (
        <div
          className={`fixed top-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-2xl shadow-2xl text-xs sm:text-sm font-bold flex items-center gap-2.5 animate-in fade-in slide-in-from-top-3 border-2 ${
            quizToast.type === 'success'
              ? 'bg-emerald-950/95 border-emerald-400 text-emerald-200'
              : 'bg-rose-950/95 border-rose-400 text-rose-200'
          }`}
        >
          <CheckCircle2 className="w-5 h-5 shrink-0" />
          <span>{quizToast.text}</span>
        </div>
      )}

      {/* 1. TOP HEADER BAR (Displays App Name + Author Subtitle + Lesson Title in UPPERCASE + Controls) */}
      <header className="z-30 shrink-0 bg-slate-900 border-b border-slate-800 px-2 py-1.5 sm:px-4 sm:py-2 flex items-center justify-between gap-2 shadow-md">
        {/* Left: Brand Title & Author Description (Clickable to return to start screen) + Week Badge & UPPERCASE Lesson Title */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={handleReturnToStartScreen}
            title="Bấm vào biểu tượng ứng dụng để quay lại màn hình chính khi bắt đầu trò chơi"
            className="group flex items-center gap-2 min-w-0 pr-2 sm:pr-3 border-r border-slate-800 text-left hover:opacity-95 transition-all cursor-pointer rounded-xl focus:outline-none"
          >
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-gradient-to-tr from-emerald-500 to-amber-400 text-slate-950 flex items-center justify-center text-base sm:text-lg font-black shadow shrink-0 group-hover:scale-105 transition-transform">
              🌳
            </div>
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-black text-white group-hover:text-amber-300 tracking-wide leading-tight truncate transition-colors">
                CHINH PHỤC ĐỈNH TRI THỨC
              </div>
              <div className="text-[10px] sm:text-[11px] font-bold text-amber-300 leading-tight truncate">
                Ứng dụng được phát triển bởi thầy giáo Lê Văn Phi
              </div>
            </div>
          </button>

          <div className="hidden md:flex items-center gap-2 min-w-0">
            <span className="bg-amber-400 text-slate-950 text-[10px] sm:text-xs font-black px-2 py-0.5 rounded-lg shrink-0">
              TUẦN {selectedWeek}
            </span>
            <div className="min-w-0">
              <h1
                className="text-xs sm:text-sm font-black text-emerald-300 uppercase truncate max-w-[160px] lg:max-w-md tracking-wide"
                title={displayLessonTitle}
              >
                {displayLessonTitle}
              </h1>
              <div className="text-[10px] text-slate-300 flex items-center gap-1.5">
                {currentQuiz?.subject && <span>Môn: {currentQuiz.subject} •</span>}
                <span className="text-slate-400 font-bold">
                  {gameMode === 'individual'
                    ? `Cá Nhân (${racers.length} HS)`
                    : `Theo Đội (${racers.length} đội)`}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Right: Save Quiz, Delete Saved Quiz, Stats Modal, Setup & Controls */}
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          {/* Nút Mở Trình Chiếu Tóm Tắt Toàn Màn Hình trên thanh Header nếu bài học đã có Tóm tắt */}
          {activeLessonSummary && (
            <button
              onClick={handleStartFullscreenSummary}
              title="Mở trình chiếu Tóm tắt trọng tâm bài học toàn màn hình chữ to rõ ràng cho học sinh đọc & nghe"
              className="px-2.5 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold text-xs flex items-center gap-1 shadow-md transition-all cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5 text-amber-300" />
              <span className="hidden lg:inline">Hiển Thị Tóm Tắt</span>
            </button>
          )}

          {/* Lưu Bộ Câu Hỏi & Xóa Bộ Câu Hỏi Đã Lưu */}
          {currentQuiz && currentQuiz.questions && currentQuiz.questions.length > 0 && (
            <>
              <button
                onClick={handleSaveCurrentQuiz}
                title="Lưu bộ câu hỏi của bài học này cho lớp để lần sau tự động mở lại"
                className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1 shadow-md transition-all cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Lưu Bộ Câu Hỏi</span>
              </button>

              <button
                onClick={handleDeleteCurrentSavedQuiz}
                title="Xóa bộ câu hỏi đã lưu của bài học này"
                className="px-2 py-1.5 rounded-xl bg-rose-900/90 hover:bg-rose-800 border border-rose-500/60 text-rose-200 font-bold text-xs flex items-center gap-1 shadow-md transition-all cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">Xóa Bộ Câu Hỏi Đã Lưu</span>
              </button>
            </>
          )}

          {/* Button: Thống Kê Cá Nhân / Đội (Từng Tuần & Lũy Kế) */}
          <button
            onClick={() => setIsStatsModalOpen(true)}
            title="Xem thống kê theo cá nhân hoặc theo đội theo từng tuần hoặc lũy kế từ đầu đến hiện tại"
            className="px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs flex items-center gap-1 shadow-md transition-all cursor-pointer"
          >
            <BarChart3 className="w-3.5 h-3.5 text-amber-300" />
            <span className="hidden sm:inline">Thống Kê Tuần & Lũy Kế</span>
          </button>

          {/* Button: Cài Đặt Bài & Đội */}
          <button
            onClick={openSetup}
            title="Thiết lập 4 ô nhập liệu & PDF bài học"
            className="px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 hover:from-amber-300 hover:to-orange-400 text-slate-950 font-black text-xs flex items-center gap-1 shadow-md transition-all cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Cài Đặt Bài & Đội</span>
          </button>

          {/* Settings Gear Button (Gemini API Key) */}
          <button
            onClick={openSettings}
            title="Cài đặt khóa Gemini API"
            className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 flex items-center justify-center text-slate-200 hover:text-white transition-colors cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5 text-amber-400" />
          </button>

          {/* Sound Toggle Button */}
          <button
            onClick={toggleSound}
            title={isMuted ? 'Bật âm thanh' : 'Tắt âm thanh'}
            className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 flex items-center justify-center text-slate-200 hover:text-white transition-colors cursor-pointer"
          >
            {isMuted ? (
              <VolumeX className="w-3.5 h-3.5 text-rose-400" />
            ) : (
              <Volume2 className="w-3.5 h-3.5 text-amber-400" />
            )}
          </button>

          {/* Fullscreen Button */}
          <button
            onClick={toggleFullscreen}
            title="Toàn màn hình"
            className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 flex items-center justify-center text-slate-200 hover:text-white transition-colors cursor-pointer hidden md:flex"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>

          {/* Reset Game Button */}
          <button
            onClick={resetRace}
            title="Làm mới trò chơi"
            className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 flex items-center justify-center text-slate-200 hover:text-white transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          {/* Teacher Dashboard Switch */}
          <button
            onClick={() => setViewMode('dashboard')}
            className="px-2 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs flex items-center gap-1 border border-slate-700 cursor-pointer"
            title="Quản lý lớp học & Bảng thống kê 35 tuần"
          >
            <LayoutDashboard className="w-3.5 h-3.5 text-amber-400" />
            <span className="hidden xl:inline">Quản Lý</span>
          </button>
        </div>
      </header>

      {/* 2. BỐ CỤC KHUNG LÀM VIỆC CHIA THEO TỶ LỆ 2/3 VÀ 1/3:
          - BÊN TRÁI (2/3 MÀN HÌNH - lg:w-2/3): Hiển thị Nội dung Câu hỏi và 4 Đáp án (A, B, C, D) với kích thước chữ to, rõ ràng để học sinh nhìn thấy rõ.
          - BÊN PHẢI (1/3 MÀN HÌNH - lg:w-1/3): Hiển thị phần Gọi tên (Đua vịt 3D) ở phía trên và Kết quả các móc (Rừng Cổ Thụ 10 Móc có thanh cuộn ngang ở dưới cùng) ở phía dưới. */}
      <div className="flex-1 w-full h-full flex flex-col lg:flex-row gap-2.5 p-2 overflow-y-auto lg:overflow-hidden relative min-h-0 bg-slate-950">
        {/* CỘT BÊN TRÁI (2/3 MÀN HÌNH): NỘI DUNG CÂU HỎI & CÁC ĐÁP ÁN (A, B, C, D) */}
        <div className="w-full lg:w-2/3 lg:max-w-[66.666667%] lg:basis-2/3 lg:h-full shrink-0 flex flex-col min-h-[400px] lg:min-h-0 z-20">
          {currentQuestion && gameState === 'question' ? (
            <QuestionHUD
              question={currentQuestion}
              activeRacer={activeRacer}
              selectedStudentName={selectedStudentName}
              studentCallCount={
                selectedStudentName
                  ? studentCallCounts[selectedStudentName.trim().toLowerCase().replace(/\s+/g, ' ')] || 1
                  : 1
              }
              lessonTitle={displayLessonTitle}
              questionNumber={activeQuestionIndex + 1}
              totalQuestions={currentQuiz?.questions?.length || 1}
              onAnswer={answerQuestion}
              combo={activeRacer?.combo || 0}
            />
          ) : (
            <div className="w-full h-full bg-slate-900/95 border-2 border-amber-400/75 rounded-2xl p-4 flex flex-col items-center justify-center text-center gap-3 shadow-2xl">
              <Flag className="w-10 h-10 text-amber-400" />
              <div className="text-xs sm:text-sm font-black text-amber-300 uppercase tracking-wider">
                Khung Câu Hỏi & Các Đáp Án (Tỷ Lệ 2/3 Màn Hình • Cỡ Chữ Lớn Rõ Ràng)
              </div>
              <div className="font-black text-lg sm:text-xl text-white uppercase">
                {currentQuiz ? displayLessonTitle : 'CHƯA CHỌN HOẶC TẠO BỘ CÂU HỎI'}
              </div>
              <p className="text-sm sm:text-base text-slate-300 leading-relaxed max-w-2xl">
                {currentQuiz
                  ? 'Nội dung câu hỏi và 4 đáp án A, B, C, D sẽ hiển thị tại khung 2/3 màn hình bên trái với kích thước chữ to, rõ nét để học sinh nhìn thấy rõ từ xa.'
                  : 'Ứng dụng không sử dụng bộ câu hỏi mẫu cố định. Vui lòng bấm "CÀI ĐẶT BÀI & TẠO CÂU HỎI BẰNG AI" để tải sách giáo khoa PDF hoặc nhập tên bài học.'}
              </p>
              <button
                onClick={currentQuiz ? handleStartRaceClean : openSetup}
                className="py-2.5 px-5 bg-amber-400 hover:bg-amber-300 text-slate-950 font-black rounded-xl cursor-pointer shadow-lg text-xs sm:text-sm"
              >
                {currentQuiz ? 'BẮT ĐẦU CHƠI' : 'CÀI ĐẶT BÀI & TẠO CÂU HỎI BẰNG AI'}
              </button>
            </div>
          )}
        </div>

        {/* CỘT BÊN PHẢI (1/3 MÀN HÌNH): ĐUA VỊT 3D GỌI TÊN & KẾT QUẢ CÁC MÓC (CÓ THANH KÉO NGANG DƯỚI CÙNG) */}
        <div className="w-full lg:w-1/3 lg:max-w-[33.333333%] lg:basis-1/3 lg:flex-1 lg:h-full flex-1 flex flex-col gap-2.5 min-w-0 min-h-0 overflow-hidden">
          {/* PHÍA TRÊN: ĐUA VỊT 3D GỌI TÊN HỌC SINH */}
          <div className="w-full h-[250px] sm:h-[270px] lg:h-[45%] shrink-0 overflow-hidden">
            <ChickPickerArena
              gameMode={gameMode}
              racers={racers}
              students={students}
              currentRacerIndex={currentRacerIndex}
              selectedStudentName={selectedStudentName}
              studentCallCounts={studentCallCounts}
              onSelectStudent={(studentName, racerIdx) =>
                selectStudentToAnswer(studentName, racerIdx)
              }
              onSelectTeamFilter={(racerIdx) => setCurrentRacerIndex(racerIdx)}
              onResetCalledStudents={resetCalledStudents}
            />
          </div>

          {/* PHÍA DƯỚI: KHU VỰC CÁC MÓC CUỘC CHƠI (RỪNG CỔ THỤ 10 MÓC DÂY THỪNG & THÚ HOANG - CÓ THANH KÉO QUA KÉO LẠI DƯỚI CÙNG) */}
          <div className="w-full flex-1 min-h-[240px] lg:min-h-0 overflow-hidden rounded-2xl border-2 border-emerald-500/50 shadow-xl">
            <AncientForestRopeClimb
              racers={racers}
              activeRacerIndex={currentRacerIndex}
              selectedStudentName={selectedStudentName}
            />
          </div>
        </div>

        {/* Idle Welcome Overlay before game starts (Có chức năng Tóm tắt nội dung trọng tâm bài học + Lưu để sử dụng những lần sau đặt ngay phía trên Bắt đầu trò chơi) */}
        {gameState === 'idle' && (
          <div className="absolute inset-0 z-30 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 overflow-y-auto">
            <div className="bg-slate-900/95 border-2 border-amber-400 rounded-3xl p-4 sm:p-6 max-w-2xl w-full text-center text-white shadow-2xl animate-in zoom-in-95 duration-200 max-h-[92dvh] overflow-y-auto space-y-3">
              <div>
                <div className="text-2xl sm:text-3xl mb-1">🦆🌊🏁 🌳🦁🧗</div>
                <div className="text-xs font-black text-amber-400 uppercase tracking-wider mb-0.5">
                  {displayLessonTitle}
                </div>
                <h3 className="text-base sm:text-xl font-black text-white">
                  ĐUA VỊT 3D GỌI TÊN & RỪNG CỔ THỤ 10 MÓC!
                </h3>
              </div>

              {/* CHỨC NĂNG TÓM TẮT NỘI DUNG TRỌNG TÂM BÀI HỌC (MỨC ĐỘ TRUNG BÌNH - ĐẦY ĐỦ 100% KIẾN THỨC - CÓ LƯU DÙNG LẦN SAU) ĐẶT NGAY PHÍA TRÊN BẮT ĐẦU TRÒ CHƠI */}
              <div className="bg-gradient-to-br from-emerald-950/90 via-teal-950/85 to-slate-900 border-2 border-emerald-400/80 rounded-2xl p-3 sm:p-3.5 text-left space-y-2 shadow-lg">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-7 h-7 rounded-xl bg-emerald-400 text-slate-950 flex items-center justify-center font-black text-sm shrink-0">
                      📖
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-black text-emerald-300 uppercase flex items-center gap-1.5 flex-wrap">
                        <span>TÓM TẮT TRỌNG TÂM BÀI HỌC (MỨC TRUNG BÌNH • ĐẦY ĐỦ 100% KIẾN THỨC)</span>
                        {hasSavedSummaryInStorage && (
                          <span className="bg-amber-400 text-slate-950 px-2 py-0.5 rounded-md text-[10px] font-black">
                            ★ ĐÃ LƯU DÙNG LẦN SAU
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-emerald-100/80">
                        Độ dài trung bình vừa phải, đảm bảo đầy đủ mọi kiến thức trọng tâm không bỏ sót và có chức năng lưu sử dụng cho những lần sau
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isSummarizingIdle}
                      onClick={handleExtractAndSpeakIdleSummary}
                      className="px-2.5 py-1.5 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50 shadow"
                    >
                      {isSummarizingIdle ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          <span>Đang tóm tắt...</span>
                        </>
                      ) : (
                        <>
                          <BookOpen className="w-3.5 h-3.5" />
                          <span>
                            {activeLessonSummary ? 'Tóm tắt mới bằng AI' : 'Tóm tắt trọng tâm bài học'}
                          </span>
                        </>
                      )}
                    </button>

                    {activeLessonSummary && (
                      <>
                        {/* Nút Phát / Tạm dừng / Tiếp tục phát âm thanh tóm tắt bài học */}
                        {isSpeakingIdleSummary ? (
                          <button
                            type="button"
                            onClick={handlePauseIdleSummaryAudio}
                            title="Tạm dừng ngay đoạn văn bản đang phát âm"
                            className="px-2.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs flex items-center gap-1 cursor-pointer border border-white shadow"
                          >
                            <Pause className="w-3.5 h-3.5 fill-slate-950" />
                            <span>⏸️ Tạm dừng</span>
                          </button>
                        ) : isPausedIdleSummary ? (
                          <button
                            type="button"
                            onClick={handleResumeIdleSummaryAudio}
                            title="Tiếp tục phát đoạn văn bản còn lại"
                            className="px-2.5 py-1.5 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-xs flex items-center gap-1 cursor-pointer border border-white animate-pulse shadow"
                          >
                            <Play className="w-3.5 h-3.5 fill-slate-950" />
                            <span>▶️ Tiếp tục</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={handleStartIdleSummaryAudio}
                            className="px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white border border-indigo-400 font-black text-xs flex items-center gap-1 cursor-pointer shadow"
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                            <span>🔊 Nghe đọc tóm tắt</span>
                          </button>
                        )}

                        {(isSpeakingIdleSummary || isPausedIdleSummary) && (
                          <button
                            type="button"
                            onClick={handleStopIdleSummaryAudio}
                            title="Dừng hẳn phát âm thanh"
                            className="px-2 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-600 font-bold text-xs flex items-center gap-1 cursor-pointer shadow"
                          >
                            <VolumeX className="w-3.5 h-3.5 text-rose-400" />
                            <span>Dừng hẳn</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={handleSaveCurrentLessonSummary}
                          title="Lưu bản tóm tắt bài học này để những lần sau tự động mở lại sử dụng ngay"
                          className="px-2.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs flex items-center gap-1 cursor-pointer shadow"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>💾 Lưu tóm tắt</span>
                        </button>

                        {hasSavedSummaryInStorage && (
                          <button
                            type="button"
                            onClick={handleDeleteCurrentSavedLessonSummary}
                            title="Xóa bản tóm tắt bài học đã lưu"
                            className="px-2 py-1.5 rounded-xl bg-rose-900/90 hover:bg-rose-800 border border-rose-500/60 text-rose-200 font-bold text-xs flex items-center gap-1 cursor-pointer shadow"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Xóa tóm tắt đã lưu</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {activeLessonSummary ? (
                  <div className="space-y-2.5">
                    <div className="bg-slate-950/90 border border-emerald-500/40 rounded-xl p-2.5 space-y-2 max-h-48 overflow-y-auto text-xs">
                      <div className="border-b border-slate-800 pb-1.5">
                        <span className="text-[10px] font-black text-amber-400 uppercase block">
                          1. Tên bài học:
                        </span>
                        <span className="font-black text-white uppercase">
                          {activeLessonSummary.lessonTitle}
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        <span className="text-[10px] font-black text-emerald-400 uppercase block">
                          2. Nội dung tóm tắt bài học (Mức trung bình • Đầy đủ kiến thức):
                        </span>
                        {activeLessonSummary.overview && (
                          <p className="text-slate-200 font-semibold leading-relaxed bg-slate-900/80 border border-slate-800 rounded-lg p-2">
                            {activeLessonSummary.overview}
                          </p>
                        )}
                        {Array.isArray(activeLessonSummary.sections) &&
                          activeLessonSummary.sections.map((sec, sIdx) => (
                            <div
                              key={sIdx}
                              className="bg-slate-900/90 border border-slate-800 rounded-lg p-2 space-y-1"
                            >
                              {sec.heading && (
                                <div className="font-black text-amber-300">{sec.heading}</div>
                              )}
                              <ul className="list-disc pl-4 space-y-0.5 text-slate-200">
                                {sec.points.map((pt, pIdx) => (
                                  <li key={pIdx}>{pt}</li>
                                ))}
                              </ul>
                            </div>
                          ))}
                        {activeLessonSummary.keyTakeaway && (
                          <div className="bg-amber-950/60 border border-amber-400/50 rounded-lg p-2 text-amber-200 font-bold">
                            🎯 Ghi nhớ & Yêu cầu cần đạt: {activeLessonSummary.keyTakeaway}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* CỤM NÚT LƯU & BẮT ĐẦU HIỂN THỊ TÓM TẮT TOÀN MÀN HÌNH (GIỐNG NHƯ BẮT ĐẦU TRÒ CHƠI) */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={handleSaveAndStartFullscreenSummary}
                        className="py-2.5 px-3 rounded-xl bg-gradient-to-r from-emerald-400 via-teal-300 to-emerald-400 hover:from-emerald-300 hover:to-teal-200 text-slate-950 font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 shadow-lg cursor-pointer transition-all"
                      >
                        <Save className="w-4 h-4" />
                        <span>💾 LƯU & BẮT ĐẦU HIỂN THỊ TÓM TẮT</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleStartFullscreenSummary}
                        className="py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white border border-indigo-400 font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 shadow-lg cursor-pointer transition-all"
                      >
                        <Maximize2 className="w-4 h-4" />
                        <span>
                          {hasSavedSummaryInStorage
                            ? 'BẮT ĐẦU HIỂN THỊ TÓM TẮT ĐÃ LƯU'
                            : 'BẮT ĐẦU HIỂN THỊ TOÀN MÀN HÌNH'}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-300 bg-slate-950/60 border border-slate-800 rounded-xl p-2">
                    Bấm <strong>"Tóm tắt trọng tâm bài học"</strong> để AI tóm tắt ở <strong>mức độ trung bình</strong> (đảm bảo đầy đủ 100% nội dung kiến thức), sau đó bấm <strong>"💾 Lưu & Bắt đầu hiển thị tóm tắt"</strong> để trình chiếu toàn màn hình chữ to rõ ràng cho học sinh đọc và nghe phát âm.
                  </div>
                )}
              </div>

              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                <button
                  onClick={handleStartRaceClean}
                  className="flex-1 py-3 px-4 rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 text-slate-950 font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-orange-500/30 cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-slate-950" />
                  <span>BẮT ĐẦU TRÒ CHƠI NGAY</span>
                </button>

                <button
                  onClick={openSetup}
                  className="py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs border border-slate-700 cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
                  <span>Cài Đặt Bài & Đội</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Feedback Modal (Result of turn: +1 hook or -1 hook + response time in seconds) */}
        {gameState === 'feedback' && lastFeedback && (
          <FeedbackModal
            isCorrect={lastFeedback.isCorrect}
            teamName={lastFeedback.racerName}
            studentName={lastFeedback.studentName}
            hookLevel={lastFeedback.hookLevel}
            responseTimeSec={lastFeedback.responseTimeSec}
            totalCorrectCount={lastFeedback.totalCorrectCount}
            totalTimeSec={lastFeedback.totalTimeSec}
            studentCallCount={lastFeedback.studentCallCount}
            explanation={lastFeedback.explanation}
            isNitroTriggered={lastFeedback.isNitroTriggered}
            questionNumber={activeQuestionIndex + 1}
            totalQuestions={currentQuiz?.questions?.length || 1}
            onContinue={closeFeedback}
          />
        )}

        {/* Victory Podium (When all questions in the lesson play session are completed) */}
        {gameState === 'finished' && winnerRacer && (
          <VictoryPodium
            winner={winnerRacer}
            allRacers={racers}
            gameMode={gameMode}
            sessionStudentRecords={sessionStudentRecords}
            totalQuestions={currentQuiz?.questions?.length || 1}
            lessonTitle={displayLessonTitle}
            onRestart={startRace}
            onReturnHome={handleReturnToStartScreen}
            onGoToDashboard={() => setIsStatsModalOpen(true)}
          />
        )}

        {/* Quick Statistics Modal (Thống Kê Theo Cá Nhân / Theo Đội • Từng Tuần Hoặc Lũy Kế Từ Đầu Đến Hiện Tại) */}
        {isStatsModalOpen && (
          <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-2 sm:p-5 overflow-y-auto">
            <div className="bg-slate-950 border-2 border-amber-400 w-full max-w-6xl rounded-3xl p-4 sm:p-6 shadow-2xl text-white max-h-[94dvh] flex flex-col">
              <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4 shrink-0">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-amber-400 text-slate-950 flex items-center justify-center font-black text-lg">
                    📊
                  </div>
                  <div>
                    <h3 className="text-base sm:text-lg font-black text-white">
                      THỐNG KÊ KẾT QUẢ CÁ NHÂN & ĐỘI NHÓM (THEO TUẦN & LŨY KẾ)
                    </h3>
                    <p className="text-xs text-slate-300">
                      Dữ liệu được lưu trữ tự động từ lúc bắt đầu chơi (VD: Tuần 1) đến tuần hiện tại (Tuần {selectedWeek})
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setIsStatsModalOpen(false)}
                  className="w-9 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto pr-1">
                <WeeklyLeaderboard />
              </div>
            </div>
          </div>
        )}

        {/* Setup Modal (4 Input Fields + PDF Upload + Saved Quiz Save/Delete + Preview) */}
        <RaceSetupModal
          isOpen={isSetupOpen}
          onClose={closeSetup}
          onStartGame={setupRace}
          onOpenFullscreenSummary={(summaryData) => {
            setLocalSummary(summaryData);
            if (currentQuiz) {
              setCurrentQuiz({
                ...currentQuiz,
                lessonSummary: summaryData,
              });
            }
            setSummarySavedRevision((v) => v + 1);
          }}
        />

        {/* Màn hình Trình chiếu Tóm tắt trọng tâm bài học Toàn màn hình chữ to rõ ràng cho học sinh đọc & nghe */}
        <LessonSummaryFullscreenModal
          isOpen={isSummaryFullscreenOpen}
          summary={activeLessonSummary}
          weekNumber={selectedWeek}
          className={currentClass?.name}
          isSaved={hasSavedSummaryInStorage}
          autoPlayOnOpen={false}
          onClose={() => setIsSummaryFullscreenOpen(false)}
          onSaveSummary={handleSaveCurrentLessonSummary}
          onStartQuizGame={
            currentQuiz && currentQuiz.questions && currentQuiz.questions.length > 0
              ? handleStartRaceClean
              : undefined
          }
        />

        {/* Global Settings Modal for API Key */}
        <SettingsModal isOpen={isSettingsOpen} onClose={closeSettings} />
      </div>
    </div>
  );
};
