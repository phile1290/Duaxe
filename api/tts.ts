const ttsCache = new Map<string, Buffer>();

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

async function fetchSinglePiece(piece: string, targetLang: string): Promise<Buffer | null> {
  const cleanPiece = piece.trim();
  if (!cleanPiece) return null;

  const pieceKey = `${targetLang}__${cleanPiece}`;
  const cached = ttsCache.get(pieceKey);
  if (cached) return cached;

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
        const arr = await response.arrayBuffer();
        const buf = Buffer.from(arr);
        if (buf.length > 256) {
          if (ttsCache.size > 400) {
            const first = ttsCache.keys().next().value;
            if (first) ttsCache.delete(first);
          }
          ttsCache.set(pieceKey, buf);
          return buf;
        }
      }
    } catch {}
  }

  return null;
}

export default async function handler(req: any, res: any) {
  try {
    const rawText = String(req.query?.text || '')
      .normalize('NFC')
      .replace(/\s+/g, ' ')
      .trim();
    const rawLang = String(req.query?.lang || 'vi').toLowerCase();
    const targetLang = rawLang.startsWith('en') ? 'en-US' : 'vi';

    if (!rawText) {
      return res.status(400).json({ error: 'Missing text parameter' });
    }

    const fullKey = `${targetLang}__FULL__${rawText}`;
    const cachedFull = ttsCache.get(fullKey);
    if (cachedFull) {
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.status(200).send(cachedFull);
    }

    const pieces = splitTextIntoTTSPieces(rawText, 125);
    if (pieces.length === 0) {
      return res.status(400).json({ error: 'Empty text' });
    }

    const buffers: Buffer[] = [];
    for (const piece of pieces) {
      const buf = await fetchSinglePiece(piece, targetLang);
      if (!buf) {
        return res.status(502).json({ error: 'TTS upstream unavailable' });
      }
      buffers.push(buf);
    }

    const combined = buffers.length === 1 ? buffers[0] : Buffer.concat(buffers);
    if (ttsCache.size > 400) {
      const first = ttsCache.keys().next().value;
      if (first) ttsCache.delete(first);
    }
    ttsCache.set(fullKey, combined);

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.status(200).send(combined);
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'TTS error' });
  }
}
