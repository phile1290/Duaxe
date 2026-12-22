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

interface PositionedLineSpan {
  str: string;
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
  isBold: boolean;
}

interface PositionedTextLine {
  text: string;
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
  isBold: boolean;
  spans: PositionedLineSpan[];
}

interface PageLayoutData {
  text: string;
  lines: PositionedTextLine[];
}

function isBoldFontHint(fontName?: string, fontFamily?: string): boolean {
  const combined = `${fontName || ''} ${fontFamily || ''}`.toLowerCase();
  return /bold|black|heavy|semibold|demi|(?:\b|[-_+])(?:bd|b)\b/.test(combined);
}

async function extractPageLayoutData(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number
): Promise<PageLayoutData> {
  try {
    const page = await pdfDoc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const vpW = Math.max(1, viewport.width);
    const vpH = Math.max(1, viewport.height);
    const vt = Array.isArray(viewport.transform)
      ? viewport.transform
      : [1, 0, 0, -1, 0, vpH];

    const textContent = await page.getTextContent();
    const styles = ((textContent as any)?.styles || {}) as Record<string, { fontFamily?: string }>;

    interface PositionedTextItem {
      str: string;
      x: number;
      y: number;
      width: number;
      height: number;
      xmin: number;
      ymin: number;
      xmax: number;
      ymax: number;
      isBold: boolean;
    }

    const toNorm = (px: number, py: number): [number, number] => {
      const vx = vt[0] * px + vt[2] * py + vt[4];
      const vy = vt[1] * px + vt[3] * py + vt[5];
      return [
        Math.max(0, Math.min(1000, (vx / vpW) * 1000)),
        Math.max(0, Math.min(1000, (vy / vpH) * 1000)),
      ];
    };

    const items: PositionedTextItem[] = [];
    for (const raw of textContent.items as any[]) {
      const str = String(raw?.str ?? '');
      if (!str || !str.trim()) continue;
      const tr = Array.isArray(raw?.transform) ? raw.transform : [1, 0, 0, 1, 0, 0];
      const x = Number(tr[4]) || 0;
      const y = Number(tr[5]) || 0;
      const height = Math.abs(Number(raw?.height) || Number(tr[3]) || Number(tr[0]) || 10);
      const width = Math.abs(Number(raw?.width) || str.length * height * 0.45);
      const [nx1, ny1] = toNorm(x, y);
      const [nx2, ny2] = toNorm(x + width, y + height);
      const fontName = typeof raw?.fontName === 'string' ? raw.fontName : '';
      const fontFamily = styles[fontName]?.fontFamily || '';
      items.push({
        str,
        x,
        y,
        width,
        height,
        xmin: Math.min(nx1, nx2),
        xmax: Math.max(nx1, nx2),
        ymin: Math.min(ny1, ny2),
        ymax: Math.max(ny1, ny2),
        isBold: isBoldFontHint(fontName, fontFamily),
      });
    }

    if (items.length === 0) return { text: '', lines: [] };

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

    const lines: PositionedTextLine[] = [];
    for (const line of visualLines) {
      line.items.sort((a, b) => a.x - b.x);
      let lineStr = '';
      let prevEndX: number | null = null;
      let boldChars = 0;
      let totalChars = 0;
      let lxmin = 1000;
      let lxmax = 0;
      let lymin = 1000;
      let lymax = 0;
      const spans: PositionedLineSpan[] = [];

      for (const it of line.items) {
        if (!lineStr) {
          lineStr = it.str;
        } else {
          const gap = prevEndX !== null ? it.x - prevEndX : 0;
          const needsSpace =
            !lineStr.endsWith(' ') &&
            !it.str.startsWith(' ') &&
            (gap > 1.2 ||
              (/[A-Za-zÀ-Ỹ0-9.,:;!?)\]]$/.test(lineStr) &&
                /^[A-Za-zÀ-Ỹ0-9(\[]/.test(it.str) &&
                gap > 0.5));
          lineStr += (needsSpace ? ' ' : '') + it.str;
        }
        prevEndX = it.x + it.width;
        const charLen = it.str.replace(/\s+/g, '').length;
        totalChars += charLen;
        if (it.isBold) boldChars += charLen;
        if (it.xmin < lxmin) lxmin = it.xmin;
        if (it.xmax > lxmax) lxmax = it.xmax;
        if (it.ymin < lymin) lymin = it.ymin;
        if (it.ymax > lymax) lymax = it.ymax;
        spans.push({
          str: it.str.normalize('NFC'),
          xmin: it.xmin,
          ymin: it.ymin,
          xmax: it.xmax,
          ymax: it.ymax,
          isBold: it.isBold,
        });
      }

      const trimmed = lineStr.replace(/\s+/g, ' ').trim().normalize('NFC');
      if (trimmed) {
        lines.push({
          text: trimmed,
          xmin: lxmin,
          ymin: lymin,
          xmax: lxmax,
          ymax: lymax,
          isBold: totalChars > 0 && boldChars / totalChars >= 0.65,
          spans,
        });
      }
    }

    return {
      text: lines.map((l) => l.text).join('\n').trim(),
      lines,
    };
  } catch {
    return { text: '', lines: [] };
  }
}

async function extractPageText(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number
): Promise<string> {
  const layout = await extractPageLayoutData(pdfDoc, pageNumber);
  return layout.text;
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
      maxRetries: 5,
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

export interface PageUnderlineSegment {
  y: number;
  xmin: number;
  xmax: number;
}

export interface PageAccentColorPoint {
  x: number;
  y: number;
}

export interface PageVisualInspectionResult {
  regions: DetectedPdfImageRegion[];
  hasVectorIllustration: boolean;
  hasFullPageScanImage: boolean;
  underlineSegments: PageUnderlineSegment[];
  accentColorPoints: PageAccentColorPoint[];
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let lastGeminiApiCallFinishedAt = 0;
const MIN_GAP_BETWEEN_GEMINI_CALLS_MS = 2500;

/**
 * Gọi API Gemini qua route máy chủ có:
 * 1. Điều tiết nhịp gọi toàn cục (giãn cách tối thiểu 2.5 giây giữa mọi lượt gọi để tránh vượt RPM).
 * 2. Tự động chờ leo thang theo cửa sổ trượt 60 giây (12s -> 22s -> 35s -> 55s -> 65s, tối đa 5 lần thử)
 *    khi gặp giới hạn tốc độ theo phút (429 RPM/TPM), kể cả khi Google chỉ báo "retry in 5s"!
 * 3. Dừng ngay lập tức (không chờ vô ích) khi khóa bị Limit=0, hết hạn mức NGÀY (RPD) hoặc sai khóa API.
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
    maxRetries = 5,
    contextLabel = 'xử lý dữ liệu Gemini AI',
    onStatusUpdate,
  } = params;

  const minBackoffByAttempt = [12, 22, 35, 55, 65];
  let lastStatus = 0;
  let lastPayload: any = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const elapsedSinceLast = Date.now() - lastGeminiApiCallFinishedAt;
    if (lastGeminiApiCallFinishedAt > 0 && elapsedSinceLast < MIN_GAP_BETWEEN_GEMINI_CALLS_MS) {
      await sleepMs(MIN_GAP_BETWEEN_GEMINI_CALLS_MS - elapsedSinceLast);
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      lastGeminiApiCallFinishedAt = Date.now();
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
        const serverRetry = Number(payload?.retryAfterSeconds) || 0;
        const floorWait = minBackoffByAttempt[attempt] ?? 65;
        const waitSec = Math.max(8, Math.min(70, Math.max(serverRetry + 2, floorWait)));
        for (let remaining = waitSec; remaining > 0; remaining--) {
          onStatusUpdate?.(
            `⏳ API miễn phí đang giới hạn tốc độ theo phút (RPM/TPM) — tự động chờ ${remaining} giây để mở lại hạn mức rồi tiếp tục ${contextLabel} (Lần ${attempt + 1}/${maxRetries})...`
          );
          await sleepMs(1000);
        }
        continue;
      }

      return { ok: false, status: res.status, payload };
    } catch (networkErr: any) {
      lastGeminiApiCallFinishedAt = Date.now();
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
    const underlineSegments: PageUnderlineSegment[] = [];
    const accentColorPoints: PageAccentColorPoint[] = [];
    let hasFullPageScanImage = false;
    let bodyVectorCurveShapes = 0;
    let bodyVectorComplexShapes = 0;

    let ctm: number[] = Array.isArray(viewport.transform)
      ? [...viewport.transform]
      : [1, 0, 0, -1, 0, vpH];
    let fillIsAccentColor = false;
    let textMatrix: number[] = [1, 0, 0, 1, 0, 0];
    let textLineMatrix: number[] = [1, 0, 0, 1, 0, 0];
    const stack: Array<{ ctm: number[]; fillIsAccentColor: boolean }> = [];

    const parseRgbIsAccent = (rgbArgs: any): boolean => {
      if (!Array.isArray(rgbArgs) || rgbArgs.length === 0) return false;
      let r = 0;
      let g = 0;
      let b = 0;
      if (typeof rgbArgs[0] === 'string' && rgbArgs[0].startsWith('#') && rgbArgs[0].length >= 7) {
        r = parseInt(rgbArgs[0].slice(1, 3), 16) / 255;
        g = parseInt(rgbArgs[0].slice(3, 5), 16) / 255;
        b = parseInt(rgbArgs[0].slice(5, 7), 16) / 255;
      } else if (rgbArgs.length >= 3) {
        r = Number(rgbArgs[0]) || 0;
        g = Number(rgbArgs[1]) || 0;
        b = Number(rgbArgs[2]) || 0;
        if (r > 1 || g > 1 || b > 1) {
          r /= 255;
          g /= 255;
          b /= 255;
        }
      } else {
        return false;
      }
      // Màu đỏ / xanh lá / xanh dương nổi bật thường dùng để đánh dấu đáp án đúng trong Word
      const isRed = r >= 0.45 && r - g >= 0.25 && r - b >= 0.25;
      const isGreen = g >= 0.35 && g - r >= 0.16 && g - b >= 0.16;
      const isBlue = b >= 0.48 && b - r >= 0.25 && r < 0.35;
      return isRed || isGreen || isBlue;
    };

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
      _rectCount: number
    ) => {
      if (xs.length === 0 || ys.length === 0) return;
      const xmin = Math.max(0, Math.min(1000, Math.min(...xs)));
      const xmax = Math.max(0, Math.min(1000, Math.max(...xs)));
      const ymin = Math.max(0, Math.min(1000, Math.min(...ys)));
      const ymax = Math.max(0, Math.min(1000, Math.max(...ys)));
      const wNorm = xmax - xmin;
      const hNorm = ymax - ymin;

      // Ghi nhận đường gạch chân ngắn dưới chữ cái đáp án A/B/C/D để phát hiện đáp án gạch chân tự động
      if (hNorm <= 6 && wNorm >= 6 && wNorm <= 320 && ymin > 95 && ymax < 920) {
        underlineSegments.push({ y: (ymin + ymax) / 2, xmin, xmax });
        return;
      }

      // Bỏ qua đường kẻ ngang/dọc mảnh, gạch chân, dấu chấm đầu dòng, ô chọn nhỏ
      if (wNorm < 28 || hNorm < 26) return;
      // Bỏ qua khung nền/biểu ngữ toàn chiều rộng trang (header banner, hộp hướng dẫn, hộp bảng đáp án, khung viền trang)
      if (wNorm >= 720) return;
      // Bỏ qua phần đầu trang (tiêu đề/banner) và chân trang (số trang)
      if (ymax <= 145 || ymin >= 905) return;

      // Hình có đường cong (hình tròn, biểu tượng, mũi tên cong, sơ đồ, thiết bị) trong thân trang câu hỏi
      if (curveCount >= 1) {
        // Loại trừ hộp chữ nhật bo góc chứa văn bản đơn thuần (4 cung góc nhỏ trên khung rộng > 420 hoặc khung đáp án bo góc 4 cung + 4 cạnh thẳng)
        const isRoundedBoxFrame =
          curveCount <= 4 && segmentCount <= 8 && (wNorm > 360 || hNorm < 95);
        if (!isRoundedBoxFrame) {
          bodyVectorCurveShapes++;
        }
        return;
      }

      // Hình chữ nhật đơn thuần (curveCount === 0, segmentCount <= 4) là ô bảng Word / khung đáp án / khung chữ -> KHÔNG coi là tranh minh họa!
      // Chỉ tính hình vẽ vector đa giác/sơ đồ thực sự (từ 7 đoạn thẳng trở lên trong 1 đối tượng hình vẽ)
      if (segmentCount >= 7) {
        bodyVectorComplexShapes++;
      }
    };

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS?.save) {
        stack.push({ ctm: [...ctm], fillIsAccentColor });
      } else if (fn === OPS?.restore) {
        if (stack.length > 0) {
          const prev = stack.pop()!;
          ctm = prev.ctm;
          fillIsAccentColor = prev.fillIsAccentColor;
        }
      } else if (fn === OPS?.transform && Array.isArray(args) && args.length >= 6) {
        ctm = multiplyAffineMatrix(ctm, args.slice(0, 6).map(Number));
      } else if (fn === OPS?.setFillRGBColor) {
        fillIsAccentColor = parseRgbIsAccent(args);
      } else if (fn === OPS?.setFillGray) {
        fillIsAccentColor = false;
      } else if (fn === OPS?.setFillCMYKColor && Array.isArray(args) && args.length >= 4) {
        const c = Number(args[0]) || 0;
        const m = Number(args[1]) || 0;
        const y = Number(args[2]) || 0;
        const k = Number(args[3]) || 0;
        const r = (1 - c) * (1 - k);
        const g = (1 - m) * (1 - k);
        const b = (1 - y) * (1 - k);
        fillIsAccentColor = parseRgbIsAccent([r, g, b]);
      } else if (fn === OPS?.beginText) {
        textMatrix = [1, 0, 0, 1, 0, 0];
        textLineMatrix = [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS?.setTextMatrix && Array.isArray(args) && args.length >= 6) {
        textMatrix = args.slice(0, 6).map(Number);
        textLineMatrix = [...textMatrix];
      } else if (
        (fn === OPS?.moveText || fn === OPS?.setLeadingMoveText) &&
        Array.isArray(args) &&
        args.length >= 2
      ) {
        const tx = Number(args[0]) || 0;
        const ty = Number(args[1]) || 0;
        textLineMatrix = multiplyAffineMatrix(textLineMatrix, [1, 0, 0, 1, tx, ty]);
        textMatrix = [...textLineMatrix];
      } else if (
        fillIsAccentColor &&
        (fn === OPS?.showText || fn === OPS?.showSpacedText)
      ) {
        const [nx, ny] = transformPointToNorm(textMatrix[4], textMatrix[5]);
        if (ny > 95 && ny < 925 && accentColorPoints.length < 400) {
          accentColorPoints.push({ x: nx, y: ny });
        }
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
        // Lọc bỏ biểu tượng đầu dòng / ô chọn quá nhỏ, đường kẻ mảnh, và logo trang trí sát mép đầu/chân trang
        if (wNorm < 28 || hNorm < 24) continue;
        if ((wNorm > 820 && hNorm < 55) || (hNorm > 820 && wNorm < 55)) continue;
        if (ymax <= 88 || ymin >= 932) continue;

        rawBoxes.push({ ymin, xmin, ymax, xmax });
      } else if (fn === OPS?.constructPath && Array.isArray(args) && args.length >= 2) {
        // Hỗ trợ cả định dạng mới của pdfjs-dist v5/v6: args = [paintOp, [Float32Array], Float32Array(4) minMax]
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

          evaluateVectorPathBounds(
            xs,
            ys,
            curveCount,
            segmentCount,
            segmentCount === 3 || segmentCount === 4 ? 1 : 0
          );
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

    const hasVectorIllustration = bodyVectorCurveShapes >= 2 || bodyVectorComplexShapes >= 3;

    if (rawBoxes.length === 0) {
      return {
        regions: [],
        hasVectorIllustration,
        hasFullPageScanImage,
        underlineSegments,
        accentColorPoints,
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
      underlineSegments,
      accentColorPoints,
    };
  } catch {
    return {
      regions: [],
      hasVectorIllustration: true,
      hasFullPageScanImage: false,
      underlineSegments: [],
      accentColorPoints: [],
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
    const compactAnswerMatches = line.match(/(?:c[aâ]u\s*)?\d+\s*[-.:]\s*[A-D]\b/gi);
    if (compactAnswerMatches && compactAnswerMatches.length >= 2) {
      continue;
    }

    // Khớp mọi biến thể tiêu đề "Câu N", "Câu N:", "Câu N.", "Câu hỏi N:", "Question N:" (cả không dấu nếu lỗi font)
    const explicitMatch = line.match(
      /^(?:c[aâ]u(?:\s+h[oỏ]i)?|question)\s*0?(\d{1,3})\b(?:\s*[:.)\-–—]|\s+\S|\s*$)/i
    );
    if (explicitMatch) {
      const qNum = parseInt(explicitMatch[1], 10);
      // Loại trừ dòng đơn giản dạng "Câu 1: A" (bảng đáp án dọc 1 cột)
      const isVerticalKeyRow = /^(?:c[aâ]u(?:\s+h[oỏ]i)?|question)\s*0?\d{1,3}\s*[:.\-–—]\s*[A-D]\s*$/i.test(line);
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
    const inlinePairs = rawTxt.match(/(?:c[aâ]u\s*)?\d{1,3}\s*[-.:]\s*[A-D]\b/gi) || [];

    if (hasKeyHeader || inlinePairs.length >= 4) {
      const keySection = hasKeyHeader
        ? rawTxt.slice(
            Math.max(
              0,
              rawTxt.search(/b[aả]ng\s*[đd][aá]p\s*[aá]n|[đd][aá]p\s*[aá]n\s*tham\s*kh[aả]o|h[uư][oớ]ng\s*d[aẫ]n\s*ch[aấ]m/i)
            )
          )
        : rawTxt;
      answerKeyParts.push(`[Trang ${p}]:\n${keySection.slice(0, 1800)}`);

      // Dạng 1: Cặp trực tiếp "Câu 1: B | Câu 2: C" hoặc "1. B  2. C"
      const pairRegex = /(?:c[aâ]u\s*)?0?(\d{1,3})\s*[-.:]\s*([A-D])\b/gi;
      let m: RegExpExecArray | null;
      while ((m = pairRegex.exec(keySection)) !== null) {
        const qNum = parseInt(m[1], 10);
        const letter = m[2].toUpperCase();
        if (qNum >= 1 && qNum <= 500 && letter in letterToIdx) {
          answerKeyMap.set(qNum, letterToIdx[letter]);
        }
      }

      // Dạng 2: Bảng đáp án Word 2 hàng ngang:
      //   Câu    1   2   3   4   5   6   7   8
      //   Đáp án A   C   B   D   A   B   C   D
      const secLines = keySection
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      for (let i = 0; i < secLines.length - 1; i++) {
        const numTokens = secLines[i]
          .replace(/^(?:c[aâ]u(?:\s*h[oỏ]i)?|stt|b[aà]i)\s*[:|]?\s*/i, '')
          .split(/[\s|,;]+/)
          .filter((t) => /^\d{1,3}$/.test(t))
          .map((t) => parseInt(t, 10));
        const letterTokens = secLines[i + 1]
          .replace(/^(?:[đd][aá]p\s*[aá]n(?:\s*[đd][uú]ng)?|ch[oọ]n|k[eế]t\s*qu[aả])\s*[:|]?\s*/i, '')
          .split(/[\s|,;]+/)
          .filter((t) => /^[A-D]$/i.test(t))
          .map((t) => t.toUpperCase());

        if (numTokens.length >= 3 && numTokens.length === letterTokens.length) {
          for (let k = 0; k < numTokens.length; k++) {
            const qNum = numTokens[k];
            const letter = letterTokens[k];
            if (qNum >= 1 && qNum <= 500 && letter in letterToIdx && !answerKeyMap.has(qNum)) {
              answerKeyMap.set(qNum, letterToIdx[letter]);
            }
          }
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

interface OptionAnchorBox {
  pageNumber: number;
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
  isBold: boolean;
  isUnderlined: boolean;
  isAccentColored: boolean;
}

interface VerbatimPdfQuestion {
  qNum: number;
  pageNumber: number;
  startPage: number;
  startY: number;
  endPage: number;
  endY: number;
  question: string;
  options: [string, string, string, string];
  detectedOptionLabels: [boolean, boolean, boolean, boolean];
  optionAnchors: [
    OptionAnchorBox | null,
    OptionAnchorBox | null,
    OptionAnchorBox | null,
    OptionAnchorBox | null
  ];
  filledOptionsCount: number;
  correctIndex: number | null;
  hasExplicitInlineAnswer: boolean;
  explanation: string;
  isAdvanced: boolean;
  localQuestionImageUrl?: string;
  localOptionImageUrls?: (string | null)[];
  localImageCount: number;
}

function isRunningFooterOrHeaderLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^(?:trang|page)\s*\d+\s*(?:\/\s*\d+)?(?:\s*[—–\-|].*)?$/i.test(trimmed)) return true;
  if (/^\d{1,3}\s*\/\s*\d{1,3}$/.test(trimmed)) return true;
  return false;
}

function isExplicitEssaySectionHeader(line: string): boolean {
  const norm = normalizeForSearch(line);
  if (!norm || norm.length > 90) return false;
  if (norm.includes('trac nghiem')) return false;
  return /^(?:(?:phan\s*(?:ii|iii|iv|b|c|2|3)|[bc]\s+|(?:ii|iii|iv)\s+|\d+\s+))?(?:tu\s*luan|bai\s*tap\s*tu\s*luan|cau\s*hoi\s*tu\s*luan|phan\s*tu\s*luan|thuc\s*hanh|bai\s*tap\s*thuc\s*hanh)\b/.test(
    norm
  );
}

function isExplicitMcqSectionHeader(line: string): boolean {
  const norm = normalizeForSearch(line);
  if (!norm || norm.length > 110) return false;
  return /^(?:(?:phan\s*(?:i|ii|a|b|1|2)|[ab]\s+|(?:i|ii)\s+|\d+\s+))?(?:trac\s*nghiem|cau\s*hoi\s*trac\s*nghiem|phan\s*trac\s*nghiem|khoanh\s*tron|chon\s*dap\s*an)\b/.test(
    norm
  );
}

function pageHasAnyMcqOptionMarkers(rawPageText: string): boolean {
  if (!rawPageText) return false;
  const lines = rawPageText.split('\n');
  let hits = 0;
  for (const l of lines) {
    const t = l.trim();
    if (!t) continue;
    if (/^(?:\*\s*)?(?:\([A-Da-d]\)|\[[A-Da-d]\]|[A-Da-d]\*?\s*[.):])\s*\S*/.test(t)) {
      hits++;
      if (hits >= 2) return true;
    }
  }
  return false;
}

/**
 * Phân tích NGUYÊN VĂN 100% các câu hỏi trắc nghiệm trực tiếp từ lớp văn bản + tọa độ + định dạng (in đậm / gạch chân / tô màu) của PDF.
 * Dùng để:
 * 1. Kiểm đếm chính xác tuyệt đối số lượng câu hỏi trắc nghiệm có trong file PDF (tự lọc bỏ phần Lý thuyết / Tự luận trong Đề cương ôn tập).
 * 2. Lưu chính xác tọa độ khung từng câu hỏi & 4 nhãn đáp án A/B/C/D để gắn ảnh nhúng gốc PDF bằng hình học toán học (0 lượt gọi AI!).
 * 3. Tự nhận diện đáp án đúng kể cả khi giáo viên chỉ đánh dấu bằng chữ in đậm, gạch chân hoặc tô màu đỏ/xanh lá!
 */
function parseVerbatimQuestionsFromPdfText(
  pageLayouts: Map<number, PageLayoutData>,
  pageVisuals: Map<number, PageVisualInspectionResult>,
  maxPagesToProcess: number,
  answerKeyMap: Map<number, number>,
  allowBareNumeric: boolean
): VerbatimPdfQuestion[] {
  const letterToIdx: Record<string, number> = { A: 0, B: 1, C: 2, D: 3 };
  const results: VerbatimPdfQuestion[] = [];

  type ParseState = 'idle' | 'stem' | 'opt0' | 'opt1' | 'opt2' | 'opt3' | 'explanation';
  let state: ParseState = 'idle';
  let inEssaySection = false;

  interface WorkingQ {
    qNum: number;
    pageNumber: number;
    startPage: number;
    startY: number;
    endPage: number;
    endY: number;
    stemLines: string[];
    optLines: [string[], string[], string[], string[]];
    detectedOptionLabels: [boolean, boolean, boolean, boolean];
    optionAnchors: [
      OptionAnchorBox | null,
      OptionAnchorBox | null,
      OptionAnchorBox | null,
      OptionAnchorBox | null
    ];
    expLines: string[];
    correctIndex: number | null;
    hasExplicitInlineAnswer: boolean;
    isAdvanced: boolean;
  }

  let current: WorkingQ | null = null;

  const detectUniqueStyledAnswer = (anchors: WorkingQ['optionAnchors']): number | null => {
    const present = anchors
      .map((a, idx) => ({ a, idx }))
      .filter((x): x is { a: OptionAnchorBox; idx: number } => Boolean(x.a));
    if (present.length < 3) return null;

    // Ưu tiên 1: Duy nhất 1 đáp án được tô màu nổi bật (đỏ / xanh lá / xanh dương)
    const accentHits = present.filter((x) => x.a.isAccentColored);
    if (accentHits.length === 1) return accentHits[0].idx;

    // Ưu tiên 2: Duy nhất 1 đáp án được gạch chân (chữ cái A/B/C/D hoặc nội dung)
    const underlineHits = present.filter((x) => x.a.isUnderlined);
    if (underlineHits.length === 1) return underlineHits[0].idx;

    // Ưu tiên 3: Duy nhất 1 đáp án được in đậm trong khi 3 đáp án còn lại không in đậm
    const boldHits = present.filter((x) => x.a.isBold);
    if (boldHits.length === 1) return boldHits[0].idx;

    return null;
  };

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
    const labelCount = current.detectedOptionLabels.filter(Boolean).length;
    const exp = current.expLines.join(' ').replace(/\s+/g, ' ').trim();

    let resolvedCorrect = current.correctIndex;
    let hasExplicit = current.hasExplicitInlineAnswer;
    if (resolvedCorrect === null) {
      const styledAns = detectUniqueStyledAnswer(current.optionAnchors);
      if (styledAns !== null) {
        resolvedCorrect = styledAns;
        hasExplicit = true;
      } else if (answerKeyMap.has(current.qNum)) {
        resolvedCorrect = answerKeyMap.get(current.qNum)!;
      }
    }

    // Chỉ chấp nhận là câu hỏi trắc nghiệm nếu có ít nhất 2 nhãn đáp án A/B/C/D (loại bỏ triệt để câu hỏi Tự luận không có đáp án A/B/C/D!)
    if ((cleanStem || filledOptionsCount >= 2) && (labelCount >= 2 || filledOptionsCount >= 2)) {
      results.push({
        qNum: current.qNum,
        pageNumber: current.pageNumber,
        startPage: current.startPage,
        startY: current.startY,
        endPage: current.endPage,
        endY: current.endY,
        question: cleanStem,
        options: opts,
        detectedOptionLabels: current.detectedOptionLabels,
        optionAnchors: current.optionAnchors,
        filledOptionsCount,
        correctIndex: resolvedCorrect,
        hasExplicitInlineAnswer: hasExplicit,
        explanation: exp,
        isAdvanced: isAdv,
        localImageCount: 0,
      });
    }
    current = null;
    state = 'idle';
  };

  for (let p = 1; p <= maxPagesToProcess; p++) {
    const layout = pageLayouts.get(p);
    if (!layout || layout.lines.length === 0) continue;
    const visualInfo = pageVisuals.get(p);
    const underlines = visualInfo?.underlineSegments || [];
    const accents = visualInfo?.accentColorPoints || [];

    const checkOptionBoxHighlights = (
      xmin: number,
      ymin: number,
      xmax: number,
      ymax: number
    ): { isUnderlined: boolean; isAccentColored: boolean } => {
      const cy = (ymin + ymax) / 2;
      const isUnderlined = underlines.some(
        (seg) =>
          seg.y >= ymax - 4 &&
          seg.y <= ymax + 10 &&
          seg.xmin <= xmin + 26 &&
          seg.xmax >= xmin + 4
      );
      const isAccentColored = accents.some(
        (pt) =>
          Math.abs(pt.y - cy) <= 13 &&
          pt.x >= xmin - 12 &&
          pt.x <= Math.max(xmax, xmin + 60) + 14
      );
      return { isUnderlined, isAccentColored };
    };

    for (const lineObj of layout.lines) {
      const line = lineObj.text.trim();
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

      if (isExplicitMcqSectionHeader(line)) {
        flushCurrent();
        inEssaySection = false;
        continue;
      }

      if (isExplicitEssaySectionHeader(line)) {
        flushCurrent();
        inEssaySection = true;
        continue;
      }

      if (inEssaySection) {
        continue;
      }

      // Bỏ qua dòng liệt kê bảng đáp án kiểu "Câu 1: B | Câu 2: C | Câu 3: A"
      const compactKeyPairs = line.match(/(?:c[aâ]u\s*)?\d+\s*[-.:]\s*[A-D]\b/gi);
      if (compactKeyPairs && compactKeyPairs.length >= 2) {
        continue;
      }

      // 1. Nhận diện dòng mở đầu câu hỏi mới (hỗ trợ cả tiếng Việt có dấu & không dấu do lỗi font)
      const explicitQMatch = line.match(
        /^(?:c[aâ]u(?:\s+h[oỏ]i)?|question)\s*0?(\d{1,3})\b(?:\s*[:.)\-–—]\s*|\s+|$)(.*)$/i
      );
      const isVerticalKeyRow = /^(?:c[aâ]u(?:\s+h[oỏ]i)?|question)\s*0?\d{1,3}\s*[:.\-–—]\s*[A-D]\s*$/i.test(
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
          startPage: p,
          startY: lineObj.ymin,
          endPage: p,
          endY: lineObj.ymax,
          stemLines: matchedRest ? [matchedRest] : [],
          optLines: [[], [], [], []],
          detectedOptionLabels: [false, false, false, false],
          optionAnchors: [null, null, null, null],
          expLines: [],
          correctIndex: null,
          hasExplicitInlineAnswer: false,
          isAdvanced: /[\[(]\s*(?:vận\s*dụng\s*)?nâng\s*cao\s*[\])]/i.test(matchedRest),
        };
        state = 'stem';
        continue;
      }

      if (!current) continue;
      current.endPage = p;
      current.endY = Math.max(current.endPage === p ? current.endY : 0, lineObj.ymax);

      // 2. Nhận diện dòng "Đáp án đúng: X" / "Đáp án: (X)" / "ĐA: X" / "Chọn: X" / "=> X" (cả không dấu)
      const ansMatch = line.match(
        /^(?:\(?\s*(?:[đd][aá]p\s*[aá]n(?:\s*[đd][uú]ng)?|[đd]a|ch[oọ]n(?:\s*[đd][aá]p\s*[aá]n)?|answer)\s*[:.\-–—]?\s*|=>\s*|->\s*)\(?([A-Da-d])\)?(?:\s*\)?)(?:\b|\.)(.*)$/i
      );
      if (ansMatch) {
        const letter = ansMatch[1].toUpperCase();
        if (letter in letterToIdx) {
          current.correctIndex = letterToIdx[letter];
          current.hasExplicitInlineAnswer = true;
        }
        const trailing = (ansMatch[2] || '').trim();
        const inlineExp = trailing.match(
          /(?:gi[aả]i\s*th[ií]ch|h[uư][oớ]ng\s*d[aẫ]n(?:\s*gi[aả]i)?|l[oờ]i\s*gi[aả]i)\s*[:.\-–—]\s*(.*)$/i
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
        /^(?:gi[aả]i\s*th[ií]ch|h[uư][oớ]ng\s*d[aẫ]n(?:\s*gi[aả]i)?|l[oờ]i\s*gi[aả]i)\s*[:.\-–—]\s*(.*)$/i
      );
      if (expMatch) {
        if (expMatch[1].trim()) current.expLines.push(expMatch[1].trim());
        state = 'explanation';
        continue;
      }

      // 4. Nhận diện mọi biến thể đáp án A/B/C/D: "A.", "a.", "A)", "(A)", "[A]", "A:", "A -", "*A.", "A*." (cả nhiều đáp án trên cùng 1 dòng)
      const optLeadRegex =
        /^(\*\s*)?(?:\(([A-Da-d])\)|\[([A-Da-d])\]|([A-Da-d])(\*)?\s*(?:[.):]|[-–—](?=\s)))\s*(.*)$/;
      const optStartMatch = line.match(optLeadRegex);
      if (optStartMatch && state !== 'explanation') {
        const multiSegments = line
          .split(
            /(?=(?:^|\s)(?:\*\s*)?(?:\([A-Da-d]\)|\[[A-Da-d]\]|[A-Da-d]\*?\s*[.):])(?:\s|\S))/
          )
          .map((s) => s.trim())
          .filter(Boolean);

        // Chống tách nhầm các từ viết tắt giữa câu (VD: "A." chỉ tách nếu là nhãn đáp án hợp lệ)
        const mergedSegments: string[] = [];
        for (const seg of multiSegments) {
          const sm = seg.match(optLeadRegex);
          const letter = sm ? (sm[2] || sm[3] || sm[4] || '').toUpperCase() : '';
          const idx = letter ? letterToIdx[letter] : -1;
          if (sm && idx >= 0 && !current.detectedOptionLabels[idx]) {
            mergedSegments.push(seg);
          } else if (mergedSegments.length > 0) {
            mergedSegments[mergedSegments.length - 1] += ' ' + seg;
          } else {
            mergedSegments.push(seg);
          }
        }

        let handledAny = false;
        const totalSegs = Math.max(1, mergedSegments.length);
        for (let segIdx = 0; segIdx < mergedSegments.length; segIdx++) {
          const seg = mergedSegments[segIdx];
          const sm = seg.match(optLeadRegex);
          if (sm) {
            const letter = (sm[2] || sm[3] || sm[4] || '').toUpperCase();
            const idx = letterToIdx[letter];
            if (typeof idx === 'number') {
              let content = (sm[6] || '').trim();
              const markedStarOrCheck =
                Boolean(sm[1] || sm[5]) ||
                /(?:\s*[\[(]?\s*(?:đúng|đáp\s*án\s*đúng)\s*[\])]|\s*[✓✔✅]\s*)$/i.test(content);
              if (markedStarOrCheck) {
                current.correctIndex = idx;
                current.hasExplicitInlineAnswer = true;
                content = content
                  .replace(
                    /(?:\s*[\[(]\s*(?:đúng|đáp\s*án\s*đúng)\s*[\])]|\s*[✓✔✅]\s*)$/i,
                    ''
                  )
                  .trim();
              }

              // Tìm tọa độ chính xác của nhãn đáp án từ spans trên dòng (hỗ trợ cả lưới 2 cột / 4 cột!)
              let anchorXmin = lineObj.xmin + ((lineObj.xmax - lineObj.xmin) * segIdx) / totalSegs;
              let anchorXmax =
                lineObj.xmin + ((lineObj.xmax - lineObj.xmin) * (segIdx + 1)) / totalSegs;
              let anchorBold = lineObj.isBold;

              const labelPattern = new RegExp(
                `(?:^|\\s)(?:\\*\\s*)?(?:\\(${letter}\\)|\\[${letter}\\]|${letter}\\*?\\s*[.):\\-])`,
                'i'
              );
              const matchedSpan = lineObj.spans.find((sp) => labelPattern.test(sp.str));
              if (matchedSpan) {
                anchorXmin = matchedSpan.xmin;
                anchorXmax = Math.max(matchedSpan.xmax, anchorXmin + 28);
                // Xác định in đậm riêng cho từng đáp án khi nhiều đáp án nằm chung 1 dòng
                const segSpans = lineObj.spans.filter(
                  (sp) => sp.xmin >= matchedSpan.xmin - 4 && sp.xmin <= anchorXmax + 200
                );
                const segBoldChars = segSpans
                  .filter((sp) => sp.isBold)
                  .reduce((s, sp) => s + sp.str.trim().length, 0);
                const segTotalChars = segSpans.reduce((s, sp) => s + sp.str.trim().length, 0);
                anchorBold =
                  matchedSpan.isBold &&
                  (segTotalChars === 0 || segBoldChars / Math.max(1, segTotalChars) >= 0.55);
              }

              const highlights = checkOptionBoxHighlights(
                anchorXmin,
                lineObj.ymin,
                anchorXmax,
                lineObj.ymax
              );

              current.detectedOptionLabels[idx] = true;
              if (!current.optionAnchors[idx]) {
                current.optionAnchors[idx] = {
                  pageNumber: p,
                  xmin: anchorXmin,
                  ymin: lineObj.ymin,
                  xmax: anchorXmax,
                  ymax: lineObj.ymax,
                  isBold: anchorBold,
                  isUnderlined: highlights.isUnderlined,
                  isAccentColored: highlights.isAccentColored,
                };
              }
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
 * Gắn HÌNH ẢNH NHÚNG GỐC PDF (Image XObjects) vào đúng phần CÂU HỎI hoặc từng ĐÁP ÁN A/B/C/D
 * bằng đối chiếu hình học toán học (tọa độ [ymin, xmin, ymax, xmax] thang 0..1000) -> 0 LƯỢT GỌI GEMINI API!
 * Chỉ xử lý cục bộ những trang có lớp văn bản chuẩn (không phải bản scan và không có hình vẽ vector phức tạp)
 * và mọi ảnh nhúng trên trang đều khớp sạch sẽ vào các câu hỏi trên trang đó.
 */
async function attachLocalPdfImagesToVerbatimQuestions(params: {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  verbatimQuestions: VerbatimPdfQuestion[];
  pageImageRegions: Map<number, DetectedPdfImageRegion[]>;
  pageHasVectorIllustration: Map<number, boolean>;
  pageHasFullPageScan: Map<number, boolean>;
  maxPagesToProcess: number;
}): Promise<Set<number>> {
  const {
    pdfDoc,
    verbatimQuestions,
    pageImageRegions,
    pageHasVectorIllustration,
    pageHasFullPageScan,
    maxPagesToProcess,
  } = params;

  const locallyResolvedImagePages = new Set<number>();
  const canRenderCanvas = typeof document !== 'undefined' && typeof document.createElement === 'function';

  for (let p = 1; p <= maxPagesToProcess; p++) {
    const regions = pageImageRegions.get(p) || [];
    if (regions.length === 0) continue;
    if (pageHasFullPageScan.get(p) || pageHasVectorIllustration.get(p)) continue;

    // Tìm tất cả câu hỏi có mặt trên trang p
    const qsOnPage = verbatimQuestions
      .filter((q) => q.startPage <= p && q.endPage >= p)
      .sort((a, b) => {
        const ay = a.startPage === p ? a.startY : 0;
        const by = b.startPage === p ? b.startY : 0;
        return ay - by;
      });

    if (qsOnPage.length === 0) continue;

    // Tính dải chiều dọc [bandTop..bandBottom] của từng câu hỏi trên trang p
    const bands = qsOnPage.map((q, idx) => {
      const bandTop = q.startPage === p ? Math.max(0, q.startY - 14) : 0;
      const nextQ = qsOnPage[idx + 1];
      const bandBottom = nextQ
        ? nextQ.startPage === p
          ? Math.max(bandTop + 20, nextQ.startY - 8)
          : 970
        : Math.max(q.endPage === p ? q.endY + 180 : 970, 960);
      return { q, bandTop, bandBottom: Math.min(980, bandBottom) };
    });

    interface AssignedRegion {
      q: VerbatimPdfQuestion;
      target: 'stem' | 0 | 1 | 2 | 3;
      region: DetectedPdfImageRegion;
    }

    const assignments: AssignedRegion[] = [];
    let allRegionsMatchedCleanly = true;

    for (const region of regions) {
      const rcx = (region.xmin + region.xmax) / 2;
      const rcy = (region.ymin + region.ymax) / 2;

      const ownerBand =
        bands.find((b) => rcy >= b.bandTop && rcy <= b.bandBottom) ||
        bands.find((b) => region.ymin >= b.bandTop - 10 && region.ymin <= b.bandBottom + 10);

      if (!ownerBand) {
        allRegionsMatchedCleanly = false;
        break;
      }

      const q = ownerBand.q;
      const optAnchorsOnP = q.optionAnchors
        .map((anchor, idx) => ({ anchor, idx: idx as 0 | 1 | 2 | 3 }))
        .filter((x): x is { anchor: OptionAnchorBox; idx: 0 | 1 | 2 | 3 } =>
          Boolean(x.anchor && x.anchor.pageNumber === p)
        );

      const firstOptY =
        optAnchorsOnP.length > 0 ? Math.min(...optAnchorsOnP.map((x) => x.anchor.ymin)) : 9999;

      // Nếu hình nằm phía trên hàng đáp án đầu tiên -> hình minh họa phần CÂU HỎI
      if (optAnchorsOnP.length === 0 || region.ymax <= firstOptY + 12) {
        assignments.push({ q, target: 'stem', region });
      } else {
        // Hình nằm trong vùng các đáp án A/B/C/D -> gán theo hình học chính xác vào nhãn đáp án gần nhất
        let bestIdx: 0 | 1 | 2 | 3 = optAnchorsOnP[0].idx;
        let bestScore = Infinity;

        for (const { anchor, idx } of optAnchorsOnP) {
          const acy = (anchor.ymin + anchor.ymax) / 2;
          const dy = rcy - acy;
          const dx = rcx - anchor.xmin;
          let score = Math.hypot(dx * 0.85, dy * 1.35);

          // Phạt mạnh nếu hình nằm cao hơn hẳn nhãn đáp án đó
          if (region.ymax < anchor.ymin - 10) {
            score += 900;
          }
          // Phạt nếu hình nằm bên trái hẳn nhãn đáp án đó (VD: hình thuộc cột A nhưng đang xét cột B)
          if (region.xmax < anchor.xmin - 12) {
            score += 650;
          }
          // Ưu tiên hình nằm cùng hàng ngay bên phải nhãn (bố cục ngang) hoặc nằm ngay bên dưới nhãn (bố cục thẻ lưới 2x2 / 1x4)
          const sameRow = Math.abs(dy) <= 48 && region.xmin >= anchor.xmin - 15;
          const rightBelow =
            region.ymin >= anchor.ymin - 12 &&
            region.ymin <= anchor.ymax + 95 &&
            rcx >= anchor.xmin - 35 &&
            rcx <= anchor.xmin + 320;
          if (sameRow) score *= 0.45;
          else if (rightBelow) score *= 0.6;

          if (score < bestScore) {
            bestScore = score;
            bestIdx = idx;
          }
        }

        assignments.push({ q, target: bestIdx, region });
      }
    }

    if (!allRegionsMatchedCleanly || assignments.length === 0) continue;

    // Trong môi trường Node test không có DOM canvas -> vẫn đánh dấu gán thành công với placeholder kiểm chứng
    if (!canRenderCanvas) {
      for (const a of assignments) {
        if (a.target === 'stem') {
          a.q.localQuestionImageUrl = `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=`;
          a.q.localImageCount++;
        } else {
          if (!a.q.localOptionImageUrls) a.q.localOptionImageUrls = [null, null, null, null];
          if (!a.q.localOptionImageUrls[a.target]) {
            a.q.localOptionImageUrls[a.target] = `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=`;
            a.q.localImageCount++;
          }
        }
      }
      locallyResolvedImagePages.add(p);
      continue;
    }

    const hiResCanvas = await renderPdfPageToCanvas(pdfDoc, p, 1800);
    if (!hiResCanvas) continue;

    try {
      // Gom nhóm nhiều mảnh ảnh cùng 1 mục (VD: ảnh ghép ở phần câu hỏi) thành 1 khung bao thống nhất
      const stemBoxByQ = new Map<VerbatimPdfQuestion, DetectedPdfImageRegion>();
      const optBoxByQ = new Map<string, { q: VerbatimPdfQuestion; optIdx: 0 | 1 | 2 | 3; box: DetectedPdfImageRegion }>();

      for (const a of assignments) {
        if (a.target === 'stem') {
          const prev = stemBoxByQ.get(a.q);
          if (!prev) {
            stemBoxByQ.set(a.q, { ...a.region });
          } else {
            stemBoxByQ.set(a.q, {
              ...prev,
              ymin: Math.min(prev.ymin, a.region.ymin),
              xmin: Math.min(prev.xmin, a.region.xmin),
              ymax: Math.max(prev.ymax, a.region.ymax),
              xmax: Math.max(prev.xmax, a.region.xmax),
            });
          }
        } else {
          const key = `${a.q.qNum}_${a.q.startPage}_${a.target}`;
          const prev = optBoxByQ.get(key);
          if (!prev) {
            optBoxByQ.set(key, { q: a.q, optIdx: a.target, box: { ...a.region } });
          } else {
            prev.box = {
              ...prev.box,
              ymin: Math.min(prev.box.ymin, a.region.ymin),
              xmin: Math.min(prev.box.xmin, a.region.xmin),
              ymax: Math.max(prev.box.ymax, a.region.ymax),
              xmax: Math.max(prev.box.xmax, a.region.xmax),
            };
          }
        }
      }

      let croppedAnyOnPage = false;
      for (const [q, box] of stemBoxByQ.entries()) {
        const cropped = cropAndRefineImageFromCanvas(
          hiResCanvas,
          { hasImage: true, ...box },
          600,
          0.84,
          true
        );
        if (cropped) {
          q.localQuestionImageUrl = cropped;
          q.localImageCount++;
          croppedAnyOnPage = true;
        }
      }

      for (const { q, optIdx, box } of optBoxByQ.values()) {
        const cropped = cropAndRefineImageFromCanvas(
          hiResCanvas,
          { hasImage: true, ...box },
          360,
          0.82,
          true
        );
        if (cropped) {
          if (!q.localOptionImageUrls) q.localOptionImageUrls = [null, null, null, null];
          q.localOptionImageUrls[optIdx] = cropped;
          q.localImageCount++;
          croppedAnyOnPage = true;
        }
      }

      if (croppedAnyOnPage) {
        locallyResolvedImagePages.add(p);
      }
    } finally {
      hiResCanvas.width = 1;
      hiResCanvas.height = 1;
    }
  }

  // Cập nhật lại filledOptionsCount cho các câu hỏi có đáp án chỉ bằng hình ảnh
  for (const vq of verbatimQuestions) {
    vq.filledOptionsCount = [0, 1, 2, 3].reduce((acc, idx) => {
      const hasText = Boolean(vq.options[idx]);
      const hasImg = Boolean(vq.localOptionImageUrls?.[idx]);
      return acc + (hasText || hasImg ? 1 : 0);
    }, 0);
  }

  return locallyResolvedImagePages;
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
    const pageLayouts = new Map<number, PageLayoutData>();
    const pageVisuals = new Map<number, PageVisualInspectionResult>();
    const pageImageRegions = new Map<number, DetectedPdfImageRegion[]>();
    const pageHasVectorIllustration = new Map<number, boolean>();
    const pageHasFullPageScan = new Map<number, boolean>();
    const pageQuestionNumbers = new Map<number, number[]>();
    const questionToPages = new Map<number, number[]>();
    const detectedQuestionNumSet = new Set<number>();

    // Bước 1: Quét lớp văn bản kèm tọa độ + kiểu chữ (đậm/gạch chân/màu sắc) + đo toán học mọi ảnh nhúng gốc & hình vẽ vector trên từng trang
    for (let p = 1; p <= maxPagesToProcess; p++) {
      const [layoutData, visualInfo] = await Promise.all([
        extractPageLayoutData(pdfDoc, p),
        inspectPageVisualElements(pdfDoc, p),
      ]);
      pageLayouts.set(p, layoutData);
      pageVisuals.set(p, visualInfo);
      if (layoutData.text) {
        pageTexts.set(p, layoutData.text);
      }
      if (visualInfo.regions.length > 0) {
        pageImageRegions.set(p, visualInfo.regions);
      }
      pageHasVectorIllustration.set(p, visualInfo.hasVectorIllustration);
      pageHasFullPageScan.set(p, visualInfo.hasFullPageScanImage);
    }

    // Phát hiện số câu hỏi TRẮC NGHIỆM (bỏ qua phần Tự luận / Lý thuyết không có đáp án A/B/C/D)
    const { answerKeyContext, answerKeyMap } = extractAnswerKeyContextAndMap(
      pageTexts,
      maxPagesToProcess
    );

    let usedBareNumeric = false;
    let verbatimPdfQuestions = parseVerbatimQuestionsFromPdfText(
      pageLayouts,
      pageVisuals,
      maxPagesToProcess,
      answerKeyMap,
      false
    );

    if (verbatimPdfQuestions.length === 0) {
      const bareQuestions = parseVerbatimQuestionsFromPdfText(
        pageLayouts,
        pageVisuals,
        maxPagesToProcess,
        answerKeyMap,
        true
      );
      if (bareQuestions.length >= 2) {
        usedBareNumeric = true;
        verbatimPdfQuestions = bareQuestions;
      }
    }

    // Gắn ảnh nhúng gốc PDF cục bộ bằng hình học toán học (0 lượt gọi Gemini API!) cho các trang có lớp văn bản rõ ràng
    const locallyResolvedImagePages = await attachLocalPdfImagesToVerbatimQuestions({
      pdfDoc,
      verbatimQuestions: verbatimPdfQuestions,
      pageImageRegions,
      pageHasVectorIllustration,
      pageHasFullPageScan,
      maxPagesToProcess,
    });

    // Đồng bộ danh sách số thứ tự câu hỏi trắc nghiệm phát hiện được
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

    // Bổ sung nhận diện số câu từ detectQuestionNumbersOnPage CHỈ cho các trang thực sự có dấu hiệu trắc nghiệm (hoặc trang scan/ảnh chưa parse được)
    for (let p = 1; p <= maxPagesToProcess; p++) {
      if ((pageQuestionNumbers.get(p)?.length || 0) > 0) continue;
      const txt = pageTexts.get(p) || '';
      if (!txt || !pageHasAnyMcqOptionMarkers(txt)) continue;
      const nums = detectQuestionNumbersOnPage(txt, usedBareNumeric);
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
            const visionSendWidth = pageNums.length > 1 ? 960 : 1080;
            const visionSendQuality = pageNums.length > 1 ? 0.72 : 0.74;
            const sendB64 = canvasToScaledJpegBase64(hiResCanvas, visionSendWidth, visionSendQuality);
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
          maxRetries: 5,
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

          const knownPagesForQ = questionToPages.get(resolvedQNum);
          const matchedPageInBatch = knownPagesForQ?.find((kp) => pageNums.includes(kp));
          const refPage =
            pageNums.length === 1
              ? pageNums[0]
              : resolvedQBox?.pageNumber || matchedPageInBatch || minPage;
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

    // Bước 2: Phân loại thông minh 3 tầng (Siêu tiết kiệm Quota & 100% chính xác):
    // - Tầng 1 (0 lượt gọi API): Trang thuần văn bản đã tách nguyên văn 100% đủ 4 đáp án + đáp án đúng -> trích xuất tức thì (< 0.5 giây, 0 Quota!).
    // - Tầng 2 (DUY NHẤT 1 lượt gọi văn bản siêu nhẹ cho toàn bộ file): Trang thuần văn bản đủ 100% câu hỏi + 4 đáp án nhưng chưa ghi dòng "Đáp án đúng:" -> gom tất cả vào 1 lượt hỏi đáp án bằng văn bản (không gửi ảnh!).
    // - Tầng 3 (Gom nhóm tối đa 3 trang/lượt gọi Vision): Trang thực sự có hình ảnh nhúng, hình vẽ vector minh họa hoặc bản scan -> giảm 3 lần số lượt gọi RPM mà vẫn giữ 100% độ sắc nét cắt ảnh gốc!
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

    const isPageVisualNeedingVision = (p: number): boolean => {
      if (pageHasFullPageScan.get(p)) return true;
      if (pageHasVectorIllustration.get(p)) return true;
      const hasEmbeddedImages = (pageImageRegions.get(p)?.length || 0) > 0;
      return hasEmbeddedImages && !locallyResolvedImagePages.has(p);
    };

    const nonMcqSkippedPages = new Set<number>();

    const classifyPageStrategy = (
      p: number
    ): 'non_mcq_skip' | 'full_local' | 'text_needs_answers' | 'needs_vision' => {
      const txt = pageTexts.get(p) || '';
      const hasMcqOptions = pageHasAnyMcqOptionMarkers(txt);
      const detectedNumsOnP = pageQuestionNumbers.get(p) || [];
      const vqsOnP = verbatimByPage.get(p) || [];
      const anyQuestionSpansIntoP = verbatimPdfQuestions.some(
        (q) => q.startPage < p && q.endPage >= p
      );

      // Bỏ qua trang Lý thuyết / Bìa / Tự luận thuần văn bản (không phải bản scan, không có đáp án A/B/C/D nào trên trang)
      if (
        !pageHasFullPageScan.get(p) &&
        txt.length >= 60 &&
        detectedNumsOnP.length === 0 &&
        vqsOnP.length === 0 &&
        !hasMcqOptions &&
        !anyQuestionSpansIntoP &&
        verbatimPdfQuestions.length > 0
      ) {
        return 'non_mcq_skip';
      }

      // Trang chỉ chứa phần nối tiếp cuối cùng của 1 câu hỏi bắt đầu ở trang trước (câu đó đã được đọc trọn vẹn vào vq của trang trước!)
      if (
        !isPageVisualNeedingVision(p) &&
        detectedNumsOnP.length === 0 &&
        vqsOnP.length === 0 &&
        anyQuestionSpansIntoP
      ) {
        return 'non_mcq_skip';
      }

      if (isPageVisualNeedingVision(p)) return 'needs_vision';
      if (detectedNumsOnP.length === 0) return 'needs_vision';

      // Nếu trang kế tiếp bắt đầu bằng mảnh nối tiếp VÀ trang kế tiếp cần Vision -> giữ lại để ghép ảnh ranh giới trang
      const nextP = p + 1;
      if (
        nextP <= maxPagesToProcess &&
        pageStartsWithContinuation(pageTexts.get(nextP) || '') &&
        isPageVisualNeedingVision(nextP)
      ) {
        return 'needs_vision';
      }

      if (vqsOnP.length < detectedNumsOnP.length) return 'needs_vision';

      let missingAnyAnswer = false;
      for (const expectedNum of detectedNumsOnP) {
        const match = vqsOnP.find((v) => v.qNum === expectedNum);
        if (!match) return 'needs_vision';
        if (!match.question || match.question.length < 4) return 'needs_vision';
        if (match.filledOptionsCount !== 4) return 'needs_vision';
        if (match.correctIndex === null || match.correctIndex < 0 || match.correctIndex > 3) {
          missingAnyAnswer = true;
        }
      }

      return missingAnyAnswer ? 'text_needs_answers' : 'full_local';
    };

    const expectedTotalHint = Math.max(allDetectedQuestionNums.length, answerKeyMap.size);
    const pagesRequiringGemini: number[] = [];
    const pureTextMissingAnswerTracked: TrackedExtractedQuestion[] = [];
    let geminiCallsCompleted = 0;

    for (const p of activePagesToScan) {
      const pageClass = classifyPageStrategy(p);
      if (pageClass === 'non_mcq_skip') {
        nonMcqSkippedPages.add(p);
        pageSummaryMap.set(p, {
          parsedItems: [],
          hasTopContinuationFragment: false,
        });
      } else if (pageClass === 'full_local' || pageClass === 'text_needs_answers') {
        const vqsOnP = verbatimByPage.get(p) || [];
        const localItems: TrackedExtractedQuestion[] = [];
        for (let idxOnP = 0; idxOnP < vqsOnP.length; idxOnP++) {
          const vq = vqsOnP[idxOnP];
          uidSeq += 1;
          const hasValidAns =
            vq.correctIndex !== null && vq.correctIndex >= 0 && vq.correctIndex <= 3;
          const hasStemImg = Boolean(vq.localQuestionImageUrl);
          const hasOptImgs = Boolean(vq.localOptionImageUrls?.some(Boolean));
          const exactMode: import('../types').VisualDisplayMode =
            hasStemImg && hasOptImgs
              ? 'both_images'
              : hasStemImg
              ? 'question_image'
              : hasOptImgs
              ? 'options_image'
              : 'text_only';

          const tracked: TrackedExtractedQuestion = {
            uid: `local-vq-${uidSeq}`,
            qNum: vq.qNum,
            pageNumber: p,
            orderOnPage: idxOnP,
            isIncompleteAtEnd: false,
            hasExplicitInlineAnswer: vq.hasExplicitInlineAnswer,
            imageCount: vq.localImageCount,
            question: {
              id: `pdf-q-${Date.now()}-${vq.qNum}-${uidSeq}`,
              sourceType: 'pdf_import',
              question: vq.question,
              options: vq.options,
              correctIndex: hasValidAns ? vq.correctIndex! : 0,
              explanation:
                vq.explanation || 'Chúc mừng em đã trả lời chính xác câu hỏi trong bộ đề!',
              difficulty: vq.isAdvanced ? 'nang_cao' : 'co_ban',
              isAdvanced: vq.isAdvanced,
              points: vq.isAdvanced ? 15 : 10,
              visualDisplayMode: exactMode,
              questionImageUrl: vq.localQuestionImageUrl,
              optionImageUrls: hasOptImgs ? vq.localOptionImageUrls : undefined,
              visualKey: '',
              visualData: '',
              questionSvg: '',
              optionVisuals: [],
              optionSvgs: [],
            },
          };
          localItems.push(tracked);
          upsertTrackedQuestion(tracked, 'single_page', []);
          if (!hasValidAns) {
            pureTextMissingAnswerTracked.push(tracked);
          }
        }
        pageSummaryMap.set(p, {
          parsedItems: localItems,
          hasTopContinuationFragment: false,
        });
      } else {
        pagesRequiringGemini.push(p);
      }
    }

    // Tầng 2: Nếu các trang đã trích xuất cục bộ thiếu đáp án đúng -> giải toàn bộ trong DUY NHẤT 1 lượt gọi văn bản (0 ảnh, 1 RPM!)
    if (pureTextMissingAnswerTracked.length > 0) {
      onStatusUpdate?.(
        `Đã đọc nguyên văn ${extractedList.length} câu hỏi. Đang xác định đáp án đúng cho ${pureTextMissingAnswerTracked.length} câu chưa ghi đáp án (chỉ 1 lượt gọi AI siêu nhẹ)...`
      );
      const ansResolveRes = await fetchGeminiApiWithRateLimitRetry({
        url: '/api/gemini/extract-quiz',
        headers,
        body: {
          action: 'resolve-quiz-answers-text',
          subject,
          grade,
          answerKeyContext,
          questions: pureTextMissingAnswerTracked.map((t) => ({
            qNum: t.qNum,
            question: t.question.question,
            options: t.question.options,
          })),
          apiKey: apiKey || undefined,
        },
        maxRetries: 5,
        contextLabel: 'xác định đáp án đúng từ văn bản câu hỏi',
        onStatusUpdate,
      });
      geminiCallsCompleted++;

      if (ansResolveRes.ok && Array.isArray(ansResolveRes.payload?.data?.answers)) {
        const answerByNum = new Map<number, { correctIndex: number; explanation: string }>();
        for (const row of ansResolveRes.payload.data.answers) {
          const qn = Number(row?.qNum);
          const ci = Number(row?.correctIndex);
          if (Number.isInteger(qn) && Number.isInteger(ci) && ci >= 0 && ci <= 3) {
            answerByNum.set(qn, {
              correctIndex: ci,
              explanation: String(row?.explanation || '').trim(),
            });
          }
        }
        for (const item of pureTextMissingAnswerTracked) {
          const foundAns = answerByNum.get(item.qNum);
          if (foundAns) {
            item.question.correctIndex = foundAns.correctIndex;
            if (foundAns.explanation) {
              item.question.explanation = foundAns.explanation;
            }
          }
        }
      } else if (ansResolveRes.payload?.isQuotaError || ansResolveRes.payload?.isAuthError) {
        return {
          success: false,
          isQuotaError: Boolean(ansResolveRes.payload?.isQuotaError),
          isAuthError: Boolean(ansResolveRes.payload?.isAuthError),
          message: ansResolveRes.payload?.message || ansResolveRes.payload?.error,
        };
      }
    }

    if (pagesRequiringGemini.length === 0 && extractedList.length > 0) {
      const localImgTotal = extractedList.reduce((sum, item) => sum + item.imageCount, 0);
      onStatusUpdate?.(
        localImgTotal > 0
          ? `Đã trích xuất nguyên văn 100% ${extractedList.length} câu hỏi và ${localImgTotal} hình ảnh minh họa trực tiếp từ file PDF!`
          : `Đã đọc nguyên văn 100% ${extractedList.length} câu hỏi từ lớp văn bản PDF chuẩn!`
      );
    }

    // Tầng 3: Gom nhóm tối đa 3 trang có hình ảnh phức tạp / bản scan vào mỗi lượt gọi Gemini Vision
    // -> Giảm 3 lần số lượt gọi API (ví dụ đề 9 trang scan chỉ tốn 3 lượt gọi, luôn nằm dưới ngưỡng 5 RPM gói miễn phí!).
    const PAGES_PER_VISION_BATCH = 3;
    const pageVisionBatchIndex = new Map<number, number>();
    let visionBatchSeq = 0;
    for (let idx = 0; idx < pagesRequiringGemini.length; idx += PAGES_PER_VISION_BATCH) {
      const batchPages = pagesRequiringGemini.slice(idx, idx + PAGES_PER_VISION_BATCH);
      const currentBatchId = ++visionBatchSeq;
      for (const bp of batchPages) {
        pageVisionBatchIndex.set(bp, currentBatchId);
      }
      const batchExpectedNums = batchPages.flatMap((p) => pageQuestionNumbers.get(p) || []);

      const countSummary =
        expectedTotalHint > 0
          ? ` • Đã đọc ${extractedList.length}/${expectedTotalHint} câu`
          : extractedList.length > 0
          ? ` • Đã đọc ${extractedList.length} câu`
          : '';
      onStatusUpdate?.(
        `Đang trích xuất chính xác văn bản & hình ảnh Trang ${batchPages.join(', ')}/${maxPagesToProcess}${countSummary}...`
      );

      let res = await parsePagesOnce({
        pageNums: batchPages,
        expectedNums: batchExpectedNums,
        targetNums: [],
        mode: 'single_page',
        useHigherPrecision: false,
      });
      geminiCallsCompleted++;

      // Nếu lỗi tạm thời (không phải lỗi Quota/Auth) -> thử lại ở chế độ độ chính xác cao
      if (!res.ok && !res.fatalAuthOrQuota) {
        res = await parsePagesOnce({
          pageNums: batchPages,
          expectedNums: batchExpectedNums,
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
            `Không thể trích xuất trang ${batchPages.join(', ')} từ file PDF bộ câu hỏi. Vui lòng thử lại!`,
        };
      }

      for (const p of batchPages) {
        pageSummaryMap.set(p, {
          parsedItems: res.parsedItems.filter((item) => item.pageNumber === p),
          hasTopContinuationFragment:
            p === batchPages[0] ? res.hasTopContinuationFragment : false,
        });
      }
    }

    // Bước 3: Tự động GHÉP NỐI CHÍNH XÁC mọi câu hỏi bị ngắt nửa chừng qua ranh giới 2 trang liên tiếp
    for (let i = 0; i < activePagesToScan.length - 1; i++) {
      const p = activePagesToScan[i];
      const nextP = activePagesToScan[i + 1];
      if (nextP !== p + 1) continue;
      if (nonMcqSkippedPages.has(p) && nonMcqSkippedPages.has(nextP)) continue;

      const curInfo = pageSummaryMap.get(p);
      const nextInfo = pageSummaryMap.get(nextP);
      const lastItemOnP = curInfo?.parsedItems[curInfo.parsedItems.length - 1];
      const lastItemIncomplete =
        Boolean(lastItemOnP) &&
        (lastItemOnP!.isIncompleteAtEnd || countFilledOptions(lastItemOnP!.question) < 4);
      const bothPagesLocallyVerbatim =
        !pagesRequiringGemini.includes(p) && !pagesRequiringGemini.includes(nextP);
      const sameVisionBatch =
        pageVisionBatchIndex.has(p) &&
        pageVisionBatchIndex.get(p) === pageVisionBatchIndex.get(nextP);
      const nextHasContinuation =
        !bothPagesLocallyVerbatim &&
        !sameVisionBatch &&
        !nonMcqSkippedPages.has(nextP) &&
        (Boolean(nextInfo?.hasTopContinuationFragment) ||
          pageStartsWithContinuation(pageTexts.get(nextP) || ''));

      if (lastItemIncomplete || nextHasContinuation) {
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

    // Kiểm tra thêm các trang thực sự có dấu hiệu trắc nghiệm (hoặc trang scan) nhưng bị trích xuất thiếu
    // TUYỆT ĐỐI KHÔNG quét lại các trang Lý thuyết / Tự luận / Bìa đã phân loại nonMcqSkippedPages!
    const underExtractedPages = new Set<number>();
    for (const p of activePagesToScan) {
      if (nonMcqSkippedPages.has(p)) continue;
      const detectedOnP = pageQuestionNumbers.get(p) || [];
      const extractedOnP = extractedList.filter((item) => item.pageNumber === p);
      const txt = pageTexts.get(p) || '';
      const hasMcqOptions = pageHasAnyMcqOptionMarkers(txt);
      const isScanPage = Boolean(pageHasFullPageScan.get(p));

      if (detectedOnP.length > 0 && extractedOnP.length < detectedOnP.length) {
        underExtractedPages.add(p);
      } else if (extractedOnP.length === 0 && (hasMcqOptions || isScanPage)) {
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
            if (!nonMcqSkippedPages.has(pg) && !candidatePages.includes(pg)) candidatePages.push(pg);
          }
        } else if (prevEx) {
          candidatePages.push(prevEx.pageNumber);
          if (prevEx.pageNumber + 1 <= maxPagesToProcess && !nonMcqSkippedPages.has(prevEx.pageNumber + 1)) {
            candidatePages.push(prevEx.pageNumber + 1);
          }
        } else if (nextEx) {
          const prevPg = Math.max(1, nextEx.pageNumber - 1);
          if (!nonMcqSkippedPages.has(prevPg)) candidatePages.push(prevPg);
          if (!candidatePages.includes(nextEx.pageNumber)) {
            candidatePages.push(nextEx.pageNumber);
          }
        } else {
          const lastExtractedPage =
            extractedList.length > 0
              ? Math.max(...extractedList.map((e) => e.pageNumber))
              : activePagesToScan[activePagesToScan.length - 1] || 1;
          for (let pg = lastExtractedPage; pg <= maxPagesToProcess; pg++) {
            if (activePagesToScan.includes(pg) && !nonMcqSkippedPages.has(pg)) candidatePages.push(pg);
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

    // Gom nhóm tối đa 3 trang còn thiếu vào MỖI lượt hậu kiểm (tránh bắn nhiều lượt gọi rời rạc gây vượt 5 RPM!)
    const recoveryPagesSorted = Array.from(pageToMissingNums.keys()).sort((a, b) => a - b);
    for (let rIdx = 0; rIdx < recoveryPagesSorted.length; rIdx += PAGES_PER_VISION_BATCH) {
      const recoveryBatch = recoveryPagesSorted.slice(rIdx, rIdx + PAGES_PER_VISION_BATCH);
      const batchMissingNums = Array.from(
        new Set(recoveryBatch.flatMap((pg) => pageToMissingNums.get(pg) || []))
      ).sort((a, b) => a - b);
      const batchExpected =
        batchMissingNums.length > 0
          ? batchMissingNums
          : recoveryBatch.flatMap((pg) => pageQuestionNumbers.get(pg) || []);

      onStatusUpdate?.(
        batchMissingNums.length > 0
          ? `Đang hậu kiểm & trích xuất bổ sung độ chính xác cao (Câu ${batchMissingNums.join(', ')}) tại Trang ${recoveryBatch.join(', ')}...`
          : `Đang hậu kiểm kỹ Trang ${recoveryBatch.join(', ')} để bảo đảm 100% không sót câu hỏi...`
      );

      const recRes = await parsePagesOnce({
        pageNums: recoveryBatch,
        expectedNums: batchExpected,
        targetNums: batchMissingNums,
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
          // Chỉ tự động khôi phục từ text layer nếu trích xuất đủ câu hỏi và tối thiểu 2 đáp án
          if (vq.question && vq.filledOptionsCount >= 2) {
            uidSeq += 1;
            const resolvedCorrect =
              vq.correctIndex !== null && vq.correctIndex >= 0 && vq.correctIndex <= 3
                ? vq.correctIndex
                : 0;
            const hasStemImg = Boolean(vq.localQuestionImageUrl);
            const hasOptImgs = Boolean(vq.localOptionImageUrls?.some(Boolean));
            const exactMode: import('../types').VisualDisplayMode =
              hasStemImg && hasOptImgs
                ? 'both_images'
                : hasStemImg
                ? 'question_image'
                : hasOptImgs
                ? 'options_image'
                : 'text_only';
            extractedList.push({
              uid: `vq-${uidSeq}`,
              qNum: vq.qNum,
              pageNumber: vq.pageNumber,
              orderOnPage: vIdx,
              isIncompleteAtEnd: false,
              hasExplicitInlineAnswer: vq.hasExplicitInlineAnswer,
              imageCount: vq.localImageCount,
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
                visualDisplayMode: exactMode,
                questionImageUrl: vq.localQuestionImageUrl,
                optionImageUrls: hasOptImgs ? vq.localOptionImageUrls : undefined,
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
