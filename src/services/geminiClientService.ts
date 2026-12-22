import { Question, LessonSummaryData } from '../types';
import {
  resolveVisualDisplayMode,
  getUniformOptionVisuals,
  detectSemanticTopicKey,
} from '../components/ClassroomGame/QuestionVisualIllustration';
import {
  preparePdfLessonForGemini,
  extractTeacherQuizFromPdf,
  fetchGeminiApiWithRateLimitRetry,
  PdfPageImagePart,
} from './pdfProcessorService';

export function isSafeRasterImageDataUrl(url?: string | null): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  return (
    trimmed.length <= 2_500_000 &&
    /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)
  );
}

const GEMINI_API_KEY_STORAGE_KEY = 'FOREST_CLIMB_GEMINI_API_KEY_V1';
const LEGACY_API_KEY_STORAGE_KEYS = [
  'FOREST_CLIMB_GEMINI_API_KEY_V1',
  'forest_climb_gemini_api_key',
  'gemini_api_key',
  'GEMINI_API_KEY',
];

/**
 * Model Gemini duy nhất theo yêu cầu cho mọi chức năng của ứng dụng:
 * gemini-3-flash-preview (Tuyệt đối không sử dụng gemini-2.5)
 */
export const STABLE_GEMINI_MODELS = ['gemini-3-flash-preview'];

export function getStoredGeminiApiKey(): string {
  try {
    for (const k of LEGACY_API_KEY_STORAGE_KEYS) {
      const val = (localStorage.getItem(k) || '').replace(/\s+/g, '').trim();
      if (val) return val;
    }
    return '';
  } catch {
    return '';
  }
}

export function getStoredApiKey(): string {
  return getStoredGeminiApiKey();
}

export function saveGeminiApiKey(apiKey: string): void {
  try {
    const clean = String(apiKey || '').replace(/\s+/g, '').trim();
    if (clean) {
      // Xóa sạch mọi khóa cũ ở các slot legacy để không bao giờ bị đọc nhầm khóa cũ đã hết hạn mức
      for (const k of LEGACY_API_KEY_STORAGE_KEYS) {
        localStorage.removeItem(k);
      }
      localStorage.setItem(GEMINI_API_KEY_STORAGE_KEY, clean);
      localStorage.setItem('gemini_api_key', clean);
      fetch('/api/storage/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entries: {
            [GEMINI_API_KEY_STORAGE_KEY]: clean,
            gemini_api_key: clean,
          },
          deletedKeys: ['forest_climb_gemini_api_key', 'GEMINI_API_KEY'],
          forceOverwriteKeys: LEGACY_API_KEY_STORAGE_KEYS,
        }),
      }).catch(() => {});
    } else {
      for (const k of LEGACY_API_KEY_STORAGE_KEYS) {
        localStorage.removeItem(k);
      }
      fetch('/api/storage/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deletedKeys: LEGACY_API_KEY_STORAGE_KEYS,
          forceOverwriteKeys: LEGACY_API_KEY_STORAGE_KEYS,
        }),
      }).catch(() => {});
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('gemini-api-key-updated', { detail: { hasKey: Boolean(clean) } })
      );
    }
  } catch (e) {
    console.error('Failed to save API Key to localStorage:', e);
  }
}

export function saveStoredApiKey(apiKey: string): void {
  saveGeminiApiKey(apiKey);
}

export function hasConfiguredGeminiApiKey(): boolean {
  return Boolean(getStoredGeminiApiKey());
}

/**
 * Kiểm tra xem lỗi trả về từ Gemini API có phải là lỗi hết hạn mức (QUOTA / 429 / RESOURCE_EXHAUSTED)
 * hoặc lỗi khóa API không hợp lệ hay không, đồng thời bảo toàn nguyên thông điệp chẩn đoán chi tiết từ máy chủ
 * (phân biệt rõ giới hạn tốc độ RPM/TPM, hết hạn mức ngày RPD, hay dự án bị Limit: 0).
 */
export function analyzeGeminiError(errOrMsg: any): {
  isQuotaError: boolean;
  isAuthError: boolean;
  formattedMessage: string;
} {
  const raw =
    typeof errOrMsg === 'string'
      ? errOrMsg
      : errOrMsg?.message || errOrMsg?.error || JSON.stringify(errOrMsg || '');
  const rawStr = String(raw || '').trim();
  const lower = rawStr.toLowerCase();

  const alreadyHasDetailedDiagnostic =
    rawStr.startsWith('⚠️') || rawStr.startsWith('⏳') || rawStr.startsWith('🔑');

  const isQuotaError =
    lower.includes('429') ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('exceeded your current quota') ||
    lower.includes('billing') ||
    lower.includes('hạn mức') ||
    lower.includes('giới hạn tốc độ');

  if (isQuotaError) {
    return {
      isQuotaError: true,
      isAuthError: false,
      formattedMessage: alreadyHasDetailedDiagnostic
        ? rawStr
        : '⚠️ LỖI HẾT HẠN MỨC (QUOTA) GEMINI API KEY: Khóa API Gemini hiện tại đã gặp giới hạn hạn mức (Quota Exhausted / 429). Vui lòng đợi vài giây rồi thử lại hoặc thay đổi sang API KEY GEMINI mới trong mục "Cài Đặt API Key"!',
    };
  }

  const isAuthError =
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('unauthenticated') ||
    lower.includes('permission_denied') ||
    lower.includes('chưa cấu hình gemini_api_key') ||
    lower.includes('chưa được cấu hình');

  if (isAuthError) {
    return {
      isQuotaError: false,
      isAuthError: true,
      formattedMessage: alreadyHasDetailedDiagnostic
        ? rawStr
        : '🔑 LỖI KHÓA GEMINI API KEY: Khóa API chưa được cấu hình hoặc không hợp lệ. Vui lòng bấm "Cài Đặt API Key" để nhập hoặc thay đổi API KEY GEMINI mới!',
    };
  }

  return {
    isQuotaError: false,
    isAuthError: false,
    formattedMessage:
      rawStr ||
      'Không thể tạo bộ câu hỏi từ Gemini AI. Vui lòng kiểm tra kết nối hoặc thay đổi API KEY GEMINI trong mục Cài đặt.',
  };
}

export async function testGeminiApiKey(
  apiKey: string
): Promise<{ success: boolean; message: string }> {
  const cleanKey = String(apiKey || '').replace(/\s+/g, '').trim();
  if (!cleanKey) {
    return { success: false, message: 'Khóa API đang để trống!' };
  }
  try {
    const response = await fetch('/api/gemini/extract-quiz', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-gemini-api-key': cleanKey,
      },
      body: JSON.stringify({
        action: 'test-key',
        apiKey: cleanKey,
      }),
    });

    const data = await response.json().catch(() => null);
    if (data?.success) {
      return {
        success: true,
        message:
          data.message ||
          'Kết nối thành công với Model gemini-3-flash-preview! Khóa API hoạt động tốt.',
      };
    }

    const analysis = analyzeGeminiError(data?.message || data?.error || `HTTP ${response.status}`);
    return {
      success: false,
      message: analysis.formattedMessage,
    };
  } catch (err: any) {
    const analysis = analyzeGeminiError(err);
    return {
      success: false,
      message: analysis.formattedMessage,
    };
  }
}

/**
 * Khôi phục tự động các cụm từ tiếng Việt bị mất ký tự đầu do cắt nhầm tiền tố hoặc lỗi OCR
 * (Ví dụ: "àn hình" -> "màn hình", "Àn hình" -> "Màn hình", "àn phím" -> "bàn phím", "ềm" -> "phần mềm")
 */
export function repairTruncatedVietnameseText(rawText: string): string {
  if (!rawText) return '';
  let text = String(rawText).normalize('NFC').trim();
  if (!text) return '';

  text = text
    .replace(/(^|[\s,.:;("“'\[])Àn\s+hình\b/g, '$1Màn hình')
    .replace(/(^|[\s,.:;("“'\[])àn\s+hình\b/g, '$1màn hình')
    .replace(/(^|[\s,.:;("“'\[])Àn\s+phím\b/g, '$1Bàn phím')
    .replace(/(^|[\s,.:;("“'\[])àn\s+phím\b/g, '$1bàn phím')
    .replace(/(^|[\s,.:;("“'\[])Áy\s+tính\b/g, '$1Máy tính')
    .replace(/(^|[\s,.:;("“'\[])áy\s+tính\b/g, '$1máy tính')
    .replace(/(^|[\s,.:;("“'\[])Áy\s+in\b/g, '$1Máy in')
    .replace(/(^|[\s,.:;("“'\[])áy\s+in\b/g, '$1máy in')
    .replace(/(^|[\s,.:;("“'\[])Huột\s+máy\s+tính\b/g, '$1Chuột máy tính')
    .replace(/(^|[\s,.:;("“'\[])huột\s+máy\s+tính\b/g, '$1chuột máy tính')
    .replace(/(^|[\s,.:;("“'\[])Ấn\s+phím\b/g, '$1Nhấn phím')
    .replace(/(^|[\s,.:;("“'\[])Ản\s+đồ\b/g, '$1Bản đồ')
    .replace(/(^|[\s,.:;("“'\[])ản\s+đồ\b/g, '$1bản đồ')
    .replace(/(^|[\s,.:;("“'\[])Iểu\s+đồ\b/g, '$1Biểu đồ')
    .replace(/(^|[\s,.:;("“'\[])iểu\s+đồ\b/g, '$1biểu đồ')
    .replace(/(^|[\s,.:;("“'\[])Iểu\s+tượng\b/g, '$1Biểu tượng')
    .replace(/(^|[\s,.:;("“'\[])iểu\s+tượng\b/g, '$1biểu tượng')
    .replace(/(^|[\s,.:;("“'\[])Ịa\s+điểm\b/g, '$1Địa điểm')
    .replace(/(^|[\s,.:;("“'\[])ịa\s+điểm\b/g, '$1địa điểm')
    .replace(/(^|[\s,.:;("“'\[])Ịa\s+chỉ\b/g, '$1Địa chỉ')
    .replace(/(^|[\s,.:;("“'\[])ịa\s+chỉ\b/g, '$1địa chỉ')
    .replace(/(^|[\s,.:;("“'\[])Ữ\s+liệu\b/g, '$1Dữ liệu')
    .replace(/(^|[\s,.:;("“'\[])ữ\s+liệu\b/g, '$1dữ liệu')
    .replace(/(^|[\s,.:;("“'\[])Ấu\s+chân\s+số\b/g, '$1Dấu chân số')
    .replace(/(^|[\s,.:;("“'\[])ấu\s+chân\s+số\b/g, '$1dấu chân số')
    .replace(/^Ềm\s+/g, 'Phần mềm ')
    .replace(/^ềm\s+/g, 'phần mềm ')
    .replace(/^Ức\s+năng\b/g, 'Chức năng')
    .replace(/^ức\s+năng\b/g, 'chức năng');

  return text.trim();
}

/**
 * Loại bỏ triệt để tiền tố nhãn đáp án bị lặp lại (VD: "A. Bàn phím" -> "Bàn phím", "B: Màn hình" -> "Màn hình", "(C) Chuột" -> "Chuột", "Đáp án D. Loa" -> "Loa")
 * Đảm bảo trên nút đáp án đã có huy hiệu A, B, C, D thì bên trong văn bản TUYỆT ĐỐI KHÔNG còn chữ A., B., C., D. lặp lại nữa
 * và TUYỆT ĐỐI KHÔNG bao giờ cắt mất ký tự đầu của từ (bắt buộc phải có dấu chấm/hai chấm/ngoặc sau chữ A-D)!
 */
export function stripOptionPrefix(rawOption: string): string {
  let text = String(rawOption || '').normalize('NFC').trim();
  for (let i = 0; i < 3; i++) {
    const next = text
      .replace(/^(?:đáp\s*án|phương\s*án|lựa\s*chọn)\s+[A-Da-d]\s*(?:[.:)\/]|[-–—])\s*/i, '')
      .replace(/^(?:đáp\s*án|phương\s*án|lựa\s*chọn)\s+[({\[][A-Da-d][)\]}]\s*[.:;\-–—]?\s*/i, '')
      .replace(/^\([A-Da-d]\)\s*[.:;\-–—]?\s*/, '')
      .replace(/^\[[A-Da-d]\]\s*[.:;\-–—]?\s*/, '')
      .replace(/^[A-Da-d]\s*[.:)\/]\s*/, '')
      .replace(/^[A-Da-d]\s+[-–—]\s+/, '')
      .trim();
    if (next === text) break;
    text = next;
  }
  const cleaned = text || String(rawOption || '').normalize('NFC').trim();
  return repairTruncatedVietnameseText(cleaned);
}

/**
 * Chuẩn hóa chuỗi câu hỏi để phát hiện trùng lặp nội dung tuyệt đối
 */
export function normalizeQuestionFingerprint(text: string): string {
  return String(text || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/^câu\s*(?:hỏi)?\s*\d+\s*[:.)-]?\s*/i, '')
    .replace(/^\[(?:vận dụng\s*)?nâng cao\]\s*/i, '')
    .replace(/[.,?!;:"'()[\]{}“”‘’\-–—]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripDecorativeEmojis(text: string): string {
  return String(text || '')
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Loại bỏ các cụm từ đánh đố dựa trên vị trí trình bày/bố cục hình thức của sách giáo khoa
 * (ví dụ: hỏi gạch đầu hàng thứ mấy, mục số mấy, dòng thứ mấy, đoạn thứ mấy...)
 * và chuyển hóa thành câu hỏi kiến thức trực diện, độc lập, dễ hiểu.
 * ĐẢM BẢO TUYỆT ĐỐI KHÔNG BAO GIỜ CẮT MẤT KÝ TỰ ĐẦU CỦA TỪ (ví dụ: "màn hình" không bao giờ bị thành "àn hình").
 */
export function sanitizePedagogicalQuestionStem(
  rawQuestion: string,
  options: string[],
  correctIndex: number,
  explanation: string
): string {
  let q = String(rawQuestion || '')
    .normalize('NFC')
    .replace(/^câu\s*(?:hỏi)?\s*\d+\s*[:.)-]?\s*/i, '')
    .replace(/^\[(?:vận dụng\s*)?nâng cao\]\s*/i, '')
    .trim();
  if (!q) return '';

  // 1. Chỉ loại bỏ các cụm tham chiếu vị trí/bố cục hình thức rõ ràng có dấu phẩy/hai chấm ngăn cách ở đầu câu
  q = q
    .replace(
      /^(?:theo|dựa\s+vào|căn\s+cứ\s+vào|ở|trong|tại)\s+(?:gạch\s+đầu\s+(?:hàng|dòng)|dấu\s+gạch\s+ngang|chấm\s+tròn|ý\s+thứ|dòng\s+thứ|đoạn\s+thứ|khổ\s+thứ|mục\s+số|nội\s+dung\s+số|phần\s+số|bảng\s+số|hộp\s+thông\s+tin\s+số)\s*(?:\d+\b|một\b|hai\b|ba\b|bốn\b|năm\b|sáu\b|nhất\b|nhì\b|tư\b|đầu\s+tiên\b|cuối\s+cùng\b)(?:\s+(?:của|trong|thuộc)\s+(?:nội\s+dung|mục|phần|bài\s+học|hoạt\s+động|trang)\s*(?:số|thứ)?\s*(?:\d+\b|một\b|hai\b|ba\b|bốn\b|năm\b)?)?\s*[,.:;-]+\s*/i,
      ''
    )
    .replace(
      /^(?:theo|trong|ở)\s+(?:nội\s+dung|mục|phần|hoạt\s+động)\s+(?:số|thứ)\s+(?:\d+\b|một\b|hai\b|ba\b|bốn\b|năm\b)(?:\s*,\s*(?:gạch\s+đầu\s+(?:hàng|dòng)|ý|dòng|đoạn)\s+(?:số|thứ)\s+(?:\d+\b|một\b|hai\b|ba\b|bốn\b|năm\b|nhất\b|nhì\b|tư\b))?\s*[,.:;-]+\s*/i,
      ''
    )
    .trim();

  // 2. Nếu bản thân câu hỏi hỏi đánh đố vị trí bố cục (hỏi gạch đầu hàng/mục/dòng thứ mấy nói về vấn đề gì)
  const isLayoutMemorizationQuestion =
    /(?:gạch\s*đầu\s*(?:hàng|dòng)|dấu\s*gạch\s*ngang|chấm\s*tròn|ý\s*thứ|dòng\s*thứ|đoạn\s*thứ|mục\s*số|nội\s*dung\s*(?:số|thứ))\s*(?:thứ\s*)?(?:\d+|một|hai|ba|bốn|năm|sáu|nhất|nhì|tư|đầu\s*tiên|cuối\s*cùng)\b.*(?:nói\s*về|đề\s*cập|trình\s*bày|cho\s*biết|nêu|nhắc\s*đến|hướng\s*dẫn|là\s*gì|vấn\s*đề\s*gì|nội\s*dung\s*gì)/i.test(
      q
    );

  if (isLayoutMemorizationQuestion) {
    const cleanExp = String(explanation || '')
      .replace(
        /^(?:theo|ở|trong)\s+(?:gạch\s+đầu\s+(?:hàng|dòng)|mục|nội\s+dung|phần)[^,.:;]*[,.:;-]\s*/i,
        ''
      )
      .trim();
    if (cleanExp && cleanExp.length > 20) {
      q = 'Trong bài học, phát biểu nào dưới đây nêu đúng kiến thức và cách thực hiện chính xác nhất?';
    } else if (Array.isArray(options) && options[correctIndex]) {
      q = 'Phương án nào dưới đây thể hiện đúng nhất nội dung kiến thức trọng tâm trong bài học?';
    }
  }

  q = repairTruncatedVietnameseText(q);

  if (q.length > 0) {
    q = q.charAt(0).toUpperCase() + q.slice(1);
  }
  return q;
}

/**
 * Chuẩn hóa danh sách câu hỏi từ AI:
 * 1. Loại bỏ triệt để các câu hỏi có nội dung trùng lặp (cả trùng trực tiếp và trùng với bộ câu hỏi cũ nếu có).
 * 2. Loại bỏ các câu hỏi đánh đố vị trí bố cục văn bản (gạch đầu hàng thứ mấy, mục số mấy...).
 * 3. Đảm bảo có từ 1 đến 3 câu hỏi nâng cao (isAdvanced: true, difficulty: 'nang_cao') mang tính chiều sâu.
 * 4. Ưu tiên tối đa hình ảnh minh họa trực quan và đảm bảo nguyên tắc loại trừ lẫn nhau tuyệt đối (1 trong 2):
 *    - 'question_image': Hình ảnh ở câu hỏi -> 4 đáp án A, B, C, D là văn bản thuần túy (không có hình).
 *    - 'options_image': Hình ảnh ở 4 đáp án -> Câu hỏi là văn bản thuần túy (không có hình).
 * 5. Loại bỏ tiền tố A., B., C., D. thừa trong nội dung 4 đáp án.
 */
export function normalizeQuestionVisuals(
  questions: Question[],
  excludeQuestionTexts: string[] = []
): Question[] {
  if (!Array.isArray(questions) || questions.length === 0) return [];

  // Bước 1: Lọc bỏ trùng lặp cho câu hỏi AI tạo; TUYỆT ĐỐI BẢO TOÀN 100% câu hỏi nhập từ file PDF của giáo viên
  // (kể cả khi nhiều câu hỏi hình ảnh dùng chung câu dẫn như "Quan sát hình ảnh và chọn đáp án đúng")
  const seenFingerprints = new Set<string>(
    excludeQuestionTexts.map((t) => normalizeQuestionFingerprint(t)).filter(Boolean)
  );
  const seenCorrectAnswerPairs = new Set<string>();
  const uniqueQuestions: Question[] = [];

  for (const q of questions) {
    const isPdfItem =
      q.sourceType === 'pdf_import' ||
      isSafeRasterImageDataUrl(q.questionImageUrl) ||
      Boolean(q.optionImageUrls?.some((u) => isSafeRasterImageDataUrl(u)));

    if (isPdfItem) {
      // TUYỆT ĐỐI BẢO TOÀN 100% TẤT CẢ CÂU HỎI TỪ FILE PDF CỦA GIÁO VIÊN:
      // Không bao giờ gộp hay xóa bỏ câu hỏi kể cả khi 2 câu hỏi ở 2 số thứ tự khác nhau có đề bài/đáp án giống nhau!
      const hasAnyText = Boolean(String(q.question || '').trim());
      const hasAnyVisual =
        isSafeRasterImageDataUrl(q.questionImageUrl) ||
        Boolean(q.optionImageUrls?.some((u) => isSafeRasterImageDataUrl(u)));
      if (!hasAnyText && !hasAnyVisual) continue;

      uniqueQuestions.push(q);
      continue;
    }

    const fp = normalizeQuestionFingerprint(q.question);
    if (!fp) continue;
    if (seenFingerprints.has(fp)) continue;

    // Kiểm tra thêm tổ hợp (ý chính câu hỏi + nội dung đáp án đúng) để tránh câu hỏi diễn đạt lại trùng ý
    const correctOptText = Array.isArray(q.options)
      ? normalizeQuestionFingerprint(stripOptionPrefix(q.options[q.correctIndex ?? 0] || ''))
      : '';
    const stemWords = fp.split(' ').slice(0, 10).join(' ');
    const comboKey = `${stemWords}__${correctOptText}`;
    if (correctOptText && seenCorrectAnswerPairs.has(comboKey)) {
      continue;
    }

    seenFingerprints.add(fp);
    if (correctOptText) {
      seenCorrectAnswerPairs.add(comboKey);
    }
    uniqueQuestions.push(q);
  }

  const sourceList = uniqueQuestions.length > 0 ? uniqueQuestions : [];
  if (sourceList.length === 0) return [];

  // Bước 2: Chuẩn hóa từng câu hỏi và kiểm tra quy tắc hình ảnh + xóa tiền tố A., B., C., D.
  const allArePdfImported = sourceList.every(
    (q) =>
      q.sourceType === 'pdf_import' ||
      isSafeRasterImageDataUrl(q.questionImageUrl) ||
      Boolean(q.optionImageUrls?.some((u) => isSafeRasterImageDataUrl(u)))
  );

  const normalized = sourceList.map((q, idx) => {
    const safeQuestionImageUrl = isSafeRasterImageDataUrl(q.questionImageUrl)
      ? q.questionImageUrl.trim()
      : undefined;
    const safeOptionImageUrls: (string | null)[] | undefined = Array.isArray(q.optionImageUrls)
      ? [0, 1, 2, 3].map((optIdx) => {
          const candidate = q.optionImageUrls?.[optIdx];
          return isSafeRasterImageDataUrl(candidate) ? candidate.trim() : null;
        })
      : undefined;
    const hasRealOptionImages = Boolean(safeOptionImageUrls?.some(Boolean));
    const isPdfImportedQuestion =
      q.sourceType === 'pdf_import' || Boolean(safeQuestionImageUrl) || hasRealOptionImages;

    const cleanOptions =
      Array.isArray(q.options) && q.options.length === 4
        ? q.options.map((o, optIdx) => {
            const rawStr = String(o ?? '').trim();
            if (!rawStr && safeOptionImageUrls?.[optIdx]) {
              return '';
            }
            return stripOptionPrefix(rawStr);
          })
        : ['Phương án 1', 'Phương án 2', 'Phương án 3', 'Phương án 4'];

    const rawQText = String(q.question || `Câu hỏi ${idx + 1}`).normalize('NFC').trim();
    const isAdvFromText = /\[(?:vận dụng\s*)?nâng cao\]/i.test(rawQText);
    const validCorrectIndex =
      typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex <= 3
        ? q.correctIndex
        : 0;
    const cleanExplanation = String(
      q.explanation || 'Chúc mừng em đã trả lời chính xác kiến thức trọng tâm của bài học!'
    )
      .normalize('NFC')
      .trim();

    const isAdvanced = Boolean(
      q.isAdvanced || q.difficulty === 'nang_cao' || isAdvFromText
    );

    // Nếu câu hỏi nhập trực tiếp từ file PDF bộ câu hỏi của giáo viên -> BẢO TOÀN 100% VĂN BẢN & HÌNH ẢNH THỰC TẾ (kể cả khi có hình ở cả câu hỏi lẫn đáp án)
    if (isPdfImportedQuestion) {
      const preservedQText = repairTruncatedVietnameseText(
        rawQText
          .replace(/^câu\s*(?:hỏi)?\s*\d+\s*[:.)\-]\s*/i, '')
          .replace(/^\[(?:vận dụng\s*)?nâng cao\]\s*/i, '')
          .trim()
      );
      const exactMode =
        safeQuestionImageUrl && hasRealOptionImages
          ? ('both_images' as const)
          : safeQuestionImageUrl
          ? ('question_image' as const)
          : hasRealOptionImages
          ? ('options_image' as const)
          : ('text_only' as const);

      return {
        ...q,
        id: q.id || `pdf-q-${Date.now()}-${idx + 1}`,
        sourceType: 'pdf_import' as const,
        question: preservedQText || rawQText,
        options: cleanOptions,
        correctIndex: validCorrectIndex,
        explanation: cleanExplanation,
        difficulty: isAdvanced ? ('nang_cao' as const) : ('co_ban' as const),
        isAdvanced,
        points: isAdvanced ? 15 : q.points || 10,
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

    const cleanQuestionText = sanitizePedagogicalQuestionStem(
      rawQText,
      cleanOptions,
      validCorrectIndex,
      cleanExplanation
    );

    // Tự động suy luận mã hình ảnh trực quan (visualKey) nếu câu hỏi chưa gắn visualKey nhưng nội dung khớp chủ đề
    const detectedTopicKey =
      detectSemanticTopicKey(cleanQuestionText, q.visualKey) ||
      detectSemanticTopicKey(cleanOptions[validCorrectIndex] || '', q.visualKey) ||
      detectSemanticTopicKey(cleanExplanation, q.visualKey);

    const draft: Question = {
      ...q,
      id: q.id || `q-${Date.now()}-${idx + 1}`,
      question: cleanQuestionText || rawQText,
      options: cleanOptions,
      correctIndex: validCorrectIndex,
      explanation: cleanExplanation,
      difficulty: isAdvanced ? 'nang_cao' : 'co_ban',
      isAdvanced,
      points: isAdvanced ? 15 : q.points || 10,
      visualKey: q.visualKey || detectedTopicKey || undefined,
    };

    const resolvedMode = resolveVisualDisplayMode(draft);

    if (resolvedMode === 'question_image') {
      // Câu hỏi đã thể hiện hình ảnh -> 4 Đáp án TUYỆT ĐỐI KHÔNG thể hiện hình ảnh hay emoji
      const textOnlyOptions = cleanOptions.map(
        (opt) => stripDecorativeEmojis(opt) || opt
      );
      return {
        ...draft,
        options: textOnlyOptions,
        visualDisplayMode: 'question_image' as const,
        visualKey: draft.visualKey || detectedTopicKey || '',
        optionVisuals: [],
        optionSvgs: [],
      };
    }

    if (resolvedMode === 'options_image') {
      // 4 Đáp án đã thể hiện hình ảnh -> Câu hỏi TUYỆT ĐỐI KHÔNG thể hiện hình ảnh hay emoji
      const uniformVisuals = getUniformOptionVisuals(draft) || cleanOptions;
      const textOnlyQuestion =
        stripDecorativeEmojis(draft.question) || draft.question;
      return {
        ...draft,
        question: textOnlyQuestion,
        visualDisplayMode: 'options_image' as const,
        visualData: '',
        visualKey: '',
        questionSvg: '',
        optionVisuals: uniformVisuals,
      };
    }

    return {
      ...draft,
      visualDisplayMode: 'text_only' as const,
      visualType: 'none' as const,
      visualData: '',
      visualKey: '',
      questionSvg: '',
      optionVisuals: [],
      optionSvgs: [],
    };
  });

  // Bước 3: Chỉ ép số lượng câu hỏi nâng cao cho bộ câu hỏi AI tạo; KHÔNG tự ý sửa đổi mức độ câu hỏi từ file PDF của giáo viên!
  const total = normalized.length;
  if (total > 0 && !allArePdfImported) {
    const minAdvanced = 1;
    const maxAdvanced = Math.min(3, total);
    const desiredAdvanced = total <= 5 ? 1 : total <= 10 ? 2 : Math.min(3, total);

    const currentAdvIndices = normalized
      .map((q, i) => (q.isAdvanced ? i : -1))
      .filter((i) => i !== -1);

    if (currentAdvIndices.length > maxAdvanced) {
      const keepSet = new Set(currentAdvIndices.slice(-maxAdvanced));
      normalized.forEach((q, idx) => {
        const keep = keepSet.has(idx);
        q.isAdvanced = keep;
        q.difficulty = keep ? 'nang_cao' : 'co_ban';
        q.points = keep ? 15 : 10;
      });
    } else if (currentAdvIndices.length < minAdvanced) {
      const needed = Math.min(desiredAdvanced, total);
      for (let k = 0; k < needed; k++) {
        const targetIdx = total - 1 - k;
        if (targetIdx >= 0) {
          normalized[targetIdx].isAdvanced = true;
          normalized[targetIdx].difficulty = 'nang_cao';
          normalized[targetIdx].points = 15;
        }
      }
    }
  }

  return normalized;
}

/**
 * Nhập bộ câu hỏi trắc nghiệm (kèm hình ảnh thực tế ở cả câu hỏi lẫn đáp án) trực tiếp từ file PDF do giáo viên tải lên.
 */
export async function importTeacherQuizFromPdf(params: {
  pdfBase64: string;
  lessonTitle: string;
  subject?: string;
  grade?: number;
  className?: string;
  onStatusUpdate?: (statusText: string) => void;
}): Promise<{
  success: boolean;
  questions?: Question[];
  resolvedLessonTitle?: string;
  totalPages?: number;
  extractedImageCount?: number;
  detectedQuestionCount?: number;
  isQuotaError?: boolean;
  isAuthError?: boolean;
  message?: string;
}> {
  const userKey = getStoredGeminiApiKey();

  try {
    const res = await extractTeacherQuizFromPdf({
      pdfBase64: params.pdfBase64,
      lessonTitle: params.lessonTitle,
      subject: params.subject || 'Tin học',
      grade: params.grade || 4,
      className: params.className || '',
      apiKey: userKey || undefined,
      onStatusUpdate: params.onStatusUpdate,
    });

    if (res.success && Array.isArray(res.questions) && res.questions.length > 0) {
      return {
        success: true,
        questions: normalizeQuestionVisuals(res.questions),
        resolvedLessonTitle: res.resolvedLessonTitle || params.lessonTitle.trim().toUpperCase(),
        totalPages: res.totalPages,
        extractedImageCount: res.extractedImageCount || 0,
        detectedQuestionCount: res.detectedQuestionCount,
      };
    }

    const analysis = analyzeGeminiError(res.message || 'Không thể trích xuất bộ câu hỏi từ PDF');
    return {
      success: false,
      isQuotaError: Boolean(res.isQuotaError || analysis.isQuotaError),
      isAuthError: Boolean(res.isAuthError || analysis.isAuthError),
      message:
        res.isQuotaError || res.isAuthError || analysis.isQuotaError || analysis.isAuthError
          ? analysis.formattedMessage
          : res.message || analysis.formattedMessage,
    };
  } catch (err: any) {
    const analysis = analyzeGeminiError(err);
    return {
      success: false,
      isQuotaError: analysis.isQuotaError,
      isAuthError: analysis.isAuthError,
      message: analysis.formattedMessage,
    };
  }
}

export async function extractQuizWithGemini(params: {
  lessonTitle: string;
  subject?: string;
  grade?: number;
  className?: string;
  questionCount: number;
  content?: string;
  pdfBase64?: string | null;
  excludeQuestions?: string[];
  onStatusUpdate?: (statusText: string) => void;
}): Promise<{
  success: boolean;
  questions?: Question[];
  resolvedLessonTitle?: string;
  isQuotaError?: boolean;
  isAuthError?: boolean;
  message?: string;
}> {
  const userKey = getStoredGeminiApiKey();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (userKey) {
    headers['x-gemini-api-key'] = userKey;
  }

  try {
    let pdfPageImages: PdfPageImagePart[] = [];
    let extractedPdfText = '';
    let resolvedLessonTitleFromToc: string | undefined = undefined;
    let inlineSmallPdfBase64: string | null = null;

    if (params.pdfBase64) {
      try {
        const prepared = await preparePdfLessonForGemini({
          pdfBase64: params.pdfBase64,
          lessonTitle: params.lessonTitle,
          subject: params.subject || 'Kỹ năng số',
          grade: params.grade || 4,
          apiKey: userKey || undefined,
          onStatusUpdate: params.onStatusUpdate,
        });
        pdfPageImages = prepared.pageImages;
        extractedPdfText = prepared.extractedText;
        resolvedLessonTitleFromToc = prepared.resolvedLessonTitle;
      } catch (pdfPrepErr: any) {
        const prepAnalysis = analyzeGeminiError(pdfPrepErr);
        if (prepAnalysis.isQuotaError || prepAnalysis.isAuthError) {
          return {
            success: false,
            isQuotaError: prepAnalysis.isQuotaError,
            isAuthError: prepAnalysis.isAuthError,
            message: prepAnalysis.formattedMessage,
          };
        }
        // Nếu file PDF nhỏ (<= 3.2MB base64) có thể gửi trực tiếp
        if (params.pdfBase64.length <= 3_200_000) {
          inlineSmallPdfBase64 = params.pdfBase64;
        } else {
          return {
            success: false,
            message:
              'Không thể đọc tệp PDF đã tải lên: ' +
              (pdfPrepErr?.message || 'Vui lòng kiểm tra lại tệp PDF sách giáo khoa.'),
          };
        }
      }
    }

    const effectiveLessonTitle =
      resolvedLessonTitleFromToc || params.lessonTitle;

    params.onStatusUpdate?.(
      `AI Gemini (gemini-3-flash-preview) đang biên soạn ${params.questionCount} câu hỏi chuyên sâu từ nội dung bài "${effectiveLessonTitle.toUpperCase()}"...`
    );

    const apiResult = await fetchGeminiApiWithRateLimitRetry({
      url: '/api/gemini/extract-quiz',
      headers,
      body: {
        lessonTitle: effectiveLessonTitle,
        originalUserLessonInput: params.lessonTitle,
        resolvedLessonTitleFromToc,
        subject: params.subject,
        grade: params.grade,
        className: params.className,
        questionCount: params.questionCount,
        content: params.content,
        extractedPdfText,
        pdfPageImages,
        pdfBase64: inlineSmallPdfBase64,
        excludeQuestions: params.excludeQuestions,
        apiKey: userKey || undefined,
      },
      maxRetries: 3,
      contextLabel: 'biên soạn bộ câu hỏi từ sách giáo khoa',
      onStatusUpdate: params.onStatusUpdate,
    });

    const result = apiResult.payload;
    if (!apiResult.ok && !result) {
      throw new Error(`HTTP ${apiResult.status}`);
    }

    if (result?.success && Array.isArray(result.data?.questions) && result.data.questions.length > 0) {
      const normalizedQuestions = normalizeQuestionVisuals(
        result.data.questions,
        params.excludeQuestions
      );
      const resolvedTitle = String(
        resolvedLessonTitleFromToc ||
          result.data.lessonTitle ||
          params.lessonTitle ||
          'BÀI HỌC'
      )
        .trim()
        .toUpperCase();

      return {
        success: true,
        questions: normalizedQuestions,
        resolvedLessonTitle: resolvedTitle,
      };
    }

    const errAnalysis = analyzeGeminiError(
      result?.message || result?.error || `HTTP ${apiResult.status}`
    );
    return {
      success: false,
      isQuotaError: Boolean(result?.isQuotaError || errAnalysis.isQuotaError),
      isAuthError: Boolean(result?.isAuthError || errAnalysis.isAuthError),
      message: errAnalysis.formattedMessage,
    };
  } catch (err: any) {
    console.error('Gemini API extraction failed:', err);
    const analysis = analyzeGeminiError(err);
    return {
      success: false,
      isQuotaError: analysis.isQuotaError,
      isAuthError: analysis.isAuthError,
      message: analysis.formattedMessage,
    };
  }
}

/**
 * Chức năng TÓM TẮT NỘI DUNG BÀI HỌC bằng trí tuệ nhân tạo Gemini (gemini-3-flash-preview):
 * Dựa vào toàn bộ thông tin người dùng cung cấp (Tên bài học + Nội dung sách giáo khoa PDF / văn bản),
 * trích xuất dữ liệu toàn bộ nội dung bài học và tóm tắt các nội dung trọng tâm mà KHÔNG ĐƯỢC BỎ SÓT BẤT KỲ NỘI DUNG NÀO.
 */
export async function summarizeLessonWithGemini(params: {
  lessonTitle: string;
  subject?: string;
  grade?: number;
  className?: string;
  content?: string;
  pdfBase64?: string | null;
  onStatusUpdate?: (statusText: string) => void;
}): Promise<{
  success: boolean;
  summary?: LessonSummaryData;
  isQuotaError?: boolean;
  isAuthError?: boolean;
  message?: string;
}> {
  const userKey = getStoredGeminiApiKey();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (userKey) {
    headers['x-gemini-api-key'] = userKey;
  }

  try {
    let pdfPageImages: PdfPageImagePart[] = [];
    let extractedPdfText = '';
    let resolvedLessonTitleFromToc: string | undefined = undefined;
    let inlineSmallPdfBase64: string | null = null;

    if (params.pdfBase64) {
      try {
        const prepared = await preparePdfLessonForGemini({
          pdfBase64: params.pdfBase64,
          lessonTitle: params.lessonTitle,
          subject: params.subject || 'Kỹ năng số',
          grade: params.grade || 4,
          apiKey: userKey || undefined,
          onStatusUpdate: params.onStatusUpdate,
        });
        pdfPageImages = prepared.pageImages;
        extractedPdfText = prepared.extractedText;
        resolvedLessonTitleFromToc = prepared.resolvedLessonTitle;
      } catch (pdfPrepErr: any) {
        const prepAnalysis = analyzeGeminiError(pdfPrepErr);
        if (prepAnalysis.isQuotaError || prepAnalysis.isAuthError) {
          return {
            success: false,
            isQuotaError: prepAnalysis.isQuotaError,
            isAuthError: prepAnalysis.isAuthError,
            message: prepAnalysis.formattedMessage,
          };
        }
        if (params.pdfBase64.length <= 3_200_000) {
          inlineSmallPdfBase64 = params.pdfBase64;
        } else {
          return {
            success: false,
            message:
              'Không thể đọc tệp PDF đã tải lên: ' +
              (pdfPrepErr?.message || 'Vui lòng kiểm tra lại tệp PDF sách giáo khoa.'),
          };
        }
      }
    }

    const effectiveLessonTitle =
      resolvedLessonTitleFromToc || params.lessonTitle;

    params.onStatusUpdate?.(
      `AI Gemini (gemini-3-flash-preview) đang tóm tắt bài "${effectiveLessonTitle.toUpperCase()}" ở mức độ Trung bình (đầy đủ 100% kiến thức trọng tâm, không bỏ sót kiến thức nào)...`
    );

    const apiResult = await fetchGeminiApiWithRateLimitRetry({
      url: '/api/gemini/extract-quiz',
      headers,
      body: {
        action: 'summarize-lesson',
        lessonTitle: effectiveLessonTitle,
        originalUserLessonInput: params.lessonTitle,
        resolvedLessonTitleFromToc,
        subject: params.subject,
        grade: params.grade,
        className: params.className,
        content: params.content,
        extractedPdfText,
        pdfPageImages,
        pdfBase64: inlineSmallPdfBase64,
        apiKey: userKey || undefined,
      },
      maxRetries: 3,
      contextLabel: 'tóm tắt trọng tâm bài học',
      onStatusUpdate: params.onStatusUpdate,
    });

    const result = apiResult.payload;
    if (!apiResult.ok && !result) {
      throw new Error(`HTTP ${apiResult.status}`);
    }

    if (result?.success && result.data) {
      const summaryData: LessonSummaryData = {
        lessonTitle: repairTruncatedVietnameseText(
          String(
            resolvedLessonTitleFromToc ||
              result.data.lessonTitle ||
              effectiveLessonTitle ||
              params.lessonTitle
          ).trim()
        ),
        subject: params.subject || 'Kỹ năng số',
        grade: params.grade || 4,
        overview: repairTruncatedVietnameseText(String(result.data.overview || '').trim()),
        sections: Array.isArray(result.data.sections)
          ? result.data.sections.map((sec: any, idx: number) => ({
              heading: repairTruncatedVietnameseText(
                String(sec?.heading || `Nội dung ${idx + 1}`).trim()
              ),
              points: Array.isArray(sec?.points)
                ? sec.points
                    .map((pt: any) => repairTruncatedVietnameseText(String(pt || '').trim()))
                    .filter(Boolean)
                : [],
            }))
          : [],
        keyTakeaway: repairTruncatedVietnameseText(String(result.data.keyTakeaway || '').trim()),
      };

      return {
        success: true,
        summary: summaryData,
      };
    }

    const errAnalysis = analyzeGeminiError(
      result?.message || result?.error || `HTTP ${apiResult.status}`
    );
    return {
      success: false,
      isQuotaError: Boolean(result?.isQuotaError || errAnalysis.isQuotaError),
      isAuthError: Boolean(result?.isAuthError || errAnalysis.isAuthError),
      message: errAnalysis.formattedMessage,
    };
  } catch (err: any) {
    console.error('Gemini lesson summary extraction failed:', err);
    const analysis = analyzeGeminiError(err);
    return {
      success: false,
      isQuotaError: analysis.isQuotaError,
      isAuthError: analysis.isAuthError,
      message: analysis.formattedMessage,
    };
  }
}

