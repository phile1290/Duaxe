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
      originalUserLessonInput = '',
      resolvedLessonTitleFromToc = '',
      subject = 'Công nghệ',
      grade,
      className = '',
      questionCount = 5,
      content = '',
      extractedPdfText = '',
      pdfPageImages = [],
      pdfBase64 = null,
      totalPages = 0,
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
    }) và tài liệu Sách Giáo Khoa đính kèm để biên soạn đúng ${questionCount} câu hỏi trắc nghiệm khách quan MANG TÍNH CHIỀU SÂU SƯ PHẠM.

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

2. CÂU HỎI MANG TÍNH CHIỀU SÂU SƯ PHẠM & TUYỆT ĐỐI KHÔNG TRÙNG LẶP NỘI DUNG:
   - Bộ đề có ${questionCount} câu hỏi thì cả ${questionCount} câu phải hoàn toàn khác nhau, khai thác sâu từng đơn vị kiến thức từ đầu đến cuối bài học trong tài liệu (khái niệm, ý nghĩa, các bước thực hiện, cách quan sát đánh giá thông tin, tình huống vận dụng thực tế của học sinh).
   - TUYỆT ĐỐI KHÔNG sử dụng lại câu hỏi có nội dung trùng lặp vì sẽ gây nhàm chán cho học sinh.${exclusionBlock}

3. BẮT BUỘC CÓ TỪ 1 ĐẾN 3 CÂU HỎI NÂNG CAO (difficulty = "nang_cao", isAdvanced = true):
   - Trong bộ ${questionCount} câu hỏi phải có đúng ${targetAdvancedCount} câu hỏi nâng cao / vận dụng thực tế (đặt "difficulty": "nang_cao", "isAdvanced": true).
   - Các câu hỏi còn lại đặt "difficulty": "co_ban", "isAdvanced": false.

4. QUY TẮC ĐỊNH DẠNG ĐÁP ÁN ("options") — KHÔNG LẶP CHỮ CÁI A, B, C, D:
   - Giao diện trò chơi đã có sẵn huy hiệu tròn A, B, C, D ở bên trái mỗi nút đáp án.
   - Do đó, trong mảng "options" gồm 4 phần tử, CHỈ GHI NỘI DUNG ĐÁP ÁN THUẦN TÚY, TUYỆT ĐỐI KHÔNG ghi kèm chữ cái "A.", "B.", "C.", "D." hay "Đáp án A:" ở đầu chuỗi!

5. QUY TẮC HÌNH ẢNH MINH HỌA (CHỈ DÙNG KHI PHÙ HỢP 100% VỚI NỘI DUNG CÂU HỎI — KHÔNG VÌ HÌNH ẢNH MÀ ĐỔI CHỦ ĐỀ BÀI HỌC):
   - Hình ảnh CHỈ ĐƯỢC HIỂN THỊ Ở 1 TRONG 2 NƠI:
     + Chế độ 1 ("visualDisplayMode": "question_image"): Hình ảnh nằm ở câu hỏi -> 4 đáp án A, B, C, D BẮT BUỘC là văn bản thuần túy (optionVisuals = []).
     + Chế độ 2 ("visualDisplayMode": "options_image"): Hình ảnh nằm ở cả 4 đáp án A, B, C, D -> Câu hỏi BẮT BUỘC là văn bản thuần túy (visualKey = "", visualData = "") và optionVisuals có đủ 4 mã hình ảnh cho 4 đáp án.
     + Chế độ 3 ("visualDisplayMode": "text_only"): Câu hỏi kiến thức/tình huống thuần văn bản (visualKey = "", visualData = "", optionVisuals = []).
   - LƯU Ý QUAN TRỌNG: Chỉ gắn mã "visualKey" khi câu hỏi thực sự nói về đúng đối tượng đó. Nếu câu hỏi kiểm tra kiến thức trong bài học mà không trùng với mã hình ảnh nào bên dưới, BẮT BUỘC đặt "visualDisplayMode": "text_only" (hoặc dùng emoji phù hợp trong visualData như "🗺️ ⭐ 📍", "📊 📈", "🤝 💻"). TUYỆT ĐỐI KHÔNG vì muốn dùng mã hình ảnh mà bịa ra câu hỏi lệch khỏi bài học!
   - Danh mục mã hình ảnh chuẩn ("visualKey" / "optionVisuals"):
     * Môn Kỹ năng số: "google_maps_pin", "star_rating_review", "travel_itinerary", "online_team_meeting", "data_chart_report", "mind_map_diagram", "digital_footprint", "scratch_icon", "ai_robot", "search_engine", "cloud_storage", "digital_citizenship", "strong_password", "shield_antivirus", "phishing_warning", "ergonomic_posture".
     * Môn Tin học: "cpu_tower", "monitor", "mouse", "keyboard", "speaker", "printer", "headphones", "usb_drive", "hard_drive", "power_cable", "mousepad", "laptop", "hardware_overview", "word_icon", "powerpoint_icon", "excel_icon", "paint_icon", "scratch_icon", "browser_icon", "windows_icon", "folder_icon", "software_overview".
     * Môn Công nghệ: "flower_pot", "plant_flower", "cactus_succulent", "bonsai_tree", "soil_substrate", "garden_trowel", "garden_fork", "watering_can", "pruning_shears", "garden_gloves", "seed_sprout", "sunlight_care", "fertilizer_bag", "desk_lamp", "electric_fan", "television_set", "radio_set", "refrigerator", "telephone_emergency", "traffic_sign_stop", "paper_pinwheel", "wrench_screwdriver", "solar_wind_model".
     * Môn Trí tuệ nhân tạo: "ai_robot", "neural_brain", "face_recognition", "voice_assistant", "smart_home_iot", "self_driving_car", "chatbot_prompt".`;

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
2. "questions": Đúng ${questionCount} câu hỏi trắc nghiệm KHÁC NHAU HOÀN TOÀN (không trùng lặp nội dung), bám sát 100% nội dung bài học "${
      resolvedLessonTitleFromToc || lessonTitle
    }" trong tài liệu, có đúng ${targetAdvancedCount} câu hỏi nâng cao ("isAdvanced": true, "difficulty": "nang_cao"), và trong "options" TUYỆT ĐỐI KHÔNG ghi kèm chữ cái "A.", "B.", "C.", "D." ở đầu đáp án.`;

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
        const check = analyzeServerGeminiError(err);
        if (check.isQuotaError) quotaErr = err;
        if (check.isAuthError) throw err;
        console.warn(`Vercel Gemini model ${modelName} failed:`, err);
      }
    }

    if (!parsedData) {
      throw quotaErr || lastErr || new Error('Gemini model gemini-3-flash-preview failed');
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
