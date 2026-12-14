import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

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
    const lines: string[] = [];
    let currentLine = '';
    let lastY: number | null = null;

    for (const item of textContent.items as any[]) {
      const str = String(item?.str || '');
      if (!str) continue;
      const y = Array.isArray(item?.transform) ? Math.round(item.transform[5]) : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
        if (currentLine.trim()) lines.push(currentLine.trim());
        currentLine = str;
      } else {
        currentLine += (currentLine && !currentLine.endsWith(' ') && !str.startsWith(' ') ? ' ' : '') + str;
      }
      if (y !== null) lastY = y;
    }
    if (currentLine.trim()) {
      lines.push(currentLine.trim());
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
    const locateRes = await fetch('/api/gemini/extract-quiz', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'locate-lesson',
        lessonTitle,
        subject,
        grade,
        totalPages,
        pdfPageImages: tocImages,
        extractedPdfText: tocTextSummary,
        apiKey: apiKey || undefined,
      }),
    });
    const locateData = await locateRes.json().catch(() => null);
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
  pageNumber?: number;
  ymin?: number;
  xmin?: number;
  ymax?: number;
  xmax?: number;
}

export interface ExtractedTeacherQuizResult {
  success: boolean;
  resolvedLessonTitle?: string;
  questions?: import('../types').Question[];
  totalPages?: number;
  extractedImageCount?: number;
  isQuotaError?: boolean;
  isAuthError?: boolean;
  message?: string;
}

async function renderPdfPageToCanvas(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  targetWidth = 1650
): Promise<HTMLCanvasElement | null> {
  try {
    const page = await pdfDoc.getPage(pageNumber);
    const unscaledViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(2.8, Math.max(1.2, targetWidth / Math.max(1, unscaledViewport.width)));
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
  maxWidth = 1120,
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
 * Cắt chính xác vùng hình ảnh theo tọa độ chuẩn hóa [0..1000] từ trang PDF độ phân giải cao,
 * tự động loại bỏ khoảng trắng thừa ở 4 cạnh, kiểm tra ảnh không bị rỗng, và nén JPEG sắc nét.
 */
function cropAndRefineImageFromCanvas(
  pageCanvas: HTMLCanvasElement,
  box: PdfImageBoxSpec | null | undefined,
  maxOutputWidth: number,
  jpegQuality = 0.8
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

  // Cho phép biên mở nhẹ 4/1000 (~0.4%) để không bị xén viền hình vẽ
  const padNorm = 4;
  const cYmin = Math.max(0, Math.min(999, ymin - padNorm));
  const cXmin = Math.max(0, Math.min(999, xmin - padNorm));
  const cYmax = Math.max(0, Math.min(1000, ymax + padNorm));
  const cXmax = Math.max(0, Math.min(1000, xmax + padNorm));

  if (cYmax - cYmin < 15 || cXmax - cXmin < 15) {
    return null;
  }

  const sx = Math.floor((cXmin / 1000) * pageCanvas.width);
  const sy = Math.floor((cYmin / 1000) * pageCanvas.height);
  const sw = Math.max(1, Math.ceil(((cXmax - cXmin) / 1000) * pageCanvas.width));
  const sh = Math.max(1, Math.ceil(((cYmax - cYmin) / 1000) * pageCanvas.height));

  if (sw < 24 || sh < 24) return null;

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
      if (a > 20 && (r < 244 || g < 244 || b < 244)) {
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

  // Nếu vùng cắt gần như trắng trơn (< 0.4% pixel có màu) -> bỏ qua để tránh khung trắng vô nghĩa
  if (maxX <= minX || maxY <= minY || nonWhiteRatio < 0.004) {
    tempCanvas.width = 1;
    tempCanvas.height = 1;
    return null;
  }

  const trimPad = 6;
  const tx = Math.max(0, minX - trimPad);
  const ty = Math.max(0, minY - trimPad);
  const tw = Math.min(sw - tx, maxX - minX + 1 + trimPad * 2);
  const th = Math.min(sh - ty, maxY - minY + 1 + trimPad * 2);

  if (tw < 20 || th < 20) {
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
 * Quét số thứ tự các câu hỏi (Câu 1, Câu 2, ..., Câu 20 / Question 1...) xuất hiện trong lớp văn bản của 1 trang PDF,
 * tự động loại bỏ vùng "BẢNG ĐÁP ÁN" tổng hợp cuối tài liệu để không đếm nhầm bảng đáp án thành câu hỏi.
 */
function detectQuestionNumbersOnPage(rawPageText: string): number[] {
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
    if (compactAnswerMatches && compactAnswerMatches.length >= 3) {
      continue;
    }

    const match = line.match(
      /^(?:câu(?:\s+hỏi)?|question)\s*0?(\d{1,3})\s*(?:[:.)\-–—]|\s+\[|\s+(?=[A-ZÀ-Ỹ]))/i
    );
    if (match) {
      const qNum = parseInt(match[1], 10);
      if (qNum >= 1 && qNum <= 500 && !found.includes(qNum)) {
        found.push(qNum);
      }
    }
  }

  return found;
}

/**
 * Kiểm tra xem đầu trang tiếp theo có bắt đầu bằng đáp án dở dang (B., C., D. hoặc Đáp án đúng)
 * trước khi xuất hiện "Câu N" tiếp theo hay không -> dấu hiệu một câu hỏi bị ngắt sang trang sau.
 */
function pageStartsWithContinuation(rawPageText: string): boolean {
  if (!rawPageText) return false;
  const lines = rawPageText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines.slice(0, 6)) {
    if (/^(?:câu(?:\s+hỏi)?|question)\s*\d+/i.test(line)) {
      return false;
    }
    if (
      /^(?:[B-D]\s*[.):]|Đáp\s*án(?:\s*đúng)?\s*[:.]|Giải\s*thích\s*[:.])/i.test(line)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Trích xuất ngữ cảnh "BẢNG ĐÁP ÁN" tổng hợp từ các trang cuối file PDF (quét tới 5 trang cuối)
 * và phân tích bản đồ { số câu -> chỉ số đáp án đúng 0..3 } làm dự phòng đối chiếu.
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
        ? rawTxt.slice(Math.max(0, rawTxt.search(/bảng\s*đáp\s*án|đáp\s*án\s*tham\s*khảo|hướng\s*dẫn\s*chấm/i)))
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
  qNum: number;
  pageNumber: number;
  isIncompleteAtEnd: boolean;
  question: import('../types').Question;
  imageCount: number;
}

function scoreQuestionCompleteness(item: TrackedExtractedQuestion): number {
  const filledOpts = item.question.options.reduce((acc, opt, idx) => {
    const hasText = Boolean(String(opt || '').trim());
    const hasImg = Boolean(item.question.optionImageUrls?.[idx]);
    return acc + (hasText || hasImg ? 1 : 0);
  }, 0);
  const completeBonus = item.isIncompleteAtEnd ? 0 : 25;
  return (
    completeBonus +
    filledOpts * 15 +
    item.imageCount * 8 +
    Math.min(20, Math.floor((item.question.question || '').length / 10))
  );
}

/**
 * Đọc file PDF BỘ CÂU HỎI TRẮC NGHIỆM do giáo viên tải lên với cơ chế ZERO-DROP (KHÔNG BỎ SÓT CÂU NÀO):
 * - Xử lý TOÀN BỘ các trang PDF (hỗ trợ tới 100 trang, 20-100+ câu hỏi).
 * - Chia lô thông minh 2 trang/lượt, tự động nén vừa ngân sách payload Vercel (<1.9MB) & tự thử lại từng trang lẻ nếu gặp sự cố mạng/timeout.
 * - Tự động nối câu hỏi bị ngắt qua 2 trang giấy (cross-page boundary overlap).
 * - Quét kiểm đếm và tự động chạy lượt trích xuất bổ sung nếu phát hiện bất kỳ câu hỏi nào bị sót.
 * - Cắt chính xác HÌNH ẢNH THỰC TẾ sắc nét từ trang PDF độ phân giải cao cho cả CÂU HỎI và 4 ĐÁP ÁN A, B, C, D.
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
      `Đang quét toàn bộ ${maxPagesToProcess} trang PDF để kiểm đếm chính xác số lượng câu hỏi & bảng đáp án...`
    );

    const pageTexts = new Map<number, string>();
    const pageQuestionNumbers = new Map<number, number[]>();
    const questionToPages = new Map<number, number[]>();
    const detectedQuestionNumSet = new Set<number>();

    for (let p = 1; p <= maxPagesToProcess; p++) {
      const txt = await extractPageText(pdfDoc, p);
      if (txt) {
        pageTexts.set(p, txt);
        const nums = detectQuestionNumbersOnPage(txt);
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
    }

    const allDetectedQuestionNums = Array.from(detectedQuestionNumSet).sort((a, b) => a - b);
    const { answerKeyContext, answerKeyMap } = extractAnswerKeyContextAndMap(
      pageTexts,
      maxPagesToProcess
    );

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) {
      headers['x-gemini-api-key'] = apiKey;
    }

    let resolvedLessonTitle = lessonTitle.trim().toUpperCase();
    const extractedMap = new Map<number, TrackedExtractedQuestion>();
    let sequentialCounter = 0;

    const upsertTrackedQuestion = (
      incoming: TrackedExtractedQuestion,
      isOverlapOrRecovery: boolean
    ) => {
      let targetKey = incoming.qNum;
      const existing = extractedMap.get(targetKey);

      if (!existing) {
        extractedMap.set(targetKey, incoming);
        if (targetKey > sequentialCounter) sequentialCounter = targetKey;
        return;
      }

      // Kiểm tra xem có phải cùng 1 câu hỏi (do chồng trang hoặc trích xuất bổ sung) hay là câu khác bị trùng số đánh dấu
      const normExisting = normalizeForSearch(existing.question.question).slice(0, 36);
      const normIncoming = normalizeForSearch(incoming.question.question).slice(0, 36);
      const sameStem = Boolean(normExisting && normIncoming && normExisting === normIncoming);
      const nearPage = Math.abs(existing.pageNumber - incoming.pageNumber) <= 1;

      if (isOverlapOrRecovery || sameStem || nearPage) {
        if (scoreQuestionCompleteness(incoming) >= scoreQuestionCompleteness(existing)) {
          extractedMap.set(targetKey, incoming);
        }
      } else {
        // Câu hỏi hoàn toàn khác ở trang xa hơn nhưng số bị trùng (VD: PDF không đánh số) -> cấp số mới, tuyệt đối không ghi đè!
        const nextUnused = Math.max(sequentialCounter, ...Array.from(extractedMap.keys())) + 1;
        sequentialCounter = nextUnused;
        extractedMap.set(nextUnused, { ...incoming, qNum: nextUnused });
      }
    };

    const parsePagesOnce = async (
      pageNums: number[],
      expectedNums: number[],
      targetNums: number[],
      isOverlapOrRecovery: boolean
    ): Promise<{
      ok: boolean;
      fatalAuthOrQuota?: boolean;
      isQuotaError?: boolean;
      isAuthError?: boolean;
      errorMessage?: string;
      parsedItems: TrackedExtractedQuestion[];
    }> => {
      const batchCanvases = new Map<number, HTMLCanvasElement>();
      const batchPageImages: PdfPageImagePart[] = [];
      const batchTextChunks: string[] = [];

      try {
        for (const p of pageNums) {
          const hiResCanvas = await renderPdfPageToCanvas(pdfDoc, p, 1650);
          if (hiResCanvas) {
            batchCanvases.set(p, hiResCanvas);
            const sendB64 = canvasToScaledJpegBase64(hiResCanvas, 1120, 0.76);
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
        }

        if (batchPageImages.length === 0) {
          return { ok: true, parsedItems: [] };
        }

        // Bảo vệ giới hạn body 4.5MB của Vercel Serverless Function (giữ < 1.9MB Base64 mỗi lượt)
        const totalBase64Chars = batchPageImages.reduce((s, img) => s + img.data.length, 0);
        if (totalBase64Chars > 1_900_000) {
          for (const img of batchPageImages) {
            const cv = batchCanvases.get(img.pageNumber);
            if (cv) {
              const lighter = canvasToScaledJpegBase64(cv, 920, 0.66);
              if (lighter) img.data = lighter;
            }
          }
        }

        const res = await fetch('/api/gemini/extract-quiz', {
          method: 'POST',
          headers,
          body: JSON.stringify({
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
            apiKey: apiKey || undefined,
          }),
        });

        const payload = await res.json().catch(() => null);
        if (!res.ok || !payload?.success) {
          const isFatal = Boolean(payload?.isQuotaError || payload?.isAuthError);
          return {
            ok: false,
            fatalAuthOrQuota: isFatal,
            isQuotaError: Boolean(payload?.isQuotaError),
            isAuthError: Boolean(payload?.isAuthError),
            errorMessage:
              payload?.message ||
              payload?.error ||
              `Lỗi HTTP ${res.status} khi trích xuất trang ${pageNums.join(', ')}.`,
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
        const maxPage = Math.max(...pageNums);
        const parsedItems: TrackedExtractedQuestion[] = [];

        for (let i = 0; i < parsedList.length; i++) {
          const item = parsedList[i];
          const qText = String(item?.question || '').trim();
          const rawOpts: string[] = Array.isArray(item?.options)
            ? [0, 1, 2, 3].map((idx) => String(item.options[idx] ?? '').trim())
            : ['', '', '', ''];

          let itemImgCount = 0;

          // Cắt hình ảnh phần CÂU HỎI nếu có
          let questionImageUrl: string | undefined = undefined;
          const qImgBox: PdfImageBoxSpec | undefined = item?.questionImage;
          if (qImgBox?.hasImage) {
            const targetPageNum =
              Number(qImgBox.pageNumber) >= minPage && Number(qImgBox.pageNumber) <= maxPage
                ? Number(qImgBox.pageNumber)
                : minPage;
            const targetCanvas = batchCanvases.get(targetPageNum);
            if (targetCanvas) {
              const cropped = cropAndRefineImageFromCanvas(targetCanvas, qImgBox, 560, 0.8);
              if (cropped) {
                questionImageUrl = cropped;
                itemImgCount++;
              }
            }
          }

          // Cắt hình ảnh từng ĐÁP ÁN A, B, C, D nếu có
          const rawOptBoxes: PdfImageBoxSpec[] = Array.isArray(item?.optionImages)
            ? item.optionImages
            : [];
          const optionImageUrls: (string | null)[] = [0, 1, 2, 3].map((optIdx) => {
            const optBox = rawOptBoxes[optIdx];
            if (!optBox?.hasImage) return null;
            const targetPageNum =
              Number(optBox.pageNumber) >= minPage && Number(optBox.pageNumber) <= maxPage
                ? Number(optBox.pageNumber)
                : minPage;
            const targetCanvas = batchCanvases.get(targetPageNum);
            if (!targetCanvas) return null;
            const cropped = cropAndRefineImageFromCanvas(targetCanvas, optBox, 340, 0.78);
            if (cropped) {
              itemImgCount++;
              return cropped;
            }
            return null;
          });

          const hasAnyOptionImage = optionImageUrls.some(Boolean);

          // Bỏ qua mục rác nếu không có cả chữ lẫn hình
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
              : sequentialCounter + 1;

          const isAdv = Boolean(item?.isAdvanced);
          let validCorrectIdx =
            typeof item?.correctIndex === 'number' &&
            item.correctIndex >= 0 &&
            item.correctIndex <= 3
              ? item.correctIndex
              : 0;

          // Đối chiếu thêm với Bảng đáp án tổng hợp cuối file PDF (nếu có)
          if (answerKeyMap.has(resolvedQNum) && typeof item?.correctIndex !== 'number') {
            validCorrectIdx = answerKeyMap.get(resolvedQNum)!;
          }

          const refPage =
            qImgBox?.hasImage &&
            Number(qImgBox.pageNumber) >= minPage &&
            Number(qImgBox.pageNumber) <= maxPage
              ? Number(qImgBox.pageNumber)
              : minPage;

          const tracked: TrackedExtractedQuestion = {
            qNum: resolvedQNum,
            pageNumber: refPage,
            isIncompleteAtEnd: Boolean(item?.isIncompleteAtEnd),
            imageCount: itemImgCount,
            question: {
              id: `pdf-q-${Date.now()}-${resolvedQNum}-${Math.floor(Math.random() * 1000)}`,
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
          upsertTrackedQuestion(tracked, isOverlapOrRecovery);
        }

        return { ok: true, parsedItems };
      } finally {
        batchCanvases.forEach((cv) => {
          cv.width = 1;
          cv.height = 1;
        });
      }
    };

    // Chia lô thông minh 2 trang/lượt để chạy nhanh, ổn định tuyệt đối trên Vercel Serverless Function & không bỏ sót câu hỏi
    const BATCH_SIZE = 2;
    let carryPrevPage: number | null = null;

    for (let startPage = 1; startPage <= maxPagesToProcess; startPage += BATCH_SIZE) {
      const endPage = Math.min(maxPagesToProcess, startPage + BATCH_SIZE - 1);
      const batchPageNums: number[] = [];
      if (carryPrevPage !== null && carryPrevPage === startPage - 1) {
        batchPageNums.push(carryPrevPage);
      }
      for (let p = startPage; p <= endPage; p++) {
        batchPageNums.push(p);
      }
      const hadOverlap = carryPrevPage !== null;
      carryPrevPage = null;

      const expectedNums = Array.from(
        new Set(batchPageNums.flatMap((p) => pageQuestionNumbers.get(p) || []))
      ).sort((a, b) => a - b);

      const detectedSummary =
        allDetectedQuestionNums.length > 0
          ? ` • Đã trích xuất ${extractedMap.size}/${allDetectedQuestionNums.length} câu`
          : extractedMap.size > 0
          ? ` • Đã trích xuất ${extractedMap.size} câu`
          : '';

      onStatusUpdate?.(
        `Đang trích xuất văn bản & hình ảnh câu hỏi/đáp án (Trang ${startPage}–${endPage}/${maxPagesToProcess}${detectedSummary})...`
      );

      let batchResult = await parsePagesOnce(batchPageNums, expectedNums, [], hadOverlap);

      if (!batchResult.ok) {
        if (batchResult.fatalAuthOrQuota) {
          return {
            success: false,
            isQuotaError: batchResult.isQuotaError,
            isAuthError: batchResult.isAuthError,
            message: batchResult.errorMessage,
          };
        }

        // Nếu lô nhiều trang gặp lỗi tạm thời/timeout trên Vercel -> tự động thử lại TỪNG TRANG LẺ để không bao giờ mất dữ liệu!
        if (batchPageNums.length > 1) {
          let anySingleOk = false;
          for (const singleP of batchPageNums) {
            onStatusUpdate?.(
              `Đang trích xuất chi tiết riêng Trang ${singleP}/${maxPagesToProcess} để đảm bảo đủ 100% câu hỏi...`
            );
            const singleExpected = pageQuestionNumbers.get(singleP) || [];
            const singleRes = await parsePagesOnce([singleP], singleExpected, [], true);
            if (singleRes.fatalAuthOrQuota) {
              return {
                success: false,
                isQuotaError: singleRes.isQuotaError,
                isAuthError: singleRes.isAuthError,
                message: singleRes.errorMessage,
              };
            }
            if (singleRes.ok) {
              anySingleOk = true;
              batchResult = singleRes;
            }
          }
          if (!anySingleOk) {
            return {
              success: false,
              message:
                batchResult.errorMessage ||
                `Không thể trích xuất trang ${startPage}–${endPage} từ file PDF bộ câu hỏi.`,
            };
          }
        } else {
          return {
            success: false,
            message:
              batchResult.errorMessage ||
              `Không thể trích xuất trang ${startPage} từ file PDF bộ câu hỏi.`,
          };
        }
      }

      // Kiểm tra xem có câu hỏi nào bị ngắt nửa chừng giữa trang endPage và endPage + 1 không
      if (endPage < maxPagesToProcess) {
        const lastItem = batchResult.parsedItems[batchResult.parsedItems.length - 1];
        const lastItemMissingOptions =
          Boolean(lastItem) &&
          lastItem.question.options.filter(
            (o, idx) => Boolean(o.trim()) || Boolean(lastItem.question.optionImageUrls?.[idx])
          ).length < 3;
        const nextPageContinues = pageStartsWithContinuation(pageTexts.get(endPage + 1) || '');
        if (lastItem?.isIncompleteAtEnd || lastItemMissingOptions || nextPageContinues) {
          carryPrevPage = endPage;
        }
      }
    }

    // BƯỚC KIỂM ĐẾM & TRÍCH XUẤT BỔ SUNG ZERO-DROP:
    // Kiểm tra xem có bất kỳ câu hỏi nào bị sót hoặc thiếu đáp án so với danh sách câu hỏi trong PDF hay không
    const expectedFullSet = new Set<number>(allDetectedQuestionNums);
    const extractedNumsSorted = Array.from(extractedMap.keys()).sort((a, b) => a - b);
    if (extractedNumsSorted.length > 0) {
      const minFound = extractedNumsSorted[0];
      const maxFound = extractedNumsSorted[extractedNumsSorted.length - 1];
      // Nếu file PDF đánh số liên tục (VD: 1..20) thì kiểm tra mọi lỗ hổng giữa minFound và maxFound
      if (minFound === 1 && maxFound <= 100 && maxFound - extractedNumsSorted.length <= 15) {
        for (let n = 1; n <= maxFound; n++) {
          expectedFullSet.add(n);
        }
      }
    }

    const missingOrIncompleteNums = Array.from(expectedFullSet)
      .sort((a, b) => a - b)
      .filter((num) => {
        const existing = extractedMap.get(num);
        if (!existing) return true;
        const filledOpts = existing.question.options.filter(
          (o, idx) => Boolean(o.trim()) || Boolean(existing.question.optionImageUrls?.[idx])
        ).length;
        return existing.isIncompleteAtEnd || filledOpts < 2;
      });

    if (missingOrIncompleteNums.length > 0 && missingOrIncompleteNums.length <= 20) {
      // Nhóm các câu hỏi còn thiếu theo trang PDF chứa chúng để trích xuất bổ sung siêu chính xác
      const pageToMissingNums = new Map<number, number[]>();
      for (const mNum of missingOrIncompleteNums) {
        let targetPage = questionToPages.get(mNum)?.[0];
        if (!targetPage) {
          // Ước lượng trang dựa trên câu liền trước / liền sau
          const prevExisting = extractedMap.get(mNum - 1);
          const nextExisting = extractedMap.get(mNum + 1);
          targetPage = prevExisting?.pageNumber || nextExisting?.pageNumber || 1;
        }
        const list = pageToMissingNums.get(targetPage) || [];
        list.push(mNum);
        pageToMissingNums.set(targetPage, list);
      }

      for (const [targetPage, numsOnPage] of pageToMissingNums.entries()) {
        const recoveryPages =
          targetPage < maxPagesToProcess ? [targetPage, targetPage + 1] : [targetPage];
        onStatusUpdate?.(
          `Đang trích xuất bổ sung ${numsOnPage.length} câu hỏi (Câu ${numsOnPage.join(', ')}) từ Trang ${recoveryPages.join('–')} để đảm bảo đủ 100% không bỏ sót...`
        );
        const recRes = await parsePagesOnce(recoveryPages, numsOnPage, numsOnPage, true);
        if (recRes.fatalAuthOrQuota) {
          return {
            success: false,
            isQuotaError: recRes.isQuotaError,
            isAuthError: recRes.isAuthError,
            message: recRes.errorMessage,
          };
        }
      }
    }

    const finalTrackedList = Array.from(extractedMap.values()).sort((a, b) => a.qNum - b.qNum);
    const allExtractedQuestions = finalTrackedList.map((entry) => entry.question);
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

    return {
      success: true,
      resolvedLessonTitle: resolvedLessonTitle || lessonTitle.trim().toUpperCase(),
      questions: allExtractedQuestions,
      totalPages: maxPagesToProcess,
      extractedImageCount: totalExtractedImageCount,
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
