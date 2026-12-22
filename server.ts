import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Sử dụng duy nhất Model Gemini 3 Flash Preview (gemini-3-flash-preview) cho toàn bộ chức năng của ứng dụng
 * theo đúng yêu cầu (tuyệt đối không sử dụng model gemini 2.5).
 */
const STABLE_GEMINI_MODELS = ['gemini-3-flash-preview'];

/**
 * Khôi phục tự động các từ tiếng Việt bị mất ký tự đầu (ví dụ: "àn hình" -> "màn hình", "Àn hình" -> "Màn hình", "àn phím" -> "bàn phím")
 * đảm bảo câu hỏi, đáp án và âm thanh phát ra luôn đầy đủ 100% từng ký tự.
 */
function repairTruncatedVietnameseTextServer(rawText: string): string {
  let text = String(rawText || '').normalize('NFC').trim();
  if (!text) return '';

  text = text
    .replace(/(^|[\s"'(“‘\[])Àn\s+hình\b/g, '$1Màn hình')
    .replace(/(^|[\s"'(“‘\[])àn\s+hình\b/g, '$1màn hình')
    .replace(/(^|[\s"'(“‘\[])Àn\s+phím\b/g, '$1Bàn phím')
    .replace(/(^|[\s"'(“‘\[])àn\s+phím\b/g, '$1bàn phím')
    .replace(/(^|[\s"'(“‘\[])Àn\s+di\s+chuột\b/g, '$1Bàn di chuột')
    .replace(/(^|[\s"'(“‘\[])àn\s+di\s+chuột\b/g, '$1bàn di chuột')
    .replace(/(^|[\s"'(“‘\[])Àn\s+làm\s+việc\b/g, '$1Bàn làm việc')
    .replace(/(^|[\s"'(“‘\[])àn\s+làm\s+việc\b/g, '$1bàn làm việc')
    .replace(/(^|[\s"'(“‘\[])Ản\s+đồ\b/g, '$1Bản đồ')
    .replace(/(^|[\s"'(“‘\[])ản\s+đồ\b/g, '$1bản đồ')
    .replace(/(^|[\s"'(“‘\[])Ảng\s+số\s+liệu\b/g, '$1Bảng số liệu')
    .replace(/(^|[\s"'(“‘\[])ảng\s+số\s+liệu\b/g, '$1bảng số liệu')
    .replace(/(^|[\s"'(“‘\[])Ảng\s+công\s+việc\b/g, '$1Bảng công việc')
    .replace(/(^|[\s"'(“‘\[])ảng\s+công\s+việc\b/g, '$1bảng công việc')
    .replace(/(^|[\s"'(“‘\[])Áy\s+tính\b/g, '$1Máy tính')
    .replace(/(^|[\s"'(“‘\[])áy\s+tính\b/g, '$1máy tính')
    .replace(/(^|[\s"'(“‘\[])Áy\s+in\b/g, '$1Máy in')
    .replace(/(^|[\s"'(“‘\[])áy\s+in\b/g, '$1máy in')
    .replace(/(^|[\s"'(“‘\[])Áy\s+tìm\s+kiếm\b/g, '$1Máy tìm kiếm')
    .replace(/(^|[\s"'(“‘\[])áy\s+tìm\s+kiếm\b/g, '$1máy tìm kiếm')
    .replace(/(^|[\s"'(“‘\[])Huột\s+máy\s+tính\b/g, '$1Chuột máy tính')
    .replace(/(^|[\s"'(“‘\[])huột\s+máy\s+tính\b/g, '$1chuột máy tính')
    .replace(/(^|[\s"'(“‘\[])Ềm\s+(?=[A-Za-zÀ-ỹ])/g, '$1Phần mềm ')
    .replace(/(^|[\s"'(“‘\[])ềm\s+(?=[A-Za-zÀ-ỹ])/g, '$1phần mềm ');

  return text;
}

/**
 * Loại bỏ triệt để nhãn A., B., C., D. bị lặp ở đầu nội dung đáp án
 * NHƯNG TUYỆT ĐỐI KHÔNG BAO GIỜ cắt mất chữ cái đầu của từ tiếng Việt hoặc tiếng Anh!
 */
function stripOptionPrefixServer(rawOption: string): string {
  let text = repairTruncatedVietnameseTextServer(String(rawOption || ''));
  if (!text) return '';

  for (let i = 0; i < 3; i++) {
    const next = text
      .replace(
        /^(?:(?:đáp\s*án|phương\s*án|lựa\s*chọn)\s+)?[\(\[\{][A-Da-d][\)\]\}]\s*[\.\:\;\-\–\—]?\s+/i,
        ''
      )
      .replace(
        /^(?:(?:đáp\s*án|phương\s*án|lựa\s*chọn)\s+)?[A-Da-d]\s*(?:[\.\:\)\/]\s+|\s+[\-\–\—]\s+)/i,
        ''
      )
      .trim();
    if (next && next !== text) {
      text = next;
    } else {
      break;
    }
  }
  return repairTruncatedVietnameseTextServer(text);
}

function stripDecorativeEmojisServer(text: string): string {
  return String(text || '')
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Loại bỏ các cụm từ đánh đố dựa trên vị trí trình bày/bố cục văn bản sách giáo khoa
 * (ví dụ: hỏi gạch đầu hàng thứ mấy, mục số mấy, dòng thứ mấy, đoạn thứ mấy...)
 * và chuyển hóa thành câu hỏi kiến thức trực diện, độc lập, dễ hiểu cho học sinh.
 * TUYỆT ĐỐI KHÔNG cắt chữ cái đầu của các cụm từ thông thường như "Trong phần màn hình...", "Trong phần mềm...".
 */
function sanitizePedagogicalQuestionStemServer(
  rawQuestion: string,
  options: string[],
  correctIndex: number,
  explanation: string
): string {
  let q = repairTruncatedVietnameseTextServer(
    String(rawQuestion || '')
      .normalize('NFC')
      .replace(/^câu\s*(?:hỏi)?\s*\d+\s*[:.)\-]\s+/i, '')
      .trim()
  );
  if (!q) return '';

  // 1. Chỉ xóa các cụm mở đầu khi có từ khóa bố cục rõ ràng ("gạch đầu hàng/dòng", "chấm tròn thứ", "dòng thứ", "đoạn thứ") đi kèm dấu phẩy/hai chấm
  q = q
    .replace(
      /^(?:theo|dựa\s+vào|căn\s+cứ\s+vào|ở|trong|tại)\s+(?:gạch\s+đầu\s+(?:hàng|dòng)|dấu\s+gạch\s+ngang|chấm\s+tròn)\s+(?:số\s+|thứ\s+)?(?:\d+|một|hai|ba|bốn|năm|sáu|nhất|nhì|tư|đầu\s+tiên|cuối\s+cùng)\b[^,:;]*[,:]\s+/i,
      ''
    )
    .trim();

  // 2. Phát hiện nếu bản thân câu hỏi vẫn là câu hỏi đánh đố vị trí bố cục (hỏi gạch đầu hàng/mục/dòng thứ mấy nói về vấn đề gì)
  const isLayoutMemorizationQuestion =
    /(?:gạch\s*đầu\s*(?:hàng|dòng)|dấu\s*gạch\s*ngang|chấm\s*tròn|ý\s*thứ|dòng\s*thứ|đoạn\s*thứ|mục\s*số|nội\s*dung\s*(?:số|thứ))\s*(?:thứ\s*)?(?:\d+|một|hai|ba|bốn|năm|sáu|nhất|nhì|tư|đầu\s*tiên|cuối\s*cùng)\b.*(?:nói\s*về|đề\s*cập|trình\s*bày|cho\s*biết|nêu|nhắc\s*đến|hướng\s*dẫn|là\s*gì|vấn\s*đề\s*gì|nội\s*dung\s*gì)/i.test(
      q
    );

  if (isLayoutMemorizationQuestion) {
    const cleanExp = String(explanation || '').trim();
    if (cleanExp && cleanExp.length > 20) {
      q = 'Trong bài học, phát biểu nào dưới đây nêu đúng kiến thức và cách thực hiện chính xác nhất?';
    } else if (Array.isArray(options) && options[correctIndex]) {
      q = 'Phương án nào dưới đây thể hiện đúng nhất nội dung kiến thức trọng tâm trong bài học?';
    }
  }

  q = repairTruncatedVietnameseTextServer(q);
  if (q.length > 0) {
    q = q.charAt(0).toUpperCase() + q.slice(1);
  }
  return q;
}

function inferServerVisualKeyFromContext(text: string): string {
  const s = String(text || '').toLowerCase();
  if (!s) return '';
  if (/1\s*sao|2\s*sao|ít\s*sao|đánh\s*giá\s*thấp|chất\s*lượng\s*kém/.test(s)) return 'low_star_rating';
  if (/nhận\s*xét|bình\s*luận|ý\s*kiến\s*đánh\s*giá|phản\s*hồi\s*của\s*khách/.test(s)) return 'user_review_comment';
  if (/hình\s*ảnh\s*thực\s*tế|ảnh\s*chụp\s*địa\s*điểm|xem\s*ảnh\s*địa\s*điểm/.test(s)) return 'location_photo_gallery';
  if (/giờ\s*mở\s*cửa|giờ\s*đóng\s*cửa|thời\s*gian\s*hoạt\s*động|số\s*điện\s*thoại\s*liên\s*hệ/.test(s)) return 'opening_hours_info';
  if (/chỉ\s*đường|tìm\s*đường|lộ\s*trình\s*di\s*chuyển|quãng\s*đường|khoảng\s*cách/.test(s)) return 'route_directions';
  if (/xếp\s*hạng\s*sao|số\s*sao|5\s*sao|4\.\d\s*sao|đánh\s*giá\s*chất\s*lượng\s*địa\s*điểm|chất\s*lượng\s*địa\s*điểm/.test(s)) return 'star_rating_review';
  if (/google\s*maps|bản\s*đồ\s*số|khám\s*phá\s*địa\s*điểm|tìm\s*kiếm\s*địa\s*điểm/.test(s)) return 'google_maps_pin';
  if (/lịch\s*trình\s*du\s*lịch|kế\s*hoạch\s*chuyến\s*đi|xây\s*dựng\s*lịch\s*trình/.test(s)) return 'travel_itinerary';
  if (/phân\s*công\s*nhiệm\s*vụ|bảng\s*công\s*việc|giao\s*việc/.test(s)) return 'shared_task_board';
  if (/giao\s*tiếp\s*nhóm|thảo\s*luận\s*nhóm|tin\s*nhắn\s*nhóm/.test(s)) return 'team_chat_message';
  if (/nhóm\s*trực\s*tuyến|tổ\s*chức\s*nhóm|họp\s*trực\s*tuyến/.test(s)) return 'online_team_meeting';
  if (/biểu\s*đồ\s*tròn|biểu\s*đồ\s*hình\s*quạt|tỉ\s*lệ\s*phần\s*trăm/.test(s)) return 'pie_chart_data';
  if (/báo\s*cáo\s*số\s*liệu|biểu\s*đồ\s*cột|biểu\s*đồ|bảng\s*số\s*liệu/.test(s)) return 'data_chart_report';
  if (/sơ\s*đồ\s*tư\s*duy|nhánh\s*chính|nhánh\s*phụ|chủ\s*đề\s*trung\s*tâm/.test(s)) return 'mind_map_diagram';
  if (/scratchjr|khối\s*lệnh\s*chuyển\s*động|lập\s*trình\s*nhân\s*vật/.test(s)) return 'motion_code_block';
  if (/dấu\s*chân\s*k[ĩỹ]\s*thuật\s*số|dấu\s*vết\s*trên\s*mạng/.test(s)) return 'digital_footprint';
  if (/sáng\s*tạo\s*hình\s*ảnh\s*với\s*ai|vẽ\s*tranh\s*bằng\s*ai|tạo\s*ảnh\s*bằng\s*ai/.test(s)) return 'ai_image_generator';
  if (/mật\s*khẩu\s*mạnh|mật\s*khẩu\s*an\s*toàn/.test(s)) return 'strong_password';
  if (/bảo\s*vệ\s*thông\s*tin|khiên\s*bảo\s*mật|diệt\s*virus/.test(s)) return 'shield_antivirus';
  if (/lừa\s*đảo\s*trực\s*tuyến|liên\s*kết\s*lạ/.test(s)) return 'phishing_warning';
  if (/lưu\s*trữ\s*đám\s*mây|sao\s*lưu/.test(s)) return 'cloud_storage';
  if (/máy\s*tìm\s*kiếm|từ\s*khóa\s*tìm\s*kiếm/.test(s)) return 'search_engine';
  if (/tư\s*thế\s*ngồi|khoảng\s*cách\s*từ\s*mắt/.test(s)) return 'ergonomic_posture';
  if (/hàng\s*phím\s*cơ\s*sở|gõ\s*bàn\s*phím\s*bằng\s*10\s*ngón|phím\s*có\s*gai/.test(s)) return 'keyboard_typing_hands';
  if (/cây\s*thư\s*mục|thư\s*mục\s*con/.test(s)) return 'file_document_tree';
  return '';
}

function isSafeRasterImageDataUrlServer(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  return (
    trimmed.length <= 2_500_000 &&
    /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)
  );
}

function sanitizeQuestionsArrayServer(questions: any[]): any[] {
  if (!Array.isArray(questions)) return [];
  return questions.map((q) => {
    if (!q || typeof q !== 'object') return q;
    const rawOptions = Array.isArray(q.options)
      ? q.options.map((opt: any) => stripOptionPrefixServer(String(opt ?? '')))
      : [];
    const correctIdx =
      typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex <= 3
        ? q.correctIndex
        : 0;
    const explanation = String(q.explanation || '').normalize('NFC').trim();

    // Bảo toàn nguyên vẹn câu hỏi & hình ảnh thực tế được trích xuất từ file PDF bộ câu hỏi của giáo viên
    const safeQuestionImageUrl = isSafeRasterImageDataUrlServer(q.questionImageUrl)
      ? q.questionImageUrl.trim()
      : undefined;
    const safeOptionImageUrls: (string | null)[] | undefined = Array.isArray(q.optionImageUrls)
      ? [0, 1, 2, 3].map((idx) => {
          const candidate = q.optionImageUrls[idx];
          return isSafeRasterImageDataUrlServer(candidate) ? candidate.trim() : null;
        })
      : undefined;
    const hasRealOptionImages = Boolean(safeOptionImageUrls?.some(Boolean));
    const isPdfImport =
      q.sourceType === 'pdf_import' || Boolean(safeQuestionImageUrl) || hasRealOptionImages;

    if (isPdfImport) {
      const preservedQuestion = repairTruncatedVietnameseTextServer(
        String(q.question || '')
          .normalize('NFC')
          .replace(/^câu\s*(?:hỏi)?\s*\d+\s*[:.)\-]\s+/i, '')
          .trim()
      );
      const exactMode =
        safeQuestionImageUrl && hasRealOptionImages
          ? 'both_images'
          : safeQuestionImageUrl
          ? 'question_image'
          : hasRealOptionImages
          ? 'options_image'
          : 'text_only';

      return {
        ...q,
        sourceType: 'pdf_import',
        question: preservedQuestion || String(q.question || '').trim(),
        options:
          rawOptions.length === 4
            ? rawOptions
            : [0, 1, 2, 3].map((idx) => rawOptions[idx] ?? ''),
        correctIndex: correctIdx,
        explanation,
        visualDisplayMode: exactMode,
        questionImageUrl: safeQuestionImageUrl,
        optionImageUrls: hasRealOptionImages ? safeOptionImageUrls : undefined,
        visualKey: '',
        visualData: '',
        questionSvg: '',
        optionVisuals: [],
        optionSvgs: [],
      };
    }

    const cleanedQuestion = sanitizePedagogicalQuestionStemServer(
      String(q.question || ''),
      rawOptions,
      correctIdx,
      explanation
    );

    const rawOptionVisuals: string[] = Array.isArray(q.optionVisuals)
      ? q.optionVisuals.map((v: any) => String(v || '').trim()).filter(Boolean)
      : [];
    const uniqueOptionVisuals = new Set(rawOptionVisuals.map((v: string) => v.toLowerCase()));
    const isOptionsImageMode =
      q.visualDisplayMode === 'options_image' &&
      rawOptionVisuals.length === 4 &&
      uniqueOptionVisuals.size >= 3;

    if (isOptionsImageMode) {
      // Đáp án đã thể hiện hình ảnh -> Câu hỏi TUYỆT ĐỐI KHÔNG thể hiện hình ảnh hay emoji
      return {
        ...q,
        question: stripDecorativeEmojisServer(cleanedQuestion || q.question),
        options: rawOptions,
        visualDisplayMode: 'options_image',
        visualKey: '',
        visualData: '',
        questionSvg: '',
        optionVisuals: rawOptionVisuals,
      };
    }

    // Ưu tiên hiển thị hình ảnh minh họa ở câu hỏi -> Đáp án TUYỆT ĐỐI KHÔNG thể hiện hình ảnh
    const existingVisualKey = String(q.visualKey || '').trim();
    const inferredVisualKey =
      existingVisualKey ||
      inferServerVisualKeyFromContext(
        `${cleanedQuestion} ${rawOptions[correctIdx] || ''} ${explanation}`
      );
    const hasQuestionVisual = Boolean(inferredVisualKey || String(q.visualData || '').trim());

    return {
      ...q,
      question: cleanedQuestion || q.question,
      options: hasQuestionVisual
        ? rawOptions.map((opt: string) => stripDecorativeEmojisServer(opt) || opt)
        : rawOptions,
      visualDisplayMode: hasQuestionVisual ? 'question_image' : q.visualDisplayMode || 'question_image',
      visualKey: inferredVisualKey,
      optionVisuals: [],
      optionSvgs: [],
    };
  });
}

function sanitizePersistentEntriesMap(entries: Record<string, string>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, rawVal] of Object.entries(entries)) {
    if (typeof rawVal !== 'string' || !rawVal.trim()) {
      cleaned[key] = rawVal;
      continue;
    }
    if (
      key === 'knowledge_race_classes_clean_v3' ||
      key === 'knowledge_race_last_session_v1' ||
      key.startsWith('knowledge_race_lesson_quizzes_v3')
    ) {
      try {
        const parsed = JSON.parse(rawVal);
        if (Array.isArray(parsed)) {
          // Danh sách lớp học (SavedClassData[])
          parsed.forEach((cls: any) => {
            if (cls && cls.savedQuizzes && typeof cls.savedQuizzes === 'object') {
              Object.values(cls.savedQuizzes).forEach((quiz: any) => {
                if (quiz && Array.isArray(quiz.questions)) {
                  quiz.questions = sanitizeQuestionsArrayServer(quiz.questions);
                }
              });
            }
          });
          cleaned[key] = JSON.stringify(parsed);
          continue;
        } else if (parsed && typeof parsed === 'object') {
          if (parsed.currentQuiz && Array.isArray(parsed.currentQuiz.questions)) {
            parsed.currentQuiz.questions = sanitizeQuestionsArrayServer(
              parsed.currentQuiz.questions
            );
          } else if (Array.isArray(parsed.questions)) {
            parsed.questions = sanitizeQuestionsArrayServer(parsed.questions);
          } else {
            Object.values(parsed).forEach((quiz: any) => {
              if (quiz && Array.isArray(quiz.questions)) {
                quiz.questions = sanitizeQuestionsArrayServer(quiz.questions);
              }
            });
          }
          cleaned[key] = JSON.stringify(parsed);
          continue;
        }
      } catch {}
    }
    cleaned[key] = rawVal;
  }
  return cleaned;
}

/**
 * HỆ THỐNG LƯU TRỮ VĨNH VIỄN TRÊN MÁY CHỦ (PERSISTENT SERVER STORAGE)
 * Đảm bảo khi người dùng xóa lịch sử duyệt web (Clear Browsing History / LocalStorage / Cache)
 * rồi truy cập lại ứng dụng thì TẤT CẢ thông tin đã lưu (Khối lớp, Lớp học, Danh sách học sinh,
 * Đội nhóm, Bộ câu hỏi đã lưu, Bảng điểm thống kê 35 tuần, Cài đặt) đều được khôi phục 100% nguyên vẹn!
 */
interface PersistentStorageDB {
  entries: Record<string, string>;
  updatedAt: string;
}

const STORAGE_DIR = path.join(__dirname, '.data');
const PRIMARY_DB_PATH = path.join(STORAGE_DIR, 'classroom_persistent_db.json');
const HOME_BACKUP_DB_PATH = path.join(os.homedir(), '.knowledge_race_persistent_db.json');
const TMP_BACKUP_DB_PATH = path.join(os.tmpdir(), 'knowledge_race_persistent_db.json');

function loadPersistentDBFromDisk(): PersistentStorageDB {
  const candidatePaths = [PRIMARY_DB_PATH, HOME_BACKUP_DB_PATH, TMP_BACKUP_DB_PATH];
  const mergedEntries: Record<string, string> = {};
  let latestUpdatedAt = new Date(0).toISOString();

  for (const filePath of candidatePaths) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8');
        const parsed = JSON.parse(raw) as PersistentStorageDB;
        if (parsed && parsed.entries && typeof parsed.entries === 'object') {
          for (const [k, v] of Object.entries(parsed.entries)) {
            if (typeof v === 'string' && !(k in mergedEntries)) {
              mergedEntries[k] = v;
            }
          }
          if (parsed.updatedAt && parsed.updatedAt > latestUpdatedAt) {
            latestUpdatedAt = parsed.updatedAt;
          }
        }
      }
    } catch (err) {
      console.warn(`Warning reading persistent DB from ${filePath}:`, err);
    }
  }

  return {
    entries: sanitizePersistentEntriesMap(mergedEntries),
    updatedAt: latestUpdatedAt,
  };
}

let memoryStorageDB: PersistentStorageDB = loadPersistentDBFromDisk();

function savePersistentDBToDisk(db: PersistentStorageDB): void {
  db.entries = sanitizePersistentEntriesMap(db.entries);
  memoryStorageDB = db;
  const serialized = JSON.stringify(db, null, 2);

  try {
    if (!fs.existsSync(STORAGE_DIR)) {
      fs.mkdirSync(STORAGE_DIR, { recursive: true });
    }
    const tempPrimary = `${PRIMARY_DB_PATH}.tmp`;
    fs.writeFileSync(tempPrimary, serialized, 'utf-8');
    fs.renameSync(tempPrimary, PRIMARY_DB_PATH);
  } catch (err) {
    console.warn('Failed to write primary DB path:', err);
  }

  try {
    fs.writeFileSync(HOME_BACKUP_DB_PATH, serialized, 'utf-8');
  } catch {}

  try {
    fs.writeFileSync(TMP_BACKUP_DB_PATH, serialized, 'utf-8');
  } catch {}
}

// Lưu ngay bản đã làm sạch các tiền tố "A. ", "B. ", "C. ", "D. " xuống ổ đĩa khi khởi động
savePersistentDBToDisk(memoryStorageDB);

function isEffectivelyEmptyValue(val: string): boolean {
  const trimmed = (val || '').trim();
  return trimmed === '' || trimmed === '[]' || trimmed === '{}';
}

// Bộ nhớ đệm âm thanh TTS song ngữ (Tiếng Việt & Tiếng Anh) giúp phát âm tức thì
const ttsAudioCache = new Map<string, Buffer>();

/**
 * Chia văn bản dài thành các cụm ngắn (<= 125 ký tự) theo dấu ngắt câu hoặc khoảng trắng
 * để Google Neural TTS luôn đọc trọn vẹn 100% không bao giờ bị cắt chữ hay báo lỗi độ dài.
 */
function splitTextIntoTTSPieces(rawText: string, maxLen = 125): string[] {
  const normalized = String(rawText || '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return [];
  if (normalized.length <= maxLen) return [normalized];

  const clauses = normalized
    .split(/(?<=[.!?;:,–—])\s+/)
    .map((c) => c.trim())
    .filter(Boolean);

  const pieces: string[] = [];
  let current = '';

  const pushWordsSplit = (longStr: string) => {
    const words = longStr.split(/\s+/).filter(Boolean);
    let chunk = '';
    for (const w of words) {
      if (!chunk) {
        chunk = w;
      } else if (chunk.length + 1 + w.length <= maxLen) {
        chunk += ` ${w}`;
      } else {
        pieces.push(chunk);
        chunk = w;
      }
    }
    if (chunk) pieces.push(chunk);
  };

  for (const clause of clauses) {
    if (clause.length > maxLen) {
      if (current) {
        pieces.push(current);
        current = '';
      }
      pushWordsSplit(clause);
    } else if (!current) {
      current = clause;
    } else if (current.length + 1 + clause.length <= maxLen) {
      current += ` ${clause}`;
    } else {
      pieces.push(current);
      current = clause;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

async function fetchSingleGoogleTTSPiece(piece: string, targetLang: string): Promise<Buffer | null> {
  const cleanPiece = piece.trim();
  if (!cleanPiece) return null;

  const pieceCacheKey = `${targetLang}__${cleanPiece}`;
  const cachedPiece = ttsAudioCache.get(pieceCacheKey);
  if (cachedPiece) return cachedPiece;

  const endpoints = [
    `https://translate.googleapis.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(
      cleanPiece
    )}&tl=${encodeURIComponent(targetLang)}&client=gtx&ttsspeed=1`,
    `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(
      cleanPiece
    )}&tl=${encodeURIComponent(targetLang)}&total=1&idx=0&textlen=${
      cleanPiece.length
    }&client=tw-ob&prev=input&ttsspeed=1`,
  ];

  for (const url of endpoints) {
    try {
      const response = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          Referer: 'https://translate.google.com/',
        },
      });
      if (response.ok) {
        const arrayBuf = await response.arrayBuffer();
        const buf = Buffer.from(arrayBuf);
        if (buf.length > 256) {
          if (ttsAudioCache.size > 600) {
            const firstKey = ttsAudioCache.keys().next().value;
            if (firstKey) ttsAudioCache.delete(firstKey);
          }
          ttsAudioCache.set(pieceCacheKey, buf);
          return buf;
        }
      }
    } catch {}
  }

  return null;
}

async function fetchGoogleTTSAudioBuffer(text: string, lang: 'vi' | 'en'): Promise<Buffer | null> {
  const normalizedText = String(text || '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalizedText) return null;

  const targetLang = lang === 'en' ? 'en-US' : 'vi';
  const fullCacheKey = `${targetLang}__FULL__${normalizedText}`;
  const cachedFull = ttsAudioCache.get(fullCacheKey);
  if (cachedFull) return cachedFull;

  const pieces = splitTextIntoTTSPieces(normalizedText, 125);
  if (pieces.length === 0) return null;

  const buffers: Buffer[] = [];
  for (const piece of pieces) {
    const buf = await fetchSingleGoogleTTSPiece(piece, targetLang);
    if (!buf) return null;
    buffers.push(buf);
  }

  const combined = buffers.length === 1 ? buffers[0] : Buffer.concat(buffers);
  if (ttsAudioCache.size > 600) {
    const firstKey = ttsAudioCache.keys().next().value;
    if (firstKey) ttsAudioCache.delete(firstKey);
  }
  ttsAudioCache.set(fullCacheKey, combined);
  return combined;
}

function parseRetryDelaySecondsServer(raw: string): number | null {
  if (!raw) return null;
  const retryInMatch = raw.match(/retry\s+in\s+(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?)?/i);
  if (retryInMatch) {
    const val = parseFloat(retryInMatch[1]);
    const unit = (retryInMatch[2] || 's').toLowerCase();
    if (Number.isFinite(val) && val > 0) {
      const secs = unit === 'ms' ? Math.ceil(val / 1000) : Math.ceil(val);
      return Math.max(4, Math.min(65, secs));
    }
  }
  const retryDelayMatch = raw.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s/i);
  if (retryDelayMatch) {
    const secs = Math.ceil(parseFloat(retryDelayMatch[1]));
    if (Number.isFinite(secs) && secs > 0) {
      return Math.max(4, Math.min(65, secs));
    }
  }
  return null;
}

function buildMaskedKeyLabel(customKey: string, hasServerFallback: boolean): string {
  const clean = String(customKey || '').trim();
  if (clean) {
    return clean.length >= 8 ? `khóa cá nhân ...${clean.slice(-4)}` : 'khóa cá nhân';
  }
  return hasServerFallback ? 'khóa mặc định máy chủ' : '';
}

function collectRawGeminiErrorText(errOrMsg: any): string {
  if (typeof errOrMsg === 'string') return errOrMsg;
  if (!errOrMsg || typeof errOrMsg !== 'object') return String(errOrMsg || '');

  const pieces: string[] = [];
  const pushSafe = (val: any) => {
    if (val === null || val === undefined) return;
    if (typeof val === 'string') {
      if (val.trim()) pieces.push(val);
      return;
    }
    if (typeof val === 'number' || typeof val === 'boolean') {
      pieces.push(String(val));
      return;
    }
    try {
      const serialized = JSON.stringify(val);
      if (serialized && serialized !== '{}' && serialized !== '[]') {
        pieces.push(serialized);
      }
    } catch {
      const fallback = String(val);
      if (fallback && fallback !== '[object Object]') pieces.push(fallback);
    }
  };

  pushSafe(errOrMsg.message);
  if (errOrMsg.error && typeof errOrMsg.error === 'object') {
    pushSafe(errOrMsg.error.message);
    pushSafe(errOrMsg.error.status);
    pushSafe(errOrMsg.error.code);
    pushSafe(errOrMsg.error.details);
  }
  pushSafe(errOrMsg.error);
  pushSafe(errOrMsg.status);
  pushSafe(errOrMsg.code);
  pushSafe(errOrMsg.details);
  if (errOrMsg.cause) {
    if (typeof errOrMsg.cause === 'object' && errOrMsg.cause.message) {
      pushSafe(errOrMsg.cause.message);
    }
    pushSafe(errOrMsg.cause);
  }

  if (pieces.length === 0) {
    pushSafe(errOrMsg);
  }

  return pieces.join(' | ');
}

function extractShortQuotaDiagnostic(rawStr: string): string {
  if (!rawStr) return '';
  const parts: string[] = [];
  const pushUnique = (val: string) => {
    const clean = val.trim();
    if (clean && !parts.includes(clean)) parts.push(clean);
  };

  const metricMatch =
    rawStr.match(/metric:\s*([a-zA-Z0-9_./-]+)/i) ||
    rawStr.match(/quotaMetric["']?\s*[:=]\s*["']?([a-zA-Z0-9_./-]+)/i);
  if (metricMatch) {
    const shortMetric = metricMatch[1].split('/').pop() || metricMatch[1];
    pushUnique(shortMetric);
  }

  const limitMatch =
    rawStr.match(/\blimit:\s*(\d+)/i) ||
    rawStr.match(/(?:quota_limit_value|quotaValue)["']?\s*[:=]\s*["']?(\d+)/i);
  if (limitMatch) {
    pushUnique(`limit=${limitMatch[1]}`);
  }

  const quotaIdMatch = rawStr.match(/quotaId["']?\s*[:=]\s*["']?([A-Za-z0-9_-]+)/i);
  if (quotaIdMatch) {
    pushUnique(quotaIdMatch[1]);
  }

  return parts.length > 0 ? ` [${parts.slice(0, 3).join(' • ')}]` : '';
}

function analyzeServerGeminiError(
  errOrMsg: any,
  keySourceLabel = ''
): {
  isQuotaError: boolean;
  isRateLimit: boolean;
  isHardQuotaExhausted: boolean;
  retryAfterSeconds: number;
  isAuthError: boolean;
  message: string;
} {
  const rawStr = collectRawGeminiErrorText(errOrMsg);
  const lower = rawStr.toLowerCase();
  const keyTag = keySourceLabel ? ` (${keySourceLabel})` : '';

  const isQuotaError =
    lower.includes('429') ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('exceeded your current quota') ||
    lower.includes('billing');

  if (isQuotaError) {
    const parsedRetry = parseRetryDelaySecondsServer(rawStr);
    const diagTag = extractShortQuotaDiagnostic(rawStr);
    const isZeroLimit =
      /\blimit:\s*0\b/i.test(rawStr) ||
      /quota_limit_value["']?\s*[:=]\s*["']?0\b/i.test(rawStr) ||
      /quotaValue["']?\s*[:=]\s*["']?0\b/i.test(rawStr) ||
      /"limit"\s*:\s*["']?0\b/i.test(rawStr);
    const isDailyLimit =
      lower.includes('perday') ||
      lower.includes('per_day') ||
      lower.includes('requestsperday') ||
      lower.includes('daily limit') ||
      lower.includes('generate_requests_per_model_per_day') ||
      lower.includes('requests_per_day');
    const isExplicitPerMinute =
      lower.includes('perminute') ||
      lower.includes('per_minute') ||
      lower.includes('requestsperminute') ||
      lower.includes('tokensperminute') ||
      lower.includes('input_token_count');

    // QUAN TRỌNG: Không để "Please retry in Xs" (Google luôn kèm trong mọi 429) ghi đè lỗi hết hạn mức NGÀY (PerDay) hay Limit: 0!
    const isHardQuotaExhausted = isZeroLimit || (isDailyLimit && !isExplicitPerMinute);
    const isRateLimit = !isHardQuotaExhausted;
    const retryAfterSeconds = parsedRetry ?? (isRateLimit ? 15 : 0);

    if (isZeroLimit) {
      return {
        isQuotaError: true,
        isRateLimit: false,
        isHardQuotaExhausted: true,
        retryAfterSeconds: 0,
        isAuthError: false,
        message: `⚠️ KHÓA GEMINI API CÓ HẠN MỨC = 0${keyTag}${diagTag}: Dự án Google Cloud chứa khóa API này chưa được cấp hạn mức miễn phí cho model gemini-3-flash-preview. Hãy tạo khóa API ở một dự án/tài khoản Google AI Studio khác hoặc bật Billing, rồi nhập vào mục "Cài Đặt API Key"!`,
      };
    }

    if (isHardQuotaExhausted) {
      return {
        isQuotaError: true,
        isRateLimit: false,
        isHardQuotaExhausted: true,
        retryAfterSeconds: 0,
        isAuthError: false,
        message: `⚠️ LỖI HẾT HẠN MỨC NGÀY (DAILY QUOTA / 429)${keyTag}${diagTag}: Khóa API Gemini (hoặc dự án Google Cloud dùng chung khóa này) đã hết hạn mức miễn phí trong ngày (RPD). Vui lòng tạo API Key ở một tài khoản/dự án Google khác trong "Cài Đặt API Key" (hoặc chờ qua ngày mới)!`,
      };
    }

    return {
      isQuotaError: true,
      isRateLimit: true,
      isHardQuotaExhausted: false,
      retryAfterSeconds,
      isAuthError: false,
      message: `⏳ ĐANG VƯỢT GIỚI HẠN TỐC ĐỘ THEO PHÚT (RPM/TPM 429)${keyTag}${diagTag}: API miễn phí Google giới hạn số lượt gọi/token mỗi phút. Vui lòng đợi khoảng ${Math.max(retryAfterSeconds, 12)} giây rồi thử lại (hoặc bấm "Cài Đặt API Key" để đổi khóa ở dự án khác).`,
    };
  }

  const isAuthError =
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('unauthenticated') ||
    lower.includes('permission_denied');

  if (isAuthError) {
    return {
      isQuotaError: false,
      isRateLimit: false,
      isHardQuotaExhausted: false,
      retryAfterSeconds: 0,
      isAuthError: true,
      message: `🔑 LỖI KHÓA GEMINI API KEY${keyTag}: Khóa API không hợp lệ hoặc đã bị thu hồi. Vui lòng bấm "Cài Đặt API Key" để nhập API KEY GEMINI mới!`,
    };
  }

  return {
    isQuotaError: false,
    isRateLimit: false,
    isHardQuotaExhausted: false,
    retryAfterSeconds: 0,
    isAuthError: false,
    message: rawStr || 'Lỗi khi trích xuất câu hỏi từ Gemini AI (gemini-3-flash-preview)',
  };
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Allow large JSON payload for PDF base64 uploads and storage sync
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', model: 'gemini-3-flash-preview', timestamp: new Date().toISOString() });
  });

  /**
   * API ĐỒNG BỘ DỮ LIỆU VĨNH VIỄN (KHÔI PHỤC TỰ ĐỘNG SAU KHI XÓA LỊCH SỬ DUYỆT WEB)
   */
  app.get('/api/storage/sync', (_req, res) => {
    try {
      const diskDB = loadPersistentDBFromDisk();
      const merged = sanitizePersistentEntriesMap({
        ...diskDB.entries,
        ...memoryStorageDB.entries,
      });
      memoryStorageDB = {
        entries: merged,
        updatedAt: new Date().toISOString(),
      };
      res.json({
        success: true,
        entries: memoryStorageDB.entries,
        updatedAt: memoryStorageDB.updatedAt,
      });
    } catch (err: any) {
      res.status(200).json({
        success: false,
        entries: memoryStorageDB.entries || {},
        message: err?.message || 'Storage read error',
      });
    }
  });

  app.post('/api/storage/sync', (req, res) => {
    try {
      const {
        entries = {},
        deletedKeys = [],
        forceOverwriteKeys = [],
      } = req.body || {};

      const currentEntries = {
        ...loadPersistentDBFromDisk().entries,
        ...memoryStorageDB.entries,
      };

      const forceSet = new Set<string>(Array.isArray(forceOverwriteKeys) ? forceOverwriteKeys : []);

      if (Array.isArray(deletedKeys)) {
        for (const key of deletedKeys) {
          if (typeof key === 'string' && key) {
            delete currentEntries[key];
          }
        }
      }

      if (entries && typeof entries === 'object') {
        for (const [key, val] of Object.entries(entries)) {
          if (typeof key !== 'string' || typeof val !== 'string') continue;
          const existingVal = currentEntries[key];

          // Bảo vệ dữ liệu đã lưu trên máy chủ: Không bao giờ để trình duyệt vừa xóa lịch sử (rỗng)
          // ghi đè mảng rỗng lên dữ liệu đã lưu trừ khi người dùng chủ động bấm nút Xóa (forceOverwriteKeys)
          if (
            existingVal &&
            !isEffectivelyEmptyValue(existingVal) &&
            isEffectivelyEmptyValue(val) &&
            !forceSet.has(key)
          ) {
            continue;
          }

          currentEntries[key] = val;
        }
      }

      const nextDB: PersistentStorageDB = {
        entries: sanitizePersistentEntriesMap(currentEntries),
        updatedAt: new Date().toISOString(),
      };
      savePersistentDBToDisk(nextDB);

      res.json({
        success: true,
        entries: nextDB.entries,
        updatedAt: nextDB.updatedAt,
      });
    } catch (err: any) {
      res.status(200).json({
        success: false,
        entries: memoryStorageDB.entries || {},
        message: err?.message || 'Storage sync error',
      });
    }
  });

  /**
   * API CHUYỂN VĂN BẢN THÀNH GIỌNG NÓI SONG NGỮ (TIẾNG VIỆT & TIẾNG ANH CHUẨN XÁC TUYỆT ĐỐI)
   * - lang=vi: Giọng đọc Tiếng Việt chuẩn chính tả, to, rõ ràng, lưu loát
   * - lang=en: Giọng đọc Tiếng Anh bản xứ (en-US) chuẩn xác tuyệt đối (không phát âm kiểu Việt hóa)
   */
  app.get('/api/tts', async (req, res) => {
    try {
      const text = String(req.query.text || '').trim();
      const rawLang = String(req.query.lang || 'vi').toLowerCase();
      const lang: 'vi' | 'en' = rawLang.startsWith('en') ? 'en' : 'vi';

      if (!text) {
        return res.status(400).json({ error: 'Missing text parameter' });
      }

      const audioBuffer = await fetchGoogleTTSAudioBuffer(text, lang);
      if (!audioBuffer) {
        return res.status(502).json({ error: 'TTS upstream unavailable' });
      }

      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(audioBuffer);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'TTS error' });
    }
  });

  // Server-side Gemini API route for testing an API key or server default key using gemini-3-flash-preview
  app.post('/api/gemini/test-key', async (req, res) => {
    let activeKeySourceLabel = '';
    try {
      const headerApiKey = String((req.headers['x-gemini-api-key'] as string) || '').replace(/\s+/g, '');
      const bodyApiKey = String((req.body?.apiKey as string) || '').replace(/\s+/g, '');
      const storedServerKey = String(
        memoryStorageDB?.entries?.['FOREST_CLIMB_GEMINI_API_KEY_V1'] ||
          memoryStorageDB?.entries?.['gemini_api_key'] ||
          ''
      ).replace(/\s+/g, '');
      const customKey = headerApiKey || bodyApiKey || storedServerKey;
      const serverFallbackKey = String(process.env.GEMINI_API_KEY || '').replace(/\s+/g, '');
      const activeApiKey = (customKey || serverFallbackKey).trim();
      activeKeySourceLabel = buildMaskedKeyLabel(customKey, Boolean(serverFallbackKey));

      if (!activeApiKey) {
        return res.status(200).json({
          success: false,
          message: 'Khóa API đang để trống!',
        });
      }

      const ai = new GoogleGenAI({
        apiKey: activeApiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      let lastErr: any = null;
      for (const m of STABLE_GEMINI_MODELS) {
        try {
          const response = await ai.models.generateContent({
            model: m,
            contents: 'Trả lời ngắn gọn: OK',
          });
          if (response.text) {
            return res.status(200).json({
              success: true,
              message: `Kết nối thành công với Model (${m}) bằng ${activeKeySourceLabel || 'khóa API'}! Khóa API hoạt động tốt.`,
            });
          }
        } catch (err: any) {
          lastErr = err;
          const analysis = analyzeServerGeminiError(err, activeKeySourceLabel);
          if (analysis.isQuotaError || analysis.isAuthError) {
            return res.status(200).json({
              success: false,
              isQuotaError: analysis.isQuotaError,
              isRateLimit: analysis.isRateLimit,
              isHardQuotaExhausted: analysis.isHardQuotaExhausted,
              retryAfterSeconds: analysis.retryAfterSeconds,
              isAuthError: analysis.isAuthError,
              message: analysis.message,
            });
          }
        }
      }

      const finalAnalysis = analyzeServerGeminiError(lastErr, activeKeySourceLabel);
      return res.status(200).json({
        success: false,
        isQuotaError: finalAnalysis.isQuotaError,
        isRateLimit: finalAnalysis.isRateLimit,
        isHardQuotaExhausted: finalAnalysis.isHardQuotaExhausted,
        retryAfterSeconds: finalAnalysis.retryAfterSeconds,
        isAuthError: finalAnalysis.isAuthError,
        message: finalAnalysis.message,
      });
    } catch (err: any) {
      const analysis = analyzeServerGeminiError(err, activeKeySourceLabel);
      return res.status(200).json({
        success: false,
        isQuotaError: analysis.isQuotaError,
        isRateLimit: analysis.isRateLimit,
        isHardQuotaExhausted: analysis.isHardQuotaExhausted,
        retryAfterSeconds: analysis.retryAfterSeconds,
        isAuthError: analysis.isAuthError,
        message: analysis.message,
      });
    }
  });

  // Server-side Gemini API proxy route for textbook PDF / lesson quiz generation using gemini-3-flash-preview
  app.post('/api/gemini/extract-quiz', async (req, res) => {
    let activeKeySourceLabel = '';
    try {
      const {
        action,
        lessonTitle = 'Bài 1',
        originalUserLessonInput = '',
        resolvedLessonTitleFromToc = '',
        subject = 'Công nghệ',
        grade,
        className = '',
        questionCount = 5,
        content = '',
        extractedPdfText = '',
        answerKeyContext = '',
        expectedQuestionNumbers = [],
        targetQuestionNumbers = [],
        detectedImageRegions = [],
        stitchBoundaryOnly = false,
        useHigherPrecision = false,
        pdfPageImages = [],
        pdfBase64 = null,
        totalPages = 0,
        excludeQuestions = [],
        apiKey: bodyApiKey,
      } = req.body || {};

      // Priority: Custom user API Key (saved once in browser settings) -> Persistent server key -> Environment variable GEMINI_API_KEY
      const headerApiKey = String((req.headers['x-gemini-api-key'] as string) || '').replace(/\s+/g, '');
      const cleanBodyApiKey = String(bodyApiKey || '').replace(/\s+/g, '');
      const storedServerKey = String(
        memoryStorageDB?.entries?.['FOREST_CLIMB_GEMINI_API_KEY_V1'] ||
          memoryStorageDB?.entries?.['gemini_api_key'] ||
          ''
      ).replace(/\s+/g, '');
      const customKey = headerApiKey || cleanBodyApiKey || storedServerKey;
      const serverFallbackKey = String(process.env.GEMINI_API_KEY || '').replace(/\s+/g, '');
      const activeApiKey = (customKey || serverFallbackKey).trim();
      activeKeySourceLabel = buildMaskedKeyLabel(customKey, Boolean(serverFallbackKey));

      if (!activeApiKey) {
        return res.status(200).json({
          success: false,
          isAuthError: true,
          message:
            '🔑 GEMINI_API_KEY chưa được cấu hình. Hãy bấm biểu tượng "Cài Đặt API Key" (bánh răng) để nhập khóa Gemini API của bạn!',
        });
      }

      const ai = new GoogleGenAI({
        apiKey: activeApiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      if (action === 'test-key') {
        let lastErr: any = null;
        for (const m of STABLE_GEMINI_MODELS) {
          try {
            const response = await ai.models.generateContent({
              model: m,
              contents: 'Trả lời ngắn gọn: OK',
            });
            if (response.text) {
              return res.status(200).json({
                success: true,
                message: `Kết nối thành công với Model (${m}) bằng ${activeKeySourceLabel || 'khóa API'}! Khóa API hoạt động tốt.`,
              });
            }
          } catch (err: any) {
            lastErr = err;
            const analysis = analyzeServerGeminiError(err, activeKeySourceLabel);
            if (analysis.isQuotaError || analysis.isAuthError) {
              return res.status(200).json({
                success: false,
                isQuotaError: analysis.isQuotaError,
                isRateLimit: analysis.isRateLimit,
                isHardQuotaExhausted: analysis.isHardQuotaExhausted,
                retryAfterSeconds: analysis.retryAfterSeconds,
                isAuthError: analysis.isAuthError,
                message: analysis.message,
              });
            }
          }
        }
        const finalAnalysis = analyzeServerGeminiError(lastErr, activeKeySourceLabel);
        return res.status(200).json({
          success: false,
          isQuotaError: finalAnalysis.isQuotaError,
          isRateLimit: finalAnalysis.isRateLimit,
          isHardQuotaExhausted: finalAnalysis.isHardQuotaExhausted,
          retryAfterSeconds: finalAnalysis.retryAfterSeconds,
          isAuthError: finalAnalysis.isAuthError,
          message: finalAnalysis.message,
        });
      }

      const detectedGrade =
        grade ||
        (String(className).match(/[1-9]/) ? parseInt(String(className).match(/[1-9]/)![0], 10) : 4);

      // ACTION: Đọc trang MỤC LỤC của PDF sách giáo khoa để xác định chính xác Tên bài học & Số trang của bài học
      if (action === 'locate-lesson') {
        const locateParts: any[] = [];
        if (Array.isArray(pdfPageImages)) {
          for (const img of pdfPageImages) {
            if (img && img.data) {
              locateParts.push({
                text: `Hình ảnh Trang PDF số ${img.pageNumber} (trên tổng số ${totalPages || 'nhiều'} trang PDF):`,
              });
              locateParts.push({
                inlineData: {
                  mimeType: img.mimeType || 'image/jpeg',
                  data: img.data,
                },
              });
            }
          }
        }

        const locatePrompt = `Bạn đang đọc các trang đầu / trang MỤC LỤC của cuốn Sách Giáo Khoa môn "${subject}" (Khối ${detectedGrade}) gồm tổng cộng ${totalPages} trang PDF.
Người dùng muốn tìm bài học: "${lessonTitle}".
${extractedPdfText ? `\nVăn bản trích xuất từ các trang này:\n${extractedPdfText}\n` : ''}
Nhiệm vụ của bạn:
1. Quan sát kỹ trang MỤC LỤC (Table of Contents) trong các hình ảnh trang PDF đính kèm.
2. Tìm đúng dòng tương ứng với bài học "${lessonTitle}" (Ví dụ: nếu người dùng nhập "BÀI 2" và trong Mục lục ghi "Bài 2. Đánh giá chất lượng địa điểm tìm kiếm trên Google Maps ... Trang 9", còn "Bài 3. Xây dựng lịch trình du lịch với thông tin số ... Trang 14").
3. Xác định:
   - "found": true nếu tìm thấy bài học trong Mục lục hoặc các trang đính kèm.
   - "exactLessonTitle": Tên đầy đủ chính xác 100% theo Mục lục, viết IN HOA có dấu hai chấm sau số bài (Ví dụ: "BÀI 2: ĐÁNH GIÁ CHẤT LƯỢNG ĐỊA ĐIỂM TÌM KIẾM TRÊN GOOGLE MAPS").
   - "printedStartPage": Số trang in trên sách của bài học đó ghi ở cột Trang trong Mục lục (Ví dụ: 9).
   - "printedEndPage": Số trang in trên sách kết thúc bài học đó (bằng số trang bắt đầu của bài kế tiếp trừ đi 1, ví dụ Bài 3 ở trang 14 thì Bài 2 kết thúc ở trang 13).
   - "pageOffset": Độ lệch giữa Số trang PDF và Số trang in trên sách (pdfPageNumber - printedPageNumber). Hãy nhìn xem trang "LỜI NÓI ĐẦU" (Trang 3) hoặc "Bài 1" (Trang 5) đang nằm ở Trang PDF số mấy để tính chính xác pageOffset (thường pageOffset = 1 hoặc 2).
   - "pdfStartPage": printedStartPage + pageOffset.
   - "pdfEndPage": printedEndPage + pageOffset.`;

        locateParts.push({ text: locatePrompt });

        const locateSchema = {
          type: Type.OBJECT,
          properties: {
            found: { type: Type.BOOLEAN },
            exactLessonTitle: { type: Type.STRING },
            printedStartPage: { type: Type.INTEGER },
            printedEndPage: { type: Type.INTEGER },
            pageOffset: { type: Type.INTEGER },
            pdfStartPage: { type: Type.INTEGER },
            pdfEndPage: { type: Type.INTEGER },
          },
          required: [
            'found',
            'exactLessonTitle',
            'printedStartPage',
            'printedEndPage',
            'pageOffset',
            'pdfStartPage',
            'pdfEndPage',
          ],
        };

        for (const modelName of STABLE_GEMINI_MODELS) {
          const response = await ai.models.generateContent({
            model: modelName,
            contents: { parts: locateParts },
            config: {
              responseMimeType: 'application/json',
              responseSchema: locateSchema,
            },
          });
          const parsedLocate = JSON.parse(response.text || '{}');
          return res.status(200).json({
            success: true,
            data: parsedLocate,
          });
        }
      }

      // ACTION: TÓM TẮT NỘI DUNG TRỌNG TÂM BÀI HỌC Ở MỨC ĐỘ TRUNG BÌNH (ĐẦY ĐỦ 100% KIẾN THỨC - KHÔNG BỎ SÓT BẤT KỲ KIẾN THỨC NÀO)
      if (action === 'summarize-lesson') {
        const summaryParts: any[] = [];
        if (Array.isArray(pdfPageImages) && pdfPageImages.length > 0) {
          for (const pageImg of pdfPageImages) {
            if (pageImg && pageImg.data) {
              summaryParts.push({
                text: `Trang sách giáo khoa PDF (Trang số ${pageImg.pageNumber}):`,
              });
              summaryParts.push({
                inlineData: {
                  mimeType: pageImg.mimeType || 'image/jpeg',
                  data: pageImg.data,
                },
              });
            }
          }
        } else if (pdfBase64 && pdfBase64.length <= 18_500_000) {
          summaryParts.push({
            inlineData: {
              mimeType: 'application/pdf',
              data: pdfBase64,
            },
          });
        }

        const effectiveTitle = (resolvedLessonTitleFromToc || lessonTitle || 'BÀI HỌC').trim();
        const summarySystemInstruction = `Bạn là Chuyên gia Giáo dục Tiểu học & THCS hàng đầu tại Việt Nam.
Nhiệm vụ của bạn là đọc kỹ toàn bộ bài học "${effectiveTitle}" (Môn: ${subject}, Khối ${detectedGrade} ${
          className ? `- Lớp ${className}` : ''
        }) và các trang Sách Giáo Khoa đính kèm để TÓM TẮT NỘI DUNG TRỌNG TÂM CỦA BÀI HỌC THEO PHƯƠNG ÁN ĐỘ DÀI "TRUNG BÌNH" (KHÔNG QUÁ NGẮN CŨNG KHÔNG QUÁ DÀI), NHƯNG PHẢI ĐẢM BẢO ĐẦY ĐỦ 100% NỘI DUNG KIẾN THỨC — TUYỆT ĐỐI KHÔNG ĐƯỢC BỎ SÓT BẤT KỲ MỘT KIẾN THỨC NÀO.

YÊU CẦU BẮT BUỘC TUYỆT ĐỐI:
1. ĐẢM BẢO ĐẦY ĐỦ 100% KIẾN THỨC TRONG BÀI HỌC — KHÔNG BỎ SÓT BẤT KỲ MỘT ĐƠN VỊ KIẾN THỨC NÀO:
   - Quét đầy đủ tất cả các mục/phần kiến thức từ đầu đến cuối bài học trong sách giáo khoa (khái niệm, ý nghĩa, quy tắc, các bước thao tác/thực hành, lưu ý an toàn và hộp Ghi nhớ / Em cần biết).
   - Bài học có bao nhiêu mục/đơn vị kiến thức trọng tâm thì phải thể hiện đầy đủ bấy nhiêu mục trong mảng "sections", tuyệt đối không cắt bỏ mục nào hay kiến thức nào.
2. ĐỘ DÀI MỨC TRUNG BÌNH (CÂN ĐỐI, RÕ RÀNG, KHÔNG QUÁ NGẮN SƠ SÀI VÀ KHÔNG QUÁ DÀI LAN MAN):
   - "lessonTitle": Tên bài học chính xác viết IN HOA TOÀN BỘ (Ví dụ: "${effectiveTitle.toUpperCase()}").
   - "overview": 1 đến 2 câu vừa phải (khoảng 25 - 40 chữ) giới thiệu mục tiêu và yêu cầu cần đạt của bài học.
   - "sections": Liệt kê đầy đủ tất cả các mục kiến thức trọng tâm của bài học. Mỗi mục gồm:
     + "heading": Tên mục rõ ràng, chuẩn xác theo mạch kiến thức bài học (Ví dụ: "1. ...", "2. ...", "3. ...").
     + "points": Đầy đủ các ý kiến thức cốt lõi của mục đó (không bỏ sót kiến thức nào). Mỗi ý viết ở mức độ TRUNG BÌNH (khoảng 18 - 32 chữ): diễn đạt trọn vẹn, rõ nghĩa, chuẩn kiến thức sư phạm nhưng cô đọng (không chép lại lời thoại nhân vật hay ví dụ dài dòng).
   - "keyTakeaway": 1 đến 2 câu tổng kết đầy đủ nội dung ghi nhớ trọng tâm và yêu cầu cần đạt của bài học.`;

        const summaryPromptText = `Hãy trích xuất và tóm tắt nội dung trọng tâm của bài học ở MỨC ĐỘ TRUNG BÌNH (không quá ngắn cũng không quá dài, nhưng phải đảm bảo đầy đủ 100% nội dung kiến thức, tuyệt đối không bỏ sót bất kỳ một kiến thức nào):
- Tên bài học: "${effectiveTitle}"
- Môn học: ${subject} (Khối ${detectedGrade})
${content ? `- Ghi chú bổ sung: ${content}` : ''}
${
  extractedPdfText
    ? `\n=== NỘI DUNG VĂN BẢN TRÍCH XUẤT TỪ SÁCH GIÁO KHOA PDF ===\n${extractedPdfText}\n========================================================\n`
    : ''
}`;

        summaryParts.push({ text: summaryPromptText });

        const summarySchema = {
          type: Type.OBJECT,
          properties: {
            lessonTitle: { type: Type.STRING },
            subject: { type: Type.STRING },
            grade: { type: Type.INTEGER },
            overview: { type: Type.STRING },
            sections: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  heading: { type: Type.STRING },
                  points: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                },
                required: ['heading', 'points'],
              },
            },
            keyTakeaway: { type: Type.STRING },
          },
          required: ['lessonTitle', 'overview', 'sections', 'keyTakeaway'],
        };

        for (const modelName of STABLE_GEMINI_MODELS) {
          const response = await ai.models.generateContent({
            model: modelName,
            contents: summaryParts.length === 1 ? summaryPromptText : { parts: summaryParts },
            config: {
              systemInstruction: summarySystemInstruction,
              responseMimeType: 'application/json',
              responseSchema: summarySchema,
            },
          });

          const parsedSummary = JSON.parse(response.text || '{}');
          parsedSummary.lessonTitle = repairTruncatedVietnameseTextServer(
            String(resolvedLessonTitleFromToc || parsedSummary.lessonTitle || lessonTitle || '')
              .trim()
              .toUpperCase()
          );
          parsedSummary.subject = subject;
          parsedSummary.grade = detectedGrade;
          parsedSummary.overview = repairTruncatedVietnameseTextServer(parsedSummary.overview || '');
          parsedSummary.keyTakeaway = repairTruncatedVietnameseTextServer(
            parsedSummary.keyTakeaway || ''
          );
          if (Array.isArray(parsedSummary.sections)) {
            parsedSummary.sections = parsedSummary.sections
              .map((sec: any) => ({
                heading: repairTruncatedVietnameseTextServer(sec?.heading || ''),
                points: Array.isArray(sec?.points)
                  ? sec.points
                      .map((p: any) => repairTruncatedVietnameseTextServer(String(p || '')))
                      .filter(Boolean)
                  : [],
              }))
              .filter((sec: any) => sec.heading || sec.points.length > 0);
          }

          return res.status(200).json({
            success: true,
            data: parsedSummary,
          });
        }
      }

      // ACTION: XÁC ĐỊNH ĐÁP ÁN ĐÚNG & GIẢI THÍCH BẰNG VĂN BẢN THUẦN (1 LƯỢT GỌI DUY NHẤT CHO TOÀN BỘ CÂU HỎI THUẦN CHỮ, KHÔNG GỬI ẢNH -> SIÊU TIẾT KIỆM QUOTA)
      if (action === 'resolve-quiz-answers-text') {
        const items = Array.isArray(req.body?.questions) ? req.body.questions.slice(0, 80) : [];
        if (items.length === 0) {
          return res.status(200).json({ success: true, data: { answers: [] } });
        }

        const formattedList = items
          .map((q: any) => {
            const opts = Array.isArray(q?.options) ? q.options : [];
            return `Câu ${q.qNum}: ${String(q.question || '').trim()}
  A. ${String(opts[0] || '').trim()}
  B. ${String(opts[1] || '').trim()}
  C. ${String(opts[2] || '').trim()}
  D. ${String(opts[3] || '').trim()}`;
          })
          .join('\n\n');

        const resolveSchema = {
          type: Type.OBJECT,
          properties: {
            answers: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  qNum: { type: Type.INTEGER },
                  correctIndex: { type: Type.INTEGER },
                  explanation: { type: Type.STRING },
                },
                required: ['qNum', 'correctIndex', 'explanation'],
              },
            },
          },
          required: ['answers'],
        };

        const resolvePrompt = `Bạn là giáo viên môn ${subject} (Khối ${detectedGrade}, Chương trình GDPT 2018 Việt Nam).
Hãy xác định CHÍNH XÁC tuyệt đối đáp án đúng (correctIndex: 0=A, 1=B, 2=C, 3=D) và viết 1 câu giải thích ngắn gọn bám sát SGK cho từng câu hỏi trắc nghiệm sau đây:${
          answerKeyContext ? `\n\nBảng đáp án tham chiếu từ đề:\n${answerKeyContext}\n` : ''
        }

DANH SÁCH CÂU HỎI:
${formattedList}`;

        for (const modelName of STABLE_GEMINI_MODELS) {
          const response = await ai.models.generateContent({
            model: modelName,
            contents: resolvePrompt,
            config: {
              responseMimeType: 'application/json',
              responseSchema: resolveSchema,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
          });
          const parsed = JSON.parse(response.text || '{}');
          return res.status(200).json({
            success: true,
            data: {
              answers: Array.isArray(parsed?.answers) ? parsed.answers : [],
            },
          });
        }
      }

      // ACTION: TRÍCH XUẤT CHÍNH XÁC 100% BỘ CÂU HỎI TRẮC NGHIỆM & TỌA ĐỘ HÌNH ẢNH (CẢ CÂU HỎI VÀ ĐÁP ÁN) TỪ FILE PDF CỦA GIÁO VIÊN
      if (action === 'parse-teacher-quiz-pdf') {
        if (!Array.isArray(pdfPageImages) || pdfPageImages.length === 0) {
          return res.status(200).json({
            success: false,
            message: 'Không nhận được trang hình ảnh từ file PDF bộ câu hỏi. Vui lòng chọn lại file PDF hợp lệ!',
          });
        }

        const safePages = pdfPageImages.slice(0, 4);
        const validPageNumbers = new Set<number>(
          safePages.map((p: any) => Number(p?.pageNumber) || 1)
        );
        const cleanImageRegions: Array<{
          id: string;
          pageNumber: number;
          ymin: number;
          xmin: number;
          ymax: number;
          xmax: number;
        }> = Array.isArray(detectedImageRegions)
          ? detectedImageRegions
              .filter(
                (r: any) =>
                  r &&
                  typeof r.id === 'string' &&
                  r.id.trim().length > 0 &&
                  validPageNumbers.has(Number(r.pageNumber))
              )
              .slice(0, 80)
              .map((r: any) => ({
                id: String(r.id).trim(),
                pageNumber: Number(r.pageNumber),
                ymin: Math.max(0, Math.min(1000, Math.round(Number(r.ymin) || 0))),
                xmin: Math.max(0, Math.min(1000, Math.round(Number(r.xmin) || 0))),
                ymax: Math.max(0, Math.min(1000, Math.round(Number(r.ymax) || 0))),
                xmax: Math.max(0, Math.min(1000, Math.round(Number(r.xmax) || 0))),
              }))
          : [];

        const quizParseParts: any[] = [];
        for (const pageImg of safePages) {
          if (pageImg && typeof pageImg.data === 'string' && pageImg.data.length > 100) {
            const pNum = Number(pageImg.pageNumber) || 1;
            const regionsOnPage = cleanImageRegions.filter((r) => r.pageNumber === pNum);
            const regionNote =
              regionsOnPage.length > 0
                ? `\nCác khung ảnh nhúng gốc PDF được hệ thống đo toán học chính xác trên Trang ${pNum} (tọa độ [ymin, xmin, ymax, xmax] thang 0..1000):\n${regionsOnPage
                    .map(
                      (r) =>
                        `  - ${r.id}: [ymin=${r.ymin}, xmin=${r.xmin}, ymax=${r.ymax}, xmax=${r.xmax}]`
                    )
                    .join('\n')}`
                : '';
            quizParseParts.push({
              text: `TRANG PDF SỐ ${pNum} (Kích thước chuẩn hóa tọa độ 0..1000 theo chiều cao [ymin..ymax] và chiều rộng [xmin..xmax]):${regionNote}`,
            });
            quizParseParts.push({
              inlineData: {
                mimeType: pageImg.mimeType || 'image/jpeg',
                data: pageImg.data,
              },
            });
          }
        }

        if (quizParseParts.length === 0) {
          return res.status(200).json({
            success: false,
            message: 'Các trang PDF không chứa dữ liệu ảnh hợp lệ.',
          });
        }

        const cleanExpectedNums: number[] = Array.isArray(expectedQuestionNumbers)
          ? expectedQuestionNumbers
              .map((n: any) => Number(n))
              .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 500)
          : [];
        const cleanTargetNums: number[] = Array.isArray(targetQuestionNumbers)
          ? targetQuestionNumbers
              .map((n: any) => Number(n))
              .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 500)
          : [];

        const parseSystemInstruction = `Bạn là Hệ thống Số hóa Đề Trắc Nghiệm Giáo dục có độ chính xác tuyệt đối 100% (OCR + Định vị hình ảnh minh họa).
Nhiệm vụ của bạn là đọc kỹ TỪNG TRANG file PDF bộ câu hỏi trắc nghiệm do giáo viên tải lên để trích xuất NGUYÊN VĂN TẤT CẢ CÁC CÂU HỎI xuất hiện trên trang này (TUYỆT ĐỐI KHÔNG BỎ SÓT BẤT KỲ CÂU HỎI NÀO), gồm 4 đáp án A/B/C/D, đáp án đúng, giải thích, VÀ xác định CHÍNH XÁC HÌNH ẢNH MINH HỌA đi kèm (kể cả hình ảnh nằm trong phần CÂU HỎI cũng như hình ảnh nằm trong từng phần ĐÁP ÁN A, B, C, D).

QUY TẮC BẮT BUỘC TUYỆT ĐỐI:
1. TRÍCH XUẤT ĐẦY ĐỦ 100% NGUYÊN VĂN — KHÔNG BỎ SÓT CÂU NÀO, KHÔNG BỊA ĐẶT THÊM CÂU HỎI:
   - Quét thật cẩn thận từ mép trên cùng (y=0) đến sát mép dưới cùng (y=1000) của MỌI trang PDF đính kèm.
   - Xuất ĐẦY ĐỦ 100% các câu hỏi trắc nghiệm có trên trang theo đúng thứ tự xuất hiện từ trên xuống dưới.
   - TUYỆT ĐỐI KHÔNG dừng sớm, KHÔNG gom gộp 2 câu thành 1, KHÔNG bỏ sót câu nằm sát mép trên hay sát mép dưới trang giấy.
   - TUYỆT ĐỐI KHÔNG tự ý bỏ qua hoặc gộp câu hỏi KỂ CẢ KHI hai câu hỏi có nội dung đề bài hoặc đáp án giống nhau/gần giống nhau ở các số thứ tự khác nhau (ví dụ Câu 2 và Câu 6, hoặc Câu 9 và Câu 14 giống nhau). File PDF có bao nhiêu câu hỏi thì PHẢI xuất đủ 100% bấy nhiêu câu theo đúng số thứ tự gốc, KHÔNG thêm bớt hay tự ý sửa câu chữ so với file gốc!
   - ĐẶC BIỆT VỀ NGẮT TRANG:
     + Nếu ở ĐẦU trang (phía trên câu hỏi đầu tiên có tiêu đề "Câu N...") có phần đáp án/hình ảnh/đáp án đúng/giải thích còn dang dở rơi từ trang trước sang -> đặt "hasTopContinuationFragment": true (và KHÔNG tự bịa đề bài mới cho mảnh rơi đó trong lượt đọc 1 trang đơn lẻ). Nếu đầu trang bắt đầu gọn gàng từ tiêu đề đề hoặc từ một câu hỏi mới -> đặt "hasTopContinuationFragment": false.
     + Nếu một câu hỏi nằm ở CUỐI trang nhưng bị ngắt trang (mới có đề bài hoặc mới có 1–3 đáp án, các đáp án còn lại sang trang sau) -> VẪN PHẢI XUẤT câu đó và đặt "isIncompleteAtEnd": true. Nếu câu hỏi đã đủ trọn vẹn 4 đáp án A, B, C, D -> đặt "isIncompleteAtEnd": false.
   - Bỏ phần đánh số thứ tự đầu câu (VD: "Câu 1:", "Câu 12.", "12.") khỏi chuỗi "question", nhưng giữ CHÍNH XÁC số thứ tự nguyên gốc trong trường "questionNumber".
   - Giữ nguyên chính tả tiếng Việt (đầy đủ dấu thanh, không mất ký tự đầu như "màn hình", "bàn phím", "phần mềm"...) và thuật ngữ tiếng Anh (Google Maps, Microsoft Word, PowerPoint, Scratch...).
   - Nếu câu hỏi có nhãn "[Nâng cao]" / "(Nâng cao)" / "Vận dụng cao" -> đặt "isAdvanced": true; ngược lại đặt "isAdvanced": false.

2. TRÍCH XUẤT CHÍNH XÁC 4 ĐÁP ÁN A, B, C, D ("options"):
   - Mảng "options" phải luôn có đúng 4 phần tử theo thứ tự [A, B, C, D].
   - CHỈ ghi nội dung đáp án, TUYỆT ĐỐI KHÔNG ghi kèm chữ cái "A.", "B.", "C.", "D." hay "(A)" ở đầu chuỗi.
   - Nếu một đáp án trong PDF CHỈ CÓ HÌNH ẢNH (không có chữ mô tả kèm theo) -> để chuỗi rỗng "" cho phần tử đó. Nếu có cả hình ảnh và chú thích chữ -> giữ nguyên phần chú thích chữ.

3. XÁC ĐỊNH CHÍNH XÁC ĐÁP ÁN ĐÚNG ("correctIndex": 0=A, 1=B, 2=C, 3=D) & "hasExplicitInlineAnswer":
   - Ưu tiên đọc từ dấu hiệu TRỰC TIẾP tại câu hỏi trong file PDF: dòng "Đáp án đúng: X", "Đáp án: X", dấu sao (*), dấu tích (✓), chữ in đậm/gạch chân/tô đỏ/tô xanh lá. Nếu có dấu hiệu đáp án trực tiếp ngay tại câu hỏi -> đặt "hasExplicitInlineAnswer": true; nếu không có dấu hiệu trực tiếp tại câu hỏi mà phải tra bảng đáp án hoặc suy luận -> đặt "hasExplicitInlineAnswer": false.
   - Nếu có phần "Giải thích:" đi kèm câu hỏi trong PDF -> trích xuất nguyên văn. Nếu không có -> viết 1 câu giải thích ngắn gọn, chuẩn xác kiến thức.

4. ĐỊNH VỊ CHÍNH XÁC TUYỆT ĐỐI HÌNH ẢNH ("questionImage" & "optionImages") — ƯU TIÊN MÃ ẢNH NHÚNG GỐC "imageId":
   - Mỗi trang PDF có tọa độ chuẩn hóa y từ 0 (mép trên cùng) đến 1000 (mép dưới cùng), x từ 0 (mép trái cùng) đến 1000 (mép phải cùng).
   - NẾU trang có danh sách khung ảnh nhúng gốc PDF (IMG_1, IMG_2, ...):
     + Khi một hình ảnh thuộc phần CÂU HỎI hoặc thuộc một ĐÁP ÁN (A/B/C/D) khớp với một khung ảnh gốc IMG_k trong danh sách -> BẮT BUỘC điền đúng "imageId": "IMG_k", "hasImage": true, đúng "pageNumber", và sao chép chính xác [ymin, xmin, ymax, xmax] của IMG_k đó! (Hệ thống sẽ cắt chuẩn xác đến từng điểm ảnh, không bị lệch hay cắt chữ).
   - NẾU hình ảnh minh họa là hình vẽ vector hoặc trang PDF dạng ảnh scan (không có trong danh sách IMG_k):
     + Đặt "imageId": "", "hasImage": true, "pageNumber" là đúng số trang PDF chứa hình đó, và xác định khung [ymin, xmin, ymax, xmax] BAO KHÍT LẤY TRỌN VẸN PHẦN HÌNH ẢNH MINH HỌA ĐÓ (không cắt mất chi tiết hình, không lấy dính dòng chữ câu hỏi phía trên hay các đáp án bên cạnh).
   - NẾU KHÔNG có hình ảnh -> đặt "hasImage": false, "imageId": "", pageNumber=0, ymin=0, xmin=0, ymax=0, xmax=0.
   - "optionImages" luôn gồm đúng 4 phần tử tương ứng [A, B, C, D].
   - Một câu hỏi có thể chỉ có hình ở câu hỏi, hoặc chỉ có hình ở 4 đáp án (hoặc một vài đáp án), HOẶC CÓ HÌNH Ở CẢ PHẦN CÂU HỎI LẪN PHẦN ĐÁP ÁN — hãy phản ánh trung thực 100% đúng như file PDF!
   - BỎ QUA phần "BẢNG ĐÁP ÁN" tổng hợp cuối tài liệu và các khung "HƯỚNG DẪN SOẠN ĐỀ" (KHÔNG biến chúng thành câu hỏi).`;

        const stitchDirective = stitchBoundaryOnly
          ? `\n🔗 CHẾ ĐỘ GHÉP CÂU HỎI BỊ NGẮT GIỮA 2 TRANG: Hai trang PDF liên tiếp được gửi kèm vì có câu hỏi bị tách nửa chừng qua ranh giới 2 trang. Hãy ghép và trích xuất HOÀN CHỈNH 100% (đủ đề bài, đủ 4 đáp án A/B/C/D, đáp án đúng, giải thích, và đúng "pageNumber"/"imageId"/tọa độ của mọi hình ảnh nằm trên trang trước hoặc trang sau) cho đúng các câu hỏi mục tiêu sau đây${
              cleanTargetNums.length > 0 ? `: Câu ${cleanTargetNums.join(', Câu ')}` : ''
            }.\n`
          : '';

        const targetDirective = stitchBoundaryOnly
          ? stitchDirective
          : cleanTargetNums.length > 0
          ? `\n🎯 YÊU CẦU TRÍCH XUẤT BỔ SUNG CHÍNH XÁC TUYỆT ĐỐI: Hãy tìm kỹ toàn bộ các trang đính kèm và trích xuất ĐẦY ĐỦ 100% đúng các câu hỏi sau đây: Câu ${cleanTargetNums.join(', Câu ')}. Tuyệt đối không bỏ sót bất kỳ câu nào trong danh sách này!\n`
          : cleanExpectedNums.length > 0
          ? `\n✅ KIỂM ĐẾM BẮT BUỘC TRÊN TRANG NÀY: Lớp văn bản phát hiện ít nhất ${cleanExpectedNums.length} câu hỏi trên trang này: Câu ${cleanExpectedNums.join(', Câu ')}. Bắt buộc phải trích xuất ĐẦY ĐỦ 100% TẤT CẢ các câu đó (và mọi câu hỏi trắc nghiệm khác nhìn thấy bằng mắt trên hình ảnh trang) — TUYỆT ĐỐI KHÔNG BỎ SÓT CÂU NÀO!\n`
          : '';

        const parsePromptText = `Hãy phân tích và trích xuất đầy đủ 100% các câu hỏi trắc nghiệm, đáp án và hình ảnh (cả phần câu hỏi lẫn phần đáp án A/B/C/D) từ ${
          safePages.length === 1
            ? `TRANG PDF SỐ ${Number(safePages[0]?.pageNumber) || 1}`
            : `các trang PDF (${safePages.map((p: any) => p.pageNumber).join(', ')})`
        } đính kèm:
- Tên bài học người dùng nhập: "${lessonTitle}"
- Môn học: ${subject} (Khối ${detectedGrade})${targetDirective}
${
  extractedPdfText
    ? `\n=== LỚP VĂN BẢN TRÍCH XUẤT TỪ TRANG PDF NÀY (DÙNG ĐỂ ĐẢM BẢO 100% CHÍNH TẢ TIẾNG VIỆT & TIẾNG ANH) ===\n${extractedPdfText}\n========================================================================\n`
    : ''
}${
  answerKeyContext
    ? `\n=== BẢNG ĐÁP ÁN THAM CHIẾU TỪ CUỐI TÀI LIỆU PDF ===\n${answerKeyContext}\n=====================================================\n`
    : ''
}
Trả về JSON theo đúng lược đồ yêu cầu:
- "lessonTitle": Tên bài học trích xuất từ tiêu đề đề bài trong PDF (viết IN HOA), nếu trang này không có tiêu đề bài học thì giữ "${String(lessonTitle || '').toUpperCase()}".
- "hasTopContinuationFragment": true nếu phần đầu trang này có các đáp án/hình ảnh/đáp án đúng dở dang rơi từ câu hỏi cuối trang trước sang; ngược lại false.
- "questions": Danh sách ĐẦY ĐỦ 100% các câu hỏi trắc nghiệm có trong trang này kèm đúng "imageId" / tọa độ hình ảnh chính xác.`;

        quizParseParts.push({ text: parsePromptText });

        const boxSchema = {
          type: Type.OBJECT,
          properties: {
            hasImage: { type: Type.BOOLEAN },
            imageId: { type: Type.STRING },
            pageNumber: { type: Type.INTEGER },
            ymin: { type: Type.INTEGER },
            xmin: { type: Type.INTEGER },
            ymax: { type: Type.INTEGER },
            xmax: { type: Type.INTEGER },
          },
          required: ['hasImage', 'imageId', 'pageNumber', 'ymin', 'xmin', 'ymax', 'xmax'],
        };

        const parseQuizSchema = {
          type: Type.OBJECT,
          properties: {
            lessonTitle: { type: Type.STRING },
            hasTopContinuationFragment: { type: Type.BOOLEAN },
            questions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  questionNumber: { type: Type.INTEGER },
                  question: { type: Type.STRING },
                  options: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  correctIndex: { type: Type.INTEGER },
                  hasExplicitInlineAnswer: { type: Type.BOOLEAN },
                  explanation: { type: Type.STRING },
                  isAdvanced: { type: Type.BOOLEAN },
                  isIncompleteAtEnd: { type: Type.BOOLEAN },
                  questionImage: boxSchema,
                  optionImages: {
                    type: Type.ARRAY,
                    items: boxSchema,
                  },
                },
                required: [
                  'questionNumber',
                  'question',
                  'options',
                  'correctIndex',
                  'hasExplicitInlineAnswer',
                  'explanation',
                  'isAdvanced',
                  'isIncompleteAtEnd',
                  'questionImage',
                  'optionImages',
                ],
              },
            },
          },
          required: ['lessonTitle', 'hasTopContinuationFragment', 'questions'],
        };

        const selectedThinkingLevel =
          Boolean(useHigherPrecision) || Boolean(stitchBoundaryOnly) || cleanTargetNums.length > 0
            ? ThinkingLevel.MEDIUM
            : ThinkingLevel.LOW;

        for (const modelName of STABLE_GEMINI_MODELS) {
          const response = await ai.models.generateContent({
            model: modelName,
            contents: { parts: quizParseParts },
            config: {
              systemInstruction: parseSystemInstruction,
              responseMimeType: 'application/json',
              responseSchema: parseQuizSchema,
              thinkingConfig: { thinkingLevel: selectedThinkingLevel },
            },
          });

          const parsedResult = JSON.parse(response.text || '{}');
          const rawQuestions = Array.isArray(parsedResult?.questions) ? parsedResult.questions : [];
          const cleanedParsedQuestions = rawQuestions.map((q: any, qIdx: number) => {
            const rawOpts = Array.isArray(q?.options) ? q.options : [];
            const opts4 = [0, 1, 2, 3].map((i) => stripOptionPrefixServer(String(rawOpts[i] ?? '')));
            const validCorrect =
              typeof q?.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex <= 3
                ? q.correctIndex
                : 0;
            return {
              questionNumber: Number(q?.questionNumber) || qIdx + 1,
              question: repairTruncatedVietnameseTextServer(
                String(q?.question || '')
                  .normalize('NFC')
                  .replace(/^(?:câu(?:\s*hỏi)?|question|bài)\s*\d+\s*[:.)\-–—]\s+/i, '')
                  .replace(/^\d{1,3}\s*[.)]\s+/, '')
                  .trim()
              ),
              options: opts4,
              correctIndex: validCorrect,
              hasExplicitInlineAnswer: Boolean(q?.hasExplicitInlineAnswer),
              explanation: repairTruncatedVietnameseTextServer(
                String(q?.explanation || 'Chúc mừng em đã chọn đúng đáp án chính xác!').trim()
              ),
              isAdvanced: Boolean(q?.isAdvanced),
              isIncompleteAtEnd: Boolean(q?.isIncompleteAtEnd),
              questionImage: q?.questionImage || {
                hasImage: false,
                imageId: '',
                pageNumber: 0,
                ymin: 0,
                xmin: 0,
                ymax: 0,
                xmax: 0,
              },
              optionImages: Array.isArray(q?.optionImages) ? q.optionImages.slice(0, 4) : [],
            };
          });

          return res.status(200).json({
            success: true,
            data: {
              lessonTitle: repairTruncatedVietnameseTextServer(
                String(parsedResult?.lessonTitle || lessonTitle || '')
                  .trim()
                  .toUpperCase()
              ),
              hasTopContinuationFragment: Boolean(parsedResult?.hasTopContinuationFragment),
              questions: cleanedParsedQuestions,
            },
          });
        }
      }

      const targetAdvancedCount =
        questionCount <= 5 ? 1 : questionCount <= 10 ? 2 : 3;

      const exclusionBlock =
        Array.isArray(excludeQuestions) && excludeQuestions.length > 0
          ? `\nDANH SÁCH CÂU HỎI ĐÃ SỬ DỤNG (TUYỆT ĐỐI KHÔNG ĐƯỢC LẶP LẠI HOẶC TRÙNG NỘI DUNG):\n${excludeQuestions
              .slice(0, 30)
              .map((q: string, idx: number) => `  - Câu cũ ${idx + 1}: "${q}"`)
              .join('\n')}\n`
          : '';

      const hasUploadedPdfContent =
        (Array.isArray(pdfPageImages) && pdfPageImages.length > 0) ||
        Boolean(extractedPdfText && extractedPdfText.trim().length > 20) ||
        Boolean(pdfBase64);

      const systemInstruction = `Bạn là một Chuyên gia Giáo dục và Kiến trúc sư AI hàng đầu tại Việt Nam.
Nhiệm vụ của bạn là đọc kỹ nội dung bài học "${lessonTitle}"${
        originalUserLessonInput && originalUserLessonInput !== lessonTitle
          ? ` (Người dùng tìm: "${originalUserLessonInput}")`
          : ''
      } thuộc môn "${subject}" (Khối ${detectedGrade} ${
        className ? `- Lớp ${className}` : ''
      }) và tài liệu Sách Giáo Khoa đính kèm để biên soạn đúng ${questionCount} câu hỏi trắc nghiệm khách quan MANG TÍNH CHIỀU SÂU SƯ PHẠM, TRỰC QUAN VÀ DỄ HIỂU.

YÊU CẦU BẮT BUỘC TUYỆT ĐỐI:
1. BÁM SÁT 100% TÀI LIỆU PDF VÀ THÔNG TIN BÀI HỌC NGƯỜI DÙNG CUNG CẤP — TUYỆT ĐỐI KHÔNG BỊA ĐẶT TÊN BÀI HỌC KHÁC:
   - ${
     hasUploadedPdfContent
       ? `Người dùng ĐÃ TẢI LÊN TÀI LIỆU SÁCH GIÁO KHOA PDF${
           resolvedLessonTitleFromToc
             ? ` và Mục lục sách đã xác nhận tên bài học là "${resolvedLessonTitleFromToc}"`
             : ''
         }. Bạn BẮT BUỘC phải đọc kỹ từng trang hình ảnh/văn bản của bài học trong tài liệu PDF đính kèm để lấy đúng tên bài học và tạo toàn bộ ${questionCount} câu hỏi bám sát 100% kiến thức, tình huống, hoạt động và thuật ngữ có trong các trang sách đó.`
       : `Hãy tạo bộ câu hỏi bám sát 100% bài học "${lessonTitle}" của môn "${subject}" (Khối ${detectedGrade}) dựa trên thông tin người dùng cung cấp.`
   }
   - NGHIÊM CẤM TUYỆT ĐỐI việc tự ý đổi tên bài học sang chủ đề khác (Ví dụ: Nếu bài học trong sách là "BÀI 2: ĐÁNH GIÁ CHẤT LƯỢNG ĐỊA ĐIỂM TÌM KIẾM TRÊN GOOGLE MAPS" thì TUYỆT ĐỐI KHÔNG ĐƯỢC đổi thành "BÀI 2: AN TOÀN VÀ BẢO MẬT THÔNG TIN" hay bất kỳ bài nào khác!).
   - Xuất trường "lessonTitle" là tên đầy đủ, chính xác của bài học VIẾT IN HOA TOÀN BỘ${
     resolvedLessonTitleFromToc ? ` (Giữ đúng "${resolvedLessonTitleFromToc}")` : ''
   }.

2. NGHIÊM CẤM TUYỆT ĐỐI CÁC CÂU HỎI ĐÁNH ĐỐ, CÂU HỎI HỌC VẸT VỊ TRÍ BỐ CỤC VĂN BẢN HOẶC BẪY NGÔN TỪ:
   - TUYỆT ĐỐI KHÔNG đặt câu hỏi dựa trên vị trí trình bày hình thức hay thứ tự bố cục của sách giáo khoa / tài liệu (Ví dụ: NGHIÊM CẤM hỏi "Gạch đầu hàng/dòng thứ mấy của nội dung số mấy nói về vấn đề gì?", "Ý thứ mấy trong mục 1 nêu gì?", "Đoạn văn thứ mấy ở trang số mấy viết gì?", "Trong Hình số 2 nhân vật nào đang nói gì?" hay "Hộp thông tin màu gì...").
   - TUYỆT ĐỐI KHÔNG đặt câu hỏi mẹo vặt, đánh đố chữ nghĩa, phủ định kép gây rối não cho học sinh tiểu học, hoặc hỏi các chi tiết phụ không mang giá trị kiến thức cốt lõi.
   - MỖI CÂU HỎI PHẢI ĐỘC LẬP, RÕ RÀNG, TỰ ĐẦY ĐỦ NGỮ CẢNH: Học sinh chỉ cần đọc câu hỏi và quan sát hình ảnh minh họa trực quan trên màn hình trò chơi là hiểu ngay câu hỏi đang kiểm tra kiến thức, kỹ năng thực hành hay tình huống thực tế nào của bài học (không cần phải mở sách ra đếm dòng hay nhớ thứ tự gạch đầu dòng).
   - Bộ đề có ${questionCount} câu hỏi thì cả ${questionCount} câu phải hoàn toàn khác nhau, khai thác sâu bản chất kiến thức, ý nghĩa, quy trình thao tác và tình huống vận dụng thực tế của học sinh. TUYỆT ĐỐI KHÔNG trùng lặp nội dung.${exclusionBlock}

3. BẮT BUỘC CÓ TỪ 1 ĐẾN 3 CÂU HỎI NÂNG CAO (difficulty = "nang_cao", isAdvanced = true):
   - Trong bộ ${questionCount} câu hỏi phải có đúng ${targetAdvancedCount} câu hỏi nâng cao / vận dụng thực tế (đặt "difficulty": "nang_cao", "isAdvanced": true).
   - Các câu hỏi còn lại đặt "difficulty": "co_ban", "isAdvanced": false.

4. QUY TẮC ĐỊNH DẠNG ĐÁP ÁN ("options") — KHÔNG LẶP CHỮ CÁI A, B, C, D:
   - Giao diện trò chơi đã có sẵn huy hiệu tròn A, B, C, D ở bên trái mỗi nút đáp án.
   - Do đó, trong mảng "options" gồm 4 phần tử, CHỈ GHI NỘI DUNG ĐÁP ÁN THUẦN TÚY, TUYỆT ĐỐI KHÔNG ghi kèm chữ cái "A.", "B.", "C.", "D." hay "Đáp án A:" ở đầu chuỗi!

5. ƯU TIÊN CÁC CÂU HỎI CÓ HÌNH ẢNH MINH HỌA TRỰC QUAN ĐI KÈM & QUY TẮC LOẠI TRỪ LẪN NHAU TUYỆT ĐỐI GIỮA CÂU HỎI VÀ ĐÁP ÁN:
   - HÃY ƯU TIÊN TỐI ĐA (từ 85% đến 100% số câu hỏi trong bộ đề) có hình ảnh minh họa trực quan đi kèm để học sinh hứng thú quan sát và dễ hiểu bài học.
   - NGUYÊN TẮC LOẠI TRỪ LẪN NHAU TUYỆT ĐỐI (CHỈ HIỂN THỊ HÌNH ẢNH Ở 1 TRONG 2 VỊ TRÍ):
     + Chế độ 1 ("visualDisplayMode": "question_image") — CÂU HỎI ĐÃ THỂ HIỆN HÌNH ẢNH THÌ ĐÁP ÁN KHÔNG THỂ HIỆN HÌNH ẢNH:
       * Khi câu hỏi có hình ảnh minh họa ("visualKey" khác rỗng), thì cả 4 đáp án A, B, C, D BẮT BUỘC CHỈ LÀ VĂN BẢN THUẦN TÚY ("optionVisuals": [], tuyệt đối không chèn icon/emoji hay mã hình ảnh vào đáp án).
     + Chế độ 2 ("visualDisplayMode": "options_image") — ĐÁP ÁN ĐÃ THỂ HIỆN HÌNH ẢNH THÌ CÂU HỎI KHÔNG THỂ HIỆN HÌNH ẢNH:
       * Khi câu hỏi yêu cầu học sinh chọn 1 trong 4 biểu tượng/thiết bị/đối tượng trực quan ở 4 đáp án, thì "optionVisuals" BẮT BUỘC có đủ 4 mã hình ảnh KHÁC NHAU cho 4 đáp án A, B, C, D; đồng thời CÂU HỎI BẮT BUỘC CHỈ LÀ VĂN BẢN THUẦN TÚY ("visualKey": "", "visualData": "", tuyệt đối không chèn hình ảnh hay emoji vào câu hỏi).
   - Danh mục mã hình ảnh trực quan chuẩn ("visualKey" / "optionVisuals") bám sát các bài học:
     * Môn Kỹ năng số:
       - Bản đồ số & Đánh giá địa điểm Google Maps: "google_maps_pin" (bản đồ số / ghim địa điểm), "star_rating_review" (xếp hạng nhiều sao 4.8★ / địa điểm uy tín), "low_star_rating" (đánh giá thấp 1-2 sao / cần cân nhắc), "user_review_comment" (bình luận, nhận xét của người dùng), "location_photo_gallery" (hình ảnh/video thực tế của địa điểm), "route_directions" (chỉ đường, lộ trình, khoảng cách di chuyển), "opening_hours_info" (giờ mở cửa, số điện thoại, địa chỉ chi tiết).
       - Lịch trình, Nhóm trực tuyến, Biểu đồ, Sơ đồ tư duy, Lập trình, AI & An toàn số: "travel_itinerary" (lịch trình du lịch), "online_team_meeting" (tổ chức nhóm trực tuyến), "team_chat_message" (giao tiếp/thảo luận nhóm lịch sự), "shared_task_board" (bảng phân công nhiệm vụ nhóm), "data_chart_report" (báo cáo số liệu bằng biểu đồ cột), "pie_chart_data" (biểu đồ tròn/tỉ lệ), "mind_map_diagram" (sơ đồ tư duy), "motion_code_block" (lập trình nhân vật ScratchJr / khối lệnh), "digital_footprint" (dấu chân kỹ thuật số), "ai_image_generator" (sáng tạo hình ảnh với AI), "search_engine", "cloud_storage", "digital_citizenship", "strong_password", "shield_antivirus", "phishing_warning", "ergonomic_posture".
     * Môn Tin học: "cpu_tower", "monitor", "mouse", "keyboard", "speaker", "printer", "headphones", "usb_drive", "hard_drive", "power_cable", "mousepad", "laptop", "hardware_overview", "keyboard_typing_hands", "file_document_tree", "multimedia_video_audio", "network_wifi_router", "word_icon", "powerpoint_icon", "excel_icon", "paint_icon", "scratch_icon", "browser_icon", "windows_icon", "folder_icon", "software_overview".
     * Môn Công nghệ: "flower_pot", "plant_flower", "cactus_succulent", "bonsai_tree", "soil_substrate", "garden_trowel", "garden_fork", "watering_can", "pruning_shears", "garden_gloves", "seed_sprout", "sunlight_care", "fertilizer_bag", "desk_lamp", "electric_fan", "television_set", "radio_set", "refrigerator", "telephone_emergency", "traffic_sign_stop", "paper_pinwheel", "wrench_screwdriver", "solar_wind_model".
     * Môn Trí tuệ nhân tạo: "ai_robot", "neural_brain", "face_recognition", "voice_assistant", "smart_home_iot", "self_driving_car", "chatbot_prompt", "ai_image_generator", "machine_learning_data", "smart_translator".`;

      const promptText = `Thông tin bài học cần tạo bộ câu hỏi trắc nghiệm chuẩn xác 100%:
- Tên bài học yêu cầu: "${lessonTitle}"${
        resolvedLessonTitleFromToc
          ? `\n- Tên bài học chính xác tra cứu từ Mục lục sách giáo khoa PDF: "${resolvedLessonTitleFromToc}"`
          : ''
      }
- Môn học: ${subject}
- Khối/Lớp: Khối ${detectedGrade} ${className ? `(Lớp ${className})` : ''}
${content ? `- Ghi chú bổ sung: ${content}` : ''}
${
  extractedPdfText
    ? `\n=== NỘI DUNG VĂN BẢN TRÍCH XUẤT TỪ SÁCH GIÁO KHOA PDF ===\n${extractedPdfText}\n========================================================\n`
    : ''
}
${exclusionBlock}
Hãy đọc kỹ toàn bộ các trang hình ảnh và văn bản của bài học "${
        resolvedLessonTitleFromToc || lessonTitle
      }" trong tài liệu đính kèm và xuất JSON gồm:
1. "lessonTitle": Tên đầy đủ, chính xác của bài học viết IN HOA${
        resolvedLessonTitleFromToc ? ` (Bắt buộc là "${resolvedLessonTitleFromToc}")` : ''
      }.
2. "questions": Đúng ${questionCount} câu hỏi trắc nghiệm KHÁC NHAU HOÀN TOÀN (không trùng lặp nội dung), bám sát 100% kiến thức trọng tâm của bài học "${
        resolvedLessonTitleFromToc || lessonTitle
      }":
   - TUYỆT ĐỐI KHÔNG có câu hỏi đánh đố hoặc hỏi vị trí bố cục văn bản (không hỏi gạch đầu hàng thứ mấy, mục số mấy, dòng thứ mấy...).
   - ƯU TIÊN TỐI ĐA các câu hỏi có hình ảnh minh họa trực quan đi kèm ("visualDisplayMode": "question_image" hoặc "options_image") và đảm bảo nguyên tắc loại trừ lẫn nhau tuyệt đối: Câu hỏi đã có hình ảnh thì đáp án không có hình ảnh ("optionVisuals": []) và ngược lại đáp án đã có hình ảnh thì câu hỏi không có hình ảnh ("visualKey": "", "visualData": "").
   - Có đúng ${targetAdvancedCount} câu hỏi nâng cao ("isAdvanced": true, "difficulty": "nang_cao"), và trong "options" TUYỆT ĐỐI KHÔNG ghi kèm chữ cái "A.", "B.", "C.", "D." ở đầu đáp án.`;

      const responseSchema = {
        type: Type.OBJECT,
        properties: {
          lessonTitle: { type: Type.STRING },
          subject: { type: Type.STRING },
          grade: { type: Type.NUMBER },
          questions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                question: { type: Type.STRING },
                options: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                difficulty: { type: Type.STRING },
                isAdvanced: { type: Type.BOOLEAN },
                visualDisplayMode: { type: Type.STRING },
                visualKey: { type: Type.STRING },
                optionVisuals: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                correctIndex: { type: Type.INTEGER },
                explanation: { type: Type.STRING },
                visualType: { type: Type.STRING },
                visualData: { type: Type.STRING },
                points: { type: Type.INTEGER },
              },
              required: [
                'id',
                'question',
                'options',
                'difficulty',
                'isAdvanced',
                'visualDisplayMode',
                'optionVisuals',
                'correctIndex',
                'explanation',
                'visualType',
                'visualData',
              ],
            },
          },
        },
        required: ['lessonTitle', 'questions'],
      };

      const parts: any[] = [];
      if (Array.isArray(pdfPageImages) && pdfPageImages.length > 0) {
        for (const pageImg of pdfPageImages) {
          if (pageImg && pageImg.data) {
            parts.push({
              text: `Trang sách giáo khoa PDF (Trang số ${pageImg.pageNumber}):`,
            });
            parts.push({
              inlineData: {
                mimeType: pageImg.mimeType || 'image/jpeg',
                data: pageImg.data,
              },
            });
          }
        }
      } else if (pdfBase64 && pdfBase64.length <= 18_500_000) {
        parts.push({
          inlineData: {
            mimeType: 'application/pdf',
            data: pdfBase64,
          },
        });
      }
      parts.push({ text: promptText });

      let parsedData: any = null;
      let lastErr: any = null;
      let quotaErr: any = null;

      for (const modelName of STABLE_GEMINI_MODELS) {
        try {
          const response = await ai.models.generateContent({
            model: modelName,
            contents: parts.length === 1 ? promptText : { parts },
            config: {
              systemInstruction,
              responseMimeType: 'application/json',
              responseSchema,
            },
          });

          const responseText = response.text || '{}';
          const candidate = JSON.parse(responseText);
          if (candidate && Array.isArray(candidate.questions) && candidate.questions.length > 0) {
            candidate.lessonTitle = String(
              resolvedLessonTitleFromToc || candidate.lessonTitle || lessonTitle || ''
            )
              .trim()
              .toUpperCase();
            candidate.questions = sanitizeQuestionsArrayServer(candidate.questions);
            parsedData = candidate;
            break;
          }
        } catch (err) {
          lastErr = err;
          const check = analyzeServerGeminiError(err, activeKeySourceLabel);
          if (check.isQuotaError) quotaErr = err;
          if (check.isAuthError) throw err;
          console.warn(`Server Gemini model ${modelName} failed:`, err);
        }
      }

      if (!parsedData) {
        throw quotaErr || lastErr || new Error('Gemini model gemini-3-flash-preview failed');
      }

      return res.json({
        success: true,
        data: parsedData,
      });
    } catch (error: any) {
      console.error('Gemini API extraction error:', error);
      const analysis = analyzeServerGeminiError(error, activeKeySourceLabel);
      res.status(200).json({
        success: false,
        isQuotaError: analysis.isQuotaError,
        isRateLimit: analysis.isRateLimit,
        isHardQuotaExhausted: analysis.isHardQuotaExhausted,
        retryAfterSeconds: analysis.retryAfterSeconds,
        isAuthError: analysis.isAuthError,
        error: analysis.message,
        message: analysis.message,
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
