import React, { useState, useEffect } from 'react';
import { GameMode, LessonSummaryData, Question, RaceSetupConfig } from '../../types';
import { useGameStore } from '../../store/gameStore';
import { sound } from '../../services/soundService';
import {
  extractQuizWithGemini,
  importTeacherQuizFromPdf,
  getStoredApiKey,
  normalizeQuestionVisuals,
  stripOptionPrefix,
  summarizeLessonWithGemini,
} from '../../services/geminiClientService';
import {
  downloadSampleQuizPdfTemplate,
  downloadSampleQuizWordTemplate,
} from '../../services/quizTemplateService';
import {
  ALLOWED_SUBJECTS,
  getSavedClassesFromLocalStorage,
  saveClassData,
  deleteClassData,
  SavedClassData,
  SavedTeamConfig,
  getSavedGradeGroupsFromLocalStorage,
  saveGradeGroupData,
  deleteGradeGroupData,
  findGradeGroupForClass,
  SavedGradeGroup,
  getActiveClassId,
  setActiveClassId,
  findSavedQuizForLesson,
  saveQuizForLessonAndClass,
  deleteSavedQuizForLesson,
  saveLessonSummaryForLessonAndClass,
  deleteSavedLessonSummaryForLesson,
  SavedLessonQuiz,
  extractGradeFromClass,
  getUniqueSavedQuizzesForGrade,
  normalizeSubjectKey,
} from '../../services/classroomStorageService';
import { SettingsModal } from '../SettingsModal';
import {
  QuestionVisualIllustration,
  OptionVisualIllustration,
  getUniformOptionVisuals,
  resolveVisualDisplayMode,
} from './QuestionVisualIllustration';
import { LessonSummaryFullscreenModal } from './LessonSummaryFullscreenModal';
import {
  Upload,
  Users,
  User,
  BookOpen,
  Calendar,
  Sparkles,
  CheckCircle2,
  RefreshCw,
  X,
  FileText,
  Settings,
  Save,
  AlertCircle,
  Shuffle,
  GraduationCap,
  Trash2,
  Eye,
  EyeOff,
  Check,
  Layers,
  Volume2,
  VolumeX,
  Pause,
  Play,
  Maximize2,
  Download,
  FileCheck2,
  Image as ImageIcon,
} from 'lucide-react';

interface RaceSetupModalProps {
  isOpen: boolean;
  onClose: () => void;
  onStartGame: (config: RaceSetupConfig, questions: Question[]) => void;
  onOpenFullscreenSummary?: (summary: LessonSummaryData) => void;
}

const DEFAULT_TEAM_PRESETS = [
  { name: 'Đội Sư Tử 🦁', color: 'text-amber-400', border: 'border-amber-500/50', bg: 'bg-amber-950/40', badge: 'bg-amber-500/20 text-amber-300' },
  { name: 'Đội Hổ Vằn 🐯', color: 'text-orange-400', border: 'border-orange-500/50', bg: 'bg-orange-950/40', badge: 'bg-orange-500/20 text-orange-300' },
  { name: 'Đội Báo Đốm 🐆', color: 'text-emerald-400', border: 'border-emerald-500/50', bg: 'bg-emerald-950/40', badge: 'bg-emerald-500/20 text-emerald-300' },
  { name: 'Đội Gấu Rừng 🐻', color: 'text-blue-400', border: 'border-blue-500/50', bg: 'bg-blue-950/40', badge: 'bg-blue-500/20 text-blue-300' },
  { name: 'Đội Sói Xám 🐺', color: 'text-cyan-400', border: 'border-cyan-500/50', bg: 'bg-cyan-950/40', badge: 'bg-cyan-500/20 text-cyan-300' },
  { name: 'Đội Khỉ Vàng 🐒', color: 'text-purple-400', border: 'border-purple-500/50', bg: 'bg-purple-950/40', badge: 'bg-purple-500/20 text-purple-300' },
];

const ensureAllowedSubject = (subj?: string): string => {
  if (!subj) return ALLOWED_SUBJECTS[0];
  const norm = normalizeSubjectKey(subj);
  if (norm === 'tin_hoc') return 'Tin học';
  if (norm === 'cong_nghe') return 'Công nghệ';
  if (norm === 'ky_nang_so') return 'Kỹ năng số';
  if (norm === 'tri_tue_nhan_tao') return 'Trí tuệ nhân tạo';
  return ALLOWED_SUBJECTS[0];
};

export const RaceSetupModal: React.FC<RaceSetupModalProps> = ({
  isOpen,
  onClose,
  onStartGame,
  onOpenFullscreenSummary,
}) => {
  // Saved Grade Groups (Khối lớp)
  const [savedGradeGroups, setSavedGradeGroups] = useState<SavedGradeGroup[]>([]);
  const [currentGradeGroupId, setCurrentGradeGroupId] = useState<string>('');
  const [gradeNameInput, setGradeNameInput] = useState<string>('');
  const [gradeMemberClassIds, setGradeMemberClassIds] = useState<string[]>([]);

  // Saved Classes from storage (NO mock classes, clean slate!)
  const [savedClasses, setSavedClasses] = useState<SavedClassData[]>([]);
  const [currentClassId, setCurrentClassId] = useState<string>('');
  const [classNameInput, setClassNameInput] = useState<string>('');
  const [toastMessage, setToastMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Ô 1: Tuần học 1 -> 35
  const [weekNumber, setWeekNumber] = useState<number>(1);

  // Ô 2: Danh sách học sinh trong lớp (Bắt đầu TRỐNG HOÀN TOÀN)
  const [studentsText, setStudentsText] = useState<string>('');

  // Ô 3: Lựa chọn cách chơi: Cá nhân hoặc Nhóm
  const [gameMode, setGameMode] = useState<GameMode>('individual');
  const [teamCount, setTeamCount] = useState<number>(4);
  const [teamsCustomText, setTeamsCustomText] = useState<Record<string, string>>({
    'team-1': '',
    'team-2': '',
    'team-3': '',
    'team-4': '',
    'team-5': '',
    'team-6': '',
  });

  // Ô 4: Tên bài học & Môn học (Menu xổ xuống 4 lựa chọn: Tin học, Công nghệ, Kỹ năng số, Trí tuệ nhân tạo)
  const [lessonTitle, setLessonTitle] = useState<string>('');
  const [subject, setSubject] = useState<string>(ALLOWED_SUBJECTS[0]);

  // Chế độ tạo bộ câu hỏi: Nhập trực tiếp file PDF bộ câu hỏi của giáo viên HOẶC Tạo bằng AI từ Sách Giáo Khoa
  const [quizCreationMode, setQuizCreationMode] = useState<'teacher_pdf' | 'ai_textbook'>('teacher_pdf');

  // Tải lên file PDF BỘ CÂU HỎI TRẮC NGHIỆM của giáo viên (kèm hình ảnh minh họa ở cả câu hỏi lẫn đáp án)
  const [teacherQuizPdfFileName, setTeacherQuizPdfFileName] = useState<string | null>(null);
  const [teacherQuizPdfFileSize, setTeacherQuizPdfFileSize] = useState<string | null>(null);
  const [teacherQuizPdfBase64, setTeacherQuizPdfBase64] = useState<string | null>(null);

  // Tải lên file PDF sách giáo khoa & Số lượng câu hỏi (dùng cho AI tạo câu hỏi & Tóm tắt bài học)
  const [pdfFileName, setPdfFileName] = useState<string | null>(null);
  const [pdfFileSize, setPdfFileSize] = useState<string | null>(null);
  const [pdfBase64, setPdfBase64] = useState<string | null>(null);
  const [questionCount, setQuestionCount] = useState<number>(5);

  // Saved Quiz detection & Grade-level Shared Quiz pool (strictly scoped by Khối lớp + Môn học)
  const [detectedSavedQuiz, setDetectedSavedQuiz] = useState<SavedLessonQuiz | null>(null);
  const [gradeSavedQuizzes, setGradeSavedQuizzes] = useState<SavedLessonQuiz[]>([]);
  const [useSavedQuiz, setUseSavedQuiz] = useState<boolean>(true);
  const [showSavedPreview, setShowSavedPreview] = useState<boolean>(false);

  // Preview before launching game
  const [previewQuestions, setPreviewQuestions] = useState<Question[] | null>(null);
  const [pendingConfig, setPendingConfig] = useState<RaceSetupConfig | null>(null);
  const [previewMeta, setPreviewMeta] = useState<{
    source: 'pdf_import' | 'ai';
    extractedImageCount?: number;
    totalPages?: number;
    detectedQuestionCount?: number;
  } | null>(null);

  // Tóm tắt nội dung bài học (Đặt ngay phía trên nút Bắt đầu trò chơi)
  const [lessonSummary, setLessonSummary] = useState<LessonSummaryData | null>(null);
  const [detectedSavedSummary, setDetectedSavedSummary] = useState<LessonSummaryData | null>(null);
  const [isSummarizingLesson, setIsSummarizingLesson] = useState<boolean>(false);
  const [summaryStatusMessage, setSummaryStatusMessage] = useState<string | null>(null);
  const [isSpeakingSummary, setIsSpeakingSummary] = useState<boolean>(false);
  const [isPausedSummary, setIsPausedSummary] = useState<boolean>(false);
  const [isSummaryFullscreenOpen, setIsSummaryFullscreenOpen] = useState<boolean>(false);

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [apiErrorBanner, setApiErrorBanner] = useState<{
    isQuotaError: boolean;
    message: string;
  } | null>(null);

  // Settings Modal state
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [hasApiKey, setHasApiKey] = useState<boolean>(false);

  useEffect(() => {
    const unsub = sound.subscribeSpeechStatus((st) => {
      setIsSpeakingSummary(st.isPlaying);
      setIsPausedSummary(st.isPaused);
    });
    return unsub;
  }, []);

  const showToast = (text: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToastMessage({ type, text });
    setTimeout(() => setToastMessage(null), 4000);
  };

  // Load saved grade groups & saved classes on mount, when opening modal, or when server storage finishes hydrating
  useEffect(() => {
    if (!isOpen) return;

    const loadSavedSetupState = () => {
      const classes = getSavedClassesFromLocalStorage();
      const gradeGroups = getSavedGradeGroupsFromLocalStorage();
      setSavedClasses(classes);
      setSavedGradeGroups(gradeGroups);

      const activeId = getActiveClassId();
      const current = classes.find((c) => c.classId === activeId) || classes[0];

      if (current) {
        setCurrentClassId(current.classId);
        setClassNameInput(current.className || '');
        setStudentsText(current.studentsText || '');
        setGameMode(current.gameMode || 'individual');
        setTeamCount(current.teamCount || 4);

        const matchedGrp = findGradeGroupForClass(
          current.classId,
          current.className,
          current.gradeGroupId
        );
        const resolvedGrpId = matchedGrp?.gradeId || '';
        setCurrentGradeGroupId(resolvedGrpId);
        setGradeNameInput(matchedGrp?.gradeName || '');
        setGradeMemberClassIds(matchedGrp?.classIds || []);

        const initialSubject = ensureAllowedSubject(current.subject);
        setSubject(initialSubject);

        const sharedQuizzes = getUniqueSavedQuizzesForGrade(
          current.classId,
          current.className,
          initialSubject,
          resolvedGrpId
        );
        setGradeSavedQuizzes(sharedQuizzes);

        const targetWeek = current.lastWeek || sharedQuizzes[0]?.weekNumber || 1;
        const quizInSubject = sharedQuizzes.find((q) => q.weekNumber === targetWeek) || sharedQuizzes[0];
        const targetLesson = quizInSubject?.lessonTitle || '';

        setWeekNumber(targetWeek);
        setLessonTitle(targetLesson);

        if (current.teamsConfig && current.teamsConfig.length > 0) {
          const mapped: Record<string, string> = {};
          current.teamsConfig.forEach((t) => {
            mapped[t.teamId] = t.studentNames.join('\n');
          });
          setTeamsCustomText((prev) => ({ ...prev, ...mapped }));
        }
      } else {
        setCurrentClassId('');
        setClassNameInput('');
        setStudentsText('');
        setSubject(ALLOWED_SUBJECTS[0]);
        setLessonTitle('');
        setGameMode('individual');
        setTeamCount(4);
        setGradeSavedQuizzes([]);
        if (gradeGroups.length > 0) {
          setCurrentGradeGroupId(gradeGroups[0].gradeId);
          setGradeNameInput(gradeGroups[0].gradeName);
          setGradeMemberClassIds(gradeGroups[0].classIds);
        } else {
          setCurrentGradeGroupId('');
          setGradeNameInput('');
          setGradeMemberClassIds([]);
        }
        setTeamsCustomText({
          'team-1': '',
          'team-2': '',
          'team-3': '',
          'team-4': '',
          'team-5': '',
          'team-6': '',
        });
      }

      setHasApiKey(Boolean(getStoredApiKey()));
    };

    loadSavedSetupState();
    setPreviewQuestions(null);
    setPendingConfig(null);

    const onHydrated = () => {
      loadSavedSetupState();
    };
    const onApiKeyUpdated = () => {
      setHasApiKey(Boolean(getStoredApiKey()));
      setApiErrorBanner(null);
    };
    window.addEventListener('classroom-storage-hydrated', onHydrated);
    window.addEventListener('gemini-api-key-updated', onApiKeyUpdated);
    return () => {
      window.removeEventListener('classroom-storage-hydrated', onHydrated);
      window.removeEventListener('gemini-api-key-updated', onApiKeyUpdated);
    };
  }, [isOpen]);

  // Tự động kiểm tra bộ câu hỏi đã lưu theo đúng (KHỐI LỚP + MÔN HỌC + Tên bài học / Tuần học)
  // Đảm bảo chuyển Khối lớp khác hoặc Môn học khác TUYỆT ĐỐI KHÔNG hiển thị câu hỏi của môn khác / khối khác!
  useEffect(() => {
    const sharedList = getUniqueSavedQuizzesForGrade(
      currentClassId,
      classNameInput,
      subject,
      currentGradeGroupId
    );
    setGradeSavedQuizzes(sharedList);

    if ((currentClassId || classNameInput.trim() || currentGradeGroupId) && (lessonTitle.trim() || weekNumber)) {
      const found = findSavedQuizForLesson(
        currentClassId,
        lessonTitle,
        classNameInput,
        weekNumber,
        subject,
        currentGradeGroupId
      );
      const hasSavedQuestions = Boolean(found && Array.isArray(found.questions) && found.questions.length > 0);
      setDetectedSavedQuiz(hasSavedQuestions ? found : null);
      setDetectedSavedSummary(found?.lessonSummary || null);

      if (found) {
        if (hasSavedQuestions && !pdfBase64) {
          setUseSavedQuiz(true);
        }
        if (!lessonTitle.trim() && found.lessonTitle) {
          setLessonTitle(found.lessonTitle);
        }
        if (found.lessonSummary && !pdfBase64) {
          setLessonSummary(found.lessonSummary);
        } else if (!found.lessonSummary && !isSummarizingLesson) {
          setLessonSummary(null);
        }
      } else if (!isSummarizingLesson) {
        setLessonSummary(null);
      }
    } else {
      setDetectedSavedQuiz(null);
      setDetectedSavedSummary(null);
    }
  }, [currentClassId, classNameInput, lessonTitle, weekNumber, subject, currentGradeGroupId, savedGradeGroups, pdfBase64]);

  if (!isOpen) return null;

  // Chức năng TÓM TẮT NỘI DUNG BÀI HỌC & PHÁT ÂM THANH (Đặt ngay phía trên nút Bắt đầu trò chơi)
  const handleSummarizeAndSpeakLesson = async () => {
    sound.unlockAudio();
    const rawLesson = (pendingConfig?.lessonTitle || lessonTitle || '').trim();
    if (!rawLesson) {
      showToast('Vui lòng nhập Tên bài học ở Ô 4 (ví dụ: Bài 1, Bài 2...) trước khi bấm Tóm tắt nội dung bài học!', 'error');
      return;
    }

    const activeGrp = savedGradeGroups.find((g) => g.gradeId === currentGradeGroupId);
    const cleanClassName = (pendingConfig?.className || classNameInput || 'Lớp học').trim();
    const detectedGradeNum =
      pendingConfig?.grade ||
      extractGradeFromClass(activeGrp?.gradeName || cleanClassName) ||
      4;

    setIsSummarizingLesson(true);
    setSummaryStatusMessage(
      `AI Gemini (gemini-3-flash-preview) đang trích xuất toàn bộ nội dung bài "${rawLesson.toUpperCase()}" (Môn ${subject} - Khối ${detectedGradeNum})...`
    );

    try {
      const activeSummaryPdfBase64 =
        quizCreationMode === 'teacher_pdf'
          ? teacherQuizPdfBase64 || pdfBase64
          : pdfBase64 || teacherQuizPdfBase64;
      const activeSummaryPdfName =
        quizCreationMode === 'teacher_pdf'
          ? teacherQuizPdfFileName || pdfFileName
          : pdfFileName || teacherQuizPdfFileName;
      const res = await summarizeLessonWithGemini({
        lessonTitle: rawLesson,
        subject: pendingConfig?.subject || subject,
        grade: detectedGradeNum,
        className: cleanClassName,
        content: `Trích xuất toàn bộ dữ liệu bài học "${rawLesson.toUpperCase()}" của môn ${pendingConfig?.subject || subject} (Khối ${detectedGradeNum}). Tài liệu tải lên: ${activeSummaryPdfName || 'Sách giáo khoa GDPT 2018'}. Tóm tắt đầy đủ các nội dung trọng tâm của bài học nhưng KHÔNG ĐƯỢC BỎ SÓT 1 NỘI DUNG NÀO.`,
        pdfBase64: activeSummaryPdfBase64,
        onStatusUpdate: (msg) => setSummaryStatusMessage(msg),
      });

      if (res.success && res.summary) {
        setLessonSummary(res.summary);
        if (res.summary.lessonTitle) {
          const upperResolved = res.summary.lessonTitle.trim().toUpperCase();
          setLessonTitle(upperResolved);
          if (pendingConfig) {
            setPendingConfig({
              ...pendingConfig,
              lessonTitle: upperResolved,
              lessonSummary: res.summary,
            });
          }
        }
        showToast(
          `Đã trích xuất & tóm tắt đầy đủ nội dung bài "${res.summary.lessonTitle.toUpperCase()}"! Đang phát âm thanh bài học...`,
          'success'
        );
        sound.speakLessonSummary(res.summary, {
          onStart: () => setIsSpeakingSummary(true),
          onEnd: () => setIsSpeakingSummary(false),
        });
      } else {
        if (res.isQuotaError || res.isAuthError) {
          setApiErrorBanner({
            isQuotaError: Boolean(res.isQuotaError),
            message: res.message || 'Vui lòng kiểm tra khóa API Gemini!',
          });
        }
        showToast(
          res.message ||
            'Không thể tóm tắt bài học từ Gemini AI. Vui lòng kiểm tra kết nối hoặc bấm "Cài Đặt API Key"!',
          'error'
        );
      }
    } catch (err: any) {
      showToast(
        err?.message || 'Lỗi kết nối khi tóm tắt nội dung bài học với Gemini AI!',
        'error'
      );
    } finally {
      setIsSummarizingLesson(false);
      setSummaryStatusMessage(null);
    }
  };

  const handleStartSpeakSummary = () => {
    sound.unlockAudio();
    if (!lessonSummary) return;
    sound.speakLessonSummary(lessonSummary, {
      onStart: () => {
        setIsSpeakingSummary(true);
        setIsPausedSummary(false);
      },
      onPause: () => {
        setIsSpeakingSummary(false);
        setIsPausedSummary(true);
      },
      onResume: () => {
        setIsSpeakingSummary(true);
        setIsPausedSummary(false);
      },
      onEnd: () => {
        setIsSpeakingSummary(false);
        setIsPausedSummary(false);
      },
    });
  };

  const handlePauseSpeakSummary = () => {
    sound.pauseSpeech();
  };

  const handleResumeSpeakSummary = () => {
    sound.unlockAudio();
    sound.resumeSpeech();
  };

  const handleStopSpeakSummary = () => {
    sound.stopSpeech();
    setIsSpeakingSummary(false);
    setIsPausedSummary(false);
  };

  // Lưu & Bắt đầu hiển thị Tóm tắt bài học Toàn màn hình (giống như Lưu & Bắt đầu trò chơi)
  const handleSaveAndStartFullscreenSummary = () => {
    if (!lessonSummary) {
      showToast('Chưa có nội dung tóm tắt bài học để lưu và hiển thị!', 'error');
      return;
    }
    handleSaveLessonSummary();
    sound.unlockAudio();
    onOpenFullscreenSummary?.(lessonSummary);
    setIsSummaryFullscreenOpen(true);
    if (!sound.isSpeechPlaying() && !sound.isSpeechPaused()) {
      sound.speakLessonSummary(lessonSummary);
    }
  };

  // Bắt đầu hiển thị Tóm tắt bài học Toàn màn hình chữ to rõ ràng cho học sinh đọc & nghe
  const handleStartFullscreenSummary = () => {
    if (!lessonSummary) return;
    sound.unlockAudio();
    onOpenFullscreenSummary?.(lessonSummary);
    setIsSummaryFullscreenOpen(true);
    if (!sound.isSpeechPlaying() && !sound.isSpeechPaused()) {
      sound.speakLessonSummary(lessonSummary);
    }
  };

  // Lưu Tóm tắt bài học để sử dụng cho những lần sau (giống như Lưu bộ câu hỏi khi bắt đầu trò chơi)
  const handleSaveLessonSummary = () => {
    if (!lessonSummary) {
      showToast('Chưa có nội dung tóm tắt bài học để lưu!', 'error');
      return;
    }

    const effectiveClassId =
      currentClassId && currentClassId !== '__new__'
        ? currentClassId
        : getActiveClassId() || `class-${Date.now()}`;
    const cleanClassName = (pendingConfig?.className || classNameInput || 'Lớp học').trim();
    const resolvedTitle = (
      lessonSummary.lessonTitle ||
      pendingConfig?.lessonTitle ||
      lessonTitle ||
      'BÀI HỌC'
    )
      .trim()
      .toUpperCase();
    const activeSubj = pendingConfig?.subject || subject;
    const activeWeek = pendingConfig?.weekNumber || weekNumber;

    const res = saveLessonSummaryForLessonAndClass(
      effectiveClassId,
      resolvedTitle,
      lessonSummary,
      activeSubj,
      lessonTitle || resolvedTitle,
      activeWeek,
      cleanClassName,
      currentGradeGroupId
    );

    const updatedShared = getUniqueSavedQuizzesForGrade(
      effectiveClassId,
      cleanClassName,
      activeSubj,
      currentGradeGroupId
    );
    setGradeSavedQuizzes(updatedShared);
    setDetectedSavedSummary(lessonSummary);
    setLessonTitle(resolvedTitle);
    showToast(res.message, res.success ? 'success' : 'error');
  };

  // Xóa Tóm tắt bài học đã lưu
  const handleDeleteSavedLessonSummary = () => {
    const effectiveClassId = currentClassId || getActiveClassId();
    const activeSubj = pendingConfig?.subject || subject;
    const activeWeek = pendingConfig?.weekNumber || weekNumber;
    const targetLesson =
      lessonSummary?.lessonTitle || pendingConfig?.lessonTitle || lessonTitle;

    const res = deleteSavedLessonSummaryForLesson(
      effectiveClassId,
      targetLesson,
      classNameInput,
      activeWeek,
      activeSubj,
      currentGradeGroupId
    );

    const updatedShared = getUniqueSavedQuizzesForGrade(
      effectiveClassId,
      classNameInput,
      activeSubj,
      currentGradeGroupId
    );
    setGradeSavedQuizzes(updatedShared);
    setDetectedSavedSummary(null);
    showToast(res.message, res.success ? 'info' : 'error');
  };

  // Chọn Khối lớp từ menu xổ xuống
  const handleSelectGradeGroup = (selectedGradeId: string) => {
    if (!selectedGradeId || selectedGradeId === '__new__') {
      setCurrentGradeGroupId('');
      setGradeNameInput('');
      setGradeMemberClassIds([]);
      setDetectedSavedQuiz(null);
      setGradeSavedQuizzes([]);
      showToast(
        'Nhập tên Khối lớp (VD: Khối lớp 3), chọn các lớp học hiện có (3A, 3B, 3C...) rồi bấm "💾 Lưu thông tin khối lớp"!',
        'info'
      );
      return;
    }

    const foundGrp = savedGradeGroups.find((g) => g.gradeId === selectedGradeId);
    if (foundGrp) {
      setCurrentGradeGroupId(foundGrp.gradeId);
      setGradeNameInput(foundGrp.gradeName);
      setGradeMemberClassIds(foundGrp.classIds || []);

      // Nếu lớp đang chọn không nằm trong Khối lớp mới chọn, tự động chuyển sang lớp đầu tiên thuộc Khối lớp này (nếu có)
      if (foundGrp.classIds.length > 0 && !foundGrp.classIds.includes(currentClassId)) {
        const firstMember = savedClasses.find((c) => foundGrp.classIds.includes(c.classId));
        if (firstMember) {
          handleSelectClass(firstMember.classId, foundGrp.gradeId);
          return;
        }
      }

      // Cập nhật lại kho câu hỏi theo đúng (Khối lớp mới + Môn học hiện tại)
      const nextShared = getUniqueSavedQuizzesForGrade(
        currentClassId,
        classNameInput,
        subject,
        foundGrp.gradeId
      );
      setGradeSavedQuizzes(nextShared);
      const quizInWeek = nextShared.find((q) => q.weekNumber === weekNumber) || nextShared[0] || null;
      setDetectedSavedQuiz(quizInWeek && quizInWeek.questions.length > 0 ? quizInWeek : null);
      setDetectedSavedSummary(quizInWeek?.lessonSummary || null);
      setLessonSummary(quizInWeek?.lessonSummary || null);
      setLessonTitle(quizInWeek ? quizInWeek.lessonTitle : '');

      showToast(`Đã chọn "${foundGrp.gradeName}"!`, 'info');
    }
  };

  // Bật/tắt thêm lớp học hiện tại vào Khối lớp đang khai báo
  const handleToggleClassInGradeGroup = (targetClassId: string) => {
    setGradeMemberClassIds((prev) =>
      prev.includes(targetClassId)
        ? prev.filter((id) => id !== targetClassId)
        : [...prev, targetClassId]
    );
  };

  // Lưu thông tin Khối lớp & Gán các lớp học đã chọn vào Khối lớp
  const handleSaveCurrentGradeGroup = () => {
    const cleanGradeName = gradeNameInput.trim();
    if (!cleanGradeName) {
      showToast('Vui lòng nhập tên Khối lớp (VD: Khối lớp 3, Khối 4...) trước khi bấm Lưu thông tin khối lớp!', 'error');
      return;
    }

    const res = saveGradeGroupData({
      gradeId: currentGradeGroupId && currentGradeGroupId !== '__new__' ? currentGradeGroupId : undefined,
      gradeName: cleanGradeName,
      classIds: gradeMemberClassIds,
    });

    const refreshedClasses = getSavedClassesFromLocalStorage();
    setSavedClasses(refreshedClasses);
    setSavedGradeGroups(res.allGrades);
    setCurrentGradeGroupId(res.savedGrade.gradeId);
    setGradeNameInput(res.savedGrade.gradeName);
    setGradeMemberClassIds(res.savedGrade.classIds);
    showToast(res.message, 'success');
  };

  // Xóa Khối lớp hiện tại
  const handleDeleteCurrentGradeGroup = () => {
    if (!currentGradeGroupId || currentGradeGroupId === '__new__') {
      showToast('Chưa chọn Khối lớp nào để xóa!', 'error');
      return;
    }
    const remaining = deleteGradeGroupData(currentGradeGroupId);
    const refreshedClasses = getSavedClassesFromLocalStorage();
    setSavedGradeGroups(remaining);
    setSavedClasses(refreshedClasses);

    if (remaining.length > 0) {
      setCurrentGradeGroupId(remaining[0].gradeId);
      setGradeNameInput(remaining[0].gradeName);
      setGradeMemberClassIds(remaining[0].classIds);
    } else {
      setCurrentGradeGroupId('');
      setGradeNameInput('');
      setGradeMemberClassIds([]);
    }
    showToast('Đã xóa Khối lớp thành công!', 'info');
  };

  // Thay đổi Môn học từ menu xổ xuống 4 lựa chọn (Tin học, Công nghệ, Kỹ năng số, Trí tuệ nhân tạo)
  const handleSelectSubject = (nextSubject: string) => {
    setSubject(nextSubject);
    const nextShared = getUniqueSavedQuizzesForGrade(
      currentClassId,
      classNameInput,
      nextSubject,
      currentGradeGroupId
    );
    setGradeSavedQuizzes(nextShared);

    // Kiểm tra xem ở môn học mới này, tuần hiện tại có bộ câu hỏi / tóm tắt nào đã lưu không
    const quizForWeekInNextSubj = nextShared.find((q) => q.weekNumber === weekNumber) || null;
    if (quizForWeekInNextSubj) {
      setLessonTitle(quizForWeekInNextSubj.lessonTitle);
      const hasQs = quizForWeekInNextSubj.questions.length > 0;
      setDetectedSavedQuiz(hasQs ? quizForWeekInNextSubj : null);
      setDetectedSavedSummary(quizForWeekInNextSubj.lessonSummary || null);
      setLessonSummary(quizForWeekInNextSubj.lessonSummary || null);
      if (hasQs) setUseSavedQuiz(true);
    } else {
      // Nếu tên bài học trước đó là của bộ câu hỏi đã lưu ở môn học cũ -> Xóa ngay để không nhầm lẫn giữa các môn!
      if (detectedSavedQuiz && lessonTitle.trim().toUpperCase() === detectedSavedQuiz.lessonTitle.trim().toUpperCase()) {
        setLessonTitle('');
      }
      setDetectedSavedQuiz(null);
      setDetectedSavedSummary(null);
      setLessonSummary(null);
    }
  };

  // Handle class selection change
  const handleSelectClass = (selectedId: string, overrideGradeGroupId?: string) => {
    if (selectedId === '__new__' || !selectedId) {
      setCurrentClassId('');
      setClassNameInput('');
      setStudentsText('');
      setTeamsCustomText({
        'team-1': '',
        'team-2': '',
        'team-3': '',
        'team-4': '',
        'team-5': '',
        'team-6': '',
      });
      showToast(
        'Đã chuyển sang chế độ tạo lớp mới. Sau khi lưu lớp, bạn có thể thêm lớp vào Khối lớp để dùng chung bộ câu hỏi của khối!',
        'info'
      );
      return;
    }

    const found = savedClasses.find((c) => c.classId === selectedId);
    if (found) {
      const prevGrp = findGradeGroupForClass(currentClassId, classNameInput, currentGradeGroupId);
      const nextGrp = findGradeGroupForClass(
        found.classId,
        found.className,
        overrideGradeGroupId || found.gradeGroupId
      );
      const isSameGradeGroup =
        prevGrp !== null && nextGrp !== null && prevGrp.gradeId === nextGrp.gradeId;

      setCurrentClassId(found.classId);
      setActiveClassId(found.classId);
      setClassNameInput(found.className);
      setStudentsText(found.studentsText || '');
      setGameMode(found.gameMode || 'individual');
      setTeamCount(found.teamCount || 4);

      if (nextGrp) {
        setCurrentGradeGroupId(nextGrp.gradeId);
        setGradeNameInput(nextGrp.gradeName);
        setGradeMemberClassIds(nextGrp.classIds);
      } else {
        setCurrentGradeGroupId('');
        setGradeNameInput('');
        setGradeMemberClassIds([]);
      }

      const activeSubj = isSameGradeGroup
        ? subject
        : ensureAllowedSubject(found.subject || subject);
      setSubject(activeSubj);

      const sharedForNext = getUniqueSavedQuizzesForGrade(
        found.classId,
        found.className,
        activeSubj,
        nextGrp?.gradeId
      );
      setGradeSavedQuizzes(sharedForNext);

      if (isSameGradeGroup && lessonTitle.trim()) {
        // Giữ nguyên bài học & tuần học khi chuyển giữa các lớp trong cùng 1 Khối lớp (VD: 3A -> 3B trong Khối lớp 3)
      } else {
        const nextWeek = found.lastWeek || sharedForNext[0]?.weekNumber || weekNumber;
        const matchedQuiz = sharedForNext.find((q) => q.weekNumber === nextWeek) || sharedForNext[0] || null;
        setWeekNumber(nextWeek);
        setLessonTitle(matchedQuiz ? matchedQuiz.lessonTitle : '');
        setDetectedSavedQuiz(matchedQuiz && matchedQuiz.questions.length > 0 ? matchedQuiz : null);
        setDetectedSavedSummary(matchedQuiz?.lessonSummary || null);
        setLessonSummary(matchedQuiz?.lessonSummary || null);
      }

      if (found.teamsConfig && found.teamsConfig.length > 0) {
        const mapped: Record<string, string> = {};
        found.teamsConfig.forEach((t) => {
          mapped[t.teamId] = t.studentNames.join('\n');
        });
        setTeamsCustomText((prev) => ({ ...prev, ...mapped }));
      } else {
        setTeamsCustomText({
          'team-1': '',
          'team-2': '',
          'team-3': '',
          'team-4': '',
          'team-5': '',
          'team-6': '',
        });
      }

      const gradeInfo = nextGrp ? ` (Thuộc "${nextGrp.gradeName}" - Môn ${activeSubj})` : '';
      showToast(`Đã tải thông tin ${found.className}${gradeInfo}!`, 'success');
    }
  };

  // Save current class data explicitly to LocalStorage / Firebase
  const handleSaveCurrentClass = async () => {
    const cleanName = classNameInput.trim();
    if (!cleanName) {
      showToast('Vui lòng nhập "Tên lớp hiển thị" (VD: Lớp 3A, Lớp 3B...) trước khi lưu!', 'error');
      return;
    }

    const teamsConfig = buildCurrentTeamsConfig();
    const effectiveClassId = currentClassId && currentClassId !== '__new__' ? currentClassId : `class-${Date.now()}`;
    const activeGrp = savedGradeGroups.find((g) => g.gradeId === currentGradeGroupId);

    const res = await saveClassData({
      classId: effectiveClassId,
      className: cleanName,
      gradeGroupId: activeGrp?.gradeId,
      gradeGroupName: activeGrp?.gradeName,
      subject,
      studentsText,
      gameMode,
      teamCount,
      teamsConfig,
      lastLessonTitle: lessonTitle,
      lastWeek: weekNumber,
      updatedAt: new Date().toISOString(),
    });

    const refreshed = getSavedClassesFromLocalStorage();
    const refreshedGroups = getSavedGradeGroupsFromLocalStorage();
    setSavedClasses(refreshed);
    setSavedGradeGroups(refreshedGroups);
    setCurrentClassId(res.savedClass.classId);
    if (activeGrp && !gradeMemberClassIds.includes(res.savedClass.classId)) {
      setGradeMemberClassIds((prev) => [...prev, res.savedClass.classId]);
    }
    showToast(res.message, res.success ? 'success' : 'error');
  };

  // Delete current class
  const handleDeleteCurrentClass = () => {
    if (!currentClassId || currentClassId === '__new__') {
      showToast('Chưa chọn lớp học nào để xóa!', 'error');
      return;
    }

    const remaining = deleteClassData(currentClassId);
    const refreshedGroups = getSavedGradeGroupsFromLocalStorage();
    setSavedClasses(remaining);
    setSavedGradeGroups(refreshedGroups);

    if (remaining.length > 0) {
      handleSelectClass(remaining[0].classId);
    } else {
      handleSelectClass('');
    }

    showToast(`Đã xóa lớp học thành công!`, 'info');
  };

  // Handle Textbook PDF upload (for AI Quiz Generation & Lesson Summary)
  const handlePdfUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setPdfFileName(file.name);
    const sizeKB = (file.size / 1024).toFixed(1);
    const sizeStr = file.size > 1024 * 1024 ? `${(file.size / (1024 * 1024)).toFixed(2)} MB` : `${sizeKB} KB`;
    setPdfFileSize(sizeStr);
    setUseSavedQuiz(false);

    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const cleanBase64 = result.split(',')[1] || result;
      setPdfBase64(cleanBase64);
    };
    reader.readAsDataURL(file);
  };

  // Handle Teacher's Ready-Made Quiz PDF upload (Exact text + exact cropped images from PDF)
  const handleTeacherQuizPdfUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setTeacherQuizPdfFileName(file.name);
    const sizeKB = (file.size / 1024).toFixed(1);
    const sizeStr = file.size > 1024 * 1024 ? `${(file.size / (1024 * 1024)).toFixed(2)} MB` : `${sizeKB} KB`;
    setTeacherQuizPdfFileSize(sizeStr);
    setQuizCreationMode('teacher_pdf');
    setUseSavedQuiz(false);
    setApiErrorBanner(null);

    if (!lessonTitle.trim()) {
      const cleanFileTitle = file.name
        .replace(/\.pdf$/i, '')
        .replace(/[_-]+/g, ' ')
        .trim();
      if (cleanFileTitle) {
        setLessonTitle(cleanFileTitle.toUpperCase());
      }
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const cleanBase64 = result.split(',')[1] || result;
      setTeacherQuizPdfBase64(cleanBase64);
      showToast(
        `Đã tải file PDF bộ câu hỏi "${file.name}" (${sizeStr}). Bấm nút phía dưới để trích xuất toàn bộ câu hỏi và hình ảnh!`,
        'success'
      );
    };
    reader.readAsDataURL(file);
  };

  const handleDownloadSamplePdf = () => {
    try {
      downloadSampleQuizPdfTemplate();
      showToast(
        'Đã tải xuống file PDF mẫu có sẵn hình ảnh minh họa (ở cả câu hỏi lẫn 4 đáp án). Bạn có thể xem mẫu hoặc tải lên lại ngay để kiểm thử!',
        'success'
      );
    } catch (err: any) {
      showToast(err?.message || 'Không thể tạo file PDF mẫu!', 'error');
    }
  };

  const handleDownloadSampleWord = () => {
    try {
      downloadSampleQuizWordTemplate();
      showToast(
        'Đã tải xuống file Word (.doc) mẫu có nhúng sẵn hình ảnh! Mở bằng Word để thay câu hỏi & dán ảnh của bạn, sau đó Lưu dưới dạng PDF rồi tải lên ứng dụng.',
        'success'
      );
    } catch (err: any) {
      showToast(err?.message || 'Không thể tạo file Word mẫu!', 'error');
    }
  };

  // Parse list of students from text
  const parseStudentsList = (): string[] => {
    return studentsText
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  };

  const studentCount = parseStudentsList().length;

  // Build current teams configuration
  const buildCurrentTeamsConfig = (): SavedTeamConfig[] => {
    const count = Math.min(teamCount, DEFAULT_TEAM_PRESETS.length);
    const result: SavedTeamConfig[] = [];

    for (let i = 0; i < count; i++) {
      const teamId = `team-${i + 1}`;
      const rawText = teamsCustomText[teamId] || '';
      const names = rawText
        .split('\n')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      result.push({
        teamId,
        teamName: DEFAULT_TEAM_PRESETS[i].name,
        studentNames: names,
      });
    }
    return result;
  };

  // Distribute students from Ô 2 into teams
  const handleAutoDistributeTeams = () => {
    const students = parseStudentsList();
    if (students.length === 0) {
      showToast('Vui lòng nhập danh sách học sinh ở Ô 2 trước khi phân bổ vào các nhóm!', 'error');
      return;
    }

    const count = Math.min(teamCount, DEFAULT_TEAM_PRESETS.length);
    const newCustom: Record<string, string> = { ...teamsCustomText };

    for (let i = 0; i < count; i++) {
      const teamId = `team-${i + 1}`;
      const assigned = students.filter((_, idx) => idx % count === i);
      newCustom[teamId] = assigned.join('\n');
    }

    setTeamsCustomText(newCustom);
    showToast('Đã tự động chia đều học sinh từ Ô 2 vào các nhóm!', 'success');
  };

  // Form submit: Use saved quiz, Import Teacher's Quiz PDF, or Extract AI questions from Textbook
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const isImportingTeacherPdf =
      !(detectedSavedQuiz && useSavedQuiz) && quizCreationMode === 'teacher_pdf';

    // Validate Ô 4: Tên bài học (nếu nhập PDF bộ câu hỏi mà chưa gõ tên bài, sẽ tự lấy từ tên file / tiêu đề PDF)
    const fallbackFileLessonTitle = teacherQuizPdfFileName
      ? teacherQuizPdfFileName.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim()
      : '';
    const effectiveRawLessonInput = (lessonTitle.trim() || (isImportingTeacherPdf ? fallbackFileLessonTitle : '')).trim();

    if (!effectiveRawLessonInput) {
      showToast('Vui lòng nhập tên bài học ở Ô 4 (ví dụ: "Bài 1" hoặc "Bài 2"...)!', 'error');
      return;
    }

    if (isImportingTeacherPdf && !teacherQuizPdfBase64) {
      showToast(
        'Vui lòng chọn tệp PDF bộ câu hỏi trắc nghiệm từ máy (hoặc bấm tải file mẫu về để hoàn thiện và tải lên lại)!',
        'error'
      );
      return;
    }

    // Validate Ô 2: Danh sách học sinh trong lớp nếu chơi cá nhân
    const students = parseStudentsList();
    if (gameMode === 'individual' && students.length === 0) {
      showToast('Vui lòng nhập Danh sách học sinh trong lớp (Ô 2) để tạo dây thừng riêng cho từng em!', 'error');
      return;
    }

    // Validate Ô 3: Nếu chơi theo nhóm, bắt buộc người dùng phải nhập danh sách học sinh trong từng nhóm
    const currentTeams = buildCurrentTeamsConfig();
    if (gameMode === 'team') {
      for (const t of currentTeams) {
        if (t.studentNames.length === 0) {
          showToast(
            `Bắt buộc nhập danh sách học sinh cho "${t.teamName}"! Vui lòng nhập học sinh hoặc bấm "⚡ Phân bổ tự động từ Ô 2".`,
            'error'
          );
          return;
        }
      }
    }

    // Ensure class is saved to persistence
    const effectiveClassId = currentClassId && currentClassId !== '__new__' ? currentClassId : `class-${Date.now()}`;
    const cleanClassName = classNameInput.trim() || 'Lớp học';
    const rawLessonInput = effectiveRawLessonInput;
    const upperLessonInput = rawLessonInput.toUpperCase();
    const activeGrp = savedGradeGroups.find((g) => g.gradeId === currentGradeGroupId);

    await saveClassData({
      classId: effectiveClassId,
      className: cleanClassName,
      gradeGroupId: activeGrp?.gradeId,
      gradeGroupName: activeGrp?.gradeName,
      subject,
      studentsText,
      gameMode,
      teamCount,
      teamsConfig: currentTeams,
      lastLessonTitle: upperLessonInput,
      lastWeek: weekNumber,
      updatedAt: new Date().toISOString(),
    });

    const setupConfig: RaceSetupConfig = {
      weekNumber,
      lessonTitle: detectedSavedQuiz && useSavedQuiz
        ? detectedSavedQuiz.lessonTitle.toUpperCase()
        : upperLessonInput,
      subject,
      className: cleanClassName,
      gameMode,
      questionCount,
      studentsText,
      teamsConfig: currentTeams,
      pdfFileName: (isImportingTeacherPdf ? teacherQuizPdfFileName : pdfFileName) || undefined,
      pdfBase64: isImportingTeacherPdf ? teacherQuizPdfBase64 : pdfBase64,
      lessonSummary: lessonSummary || detectedSavedSummary || detectedSavedQuiz?.lessonSummary || undefined,
    };

    // Case 1: Use previously saved questions for this lesson (preserving imported PDF images too!)
    if (detectedSavedQuiz && useSavedQuiz && detectedSavedQuiz.questions.length > 0) {
      sound.stopSpeech();
      setIsSpeakingSummary(false);
      onStartGame(setupConfig, normalizeQuestionVisuals(detectedSavedQuiz.questions));
      return;
    }

    setIsLoading(true);
    setApiErrorBanner(null);
    const detectedGradeNum =
      extractGradeFromClass(activeGrp?.gradeName || cleanClassName) || 4;

    // Case 2: Nhập trực tiếp bộ câu hỏi & hình ảnh thực tế từ FILE PDF CÂU HỎI của giáo viên
    if (quizCreationMode === 'teacher_pdf' && teacherQuizPdfBase64) {
      setStatusMessage(
        `Đang đọc file PDF "${teacherQuizPdfFileName || 'Bộ câu hỏi'}" để trích xuất nguyên văn câu hỏi, đáp án và cắt chính xác hình ảnh minh họa...`
      );
      try {
        const res = await importTeacherQuizFromPdf({
          pdfBase64: teacherQuizPdfBase64,
          lessonTitle: rawLessonInput,
          subject,
          grade: detectedGradeNum,
          className: cleanClassName,
          onStatusUpdate: (msg) => setStatusMessage(msg),
        });

        if (res.success && res.questions && res.questions.length > 0) {
          const resolvedUpperTitle = (res.resolvedLessonTitle || upperLessonInput)
            .trim()
            .toUpperCase();
          const finalQuestions = normalizeQuestionVisuals(res.questions);

          setLessonTitle(resolvedUpperTitle);
          setPreviewQuestions(finalQuestions);
          setPreviewMeta({
            source: 'pdf_import',
            extractedImageCount: res.extractedImageCount || 0,
            totalPages: res.totalPages,
            detectedQuestionCount: res.detectedQuestionCount,
          });
          setPendingConfig({
            ...setupConfig,
            grade: detectedGradeNum,
            questionCount: finalQuestions.length,
            lessonTitle: resolvedUpperTitle,
            lessonSummary: lessonSummary || undefined,
          });
          showToast(
            `Đã trích xuất đầy đủ ${finalQuestions.length} câu hỏi và ${res.extractedImageCount || 0} hình ảnh minh họa từ file PDF (${res.totalPages || 1} trang)!`,
            'success'
          );
        } else {
          if (res.isQuotaError || res.isAuthError) {
            setApiErrorBanner({
              isQuotaError: Boolean(res.isQuotaError),
              message: res.message || 'Vui lòng kiểm tra khóa API Gemini!',
            });
          }
          showToast(
            res.message ||
              'Không thể trích xuất bộ câu hỏi từ file PDF. Vui lòng kiểm tra lại định dạng PDF hoặc tải file mẫu chuẩn!',
            'error'
          );
        }
      } catch (err: any) {
        console.error(err);
        showToast(
          err?.message || 'Lỗi khi trích xuất bộ câu hỏi từ file PDF của giáo viên!',
          'error'
        );
      } finally {
        setIsLoading(false);
      }
      return;
    }

    // Case 3: Extract new questions with Gemini AI from Textbook PDF / Lesson title
    setStatusMessage(
      `AI Gemini (gemini-3-flash-preview) đang đọc kỹ nội dung "${upperLessonInput}" (Môn ${subject} - Khối ${detectedGradeNum}) và biên soạn ${questionCount} câu hỏi mới...`
    );

    try {
      const res = await extractQuizWithGemini({
        lessonTitle: rawLessonInput,
        subject,
        grade: detectedGradeNum,
        className: cleanClassName,
        questionCount,
        content: `Bám sát 100% nội dung bài học "${upperLessonInput}" của môn ${subject} (Khối ${detectedGradeNum} - Lớp ${cleanClassName}). Tài liệu tải lên: ${pdfFileName || 'Sách giáo khoa GDPT 2018'}. Bắt buộc tạo ${questionCount} câu hỏi hoàn toàn khác nhau (không lặp lại), có từ 1 đến 3 câu hỏi nâng cao và ưu tiên hình ảnh minh họa (chỉ hiển thị 1 trong 2 nơi: ở câu hỏi hoặc ở 4 đáp án).`,
        pdfBase64,
        onStatusUpdate: (msg) => setStatusMessage(msg),
      });

      if (res.success && res.questions && res.questions.length > 0) {
        const resolvedUpperTitle = (res.resolvedLessonTitle || upperLessonInput)
          .trim()
          .toUpperCase();
        const finalQuestions = normalizeQuestionVisuals(res.questions);

        setLessonTitle(resolvedUpperTitle);
        setPreviewQuestions(finalQuestions);
        setPreviewMeta({ source: 'ai' });
        setPendingConfig({
          ...setupConfig,
          grade: detectedGradeNum,
          lessonTitle: resolvedUpperTitle,
          lessonSummary: lessonSummary || undefined,
        });
      } else {
        if (res.isQuotaError || res.isAuthError) {
          setApiErrorBanner({
            isQuotaError: Boolean(res.isQuotaError),
            message: res.message || 'Vui lòng kiểm tra khóa API Gemini!',
          });
        }
        showToast(
          res.message ||
            'Chưa thể tạo câu hỏi từ Gemini AI. Vui lòng bấm "Cài Đặt API Key" (biểu tượng bánh răng) để kiểm tra khóa API!',
          'error'
        );
      }
    } catch (err: any) {
      console.error(err);
      showToast(
        err?.message ||
          'Lỗi kết nối khi tạo bộ câu hỏi với Gemini AI. Vui lòng thử lại hoặc kiểm tra khóa API!',
        'error'
      );
    } finally {
      setIsLoading(false);
    }
  };

  // Delete saved quiz for current lesson, subject & grade group
  const handleDeleteSavedQuiz = () => {
    const effectiveClassId = currentClassId || getActiveClassId();
    if (!effectiveClassId && !currentGradeGroupId) return;

    const targetName = detectedSavedQuiz?.lessonTitle || lessonTitle.trim().toUpperCase();
    const res = deleteSavedQuizForLesson(
      effectiveClassId,
      lessonTitle,
      classNameInput,
      weekNumber,
      subject,
      currentGradeGroupId
    );
    const updatedShared = getUniqueSavedQuizzesForGrade(
      effectiveClassId,
      classNameInput,
      subject,
      currentGradeGroupId
    );
    setGradeSavedQuizzes(updatedShared);
    setDetectedSavedQuiz(null);
    setUseSavedQuiz(false);
    setShowSavedPreview(false);
    showToast(res.message || `Đã xóa bộ câu hỏi đã lưu của bài "${targetName}"!`, 'info');
  };

  // Teacher evaluates questions and clicks SAVE & START
  const handleSaveAndStartGame = () => {
    if (!previewQuestions || !pendingConfig) return;
    sound.stopSpeech();
    setIsSpeakingSummary(false);

    const effectiveClassId = currentClassId || `class-${Date.now()}`;
    const upperTitle = pendingConfig.lessonTitle.toUpperCase();
    const res = saveQuizForLessonAndClass(
      effectiveClassId,
      upperTitle,
      previewQuestions,
      pendingConfig.subject,
      lessonTitle,
      pendingConfig.weekNumber,
      pendingConfig.className,
      currentGradeGroupId,
      lessonSummary || pendingConfig.lessonSummary
    );

    showToast(res.message, 'success');
    setTimeout(() => {
      onStartGame(
        {
          ...pendingConfig,
          lessonTitle: upperTitle,
          lessonSummary: lessonSummary || pendingConfig.lessonSummary,
        },
        previewQuestions
      );
    }, 400);
  };

  // Teacher starts game without saving
  const handleStartWithoutSaving = () => {
    if (!previewQuestions || !pendingConfig) return;
    sound.stopSpeech();
    setIsSpeakingSummary(false);
    onStartGame(
      {
        ...pendingConfig,
        lessonTitle: pendingConfig.lessonTitle.toUpperCase(),
        lessonSummary: lessonSummary || pendingConfig.lessonSummary,
      },
      previewQuestions
    );
  };

  const activeGradeGroupObj = findGradeGroupForClass(
    currentClassId,
    classNameInput,
    currentGradeGroupId
  );

  // Render khối TÓM TẮT NỘI DUNG TRỌNG TÂM BÀI HỌC (MỨC TRUNG BÌNH - ĐẦY ĐỦ 100% KIẾN THỨC) đặt ngay phía trên nút Bắt đầu trò chơi
  const renderLessonSummaryBox = () => (
    <div className="bg-gradient-to-br from-emerald-950/90 via-teal-950/85 to-slate-900 border-2 border-emerald-400/80 p-3 sm:p-4 rounded-2xl space-y-2.5 shadow-xl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-emerald-400 text-slate-950 flex items-center justify-center font-black text-base shrink-0 shadow">
            📖
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h4 className="text-xs sm:text-sm font-black text-emerald-300 uppercase tracking-wide">
                TÓM TẮT TRỌNG TÂM BÀI HỌC (MỨC TRUNG BÌNH • ĐẦY ĐỦ 100% KIẾN THỨC)
              </h4>
              {detectedSavedSummary && (
                <span className="px-2 py-0.5 rounded-full bg-amber-400/20 border border-amber-400/60 text-amber-300 font-black text-[10px]">
                  ★ ĐÃ LƯU TÓM TẮT DÙNG LẦN SAU
                </span>
              )}
            </div>
            <p className="text-[10px] sm:text-[11px] text-emerald-100/85">
              Độ dài mức trung bình vừa phải, đảm bảo đầy đủ toàn bộ kiến thức trọng tâm không bỏ sót và lưu lại để sử dụng cho những lần sau
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={isSummarizingLesson || isLoading}
            onClick={handleSummarizeAndSpeakLesson}
            className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-300 hover:from-emerald-300 hover:to-teal-200 text-slate-950 font-black text-xs flex items-center gap-1.5 shadow-md cursor-pointer disabled:opacity-50 transition-all"
          >
            {isSummarizingLesson ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>Đang tóm tắt trọng tâm...</span>
              </>
            ) : (
              <>
                <BookOpen className="w-3.5 h-3.5" />
                <span>
                  {lessonSummary ? '🔄 Tóm tắt mới bằng AI' : '📖 Tóm tắt trọng tâm bài học'}
                </span>
              </>
            )}
          </button>

          {lessonSummary && (
            <>
              {/* Cụm nút Phát âm thanh / Tạm dừng / Tiếp tục / Dừng hẳn */}
              {isSpeakingSummary ? (
                <button
                  type="button"
                  onClick={handlePauseSpeakSummary}
                  className="px-3 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs flex items-center gap-1.5 shadow-md cursor-pointer border border-white transition-all"
                  title="Tạm dừng ngay đoạn văn bản đang đọc"
                >
                  <Pause className="w-3.5 h-3.5 fill-slate-950" />
                  <span>⏸️ Tạm dừng</span>
                </button>
              ) : isPausedSummary ? (
                <button
                  type="button"
                  onClick={handleResumeSpeakSummary}
                  className="px-3 py-1.5 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-xs flex items-center gap-1.5 shadow-md cursor-pointer border border-white animate-pulse transition-all"
                  title="Tiếp tục phát đoạn văn bản còn lại"
                >
                  <Play className="w-3.5 h-3.5 fill-slate-950" />
                  <span>▶️ Tiếp tục</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleStartSpeakSummary}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white border border-indigo-400 font-black text-xs flex items-center gap-1.5 shadow-md cursor-pointer transition-all"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>🔊 Nghe đọc tóm tắt</span>
                </button>
              )}

              {(isSpeakingSummary || isPausedSummary) && (
                <button
                  type="button"
                  onClick={handleStopSpeakSummary}
                  className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-600 font-bold text-xs flex items-center gap-1 shadow-md cursor-pointer transition-all"
                  title="Dừng hẳn phát âm thanh"
                >
                  <VolumeX className="w-3.5 h-3.5 text-rose-400" />
                  <span>Dừng hẳn</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleSaveLessonSummary}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-300/60 font-black text-xs flex items-center gap-1.5 shadow-md cursor-pointer transition-all"
                title="Lưu nội dung tóm tắt bài học này vào Khối lớp & Lớp học để sử dụng cho những lần sau"
              >
                <Save className="w-3.5 h-3.5" />
                <span>💾 Lưu tóm tắt</span>
              </button>

              {detectedSavedSummary && (
                <button
                  type="button"
                  onClick={handleDeleteSavedLessonSummary}
                  className="px-2.5 py-1.5 rounded-xl bg-rose-900/90 hover:bg-rose-800 text-rose-100 border border-rose-500/60 font-bold text-xs flex items-center gap-1 shadow-md cursor-pointer transition-all"
                  title="Xóa bản tóm tắt bài học đã lưu"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Xóa tóm tắt đã lưu</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {isSummarizingLesson && summaryStatusMessage && (
        <div className="bg-slate-950/80 border border-emerald-500/50 rounded-xl p-2.5 flex items-center gap-2 text-xs text-emerald-200">
          <RefreshCw className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
          <span className="font-bold">{summaryStatusMessage}</span>
        </div>
      )}

      {lessonSummary && (
        <div className="space-y-2.5">
          <div className="bg-slate-950/90 border border-emerald-500/50 rounded-xl p-3 space-y-2.5 max-h-60 overflow-y-auto text-left">
            {/* 1. Tên bài học */}
            <div className="border-b border-slate-800 pb-2">
              <div className="text-[10px] font-black text-amber-400 uppercase tracking-wider">
                1. TÊN BÀI HỌC:
              </div>
              <div className="text-xs sm:text-sm font-black text-white uppercase mt-0.5">
                {lessonSummary.lessonTitle}
              </div>
            </div>

            {/* 2. Nội dung tóm tắt bài học ở mức trung bình, đầy đủ 100% kiến thức */}
            <div className="space-y-2">
              <div className="text-[10px] font-black text-emerald-400 uppercase tracking-wider">
                2. NỘI DUNG TÓM TẮT BÀI HỌC (MỨC TRUNG BÌNH • ĐẦY ĐỦ 100% KIẾN THỨC TRỌNG TÂM):
              </div>

              {lessonSummary.overview && (
                <div className="text-xs text-slate-200 font-semibold bg-slate-900/90 border border-slate-800 rounded-lg p-2 leading-relaxed">
                  {lessonSummary.overview}
                </div>
              )}

              {Array.isArray(lessonSummary.sections) && lessonSummary.sections.length > 0 && (
                <div className="space-y-2">
                  {lessonSummary.sections.map((sec, sIdx) => (
                    <div
                      key={sIdx}
                      className="bg-slate-900/95 border border-emerald-500/30 rounded-xl p-2.5 space-y-1"
                    >
                      {sec.heading && (
                        <div className="text-xs font-black text-amber-300">
                          {sec.heading}
                        </div>
                      )}
                      <ul className="space-y-1 pl-3 list-disc text-xs text-slate-200 leading-relaxed">
                        {sec.points.map((pt, pIdx) => (
                          <li key={pIdx} className="break-words">
                            {pt}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}

              {lessonSummary.keyTakeaway && (
                <div className="bg-amber-950/60 border border-amber-400/50 rounded-xl p-2.5 text-xs text-amber-200 font-bold leading-relaxed">
                  🎯 <strong className="text-amber-300 uppercase">Ghi nhớ & Yêu cầu cần đạt:</strong>{' '}
                  {lessonSummary.keyTakeaway}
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
                {detectedSavedSummary
                  ? 'BẮT ĐẦU HIỂN THỊ TÓM TẮT ĐÃ LƯU'
                  : 'BẮT ĐẦU HIỂN THỊ TOÀN MÀN HÌNH'}
              </span>
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
        <div className="bg-slate-900 border-2 border-amber-400 w-full max-w-2xl rounded-3xl p-3.5 sm:p-6 shadow-2xl text-white relative animate-in zoom-in-95 duration-200 max-h-[96dvh] flex flex-col">
          {/* Header Bar with Settings Gear & Close Button */}
          <div className="flex items-center justify-between pb-2.5 border-b border-slate-800 shrink-0 gap-2">
            <button
              type="button"
              onClick={() => {
                useGameStore.getState().resetRace();
                useGameStore.getState().setViewMode('classroom');
                onClose();
              }}
              title="Bấm vào biểu tượng ứng dụng để quay lại màn hình chính khi bắt đầu trò chơi"
              className="group flex items-center gap-2.5 min-w-0 text-left cursor-pointer focus:outline-none"
            >
              <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-gradient-to-tr from-amber-400 to-orange-500 text-slate-950 flex items-center justify-center text-lg sm:text-xl font-black shadow-md shrink-0 group-hover:scale-105 transition-transform">
                🌳
              </div>
              <div className="min-w-0">
                <h3 className="text-sm sm:text-lg font-black text-white group-hover:text-amber-300 tracking-wide truncate transition-colors">
                  CHINH PHỤC ĐỈNH TRI THỨC
                </h3>
                <p className="text-[11px] sm:text-xs font-bold text-amber-300 truncate">
                  Ứng dụng được phát triển bởi thầy giáo Lê Văn Phi
                </p>
              </div>
            </button>

            {/* Actions: Settings Gear (Cài đặt Gemini API) & Close Button */}
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setIsSettingsOpen(true)}
                title="Cài đặt khóa Gemini API (Chỉ cần nhập 1 lần duy nhất)"
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-400 hover:text-amber-300 font-bold text-xs transition-colors cursor-pointer"
              >
                <Settings className="w-4 h-4" />
                <span className="hidden sm:inline">Cài Đặt API Key</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="w-8 h-8 rounded-xl bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer transition-colors"
                title="Đóng bảng thiết lập"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Toast Notification when class data or quiz is saved/loaded */}
          {toastMessage && (
            <div
              className={`my-2 border px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-2 shrink-0 animate-in fade-in ${
                toastMessage.type === 'success'
                  ? 'bg-emerald-950/80 border-emerald-500 text-emerald-200'
                  : toastMessage.type === 'error'
                  ? 'bg-rose-950/80 border-rose-500 text-rose-200'
                  : 'bg-indigo-950/80 border-indigo-500 text-indigo-200'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{toastMessage.text}</span>
            </div>
          )}

          {/* Prominent Gemini API Key Quota / Error Banner (Yêu cầu thay đổi API KEY GEMINI khi hết Quota) */}
          {apiErrorBanner && (() => {
            const storedApiKeyNow = getStoredApiKey();
            const activeKeyHint = storedApiKeyNow
              ? `Đang dùng khóa cá nhân: ${storedApiKeyNow.slice(0, 6)}...${storedApiKeyNow.slice(-4)}`
              : 'Đang dùng khóa mặc định máy chủ (chưa lưu khóa cá nhân)';
            return (
              <div className="my-2 bg-rose-950/95 border-2 border-rose-400 p-3 rounded-2xl text-xs text-rose-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 shrink-0 shadow-lg">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-black text-rose-300 uppercase">
                      {apiErrorBanner.isQuotaError
                        ? '⚠️ CẢNH BÁO HẾT HẠN MỨC (QUOTA) GEMINI API KEY'
                        : '🔑 YÊU CẦU KIỂM TRA / THAY ĐỔI GEMINI API KEY'}
                    </div>
                    <p className="font-semibold text-rose-100 leading-snug">
                      {apiErrorBanner.message}
                    </p>
                    <p className="text-[11px] font-mono text-amber-200/90">
                      {activeKeyHint}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsSettingsOpen(true)}
                  className="w-full sm:w-auto px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 shrink-0 shadow cursor-pointer"
                >
                  <Settings className="w-4 h-4" />
                  <span>Thay Đổi API KEY GEMINI</span>
                </button>
              </div>
            );
          })()}

          {/* If previewing extracted / generated questions to evaluate & save */}
          {previewQuestions && pendingConfig ? (
            <div className="flex-1 overflow-y-auto py-3 space-y-3 pr-1 text-left">
              <div className="bg-indigo-950/80 border-2 border-amber-400/70 p-3.5 rounded-2xl space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-black text-emerald-300 uppercase flex items-center gap-1.5">
                    {previewMeta?.source === 'pdf_import' ? (
                      <FileCheck2 className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <Sparkles className="w-4 h-4 text-amber-400" />
                    )}
                    {previewMeta?.source === 'pdf_import'
                      ? `ĐÃ ĐỌC ${previewQuestions.length} CÂU HỎI TỪ FILE PDF GIÁO VIÊN (${pendingConfig.subject}):`
                      : `ĐÃ TẠO BỘ ${previewQuestions.length} CÂU HỎI (${pendingConfig.subject}):`}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {previewMeta?.source === 'pdf_import' && (
                      <>
                        {previewMeta.detectedQuestionCount ? (
                          <span className="bg-sky-600/90 border border-sky-300/60 text-white px-2 py-0.5 rounded-lg font-black">
                            ✓ Khớp {previewQuestions.length}/{Math.max(previewQuestions.length, previewMeta.detectedQuestionCount)} câu
                          </span>
                        ) : null}
                        <span className="bg-emerald-600/90 border border-emerald-300/60 text-white px-2 py-0.5 rounded-lg font-black flex items-center gap-1">
                          <ImageIcon className="w-3 h-3" />
                          <span>{previewMeta.extractedImageCount || 0} hình ảnh trích xuất</span>
                        </span>
                      </>
                    )}
                    {previewQuestions.some((q) => q.isAdvanced || q.difficulty === 'nang_cao') && (
                      <span className="bg-purple-600/90 border border-purple-300/60 text-white px-2 py-0.5 rounded-lg font-black">
                        🌟 {previewQuestions.filter((q) => q.isAdvanced || q.difficulty === 'nang_cao').length} câu nâng cao
                      </span>
                    )}
                    <span className="text-slate-300">
                      {activeGradeGroupObj ? (
                        <>
                          Khối: <strong className="text-amber-300">{activeGradeGroupObj.gradeName}</strong> •{' '}
                        </>
                      ) : null}
                      Lớp: <strong className="text-white">{pendingConfig.className}</strong>
                    </span>
                  </div>
                </div>

                {/* ACCURATE UPPERCASE LESSON TITLE DISPLAY */}
                <div className="bg-slate-950/90 border border-amber-400/50 rounded-xl px-3 py-2">
                  <div className="text-[10px] text-slate-400 font-bold uppercase">
                    TÊN BÀI HỌC CHÍNH XÁC (IN HOA) — MÔN {pendingConfig.subject.toUpperCase()}:
                  </div>
                  <div className="text-sm sm:text-base font-black text-amber-300 uppercase tracking-wide">
                    {pendingConfig.lessonTitle.toUpperCase()}
                  </div>
                </div>

                {previewMeta?.source === 'pdf_import' && (
                  <div className="text-[11px] text-emerald-200/90 font-semibold">
                    💡 Mẹo kiểm tra nhanh: Thầy/Cô có thể bấm trực tiếp vào một đáp án A/B/C/D bên dưới nếu muốn đổi đáp án đúng trước khi Lưu & Bắt đầu!
                  </div>
                )}
              </div>

              {/* Questions list supporting question image, option images, AND both_images from Teacher PDF */}
              <div className="space-y-3 max-h-[45vh] overflow-y-auto pr-1">
                {previewQuestions.map((q, idx) => {
                  const qMode = resolveVisualDisplayMode(q);
                  const showQImg = qMode === 'question_image' || qMode === 'both_images';
                  const uniformOpts =
                    qMode === 'options_image' || qMode === 'both_images'
                      ? getUniformOptionVisuals(q)
                      : null;
                  const isAdv = Boolean(q.isAdvanced || q.difficulty === 'nang_cao');
                  const isPdfQ = q.sourceType === 'pdf_import';
                  const spokenPreviewOpts = q.options.map((o, oIdx) =>
                    stripOptionPrefix(o) || `Hình ${String.fromCharCode(65 + oIdx)}`
                  );
                  return (
                    <div
                      key={q.id || idx}
                      className={`p-3 rounded-2xl space-y-2 text-xs border ${
                        isAdv
                          ? 'bg-gradient-to-br from-purple-950/70 via-slate-800/95 to-slate-900 border-purple-400/70'
                          : 'bg-slate-800/90 border-slate-700'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="bg-amber-400 text-slate-950 text-[10px] px-2 py-0.5 rounded font-black shrink-0">
                            Câu {idx + 1}
                          </span>
                          {isAdv && (
                            <span className="bg-gradient-to-r from-purple-500 to-pink-500 text-white text-[10px] px-2 py-0.5 rounded-md font-black shrink-0 shadow">
                              🌟 CÂU HỎI NÂNG CAO
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() =>
                              sound.speakQuestionAndOptions(idx + 1, q.question, spokenPreviewOpts)
                            }
                            title="Nghe máy đọc câu hỏi và 4 đáp án"
                            className="px-2 py-0.5 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-black flex items-center gap-1 cursor-pointer shadow"
                          >
                            <Volume2 className="w-3 h-3" />
                            <span>Nghe đọc</span>
                          </button>
                          <span className="text-[10px] font-bold text-slate-300 bg-slate-900/90 border border-slate-700 px-2 py-0.5 rounded-md">
                            {qMode === 'both_images'
                              ? '🖼️ Ảnh ở cả câu hỏi & đáp án'
                              : showQImg
                              ? '🖼️ Minh họa trong câu hỏi'
                              : uniformOpts
                              ? '🖼️ Minh họa trong 4 đáp án'
                              : '📝 Câu hỏi văn bản'}
                          </span>
                          {previewQuestions.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                setPreviewQuestions((prev) =>
                                  prev ? prev.filter((_, rIdx) => rIdx !== idx) : prev
                                );
                              }}
                              title="Xóa câu hỏi này khỏi bộ đề"
                              className="p-1 rounded-md bg-rose-950/90 hover:bg-rose-800 text-rose-300 border border-rose-500/50 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="text-white font-extrabold text-xs sm:text-sm leading-snug">
                        {q.question}
                      </div>

                      {showQImg && (
                        <div className="pl-2 sm:pl-6">
                          <QuestionVisualIllustration
                            question={q}
                            index={idx + 1}
                            compact={Boolean(uniformOpts)}
                          />
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pl-2 sm:pl-6">
                        {q.options.map((opt, optIdx) => {
                          const optImg = q.optionImageUrls?.[optIdx] || null;
                          const strippedOpt = stripOptionPrefix(opt);
                          const isCorrect = optIdx === q.correctIndex;
                          return (
                            <button
                              key={optIdx}
                              type="button"
                              onClick={() => {
                                setPreviewQuestions((prev) =>
                                  prev
                                    ? prev.map((item, qIdx) =>
                                        qIdx === idx ? { ...item, correctIndex: optIdx } : item
                                      )
                                    : prev
                                );
                              }}
                              title="Bấm vào đây để chọn làm đáp án đúng"
                              className={`p-2 rounded-xl text-[11px] flex flex-col gap-1.5 text-left transition-all cursor-pointer ${
                                isCorrect
                                  ? 'bg-emerald-950/85 border-2 border-emerald-400 text-emerald-200 font-bold shadow'
                                  : 'bg-slate-900/60 hover:bg-slate-900 text-slate-300 border border-slate-800 hover:border-slate-600'
                              }`}
                            >
                              {uniformOpts && (
                                <OptionVisualIllustration
                                  optionText={strippedOpt}
                                  visualSpec={uniformOpts[optIdx]}
                                  optionSvg={q.optionSvgs?.[optIdx]}
                                  optionImageUrl={optImg}
                                  isPdfImport={isPdfQ}
                                  optionIndex={optIdx}
                                  visualType={q.visualType}
                                  questionText={q.question}
                                />
                              )}
                              <div className="flex items-center gap-1.5 w-full">
                                <span
                                  className={`w-5 h-5 rounded-full text-[10px] font-black flex items-center justify-center shrink-0 ${
                                    isCorrect
                                      ? 'bg-emerald-400 text-slate-950'
                                      : 'bg-slate-800 text-slate-200'
                                  }`}
                                >
                                  {String.fromCharCode(65 + optIdx)}
                                </span>
                                <span className="flex-1 break-words">
                                  {strippedOpt || (optImg ? `Hình ${String.fromCharCode(65 + optIdx)}` : '')}
                                </span>
                                {isCorrect && (
                                  <Check className="w-3.5 h-3.5 text-emerald-400 ml-auto shrink-0" />
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* CHỨC NĂNG TÓM TẮT NỘI DUNG BÀI HỌC ĐẶT NGAY PHÍA TRÊN BẮT ĐẦU TRÒ CHƠI */}
              {renderLessonSummaryBox()}

              {/* Action Buttons for Preview */}
              <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={handleSaveAndStartGame}
                  className="flex-1 py-3 px-4 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-black text-xs sm:text-sm rounded-xl flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 cursor-pointer"
                >
                  <Save className="w-4 h-4 fill-slate-950" />
                  <span>
                    💾 LƯU VÀO {activeGradeGroupObj ? activeGradeGroupObj.gradeName.toUpperCase() : 'KHỐI LỚP'} ({pendingConfig.subject.toUpperCase()}) & BẮT ĐẦU
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleStartWithoutSaving}
                  className="py-2.5 px-4 bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white rounded-xl text-xs font-bold border border-slate-700 cursor-pointer"
                >
                  Vào chơi ngay (Chưa lưu)
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setPreviewQuestions(null);
                    setPendingConfig(null);
                    setPreviewMeta(null);
                  }}
                  className="py-2.5 px-3 bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-slate-200 rounded-xl text-xs font-bold border border-slate-800 cursor-pointer"
                >
                  Quay lại chỉnh sửa
                </button>
              </div>
            </div>
          ) : (
            /* Scrollable Form Body */
            <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto py-2.5 space-y-3 pr-1 text-left text-xs">
              {/* KHAI BÁO & LƯU THÔNG TIN KHỐI LỚP (GÁN CÁC LỚP 3A, 3B, 3C... VÀO KHỐI LỚP ĐỂ DÙNG CHUNG BỘ CÂU HỎI) */}
              <div className="bg-slate-800/90 p-3 rounded-2xl border border-amber-500/50 space-y-2.5 shadow-md">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <label className="flex items-center gap-1.5 font-bold text-amber-300 uppercase">
                    <Layers className="w-4 h-4 text-amber-400" />
                    <span>Khối lớp (Lưu bộ câu hỏi dùng chung cho các lớp trong khối)</span>
                  </label>

                  <div className="flex items-center gap-1.5">
                    {currentGradeGroupId && currentGradeGroupId !== '__new__' && (
                      <button
                        type="button"
                        onClick={handleDeleteCurrentGradeGroup}
                        className="px-2 py-1 bg-rose-950 hover:bg-rose-900 border border-rose-600 text-rose-300 rounded-lg font-bold text-[11px] flex items-center gap-1 cursor-pointer transition-colors"
                        title="Xóa khối lớp này"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Xóa khối</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleSaveCurrentGradeGroup}
                      className="px-2.5 py-1 bg-amber-400 hover:bg-amber-300 text-slate-950 rounded-lg font-black text-[11px] flex items-center gap-1 cursor-pointer transition-colors shadow-sm"
                      title="Lưu thông tin khối lớp và danh sách các lớp thuộc khối này"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>💾 Lưu thông tin khối lớp</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <span className="text-[11px] text-slate-300 block mb-1">Chọn khối lớp đã lưu:</span>
                    <select
                      value={currentGradeGroupId}
                      onChange={(e) => handleSelectGradeGroup(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-white font-bold text-xs focus:outline-none focus:border-amber-400"
                    >
                      {savedGradeGroups.length === 0 ? (
                        <option value="">-- Chưa có khối lớp nào (Nhập bên phải để lưu) --</option>
                      ) : (
                        savedGradeGroups.map((grp) => {
                          const memberNames = savedClasses
                            .filter((c) => grp.classIds.includes(c.classId))
                            .map((c) => c.className)
                            .join(', ');
                          return (
                            <option key={grp.gradeId} value={grp.gradeId}>
                              {grp.gradeName} {memberNames ? `(${memberNames})` : '(Chưa gán lớp)'}
                            </option>
                          );
                        })
                      )}
                      <option value="__new__">+ Nhập và tạo khối lớp mới...</option>
                    </select>
                  </div>

                  <div>
                    <span className="text-[11px] text-slate-300 block mb-1">Tên khối lớp khai báo:</span>
                    <input
                      type="text"
                      value={gradeNameInput}
                      onChange={(e) => setGradeNameInput(e.target.value)}
                      placeholder="Nhập tên khối lớp (VD: Khối lớp 3, Khối 4...)"
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-white font-bold text-xs focus:outline-none focus:border-amber-400 placeholder:text-slate-500"
                    />
                  </div>
                </div>

                {/* Chọn các lớp học đã có hiện tại để thêm vào Khối lớp */}
                <div className="bg-slate-900/80 border border-slate-700/80 rounded-xl p-2.5 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="text-[11px] font-bold text-slate-200">
                      Thêm các lớp học đã có hiện tại vào {gradeNameInput.trim() ? `"${gradeNameInput.trim()}"` : 'khối lớp này'}:
                    </span>
                    <span className="text-[10px] text-amber-300">
                      Tích chọn các lớp (VD: 3A, 3B, 3C) rồi bấm "💾 Lưu thông tin khối lớp"
                    </span>
                  </div>

                  {savedClasses.length === 0 ? (
                    <div className="text-[11px] text-slate-400 italic">
                      Chưa có lớp học nào được lưu. Hãy nhập và lưu các lớp học (VD: 3A, 3B, 3C) ở mục Lớp học bên dưới, sau đó tích chọn vào khối lớp!
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {savedClasses.map((cls) => {
                        const isChecked = gradeMemberClassIds.includes(cls.classId);
                        const otherGrp = savedGradeGroups.find(
                          (g) => g.gradeId !== currentGradeGroupId && g.classIds.includes(cls.classId)
                        );
                        return (
                          <button
                            key={cls.classId}
                            type="button"
                            onClick={() => handleToggleClassInGradeGroup(cls.classId)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold flex items-center gap-1.5 cursor-pointer transition-all border ${
                              isChecked
                                ? 'bg-amber-400 text-slate-950 border-amber-300 font-black shadow'
                                : 'bg-slate-800 text-slate-300 border-slate-700 hover:border-amber-400/60 hover:text-white'
                            }`}
                          >
                            <span
                              className={`w-3.5 h-3.5 rounded flex items-center justify-center border ${
                                isChecked
                                  ? 'bg-slate-950 border-slate-950 text-amber-400'
                                  : 'border-slate-500'
                              }`}
                            >
                              {isChecked && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                            </span>
                            <span>{cls.className}</span>
                            {otherGrp && !isChecked && (
                              <span className="text-[9px] text-slate-400 font-normal">
                                ({otherGrp.gradeName})
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* LỚP HỌC (HOÀN TOÀN KHÔNG DỮ LIỆU MẪU - TỰ NHẬP VÀO RỒI BẤM LƯU - CÓ NÚT XÓA LỚP) */}
              <div className="bg-slate-800/80 p-3 rounded-2xl border border-indigo-500/40 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <label className="flex items-center gap-1.5 font-bold text-indigo-300 uppercase">
                    <GraduationCap className="w-4 h-4 text-indigo-400" />
                    <span>Lớp học (Lưu vĩnh viễn khi bấm Lưu)</span>
                  </label>

                  <div className="flex items-center gap-1.5">
                    {currentClassId && currentClassId !== '__new__' && (
                      <button
                        type="button"
                        onClick={handleDeleteCurrentClass}
                        className="px-2 py-1 bg-rose-950 hover:bg-rose-900 border border-rose-600 text-rose-300 rounded-lg font-bold text-[11px] flex items-center gap-1 cursor-pointer transition-colors"
                        title="Xóa vĩnh viễn lớp học này khỏi danh sách đã lưu"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Xóa lớp này</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleSaveCurrentClass}
                      className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg font-bold text-[11px] flex items-center gap-1 cursor-pointer transition-colors shadow-sm"
                      title="Lưu lại danh sách học sinh và phân bổ nhóm của lớp này"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>💾 Lưu thông tin lớp</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <span className="text-[11px] text-slate-300 block mb-1">Chọn lớp học đã lưu:</span>
                    <select
                      value={currentClassId}
                      onChange={(e) => handleSelectClass(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-white font-bold text-xs focus:outline-none focus:border-indigo-400"
                    >
                      {savedClasses.length === 0 ? (
                        <option value="">-- Chưa có lớp học nào (Nhập bên dưới để lưu) --</option>
                      ) : (
                        savedClasses.map((cls) => {
                          const count = cls.studentsText ? cls.studentsText.split('\n').filter((s) => s.trim()).length : 0;
                          const grp = findGradeGroupForClass(cls.classId, cls.className, cls.gradeGroupId);
                          return (
                            <option key={cls.classId} value={cls.classId}>
                              {cls.className} {grp ? `[${grp.gradeName}]` : ''} {count > 0 ? `(${count} HS)` : '(0 HS)'}
                            </option>
                          );
                        })
                      )}
                      <option value="__new__">+ Nhập và tạo lớp mới...</option>
                    </select>
                  </div>

                  <div>
                    <span className="text-[11px] text-slate-300 block mb-1">Tên lớp hiển thị:</span>
                    <input
                      type="text"
                      value={classNameInput}
                      onChange={(e) => setClassNameInput(e.target.value)}
                      placeholder="Nhập tên lớp (VD: 3A, 3B, 3C...)"
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-white font-bold text-xs focus:outline-none focus:border-indigo-400 placeholder:text-slate-500"
                    />
                  </div>
                </div>
              </div>

              {/* Ô 1: LỰA CHỌN TUẦN HỌC (TỪ TUẦN 1 ĐẾN TUẦN 35) */}
              <div className="bg-slate-800/70 p-3 rounded-2xl border border-slate-700">
                <label className="flex items-center gap-1.5 font-bold text-amber-300 uppercase mb-1.5">
                  <Calendar className="w-4 h-4 text-amber-400" />
                  <span>Ô 1: Lựa chọn tuần học (Từ tuần 1 đến tuần 35)</span>
                </label>
                <select
                  value={weekNumber}
                  onChange={(e) => {
                    const selectedW = parseInt(e.target.value, 10);
                    setWeekNumber(selectedW);
                    // Chỉ nạp bộ câu hỏi / tóm tắt đã lưu nếu thuộc đúng (Khối lớp + Môn học) hiện tại!
                    const quizForWeek = gradeSavedQuizzes.find((q) => q.weekNumber === selectedW);
                    if (quizForWeek) {
                      setLessonTitle(quizForWeek.lessonTitle);
                      const hasQs = quizForWeek.questions.length > 0;
                      setDetectedSavedQuiz(hasQs ? quizForWeek : null);
                      setDetectedSavedSummary(quizForWeek.lessonSummary || null);
                      setLessonSummary(quizForWeek.lessonSummary || null);
                      if (hasQs) setUseSavedQuiz(true);
                    } else {
                      if (detectedSavedQuiz && lessonTitle.trim().toUpperCase() === detectedSavedQuiz.lessonTitle.trim().toUpperCase()) {
                        setLessonTitle('');
                      }
                      setDetectedSavedQuiz(null);
                      setDetectedSavedSummary(null);
                      setLessonSummary(null);
                    }
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-bold text-xs sm:text-sm focus:outline-none focus:border-amber-400"
                >
                  {Array.from({ length: 35 }, (_, idx) => idx + 1).map((week) => {
                    const savedInGradeAndSubject = gradeSavedQuizzes.find((q) => q.weekNumber === week);
                    const scopeTitle = activeGradeGroupObj?.gradeName || 'Khối hiện tại';
                    return (
                      <option key={week} value={week}>
                        Tuần {week}
                        {savedInGradeAndSubject
                          ? ` — ★ Đã lưu [${scopeTitle} - Môn ${subject}]: ${savedInGradeAndSubject.lessonTitle} (${savedInGradeAndSubject.questions.length} câu${savedInGradeAndSubject.lessonSummary ? ' • Có Tóm tắt' : ''})`
                          : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              {/* Ô 2: DANH SÁCH HỌC SINH TRONG LỚP */}
              <div className="bg-slate-800/70 p-3 rounded-2xl border border-slate-700 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-1.5 font-bold text-amber-300 uppercase">
                    <User className="w-4 h-4 text-amber-400" />
                    <span>Ô 2: Danh sách học sinh trong lớp</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-bold px-2.5 py-0.5 rounded text-[11px] ${
                        studentCount > 0 ? 'bg-emerald-400/20 text-emerald-300' : 'bg-slate-700 text-slate-300'
                      }`}
                    >
                      {studentCount > 0 ? `${studentCount} học sinh` : '0 học sinh'}
                    </span>
                  </div>
                </div>
                <textarea
                  rows={3}
                  value={studentsText}
                  onChange={(e) => setStudentsText(e.target.value)}
                  placeholder="Nhập danh sách học sinh trong lớp (mỗi dòng một em)..."
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl p-2.5 text-white font-mono text-xs focus:outline-none focus:border-amber-400 placeholder:text-slate-500"
                />
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>* Nhập mỗi em một dòng. Trên đầu mỗi chú gà con sẽ hiển thị đúng họ và tên của học sinh.</span>
                  {studentsText && (
                    <button
                      type="button"
                      onClick={() => setStudentsText('')}
                      className="text-rose-400 hover:text-rose-300 underline cursor-pointer"
                    >
                      Xóa hết
                    </button>
                  )}
                </div>
              </div>

              {/* Ô 3: LỰA CHỌN CÁCH CHƠI (CÁ NHÂN HOẶC NHÓM) */}
              <div className="bg-slate-800/70 p-3 rounded-2xl border border-slate-700 space-y-2.5">
                <label className="flex items-center gap-1.5 font-bold text-amber-300 uppercase">
                  <Users className="w-4 h-4 text-amber-400" />
                  <span>Ô 3: Danh sách học sinh các nhóm (hoặc chọn thi đấu Cá nhân)</span>
                </label>

                {/* 2 Chế độ chơi */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setGameMode('individual')}
                    className={`py-2 px-3 rounded-xl font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      gameMode === 'individual'
                        ? 'bg-amber-400 text-slate-950 shadow-md font-black ring-2 ring-amber-300'
                        : 'bg-slate-900 text-slate-300 hover:text-white border border-slate-700'
                    }`}
                  >
                    <User className="w-4 h-4" />
                    <span>Chơi Cá Nhân (Dây thừng riêng từng em)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setGameMode('team')}
                    className={`py-2 px-3 rounded-xl font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      gameMode === 'team'
                        ? 'bg-amber-400 text-slate-950 shadow-md font-black ring-2 ring-amber-300'
                        : 'bg-slate-900 text-slate-300 hover:text-white border border-slate-700'
                    }`}
                  >
                    <Users className="w-4 h-4" />
                    <span>Chơi Theo Nhóm (Đội Thú Hoang)</span>
                  </button>
                </div>

                {/* Giao diện Chế độ Cá Nhân */}
                {gameMode === 'individual' ? (
                  <div className="space-y-2">
                    {studentCount > 0 ? (
                      <div className="bg-emerald-950/50 border border-emerald-500/40 rounded-xl p-3 text-[11px] text-emerald-200">
                        <div className="font-bold text-emerald-300 flex items-center gap-1.5 mb-1">
                          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                          <span>Chế độ Cá Nhân: Đúng {studentCount} dây thừng 10 móc tương ứng với {studentCount} học sinh!</span>
                        </div>
                        <p className="text-slate-300 leading-relaxed">
                          Bà già chống gậy sẽ chạy bắt ngẫu nhiên các chú gà con mang họ tên học sinh. Trả lời đúng leo lên +1 móc, trả lời sai tụt xuống -1 móc!
                        </p>
                      </div>
                    ) : (
                      <div className="bg-amber-950/40 border border-amber-500/40 rounded-xl p-3 text-[11px] text-amber-200 flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                        <span>
                          Chưa có học sinh nào. Hãy nhập tên các học sinh ở <strong>Ô 2</strong> bên trên để hệ thống tạo dây thừng 10 móc cho từng em!
                        </span>
                      </div>
                    )}
                  </div>
                ) : (
                  /* Giao diện Chế độ Nhóm */
                  <div className="space-y-3 pt-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-300 font-semibold text-xs">
                        Chọn số đội thú hoang thi đấu:
                      </span>
                      <div className="flex items-center gap-1.5">
                        {[2, 3, 4, 5, 6].map((num) => (
                          <button
                            key={num}
                            type="button"
                            onClick={() => setTeamCount(num)}
                            className={`px-2.5 py-1 rounded-lg font-bold text-xs cursor-pointer ${
                              teamCount === num
                                ? 'bg-amber-400 text-slate-950 font-black shadow'
                                : 'bg-slate-900 text-slate-400 border border-slate-700 hover:text-white'
                            }`}
                          >
                            {num} Đội
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between bg-slate-900/60 p-2 rounded-xl border border-slate-800">
                      <span className="text-[11px] text-slate-300">
                        Nhập học sinh vào từng đội (Bà già bắt trúng học sinh đội nào thì tính điểm cho đội đó):
                      </span>
                      {studentCount > 0 && (
                        <button
                          type="button"
                          onClick={handleAutoDistributeTeams}
                          className="px-2 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg font-bold text-[10px] flex items-center gap-1 cursor-pointer transition-colors"
                          title="Chia đều học sinh từ Ô 2 vào các nhóm"
                        >
                          <Shuffle className="w-3 h-3" />
                          <span>⚡ Phân bổ tự động từ Ô 2</span>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-56 overflow-y-auto pr-1">
                      {Array.from({ length: teamCount }).map((_, idx) => {
                        const preset = DEFAULT_TEAM_PRESETS[idx];
                        const teamId = `team-${idx + 1}`;
                        const rawText = teamsCustomText[teamId] || '';
                        const members = rawText
                          .split('\n')
                          .map((s) => s.trim())
                          .filter((s) => s.length > 0);

                        return (
                          <div
                            key={teamId}
                            className={`${preset.bg} ${preset.border} border rounded-xl p-2.5 space-y-1.5`}
                          >
                            <div className="flex items-center justify-between">
                              <span className={`font-black ${preset.color} text-xs`}>
                                {preset.name}
                              </span>
                              <span className={`${preset.badge} font-bold px-2 py-0.5 rounded text-[10px]`}>
                                {members.length > 0 ? `${members.length} bạn` : '⚠️ Bắt buộc nhập học sinh'}
                              </span>
                            </div>

                            <textarea
                              rows={3}
                              value={rawText}
                              onChange={(e) =>
                                setTeamsCustomText({
                                  ...teamsCustomText,
                                  [teamId]: e.target.value,
                                })
                              }
                              placeholder={`Nhập tên học sinh của ${preset.name} (mỗi bạn một dòng)...`}
                              className="w-full bg-slate-900/90 border border-slate-700/80 rounded-lg p-2 text-white font-mono text-[11px] focus:outline-none focus:border-amber-400 placeholder:text-slate-500"
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Ô 4: NHẬP TÊN BÀI HỌC & MENU XỔ XUỐNG 4 LỰA CHỌN MÔN HỌC */}
              <div className="bg-slate-800/70 p-3 rounded-2xl border border-slate-700 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <label className="flex items-center gap-1.5 font-bold text-amber-300 uppercase">
                    <BookOpen className="w-4 h-4 text-amber-400" />
                    <span>Ô 4: Nhập tên bài học & Chọn môn học</span>
                  </label>
                  <span className="text-[10px] text-emerald-300 font-bold">
                    {activeGradeGroupObj
                      ? `Đang dùng kho "${activeGradeGroupObj.gradeName}" • Môn ${subject}`
                      : `Môn ${subject}`}
                  </span>
                </div>

                {/* DANH SÁCH BỘ CÂU HỎI DÙNG CHUNG CỦA ĐÚNG (KHỐI LỚP + MÔN HỌC) HIỆN TẠI */}
                {gradeSavedQuizzes.length > 0 && (
                  <div className="bg-indigo-950/60 border border-indigo-500/40 rounded-xl p-2 space-y-1.5">
                    <div className="text-[10px] font-bold text-indigo-300 flex items-center justify-between">
                      <span>
                        📚 Kho bộ câu hỏi dùng chung của{' '}
                        <strong className="text-amber-300">
                          {activeGradeGroupObj ? activeGradeGroupObj.gradeName : classNameInput || 'Khối hiện tại'}
                        </strong>{' '}
                        — Môn <strong className="text-emerald-300">{subject}</strong> ({gradeSavedQuizzes.length} bộ đã lưu):
                      </span>
                      <span className="text-slate-400">Bấm chọn để sử dụng ngay</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {gradeSavedQuizzes.map((sq, idx) => {
                        const isSelected =
                          lessonTitle.trim().toUpperCase() === sq.lessonTitle.trim().toUpperCase();
                        return (
                          <button
                            key={`${sq.lessonTitle}-${idx}`}
                            type="button"
                            onClick={() => {
                              setLessonTitle(sq.lessonTitle);
                              if (sq.weekNumber) setWeekNumber(sq.weekNumber);
                              const hasQs = sq.questions.length > 0;
                              setDetectedSavedQuiz(hasQs ? sq : null);
                              setDetectedSavedSummary(sq.lessonSummary || null);
                              if (sq.lessonSummary) {
                                setLessonSummary(sq.lessonSummary);
                              }
                              if (hasQs) {
                                setUseSavedQuiz(true);
                              }
                            }}
                            className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all cursor-pointer flex items-center gap-1 ${
                              isSelected
                                ? 'bg-emerald-500 text-slate-950 font-black shadow'
                                : 'bg-slate-900 hover:bg-slate-800 text-emerald-300 border border-emerald-500/40'
                            }`}
                          >
                            <span>
                              {sq.weekNumber ? `[Tuần ${sq.weekNumber}] ` : ''}
                              {sq.lessonTitle}{' '}
                              {sq.questions.length > 0 ? `(${sq.questions.length} câu)` : ''}
                              {sq.lessonSummary ? ' [📖 Đã lưu Tóm tắt]' : ''}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <span className="text-[11px] text-slate-300 block mb-1">
                      Môn học (4 môn học chuyên biệt) <strong className="text-amber-400">*</strong>:
                    </span>
                    <select
                      value={subject}
                      onChange={(e) => handleSelectSubject(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-bold text-xs sm:text-sm focus:outline-none focus:border-amber-400"
                    >
                      {ALLOWED_SUBJECTS.map((subjItem) => (
                        <option key={subjItem} value={subjItem}>
                          {subjItem}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <span className="text-[11px] text-slate-300 block mb-1">
                      Tên bài học <strong className="text-amber-400">*</strong>:
                    </span>
                    <input
                      type="text"
                      value={lessonTitle}
                      onChange={(e) => setLessonTitle(e.target.value)}
                      placeholder='Nhập "bài 1", "bài 2" hoặc tự nhận từ file PDF...'
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-bold text-xs sm:text-sm focus:outline-none focus:border-amber-400 placeholder:text-slate-500"
                    />
                  </div>
                </div>

                {/* THÔNG BÁO BỘ CÂU HỎI ĐÃ LƯU TRƯỚC ĐÓ CHO ĐÚNG (KHỐI LỚP + MÔN HỌC) NÀY + NÚT XÓA */}
                {detectedSavedQuiz && (
                  <div className="bg-emerald-950/80 border border-emerald-500 rounded-xl p-2.5 space-y-2 animate-in fade-in">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-black text-emerald-300 uppercase truncate">
                            ĐÃ LƯU BỘ CÂU HỎI DÙNG CHUNG{' '}
                            {activeGradeGroupObj
                              ? `[${activeGradeGroupObj.gradeName.toUpperCase()} - MÔN ${subject.toUpperCase()}]`
                              : `[MÔN ${subject.toUpperCase()}]`}{' '}
                            ({detectedSavedQuiz.questions.length} CÂU) — {detectedSavedQuiz.lessonTitle.toUpperCase()}
                          </div>
                          <div className="text-[10px] text-slate-300">
                            {activeGradeGroupObj
                              ? `Tất cả các lớp thuộc "${activeGradeGroupObj.gradeName}" đều dùng chung bộ câu hỏi môn ${subject} này!`
                              : `Bộ câu hỏi đã lưu cho môn ${subject}.`}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setShowSavedPreview(!showSavedPreview)}
                          className="px-2 py-1 bg-emerald-800 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          {showSavedPreview ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                          <span>{showSavedPreview ? 'Ẩn câu hỏi' : 'Xem câu hỏi'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={handleDeleteSavedQuiz}
                          className="px-2 py-1 bg-rose-900 hover:bg-rose-800 border border-rose-500 text-rose-200 rounded-lg text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                          title="Xóa vĩnh viễn bộ câu hỏi đã lưu của bài học này"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Xóa bộ câu hỏi đã lưu</span>
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 pt-1 border-t border-emerald-500/30 text-[11px]">
                      <label className="flex items-center gap-1.5 cursor-pointer font-bold text-amber-300">
                        <input
                          type="radio"
                          name="quizSourceChoice"
                          checked={useSavedQuiz}
                          onChange={() => setUseSavedQuiz(true)}
                          className="text-amber-400"
                        />
                        <span>Sử dụng lại bộ câu hỏi đã lưu ({detectedSavedQuiz.questions.length} câu)</span>
                      </label>

                      <label className="flex items-center gap-1.5 cursor-pointer text-slate-300 hover:text-white">
                        <input
                          type="radio"
                          name="quizSourceChoice"
                          checked={!useSavedQuiz}
                          onChange={() => setUseSavedQuiz(false)}
                        />
                        <span>Nhập file PDF bộ câu hỏi mới / Tạo bằng AI</span>
                      </label>
                    </div>

                    {showSavedPreview && (
                      <div className="mt-2 pt-2 border-t border-emerald-500/30 max-h-56 overflow-y-auto space-y-2 pr-1">
                        {detectedSavedQuiz.questions.map((q, idx) => {
                          const qMode = resolveVisualDisplayMode(q);
                          const uniformOpts =
                            qMode === 'options_image' || qMode === 'both_images'
                              ? getUniformOptionVisuals(q)
                              : null;
                          const showQImg = qMode === 'question_image' || qMode === 'both_images';
                          const isPdfQ = q.sourceType === 'pdf_import';
                          return (
                            <div
                              key={idx}
                              className="bg-slate-900/90 p-2.5 rounded-xl text-[10px] text-slate-300 space-y-1.5"
                            >
                              <span className="font-bold text-amber-300 block">
                                Câu {idx + 1}: {q.question}
                              </span>
                              {showQImg && (
                                <QuestionVisualIllustration question={q} index={idx + 1} compact />
                              )}
                              {uniformOpts && (
                                <div className="grid grid-cols-2 gap-1.5 pt-1">
                                  {q.options.map((opt, oIdx) => {
                                    const optImg = q.optionImageUrls?.[oIdx] || null;
                                    const stripped = stripOptionPrefix(opt);
                                    return (
                                      <div
                                        key={oIdx}
                                        className="p-1.5 rounded-lg bg-slate-950/70 border border-slate-800 flex flex-col gap-1"
                                      >
                                        <OptionVisualIllustration
                                          optionText={stripped}
                                          visualSpec={uniformOpts[oIdx]}
                                          optionSvg={q.optionSvgs?.[oIdx]}
                                          optionImageUrl={optImg}
                                          isPdfImport={isPdfQ}
                                          optionIndex={oIdx}
                                          visualType={q.visualType}
                                          questionText={q.question}
                                        />
                                        <span className="text-[10px] font-bold text-slate-200">
                                          {String.fromCharCode(65 + oIdx)}.{' '}
                                          {stripped || (optImg ? `Hình ${String.fromCharCode(65 + oIdx)}` : '')}
                                        </span>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                              <span className="block text-emerald-400 font-bold">
                                ✓ Đáp án đúng: {String.fromCharCode(65 + (q.correctIndex ?? 0))}.{' '}
                                {stripOptionPrefix(q.options[q.correctIndex] || '') ||
                                  `Hình ${String.fromCharCode(65 + (q.correctIndex ?? 0))}`}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* CHỌN NGUỒN BỘ CÂU HỎI: NHẬP FILE PDF BỘ CÂU HỎI CỦA GIÁO VIÊN (MỚI) HOẶC TẠO BẰNG AI TỪ SGK */}
              <div className="bg-slate-800/85 p-3 rounded-2xl border-2 border-cyan-500/60 space-y-3 shadow-lg">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <label className="flex items-center gap-1.5 font-black text-cyan-300 uppercase">
                    <FileCheck2 className="w-4 h-4 text-cyan-400" />
                    <span>Ô 5: Nguồn bộ câu hỏi trắc nghiệm của bài học</span>
                  </label>
                  <span className="text-[10px] font-bold text-amber-300">
                    {quizCreationMode === 'teacher_pdf'
                      ? 'Đọc nguyên văn & hiển thị ảnh thực tế từ PDF'
                      : 'Tạo câu hỏi tự động bằng AI Gemini'}
                  </span>
                </div>

                {/* 2 Tab chuyển đổi trực quan */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setQuizCreationMode('teacher_pdf');
                      setUseSavedQuiz(false);
                    }}
                    className={`py-2.5 px-3 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer border ${
                      quizCreationMode === 'teacher_pdf'
                        ? 'bg-gradient-to-r from-cyan-400 to-sky-400 text-slate-950 border-white shadow-md ring-2 ring-cyan-300/60'
                        : 'bg-slate-900 text-slate-300 hover:text-white border-slate-700'
                    }`}
                  >
                    <Upload className="w-4 h-4 shrink-0" />
                    <span>📄 Nhập file PDF Bộ Câu Hỏi (Có hình ảnh)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setQuizCreationMode('ai_textbook');
                      setUseSavedQuiz(false);
                    }}
                    className={`py-2.5 px-3 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer border ${
                      quizCreationMode === 'ai_textbook'
                        ? 'bg-gradient-to-r from-indigo-500 to-purple-500 text-white border-indigo-300 shadow-md ring-2 ring-indigo-400/60'
                        : 'bg-slate-900 text-slate-300 hover:text-white border-slate-700'
                    }`}
                  >
                    <Sparkles className="w-4 h-4 shrink-0" />
                    <span>✨ Tạo câu hỏi bằng AI từ Sách Giáo Khoa</span>
                  </button>
                </div>

                {quizCreationMode === 'teacher_pdf' ? (
                  <div className="space-y-2.5 animate-in fade-in duration-150">
                    {/* Khối tải file mẫu bộ câu hỏi (có sẵn hình ảnh minh họa ở cả câu hỏi & 4 đáp án) */}
                    <div className="bg-slate-950/85 border border-amber-400/50 rounded-xl p-2.5 space-y-2">
                      <div className="flex items-start gap-2">
                        <ImageIcon className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                        <div className="text-[11px] leading-snug text-slate-200">
                          <div className="font-black text-amber-300 uppercase">
                            Bước 1: Tải file mẫu bộ câu hỏi (có hình ảnh minh họa trực quan)
                          </div>
                          <p className="text-slate-300 mt-0.5">
                            File mẫu gồm đầy đủ câu hỏi có hình ảnh ở <strong>phần câu hỏi</strong>, ở <strong>4 đáp án A/B/C/D</strong> và <strong>cả hai</strong>. Thầy/Cô tải bản <strong>Word (.doc)</strong> để thay nội dung & dán ảnh bài học rồi xuất sang <strong>PDF</strong>, hoặc tải bản <strong>PDF mẫu</strong> để tải lên kiểm thử ngay!
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={handleDownloadSamplePdf}
                          className="py-2 px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 shadow cursor-pointer transition-all"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>⬇️ Tải file PDF mẫu (Có hình ảnh)</span>
                        </button>

                        <button
                          type="button"
                          onClick={handleDownloadSampleWord}
                          className="py-2 px-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-white border border-sky-400 font-black text-xs flex items-center justify-center gap-1.5 shadow cursor-pointer transition-all"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>📝 Tải file Word (.doc) để soạn & xuất PDF</span>
                        </button>
                      </div>
                    </div>

                    {/* Khối tải lên file PDF bộ câu hỏi đã hoàn thiện của giáo viên */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-black text-cyan-300 text-[11px] uppercase">
                          Bước 2: Tải lên file PDF Bộ Câu Hỏi Trắc Nghiệm của Giáo viên *
                        </span>
                        {teacherQuizPdfFileName && (
                          <button
                            type="button"
                            onClick={() => {
                              setTeacherQuizPdfFileName(null);
                              setTeacherQuizPdfFileSize(null);
                              setTeacherQuizPdfBase64(null);
                            }}
                            className="text-rose-400 hover:text-rose-300 text-[11px] font-bold cursor-pointer"
                          >
                            Gỡ file PDF
                          </button>
                        )}
                      </div>

                      <div className="border-2 border-dashed border-cyan-400/70 hover:border-amber-400 rounded-xl p-4 text-center relative bg-slate-950/75 cursor-pointer transition-colors">
                        <input
                          type="file"
                          accept="application/pdf"
                          onChange={handleTeacherQuizPdfUpload}
                          className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                        />
                        {teacherQuizPdfFileName ? (
                          <div className="space-y-1">
                            <div className="text-emerald-400 font-black text-xs sm:text-sm flex items-center justify-center gap-2">
                              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                              <span className="truncate">
                                Đã chọn: {teacherQuizPdfFileName} ({teacherQuizPdfFileSize})
                              </span>
                            </div>
                            <div className="text-[11px] text-cyan-200">
                              Hệ thống sẽ đọc nguyên văn câu hỏi, đáp án A/B/C/D và cắt chính xác mọi hình ảnh minh họa trong file PDF!
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <div className="text-cyan-200 font-black text-xs sm:text-sm flex items-center justify-center gap-2">
                              <Upload className="w-4 h-4 text-cyan-400" />
                              <span>Bấm vào đây để chọn file PDF bộ câu hỏi trắc nghiệm từ máy</span>
                            </div>
                            <div className="text-[10px] text-slate-400">
                              Hỗ trợ đọc chính xác tiếng Việt, tiếng Anh và tự động tách hình ảnh sắc nét cho cả phần câu hỏi lẫn phần đáp án
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5 animate-in fade-in duration-150">
                    {/* TẢI LÊN FILE PDF TÀI LIỆU SÁCH GIÁO KHOA (DÙNG CHO AI TẠO CÂU HỎI & TÓM TẮT) */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-1.5 font-bold text-indigo-300 uppercase">
                          <Upload className="w-4 h-4 text-indigo-400" />
                          <span>Tải lên file PDF tài liệu Sách Giáo Khoa (Tùy chọn)</span>
                        </label>
                        {pdfFileName && (
                          <button
                            type="button"
                            onClick={() => {
                              setPdfFileName(null);
                              setPdfBase64(null);
                              setPdfFileSize(null);
                            }}
                            className="text-rose-400 hover:text-rose-300 text-[11px] cursor-pointer"
                          >
                            Gỡ file
                          </button>
                        )}
                      </div>

                      <div className="border border-dashed border-slate-600 hover:border-indigo-400 rounded-xl p-3 text-center relative bg-slate-900/60 cursor-pointer">
                        <input
                          type="file"
                          accept="application/pdf"
                          onChange={handlePdfUpload}
                          className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                        />
                        {pdfFileName ? (
                          <div className="text-emerald-400 font-bold flex items-center justify-center gap-2">
                            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                            <span>Đã tải: {pdfFileName} ({pdfFileSize})</span>
                          </div>
                        ) : (
                          <div className="text-slate-300 flex items-center justify-center gap-2">
                            <FileText className="w-4 h-4 text-indigo-400" />
                            <span>Bấm vào đây để chọn file PDF sách giáo khoa từ máy</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* LỰA CHỌN SỐ LƯỢNG CÂU HỎI TRẮC NGHIỆM (CHỈ DÙNG KHI TẠO BẰNG AI) */}
                    <div className="bg-slate-900/75 p-2.5 rounded-xl border border-slate-700 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-white block">Số lượng câu hỏi AI tạo:</span>
                        <span className="text-[10px] text-slate-400">
                          Trả lời đúng leo lên +1 móc, trả lời sai tụt xuống -1 móc
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {[3, 5, 8, 10, 15, 20].map((num) => (
                          <button
                            key={num}
                            type="button"
                            onClick={() => setQuestionCount(num)}
                            className={`px-2.5 py-1 rounded-lg font-bold text-xs cursor-pointer ${
                              questionCount === num
                                ? 'bg-amber-400 text-slate-950 font-black shadow'
                                : 'bg-slate-800 text-slate-300 border border-slate-700'
                            }`}
                          >
                            {num} câu
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Status indicator about API Key */}
              {!hasApiKey && (
                <div className="bg-amber-950/40 border border-amber-500/40 p-2.5 rounded-xl text-xs text-amber-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>Chưa nhập Gemini API Key cá nhân. Bạn có thể bấm biểu tượng ⚙️ góc trên để cài đặt 1 lần duy nhất!</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsSettingsOpen(true)}
                    className="bg-amber-400 hover:bg-amber-300 text-slate-950 px-2 py-1 rounded-lg font-bold text-[10px] shrink-0 cursor-pointer"
                  >
                    Cài đặt ngay
                  </button>
                </div>
              )}

              {/* Loading status message */}
              {isLoading && (
                <div className="bg-indigo-950/90 border border-indigo-500/60 p-3 rounded-2xl flex items-center gap-2.5 text-indigo-200">
                  <RefreshCw className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
                  <span className="font-bold">{statusMessage}</span>
                </div>
              )}

              {/* CHỨC NĂNG TÓM TẮT NỘI DUNG BÀI HỌC ĐẶT NGAY PHÍA TRÊN NÚT BẮT ĐẦU TRÒ CHƠI */}
              {renderLessonSummaryBox()}

              {/* SUBMIT BUTTON - BẮT ĐẦU VÀO TRÒ CHƠI / TRÍCH XUẤT PDF */}
              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-3 px-4 bg-gradient-to-r from-amber-400 via-orange-500 to-amber-400 hover:from-amber-300 hover:to-orange-400 text-slate-950 font-black text-sm sm:text-base rounded-2xl flex items-center justify-center gap-2 shadow-xl shadow-orange-500/30 cursor-pointer disabled:opacity-50 transform hover:scale-101 active:scale-99 transition-all"
              >
                {detectedSavedQuiz && useSavedQuiz ? (
                  <Sparkles className="w-5 h-5 fill-slate-950" />
                ) : quizCreationMode === 'teacher_pdf' ? (
                  <FileCheck2 className="w-5 h-5" />
                ) : (
                  <Sparkles className="w-5 h-5 fill-slate-950" />
                )}
                <span>
                  {detectedSavedQuiz && useSavedQuiz
                    ? 'SỬ DỤNG BỘ CÂU HỎI ĐÃ LƯU & BẮT ĐẦU CHƠI'
                    : quizCreationMode === 'teacher_pdf'
                    ? '📥 ĐỌC FILE PDF BỘ CÂU HỎI & XEM TRƯỚC TRƯỚC KHI CHƠI'
                    : 'BẮT ĐẦU TRÒ CHƠI RỪNG CỔ THỤ 10 MÓC'}
                </span>
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Màn hình Trình chiếu Tóm tắt trọng tâm bài học Toàn màn hình chữ to rõ ràng cho học sinh đọc & nghe */}
      <LessonSummaryFullscreenModal
        isOpen={isSummaryFullscreenOpen}
        summary={lessonSummary}
        weekNumber={pendingConfig?.weekNumber || weekNumber}
        className={pendingConfig?.className || classNameInput || 'Lớp học'}
        isSaved={Boolean(detectedSavedSummary)}
        autoPlayOnOpen={false}
        onClose={() => setIsSummaryFullscreenOpen(false)}
        onSaveSummary={handleSaveLessonSummary}
        onStartQuizGame={
          previewQuestions && pendingConfig
            ? handleSaveAndStartGame
            : detectedSavedQuiz && useSavedQuiz && detectedSavedQuiz.questions.length > 0
            ? () => {
                const fakeEv = { preventDefault: () => {} } as React.FormEvent;
                void handleSubmit(fakeEv);
              }
            : undefined
        }
      />

      {/* Settings Modal (Gemini API Key) */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => {
          setIsSettingsOpen(false);
          setHasApiKey(Boolean(getStoredApiKey()));
        }}
      />
    </>
  );
};
