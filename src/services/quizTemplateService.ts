/**
 * Dịch vụ tạo và tải về FILE MẪU BỘ CÂU HỎI TRẮC NGHIỆM CÓ HÌNH ẢNH MINH HỌA TRỰC QUAN
 * - Hỗ trợ tải cả File PDF mẫu (để giáo viên xem cấu trúc chuẩn và thử tải lên ngay lập tức)
 * - Hỗ trợ tải File Word (.doc) mẫu có nhúng sẵn hình ảnh PNG sắc nét (để giáo viên chỉnh sửa
 *   câu hỏi, dán hình ảnh của riêng mình trong Word / Google Docs rồi xuất sang PDF tải lên ứng dụng).
 */

type IllustrationId =
  | 'monitor_highlight'
  | 'icon_word'
  | 'icon_powerpoint'
  | 'icon_excel'
  | 'icon_paint'
  | 'computer_setup_print'
  | 'device_mouse'
  | 'device_keyboard'
  | 'device_printer'
  | 'device_speaker'
  | 'google_maps_card';

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Vẽ các hình minh họa trực quan chất lượng cao (vector sắc nét trên Canvas)
 * dùng chung cho cả file PDF mẫu và file Word (.doc) mẫu.
 */
function drawIllustration(
  ctx: CanvasRenderingContext2D,
  id: IllustrationId,
  x: number,
  y: number,
  w: number,
  h: number
) {
  ctx.save();
  ctx.translate(x, y);

  // Nền hộp hình minh họa gọn gàng, tương phản rõ
  roundRectPath(ctx, 0, 0, w, h, 14);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#cbd5e1';
  ctx.stroke();

  const cx = w / 2;
  const cy = h / 2;

  switch (id) {
    case 'monitor_highlight': {
      // Bộ máy tính để bàn với Màn hình được khoanh đỏ nổi bật
      // Màn hình
      const mx = w * 0.16;
      const my = h * 0.14;
      const mw = w * 0.44;
      const mh = h * 0.48;

      // Vòng khoanh đỏ nổi bật quanh màn hình
      ctx.save();
      ctx.setLineDash([8, 5]);
      roundRectPath(ctx, mx - 12, my - 10, mw + 24, mh + 34, 16);
      ctx.fillStyle = 'rgba(239, 68, 68, 0.08)';
      ctx.fill();
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = '#ef4444';
      ctx.stroke();
      ctx.restore();

      // Khung màn hình
      roundRectPath(ctx, mx, my, mw, mh, 10);
      ctx.fillStyle = '#1e293b';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#475569';
      ctx.stroke();

      // Mặt hiển thị xanh dương có hình phong cảnh
      roundRectPath(ctx, mx + 9, my + 9, mw - 18, mh - 18, 5);
      ctx.fillStyle = '#0ea5e9';
      ctx.fill();

      // Mặt trời & núi trên màn hình
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(mx + mw * 0.28, my + mh * 0.34, 10, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#0284c7';
      ctx.beginPath();
      ctx.moveTo(mx + 9, my + mh - 9);
      ctx.lineTo(mx + mw * 0.38, my + mh * 0.48);
      ctx.lineTo(mx + mw * 0.65, my + mh * 0.7);
      ctx.lineTo(mx + mw * 0.82, my + mh * 0.44);
      ctx.lineTo(mx + mw - 9, my + mh - 9);
      ctx.closePath();
      ctx.fill();

      // Chân đế màn hình
      ctx.fillStyle = '#64748b';
      ctx.fillRect(mx + mw * 0.42, my + mh, mw * 0.16, 14);
      roundRectPath(ctx, mx + mw * 0.25, my + mh + 13, mw * 0.5, 8, 4);
      ctx.fillStyle = '#475569';
      ctx.fill();

      // Thân máy (CPU Case) bên phải
      const caseX = w * 0.68;
      const caseY = h * 0.14;
      const caseW = w * 0.17;
      const caseH = h * 0.62;
      roundRectPath(ctx, caseX, caseY, caseW, caseH, 8);
      ctx.fillStyle = '#334155';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#1e293b';
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(caseX + 10, caseY + 14, caseW - 20, 12);
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(caseX + caseW / 2, caseY + caseH * 0.55, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#22c55e';
      ctx.beginPath();
      ctx.arc(caseX + caseW - 14, caseY + 20, 3, 0, Math.PI * 2);
      ctx.fill();

      // Bàn phím & Chuột phía dưới
      roundRectPath(ctx, w * 0.17, h * 0.78, w * 0.42, h * 0.13, 6);
      ctx.fillStyle = '#475569';
      ctx.fill();
      for (let i = 0; i < 8; i++) {
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(w * 0.19 + i * (w * 0.048), h * 0.81, w * 0.036, h * 0.035);
      }
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(w * 0.28, h * 0.86, w * 0.2, h * 0.03);

      // Chuột
      roundRectPath(ctx, w * 0.63, h * 0.77, w * 0.08, h * 0.15, 14);
      ctx.fillStyle = '#334155';
      ctx.fill();
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(w * 0.665, h * 0.79, w * 0.012, h * 0.045);

      // Nhãn mũi tên đỏ chỉ bộ phận được hỏi
      ctx.fillStyle = '#dc2626';
      ctx.font = 'bold 15px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Bộ phận được khoanh đỏ (?)', mx + mw / 2, h * 0.1);
      break;
    }

    case 'icon_word': {
      // Biểu tượng Microsoft Word (W)
      roundRectPath(ctx, cx - 34, cy - 42, 82, 84, 12);
      ctx.fillStyle = '#2563eb';
      ctx.fill();
      ctx.strokeStyle = '#93c5fd';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = '#dbeafe';
        ctx.fillRect(cx - 2, cy - 26 + i * 16, 38, 6);
      }

      roundRectPath(ctx, cx - 54, cy - 28, 52, 56, 10);
      ctx.fillStyle = '#1d4ed8';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = '900 34px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('W', cx - 28, cy + 2);
      break;
    }

    case 'icon_powerpoint': {
      // Biểu tượng Microsoft PowerPoint (P)
      roundRectPath(ctx, cx - 34, cy - 42, 82, 84, 12);
      ctx.fillStyle = '#ea580c';
      ctx.fill();
      ctx.strokeStyle = '#fdba74';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Biểu đồ tròn nhỏ trên slide
      ctx.fillStyle = '#fed7aa';
      ctx.beginPath();
      ctx.arc(cx + 16, cy - 8, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#9a3412';
      ctx.beginPath();
      ctx.moveTo(cx + 16, cy - 8);
      ctx.arc(cx + 16, cy - 8, 18, -Math.PI / 2, 0);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffedd5';
      ctx.fillRect(cx - 2, cy + 20, 38, 6);

      roundRectPath(ctx, cx - 54, cy - 28, 52, 56, 10);
      ctx.fillStyle = '#c2410c';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = '900 34px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('P', cx - 28, cy + 2);
      break;
    }

    case 'icon_excel': {
      // Biểu tượng Microsoft Excel (X)
      roundRectPath(ctx, cx - 34, cy - 42, 82, 84, 12);
      ctx.fillStyle = '#16a34a';
      ctx.fill();
      ctx.strokeStyle = '#86efac';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 2; c++) {
          ctx.fillStyle = (r + c) % 2 === 0 ? '#bbf7d0' : '#86efac';
          ctx.fillRect(cx - 2 + c * 20, cy - 28 + r * 15, 16, 11);
        }
      }

      roundRectPath(ctx, cx - 54, cy - 28, 52, 56, 10);
      ctx.fillStyle = '#15803d';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = '900 34px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('X', cx - 28, cy + 2);
      break;
    }

    case 'icon_paint': {
      // Biểu tượng bảng màu vẽ Paint
      ctx.fillStyle = '#fde68a';
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(cx - 4, cy + 2, 48, 36, -0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Lỗ cầm bảng màu
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.arc(cx + 18, cy + 14, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      const dots = [
        { dx: -26, dy: -8, c: '#ef4444' },
        { dx: -6, dy: -20, c: '#3b82f6' },
        { dx: 18, dy: -16, c: '#22c55e' },
        { dx: -24, dy: 14, c: '#a855f7' },
      ];
      for (const d of dots) {
        ctx.fillStyle = d.c;
        ctx.beginPath();
        ctx.arc(cx + d.dx, cy + d.dy, 8.5, 0, Math.PI * 2);
        ctx.fill();
      }

      // Cọ vẽ
      ctx.strokeStyle = '#92400e';
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx + 10, cy + 2);
      ctx.lineTo(cx + 46, cy + 36);
      ctx.stroke();
      ctx.fillStyle = '#ec4899';
      ctx.beginPath();
      ctx.arc(cx + 8, cy, 8, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'computer_setup_print': {
      // Laptop có văn bản + mũi tên nối sang ô thiết bị dấu ? để in ra giấy
      roundRectPath(ctx, w * 0.08, h * 0.16, w * 0.34, h * 0.56, 8);
      ctx.fillStyle = '#1e293b';
      ctx.fill();
      roundRectPath(ctx, w * 0.1, h * 0.2, w * 0.3, h * 0.46, 4);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      // Các dòng văn bản trên màn hình laptop
      ctx.fillStyle = '#2563eb';
      ctx.fillRect(w * 0.13, h * 0.26, w * 0.16, 7);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(w * 0.13, h * 0.36, w * 0.24, 5);
      ctx.fillRect(w * 0.13, h * 0.44, w * 0.22, 5);
      ctx.fillRect(w * 0.13, h * 0.52, w * 0.18, 5);
      // Đế laptop
      roundRectPath(ctx, w * 0.05, h * 0.72, w * 0.4, h * 0.1, 4);
      ctx.fillStyle = '#64748b';
      ctx.fill();

      // Mũi tên chuyển dữ liệu
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(w * 0.47, h * 0.48);
      ctx.lineTo(w * 0.61, h * 0.48);
      ctx.stroke();
      ctx.fillStyle = '#0284c7';
      ctx.beginPath();
      ctx.moveTo(w * 0.64, h * 0.48);
      ctx.lineTo(w * 0.58, h * 0.38);
      ctx.lineTo(w * 0.58, h * 0.58);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#0369a1';
      ctx.font = 'bold 13px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('In ra giấy', w * 0.54, h * 0.33);

      // Ô dấu ? kết nối thiết bị
      ctx.save();
      ctx.setLineDash([7, 5]);
      roundRectPath(ctx, w * 0.68, h * 0.16, w * 0.25, h * 0.66, 12);
      ctx.fillStyle = '#fef3c7';
      ctx.fill();
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = '#d97706';
      ctx.font = '900 44px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('?', w * 0.805, h * 0.49);
      break;
    }

    case 'device_mouse': {
      // Chuột máy tính
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy - 30);
      ctx.quadraticCurveTo(cx + 2, cy - 46, cx + 22, cy - 44);
      ctx.stroke();

      roundRectPath(ctx, cx - 26, cy - 30, 52, 74, 26);
      ctx.fillStyle = '#334155';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#0f172a';
      ctx.stroke();

      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - 26, cy - 2);
      ctx.lineTo(cx + 26, cy - 2);
      ctx.moveTo(cx, cy - 30);
      ctx.lineTo(cx, cy - 2);
      ctx.stroke();

      roundRectPath(ctx, cx - 4.5, cy - 22, 9, 15, 4);
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
      break;
    }

    case 'device_keyboard': {
      // Bàn phím máy tính
      roundRectPath(ctx, cx - 62, cy - 28, 124, 58, 9);
      ctx.fillStyle = '#1e293b';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#475569';
      ctx.stroke();

      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 7; col++) {
          roundRectPath(ctx, cx - 53 + col * 15.5, cy - 19 + row * 15, 11.5, 10, 2);
          ctx.fillStyle = row === 0 ? '#f1f5f9' : '#cbd5e1';
          ctx.fill();
        }
      }
      roundRectPath(ctx, cx - 53, cy + 12, 18, 10, 2);
      ctx.fillStyle = '#94a3b8';
      ctx.fill();
      roundRectPath(ctx, cx - 30, cy + 12, 60, 10, 3);
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
      roundRectPath(ctx, cx + 35, cy + 12, 18, 10, 2);
      ctx.fillStyle = '#94a3b8';
      ctx.fill();
      break;
    }

    case 'device_printer': {
      // Máy in đang in trang giấy
      roundRectPath(ctx, cx - 30, cy - 42, 60, 24, 3);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 2;
      ctx.stroke();

      roundRectPath(ctx, cx - 52, cy - 22, 104, 42, 9);
      ctx.fillStyle = '#334155';
      ctx.fill();
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.fillStyle = '#22c55e';
      ctx.beginPath();
      ctx.arc(cx + 36, cy - 8, 4.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#0f172a';
      ctx.fillRect(cx - 34, cy + 6, 68, 12);

      // Trang giấy in ra phía dưới
      roundRectPath(ctx, cx - 28, cy + 12, 56, 32, 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#0284c7';
      ctx.fillRect(cx - 20, cy + 20, 40, 4);
      ctx.fillStyle = '#64748b';
      ctx.fillRect(cx - 20, cy + 28, 32, 4);
      ctx.fillRect(cx - 20, cy + 35, 26, 3.5);
      break;
    }

    case 'device_speaker': {
      // Cặp loa máy tính
      for (const offset of [-32, 32]) {
        roundRectPath(ctx, cx + offset - 20, cy - 36, 40, 74, 8);
        ctx.fillStyle = '#1e293b';
        ctx.fill();
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = '#0f172a';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx + offset, cy - 14, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(cx + offset, cy + 14, 14, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(cx + offset, cy + 14, 5, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'google_maps_card': {
      // Thẻ đánh giá địa điểm trên Google Maps
      roundRectPath(ctx, 16, 12, w - 32, h - 24, 12);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#93c5fd';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Ghim đỏ Google Maps bên trái
      const pinX = 56;
      const pinY = h * 0.42;
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(pinX, pinY - 6, 18, Math.PI, 0);
      ctx.lineTo(pinX, pinY + 26);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(pinX, pinY - 6, 7, 0, Math.PI * 2);
      ctx.fill();

      // Tiêu đề địa điểm & sao đánh giá
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 17px Arial, sans-serif';
      ctx.fillText('Bảo tàng Lịch sử Quốc gia', 92, 42);

      ctx.fillStyle = '#d97706';
      ctx.font = 'bold 16px Arial, sans-serif';
      ctx.fillText('4.9 ★★★★★  (1.250 đánh giá xác thực)', 92, 68);

      ctx.fillStyle = '#15803d';
      ctx.font = 'bold 14px Arial, sans-serif';
      ctx.fillText('● Đang mở cửa: 08:00 - 17:00  •  Có 480 ảnh thực tế', 92, 94);

      ctx.fillStyle = '#475569';
      ctx.font = 'italic 13px Arial, sans-serif';
      ctx.fillText('Nhận xét gần đây: "Không gian sạch đẹp, hướng dẫn rất nhiệt tình!"', 92, 118);
      break;
    }
  }

  ctx.restore();
}

function renderIllustrationToPngDataUrl(id: IllustrationId, width: number, height: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  drawIllustration(ctx, id, 4, 4, width - 8, height - 8);
  const url = canvas.toDataURL('image/png');
  canvas.width = 1;
  canvas.height = 1;
  return url;
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number
): number {
  const words = text.split(/\s+/);
  let line = '';
  let curY = y;

  for (let i = 0; i < words.length; i++) {
    const testLine = line ? `${line} ${words[i]}` : words[i];
    const metrics = ctx.measureText(testLine);
    if (metrics.width > maxWidth && line) {
      ctx.fillText(line, x, curY);
      line = words[i];
      curY += lineHeight;
    } else {
      line = testLine;
    }
  }
  if (line) {
    ctx.fillText(line, x, curY);
    curY += lineHeight;
  }
  return curY;
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  const binary = window.atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Trình đóng gói PDF 1.4 chuẩn quốc tế (thuần TypeScript, không cần thư viện ngoài)
 * ghép các trang JPEG độ phân giải cao thành tệp PDF chuẩn A4 (595.28 x 841.89 pt)
 * mở được trên mọi trình xem PDF (Chrome, Edge, Acrobat, macOS Preview) và đọc lại 100% bằng pdfjs-dist!
 */
function buildPdfFromJpegPages(
  pages: { jpegBytes: Uint8Array; widthPx: number; heightPx: number }[]
): Blob {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // Object 0 là free entry
  let byteLength = 0;

  const pushStr = (str: string) => {
    const bytes = encoder.encode(str);
    chunks.push(bytes);
    byteLength += bytes.length;
  };
  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    byteLength += bytes.length;
  };

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  // Object 1: Catalog
  // Object 2: Pages
  // Với mỗi trang i (0..N-1):
  //   Page obj = 3 + i * 3
  //   Image XObject = 4 + i * 3
  //   Content stream = 5 + i * 3
  const pageCount = pages.length;
  const pageObjIds: number[] = [];
  for (let i = 0; i < pageCount; i++) {
    pageObjIds.push(3 + i * 3);
  }

  // Obj 1: Catalog
  offsets.push(byteLength);
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Obj 2: Pages
  offsets.push(byteLength);
  pushStr(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>\nendobj\n`
  );

  const pageWidthPt = 595.28;
  const pageHeightPt = 841.89;

  for (let i = 0; i < pageCount; i++) {
    const page = pages[i];
    const pageObjId = 3 + i * 3;
    const imgObjId = 4 + i * 3;
    const contentObjId = 5 + i * 3;
    const imgName = `/Im${i + 1}`;

    // Page Object
    offsets.push(byteLength);
    pushStr(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidthPt} ${pageHeightPt}] /Resources << /XObject << ${imgName} ${imgObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
    );

    // Image XObject
    offsets.push(byteLength);
    pushStr(
      `${imgObjId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${page.widthPx} /Height ${page.heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpegBytes.length} >>\nstream\n`
    );
    pushBytes(page.jpegBytes);
    pushStr('\nendstream\nendobj\n');

    // Content Stream drawing the full-page JPEG
    const drawCmd = `q\n${pageWidthPt} 0 0 ${pageHeightPt} 0 0 cm\n${imgName} Do\nQ\n`;
    const drawBytes = encoder.encode(drawCmd);
    offsets.push(byteLength);
    pushStr(
      `${contentObjId} 0 obj\n<< /Length ${drawBytes.length} >>\nstream\n`
    );
    pushBytes(drawBytes);
    pushStr('endstream\nendobj\n');
  }

  // Xref table
  const xrefStart = byteLength;
  const totalObjects = offsets.length;
  pushStr(`xref\n0 ${totalObjects}\n`);
  pushStr('0000000000 65535 f \n');
  for (let objId = 1; objId < totalObjects; objId++) {
    const offStr = String(offsets[objId]).padStart(10, '0');
    pushStr(`${offStr} 00000 n \n`);
  }

  pushStr(
    `trailer\n<< /Size ${totalObjects} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`
  );

  const combined = new Uint8Array(byteLength);
  let pos = 0;
  for (const chunk of chunks) {
    combined.set(chunk, pos);
    pos += chunk.length;
  }

  return new Blob([combined], { type: 'application/pdf' });
}

function triggerFileDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

/**
 * Tạo trang 1 & trang 2 của FILE MẪU BỘ CÂU HỎI PDF (kèm hình ảnh minh họa ở cả phần câu hỏi lẫn phần đáp án)
 */
function renderSampleQuizPages(): { jpegBytes: Uint8Array; widthPx: number; heightPx: number }[] {
  const W = 1240;
  const H = 1754;
  const marginX = 72;
  const contentW = W - marginX * 2;

  // ==================== TRANG 1 ====================
  const c1 = document.createElement('canvas');
  c1.width = W;
  c1.height = H;
  const ctx1 = c1.getContext('2d')!;
  ctx1.fillStyle = '#ffffff';
  ctx1.fillRect(0, 0, W, H);

  // Banner tiêu đề chuẩn
  roundRectPath(ctx1, marginX, 52, contentW, 134, 18);
  ctx1.fillStyle = '#1e3a8a';
  ctx1.fill();
  ctx1.fillStyle = '#fde047';
  ctx1.font = 'bold 30px Arial, sans-serif';
  ctx1.textAlign = 'center';
  ctx1.fillText('MẪU BỘ CÂU HỎI TRẮC NGHIỆM CÓ HÌNH ẢNH MINH HỌA', W / 2, 102);

  ctx1.fillStyle = '#ffffff';
  ctx1.font = 'bold 22px Arial, sans-serif';
  ctx1.fillText('BÀI 1: LÀM QUEN VỚI MÁY TÍNH VÀ PHẦN MỀM HỌC TẬP', W / 2, 138);

  ctx1.fillStyle = '#bfdbfe';
  ctx1.font = '17px Arial, sans-serif';
  ctx1.fillText(
    'Môn: Tin học • Hỗ trợ nhận diện chính xác văn bản & hình ảnh ở CẢ CÂU HỎI lẫn 4 ĐÁP ÁN A, B, C, D',
    W / 2,
    170
  );

  // Hộp hướng dẫn nhanh cho giáo viên
  roundRectPath(ctx1, marginX, 204, contentW, 92, 12);
  ctx1.fillStyle = '#fefce8';
  ctx1.fill();
  ctx1.strokeStyle = '#facc15';
  ctx1.lineWidth = 2;
  ctx1.stroke();
  ctx1.textAlign = 'left';
  ctx1.fillStyle = '#854d0e';
  ctx1.font = 'bold 18px Arial, sans-serif';
  ctx1.fillText('HƯỚNG DẪN SOẠN ĐỀ CHUẨN:', marginX + 20, 234);
  ctx1.fillStyle = '#334155';
  ctx1.font = '16px Arial, sans-serif';
  ctx1.fillText(
    '• Ghi rõ "Câu 1:", 4 đáp án A, B, C, D và dòng "Đáp án đúng: X" (kèm "Giải thích:" nếu có).',
    marginX + 20,
    260
  );
  ctx1.fillText(
    '• Có thể chèn hình ảnh vào CÂU HỎI, vào từng ĐÁP ÁN A/B/C/D hoặc CẢ HAI — xuất ra PDF rồi tải lên ứng dụng.',
    marginX + 20,
    284
  );

  // ---------- CÂU 1: HÌNH ẢNH TRONG CÂU HỎI + 4 ĐÁP ÁN VĂN BẢN ----------
  let y1 = 338;
  ctx1.fillStyle = '#0f172a';
  ctx1.font = 'bold 22px Arial, sans-serif';
  y1 = drawWrappedText(
    ctx1,
    'Câu 1: Quan sát hình ảnh bộ máy tính bên dưới. Bộ phận đang được khoanh viền đỏ có chức năng chính là gì?',
    marginX,
    y1,
    contentW,
    32
  );

  // Vẽ hình minh họa câu hỏi 1
  drawIllustration(ctx1, 'monitor_highlight', marginX + 210, y1 + 8, 670, 260);
  y1 += 298;

  ctx1.font = '20px Arial, sans-serif';
  ctx1.fillStyle = '#1e293b';
  const q1Opts = [
    'A. Dùng để gõ chữ cái, số và các ký tự vào máy tính.',
    'B. Hiển thị thông tin, hình ảnh và kết quả làm việc của máy tính.',
    'C. Điều khiển con trỏ và chọn các biểu tượng trên máy tính.',
    'D. Xử lý và lưu trữ toàn bộ dữ liệu bên trong máy tính.',
  ];
  for (const opt of q1Opts) {
    y1 = drawWrappedText(ctx1, opt, marginX + 24, y1, contentW - 24, 30);
    y1 += 4;
  }

  ctx1.fillStyle = '#15803d';
  ctx1.font = 'bold 19px Arial, sans-serif';
  ctx1.fillText('Đáp án đúng: B', marginX + 24, y1 + 10);
  ctx1.fillStyle = '#475569';
  ctx1.font = 'italic 17px Arial, sans-serif';
  y1 = drawWrappedText(
    ctx1,
    'Giải thích: Bộ phận được khoanh đỏ là màn hình máy tính, có chức năng hiển thị văn bản, hình ảnh và kết quả làm việc.',
    marginX + 24,
    y1 + 38,
    contentW - 24,
    26
  );

  // Đường kẻ phân cách
  ctx1.strokeStyle = '#cbd5e1';
  ctx1.lineWidth = 2;
  ctx1.beginPath();
  ctx1.moveTo(marginX, y1 + 18);
  ctx1.lineTo(W - marginX, y1 + 18);
  ctx1.stroke();

  // ---------- CÂU 2: HÌNH ẢNH TRONG CẢ 4 ĐÁP ÁN A, B, C, D ----------
  let y2 = y1 + 58;
  ctx1.fillStyle = '#0f172a';
  ctx1.font = 'bold 22px Arial, sans-serif';
  y2 = drawWrappedText(
    ctx1,
    'Câu 2: Trong 4 biểu tượng phần mềm dưới đây, biểu tượng nào là phần mềm soạn thảo văn bản Microsoft Word?',
    marginX,
    y2,
    contentW,
    32
  );

  const cardW = 490;
  const cardH = 210;
  const gapX = 116;
  const gapY = 26;
  const opt2Items: { label: string; caption: string; icon: IllustrationId }[] = [
    { label: 'A.', caption: 'Microsoft Word', icon: 'icon_word' },
    { label: 'B.', caption: 'Microsoft PowerPoint', icon: 'icon_powerpoint' },
    { label: 'C.', caption: 'Microsoft Excel', icon: 'icon_excel' },
    { label: 'D.', caption: 'Phần mềm vẽ Paint', icon: 'icon_paint' },
  ];

  const startGridY = y2 + 16;
  opt2Items.forEach((item, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const bx = marginX + col * (cardW + gapX);
    const by = startGridY + row * (cardH + gapY);

    ctx1.fillStyle = '#1e3a8a';
    ctx1.font = 'bold 22px Arial, sans-serif';
    ctx1.textAlign = 'left';
    ctx1.fillText(`${item.label} ${item.caption}`, bx, by + 22);

    drawIllustration(ctx1, item.icon, bx + 45, by + 34, 340, 162);
  });

  const afterGridY = startGridY + 2 * (cardH + gapY) + 12;
  ctx1.fillStyle = '#15803d';
  ctx1.font = 'bold 19px Arial, sans-serif';
  ctx1.fillText('Đáp án đúng: A', marginX + 24, afterGridY);
  ctx1.fillStyle = '#475569';
  ctx1.font = 'italic 17px Arial, sans-serif';
  drawWrappedText(
    ctx1,
    'Giải thích: Biểu tượng chữ W màu xanh dương là Microsoft Word, dùng để soạn thảo văn bản.',
    marginX + 24,
    afterGridY + 28,
    contentW - 24,
    26
  );

  // Số trang 1
  ctx1.fillStyle = '#64748b';
  ctx1.font = '16px Arial, sans-serif';
  ctx1.textAlign = 'center';
  ctx1.fillText('Trang 1 / 2 — File mẫu chuẩn của ứng dụng Chinh Phục Đỉnh Tri Thức', W / 2, H - 36);

  const page1Jpeg = dataUrlToUint8Array(c1.toDataURL('image/jpeg', 0.9));
  c1.width = 1;
  c1.height = 1;

  // ==================== TRANG 2 ====================
  const c2 = document.createElement('canvas');
  c2.width = W;
  c2.height = H;
  const ctx2 = c2.getContext('2d')!;
  ctx2.fillStyle = '#ffffff';
  ctx2.fillRect(0, 0, W, H);

  // ---------- CÂU 3: HÌNH ẢNH Ở CẢ PHẦN CÂU HỎI VÀ CẢ 4 ĐÁP ÁN ----------
  let p2y = 76;
  ctx2.textAlign = 'left';
  ctx2.fillStyle = '#0f172a';
  ctx2.font = 'bold 22px Arial, sans-serif';
  p2y = drawWrappedText(
    ctx2,
    'Câu 3: Quan sát sơ đồ bên dưới. Để in bài văn từ máy tính ra trang giấy, em cần kết nối thêm thiết bị nào trong 4 hình dưới đây?',
    marginX,
    p2y,
    contentW,
    32
  );

  // Hình minh họa của phần CÂU HỎI 3
  drawIllustration(ctx2, 'computer_setup_print', marginX + 220, p2y + 10, 650, 210);
  p2y += 242;

  const opt3Items: { label: string; caption: string; icon: IllustrationId }[] = [
    { label: 'A.', caption: 'Chuột máy tính', icon: 'device_mouse' },
    { label: 'B.', caption: 'Bàn phím', icon: 'device_keyboard' },
    { label: 'C.', caption: 'Máy in', icon: 'device_printer' },
    { label: 'D.', caption: 'Loa máy tính', icon: 'device_speaker' },
  ];

  const card3H = 198;
  opt3Items.forEach((item, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const bx = marginX + col * (cardW + gapX);
    const by = p2y + row * (card3H + 20);

    ctx2.fillStyle = '#1e3a8a';
    ctx2.font = 'bold 21px Arial, sans-serif';
    ctx2.textAlign = 'left';
    ctx2.fillText(`${item.label} ${item.caption}`, bx, by + 22);

    drawIllustration(ctx2, item.icon, bx + 45, by + 32, 340, 152);
  });

  p2y += 2 * (card3H + 20) + 10;
  ctx2.fillStyle = '#15803d';
  ctx2.font = 'bold 19px Arial, sans-serif';
  ctx2.fillText('Đáp án đúng: C', marginX + 24, p2y);
  ctx2.fillStyle = '#475569';
  ctx2.font = 'italic 17px Arial, sans-serif';
  p2y = drawWrappedText(
    ctx2,
    'Giải thích: Máy in là thiết bị đầu ra giúp in văn bản và hình ảnh từ máy tính ra giấy.',
    marginX + 24,
    p2y + 28,
    contentW - 24,
    26
  );

  // Đường kẻ phân cách
  ctx2.strokeStyle = '#cbd5e1';
  ctx2.lineWidth = 2;
  ctx2.beginPath();
  ctx2.moveTo(marginX, p2y + 16);
  ctx2.lineTo(W - marginX, p2y + 16);
  ctx2.stroke();

  // ---------- CÂU 4: [Nâng cao] HÌNH ẢNH THẺ GOOGLE MAPS TRONG CÂU HỎI ----------
  p2y += 54;
  ctx2.fillStyle = '#7e22ce';
  ctx2.font = 'bold 22px Arial, sans-serif';
  p2y = drawWrappedText(
    ctx2,
    'Câu 4: [Nâng cao] Quan sát thẻ thông tin địa điểm trên Google Maps bên dưới. Nhận xét nào đánh giá đúng nhất về độ tin cậy của địa điểm này?',
    marginX,
    p2y,
    contentW,
    32
  );

  drawIllustration(ctx2, 'google_maps_card', marginX + 145, p2y + 12, 800, 156);
  p2y += 196;

  ctx2.font = '20px Arial, sans-serif';
  ctx2.fillStyle = '#1e293b';
  const q4Opts = [
    'A. Địa điểm không đáng tin cậy vì không có giờ mở cửa rõ ràng.',
    'B. Địa điểm ít người ghé thăm nên chưa có ảnh thực tế.',
    'C. Địa điểm chỉ có một đánh giá duy nhất nên không nên chọn.',
    'D. Địa điểm rất uy tín vì có điểm đánh giá cao (4.9 sao), nhiều lượt nhận xét xác thực và hàng trăm ảnh thực tế.',
  ];
  for (const opt of q4Opts) {
    p2y = drawWrappedText(ctx2, opt, marginX + 24, p2y, contentW - 24, 30);
    p2y += 4;
  }

  ctx2.fillStyle = '#15803d';
  ctx2.font = 'bold 19px Arial, sans-serif';
  ctx2.fillText('Đáp án đúng: D', marginX + 24, p2y + 10);
  ctx2.fillStyle = '#475569';
  ctx2.font = 'italic 17px Arial, sans-serif';
  p2y = drawWrappedText(
    ctx2,
    'Giải thích: Kết hợp số sao cao (4.9/5), số lượng đánh giá lớn (1.250), nhiều ảnh thực tế và nhận xét tích cực giúp xác định địa điểm uy tín.',
    marginX + 24,
    p2y + 38,
    contentW - 24,
    26
  );

  // Bảng đáp án tổng hợp cuối file
  roundRectPath(ctx2, marginX, Math.min(H - 148, p2y + 24), contentW, 64, 12);
  ctx2.fillStyle = '#ecfdf5';
  ctx2.fill();
  ctx2.strokeStyle = '#10b981';
  ctx2.lineWidth = 2;
  ctx2.stroke();
  ctx2.fillStyle = '#065f46';
  ctx2.font = 'bold 20px Arial, sans-serif';
  ctx2.textAlign = 'center';
  ctx2.fillText(
    'BẢNG ĐÁP ÁN TỔNG HỢP:   Câu 1: B   |   Câu 2: A   |   Câu 3: C   |   Câu 4: D',
    W / 2,
    Math.min(H - 148, p2y + 24) + 40
  );

  ctx2.fillStyle = '#64748b';
  ctx2.font = '16px Arial, sans-serif';
  ctx2.textAlign = 'center';
  ctx2.fillText('Trang 2 / 2 — File mẫu chuẩn của ứng dụng Chinh Phục Đỉnh Tri Thức', W / 2, H - 36);

  const page2Jpeg = dataUrlToUint8Array(c2.toDataURL('image/jpeg', 0.9));
  c2.width = 1;
  c2.height = 1;

  return [
    { jpegBytes: page1Jpeg, widthPx: W, heightPx: H },
    { jpegBytes: page2Jpeg, widthPx: W, heightPx: H },
  ];
}

/**
 * Tải về FILE PDF MẪU BỘ CÂU HỎI CÓ HÌNH ẢNH MINH HỌA TRỰC QUAN
 * Giáo viên có thể mở xem cấu trúc chuẩn hoặc tải lên lại ngay lập tức để kiểm thử ứng dụng!
 */
export function downloadSampleQuizPdfTemplate(): void {
  const pages = renderSampleQuizPages();
  const pdfBlob = buildPdfFromJpegPages(pages);
  triggerFileDownload(pdfBlob, 'Mau_Bo_Cau_Hoi_Trac_Nghiem_Co_Hinh_Anh.pdf');
}

/**
 * Tải về FILE WORD (.doc) MẪU BỘ CÂU HỎI CÓ NHÚNG SẴN HÌNH ẢNH MINH HỌA
 * Giáo viên mở bằng Microsoft Word / Google Docs để thay nội dung câu hỏi & dán hình ảnh của riêng mình,
 * sau đó bấm File -> Save As / Export -> PDF và tải file PDF lên ứng dụng!
 */
export function downloadSampleQuizWordTemplate(): void {
  const imgMonitor = renderIllustrationToPngDataUrl('monitor_highlight', 560, 220);
  const imgWord = renderIllustrationToPngDataUrl('icon_word', 260, 130);
  const imgPpt = renderIllustrationToPngDataUrl('icon_powerpoint', 260, 130);
  const imgExcel = renderIllustrationToPngDataUrl('icon_excel', 260, 130);
  const imgPaint = renderIllustrationToPngDataUrl('icon_paint', 260, 130);
  const imgSetup = renderIllustrationToPngDataUrl('computer_setup_print', 560, 190);
  const imgMouse = renderIllustrationToPngDataUrl('device_mouse', 260, 130);
  const imgKb = renderIllustrationToPngDataUrl('device_keyboard', 260, 130);
  const imgPrinter = renderIllustrationToPngDataUrl('device_printer', 260, 130);
  const imgSpeaker = renderIllustrationToPngDataUrl('device_speaker', 260, 130);
  const imgMaps = renderIllustrationToPngDataUrl('google_maps_card', 620, 140);

  const html = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office"
      xmlns:w="urn:schemas-microsoft-com:office:word"
      xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta charset="utf-8" />
  <title>Mẫu Bộ Câu Hỏi Trắc Nghiệm Có Hình Ảnh Minh Họa</title>
  <style>
    body { font-family: Arial, Tahoma, sans-serif; color: #0f172a; line-height: 1.5; margin: 24px; }
    .banner { background: #1e3a8a; color: #ffffff; padding: 16px 20px; border-radius: 10px; text-align: center; }
    .banner h1 { margin: 0 0 6px 0; font-size: 18pt; color: #fde047; }
    .banner h2 { margin: 0; font-size: 13pt; color: #ffffff; }
    .guide { background: #fefce8; border: 1.5px solid #eab308; padding: 12px 16px; border-radius: 8px; margin: 16px 0; font-size: 10.5pt; }
    .q-block { border-bottom: 1.5px solid #cbd5e1; padding: 14px 0 18px 0; page-break-inside: avoid; }
    .q-title { font-weight: bold; font-size: 12pt; margin-bottom: 10px; }
    .q-img { text-align: center; margin: 10px 0 12px 0; }
    .q-img img { max-width: 92%; border: 1px solid #cbd5e1; border-radius: 8px; }
    .opt-list p { margin: 4px 0 4px 16px; font-size: 11pt; }
    table.opt-grid { width: 100%; border-collapse: separate; border-spacing: 12px; margin: 8px 0; }
    table.opt-grid td { width: 50%; vertical-align: top; border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 10px; background: #f8fafc; }
    .opt-label { font-weight: bold; color: #1e3a8a; margin-bottom: 6px; font-size: 11pt; }
    .ans { color: #15803d; font-weight: bold; margin-top: 8px; font-size: 11pt; }
    .exp { color: #475569; font-style: italic; margin-top: 4px; font-size: 10.5pt; }
    .summary { background: #ecfdf5; border: 1.5px solid #10b981; padding: 10px 14px; border-radius: 8px; margin-top: 18px; font-weight: bold; color: #065f46; text-align: center; }
  </style>
</head>
<body>
  <div class="banner">
    <h1>MẪU BỘ CÂU HỎI TRẮC NGHIỆM CÓ HÌNH ẢNH MINH HỌA</h1>
    <h2>BÀI 1: LÀM QUEN VỚI MÁY TÍNH VÀ PHẦN MỀM HỌC TẬP</h2>
  </div>

  <div class="guide">
    <strong>HƯỚNG DẪN GIÁO VIÊN HOÀN THIỆN BỘ CÂU HỎI VÀ TẢI LÊN ỨNG DỤNG:</strong><br/>
    1. Chỉnh sửa tiêu đề bài học và nội dung từng câu hỏi (Câu 1, Câu 2, Câu 3...) trực tiếp trong file này.<br/>
    2. Thay thế hoặc dán hình ảnh minh họa của bài học vào <strong>phần Câu hỏi</strong>, vào <strong>từng Đáp án A/B/C/D</strong>, hoặc <strong>cả hai</strong>.<br/>
    3. Ghi rõ dòng <strong>Đáp án đúng: A/B/C/D</strong> (và <em>Giải thích:</em> nếu muốn) ngay dưới mỗi câu. Thêm nhãn <strong>[Nâng cao]</strong> cho câu vận dụng cao.<br/>
    4. Chọn <strong>File → Save As (Lưu dưới dạng) → Chọn định dạng PDF (*.pdf)</strong>, sau đó tải file PDF đó lên ứng dụng!
  </div>

  <div class="q-block">
    <div class="q-title">Câu 1: Quan sát hình ảnh bộ máy tính bên dưới. Bộ phận đang được khoanh viền đỏ có chức năng chính là gì?</div>
    <div class="q-img"><img src="${imgMonitor}" alt="Hình minh họa câu hỏi 1" /></div>
    <div class="opt-list">
      <p>A. Dùng để gõ chữ cái, số và các ký tự vào máy tính.</p>
      <p>B. Hiển thị thông tin, hình ảnh và kết quả làm việc của máy tính.</p>
      <p>C. Điều khiển con trỏ và chọn các biểu tượng trên máy tính.</p>
      <p>D. Xử lý và lưu trữ toàn bộ dữ liệu bên trong máy tính.</p>
    </div>
    <div class="ans">Đáp án đúng: B</div>
    <div class="exp">Giải thích: Bộ phận được khoanh đỏ là màn hình máy tính, có chức năng hiển thị văn bản, hình ảnh và kết quả làm việc.</div>
  </div>

  <div class="q-block">
    <div class="q-title">Câu 2: Trong 4 biểu tượng phần mềm dưới đây, biểu tượng nào là phần mềm soạn thảo văn bản Microsoft Word?</div>
    <table class="opt-grid">
      <tr>
        <td>
          <div class="opt-label">A. Microsoft Word</div>
          <div style="text-align:center;"><img src="${imgWord}" alt="Đáp án A" /></div>
        </td>
        <td>
          <div class="opt-label">B. Microsoft PowerPoint</div>
          <div style="text-align:center;"><img src="${imgPpt}" alt="Đáp án B" /></div>
        </td>
      </tr>
      <tr>
        <td>
          <div class="opt-label">C. Microsoft Excel</div>
          <div style="text-align:center;"><img src="${imgExcel}" alt="Đáp án C" /></div>
        </td>
        <td>
          <div class="opt-label">D. Phần mềm vẽ Paint</div>
          <div style="text-align:center;"><img src="${imgPaint}" alt="Đáp án D" /></div>
        </td>
      </tr>
    </table>
    <div class="ans">Đáp án đúng: A</div>
    <div class="exp">Giải thích: Biểu tượng chữ W màu xanh dương là Microsoft Word, dùng để soạn thảo văn bản.</div>
  </div>

  <div class="q-block">
    <div class="q-title">Câu 3: Quan sát sơ đồ bên dưới. Để in bài văn từ máy tính ra trang giấy, em cần kết nối thêm thiết bị nào trong 4 hình dưới đây?</div>
    <div class="q-img"><img src="${imgSetup}" alt="Hình minh họa câu hỏi 3" /></div>
    <table class="opt-grid">
      <tr>
        <td>
          <div class="opt-label">A. Chuột máy tính</div>
          <div style="text-align:center;"><img src="${imgMouse}" alt="Đáp án A" /></div>
        </td>
        <td>
          <div class="opt-label">B. Bàn phím</div>
          <div style="text-align:center;"><img src="${imgKb}" alt="Đáp án B" /></div>
        </td>
      </tr>
      <tr>
        <td>
          <div class="opt-label">C. Máy in</div>
          <div style="text-align:center;"><img src="${imgPrinter}" alt="Đáp án C" /></div>
        </td>
        <td>
          <div class="opt-label">D. Loa máy tính</div>
          <div style="text-align:center;"><img src="${imgSpeaker}" alt="Đáp án D" /></div>
        </td>
      </tr>
    </table>
    <div class="ans">Đáp án đúng: C</div>
    <div class="exp">Giải thích: Máy in là thiết bị đầu ra giúp in văn bản và hình ảnh từ máy tính ra giấy.</div>
  </div>

  <div class="q-block">
    <div class="q-title">Câu 4: [Nâng cao] Quan sát thẻ thông tin địa điểm trên Google Maps bên dưới. Nhận xét nào đánh giá đúng nhất về độ tin cậy của địa điểm này?</div>
    <div class="q-img"><img src="${imgMaps}" alt="Hình minh họa câu hỏi 4" /></div>
    <div class="opt-list">
      <p>A. Địa điểm không đáng tin cậy vì không có giờ mở cửa rõ ràng.</p>
      <p>B. Địa điểm ít người ghé thăm nên chưa có ảnh thực tế.</p>
      <p>C. Địa điểm chỉ có một đánh giá duy nhất nên không nên chọn.</p>
      <p>D. Địa điểm rất uy tín vì có điểm đánh giá cao (4.9 sao), nhiều lượt nhận xét xác thực và hàng trăm ảnh thực tế.</p>
    </div>
    <div class="ans">Đáp án đúng: D</div>
    <div class="exp">Giải thích: Kết hợp số sao cao (4.9/5), số lượng đánh giá lớn (1.250), nhiều ảnh thực tế và nhận xét tích cực giúp xác định địa điểm uy tín.</div>
  </div>

  <div class="summary">
    BẢNG ĐÁP ÁN TỔNG HỢP: &nbsp; Câu 1: B &nbsp; | &nbsp; Câu 2: A &nbsp; | &nbsp; Câu 3: C &nbsp; | &nbsp; Câu 4: D
  </div>
</body>
</html>`;

  const blob = new Blob(['\ufeff', html], {
    type: 'application/msword;charset=utf-8',
  });
  triggerFileDownload(blob, 'Mau_Bo_Cau_Hoi_Trac_Nghiem_Co_Hinh_Anh.doc');
}
