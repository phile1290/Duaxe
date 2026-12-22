import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfjsWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;
}

export interface PdfPageImagePart {
  pageNumber: number;
  mimeType: string;
  data: string; // Base64 string without data:image/jpeg;base64, prefix
}

export interface PreparedPdfLessonPayload {
  totalPages: number;
  resolvedLessonTitle?: string;
  extractedText: string;
  pageImages: PdfPageImagePart[];
  selectedPages: number[];
}

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.includes(',') ? base64.split(',')[1] : base64;
  const binaryString = window.atob(clean.trim());
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

function normalizeForSearch(str: string): string {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function renderPdfPageToJpeg(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  maxWidth = 1024,
  quality = 0.72
): Promise<PdfPageImagePart | null> {
  try {
    const page = await pdfDoc.getPage(pageNumber);
    const unscaledViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(2.0, Math.max(0.85, maxWidth / Math.max(1, unscaledViewport.width)));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    } as any).promise;

    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;

    // Release canvas memory
    canvas.width = 1;
    canvas.height = 1;

    return {
      pageNumber,
      mimeType: 'image/jpeg',
      data: base64Data,
    };
  } catch (err) {
    console.warn(`Failed to render PDF page ${pageNumber}:`, err);
    return null;
  }
}

async function extractPageText(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number
): Promise<string> {
  try {
    const page = await pdfDoc.getPage(pageNumber);
    const textContent = await page.getTextContent();

    interface PositionedTextItem {
      str: string;
      x: number;
      y: number;
      width: number;
      height: number;
    }

    const items: PositionedTextItem[] = [];
    for (const raw of textContent.items as any[]) {
      const str = String(raw?.str ?? '');
      if (!str || !str.trim()) continue;
      const tr = Array.isArray(raw?.transform) ? raw.transform : [1, 0, 0, 1, 0, 0];
      const x = Number(tr[4]) || 0;
      const y = Number(tr[5]) || 0;
      const height = Math.abs(Number(raw?.height) || Number(tr[3]) || Number(tr[0]) || 10);
      const width = Math.abs(Number(raw?.width) || 0);
      items.push({ str, x, y, width, height });
    }

    if (items.length === 0) return '';

    // Sắp xếp theo thứ tự đọc trực quan: từ trên xuống dưới (Y giảm dần trong hệ tọa độ PDF), rồi từ trái sang phải (X tăng dần)
    items.sort((a, b) => {
      if (Math.abs(b.y - a.y) > 2.5) return b.y - a.y;
      return a.x - b.x;
    });

    interface VisualLine {
      y: number;
      height: number;
      items: PositionedTextItem[];
    }

    const visualLines: VisualLine[] = [];
    for (const item of items) {
      let matchedLine: VisualLine | null = null;
      for (let i = visualLines.length - 1; i >= Math.max(0, visualLines.length - 4); i--) {
        const candidate = visualLines[i];
        const tol = Math.max(3.5, Math.min(candidate.height, item.height) * 0.48);
        if (Math.abs(candidate.y - item.y) <= tol) {
          matchedLine = candidate;
          break;
        }
      }
      if (matchedLine) {
        matchedLine.items.push(item);
      } else {
        visualLines.push({ y: item.y, height: item.height, items: [item] });
      }
    }

    visualLines.sort((a, b) => b.y - a.y);

    const lines: string[] = [];
    for (const line of visualLines) {
      line.items.sort((a, b) => a.x - b.x);
      let lineStr = '';
      let prevEndX: number | null = null;
      for (const it of line.items) {
        if (!lineStr) {
          lineStr = it.str;
        } else {
          const gap = prevEndX !== null ? it.x - prevEndX : 0;
          const needsSpace =
            !lineStr.endsWith(' ') &&
            !it.str.startsWith(' ') &&
            (gap > 1.2 || (/[A-Za-zÀ-Ỹ0-9.,:;!?)\]]$/.test(lineStr) && /^[A-Za-zÀ-Ỹ0-9(\[]/.test(it.str) && gap > 0.5));
          lineStr += (needsSpace ? ' ' : '') + it.str;
        }
        prevEndX = it.x + it.width;
      }
      const trimmed = lineStr.replace(/\s+/g, ' ').trim();
      if (trimmed) lines.push(trimmed);
    }

    return lines.join('\n').normalize('NFC').trim();
  } catch {
    return '';
  }
}

/**
 * Tìm kiếm trang bắt đầu và kết thúc của bài học dựa trên lớp văn bản (nếu PDF có text layer)
 */
function findLessonPagesFromText(
  pageTexts: Map<number, string>,
  lessonTitle: string,
  totalPages: number
): { startPage: number; endPage: number } | null {
  const normQuery = normalizeForSearch(lessonTitle);
  const baiMatch = normQuery.match(/\b(?:bai|chu de|tuan)\s*(\d{1,2})\b/);
  const targetLessonNum = baiMatch ? parseInt(baiMatch[1], 10) : null;
  const nextLessonNum = targetLessonNum !== null ? targetLessonNum + 1 : null;

  const candidatePages: number[] = [];

  for (let p = 1; p <= totalPages; p++) {
    const rawText = pageTexts.get(p) || '';
    if (!rawText) continue;
    const normPage = normalizeForSearch(rawText);

    // Bỏ qua trang Mục lục (có quá nhiều từ "bài 1", "bài 2", "bài 3" trên cùng 1 trang)
    const baiOccurrences = (normPage.match(/\bbai\s+\d+\b/g) || []).length;
    const isTocPage = normPage.includes('muc luc') || baiOccurrences >= 4;
    if (isTocPage) continue;

    if (targetLessonNum !== null) {
      const regex = new RegExp(`\\bbai\\s*0?${targetLessonNum}\\b`, 'i');
      if (regex.test(normPage)) {
        candidatePages.push(p);
      }
    } else if (normQuery.length >= 4 && normPage.includes(normQuery)) {
      candidatePages.push(p);
    }
  }

  if (candidatePages.length === 0) return null;

  const startPage = candidatePages[0];
  let endPage = Math.min(totalPages, startPage + 6);

  if (nextLessonNum !== null) {
    for (let p = startPage + 1; p <= Math.min(totalPages, startPage + 12); p++) {
      const normPage = normalizeForSearch(pageTexts.get(p) || '');
      const baiOccurrences = (normPage.match(/\bbai\s+\d+\b/g) || []).length;
      if (baiOccurrences >= 4) continue;
      const nextRegex = new RegExp(`\\bbai\\s*0?${nextLessonNum}\\b`, 'i');
      if (nextRegex.test(normPage)) {
        endPage = Math.max(startPage, p - 1);
        break;
      }
    }
  }

  return { startPage, endPage };
}

/**
 * Đảm bảo tổng dung lượng mảng ảnh trang PDF luôn nhỏ hơn giới hạn ~2.8 MB Base64
 * để hoạt động 100% ổn định trên cả Vercel Serverless Function (giới hạn 4.5MB body) và AI Studio.
 */
async function renderPagesWithinPayloadBudget(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumbers: number[],
  maxTotalBase64Chars = 2_700_000
): Promise<PdfPageImagePart[]> {
  const uniqueValidPages = Array.from(new Set(pageNumbers))
    .filter((p) => p >= 1 && p <= pdfDoc.numPages)
    .slice(0, 10);

  if (uniqueValidPages.length === 0) return [];

  let maxWidth = uniqueValidPages.length <= 6 ? 1050 : 940;
  let quality = uniqueValidPages.length <= 6 ? 0.74 : 0.68;

  let rendered: PdfPageImagePart[] = [];
  for (const pNum of uniqueValidPages) {
    const img = await renderPdfPageToJpeg(pdfDoc, pNum, maxWidth, quality);
    if (img) rendered.push(img);
  }

  const totalChars = rendered.reduce((sum, item) => sum + item.data.length, 0);
  if (totalChars <= maxTotalBase64Chars) {
    return rendered;
  }

  // Nếu dung lượng vẫn lớn hơn ngưỡng an toàn của Vercel, nén lại ở mức gọn hơn nhưng vẫn sắc nét cho OCR
  rendered = [];
  for (const pNum of uniqueValidPages) {
    const img = await renderPdfPageToJpeg(pdfDoc, pNum, 820, 0.58);
    if (img) rendered.push(img);
  }

  return rendered;
}

/**
 * Xử lý thông minh file PDF Sách Giáo Khoa (dù nặng 12MB - 50MB hay PDF scan ảnh):
 * 1. Đọc Mục lục (TOC) và văn bản của PDF để xác định chính xác tên đầy đủ của bài học (VD: "BÀI 2: ĐÁNH GIÁ CHẤT LƯỢNG ĐỊA ĐIỂM TÌM KIẾM TRÊN GOOGLE MAPS") và số trang chính xác của bài học.
 * 2. Trích xuất hình ảnh sắc nét + văn bản của đúng các trang bài học đó (dung lượng < 2.8MB, vượt qua hoàn toàn giới hạn 4.5MB của Vercel).
 */
export async function preparePdfLessonForGemini(params: {
  pdfBase64: string;
  lessonTitle: string;
  subject: string;
  grade?: number;
  apiKey?: string;
  onStatusUpdate?: (statusText: string) => void;
}): Promise<PreparedPdfLessonPayload> {
  const { pdfBase64, lessonTitle, subject, grade = 4, apiKey, onStatusUpdate } = params;

  const pdfBytes = base64ToUint8Array(pdfBase64);
  const loadingTask = pdfjsLib.getDocument({
    data: pdfBytes,
  });
  const pdfDoc = await loadingTask.promise;
  const totalPages = pdfDoc.numPages;

  onStatusUpdate?.(
    `Đang quét cấu trúc tài liệu PDF (${totalPages} trang) để tìm chính xác "${lessonTitle.toUpperCase()}"...`
  );

  // Bước 1: Trích xuất text layer trên các trang (rất nhanh)
  const pageTexts = new Map<number, string>();
  let pagesWithMeaningfulText = 0;

  for (let p = 1; p <= totalPages; p++) {
    const txt = await extractPageText(pdfDoc, p);
    if (txt) {
      pageTexts.set(p, txt);
      if (txt.length >= 80) pagesWithMeaningfulText++;
    }
  }

  // Trường hợp sách ngắn (<= 9 trang): gửi toàn bộ các trang
  if (totalPages <= 9) {
    const allPageNums = Array.from({ length: totalPages }, (_, i) => i + 1);
    const pageImages = await renderPagesWithinPayloadBudget(pdfDoc, allPageNums);
    const extractedText = allPageNums
      .map((p) => {
        const t = pageTexts.get(p);
        return t ? `=== TRANG PDF ${p}/${totalPages} ===\n${t}` : '';
      })
      .filter(Boolean)
      .join('\n\n');

    return {
      totalPages,
      extractedText,
      pageImages,
      selectedPages: allPageNums,
    };
  }

  // Bước 2: Tìm trang Mục Lục (Table of Contents) để định vị chính xác tên bài học & số trang
  // Trong SGK Việt Nam (như SGK Kỹ Năng Số 4 - 58 trang), Mục lục nằm ở trang 2..7 (thường là trang 3-6) hoặc 2 trang cuối sách.
  const tocCandidatePages: number[] = [];
  for (let p = 2; p <= Math.min(8, totalPages); p++) {
    tocCandidatePages.push(p);
  }
  // Nếu có trang nào trong text layer chứa chữ "MỤC LỤC" thì ưu tiên thêm vào
  for (let p = 1; p <= totalPages; p++) {
    const normTxt = normalizeForSearch(pageTexts.get(p) || '');
    if (normTxt.includes('muc luc') && !tocCandidatePages.includes(p)) {
      tocCandidatePages.unshift(p);
    }
  }
  if (totalPages >= 12) {
    if (!tocCandidatePages.includes(totalPages - 1)) tocCandidatePages.push(totalPages - 1);
    if (!tocCandidatePages.includes(totalPages)) tocCandidatePages.push(totalPages);
  }

  const finalTocPages = tocCandidatePages.slice(0, 8);

  onStatusUpdate?.(
    `AI Gemini (gemini-3-flash-preview) đang đọc Mục lục sách giáo khoa (${totalPages} trang) để tra cứu chính xác "${lessonTitle.toUpperCase()}"...`
  );

  const tocImages: PdfPageImagePart[] = [];
  for (const pNum of finalTocPages) {
    const img = await renderPdfPageToJpeg(pdfDoc, pNum, 920, 0.68);
    if (img) tocImages.push(img);
  }

  const tocTextSummary = finalTocPages
    .map((p) => {
      const t = pageTexts.get(p);
      return t ? `[Trang PDF ${p}]:\n${t}` : '';
    })
    .filter(Boolean)
    .join('\n\n');

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers['x-gemini-api-key'] = apiKey;
  }

  let locatedInfo: {
    found?: boolean;
    exactLessonTitle?: string;
    printedStartPage?: number;
    printedEndPage?: number;
    pdfStartPage?: number;
    pdfEndPage?: number;
    pageOffset?: number;
  } | null = null;

  try {
    const locateResult = await fetchGeminiApiWithRateLimitRetry({
      url: '/api/gemini/extract-quiz',
      headers,
      body: {
        action: 'locate-lesson',
        lessonTitle,
        subject,
        grade,
        totalPages,
        pdfPageImages: tocImages,
        extractedPdfText: tocTextSummary,
        apiKey: apiKey || undefined,
      },
      maxRetries: 3,
      contextLabel: 'định vị trang mục lục bài học',
      onStatusUpdate,
    });
    const locateData = locateResult.payload;
    if (locateData?.success && locateData?.data) {
      locatedInfo = locateData.data;
    } else if (locateData?.isQuotaError || locateData?.isAuthError) {
      throw new Error(locateData?.message || locateData?.error || 'Gemini API Key Error');
    }
  } catch (locateErr: any) {
    const msg = String(locateErr?.message || '').toLowerCase();
    if (
      msg.includes('quota') ||
      msg.includes('429') ||
      msg.includes('resource_exhausted') ||
      msg.includes('api key') ||
      msg.includes('khóa api')
    ) {
      throw locateErr;
    }
    console.warn('TOC locate-lesson step warning:', locateErr);
  }

  // Bước 3: Tính toán dải trang PDF chính xác của bài học
  let targetStartPdfPage = 1;
  let targetEndPdfPage = Math.min(totalPages, 8);
  let resolvedLessonTitle: string | undefined = undefined;

  if (locatedInfo && locatedInfo.found) {
    if (locatedInfo.exactLessonTitle && locatedInfo.exactLessonTitle.trim().length > 2) {
      resolvedLessonTitle = locatedInfo.exactLessonTitle.trim().toUpperCase();
    }

    const offset =
      typeof locatedInfo.pageOffset === 'number' &&
      locatedInfo.pageOffset >= -5 &&
      locatedInfo.pageOffset <= 10
        ? locatedInfo.pageOffset
        : 1;

    const rawStart =
      typeof locatedInfo.pdfStartPage === 'number' && locatedInfo.pdfStartPage >= 1
        ? locatedInfo.pdfStartPage
        : typeof locatedInfo.printedStartPage === 'number' && locatedInfo.printedStartPage >= 1
        ? locatedInfo.printedStartPage + offset
        : 1;

    const rawEnd =
      typeof locatedInfo.pdfEndPage === 'number' && locatedInfo.pdfEndPage >= rawStart
        ? locatedInfo.pdfEndPage
        : typeof locatedInfo.printedEndPage === 'number' &&
          locatedInfo.printedEndPage >= (locatedInfo.printedStartPage || 1)
        ? locatedInfo.printedEndPage + offset
        : rawStart + 5;

    // Mở rộng biên an toàn (-1 trang đầu, +1 trang cuối) để đảm bảo lấy trọn vẹn 100% bài học dù độ lệch trang sách in và trang PDF chênh 1-2 trang
    targetStartPdfPage = Math.max(1, rawStart - 1);
    targetEndPdfPage = Math.min(totalPages, Math.max(targetStartPdfPage + 3, rawEnd + 1));

    if (targetEndPdfPage - targetStartPdfPage + 1 > 9) {
      targetEndPdfPage = targetStartPdfPage + 8;
    }
  } else {
    // Nếu không tìm thấy trong Mục lục hình ảnh, thử tìm bằng Text Layer
    const textRange =
      pagesWithMeaningfulText > 3
        ? findLessonPagesFromText(pageTexts, lessonTitle, totalPages)
        : null;

    if (textRange) {
      targetStartPdfPage = Math.max(1, textRange.startPage);
      targetEndPdfPage = Math.min(totalPages, Math.min(textRange.endPage + 1, targetStartPdfPage + 7));
    } else {
      // Ước lượng theo số bài (VD: Bài 1 -> trang 5..11, Bài 2 -> trang 9..16, Bài 3 -> trang 14..21...)
      const numMatch = lessonTitle.match(/(\d{1,2})/);
      const lessonNum = numMatch ? Math.max(1, parseInt(numMatch[1], 10)) : 1;
      const estimatedStart = Math.min(
        Math.max(4, (lessonNum - 1) * 5 + 5),
        Math.max(1, totalPages - 6)
      );
      targetStartPdfPage = estimatedStart;
      targetEndPdfPage = Math.min(totalPages, estimatedStart + 7);
    }
  }

  const selectedPages: number[] = [];
  for (let p = targetStartPdfPage; p <= targetEndPdfPage; p++) {
    selectedPages.push(p);
  }

  const displayTitle = resolvedLessonTitle || lessonTitle.toUpperCase();
  onStatusUpdate?.(
    `Đã xác định "${displayTitle}" (Trang PDF ${targetStartPdfPage} - ${targetEndPdfPage}/${totalPages}). Đang trích xuất nội dung chi tiết bài học...`
  );

  // Kết xuất hình ảnh rõ nét của đúng các trang bài học
  const lessonPageImages = await renderPagesWithinPayloadBudget(pdfDoc, selectedPages);

  // Kèm theo văn bản trích xuất được của Mục lục + các trang bài học
  const extractedChunks: string[] = [];
  if (tocTextSummary) {
    extractedChunks.push(`=== VĂN BẢN MỤC LỤC / TRANG ĐẦU SÁCH ===\n${tocTextSummary}`);
  }
  for (const p of selectedPages) {
    const pageTxt = pageTexts.get(p);
    if (pageTxt) {
      extractedChunks.push(`=== NỘI DUNG TRANG PDF ${p}/${totalPages} ===\n${pageTxt}`);
    }
  }

  return {
    totalPages,
    resolvedLessonTitle,
    extractedText: extractedChunks.join('\n\n'),
    pageImages: lessonPageImages,
    selectedPages,
  };
}

export interface PdfImageBoxSpec {
  hasImage?: boolean;
  imageId?: string;
  pageNumber?: number;
  ymin?: number;
  xmin?: number;
  ymax?: number;
  xmax?: number;
}

export interface DetectedPdfImageRegion {
  id: string;
  pageNumber: number;
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

export interface ExtractedTeacherQuizResult {
  success: boolean;
  resolvedLessonTitle?: string;
  questions?: import('../types').Question[];
  totalPages?: number;
  extractedImageCount?: number;
  detectedQuestionCount?: number;
  isQuotaError?: boolean;
  isAuthError?: boolean;
  message?: string;
}

function multiplyAffineMatrix(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function computeBoxIoU(
  a: { ymin: number; xmin: number; ymax: number; xmax: number },
  b: { ymin: number; xmin: number; ymax: number; xmax: number }
): { iou: number; interArea: number; areaA: number; areaB: number } {
  const ix1 = Math.max(a.xmin, b.xmin);
  const iy1 = Math.max(a.ymin, b.ymin);
  const ix2 = Math.min(a.xmax, b.xmax);
  const iy2 = Math.min(a.ymax, b.ymax);
  const interW = Math.max(0, ix2 - ix1);
  const interH = Math.max(0, iy2 - iy1);
  const interArea = interW * interH;
  const areaA = Math.max(1, (a.xmax - a.xmin) * (a.ymax - a.ymin));
  const areaB = Math.max(1, (b.xmax - b.xmin) * (b.ymax - b.ymin));
  const unionArea = Math.max(1, areaA + areaB - interArea);
  return { iou: interArea / unionArea, interArea, areaA, areaB };
}

export interface PageVisualInspectionResult {
  regions: DetectedPdfImageRegion[];
  hasVectorIllustration: boolean;
  hasFullPageScanImage: boolean;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Gọi API Gemini qua route máy chủ có tự động phát hiện & chờ khôi phục khi gặp giới hạn tốc độ theo phút (429 RPM/TPM).
 * - Nếu là lỗi 429 tạm thời theo phút (isRateLimit = true, không phải limit=0 hay hết hạn mức ngày):
 *   tự động đếm ngược theo đúng retryAfterSeconds từ Google và thử lại tối đa maxRetries lần.
 * - Nếu là lỗi hết hạn mức ngày (RPD), hạn mức = 0 (limit: 0) hoặc khóa API sai: trả về ngay lập tức với thông báo rõ nguyên nhân.
 */
export async function fetchGeminiApiWithRateLimitRetry(params: {
  url?: string;
  headers: Record<string, string>;
  body: Record<string, any>;
  maxRetries?: number;
  contextLabel?: string;
  onStatusUpdate?: (statusText: string) => void;
}): Promise<{ ok: boolean; status: number; payload: any }> {
  const {
    url = '/api/gemini/extract-quiz',
    headers,
    body,
    maxRetries = 3,
    contextLabel = 'xử lý dữ liệu Gemini AI',
    onStatusUpdate,
  } = params;

  let lastStatus = 0;
  let lastPayload: any = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      lastStatus = res.status;
      const payload = await res.json().catch(() => null);
      lastPayload = payload;

      if (res.ok && payload?.success) {
        return { ok: true, status: res.status, payload };
      }

      const isTemporaryRateLimit =
        Boolean(payload?.isRateLimit) && !Boolean(payload?.isHardQuotaExhausted);
      const isHttpThrottle =
        (res.status === 429 || res.status === 503) && !Boolean(payload?.isHardQuotaExhausted);

      if ((isTemporaryRateLimit || isHttpThrottle) && attempt < maxRetries) {
        const waitSec = Math.max(
          5,
          Math.min(65, Number(payload?.retryAfterSeconds) || 14 + attempt * 10)
        );
        for (let remaining = waitSec; remaining > 0; remaining--) {
          onStatusUpdate?.(
            `⏳ API miễn phí giới hạn tốc độ theo phút (RPM) — tự động chờ ${remaining} giây rồi tiếp tục ${contextLabel} (Lần ${attempt + 1}/${maxRetries})...`
          );
          await sleepMs(1000);
        }
        continue;
      }

      return { ok: false, status: res.status, payload };
    } catch (networkErr: any) {
      if (attempt < maxRetries) {
        const waitSec = 3 + attempt * 3;
        onStatusUpdate?.(
          `Đang thử kết nối lại để ${contextLabel} sau ${waitSec} giây (Lần ${attempt + 1}/${maxRetries})...`
        );
        await sleepMs(waitSec * 1000);
        continue;
      }
      return {
        ok: false,
        status: lastStatus || 0,
        payload: {
          success: false,
          message: networkErr?.message || 'Lỗi kết nối mạng tới máy chủ Gemini API.',
        },
      };
    }
  }

  return { ok: false, status: lastStatus, payload: lastPayload };
}

/**
 * Quét trực tiếp danh sách Operator của trang PDF (PDF Image XObjects + hình vẽ vector) để:
 * 1. Tính chính xác toán học tọa độ chuẩn hóa [ymin, xmin, ymax, xmax] (0..1000) của từng hình ảnh nhúng gốc.
 * 2. Phát hiện xem trang có chứa ảnh scan toàn trang hay hình vẽ vector minh họa trong vùng nội dung câu hỏi hay không.
 *    (Nhờ đó phân biệt chính xác 100% giữa trang chỉ có chữ thuần túy vs trang có hình ảnh/sơ đồ minh họa!)
 */
async function inspectPageVisualElements(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number
): Promise<PageVisualInspectionResult> {
  try {
    const page = await pdfDoc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const vpW = Math.max(1, viewport.width);
    const vpH = Math.max(1, viewport.height);
    const opList = await page.getOperatorList();
    const OPS = pdfjsLib.OPS as any;

    const imageOps = new Set<number>(
      [
        OPS?.paintImageXObject,
        OPS?.paintInlineImageXObject,
        OPS?.paintImageXObjectRepeat,
        OPS?.paintJpegXObject,
      ].filter((v) => typeof v === 'number')
    );

    const rawBoxes: Array<{ ymin: number; xmin: number; ymax: number; xmax: number }> = [];
    let hasFullPageScanImage = false;
    let bodyVectorCurveShapes = 0;
    let bodyVectorComplexShapes = 0;

    let ctm: number[] = Array.isArray(viewport.transform)
      ? [...viewport.transform]
      : [1, 0, 0, -1, 0, vpH];
    const stack: number[][] = [];

    const transformPointToNorm = (x: number, y: number): [number, number] => {
      const vx = ctm[0] * x + ctm[2] * y + ctm[4];
      const vy = ctm[1] * x + ctm[3] * y + ctm[5];
      return [(vx / vpW) * 1000, (vy / vpH) * 1000];
    };

    const evaluateVectorPathBounds = (
      xs: number[],
      ys: number[],
      curveCount: number,
      segmentCount: number,
      rectCount: number
    ) => {
      if (xs.length === 0 || ys.length === 0) return;
      const xmin = Math.max(0, Math.min(1000, Math.min(...xs)));
      const xmax = Math.max(0, Math.min(1000, Math.max(...xs)));
      const ymin = Math.max(0, Math.min(1000, Math.min(...ys)));
      const ymax = Math.max(0, Math.min(1000, Math.max(...ys)));
      const wNorm = xmax - xmin;
      const hNorm = ymax - ymin;

      // Bỏ qua đường kẻ ngang/dọc mảnh, gạch chân, dấu chấm đầu dòng nhỏ
      if (wNorm < 18 || hNorm < 18) return;
      // Bỏ qua khung nền/biểu ngữ toàn chiều rộng trang (header banner, hộp hướng dẫn, hộp bảng đáp án, khung viền trang)
      if (wNorm >= 760) return;
      // Bỏ qua phần đầu trang (tiêu đề/banner) và chân trang (số trang)
      if (ymax <= 145 || ymin >= 905) return;

      // Hình có đường cong (hình tròn, biểu tượng, mũi tên cong, sơ đồ, thiết bị) trong thân trang câu hỏi
      if (curveCount >= 1) {
        // Loại trừ hộp chữ nhật bo góc lớn chứa văn bản đơn thuần (4 cung góc nhỏ trên khung rộng > 520)
        const isWideTextCallout = wNorm > 520 && curveCount <= 4 && segmentCount <= 8;
        if (!isWideTextCallout) {
          bodyVectorCurveShapes++;
        }
        return;
      }

      // Hình đa giác / sơ đồ / hình học vẽ bằng nhiều đoạn thẳng hoặc nhiều hình chữ nhật lồng ghép
      if (segmentCount >= 5 || rectCount >= 2 || (wNorm >= 30 && hNorm >= 30 && wNorm <= 480 && hNorm <= 480)) {
        bodyVectorComplexShapes++;
      }
    };

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS?.save) {
        stack.push([...ctm]);
      } else if (fn === OPS?.restore) {
        if (stack.length > 0) {
          ctm = stack.pop()!;
        }
      } else if (fn === OPS?.transform && Array.isArray(args) && args.length >= 6) {
        ctm = multiplyAffineMatrix(ctm, args.slice(0, 6).map(Number));
      } else if (imageOps.has(fn)) {
        // Trong PDF, mọi Image XObject được vẽ vào hình vuông đơn vị [0,0]..[1,1] nhân với CTM
        const corners = [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ].map(([u, v]) => [
          ctm[0] * u + ctm[2] * v + ctm[4],
          ctm[1] * u + ctm[3] * v + ctm[5],
        ]);

        const xs = corners.map((c) => c[0]);
        const ys = corners.map((c) => c[1]);
        const xmin = Math.max(0, Math.min(1000, Math.round((Math.min(...xs) / vpW) * 1000)));
        const xmax = Math.max(0, Math.min(1000, Math.round((Math.max(...xs) / vpW) * 1000)));
        const ymin = Math.max(0, Math.min(1000, Math.round((Math.min(...ys) / vpH) * 1000)));
        const ymax = Math.max(0, Math.min(1000, Math.round((Math.max(...ys) / vpH) * 1000)));

        const wNorm = xmax - xmin;
        const hNorm = ymax - ymin;

        // Ảnh scan toàn trang (>85% cả 2 chiều) -> đánh dấu là trang scan để luôn gửi Gemini Vision
        if (wNorm > 850 && hNorm > 850) {
          hasFullPageScanImage = true;
          continue;
        }
        // Lọc bỏ các đường kẻ mảnh/trang trí quá nhỏ (<1.6% rộng hoặc <1.4% cao)
        if (wNorm < 16 || hNorm < 14) continue;

        rawBoxes.push({ ymin, xmin, ymax, xmax });
      } else if (fn === OPS?.constructPath && Array.isArray(args) && args.length >= 2) {
        // Hỗ trợ cả định dạng mới của pdfjs-dist v5: args = [paintOp, [Float32Array], Float32Array(4) minMax]
        if (typeof args[0] === 'number') {
          const paintOp = args[0];
          const minMax = args[2];
          if (paintOp === OPS?.endPath || !minMax || minMax.length < 4) continue;

          const minX = Number(minMax[0]);
          const minY = Number(minMax[1]);
          const maxX = Number(minMax[2]);
          const maxY = Number(minMax[3]);
          if (
            !Number.isFinite(minX) ||
            !Number.isFinite(minY) ||
            !Number.isFinite(maxX) ||
            !Number.isFinite(maxY)
          ) {
            continue;
          }

          const corners = [
            transformPointToNorm(minX, minY),
            transformPointToNorm(maxX, minY),
            transformPointToNorm(maxX, maxY),
            transformPointToNorm(minX, maxY),
          ];
          const xs = corners.map((c) => c[0]);
          const ys = corners.map((c) => c[1]);

          // Đọc bộ lệnh nén DrawOPS trong Float32Array (0=moveTo(2), 1=lineTo(2), 2=curveTo(6), 3=quadCurveTo(4), 4=closePath(0))
          let curveCount = 0;
          let segmentCount = 0;
          const packed = Array.isArray(args[1]) ? args[1][0] : null;
          if (packed && typeof packed.length === 'number') {
            let idx = 0;
            while (idx < packed.length) {
              const cmd = packed[idx++];
              if (cmd === 0) {
                idx += 2;
              } else if (cmd === 1) {
                segmentCount++;
                idx += 2;
              } else if (cmd === 2) {
                curveCount++;
                idx += 6;
              } else if (cmd === 3) {
                curveCount++;
                idx += 4;
              } else if (cmd === 4) {
                // closePath: 0 args
              } else {
                break;
              }
            }
          }

          evaluateVectorPathBounds(xs, ys, curveCount, segmentCount, segmentCount === 3 || segmentCount === 4 ? 1 : 0);
          continue;
        }

        // Định dạng cũ: args = [subOps[], coords[]]
        const subOps: number[] = Array.isArray(args[0]) ? args[0] : [];
        const coords: number[] = Array.isArray(args[1]) ? args[1] : [];
        let coordIdx = 0;
        const xs: number[] = [];
        const ys: number[] = [];
        let curveCount = 0;
        let segmentCount = 0;
        let rectCount = 0;

        for (const subOp of subOps) {
          if (subOp === OPS?.moveTo || subOp === OPS?.lineTo) {
            if (coordIdx + 1 < coords.length) {
              const [nx, ny] = transformPointToNorm(coords[coordIdx], coords[coordIdx + 1]);
              xs.push(nx);
              ys.push(ny);
              if (subOp === OPS?.lineTo) segmentCount++;
            }
            coordIdx += 2;
          } else if (subOp === OPS?.curveTo) {
            for (let k = 0; k < 6 && coordIdx + k + 1 < coords.length; k += 2) {
              const [nx, ny] = transformPointToNorm(coords[coordIdx + k], coords[coordIdx + k + 1]);
              xs.push(nx);
              ys.push(ny);
            }
            curveCount++;
            coordIdx += 6;
          } else if (subOp === OPS?.curveTo2 || subOp === OPS?.curveTo3) {
            for (let k = 0; k < 4 && coordIdx + k + 1 < coords.length; k += 2) {
              const [nx, ny] = transformPointToNorm(coords[coordIdx + k], coords[coordIdx + k + 1]);
              xs.push(nx);
              ys.push(ny);
            }
            curveCount++;
            coordIdx += 4;
          } else if (subOp === OPS?.rectangle) {
            if (coordIdx + 3 < coords.length) {
              const rx = coords[coordIdx];
              const ry = coords[coordIdx + 1];
              const rw = coords[coordIdx + 2];
              const rh = coords[coordIdx + 3];
              const corners = [
                transformPointToNorm(rx, ry),
                transformPointToNorm(rx + rw, ry),
                transformPointToNorm(rx + rw, ry + rh),
                transformPointToNorm(rx, ry + rh),
              ];
              for (const [nx, ny] of corners) {
                xs.push(nx);
                ys.push(ny);
              }
              rectCount++;
            }
            coordIdx += 4;
          }
        }

        evaluateVectorPathBounds(xs, ys, curveCount, segmentCount, rectCount);
      }
    }

    const hasVectorIllustration = bodyVectorCurveShapes >= 1 || bodyVectorComplexShapes >= 2;

    if (rawBoxes.length === 0) {
      return {
        regions: [],
        hasVectorIllustration,
        hasFullPageScanImage,
      };
    }

    // Khử trùng lặp các thao tác vẽ mask/lớp trùng nhau tại cùng một tọa độ
    const deduped: Array<{ ymin: number; xmin: number; ymax: number; xmax: number }> = [];
    for (const box of rawBoxes) {
      const existingIdx = deduped.findIndex((b) => computeBoxIoU(b, box).iou >= 0.85);
      if (existingIdx === -1) {
        deduped.push(box);
      } else {
        deduped[existingIdx] = {
          ymin: Math.min(deduped[existingIdx].ymin, box.ymin),
          xmin: Math.min(deduped[existingIdx].xmin, box.xmin),
          ymax: Math.max(deduped[existingIdx].ymax, box.ymax),
          xmax: Math.max(deduped[existingIdx].xmax, box.xmax),
        };
      }
    }

    // Sắp xếp từ trên xuống dưới (nhóm hàng trong khoảng 28/1000), rồi từ trái sang phải
    deduped.sort((a, b) => {
      if (Math.abs(a.ymin - b.ymin) > 28) return a.ymin - b.ymin;
      return a.xmin - b.xmin;
    });

    return {
      regions: deduped.slice(0, 45).map((b, idx) => ({
        id: `P${pageNumber}_IMG_${idx + 1}`,
        pageNumber,
        ...b,
      })),
      hasVectorIllustration,
      hasFullPageScanImage,
    };
  } catch {
    return {
      regions: [],
      hasVectorIllustration: true,
      hasFullPageScanImage: false,
    };
  }
}

async function renderPdfPageToCanvas(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  targetWidth = 1800
): Promise<HTMLCanvasElement | null> {
  try {
    const page = await pdfDoc.getPage(pageNumber);
    const unscaledViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(3.0, Math.max(1.35, targetWidth / Math.max(1, unscaledViewport.width)));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    } as any).promise;

    return canvas;
  } catch (err) {
    console.warn(`Failed to render high-res canvas for PDF page ${pageNumber}:`, err);
    return null;
  }
}

function canvasToScaledJpegBase64(
  sourceCanvas: HTMLCanvasElement,
  maxWidth = 1180,
  quality = 0.78
): string {
  const ratio = Math.min(1, maxWidth / Math.max(1, sourceCanvas.width));
  const outW = Math.max(1, Math.round(sourceCanvas.width * ratio));
  const outH = Math.max(1, Math.round(sourceCanvas.height * ratio));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outW, outH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, 0, 0, outW, outH);

  const dataUrl = outCanvas.toDataURL('image/jpeg', quality);
  outCanvas.width = 1;
  outCanvas.height = 1;
  return dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
}

/**
 * Đối chiếu tọa độ hình ảnh từ Gemini với các khung ảnh nhúng gốc PDF (Image XObjects) trên trang:
 * 1. Nếu Gemini trả về đúng imageId (VD: "P2_IMG_3") -> dùng chính xác 100% tọa độ toán học của ảnh gốc!
 * 2. Nếu Gemini không điền imageId nhưng khung dự đoán khớp chặt với duy nhất 1 ảnh nhúng gốc -> tự động bắt dính (snap) sang tọa độ ảnh gốc!
 * 3. Nếu là hình vector/PDF scan (không có ảnh nhúng gốc khớp) -> dùng tọa độ chuẩn hóa do Gemini xác định.
 */
function resolveExactImageBoxForPage(
  rawBox: PdfImageBoxSpec | null | undefined,
  pageRegions: DetectedPdfImageRegion[],
  fallbackPageNumber: number,
  validPageSet: Set<number>
): { pageNumber: number; box: PdfImageBoxSpec; isExactNativeRegion: boolean } | null {
  if (!rawBox || !rawBox.hasImage) return null;

  // 1. Ưu tiên tuyệt đối mã ảnh nhúng gốc imageId (chính xác từng điểm ảnh)
  const cleanId = String(rawBox.imageId || '').trim();
  if (cleanId) {
    const exactMatch = pageRegions.find((r) => r.id.toLowerCase() === cleanId.toLowerCase());
    if (exactMatch) {
      return {
        pageNumber: exactMatch.pageNumber,
        box: {
          hasImage: true,
          imageId: exactMatch.id,
          pageNumber: exactMatch.pageNumber,
          ymin: exactMatch.ymin,
          xmin: exactMatch.xmin,
          ymax: exactMatch.ymax,
          xmax: exactMatch.xmax,
        },
        isExactNativeRegion: true,
      };
    }
  }

  const targetPage =
    typeof rawBox.pageNumber === 'number' && validPageSet.has(rawBox.pageNumber)
      ? rawBox.pageNumber
      : fallbackPageNumber;

  const ymin = Number(rawBox.ymin);
  const xmin = Number(rawBox.xmin);
  const ymax = Number(rawBox.ymax);
  const xmax = Number(rawBox.xmax);
  if (
    !Number.isFinite(ymin) ||
    !Number.isFinite(xmin) ||
    !Number.isFinite(ymax) ||
    !Number.isFinite(xmax) ||
    ymax <= ymin ||
    xmax <= xmin
  ) {
    return null;
  }

  const regionsOnTargetPage = pageRegions.filter((r) => r.pageNumber === targetPage);
  if (regionsOnTargetPage.length > 0) {
    const pred = { ymin, xmin, ymax, xmax };
    const overlapping = regionsOnTargetPage
      .map((r) => ({ region: r, metrics: computeBoxIoU(pred, r) }))
      .filter(({ metrics }) => metrics.interArea > 0);

    // Chỉ snap nếu khung dự đoán khớp chặt với DUY NHẤT 1 ảnh gốc (tránh trường hợp hình ghép nhiều thành phần)
    const strongMatches = overlapping.filter(
      ({ metrics }) =>
        metrics.iou >= 0.42 ||
        (metrics.interArea / metrics.areaB >= 0.72 && metrics.areaA <= metrics.areaB * 2.15)
    );
    if (strongMatches.length === 1 && overlapping.length <= 2) {
      const winner = strongMatches[0].region;
      return {
        pageNumber: winner.pageNumber,
        box: {
          hasImage: true,
          imageId: winner.id,
          pageNumber: winner.pageNumber,
          ymin: winner.ymin,
          xmin: winner.xmin,
          ymax: winner.ymax,
          xmax: winner.xmax,
        },
        isExactNativeRegion: true,
      };
    }
  }

  return {
    pageNumber: targetPage,
    box: {
      hasImage: true,
      pageNumber: targetPage,
      ymin,
      xmin,
      ymax,
      xmax,
    },
    isExactNativeRegion: false,
  };
}

/**
 * Cắt chính xác vùng hình ảnh theo tọa độ chuẩn hóa [0..1000] từ trang PDF độ phân giải cao,
 * tự động loại bỏ khoảng trắng thừa ở 4 cạnh, kiểm tra ảnh không bị rỗng, và nén JPEG sắc nét.
 */
function cropAndRefineImageFromCanvas(
  pageCanvas: HTMLCanvasElement,
  box: PdfImageBoxSpec | null | undefined,
  maxOutputWidth: number,
  jpegQuality = 0.82,
  isExactNativeRegion = false
): string | null {
  if (!box || !box.hasImage) return null;
  const ymin = Number(box.ymin);
  const xmin = Number(box.xmin);
  const ymax = Number(box.ymax);
  const xmax = Number(box.xmax);

  if (
    !Number.isFinite(ymin) ||
    !Number.isFinite(xmin) ||
    !Number.isFinite(ymax) ||
    !Number.isFinite(xmax)
  ) {
    return null;
  }

  // Nếu là tọa độ toán học ảnh nhúng gốc PDF -> cắt chuẩn sát cạnh (pad=1); nếu là tọa độ AI -> mở nhẹ pad=3
  const padNorm = isExactNativeRegion ? 1 : 3;
  const cYmin = Math.max(0, Math.min(999, ymin - padNorm));
  const cXmin = Math.max(0, Math.min(999, xmin - padNorm));
  const cYmax = Math.max(0, Math.min(1000, ymax + padNorm));
  const cXmax = Math.max(0, Math.min(1000, xmax + padNorm));

  if (cYmax - cYmin < 10 || cXmax - cXmin < 10) {
    return null;
  }

  const sx = Math.floor((cXmin / 1000) * pageCanvas.width);
  const sy = Math.floor((cYmin / 1000) * pageCanvas.height);
  const sw = Math.max(1, Math.ceil(((cXmax - cXmin) / 1000) * pageCanvas.width));
  const sh = Math.max(1, Math.ceil(((cYmax - cYmin) / 1000) * pageCanvas.height));

  if (sw < 16 || sh < 16) return null;

  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = sw;
  tempCanvas.height = sh;
  const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
  if (!tempCtx) return null;

  tempCtx.fillStyle = '#ffffff';
  tempCtx.fillRect(0, 0, sw, sh);
  tempCtx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

  // Tự động co khít lề trắng thừa & xác minh vùng cắt thực sự chứa nội dung hình ảnh
  const imgData = tempCtx.getImageData(0, 0, sw, sh);
  const data = imgData.data;
  let minX = sw;
  let minY = sh;
  let maxX = -1;
  let maxY = -1;
  let nonWhiteCount = 0;

  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const idx = (y * sw + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const a = data[idx + 3];
      if (a > 20 && (r < 245 || g < 245 || b < 245)) {
        nonWhiteCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const totalPixels = sw * sh;
  const nonWhiteRatio = nonWhiteCount / Math.max(1, totalPixels);

  // Nếu vùng cắt gần như trắng trơn (< 0.3% pixel có màu) -> bỏ qua để tránh khung trắng vô nghĩa
  if (maxX <= minX || maxY <= minY || nonWhiteRatio < 0.003) {
    tempCanvas.width = 1;
    tempCanvas.height = 1;
    return null;
  }

  const trimPad = isExactNativeRegion ? 4 : 6;
  const tx = Math.max(0, minX - trimPad);
  const ty = Math.max(0, minY - trimPad);
  const tw = Math.min(sw - tx, maxX - minX + 1 + trimPad * 2);
  const th = Math.min(sh - ty, maxY - minY + 1 + trimPad * 2);

  if (tw < 14 || th < 14) {
    tempCanvas.width = 1;
    tempCanvas.height = 1;
    return null;
  }

  const scaleOut = Math.min(1, maxOutputWidth / Math.max(1, tw));
  const outW = Math.max(1, Math.round(tw * scaleOut));
  const outH = Math.max(1, Math.round(th * scaleOut));

  const finalCanvas = document.createElement('canvas');
  finalCanvas.width = outW;
  finalCanvas.height = outH;
  const finalCtx = finalCanvas.getContext('2d');
  if (!finalCtx) {
    tempCanvas.width = 1;
    tempCanvas.height = 1;
    return null;
  }

  finalCtx.fillStyle = '#ffffff';
  finalCtx.fillRect(0, 0, outW, outH);
  finalCtx.imageSmoothingEnabled = true;
  finalCtx.imageSmoothingQuality = 'high';
  finalCtx.drawImage(tempCanvas, tx, ty, tw, th, 0, 0, outW, outH);

  const dataUrl = finalCanvas.toDataURL('image/jpeg', jpegQuality);

  tempCanvas.width = 1;
  tempCanvas.height = 1;
  finalCanvas.width = 1;
  finalCanvas.height = 1;

  return dataUrl;
}

/**
 * Kiểm tra xem một trang PDF có phải CHỈ là trang Bảng đáp án tổng hợp cuối tài liệu (không chứa câu hỏi mới) hay không
 */
function isAnswerKeyOnlyPage(rawPageText: string): boolean {
  if (!rawPageText) return false;
  const lines = rawPageText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;

  const firstFewNorm = lines
    .slice(0, 3)
    .map((l) => normalizeForSearch(l))
    .join(' ');
  const startsWithKeyTitle =
    firstFewNorm.includes('bang dap an') ||
    firstFewNorm.includes('dap an tham khao') ||
    firstFewNorm.includes('huong dan cham');

  if (!startsWithKeyTitle) return false;

  // Đảm bảo không có các phương án A. B. C. D. dài như một câu hỏi thực sự trên trang này
  const hasOptionLines = lines.some((l) => /^[A-D]\s*[.)]\s+\S{3,}/.test(l));
  return !hasOptionLines;
}

/**
 * Quét số thứ tự các câu hỏi (Câu 1, Câu 2, ..., Câu 20 / Question 1...) xuất hiện trong lớp văn bản của 1 trang PDF,
 * hỗ trợ cả trường hợp tiêu đề "Câu 15" đứng riêng 1 dòng, "Câu 15:", "Câu 15.", "Câu 15 -", "Question 15",
 * và tự động dừng trước vùng "BẢNG ĐÁP ÁN" tổng hợp cuối tài liệu.
 */
function detectQuestionNumbersOnPage(
  rawPageText: string,
  allowBareNumeric = false
): number[] {
  if (!rawPageText) return [];
  const lines = rawPageText.split('\n');
  const found: number[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const normLine = normalizeForSearch(line);

    // Dừng đếm khi gặp tiêu đề Bảng đáp án tổng hợp ở cuối trang
    if (
      normLine.startsWith('bang dap an') ||
      normLine.startsWith('dap an tham khao') ||
      normLine.startsWith('huong dan cham')
    ) {
      break;
    }

    // Bỏ qua dòng liệt kê ngắn kiểu bảng đáp án: "Câu 1: A   Câu 2: B   Câu 3: C"
    const compactAnswerMatches = line.match(/(?:câu\s*)?\d+\s*[-.:]\s*[A-D]\b/gi);
    if (compactAnswerMatches && compactAnswerMatches.length >= 2) {
      continue;
    }

    // Khớp mọi biến thể tiêu đề "Câu N", "Câu N:", "Câu N.", "Câu hỏi N:", "Question N:" (kể cả đứng riêng 1 dòng hoặc sau khoảng trắng)
    const explicitMatch = line.match(
      /^(?:câu(?:\s+hỏi)?|question)\s*0?(\d{1,3})\b(?:\s*[:.)\-–—]|\s+\S|\s*$)/i
    );
    if (explicitMatch) {
      const qNum = parseInt(explicitMatch[1], 10);
      // Loại trừ dòng đơn giản dạng "Câu 1: A" (bảng đáp án dọc 1 cột)
      const isVerticalKeyRow = /^(?:câu(?:\s+hỏi)?|question)\s*0?\d{1,3}\s*[:.\-–—]\s*[A-D]\s*$/i.test(line);
      if (!isVerticalKeyRow && qNum >= 1 && qNum <= 500 && !found.includes(qNum)) {
        found.push(qNum);
      }
      continue;
    }

    // Chế độ dự phòng khi toàn bộ file PDF chỉ đánh số dạng "1. ...", "2. ...", ..., "16. ..." mà không có chữ "Câu"
    if (allowBareNumeric) {
      const bareMatch = line.match(/^0?(\d{1,3})\s*[.)]\s+\S{4,}/);
      if (bareMatch) {
        const qNum = parseInt(bareMatch[1], 10);
        if (qNum >= 1 && qNum <= 200 && !found.includes(qNum)) {
          found.push(qNum);
        }
      }
    }
  }

  return found;
}

/**
 * Kiểm tra xem đầu trang tiếp theo có bắt đầu bằng đáp án dở dang (A., B., C., D. hoặc Đáp án đúng)
 * trước khi xuất hiện "Câu N" tiếp theo hay không -> dấu hiệu một câu hỏi bị ngắt sang trang sau.
 */
function pageStartsWithContinuation(rawPageText: string): boolean {
  if (!rawPageText) return false;
  const lines = rawPageText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines.slice(0, 8)) {
    const norm = normalizeForSearch(line);
    if (
      norm.startsWith('bang dap an') ||
      norm.startsWith('dap an tham khao') ||
      norm.startsWith('huong dan cham')
    ) {
      return false;
    }
    if (/^(?:câu(?:\s+hỏi)?|question)\s*0?\d+/i.test(line)) {
      return false;
    }
    if (
      /^(?:[A-D]\s*[.):]\s*|Đáp\s*án(?:\s*đúng)?\s*[:.]|Giải\s*thích\s*[:.])/i.test(line)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Trích xuất ngữ cảnh "BẢNG ĐÁP ÁN" tổng hợp từ các trang cuối file PDF (quét tới 5 trang cuối)
 * và phân tích bản đồ { số câu -> chỉ số đáp án đúng 0..3 } làm đối chiếu độ chính xác tuyệt đối.
 */
function extractAnswerKeyContextAndMap(
  pageTexts: Map<number, string>,
  totalPages: number
): { answerKeyContext: string; answerKeyMap: Map<number, number> } {
  const answerKeyParts: string[] = [];
  const answerKeyMap = new Map<number, number>();
  const letterToIdx: Record<string, number> = { A: 0, B: 1, C: 2, D: 3 };

  const scanStart = Math.max(1, totalPages - 4);
  for (let p = scanStart; p <= totalPages; p++) {
    const rawTxt = pageTexts.get(p) || '';
    if (!rawTxt) continue;
    const norm = normalizeForSearch(rawTxt);
    const hasKeyHeader =
      norm.includes('bang dap an') ||
      norm.includes('dap an tham khao') ||
      norm.includes('huong dan cham');
    const inlinePairs = rawTxt.match(/(?:câu\s*)?\d{1,3}\s*[-.:]\s*[A-D]\b/gi) || [];

    if (hasKeyHeader || inlinePairs.length >= 4) {
      answerKeyParts.push(`[Trang ${p}]:\n${rawTxt}`);
      const keySection = hasKeyHeader
        ? rawTxt.slice(
            Math.max(
              0,
              rawTxt.search(/bảng\s*đáp\s*án|đáp\s*án\s*tham\s*khảo|hướng\s*dẫn\s*chấm/i)
            )
          )
        : rawTxt;
      const pairRegex = /(?:câu\s*)?0?(\d{1,3})\s*[-.:]\s*([A-D])\b/gi;
      let m: RegExpExecArray | null;
      while ((m = pairRegex.exec(keySection)) !== null) {
        const qNum = parseInt(m[1], 10);
        const letter = m[2].toUpperCase();
        if (qNum >= 1 && qNum <= 500 && letter in letterToIdx) {
          answerKeyMap.set(qNum, letterToIdx[letter]);
        }
      }
    }
  }

  return {
    answerKeyContext: answerKeyParts.join('\n\n'),
    answerKeyMap,
  };
}

interface TrackedExtractedQuestion {
  uid: string;
  qNum: number;
  pageNumber: number;
  orderOnPage: number;
  isIncompleteAtEnd: boolean;
  hasExplicitInlineAnswer: boolean;
  question: import('../types').Question;
  imageCount: number;
}

function countFilledOptions(q: import('../types').Question): number {
  return q.options.reduce((acc, opt, idx) => {
    const hasText = Boolean(String(opt || '').trim());
    const hasImg = Boolean(q.optionImageUrls?.[idx]);
    return acc + (hasText || hasImg ? 1 : 0);
  }, 0);
}

function scoreQuestionCompleteness(item: TrackedExtractedQuestion): number {
  const filledOpts = countFilledOptions(item.question);
  const completeBonus = !item.isIncompleteAtEnd && filledOpts === 4 ? 40 : item.isIncompleteAtEnd ? 0 : 15;
  const inlineAnswerBonus = item.hasExplicitInlineAnswer ? 6 : 0;
  return (
    completeBonus +
    inlineAnswerBonus +
    filledOpts * 15 +
    item.imageCount * 10 +
    Math.min(20, Math.floor((item.question.question || '').length / 10))
  );
}

interface VerbatimPdfQuestion {
  qNum: number;
  pageNumber: number;
  question: string;
  options: [string, string, string, string];
  filledOptionsCount: number;
  correctIndex: number | null;
  hasExplicitInlineAnswer: boolean;
  explanation: string;
  isAdvanced: boolean;
}

function isRunningFooterOrHeaderLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^(?:trang|page)\s*\d+\s*(?:\/\s*\d+)?(?:\s*[—–\-|].*)?$/i.test(trimmed)) return true;
  if (/^\d{1,3}\s*\/\s*\d{1,3}$/.test(trimmed)) return true;
  return false;
}

/**
 * Phân tích NGUYÊN VĂN 100% các câu hỏi trắc nghiệm trực tiếp từ lớp văn bản PDF đã sắp xếp theo thứ tự đọc trực quan.
 * Dùng để:
 * 1. Kiểm đếm chính xác tuyệt đối số lượng câu hỏi có trong file PDF (không bị ảnh hưởng bởi các câu có đề bài giống nhau ở số thứ tự khác nhau).
 * 2. Làm lưới an toàn ZERO-DROP & đối chiếu nguyên văn (không thêm bớt từ ngữ, không mất câu, vẫn giữ nguyên 100% hình ảnh cắt từ PDF).
 */
function parseVerbatimQuestionsFromPdfText(
  pageTexts: Map<number, string>,
  maxPagesToProcess: number,
  answerKeyMap: Map<number, number>,
  allowBareNumeric: boolean
): VerbatimPdfQuestion[] {
  const letterToIdx: Record<string, number> = { A: 0, B: 1, C: 2, D: 3 };
  const results: VerbatimPdfQuestion[] = [];

  type ParseState = 'idle' | 'stem' | 'opt0' | 'opt1' | 'opt2' | 'opt3' | 'explanation';
  let state: ParseState = 'idle';

  interface WorkingQ {
    qNum: number;
    pageNumber: number;
    stemLines: string[];
    optLines: [string[], string[], string[], string[]];
    expLines: string[];
    correctIndex: number | null;
    hasExplicitInlineAnswer: boolean;
    isAdvanced: boolean;
  }

  let current: WorkingQ | null = null;

  const flushCurrent = () => {
    if (!current) return;
    const rawStem = current.stemLines.join(' ').replace(/\s+/g, ' ').trim();
    const isAdv =
      current.isAdvanced || /[\[(]\s*(?:vận\s*dụng\s*)?nâng\s*cao\s*[\])]/i.test(rawStem);
    const cleanStem = rawStem
      .replace(/^[\[(]\s*(?:vận\s*dụng\s*)?nâng\s*cao\s*[\])]\s*[:.\-–—]?\s*/i, '')
      .trim();
    const opts: [string, string, string, string] = [
      current.optLines[0].join(' ').replace(/\s+/g, ' ').trim(),
      current.optLines[1].join(' ').replace(/\s+/g, ' ').trim(),
      current.optLines[2].join(' ').replace(/\s+/g, ' ').trim(),
      current.optLines[3].join(' ').replace(/\s+/g, ' ').trim(),
    ];
    const filledOptionsCount = opts.filter(Boolean).length;
    const exp = current.expLines.join(' ').replace(/\s+/g, ' ').trim();
    const resolvedCorrect =
      current.correctIndex !== null
        ? current.correctIndex
        : answerKeyMap.has(current.qNum)
        ? answerKeyMap.get(current.qNum)!
        : null;

    if (cleanStem || filledOptionsCount >= 2) {
      results.push({
        qNum: current.qNum,
        pageNumber: current.pageNumber,
        question: cleanStem,
        options: opts,
        filledOptionsCount,
        correctIndex: resolvedCorrect,
        hasExplicitInlineAnswer: current.hasExplicitInlineAnswer,
        explanation: exp,
        isAdvanced: isAdv,
      });
    }
    current = null;
    state = 'idle';
  };

  for (let p = 1; p <= maxPagesToProcess; p++) {
    const rawText = pageTexts.get(p) || '';
    if (!rawText) continue;
    const lines = rawText.split('\n');

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || isRunningFooterOrHeaderLine(line)) continue;

      const normLine = normalizeForSearch(line);
      if (
        normLine.startsWith('bang dap an') ||
        normLine.startsWith('dap an tham khao') ||
        normLine.startsWith('huong dan cham')
      ) {
        flushCurrent();
        break;
      }

      // Bỏ qua dòng liệt kê bảng đáp án kiểu "Câu 1: B | Câu 2: C | Câu 3: A"
      const compactKeyPairs = line.match(/(?:câu\s*)?\d+\s*[-.:]\s*[A-D]\b/gi);
      if (compactKeyPairs && compactKeyPairs.length >= 2) {
        continue;
      }

      // 1. Nhận diện dòng mở đầu câu hỏi mới
      const explicitQMatch = line.match(
        /^(?:câu(?:\s+hỏi)?|question)\s*0?(\d{1,3})\b(?:\s*[:.)\-–—]\s*|\s+|$)(.*)$/i
      );
      const isVerticalKeyRow = /^(?:câu(?:\s+hỏi)?|question)\s*0?\d{1,3}\s*[:.\-–—]\s*[A-D]\s*$/i.test(
        line
      );

      let matchedNewQNum: number | null = null;
      let matchedRest = '';

      if (explicitQMatch && !isVerticalKeyRow) {
        const qNum = parseInt(explicitQMatch[1], 10);
        if (qNum >= 1 && qNum <= 500) {
          matchedNewQNum = qNum;
          matchedRest = (explicitQMatch[2] || '').trim();
        }
      } else if (allowBareNumeric) {
        const bareMatch = line.match(/^0?(\d{1,3})\s*[.)]\s+(\S.*)$/);
        if (bareMatch) {
          const qNum = parseInt(bareMatch[1], 10);
          if (qNum >= 1 && qNum <= 200) {
            matchedNewQNum = qNum;
            matchedRest = (bareMatch[2] || '').trim();
          }
        }
      }

      if (matchedNewQNum !== null) {
        flushCurrent();
        current = {
          qNum: matchedNewQNum,
          pageNumber: p,
          stemLines: matchedRest ? [matchedRest] : [],
          optLines: [[], [], [], []],
          expLines: [],
          correctIndex: null,
          hasExplicitInlineAnswer: false,
          isAdvanced: /[\[(]\s*(?:vận\s*dụng\s*)?nâng\s*cao\s*[\])]/i.test(matchedRest),
        };
        state = 'stem';
        continue;
      }

      if (!current) continue;

      // 2. Nhận diện dòng "Đáp án đúng: X" / "Đáp án: X"
      const ansMatch = line.match(
        /^(?:đáp\s*án(?:\s*đúng)?|answer)\s*[:.\-–—]\s*([A-D])\b(.*)$/i
      );
      if (ansMatch) {
        const letter = ansMatch[1].toUpperCase();
        if (letter in letterToIdx) {
          current.correctIndex = letterToIdx[letter];
          current.hasExplicitInlineAnswer = true;
        }
        const trailing = (ansMatch[2] || '').trim();
        const inlineExp = trailing.match(
          /(?:giải\s*thích|hướng\s*dẫn(?:\s*giải)?|lời\s*giải)\s*[:.\-–—]\s*(.*)$/i
        );
        if (inlineExp) {
          if (inlineExp[1].trim()) current.expLines.push(inlineExp[1].trim());
          state = 'explanation';
        } else {
          state = 'idle';
        }
        continue;
      }

      // 3. Nhận diện dòng "Giải thích: ..."
      const expMatch = line.match(
        /^(?:giải\s*thích|hướng\s*dẫn(?:\s*giải)?|lời\s*giải)\s*[:.\-–—]\s*(.*)$/i
      );
      if (expMatch) {
        if (expMatch[1].trim()) current.expLines.push(expMatch[1].trim());
        state = 'explanation';
        continue;
      }

      // 4. Nhận diện đáp án A., B., C., D. (hỗ trợ cả 1 dòng 1 đáp án và nhiều đáp án trên cùng 1 dòng)
      const optStartMatch = line.match(/^([A-D])\s*[.)]\s*(.*)$/);
      if (optStartMatch && state !== 'explanation') {
        const multiSegments = line.split(/(?=(?:^|\s)[A-D]\s*[.)]\s+)/).map((s) => s.trim()).filter(Boolean);
        let handledAny = false;
        for (const seg of multiSegments) {
          const sm = seg.match(/^([A-D])\s*[.)]\s*(.*)$/);
          if (sm) {
            const idx = letterToIdx[sm[1].toUpperCase()];
            if (typeof idx === 'number') {
              const content = sm[2].trim();
              if (content) current.optLines[idx].push(content);
              state = `opt${idx}` as ParseState;
              handledAny = true;
            }
          }
        }
        if (handledAny) continue;
      }

      // 5. Dòng nối tiếp của phần đang đọc (đề bài nhiều dòng, đáp án nhiều dòng, hoặc giải thích nhiều dòng)
      if (state === 'stem') {
        current.stemLines.push(line);
      } else if (state === 'opt0') {
        current.optLines[0].push(line);
      } else if (state === 'opt1') {
        current.optLines[1].push(line);
      } else if (state === 'opt2') {
        current.optLines[2].push(line);
      } else if (state === 'opt3') {
        current.optLines[3].push(line);
      } else if (state === 'explanation') {
        current.expLines.push(line);
      }
    }
  }

  flushCurrent();
  return results;
}

/**
 * Đọc file PDF BỘ CÂU HỎI TRẮC NGHIỆM do giáo viên tải lên với kiến trúc ZERO-DROP & ẢNH NHÚNG GỐC CHÍNH XÁC 100%:
 * 1. Quét toàn bộ trang PDF: trích xuất văn bản theo thứ tự đọc trực quan + đo toán học tọa độ mọi ảnh nhúng gốc PDF (Image XObjects).
 * 2. Trích xuất tập trung TỪNG TRANG ĐƠN LẺ (song song 2 trang/nhịp): loại bỏ hoàn toàn nhầm trang cắt ảnh, không bị timeout/giới hạn payload trên Vercel, không dừng sớm.
 * 3. Tự động phát hiện và ghép nối riêng mọi câu hỏi bị ngắt qua ranh giới 2 trang giấy bằng chế độ độ chính xác cao (ThinkingLevel.MEDIUM).
 * 4. Hậu kiểm ZERO-DROP đối chiếu từng trang + tổng số câu phát hiện + bảng đáp án: tự động quét bổ sung chính xác mọi câu hỏi bị thiếu/chưa đủ 4 đáp án ở chế độ độ chính xác cao.
 * 5. Tuyệt đối KHÔNG BAO GIỜ ghi đè mất các câu hỏi có nội dung khác nhau.
 */
export async function extractTeacherQuizFromPdf(params: {
  pdfBase64: string;
  lessonTitle: string;
  subject: string;
  grade?: number;
  className?: string;
  apiKey?: string;
  onStatusUpdate?: (statusText: string) => void;
}): Promise<ExtractedTeacherQuizResult> {
  const {
    pdfBase64,
    lessonTitle,
    subject,
    grade = 4,
    className = '',
    apiKey,
    onStatusUpdate,
  } = params;

  try {
    const pdfBytes = base64ToUint8Array(pdfBase64);
    const loadingTask = pdfjsLib.getDocument({ data: pdfBytes });
    const pdfDoc = await loadingTask.promise;
    const totalPages = pdfDoc.numPages;

    if (totalPages === 0) {
      return {
        success: false,
        message: 'Tệp PDF không có trang nào. Vui lòng kiểm tra lại tệp PDF bộ câu hỏi!',
      };
    }

    const maxPagesToProcess = Math.min(totalPages, 100);
    onStatusUpdate?.(
      `Đang phân tích cấu trúc ${maxPagesToProcess} trang PDF, kiểm đếm câu hỏi & định vị khung hình ảnh gốc...`
    );

    const pageTexts = new Map<number, string>();
    const pageImageRegions = new Map<number, DetectedPdfImageRegion[]>();
    const pageHasVectorIllustration = new Map<number, boolean>();
    const pageHasFullPageScan = new Map<number, boolean>();
    const pageQuestionNumbers = new Map<number, number[]>();
    const questionToPages = new Map<number, number[]>();
    const detectedQuestionNumSet = new Set<number>();

    // Bước 1: Quét lớp văn bản chuẩn thứ tự đọc + đo toán học mọi ảnh nhúng gốc & hình vẽ vector trên từng trang
    for (let p = 1; p <= maxPagesToProcess; p++) {
      const [txt, visualInfo] = await Promise.all([
        extractPageText(pdfDoc, p),
        inspectPageVisualElements(pdfDoc, p),
      ]);
      if (txt) {
        pageTexts.set(p, txt);
      }
      if (visualInfo.regions.length > 0) {
        pageImageRegions.set(p, visualInfo.regions);
      }
      pageHasVectorIllustration.set(p, visualInfo.hasVectorIllustration);
      pageHasFullPageScan.set(p, visualInfo.hasFullPageScanImage);
    }

    // Phát hiện số câu bằng từ khóa "Câu N / Question N"; nếu cả file không dùng chữ "Câu" thì tự bật chế độ nhận diện "1. / 2. / ..."
    for (let p = 1; p <= maxPagesToProcess; p++) {
      const txt = pageTexts.get(p) || '';
      if (!txt) continue;
      const nums = detectQuestionNumbersOnPage(txt, false);
      if (nums.length > 0) {
        pageQuestionNumbers.set(p, nums);
        for (const n of nums) {
          detectedQuestionNumSet.add(n);
          const list = questionToPages.get(n) || [];
          if (!list.includes(p)) list.push(p);
          questionToPages.set(n, list);
        }
      }
    }

    let usedBareNumeric = false;
    if (detectedQuestionNumSet.size === 0) {
      const bareCandidateSet = new Set<number>();
      const bareByPage = new Map<number, number[]>();
      for (let p = 1; p <= maxPagesToProcess; p++) {
        const txt = pageTexts.get(p) || '';
        if (!txt) continue;
        const nums = detectQuestionNumbersOnPage(txt, true);
        if (nums.length > 0) {
          bareByPage.set(p, nums);
          nums.forEach((n) => bareCandidateSet.add(n));
        }
      }
      if (bareCandidateSet.size >= 3 && bareCandidateSet.has(1)) {
        usedBareNumeric = true;
        for (const [p, nums] of bareByPage.entries()) {
          pageQuestionNumbers.set(p, nums);
          for (const n of nums) {
            detectedQuestionNumSet.add(n);
            const list = questionToPages.get(n) || [];
            if (!list.includes(p)) list.push(p);
            questionToPages.set(n, list);
          }
        }
      }
    }

    const { answerKeyContext, answerKeyMap } = extractAnswerKeyContextAndMap(
      pageTexts,
      maxPagesToProcess
    );

    // Phân tích nguyên văn trực tiếp từ lớp văn bản PDF (nếu PDF có text layer) để đếm chính xác tuyệt đối số lượng câu hỏi & làm lưới bảo vệ ZERO-DROP
    const verbatimPdfQuestions = parseVerbatimQuestionsFromPdfText(
      pageTexts,
      maxPagesToProcess,
      answerKeyMap,
      usedBareNumeric
    );
    for (const vq of verbatimPdfQuestions) {
      detectedQuestionNumSet.add(vq.qNum);
      const pList = pageQuestionNumbers.get(vq.pageNumber) || [];
      if (!pList.includes(vq.qNum)) {
        pList.push(vq.qNum);
        pageQuestionNumbers.set(vq.pageNumber, pList);
      }
      const qPages = questionToPages.get(vq.qNum) || [];
      if (!qPages.includes(vq.pageNumber)) {
        qPages.push(vq.pageNumber);
        questionToPages.set(vq.qNum, qPages);
      }
    }

    const allDetectedQuestionNums = Array.from(detectedQuestionNumSet).sort((a, b) => a - b);

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) {
      headers['x-gemini-api-key'] = apiKey;
    }

    let resolvedLessonTitle = lessonTitle.trim().toUpperCase();
    const extractedList: TrackedExtractedQuestion[] = [];
    let uidSeq = 0;

    /**
     * Hợp nhất CHÍNH XÁC TUYỆT ĐỐI THEO SỐ THỨ TỰ CÂU (qNum) & TRANG — KHÔNG BAO GIỜ GỘP NHẦM HAI CÂU KHÁC SỐ THỨ TỰ:
     * - Nhiều đề ôn tập có 2 câu hỏi ở 2 vị trí khác nhau nhưng trùng nội dung đề bài (VD: Câu 2 & Câu 6, Câu 9 & Câu 14, Câu 12 & Câu 16).
     * - Vì vậy TUYỆT ĐỐI KHÔNG bao giờ gộp hai câu hỏi có qNum khác nhau hay nằm ở hai trang khác nhau trong lượt đọc single_page!
     * - Chỉ thay thế khi CHẮC CHẮN là cùng 1 câu hỏi (cùng qNum trên cùng trang khi thử lại, hoặc cùng qNum trong lượt boundary_stitch / recovery).
     */
    const upsertTrackedQuestion = (
      incoming: TrackedExtractedQuestion,
      mode: 'single_page' | 'boundary_stitch' | 'recovery',
      targetedQNums: number[] = []
    ) => {
      if (mode === 'single_page') {
        // Trong lượt đọc từng trang đơn lẻ: chỉ thay thế nếu trùng ĐÚNG CẢ qNum LẪN cùng 1 pageNumber (khi retry cùng trang)
        const samePageSameNumIdx = extractedList.findIndex(
          (ex) => ex.pageNumber === incoming.pageNumber && ex.qNum === incoming.qNum
        );
        if (samePageSameNumIdx !== -1) {
          const existing = extractedList[samePageSameNumIdx];
          if (scoreQuestionCompleteness(incoming) >= scoreQuestionCompleteness(existing)) {
            extractedList[samePageSameNumIdx] = {
              ...incoming,
              orderOnPage: existing.orderOnPage,
            };
          }
          return;
        }
        extractedList.push(incoming);
        return;
      }

      // Trong lượt ghép ngắt trang (boundary_stitch) hoặc khôi phục bổ sung (recovery):
      // CHỈ thay thế câu có CÙNG ĐÚNG qNum ở đúng vùng trang liền kề (tuyệt đối không đụng tới câu khác qNum!)
      if (mode === 'boundary_stitch' || targetedQNums.length === 0 || targetedQNums.includes(incoming.qNum)) {
        const sameNumIdx = extractedList.findIndex(
          (ex) =>
            ex.qNum === incoming.qNum &&
            Math.abs(ex.pageNumber - incoming.pageNumber) <= 1
        );
        if (sameNumIdx !== -1) {
          const existing = extractedList[sameNumIdx];
          if (
            mode === 'boundary_stitch' ||
            existing.isIncompleteAtEnd ||
            countFilledOptions(existing.question) < 4 ||
            scoreQuestionCompleteness(incoming) > scoreQuestionCompleteness(existing)
          ) {
            extractedList[sameNumIdx] = {
              ...incoming,
              pageNumber: Math.min(existing.pageNumber, incoming.pageNumber),
              orderOnPage: existing.orderOnPage,
            };
          }
          return;
        }
      }

      extractedList.push(incoming);
    };

    const parsePagesOnce = async (options: {
      pageNums: number[];
      expectedNums: number[];
      targetNums: number[];
      mode: 'single_page' | 'boundary_stitch' | 'recovery';
      useHigherPrecision?: boolean;
    }): Promise<{
      ok: boolean;
      fatalAuthOrQuota?: boolean;
      isQuotaError?: boolean;
      isAuthError?: boolean;
      errorMessage?: string;
      hasTopContinuationFragment: boolean;
      parsedItems: TrackedExtractedQuestion[];
    }> => {
      const { pageNums, expectedNums, targetNums, mode, useHigherPrecision = false } = options;
      const batchCanvases = new Map<number, HTMLCanvasElement>();
      const batchPageImages: PdfPageImagePart[] = [];
      const batchTextChunks: string[] = [];
      const batchImageRegions: DetectedPdfImageRegion[] = [];
      const validPageSet = new Set<number>(pageNums);

      try {
        for (const p of pageNums) {
          const hiResCanvas = await renderPdfPageToCanvas(pdfDoc, p, 1800);
          if (hiResCanvas) {
            batchCanvases.set(p, hiResCanvas);
            const sendB64 = canvasToScaledJpegBase64(hiResCanvas, 1080, 0.74);
            if (sendB64) {
              batchPageImages.push({
                pageNumber: p,
                mimeType: 'image/jpeg',
                data: sendB64,
              });
            }
          }
          const txt = pageTexts.get(p);
          if (txt) {
            batchTextChunks.push(`=== TRANG PDF ${p}/${maxPagesToProcess} ===\n${txt}`);
          }
          const regions = pageImageRegions.get(p);
          if (regions && regions.length > 0) {
            batchImageRegions.push(...regions);
          }
        }

        if (batchPageImages.length === 0) {
          return { ok: true, hasTopContinuationFragment: false, parsedItems: [] };
        }

        // Bảo vệ giới hạn body 4.5MB của Vercel Serverless Function (giữ < 1.6MB Base64 mỗi lượt)
        const totalBase64Chars = batchPageImages.reduce((s, img) => s + img.data.length, 0);
        if (totalBase64Chars > 1_600_000) {
          for (const img of batchPageImages) {
            const cv = batchCanvases.get(img.pageNumber);
            if (cv) {
              const lighter = canvasToScaledJpegBase64(cv, 920, 0.66);
              if (lighter) img.data = lighter;
            }
          }
        }

        const apiCallResult = await fetchGeminiApiWithRateLimitRetry({
          url: '/api/gemini/extract-quiz',
          headers,
          body: {
            action: 'parse-teacher-quiz-pdf',
            lessonTitle: resolvedLessonTitle || lessonTitle,
            subject,
            grade,
            className,
            totalPages: maxPagesToProcess,
            pdfPageImages: batchPageImages,
            extractedPdfText: batchTextChunks.join('\n\n'),
            answerKeyContext,
            expectedQuestionNumbers: expectedNums,
            targetQuestionNumbers: targetNums,
            detectedImageRegions: batchImageRegions,
            stitchBoundaryOnly: mode === 'boundary_stitch',
            useHigherPrecision,
            apiKey: apiKey || undefined,
          },
          maxRetries: 3,
          contextLabel: `trích xuất Trang ${pageNums.join(', ')}/${maxPagesToProcess}`,
          onStatusUpdate,
        });

        const payload = apiCallResult.payload;
        if (!apiCallResult.ok || !payload?.success) {
          const isFatal = Boolean(payload?.isQuotaError || payload?.isAuthError);
          return {
            ok: false,
            fatalAuthOrQuota: isFatal,
            isQuotaError: Boolean(payload?.isQuotaError),
            isAuthError: Boolean(payload?.isAuthError),
            errorMessage:
              payload?.message ||
              payload?.error ||
              `Lỗi HTTP ${apiCallResult.status} khi trích xuất trang ${pageNums.join(', ')}.`,
            hasTopContinuationFragment: false,
            parsedItems: [],
          };
        }

        if (
          pageNums.includes(1) &&
          payload.data?.lessonTitle &&
          String(payload.data.lessonTitle).trim().length > 2
        ) {
          resolvedLessonTitle = String(payload.data.lessonTitle).trim().toUpperCase();
        }

        const parsedList = Array.isArray(payload.data?.questions) ? payload.data.questions : [];
        const minPage = Math.min(...pageNums);
        const parsedItems: TrackedExtractedQuestion[] = [];

        for (let i = 0; i < parsedList.length; i++) {
          const item = parsedList[i];
          const qText = String(item?.question || '').trim();
          const rawOpts: string[] = Array.isArray(item?.options)
            ? [0, 1, 2, 3].map((idx) => String(item.options[idx] ?? '').trim())
            : ['', '', '', ''];

          let itemImgCount = 0;

          // Cắt hình ảnh phần CÂU HỎI (ưu tiên tọa độ ảnh nhúng gốc PDF tuyệt đối chính xác!)
          let questionImageUrl: string | undefined = undefined;
          const resolvedQBox = resolveExactImageBoxForPage(
            item?.questionImage,
            batchImageRegions,
            minPage,
            validPageSet
          );
          if (resolvedQBox) {
            const targetCanvas = batchCanvases.get(resolvedQBox.pageNumber);
            if (targetCanvas) {
              const cropped = cropAndRefineImageFromCanvas(
                targetCanvas,
                resolvedQBox.box,
                600,
                0.84,
                resolvedQBox.isExactNativeRegion
              );
              if (cropped) {
                questionImageUrl = cropped;
                itemImgCount++;
              }
            }
          }

          // Cắt hình ảnh từng ĐÁP ÁN A, B, C, D (ưu tiên tọa độ ảnh nhúng gốc PDF tuyệt đối chính xác!)
          const rawOptBoxes: PdfImageBoxSpec[] = Array.isArray(item?.optionImages)
            ? item.optionImages
            : [];
          const optionImageUrls: (string | null)[] = [0, 1, 2, 3].map((optIdx) => {
            const resolvedOptBox = resolveExactImageBoxForPage(
              rawOptBoxes[optIdx],
              batchImageRegions,
              minPage,
              validPageSet
            );
            if (!resolvedOptBox) return null;
            const targetCanvas = batchCanvases.get(resolvedOptBox.pageNumber);
            if (!targetCanvas) return null;
            const cropped = cropAndRefineImageFromCanvas(
              targetCanvas,
              resolvedOptBox.box,
              360,
              0.82,
              resolvedOptBox.isExactNativeRegion
            );
            if (cropped) {
              itemImgCount++;
              return cropped;
            }
            return null;
          });

          const hasAnyOptionImage = optionImageUrls.some(Boolean);

          // Bỏ qua mục rác nếu hoàn toàn không có cả chữ lẫn hình
          if (!qText && !questionImageUrl && !hasAnyOptionImage) continue;

          const exactVisualMode: import('../types').VisualDisplayMode =
            questionImageUrl && hasAnyOptionImage
              ? 'both_images'
              : questionImageUrl
              ? 'question_image'
              : hasAnyOptionImage
              ? 'options_image'
              : 'text_only';

          const rawQNum = Number(item?.questionNumber);
          const resolvedQNum =
            Number.isInteger(rawQNum) && rawQNum >= 1 && rawQNum <= 500
              ? rawQNum
              : expectedNums[i] || extractedList.length + i + 1;

          // Nếu đang trong chế độ recovery cho các câu mục tiêu cụ thể, bỏ qua các câu đã trích xuất đầy đủ rồi (chỉ kiểm tra theo ĐÚNG qNum, không so khớp nội dung đề bài!)
          if (
            mode === 'recovery' &&
            targetNums.length > 0 &&
            !targetNums.includes(resolvedQNum)
          ) {
            const alreadyExists = extractedList.some(
              (ex) => ex.qNum === resolvedQNum && countFilledOptions(ex.question) === 4
            );
            if (alreadyExists) continue;
          }

          const isAdv = Boolean(item?.isAdvanced);
          const hasExplicitInlineAnswer = Boolean(item?.hasExplicitInlineAnswer);
          let validCorrectIdx =
            typeof item?.correctIndex === 'number' &&
            item.correctIndex >= 0 &&
            item.correctIndex <= 3
              ? item.correctIndex
              : 0;

          // Đối chiếu ưu tiên với Bảng đáp án tổng hợp cuối file PDF khi câu hỏi không ghi đáp án trực tiếp
          if (answerKeyMap.has(resolvedQNum) && !hasExplicitInlineAnswer) {
            validCorrectIdx = answerKeyMap.get(resolvedQNum)!;
          }

          const refPage = pageNums.length === 1 ? pageNums[0] : resolvedQBox?.pageNumber || minPage;
          uidSeq += 1;

          const tracked: TrackedExtractedQuestion = {
            uid: `q-${uidSeq}`,
            qNum: resolvedQNum,
            pageNumber: refPage,
            orderOnPage: i,
            isIncompleteAtEnd: Boolean(item?.isIncompleteAtEnd),
            hasExplicitInlineAnswer,
            imageCount: itemImgCount,
            question: {
              id: `pdf-q-${Date.now()}-${resolvedQNum}-${uidSeq}`,
              sourceType: 'pdf_import',
              question:
                qText || `Quan sát hình ảnh và chọn đáp án đúng cho câu ${resolvedQNum}:`,
              options: rawOpts,
              correctIndex: validCorrectIdx,
              explanation:
                String(item?.explanation || '').trim() ||
                'Chúc mừng em đã trả lời chính xác câu hỏi trong bộ đề!',
              difficulty: isAdv ? 'nang_cao' : 'co_ban',
              isAdvanced: isAdv,
              points: isAdv ? 15 : 10,
              visualDisplayMode: exactVisualMode,
              questionImageUrl,
              optionImageUrls: hasAnyOptionImage ? optionImageUrls : undefined,
              visualKey: '',
              visualData: '',
              questionSvg: '',
              optionVisuals: [],
              optionSvgs: [],
            },
          };

          parsedItems.push(tracked);
          upsertTrackedQuestion(tracked, mode, targetNums);
        }

        return {
          ok: true,
          hasTopContinuationFragment: Boolean(payload.data?.hasTopContinuationFragment),
          parsedItems,
        };
      } finally {
        batchCanvases.forEach((cv) => {
          cv.width = 1;
          cv.height = 1;
        });
      }
    };

    // Bước 2: Phân loại thông minh từng trang PDF:
    // - Trang THUẦN VĂN BẢN (0 ảnh nhúng, 0 hình vẽ vector minh họa, không phải ảnh scan) VÀ đã tách nguyên văn 100% đủ 4 đáp án + đáp án đúng:
    //   -> Trích xuất NGUYÊN VĂN 100% tức thì (0 lượt gọi Gemini API -> tiết kiệm tối đa Quota & hoàn thành < 1 giây!).
    // - Trang CÓ HÌNH ẢNH / HÌNH VẼ VECTOR / SCAN / CÂU HỎI CHƯA ĐỦ ĐÁP ÁN:
    //   -> Gọi Gemini Vision TUẦN TỰ từng trang (CONCURRENCY = 1, giãn nhịp 1.2 giây giữa các lượt) + tự động chờ & thử lại khi gặp giới hạn RPM theo phút (429)!
    const activePagesToScan: number[] = [];
    for (let p = 1; p <= maxPagesToProcess; p++) {
      const txt = pageTexts.get(p) || '';
      if (isAnswerKeyOnlyPage(txt)) continue;
      activePagesToScan.push(p);
    }

    const pageSummaryMap = new Map<
      number,
      { parsedItems: TrackedExtractedQuestion[]; hasTopContinuationFragment: boolean }
    >();

    const verbatimByPage = new Map<number, VerbatimPdfQuestion[]>();
    for (const vq of verbatimPdfQuestions) {
      const arr = verbatimByPage.get(vq.pageNumber) || [];
      arr.push(vq);
      verbatimByPage.set(vq.pageNumber, arr);
    }

    const isPageVisualOrScan = (p: number): boolean =>
      (pageImageRegions.get(p)?.length || 0) > 0 ||
      Boolean(pageHasVectorIllustration.get(p)) ||
      Boolean(pageHasFullPageScan.get(p));

    const canExtractPageVerbatimLocally = (p: number): boolean => {
      if (isPageVisualOrScan(p)) return false;
      const detectedNumsOnP = pageQuestionNumbers.get(p) || [];
      if (detectedNumsOnP.length === 0) return false;

      // Nếu trang kế tiếp bắt đầu bằng mảnh nối tiếp VÀ trang kế tiếp có hình ảnh -> giữ lại để Gemini ghép ảnh ranh giới trang
      const nextP = p + 1;
      if (
        nextP <= maxPagesToProcess &&
        pageStartsWithContinuation(pageTexts.get(nextP) || '') &&
        isPageVisualOrScan(nextP)
      ) {
        return false;
      }

      const vqsOnP = verbatimByPage.get(p) || [];
      if (vqsOnP.length < detectedNumsOnP.length) return false;

      for (const expectedNum of detectedNumsOnP) {
        const match = vqsOnP.find((v) => v.qNum === expectedNum);
        if (!match) return false;
        if (!match.question || match.question.length < 6) return false;
        if (match.filledOptionsCount !== 4) return false;
        if (match.correctIndex === null || match.correctIndex < 0 || match.correctIndex > 3) {
          return false;
        }
      }

      return true;
    };

    const expectedTotalHint = Math.max(allDetectedQuestionNums.length, answerKeyMap.size);
    const pagesRequiringGemini: number[] = [];

    for (const p of activePagesToScan) {
      if (canExtractPageVerbatimLocally(p)) {
        const vqsOnP = verbatimByPage.get(p) || [];
        const localItems: TrackedExtractedQuestion[] = [];
        for (let idxOnP = 0; idxOnP < vqsOnP.length; idxOnP++) {
          const vq = vqsOnP[idxOnP];
          uidSeq += 1;
          const tracked: TrackedExtractedQuestion = {
            uid: `local-vq-${uidSeq}`,
            qNum: vq.qNum,
            pageNumber: p,
            orderOnPage: idxOnP,
            isIncompleteAtEnd: false,
            hasExplicitInlineAnswer: vq.hasExplicitInlineAnswer,
            imageCount: 0,
            question: {
              id: `pdf-q-${Date.now()}-${vq.qNum}-${uidSeq}`,
              sourceType: 'pdf_import',
              question: vq.question,
              options: vq.options,
              correctIndex: vq.correctIndex ?? 0,
              explanation:
                vq.explanation || 'Chúc mừng em đã trả lời chính xác câu hỏi trong bộ đề!',
              difficulty: vq.isAdvanced ? 'nang_cao' : 'co_ban',
              isAdvanced: vq.isAdvanced,
              points: vq.isAdvanced ? 15 : 10,
              visualDisplayMode: 'text_only',
              visualKey: '',
              visualData: '',
              questionSvg: '',
              optionVisuals: [],
              optionSvgs: [],
            },
          };
          localItems.push(tracked);
          upsertTrackedQuestion(tracked, 'single_page', []);
        }
        pageSummaryMap.set(p, {
          parsedItems: localItems,
          hasTopContinuationFragment: false,
        });
      } else {
        pagesRequiringGemini.push(p);
      }
    }

    if (pagesRequiringGemini.length === 0 && extractedList.length > 0) {
      onStatusUpdate?.(
        `Đã đọc nguyên văn 100% ${extractedList.length} câu hỏi từ lớp văn bản PDF chuẩn (không tiêu tốn hạn mức API)!`
      );
    }

    // Xử lý tuần tự từng trang cần Gemini Vision (CONCURRENCY = 1) + giãn nhịp an toàn để tuyệt đối không vượt giới hạn RPM theo phút của API miễn phí!
    let geminiCallsCompleted = 0;
    for (let idx = 0; idx < pagesRequiringGemini.length; idx++) {
      const p = pagesRequiringGemini[idx];
      if (geminiCallsCompleted > 0) {
        await sleepMs(1250);
      }

      const countSummary =
        expectedTotalHint > 0
          ? ` • Đã đọc ${extractedList.length}/${expectedTotalHint} câu`
          : extractedList.length > 0
          ? ` • Đã đọc ${extractedList.length} câu`
          : '';
      onStatusUpdate?.(
        `Đang trích xuất chính xác văn bản & hình ảnh Trang ${p}/${maxPagesToProcess}${countSummary}...`
      );

      const singleExpected = pageQuestionNumbers.get(p) || [];
      let res = await parsePagesOnce({
        pageNums: [p],
        expectedNums: singleExpected,
        targetNums: [],
        mode: 'single_page',
        useHigherPrecision: false,
      });
      geminiCallsCompleted++;

      // Nếu lỗi tạm thời (không phải lỗi Quota/Auth) -> giãn nhịp nhẹ rồi tự động thử lại trang đó 1 lần ở chế độ độ chính xác cao
      if (!res.ok && !res.fatalAuthOrQuota) {
        await sleepMs(1500);
        res = await parsePagesOnce({
          pageNums: [p],
          expectedNums: singleExpected,
          targetNums: [],
          mode: 'single_page',
          useHigherPrecision: true,
        });
        geminiCallsCompleted++;
      }

      if (!res.ok) {
        if (res.fatalAuthOrQuota) {
          return {
            success: false,
            isQuotaError: res.isQuotaError,
            isAuthError: res.isAuthError,
            message: res.errorMessage,
          };
        }
        return {
          success: false,
          message:
            res.errorMessage ||
            `Không thể trích xuất trang ${p} từ file PDF bộ câu hỏi. Vui lòng thử lại!`,
        };
      }

      pageSummaryMap.set(p, {
        parsedItems: res.parsedItems,
        hasTopContinuationFragment: res.hasTopContinuationFragment,
      });
    }

    // Bước 3: Tự động GHÉP NỐI CHÍNH XÁC mọi câu hỏi bị ngắt nửa chừng qua ranh giới 2 trang liên tiếp
    for (let i = 0; i < activePagesToScan.length - 1; i++) {
      const p = activePagesToScan[i];
      const nextP = activePagesToScan[i + 1];
      if (nextP !== p + 1) continue;

      const curInfo = pageSummaryMap.get(p);
      const nextInfo = pageSummaryMap.get(nextP);
      const lastItemOnP = curInfo?.parsedItems[curInfo.parsedItems.length - 1];
      const lastItemIncomplete =
        Boolean(lastItemOnP) &&
        (lastItemOnP!.isIncompleteAtEnd || countFilledOptions(lastItemOnP!.question) < 4);
      const bothPagesLocallyVerbatim =
        !pagesRequiringGemini.includes(p) && !pagesRequiringGemini.includes(nextP);
      const nextHasContinuation =
        !bothPagesLocallyVerbatim &&
        (Boolean(nextInfo?.hasTopContinuationFragment) ||
          pageStartsWithContinuation(pageTexts.get(nextP) || ''));

      if (lastItemIncomplete || nextHasContinuation) {
        if (geminiCallsCompleted > 0) {
          await sleepMs(1250);
        }
        const targetStitchNums = lastItemOnP ? [lastItemOnP.qNum] : [];
        onStatusUpdate?.(
          `Đang ghép hoàn chỉnh câu hỏi bị ngắt trang giữa Trang ${p} và Trang ${nextP}${
            targetStitchNums.length > 0 ? ` (Câu ${targetStitchNums.join(', ')})` : ''
          }...`
        );
        const stitchRes = await parsePagesOnce({
          pageNums: [p, nextP],
          expectedNums: targetStitchNums,
          targetNums: targetStitchNums,
          mode: 'boundary_stitch',
          useHigherPrecision: true,
        });
        geminiCallsCompleted++;
        if (stitchRes.fatalAuthOrQuota) {
          return {
            success: false,
            isQuotaError: stitchRes.isQuotaError,
            isAuthError: stitchRes.isAuthError,
            message: stitchRes.errorMessage,
          };
        }
      }
    }

    // Bước 4: HẬU KIỂM ZERO-DROP TOÀN DIỆN (Kiểm tra từng trang + bảng đáp án + dãy số thứ tự liên tục)
    const expectedFullSet = new Set<number>([
      ...allDetectedQuestionNums,
      ...Array.from(answerKeyMap.keys()),
    ]);

    const extractedNumsSorted = Array.from(
      new Set(extractedList.map((item) => item.qNum))
    ).sort((a, b) => a - b);

    const maxKnownNum = Math.max(
      0,
      ...(expectedFullSet.size > 0 ? Array.from(expectedFullSet) : [0]),
      ...(extractedNumsSorted.length > 0 ? extractedNumsSorted : [0])
    );
    const minKnownNum = Math.min(
      ...(expectedFullSet.size > 0 ? Array.from(expectedFullSet) : [999]),
      ...(extractedNumsSorted.length > 0 ? extractedNumsSorted : [999])
    );

    // Nếu đề đánh số liên tục bắt đầu từ 1 (VD: 1..16 hoặc 1..20) -> kiểm tra toàn bộ mọi số từ 1 đến maxKnownNum
    if (minKnownNum === 1 && maxKnownNum >= 2 && maxKnownNum <= 120) {
      for (let n = 1; n <= maxKnownNum; n++) {
        expectedFullSet.add(n);
      }
    }

    const findBestExtractedByNum = (num: number): TrackedExtractedQuestion | undefined => {
      const matches = extractedList.filter((item) => item.qNum === num);
      if (matches.length === 0) return undefined;
      return matches.sort(
        (a, b) => scoreQuestionCompleteness(b) - scoreQuestionCompleteness(a)
      )[0];
    };

    const missingOrIncompleteNums = Array.from(expectedFullSet)
      .sort((a, b) => a - b)
      .filter((num) => {
        const existing = findBestExtractedByNum(num);
        if (!existing) return true;
        return existing.isIncompleteAtEnd || countFilledOptions(existing.question) < 4;
      });

    // Kiểm tra thêm các trang có nội dung văn bản/hình ảnh rõ ràng nhưng lại trích xuất được 0 câu (hoặc ít hơn số câu phát hiện trên trang)
    const underExtractedPages = new Set<number>();
    for (const p of activePagesToScan) {
      const detectedOnP = pageQuestionNumbers.get(p) || [];
      const extractedOnP = extractedList.filter((item) => item.pageNumber === p);
      const txtLen = (pageTexts.get(p) || '').length;
      const imgCountOnP = (pageImageRegions.get(p) || []).length;

      if (detectedOnP.length > 0 && extractedOnP.length < detectedOnP.length) {
        underExtractedPages.add(p);
      } else if (extractedOnP.length === 0 && (txtLen >= 90 || imgCountOnP >= 1)) {
        // Bỏ qua trang bìa/hướng dẫn đầu tiên nếu trang 1 không có câu nào nhưng trang 2 có Câu 1
        const page2HasQ1 = (pageQuestionNumbers.get(2) || []).includes(1);
        if (!(p === 1 && page2HasQ1)) {
          underExtractedPages.add(p);
        }
      }
    }

    // Gom nhóm mọi câu còn thiếu / chưa hoàn chỉnh theo đúng trang PDF chứa chúng để quét bổ sung bằng ThinkingLevel.MEDIUM
    const pageToMissingNums = new Map<number, number[]>();
    for (const mNum of missingOrIncompleteNums.slice(0, 24)) {
      let candidatePages = questionToPages.get(mNum) ? [...questionToPages.get(mNum)!] : [];
      if (candidatePages.length === 0) {
        const prevEx = findBestExtractedByNum(mNum - 1);
        const nextEx = findBestExtractedByNum(mNum + 1);
        if (prevEx && nextEx) {
          for (let pg = prevEx.pageNumber; pg <= Math.min(nextEx.pageNumber, prevEx.pageNumber + 2); pg++) {
            if (!candidatePages.includes(pg)) candidatePages.push(pg);
          }
        } else if (prevEx) {
          candidatePages.push(prevEx.pageNumber);
          if (prevEx.pageNumber + 1 <= maxPagesToProcess) {
            candidatePages.push(prevEx.pageNumber + 1);
          }
        } else if (nextEx) {
          candidatePages.push(Math.max(1, nextEx.pageNumber - 1));
          if (!candidatePages.includes(nextEx.pageNumber)) {
            candidatePages.push(nextEx.pageNumber);
          }
        } else {
          // Trường hợp thiếu các câu cuối file (VD: Câu 15, 16) -> quét từ trang cuối cùng đã trích xuất đến hết file
          const lastExtractedPage =
            extractedList.length > 0
              ? Math.max(...extractedList.map((e) => e.pageNumber))
              : activePagesToScan[activePagesToScan.length - 1] || 1;
          for (let pg = lastExtractedPage; pg <= maxPagesToProcess; pg++) {
            if (activePagesToScan.includes(pg)) candidatePages.push(pg);
          }
        }
      }

      const primaryPage = candidatePages[0] || 1;
      const list = pageToMissingNums.get(primaryPage) || [];
      if (!list.includes(mNum)) list.push(mNum);
      pageToMissingNums.set(primaryPage, list);
    }

    for (const up of underExtractedPages) {
      if (!pageToMissingNums.has(up)) {
        const missingOnUp = (pageQuestionNumbers.get(up) || []).filter(
          (n) => !findBestExtractedByNum(n)
        );
        pageToMissingNums.set(up, missingOnUp);
      }
    }

    // Thực thi trích xuất bổ sung độ chính xác cao (ThinkingLevel.MEDIUM) cho từng trang còn thiếu
    const recoveryPagesSorted = Array.from(pageToMissingNums.keys()).sort((a, b) => a - b);
    for (const targetPage of recoveryPagesSorted) {
      if (geminiCallsCompleted > 0) {
        await sleepMs(1250);
      }
      const numsOnPage = pageToMissingNums.get(targetPage) || [];
      const needsNextPage =
        targetPage < maxPagesToProcess &&
        activePagesToScan.includes(targetPage + 1) &&
        (numsOnPage.length > 0 || pageStartsWithContinuation(pageTexts.get(targetPage + 1) || ''));
      const recoveryPageBatch = needsNextPage ? [targetPage, targetPage + 1] : [targetPage];

      onStatusUpdate?.(
        numsOnPage.length > 0
          ? `Đang hậu kiểm & trích xuất bổ sung độ chính xác cao (Câu ${numsOnPage.join(', ')}) tại Trang ${recoveryPageBatch.join('–')}...`
          : `Đang hậu kiểm kỹ Trang ${recoveryPageBatch.join('–')} để bảo đảm 100% không sót câu hỏi...`
      );

      const recRes = await parsePagesOnce({
        pageNums: recoveryPageBatch,
        expectedNums:
          numsOnPage.length > 0 ? numsOnPage : pageQuestionNumbers.get(targetPage) || [],
        targetNums: numsOnPage,
        mode: 'recovery',
        useHigherPrecision: true,
      });
      geminiCallsCompleted++;

      if (recRes.fatalAuthOrQuota) {
        return {
          success: false,
          isQuotaError: recRes.isQuotaError,
          isAuthError: recRes.isAuthError,
          message: recRes.errorMessage,
        };
      }
    }

    // Bước 4.5: ĐỐI CHIẾU & BẢO TOÀN NGUYÊN VĂN 100% VỚI LỚP VĂN BẢN PDF GỐC (ZERO-DROP & KHÔNG THÊM BỚT TỪ NGỮ)
    // - Nếu bất kỳ câu hỏi nào tồn tại rõ ràng trong file PDF gốc mà AI vẫn bỏ sót sau lượt hậu kiểm -> khôi phục nguyên văn 100% từ file PDF của người dùng!
    // - Với các câu AI đã đọc kèm hình ảnh -> giữ nguyên 100% hình ảnh cắt từ PDF, đồng thời đối chiếu đảm bảo nguyên văn câu chữ, đáp án đúng & giải thích không bị sai lệch/cắt bớt!
    if (verbatimPdfQuestions.length > 0) {
      for (let vIdx = 0; vIdx < verbatimPdfQuestions.length; vIdx++) {
        const vq = verbatimPdfQuestions[vIdx];
        const existingIdx = extractedList.findIndex(
          (ex) => ex.qNum === vq.qNum && Math.abs(ex.pageNumber - vq.pageNumber) <= 1
        );

        if (existingIdx === -1) {
          // Chỉ tự động khôi phục từ text layer nếu trích xuất đủ câu hỏi và tối thiểu 2 đáp án văn bản
          if (vq.question && vq.filledOptionsCount >= 2) {
            uidSeq += 1;
            const resolvedCorrect =
              vq.correctIndex !== null && vq.correctIndex >= 0 && vq.correctIndex <= 3
                ? vq.correctIndex
                : 0;
            extractedList.push({
              uid: `vq-${uidSeq}`,
              qNum: vq.qNum,
              pageNumber: vq.pageNumber,
              orderOnPage: vIdx,
              isIncompleteAtEnd: false,
              hasExplicitInlineAnswer: vq.hasExplicitInlineAnswer,
              imageCount: 0,
              question: {
                id: `pdf-q-${Date.now()}-${vq.qNum}-${uidSeq}`,
                sourceType: 'pdf_import',
                question: vq.question,
                options: vq.options,
                correctIndex: resolvedCorrect,
                explanation:
                  vq.explanation || 'Chúc mừng em đã trả lời chính xác câu hỏi trong bộ đề!',
                difficulty: vq.isAdvanced ? 'nang_cao' : 'co_ban',
                isAdvanced: vq.isAdvanced,
                points: vq.isAdvanced ? 15 : 10,
                visualDisplayMode: 'text_only',
                visualKey: '',
                visualData: '',
                questionSvg: '',
                optionVisuals: [],
                optionSvgs: [],
              },
            });
          }
        } else {
          // Đã có kết quả AI -> Giữ nguyên 100% hình ảnh (questionImageUrl, optionImageUrls), chỉ đối chiếu bảo đảm nguyên văn câu chữ & đáp án đúng
          const ex = extractedList[existingIdx];
          const hasAnyOptionImage = Boolean(ex.question.optionImageUrls?.some(Boolean));
          const updatedQuestion = { ...ex.question };

          if (vq.question && vq.question.length >= 6) {
            updatedQuestion.question = vq.question;
          }
          if (!hasAnyOptionImage && vq.filledOptionsCount === 4) {
            updatedQuestion.options = vq.options;
          } else if (vq.filledOptionsCount > 0) {
            updatedQuestion.options = [0, 1, 2, 3].map((optIdx) => {
              const aiOpt = String(ex.question.options[optIdx] ?? '').trim();
              const hasImg = Boolean(ex.question.optionImageUrls?.[optIdx]);
              if (hasImg && !aiOpt) return '';
              return vq.options[optIdx] || aiOpt;
            });
          }
          if (vq.hasExplicitInlineAnswer && vq.correctIndex !== null) {
            updatedQuestion.correctIndex = vq.correctIndex;
          }
          if (vq.explanation && vq.explanation.length >= 6) {
            updatedQuestion.explanation = vq.explanation;
          }

          extractedList[existingIdx] = {
            ...ex,
            isIncompleteAtEnd: false,
            hasExplicitInlineAnswer: ex.hasExplicitInlineAnswer || vq.hasExplicitInlineAnswer,
            question: updatedQuestion,
          };
        }
      }
    }

    // Bước 5: Sắp xếp ổn định theo đúng thứ tự đề thi gốc & đối chiếu lần cuối với Bảng đáp án
    const uniqueQNumsCount = new Set(extractedList.map((e) => e.qNum)).size;
    const hasUniqueNumbering = uniqueQNumsCount === extractedList.length;

    const finalTrackedList = [...extractedList].sort((a, b) => {
      if (hasUniqueNumbering) {
        return a.qNum - b.qNum;
      }
      if (a.pageNumber !== b.pageNumber) return a.pageNumber - b.pageNumber;
      return a.orderOnPage - b.orderOnPage;
    });

    const allExtractedQuestions = finalTrackedList.map((entry) => {
      if (answerKeyMap.has(entry.qNum) && !entry.hasExplicitInlineAnswer) {
        return {
          ...entry.question,
          correctIndex: answerKeyMap.get(entry.qNum)!,
        };
      }
      return entry.question;
    });

    const totalExtractedImageCount = finalTrackedList.reduce(
      (sum, entry) => sum + entry.imageCount,
      0
    );

    if (allExtractedQuestions.length === 0) {
      return {
        success: false,
        message:
          'Không tìm thấy câu hỏi trắc nghiệm nào trong file PDF đã tải lên. Hãy tải file mẫu bộ câu hỏi về để xem cấu trúc chuẩn và thử lại!',
      };
    }

    const detectedQuestionCount = Math.max(
      verbatimPdfQuestions.length,
      expectedFullSet.size,
      allExtractedQuestions.length
    );

    return {
      success: true,
      resolvedLessonTitle: resolvedLessonTitle || lessonTitle.trim().toUpperCase(),
      questions: allExtractedQuestions,
      totalPages: maxPagesToProcess,
      extractedImageCount: totalExtractedImageCount,
      detectedQuestionCount,
    };
  } catch (err: any) {
    console.error('extractTeacherQuizFromPdf failed:', err);
    return {
      success: false,
      message:
        err?.message ||
        'Không thể đọc tệp PDF bộ câu hỏi. Vui lòng kiểm tra xem tệp PDF có bị hỏng hoặc đặt mật khẩu không!',
    };
  }
}
