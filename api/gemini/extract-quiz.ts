import type { VercelRequest, VercelResponse } from '@vercel/node';
import { GoogleGenAI, Type } from '@google/genai';

/**
 * Sử dụng duy nhất Model Gemini 3 Flash Preview (gemini-3-flash-preview) cho toàn bộ chức năng của ứng dụng
 * theo đúng yêu cầu (tuyệt đối không sử dụng model gemini 2.5).
 */
const STABLE_GEMINI_MODELS = ['gemini-3-flash-preview'];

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
    message: raw || 'Lỗi xử lý Gemini API (gemini-3-flash-preview) trên Vercel Serverless Function',
  };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, x-gemini-api-key'
  );

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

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

    const customKey = (req.headers['x-gemini-api-key'] as string) || bodyApiKey;
    const activeApiKey = (customKey || process.env.GEMINI_API_KEY || '').trim();

    if (!activeApiKey) {
      return res.status(200).json({
        success: false,
        isAuthError: true,
        message:
          '🔑 Chưa cấu hình GEMINI API KEY. Vui lòng bấm "Cài Đặt API Key" (biểu tượng bánh răng) để nhập khóa Gemini API của bạn!',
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
          console.warn(`Vercel Gemini model ${modelName} (usePdf=${usePdfInline}) failed:`, err);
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

    return res.status(200).json({
      success: true,
      data: parsedData,
    });
  } catch (error: any) {
    console.error('Vercel serverless error:', error);
    const analysis = analyzeServerGeminiError(error);
    return res.status(200).json({
      success: false,
      isQuotaError: analysis.isQuotaError,
      isAuthError: analysis.isAuthError,
      error: analysis.message,
      message: analysis.message,
    });
  }
}
