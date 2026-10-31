import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI, Type } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Sử dụng duy nhất Model Gemini 3 Flash Preview (gemini-3-flash-preview) cho toàn bộ chức năng của ứng dụng
 * theo đúng yêu cầu (tuyệt đối không sử dụng model gemini 2.5).
 */
const STABLE_GEMINI_MODELS = ['gemini-3-flash-preview'];

/**
 * Loại bỏ triệt để nhãn A., B., C., D. bị lặp ở đầu nội dung đáp án
 * Ví dụ: "A. Bàn phím" -> "Bàn phím", "(B) Màn hình" -> "Màn hình", "Đáp án C: Chuột máy tính" -> "Chuột máy tính"
 */
function stripOptionPrefixServer(rawOption: string): string {
  let text = String(rawOption || '')
    .normalize('NFC')
    .trim();
  if (!text) return '';

  for (let i = 0; i < 3; i++) {
    const next = text
      .replace(
        /^(?:(?:đáp\s*án|phương\s*án|lựa\s*chọn|câu)\s*)?(?:[\(\[\{]?\s*[A-Da-d]\s*[\)\]\}]?\s*[\.\:\)\-\/–—]+|[\(\[\{][A-Da-d][\)\]\}]\s+)\s*/i,
        ''
      )
      .trim();
    if (next && next !== text) {
      text = next;
    } else {
      break;
    }
  }
  return text;
}

function sanitizeQuestionsArrayServer(questions: any[]): any[] {
  if (!Array.isArray(questions)) return [];
  return questions.map((q) => {
    if (!q || typeof q !== 'object') return q;
    const rawQ = String(q.question || '')
      .normalize('NFC')
      .replace(/^câu\s*(?:hỏi)?\s*\d+\s*[:.)-]?\s*/i, '')
      .trim();
    const cleanOptions = Array.isArray(q.options)
      ? q.options.map((opt: any) => stripOptionPrefixServer(String(opt || '')))
      : q.options;
    return {
      ...q,
      question: rawQ || q.question,
      options: cleanOptions,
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

function analyzeServerGeminiError(errOrMsg: any): {
  isQuotaError: boolean;
  isAuthError: boolean;
  message: string;
} {
  const raw =
    typeof errOrMsg === 'string'
      ? errOrMsg
      : errOrMsg?.message || errOrMsg?.error || JSON.stringify(errOrMsg || '');
  const lower = String(raw).toLowerCase();

  const isQuotaError =
    lower.includes('429') ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('exceeded your current quota') ||
    lower.includes('billing');

  if (isQuotaError) {
    return {
      isQuotaError: true,
      isAuthError: false,
      message:
        '⚠️ LỖI HẾT HẠN MỨC (QUOTA) GEMINI API KEY: Khóa API Gemini hiện tại đã hết hạn mức sử dụng (Quota Exhausted / 429). Vui lòng bấm "Cài Đặt API Key" để THAY ĐỔI API KEY GEMINI mới! (Hệ thống tuyệt đối không tự ý tạo câu hỏi ngẫu nhiên).',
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
      isAuthError: true,
      message:
        '🔑 LỖI KHÓA GEMINI API KEY: Khóa API không hợp lệ hoặc đã bị thu hồi. Vui lòng bấm "Cài Đặt API Key" để nhập API KEY GEMINI mới!',
    };
  }

  return {
    isQuotaError: false,
    isAuthError: false,
    message: raw || 'Lỗi khi trích xuất câu hỏi từ Gemini AI (gemini-3-flash-preview)',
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
    try {
      const headerApiKey = req.headers['x-gemini-api-key'] as string | undefined;
      const bodyApiKey = req.body?.apiKey as string | undefined;
      const storedServerKey =
        memoryStorageDB?.entries?.['FOREST_CLIMB_GEMINI_API_KEY_V1'] ||
        memoryStorageDB?.entries?.['gemini_api_key'] ||
        '';
      const activeApiKey = (
        headerApiKey ||
        bodyApiKey ||
        storedServerKey ||
        process.env.GEMINI_API_KEY ||
        ''
      ).trim();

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
              message: `Kết nối thành công với Model (${m})! Khóa API hoạt động tốt.`,
            });
          }
        } catch (err: any) {
          lastErr = err;
          const analysis = analyzeServerGeminiError(err);
          if (analysis.isQuotaError || analysis.isAuthError) {
            return res.status(200).json({
              success: false,
              isQuotaError: analysis.isQuotaError,
              isAuthError: analysis.isAuthError,
              message: analysis.message,
            });
          }
        }
      }

      const finalAnalysis = analyzeServerGeminiError(lastErr);
      return res.status(200).json({
        success: false,
        isQuotaError: finalAnalysis.isQuotaError,
        isAuthError: finalAnalysis.isAuthError,
        message: finalAnalysis.message,
      });
    } catch (err: any) {
      const analysis = analyzeServerGeminiError(err);
      return res.status(200).json({
        success: false,
        isQuotaError: analysis.isQuotaError,
        isAuthError: analysis.isAuthError,
        message: analysis.message,
      });
    }
  });

  // Server-side Gemini API proxy route for textbook PDF / lesson quiz generation using gemini-3-flash-preview
  app.post('/api/gemini/extract-quiz', async (req, res) => {
    try {
      const {
        action,
        lessonTitle = 'Bài 1',
        subject = 'Công nghệ',
        grade,
        className = '',
        questionCount = 5,
        content = '',
        pdfBase64 = null,
        excludeQuestions = [],
        apiKey: bodyApiKey,
      } = req.body || {};

      // Priority: Custom user API Key (saved once in browser settings) -> Persistent server key -> Environment variable GEMINI_API_KEY
      const headerApiKey = req.headers['x-gemini-api-key'] as string | undefined;
      const storedServerKey =
        memoryStorageDB?.entries?.['FOREST_CLIMB_GEMINI_API_KEY_V1'] ||
        memoryStorageDB?.entries?.['gemini_api_key'] ||
        '';
      const activeApiKey = (
        headerApiKey ||
        bodyApiKey ||
        storedServerKey ||
        process.env.GEMINI_API_KEY ||
        ''
      ).trim();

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
                message: `Kết nối thành công với Model (${m})! Khóa API hoạt động tốt.`,
              });
            }
          } catch (err: any) {
            lastErr = err;
            const analysis = analyzeServerGeminiError(err);
            if (analysis.isQuotaError || analysis.isAuthError) {
              return res.status(200).json({
                success: false,
                isQuotaError: analysis.isQuotaError,
                isAuthError: analysis.isAuthError,
                message: analysis.message,
              });
            }
          }
        }
        const finalAnalysis = analyzeServerGeminiError(lastErr);
        return res.status(200).json({
          success: false,
          isQuotaError: finalAnalysis.isQuotaError,
          isAuthError: finalAnalysis.isAuthError,
          message: finalAnalysis.message,
        });
      }

      const detectedGrade =
        grade ||
        (String(className).match(/[1-9]/) ? parseInt(String(className).match(/[1-9]/)![0], 10) : 4);
      const targetAdvancedCount =
        questionCount <= 5 ? 1 : questionCount <= 10 ? 2 : 3;

      const exclusionBlock =
        Array.isArray(excludeQuestions) && excludeQuestions.length > 0
          ? `\nDANH SÁCH CÂU HỎI ĐÃ SỬ DỤNG (TUYỆT ĐỐI KHÔNG ĐƯỢC LẶP LẠI HOẶC TRÙNG NỘI DUNG):\n${excludeQuestions
              .slice(0, 30)
              .map((q: string, idx: number) => `  - Câu cũ ${idx + 1}: "${q}"`)
              .join('\n')}\n`
          : '';

      const systemInstruction = `Bạn là một Chuyên gia Giáo dục và Kiến trúc sư AI hàng đầu tại Việt Nam (Chương trình GDPT 2018 - Kết nối tri thức với cuộc sống, Chân trời sáng tạo, Cánh diều).
Nhiệm vụ của bạn là đọc kỹ bài học "${lessonTitle}" thuộc môn "${subject}" (Khối ${detectedGrade} ${className ? `- Lớp ${className}` : ''}) và tài liệu Sách Giáo Khoa PDF đính kèm (nếu có) để biên soạn đúng ${questionCount} câu hỏi trắc nghiệm khách quan MANG TÍNH CHIỀU SÂU SƯ PHẠM.

YÊU CẦU BẮT BUỘC TUYỆT ĐỐI:
1. TRA CỨU ĐÚNG BÀI HỌC TRONG SÁCH GIÁO KHOA / PDF VÀ BÁM SÁT 100% NỘI DUNG BÀI HỌC:
   - Nếu người dùng nhập vắn tắt như "Bài 1", "Bài 2", "Bài 3"... và tải lên file PDF sách giáo khoa: Hãy tìm trong Mục lục và các trang nội dung của file PDF xem "${lessonTitle}" là bài học gì, đọc TẤT CẢ các nội dung kiến thức trong bài học đó để tạo bộ câu hỏi trắc nghiệm.
   - Xuất trường "lessonTitle" là tên đầy đủ, chính xác của bài học VIẾT IN HOA TOÀN BỘ (Ví dụ môn Công nghệ 4 Bài 3: "BÀI 3: VẬT LIỆU VÀ DỤNG CỤ TRỒNG HOA, CÂY CẢNH TRONG CHẬU").
   - BÁM SÁT 100% MÔN HỌC "${subject}": Toàn bộ câu hỏi phải kiểm tra kiến thức của bài học đó trong môn "${subject}". NGHIÊM CẤM TUYỆT ĐỐI việc sinh câu hỏi lệch sang môn khác!

2. CÂU HỎI MANG TÍNH CHIỀU SÂU & TUYỆT ĐỐI KHÔNG TRÙNG LẶP NỘI DUNG:
   - Bộ đề có ${questionCount} câu hỏi thì cả ${questionCount} câu phải hoàn toàn khác nhau, khai thác sâu từng đơn vị kiến thức từ đầu đến cuối bài học (bản chất khái niệm, nguyên nhân - kết quả "Vì sao...", quy trình thực hành đúng kỹ thuật, phân biệt chức năng, tình huống vận dụng thực tế).
   - TUYỆT ĐỐI KHÔNG sử dụng lại câu hỏi có nội dung trùng lặp vì sẽ gây nhàm chán cho học sinh.${exclusionBlock}

3. BẮT BUỘC CÓ TỪ 1 ĐẾN 3 CÂU HỎI NÂNG CAO (difficulty = "nang_cao", isAdvanced = true):
   - Trong bộ ${questionCount} câu hỏi phải có đúng ${targetAdvancedCount} câu hỏi nâng cao / vận dụng thực tế (đặt "difficulty": "nang_cao", "isAdvanced": true).
   - Các câu hỏi còn lại đặt "difficulty": "co_ban", "isAdvanced": false.

4. QUY TẮC ĐỊNH DẠNG ĐÁP ÁN ("options") — KHÔNG LẶP CHỮ CÁI A, B, C, D:
   - Giao diện trò chơi đã có sẵn huy hiệu tròn A, B, C, D ở bên trái mỗi nút đáp án.
   - Do đó, trong mảng "options" gồm 4 phần tử, CHỈ GHI NỘI DUNG ĐÁP ÁN THUẦN TÚY, TUYỆT ĐỐI KHÔNG ghi kèm chữ cái "A.", "B.", "C.", "D." hay "Đáp án A:" ở đầu chuỗi!
   - Ví dụ ĐÚNG: "options": ["Bàn phím", "Màn hình", "Chuột máy tính", "Loa"]
   - Ví dụ SAI: "options": ["A. Bàn phím", "B. Màn hình", "C. Chuột máy tính", "D. Loa"]

5. ƯU TIÊN CÁC CÂU HỎI CÓ HÌNH ẢNH MINH HỌA TRONG CÂU HỎI HOẶC TRONG CÁC ĐÁP ÁN (HÌNH ẢNH CHỈ HIỂN THỊ 1 TRONG 2):
   - Hình ảnh CHỈ ĐƯỢC HIỂN THỊ Ở 1 TRONG 2 NƠI:
     + Chế độ 1 ("visualDisplayMode": "question_image"): Hình ảnh nằm ở câu hỏi -> 4 đáp án A, B, C, D BẮT BUỘC là văn bản thuần túy (optionVisuals = []).
     + Chế độ 2 ("visualDisplayMode": "options_image"): Hình ảnh nằm ở cả 4 đáp án A, B, C, D -> Câu hỏi BẮT BUỘC là văn bản thuần túy (visualKey = "", visualData = "") và optionVisuals có đủ 4 mã hình ảnh cho 4 đáp án.
     + Chế độ 3 ("visualDisplayMode": "text_only"): Câu hỏi lý thuyết thuần văn bản (visualKey = "", visualData = "", optionVisuals = []).
   - Danh mục mã hình ảnh chuẩn ("visualKey" / "optionVisuals"):
     * Môn Công nghệ: "flower_pot", "plant_flower", "cactus_succulent", "bonsai_tree", "soil_substrate", "garden_trowel", "garden_fork", "watering_can", "pruning_shears", "garden_gloves", "seed_sprout", "sunlight_care", "fertilizer_bag", "desk_lamp", "electric_fan", "television_set", "radio_set", "refrigerator", "telephone_emergency", "traffic_sign_stop", "paper_pinwheel", "wrench_screwdriver", "solar_wind_model".
     * Môn Tin học: "cpu_tower", "monitor", "mouse", "keyboard", "speaker", "printer", "headphones", "usb_drive", "hard_drive", "power_cable", "mousepad", "laptop", "hardware_overview", "word_icon", "powerpoint_icon", "excel_icon", "paint_icon", "scratch_icon", "browser_icon", "windows_icon", "folder_icon", "software_overview".
     * Môn Kỹ năng số: "strong_password", "shield_antivirus", "phishing_warning", "cloud_storage", "search_engine", "digital_citizenship", "ergonomic_posture".
     * Môn Trí tuệ nhân tạo: "ai_robot", "neural_brain", "face_recognition", "voice_assistant", "smart_home_iot", "self_driving_car", "chatbot_prompt".`;

      const promptText = `Thông tin bài học cần tạo câu hỏi có chiều sâu:
- Tên bài học người dùng nhập: "${lessonTitle}"
- Môn học: ${subject}
- Khối/Lớp: Khối ${detectedGrade} ${className ? `(Lớp ${className})` : ''}
${content ? `- Nội dung / Ghi chú: ${content}` : ''}
${exclusionBlock}
Hãy tìm đúng bài học "${lessonTitle}" của môn ${subject} (Khối ${detectedGrade}) trong tài liệu PDF / sách giáo khoa, đọc tất cả nội dung kiến thức trong bài và xuất JSON gồm:
1. "lessonTitle" đầy đủ viết IN HOA.
2. "questions": Đúng ${questionCount} câu hỏi trắc nghiệm KHÁC NHAU HOÀN TOÀN (không lặp lại câu hỏi), mang tính chiều sâu sư phạm, bám sát 100% bài học môn ${subject}, trong đó có ${targetAdvancedCount} câu hỏi nâng cao ("isAdvanced": true, "difficulty": "nang_cao"), ưu tiên các câu hỏi có hình ảnh minh họa trong câu hỏi hoặc trong các đáp án (chỉ hiển thị 1 trong 2), và đặc biệt trong "options" TUYỆT ĐỐI KHÔNG ghi kèm chữ cái "A.", "B.", "C.", "D." ở đầu đáp án.`;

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

      const callModelChain = async (usePdfInline: boolean) => {
        const contentsPayload: any =
          usePdfInline && pdfBase64
            ? {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'application/pdf',
                      data: pdfBase64,
                    },
                  },
                  {
                    text: promptText,
                  },
                ],
              }
            : promptText;

        let lastErr: any = null;
        let quotaErr: any = null;

        for (const modelName of STABLE_GEMINI_MODELS) {
          try {
            const response = await ai.models.generateContent({
              model: modelName,
              contents: contentsPayload,
              config: {
                systemInstruction,
                responseMimeType: 'application/json',
                responseSchema,
              },
            });

            const responseText = response.text || '{}';
            const parsedData = JSON.parse(responseText);
            if (parsedData && Array.isArray(parsedData.questions) && parsedData.questions.length > 0) {
              parsedData.lessonTitle = String(parsedData.lessonTitle || lessonTitle || '')
                .trim()
                .toUpperCase();
              parsedData.questions = sanitizeQuestionsArrayServer(parsedData.questions);
              return parsedData;
            }
          } catch (err) {
            lastErr = err;
            const check = analyzeServerGeminiError(err);
            if (check.isQuotaError) quotaErr = err;
            if (check.isAuthError) throw err;
            console.warn(`Server Gemini model ${modelName} (usePdf=${usePdfInline}) failed:`, err);
          }
        }
        throw quotaErr || lastErr || new Error('Gemini model gemini-3-flash-preview failed');
      };

      let parsedData: any;
      try {
        const canSendPdfInline = Boolean(pdfBase64 && pdfBase64.length <= 18_500_000);
        parsedData = await callModelChain(canSendPdfInline);
      } catch (pdfErr) {
        const check = analyzeServerGeminiError(pdfErr);
        if (check.isQuotaError || check.isAuthError) {
          throw pdfErr;
        }
        if (pdfBase64) {
          parsedData = await callModelChain(false);
        } else {
          throw pdfErr;
        }
      }

      return res.json({
        success: true,
        data: parsedData,
      });
    } catch (error: any) {
      console.error('Gemini API extraction error:', error);
      const analysis = analyzeServerGeminiError(error);
      res.status(200).json({
        success: false,
        isQuotaError: analysis.isQuotaError,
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
