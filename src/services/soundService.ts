import { LessonSummaryData } from '../types';
import { repairTruncatedVietnameseText } from './geminiClientService';

export interface BilingualSpeechChunk {
  lang: 'vi' | 'en';
  text: string;
}

class SoundSynthesizer {
  private ctx: AudioContext | null = null;
  private speechInputFilter: BiquadFilterNode | null = null;
  private speechPresenceEQ: BiquadFilterNode | null = null;
  private speechMasterGain: GainNode | null = null;
  private speechCompressor: DynamicsCompressorNode | null = null;
  private activeSpeechSource: AudioBufferSourceNode | null = null;
  private activeHtmlAudio: HTMLAudioElement | null = null;
  private ttsBufferCache: Map<string, AudioBuffer> = new Map();

  private isMuted: boolean = false;
  private bgmTimer: number | null = null;
  private isBgmPlaying: boolean = false;
  private activeNodes: AudioNode[] = [];
  private cachedVoices: SpeechSynthesisVoice[] = [];
  private speechQueueTimer: number | null = null;
  private currentSpeechSessionId: number = 0;

  // Trạng thái âm thanh các chú vịt bơi dưới nước ngoài đời thực
  private isDuckSwimmingPlaying: boolean = false;
  private duckSwimInterval: number | null = null;
  private duckSwimAmbientNodes: AudioNode[] = [];
  private duckSwimMasterGain: GainNode | null = null;

  // Tốc độ đọc mặc định: 0.72 (Chậm rãi, to, rõ ràng từng chữ cho học sinh nghe)
  private speechRate: number = 0.72;

  constructor() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const loadVoices = () => {
        try {
          const list = window.speechSynthesis.getVoices();
          if (list && list.length > 0) {
            this.cachedVoices = list;
          }
        } catch {}
      };
      loadVoices();
      try {
        window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
      } catch {
        (window.speechSynthesis as any).onvoiceschanged = loadVoices;
      }
    }
  }

  public setSpeechRate(rate: number): void {
    this.speechRate = Math.max(0.55, Math.min(1.0, rate));
  }

  public getSpeechRate(): number {
    return this.speechRate;
  }

  /**
   * Mở khóa AudioContext & cấu hình chế độ loa ngoài (playback) trên iOS / iPadOS / Android / Desktop
   * ngay khi người dùng chạm vào nút BẮT ĐẦU hoặc nút Loa.
   */
  public unlockAudio(): void {
    if (typeof window === 'undefined') return;
    try {
      const nav = window.navigator as any;
      if (nav && nav.audioSession && nav.audioSession.type !== 'playback') {
        nav.audioSession.type = 'playback';
      }
    } catch {}
    const ctx = this.getContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  }

  private getContext(): AudioContext | null {
    if (this.isMuted) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /**
   * Chuỗi xử lý âm thanh giọng đọc phòng thu (High-Pass 85Hz + Vocal Presence EQ 2.8kHz + GainNode 3.2x + DynamicsCompressor)
   * giúp giọng đọc Tiếng Việt và Tiếng Anh TO, RÕ RÀNG TỪNG ÂM TIẾT, VANG và KHÔNG BỊ RÈ trên mọi thiết bị.
   */
  private getSpeechOutputNode(ctx: AudioContext): AudioNode {
    if (!this.speechInputFilter || !this.speechPresenceEQ || !this.speechMasterGain || !this.speechCompressor) {
      // 1. Lọc bỏ tạp âm trầm dưới 85Hz để âm thanh trong trẻo
      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 85;
      highpass.Q.value = 0.7;

      // 2. Tăng cường dải tần số giọng nói (2800Hz +4.5dB) giúp phụ âm và dấu thanh tiếng Việt / tiếng Anh cực kỳ sắc nét
      const presenceEQ = ctx.createBiquadFilter();
      presenceEQ.type = 'peaking';
      presenceEQ.frequency.value = 2800;
      presenceEQ.Q.value = 1.0;
      presenceEQ.gain.value = 4.5;

      // 3. Khuếch đại âm lượng giọng đọc lớn 320% (3.2x)
      const gain = ctx.createGain();
      gain.gain.value = 3.2;

      // 4. Bộ nén âm lượng thông minh giữ âm thanh luôn to đều và chống vỡ tiếng
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 8;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.002;
      compressor.release.value = 0.14;

      highpass.connect(presenceEQ);
      presenceEQ.connect(gain);
      gain.connect(compressor);
      compressor.connect(ctx.destination);

      this.speechInputFilter = highpass;
      this.speechPresenceEQ = presenceEQ;
      this.speechMasterGain = gain;
      this.speechCompressor = compressor;
    }
    return this.speechInputFilter;
  }

  public toggleMute(): boolean {
    this.isMuted = !this.isMuted;
    if (this.isMuted) {
      this.stopCelebrationMusic();
      this.stopDuckSwimmingSound();
      this.stopSpeech();
    }
    return this.isMuted;
  }

  public getMuted(): boolean {
    return this.isMuted;
  }

  public isCelebrationMusicPlaying(): boolean {
    return this.isBgmPlaying && !this.isMuted;
  }

  /**
   * Loại bỏ tiền tố A., B., C., D. bị lặp ở đầu đáp án mà KHÔNG BAO GIỜ cắt mất ký tự đầu của từ
   */
  public stripOptionLabelPrefix(rawOption: string): string {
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
   * Tập hợp từ vựng & thuật ngữ Tiếng Anh CHuyên Biệt (Tin học, Công nghệ, Kỹ năng số, Trí tuệ nhân tạo, Giao tiếp)
   * Đã loại bỏ hoàn toàn các từ ngắn đồng âm với tiếng Việt (như 'in', 'do', 'so', 'to', 'no', 'an', 'on', 'at', 'up', 'by', 'or', 'am', 'it', 'my', 'me', 'he', 'be', 'can', 'may', 'man', 'long', 'sun', 'pot', 'cat', 'dog', 'bin', 'hi')
   * để đảm bảo câu tiếng Việt ("máy in", "lý do", "so sánh", "đọc to", "ăn no") KHÔNG BAO GIỜ bị đọc nhầm sang giọng Anh!
   */
  private static readonly KNOWN_ENGLISH_WORDS = new Set<string>([
    'chatgpt', 'gpt', 'openai', 'youtube', 'youtuber', 'youtubekids', 'google', 'chrome', 'chromium',
    'microsoft', 'windows', 'window', 'powerpoint', 'word', 'excel', 'access', 'outlook', 'onenote',
    'onedrive', 'sharepoint', 'scratch', 'python', 'javascript', 'java', 'html', 'css', 'paint',
    'canva', 'capcut', 'photoshop', 'illustrator', 'premiere', 'audacity', 'unikey', 'vietkey',
    'telex', 'vni', 'unicode', 'firefox', 'safari', 'edge', 'opera', 'brave', 'explorer', 'internet',
    'intranet', 'ethernet', 'website', 'websites', 'web', 'webpage', 'browser', 'browsers', 'email',
    'emails', 'gmail', 'yahoo', 'icloud', 'wifi', 'wireless', 'bluetooth', 'airdrop', 'hotspot',
    'facebook', 'tiktok', 'instagram', 'messenger', 'whatsapp', 'telegram', 'viber', 'zalo', 'zoom',
    'teams', 'skype', 'discord', 'twitter', 'linkedin', 'pinterest', 'spotify', 'netflix', 'shopee',
    'lazada', 'tiki', 'grab', 'gemini', 'copilot', 'claude', 'midjourney', 'dalle', 'sora', 'deepseek',
    'meta', 'apple', 'samsung', 'sony', 'intel', 'amd', 'nvidia', 'asus', 'acer', 'lenovo', 'dell',
    'hp', 'canon', 'epson', 'siri', 'alexa', 'cortana', 'bixby', 'chatbot', 'chatbots', 'chat', 'bot',
    'prompt', 'prompts', 'deepfake', 'algorithm', 'algorithms', 'robot', 'robots', 'robotics', 'drone',
    'sensor', 'sensors', 'motor', 'autopilot', 'iot', 'smart', 'smartphone', 'smartphones', 'smarthome',
    'smartwatch', 'smarttv', 'laptop', 'laptops', 'desktop', 'pc', 'macbook', 'imac', 'tablet',
    'tablets', 'ipad', 'iphone', 'ipod', 'android', 'ios', 'linux', 'ubuntu', 'macos', 'cpu', 'gpu',
    'ram', 'rom', 'ssd', 'hdd', 'usb', 'hdmi', 'vga', 'led', 'lcd', 'oled', 'lan', 'wan', 'wlan',
    'modem', 'router', 'switch', 'hub', 'server', 'servers', 'client', 'cloud', 'database', 'data',
    'bigdata', 'file', 'files', 'folder', 'folders', 'directory', 'drive', 'disk', 'icon', 'icons',
    'shortcut', 'taskbar', 'toolbar', 'menubar', 'statusbar', 'ribbon', 'menu', 'start', 'stop',
    'mouse', 'mousepad', 'touchpad', 'touchscreen', 'keyboard', 'keypad', 'key', 'keys', 'monitor',
    'screen', 'display', 'printer', 'scanner', 'speaker', 'speakers', 'headphone', 'headphones',
    'headset', 'earphone', 'airpods', 'microphone', 'mic', 'webcam', 'camera', 'projector', 'cable',
    'adapter', 'charger', 'battery', 'power', 'button', 'buttons', 'click', 'doubleclick', 'rightclick',
    'scroll', 'wheel', 'scrollwheel', 'context', 'cursor', 'optical', 'ergonomic', 'laser', 'wirelessmouse',
    'drag', 'drop', 'enter', 'shift', 'ctrl', 'control', 'alt', 'space', 'spacebar',
    'backspace', 'delete', 'del', 'insert', 'esc', 'escape', 'tab', 'capslock', 'numlock', 'home',
    'end', 'pageup', 'pagedown', 'copy', 'paste', 'cut', 'undo', 'redo', 'save', 'open', 'close',
    'new', 'print', 'find', 'replace', 'search', 'select', 'edit', 'view', 'review', 'help', 'format',
    'font', 'size', 'color', 'colors', 'bold', 'italic', 'underline', 'align', 'left', 'right',
    'center', 'justify', 'slide', 'slides', 'slideshow', 'animation', 'animations', 'transition',
    'transitions', 'layout', 'design', 'template', 'templates', 'theme', 'themes', 'table', 'tables',
    'chart', 'charts', 'graph', 'shape', 'shapes', 'image', 'images', 'picture', 'pictures', 'photo',
    'photos', 'video', 'videos', 'audio', 'music', 'sound', 'sounds', 'voice', 'text', 'box',
    'textbox', 'wordart', 'smartart', 'clipart', 'header', 'footer', 'page', 'pages', 'document',
    'documents', 'presentation', 'spreadsheet', 'workbook', 'worksheet', 'sheet', 'sheets', 'cell',
    'cells', 'row', 'rows', 'column', 'columns', 'formula', 'formulas', 'function', 'functions',
    'sum', 'average', 'max', 'min', 'count', 'block', 'blocks', 'sprite', 'sprites', 'stage',
    'backdrop', 'backdrops', 'costume', 'costumes', 'script', 'scripts', 'code', 'coding', 'program',
    'programming', 'programmer', 'bug', 'bugs', 'debug', 'debugging', 'loop', 'loops', 'repeat',
    'forever', 'wait', 'if', 'then', 'else', 'until', 'when', 'clicked', 'pressed', 'flag', 'green',
    'red', 'blue', 'yellow', 'orange', 'purple', 'pink', 'black', 'white', 'move', 'steps', 'step',
    'turn', 'degrees', 'degree', 'point', 'direction', 'glide', 'seconds', 'second', 'say', 'think',
    'show', 'hide', 'next', 'effect', 'volume', 'pitch', 'event', 'events', 'motion', 'looks',
    'sensing', 'touching', 'pointer', 'ask', 'answer', 'timer', 'operator', 'operators', 'random',
    'join', 'letter', 'length', 'mod', 'round', 'variable', 'variables', 'list', 'lists', 'set',
    'change', 'software', 'hardware', 'firmware', 'system', 'operating', 'application', 'applications',
    'app', 'apps', 'game', 'games', 'gaming', 'online', 'offline', 'download', 'upload', 'link',
    'links', 'hyperlink', 'url', 'http', 'https', 'www', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt',
    'pptx', 'txt', 'jpg', 'jpeg', 'png', 'gif', 'svg', 'mp3', 'mp4', 'wav', 'avi', 'zip', 'rar',
    'exe', 'account', 'accounts', 'login', 'logout', 'signin', 'signup', 'username', 'user', 'users',
    'password', 'passwords', 'otp', 'profile', 'setting', 'settings', 'privacy', 'security', 'safety',
    'safe', 'unsafe', 'antivirus', 'virus', 'malware', 'trojan', 'spyware', 'hacker', 'hack', 'spam',
    'phishing', 'scam', 'firewall', 'backup', 'restore', 'update', 'upgrade', 'install', 'uninstall',
    'setup', 'reset', 'restart', 'shutdown', 'sleep', 'lock', 'unlock', 'share', 'like', 'comment',
    'post', 'feed', 'story', 'reel', 'reels', 'livestream', 'stream', 'podcast', 'blog', 'vlog',
    'digital', 'citizen', 'copyright', 'license', 'creative', 'commons', 'netiquette', 'cyberbullying',
    'computer', 'science', 'technology', 'information', 'network', 'wirelessnetwork', 'hello', 'world',
    'yes', 'ok', 'okay', 'true', 'false', 'input', 'output', 'process', 'storage',
    'memory', 'brush', 'eraser', 'pencil', 'fill', 'line', 'curve', 'oval', 'circle', 'rectangle',
    'square', 'triangle', 'polygon', 'star', 'heart', 'arrow', 'machine', 'learning', 'deep',
    'artificial', 'intelligence', 'virtual', 'reality', 'augmented', 'cyber', 'social', 'media',
    'call', 'qr', 'face', 'touch', 'double', 'recycle', 'panel', 'manager', 'engine', 'solar',
    'wind', 'turbine', 'plus', 'minus', 'pixel', 'pixels', 'vector', 'bitmap', 'layer', 'layers',
    'clipboard', 'dialog', 'popup', 'tooltip', 'hover', 'fullscreen', 'minimize', 'maximize',
    // Unambiguous English grammar & question words
    'the', 'is', 'are', 'was', 'were', 'been', 'being', 'have', 'has', 'had',
    'does', 'did', 'will', 'would', 'shall', 'should', 'could', 'might', 'must',
    'what', 'which', 'who', 'whom', 'whose', 'where', 'why', 'how', 'this', 'that', 'these',
    'those', 'your', 'his', 'her', 'its', 'our', 'their', 'him', 'us', 'them', 'you',
    'we', 'they', 'she', 'and', 'but', 'not', 'because', 'for', 'with',
    'without', 'from', 'into', 'onto', 'upon', 'about', 'above', 'below', 'under', 'over', 'between',
    'among', 'through', 'during', 'before', 'after', 'since', 'while', 'of',
    'down', 'out', 'off', 'all', 'any', 'both', 'each', 'every', 'few', 'many', 'more',
    'most', 'other', 'another', 'some', 'such', 'nor', 'only', 'own', 'same', 'than', 'too',
    'very', 'just', 'now', 'also', 'here', 'there', 'always', 'never', 'often', 'sometimes', 'usually',
    'good', 'bad', 'best', 'better', 'first', 'last', 'great', 'little', 'old',
    'big', 'high', 'different', 'small', 'large', 'early', 'young', 'important', 'public', 'able',
    'student', 'students', 'teacher', 'teachers', 'school', 'classroom', 'lesson', 'question',
    'questions', 'option', 'options', 'correct', 'wrong', 'choose', 'read', 'write', 'speak', 'listen',
    'watch', 'play', 'work', 'study', 'learn', 'use', 'used', 'using', 'make', 'made', 'take', 'know',
    'get', 'give', 'go', 'come', 'see', 'look', 'want', 'need', 'try', 'keep', 'put', 'mean', 'means',
    'stand', 'stands', 'called', 'name', 'number', 'numbers', 'part', 'parts', 'place', 'way', 'day',
    'time', 'year', 'years', 'thing', 'things', 'woman', 'child', 'children', 'life', 'hand',
    'eye', 'eyes', 'head', 'body', 'water', 'food', 'tree', 'plant', 'flower', 'soil',
    'light', 'air', 'animal', 'animals', 'duck', 'ducks', 'bird', 'fish',
  ]);

  /**
   * Các từ ngắn vừa có trong tiếng Anh vừa trùng với từ tiếng Việt (VD: "in", "to", "do", "so", "no", "on", "an", "at", "up", "by", "or")
   * Mặc định luôn là Tiếng Việt ('vi'), CHỈ chuyển sang Tiếng Anh ('en') khi đứng cạnh một từ Tiếng Anh rõ ràng (VD: "Drag and drop", "Click on", "Zoom in", "Recycle Bin")!
   */
  private static readonly AMBIGUOUS_EN_CONNECTORS = new Set<string>([
    'in', 'on', 'at', 'to', 'up', 'by', 'or', 'do', 'so', 'no', 'an', 'am', 'it', 'my', 'me', 'he', 'be', 'bin',
  ]);

  /**
   * Các từ tiếng Việt không dấu hoặc từ tiếng Việt phổ biến (để đảm bảo 100% không bao giờ nhận nhầm là tiếng Anh)
   */
  private static readonly COMMON_VI_UNACCENTED = new Set<string>([
    'va', 'la', 'co', 'khong', 'trong', 'cua', 'cho', 'voi', 'nhung', 'cac',
    'mot', 'hai', 'ba', 'bon', 'nam', 'sau', 'bay', 'tam', 'chin', 'muoi',
    'em', 'anh', 'chi', 'ban', 'thay', 'hoc', 'sinh', 'lop', 'truong',
    'bai', 'mon', 'tin', 'cong', 'nghe', 'ky', 'nang', 'so', 'tri', 'tue',
    'nhan', 'tao', 'may', 'tinh', 'dien', 'thoai', 'mang', 'hinh',
    'chu', 'chon', 'dap', 'an', 'dung', 'sai', 'cau', 'hoi', 'nao',
    'giup', 'de', 'lam', 'gi', 'khi', 'o', 'dau', 'nhu',
    'the', 'vi', 'sao', 'tai', 'bao', 'nhieu', 'hay', 'hoac',
    'neu', 'thi', 'ma', 'ra', 'vao', 'len', 'xuong', 'trai', 'phai', 'tren',
    'duoi', 'giua', 'truoc', 'ngoai', 'ben', 'canh', 'goc',
    'nut', 'bam', 'nhay', 'chuot', 'phim', 'man', 'loa', 'tai', 'nghe',
    'day', 'cap', 'nguon', 'sac', 'mo', 'tat', 'bat', 'luu', 'xoa',
    'sua', 'them', 'bot', 'tim', 'kiem', 'xem', 'doc', 'viet', 've',
    'to', 'mau', 'cat', 'dan', 'chep', 'di', 'chuyen', 'doi', 'ten',
    'in', 'do', 'no', 'on', 'at', 'up', 'by', 'or', 'am', 'it', 'my', 'me', 'he', 'be',
    'can', 'may', 'man', 'long', 'sun', 'pot', 'dog', 'hi', 'lan', 'con', 'tro', 'keo', 'tha',
  ]);

  /**
   * Kiểm tra xem một từ có chứa dấu tiếng Việt hay không (Đã chuẩn hóa Unicode NFC để bắt chính xác 100% mọi dấu tiếng Việt)
   */
  private hasVietnameseDiacritics(word: string): boolean {
    const nfc = String(word || '').normalize('NFC');
    return /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(
      nfc
    );
  }

  /**
   * Kiểm tra một từ không dấu có phải là từ Tiếng Anh chắc chắn hay không
   */
  private isEnglishWordToken(rawWord: string): boolean {
    const nfcWord = String(rawWord || '').normalize('NFC');
    const clean = nfcWord.replace(/^[^A-Za-zÀ-ỹ0-9]+|[^A-Za-zÀ-ỹ0-9]+$/g, '');
    if (!clean) return false;
    if (this.hasVietnameseDiacritics(clean)) return false;
    if (/^\d+$/.test(clean)) return false;

    const lower = clean.toLowerCase();

    // Nếu nằm trong danh sách từ tiếng Việt phổ biến hoặc từ đồng âm -> Không tự coi là tiếng Anh khi đứng một mình
    if (SoundSynthesizer.AMBIGUOUS_EN_CONNECTORS.has(lower)) {
      return false;
    }

    // Nếu nằm trong từ điển Tiếng Anh chuyên biệt -> Chắc chắn 100% là Tiếng Anh
    if (SoundSynthesizer.KNOWN_ENGLISH_WORDS.has(lower)) {
      return true;
    }

    if (SoundSynthesizer.COMMON_VI_UNACCENTED.has(lower)) {
      return false;
    }

    // Các từ có chữ cái f, j, w, z (không tồn tại trong âm tiết thuần Việt) -> Tiếng Anh
    if (/[fjwz]/i.test(lower)) {
      return true;
    }

    // Các từ viết tắt IN HOA từ 2 đến 6 ký tự (VD: CPU, GPU, USB, RAM, ROM, HTML, HTTP, AI, IoT, BIOS, LED, LCD)
    if (/^[A-Z]{2,6}$/.test(clean) && !SoundSynthesizer.COMMON_VI_UNACCENTED.has(lower)) {
      return true;
    }

    // Các từ ghép CamelCase như PowerPoint, YouTube, OneDrive, ChatGPT, iPhone, iPad, MacBook
    if (/[a-z][A-Z]/.test(clean) || /[A-Za-z]\d+|\d+[A-Za-z]/.test(clean)) {
      return true;
    }

    if (lower.length <= 2) {
      return false;
    }

    // Kiểm tra cấu trúc âm tiết Tiếng Việt chuẩn: Nếu không khớp cấu trúc âm tiết Tiếng Việt -> là từ Tiếng Anh!
    const viSyllableRegex =
      /^(ngh|ng|nh|ch|gh|gi|kh|ph|qu|th|tr|[bcdghklmnpqrstvx])?(a|e|i|o|u|y|ai|ao|au|ay|eo|eu|ia|ie|iu|oa|oe|oi|oo|ua|ue|ui|uo|uu|uy|uya|uye|uoi|uou)(c|ch|m|n|ng|nh|p|t)?$/i;
    return !viSyllableRegex.test(lower);
  }

  /**
   * Chuẩn hóa cụm từ Tiếng Anh để giọng đọc Tiếng Anh bản xứ (en-US) phát âm tự nhiên, chuẩn xác nhất
   * (Ví dụ: ChatGPT -> Chat G P T, OpenAI -> Open A I, CPU -> C P U, USB -> U S B)
   */
  private formatEnglishChunkForNativePronunciation(enText: string): string {
    const formatted = String(enText || '')
      .normalize('NFC')
      .replace(/\bchat\s*[-_.]?\s*gpt\b/gi, 'Chat G P T')
      .replace(/\bopen\s*[-_.]?\s*ai\b/gi, 'Open A I')
      .replace(/\byou\s*[-_.]?\s*tube\b/gi, 'YouTube')
      .replace(/\bpower\s*[-_.]?\s*point\b/gi, 'PowerPoint')
      .replace(/\bone\s*[-_.]?\s*drive\b/gi, 'OneDrive')
      .replace(/\btik\s*[-_.]?\s*tok\b/gi, 'TikTok')
      .replace(/\bcap\s*[-_.]?\s*cut\b/gi, 'CapCut')
      .replace(/\bwi\s*[-_.]?\s*fi\b/gi, 'Wi-Fi')
      .replace(/\bctrl\b/gi, 'Control')
      .replace(/\balt\b/gi, 'Alt')
      .replace(/\besc\b/gi, 'Escape')
      .replace(/\bdel\b/gi, 'Delete')
      .replace(/\bcpu\b/gi, 'C P U')
      .replace(/\bgpu\b/gi, 'G P U')
      .replace(/\busb\b/gi, 'U S B')
      .replace(/\bssd\b/gi, 'S S D')
      .replace(/\bhdd\b/gi, 'H D D')
      .replace(/\bhdmi\b/gi, 'H D M I')
      .replace(/\bvga\b/gi, 'V G A')
      .replace(/\blcd\b/gi, 'L C D')
      .replace(/\bhtml\b/gi, 'H T M L')
      .replace(/\bcss\b/gi, 'C S S')
      .replace(/\burl\b/gi, 'U R L')
      .replace(/\bhttps\b/gi, 'H T T P S')
      .replace(/\bhttp\b/gi, 'H T T P')
      .replace(/\bwww\b/gi, 'W W W')
      .replace(/\bpdf\b/gi, 'P D F')
      .replace(/\biot\b/gi, 'I O T')
      .replace(/\bqr\b/gi, 'Q R')
      .replace(/\bai\b/g, 'A I')
      .replace(/\bAI\b/g, 'A I');

    return formatted.replace(/\s+/g, ' ').trim();
  }

  /**
   * Tiền xử lý chuẩn hóa Unicode NFC, khôi phục từ tiếng Việt bị khuyết ký tự đầu,
   * xử lý dấu nhấn mạnh (*từ*), dấu gạch chéo (lên/xuống -> lên hoặc xuống),
   * các ký hiệu toán học, phím tắt và từ viết tắt tiếng Việt trước khi tách câu song ngữ
   */
  private preprocessTextBeforeTokenization(rawText: string): string {
    if (!rawText) return '';
    const repaired = repairTruncatedVietnameseText(String(rawText).normalize('NFC'));
    return repaired
      .replace(/(\p{Emoji_Presentation}|\p{Extended_Pictographic})/gu, ' ')
      // Loại bỏ ký hiệu markdown nhấn mạnh như *không*, **quan trọng**, _từ_ để máy không đọc thành chữ "nhân" hay "sao"
      .replace(/\*+([^*]+)\*+/g, '$1')
      .replace(/_+([^_]+)_+/g, '$1')
      .replace(/[“”"']/g, ' ')
      .replace(/[()[\]{}]/g, ', ')
      // Chuyển dấu gạch chéo giữa các chữ (VD: lên/xuống, đúng/sai, treo/chưa) thành " hoặc " để đọc rõ ràng chuẩn tiếng Việt
      .replace(/([A-Za-zÀ-ỹ]+)\s*\/\s*([A-Za-zÀ-ỹ]+)/g, '$1 hoặc $2')
      .replace(/→|->|=>/g, ', ')
      // Phím tắt máy tính -> Giữ nguyên tiếng Anh chuẩn để đọc bằng giọng en-US
      .replace(/\b(ctrl|control)\s*\+\s*([a-zA-Z0-9]+)\b/gi, 'Control plus $2')
      .replace(/\balt\s*\+\s*([a-zA-Z0-9]+)\b/gi, 'Alt plus $1')
      .replace(/\bshift\s*\+\s*([a-zA-Z0-9]+)\b/gi, 'Shift plus $1')
      // Tên miền web
      .replace(/\.edu\.vn\b/gi, ' dot edu dot v n')
      .replace(/\.gov\.vn\b/gi, ' dot gov dot v n')
      .replace(/\.com\.vn\b/gi, ' dot com dot v n')
      .replace(/\.com\b/gi, ' dot com')
      .replace(/\.org\b/gi, ' dot org')
      .replace(/\.net\b/gi, ' dot net')
      // Phép toán trong câu tiếng Việt
      .replace(/(\d+)\s*[×*]\s*(\d+)/g, '$1 nhân $2')
      .replace(/(\d+)\s*÷\s*(\d+)/g, '$1 chia $2')
      .replace(/(\d+)\s*\+\s*(\d+)/g, '$1 cộng $2')
      .replace(/(\d+)\s*-\s*(\d+)/g, '$1 trừ $2')
      .replace(/=\s*\?/g, ' bằng bao nhiêu ')
      .replace(/=/g, ' bằng ')
      .replace(/%/g, ' phần trăm ')
      // Từ viết tắt Tiếng Việt
      .replace(/\bSGK\b/gi, 'sách giáo khoa')
      .replace(/\bSBT\b/gi, 'sách bài tập')
      .replace(/\bVD\b/gi, 'ví dụ')
      .replace(/\bHS\b/gi, 'học sinh')
      .replace(/\bGV\b/gi, 'giáo viên')
      .replace(/\bTHCS\b/gi, 'trung học cơ sở')
      .replace(/\bTHPT\b/gi, 'trung học phổ thông')
      .replace(/\bCNTT\b/gi, 'công nghệ thông tin')
      .replace(/\bTTNT\b/gi, 'trí tuệ nhân tạo')
      .replace(/\bKNS\b/gi, 'kỹ năng số')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Chia nhỏ một chunk dài (> 120 ký tự) theo dấu phẩy hoặc khoảng trắng để TTS luôn đọc trọn vẹn 100%, không bao giờ bị ngắt cụt
   */
  private splitLongChunkSafely(chunk: BilingualSpeechChunk, maxLen: number = 120): BilingualSpeechChunk[] {
    const text = chunk.text.trim();
    if (!text) return [];
    if (text.length <= maxLen) return [chunk];

    const clauses = text
      .split(/(?<=[,:;–—])\s+/)
      .map((c) => c.trim())
      .filter(Boolean);

    const result: BilingualSpeechChunk[] = [];
    let current = '';

    for (const clause of clauses) {
      if (!current) {
        current = clause;
      } else if ((current + ' ' + clause).length <= maxLen) {
        current += ' ' + clause;
      } else {
        result.push({ lang: chunk.lang, text: current });
        current = clause;
      }
    }
    if (current) {
      result.push({ lang: chunk.lang, text: current });
    }

    const finalChunks: BilingualSpeechChunk[] = [];
    for (const item of result) {
      if (item.text.length <= maxLen) {
        finalChunks.push(item);
      } else {
        const words = item.text.split(/\s+/);
        let buf = '';
        for (const w of words) {
          if (!buf) buf = w;
          else if ((buf + ' ' + w).length <= maxLen) buf += ' ' + w;
          else {
            finalChunks.push({ lang: item.lang, text: buf });
            buf = w;
          }
        }
        if (buf) finalChunks.push({ lang: item.lang, text: buf });
      }
    }
    return finalChunks;
  }

  /**
   * Tách văn bản thành các phân đoạn SONG NGỮ (Tiếng Việt 'vi' & Tiếng Anh 'en'):
   * - Phần tiếng Việt được đọc bằng giọng Tiếng Việt chuẩn ('vi')
   * - Phần tiếng Anh (từ đơn như ChatGPT, YouTube, Scroll wheel, Drag and drop, hoặc cả câu tiếng Anh) được đọc bằng giọng Tiếng Anh bản xứ ('en')!
   */
  public tokenizeBilingualSpeech(rawText: string): BilingualSpeechChunk[] {
    const cleaned = this.preprocessTextBeforeTokenization(rawText);
    if (!cleaned) return [];

    // Chia theo các dấu ngắt câu lớn trước để nhịp đọc tự nhiên, lưu loát
    const sentences = cleaned
      .split(/(?<=[.!?;\n])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const allChunks: BilingualSpeechChunk[] = [];

    for (const sentence of sentences) {
      const words = sentence.split(/\s+/).filter(Boolean);
      if (words.length === 0) continue;

      // Bước 1: Phân loại từng từ ('vi' | 'en')
      const wordLangs: Array<'vi' | 'en'> = words.map((w, idx) => {
        const nfcW = w.normalize('NFC');
        const stripped = nfcW.replace(/^[^A-Za-zÀ-ỹ0-9]+|[^A-Za-zÀ-ỹ0-9]+$/g, '');
        if (!stripped) return 'vi';

        // Nếu là nhãn đáp án A, B, C, D đi ngay sau từ "Đáp án" hoặc ở đầu câu ngắn -> giữ ở luồng tiếng Việt
        if (/^[ABCD]$/i.test(stripped)) {
          const prevWord =
            idx > 0
              ? words[idx - 1].normalize('NFC').toLowerCase().replace(/[^a-zà-ỹ]/gi, '')
              : '';
          if (prevWord === 'án' || prevWord === 'an' || prevWord === 'câu' || prevWord === 'cau') {
            return 'vi';
          }
          const nextWord = idx + 1 < words.length ? words[idx + 1] : '';
          if (nextWord && this.isEnglishWordToken(nextWord)) {
            return 'en';
          }
          return 'vi';
        }

        if (this.hasVietnameseDiacritics(stripped)) {
          return 'vi';
        }

        if (this.isEnglishWordToken(stripped)) {
          return 'en';
        }

        return 'vi';
      });

      // Bước 2: Làm mượt ngữ cảnh cho các từ nối tiếng Anh (VD: "Drag and drop", "Click on", "Zoom in", "Recycle Bin")
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < words.length; i++) {
          const stripped = words[i]
            .normalize('NFC')
            .replace(/^[^A-Za-zÀ-ỹ0-9]+|[^A-Za-zÀ-ỹ0-9]+$/g, '');
          const lower = stripped.toLowerCase();
          if (!this.hasVietnameseDiacritics(stripped)) {
            const prevIsEn = i > 0 && wordLangs[i - 1] === 'en';
            const nextIsEn = i + 1 < words.length && wordLangs[i + 1] === 'en';

            if (prevIsEn && nextIsEn) {
              wordLangs[i] = 'en';
            } else if ((prevIsEn || nextIsEn) && SoundSynthesizer.AMBIGUOUS_EN_CONNECTORS.has(lower)) {
              wordLangs[i] = 'en';
            } else if (prevIsEn && /^\d+$/.test(stripped)) {
              wordLangs[i] = 'en';
            }
          }
        }
      }

      // Bước 3: Gộp các từ liên tiếp cùng ngôn ngữ thành các chunk hoàn chỉnh
      let currentLang: 'vi' | 'en' = wordLangs[0];
      let currentWords: string[] = [words[0]];

      for (let i = 1; i < words.length; i++) {
        if (wordLangs[i] === currentLang) {
          currentWords.push(words[i]);
        } else {
          const textJoined = currentWords.join(' ').trim();
          if (textJoined) {
            const formattedChunk: BilingualSpeechChunk = {
              lang: currentLang,
              text:
                currentLang === 'en'
                  ? this.formatEnglishChunkForNativePronunciation(textJoined)
                  : textJoined,
            };
            allChunks.push(...this.splitLongChunkSafely(formattedChunk));
          }
          currentLang = wordLangs[i];
          currentWords = [words[i]];
        }
      }

      if (currentWords.length > 0) {
        const textJoined = currentWords.join(' ').trim();
        if (textJoined) {
          const formattedChunk: BilingualSpeechChunk = {
            lang: currentLang,
            text:
              currentLang === 'en'
                ? this.formatEnglishChunkForNativePronunciation(textJoined)
                : textJoined,
          };
          allChunks.push(...this.splitLongChunkSafely(formattedChunk));
        }
      }
    }

    return allChunks;
  }

  /**
   * Chuẩn hóa văn bản hiển thị/đọc (giữ nguyên tương thích API cũ)
   */
  public normalizeVietnameseSpeechText(rawText: string): string {
    return this.preprocessTextBeforeTokenization(rawText);
  }

  /**
   * Chọn giọng đọc Tiếng Việt (vi-VN) tự nhiên, to và rõ ràng nhất có trên thiết bị/trình duyệt
   */
  private getBestVietnameseVoice(): SpeechSynthesisVoice | null {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
    const voices =
      this.cachedVoices.length > 0
        ? this.cachedVoices
        : window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return null;

    this.cachedVoices = voices;

    const viVoices = voices.filter(
      (v) =>
        v.lang.toLowerCase().startsWith('vi') ||
        v.name.toLowerCase().includes('vietnam') ||
        v.name.toLowerCase().includes('tiếng việt') ||
        v.name.toLowerCase().includes('hoaimy') ||
        v.name.toLowerCase().includes('namminh') ||
        v.name.toLowerCase().includes('linh') ||
        v.name.toLowerCase().includes('an ')
    );

    if (viVoices.length === 0) return null;

    return (
      viVoices.find(
        (v) =>
          v.name.toLowerCase().includes('hoaimy') &&
          v.name.toLowerCase().includes('natural')
      ) ||
      viVoices.find((v) => v.name.toLowerCase().includes('natural')) ||
      viVoices.find((v) => v.name.toLowerCase().includes('google')) ||
      viVoices.find((v) => v.name.toLowerCase().includes('hoaimy')) ||
      viVoices.find((v) => v.name.toLowerCase().includes('namminh')) ||
      viVoices[0] ||
      null
    );
  }

  /**
   * Chọn giọng đọc Tiếng Anh bản xứ (en-US / en-GB) chuẩn xác, rõ ràng nhất trên trình duyệt
   */
  private getBestEnglishVoice(): SpeechSynthesisVoice | null {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
    const voices =
      this.cachedVoices.length > 0
        ? this.cachedVoices
        : window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return null;

    this.cachedVoices = voices;

    const enVoices = voices.filter(
      (v) =>
        v.lang.toLowerCase().startsWith('en-us') ||
        v.lang.toLowerCase().startsWith('en-gb') ||
        v.lang.toLowerCase().startsWith('en')
    );

    if (enVoices.length === 0) return null;

    return (
      enVoices.find(
        (v) =>
          v.lang.toLowerCase().startsWith('en-us') &&
          (v.name.toLowerCase().includes('natural') ||
            v.name.toLowerCase().includes('aria') ||
            v.name.toLowerCase().includes('jenny') ||
            v.name.toLowerCase().includes('guy'))
      ) ||
      enVoices.find(
        (v) =>
          v.lang.toLowerCase().startsWith('en-us') &&
          v.name.toLowerCase().includes('google')
      ) ||
      enVoices.find((v) => v.name.toLowerCase().includes('samantha')) ||
      enVoices.find((v) => v.lang.toLowerCase().startsWith('en-us')) ||
      enVoices[0] ||
      null
    );
  }

  /**
   * Tải và giải mã AudioBuffer từ dịch vụ TTS Song Ngữ (/api/tts) để phát qua bộ khuếch đại GainNode 3.2x + Vocal EQ
   */
  private async fetchChunkAudioBuffer(
    chunk: BilingualSpeechChunk,
    ctx: AudioContext
  ): Promise<AudioBuffer | null> {
    const cleanText = chunk.text.normalize('NFC').trim();
    if (!cleanText) return null;

    const cacheKey = `${chunk.lang}__${cleanText}`;
    const existing = this.ttsBufferCache.get(cacheKey);
    if (existing) return existing;

    try {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 5000);
      const response = await fetch(
        `/api/tts?lang=${encodeURIComponent(chunk.lang)}&text=${encodeURIComponent(cleanText)}`,
        { signal: controller.signal }
      );
      clearTimeout(timeoutId);

      if (!response.ok) return null;
      const arrayBuf = await response.arrayBuffer();
      if (!arrayBuf || arrayBuf.byteLength < 256) return null;

      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      if (this.ttsBufferCache.size > 300) {
        const firstKey = this.ttsBufferCache.keys().next().value;
        if (firstKey) this.ttsBufferCache.delete(firstKey);
      }
      this.ttsBufferCache.set(cacheKey, decoded);
      return decoded;
    } catch {
      return null;
    }
  }

  /**
   * Quy đổi tốc độ đọc của người dùng sang tốc độ phát AudioBuffer tự nhiên, rõ chữ
   */
  private getEffectivePlaybackRate(targetRate: number, lang: 'vi' | 'en'): number {
    // Với AudioBuffer của Google TTS, tốc độ gốc (1.0) tương đương khoảng 0.78 trên thang của ứng dụng
    const normalized = Math.max(0.76, Math.min(1.12, targetRate / 0.75));
    return lang === 'en' ? Math.max(0.8, normalized * 0.96) : normalized;
  }

  /**
   * Chuông báo hiệu nhẹ, rõ ràng (Web Audio API) trước khi bắt đầu đọc để thu hút sự chú ý của học sinh
   */
  private playSpeechAttentionBell(): void {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, now); // D5
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.09); // A5
      gain.gain.setValueAtTime(0.32, now);
      gain.gain.exponentialRampToValueAtTime(0.005, now + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.15);
    } catch {}
  }

  /**
   * Dừng đọc văn bản hiện tại ngay lập tức
   */
  public stopSpeech(): void {
    this.currentSpeechSessionId++;
    if (this.speechQueueTimer !== null) {
      clearTimeout(this.speechQueueTimer);
      this.speechQueueTimer = null;
    }
    if (this.activeSpeechSource) {
      try {
        this.activeSpeechSource.onended = null;
        this.activeSpeechSource.stop();
        this.activeSpeechSource.disconnect();
      } catch {}
      this.activeSpeechSource = null;
    }
    if (this.activeHtmlAudio) {
      try {
        this.activeHtmlAudio.onended = null;
        this.activeHtmlAudio.onerror = null;
        this.activeHtmlAudio.pause();
        this.activeHtmlAudio.src = '';
      } catch {}
      this.activeHtmlAudio = null;
    }
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    } catch {}
  }

  /**
   * Dự phòng cấp 1: Phát trực tiếp qua HTML5 Audio Element nếu decodeAudioData bị hạn chế trên trình duyệt di động
   */
  private playChunkWithHtmlAudioElement(
    chunk: BilingualSpeechChunk,
    targetRate: number,
    sessionId: number,
    onFirstStart: () => void,
    onDone: () => void,
    onFallbackToSynthesis: () => void
  ): void {
    try {
      const cleanText = chunk.text.normalize('NFC').trim();
      const url = `/api/tts?lang=${encodeURIComponent(chunk.lang)}&text=${encodeURIComponent(cleanText)}`;
      const audio = new Audio(url);
      audio.volume = 1.0;
      audio.playbackRate = this.getEffectivePlaybackRate(targetRate, chunk.lang);
      this.activeHtmlAudio = audio;

      audio.onplay = () => {
        if (sessionId === this.currentSpeechSessionId) {
          onFirstStart();
        }
      };
      audio.onended = () => {
        if (this.activeHtmlAudio === audio) {
          this.activeHtmlAudio = null;
        }
        if (sessionId === this.currentSpeechSessionId) {
          onDone();
        }
      };
      audio.onerror = () => {
        if (this.activeHtmlAudio === audio) {
          this.activeHtmlAudio = null;
        }
        if (sessionId === this.currentSpeechSessionId) {
          onFallbackToSynthesis();
        }
      };

      audio.play().catch(() => {
        if (this.activeHtmlAudio === audio) {
          this.activeHtmlAudio = null;
        }
        if (sessionId === this.currentSpeechSessionId) {
          onFallbackToSynthesis();
        }
      });
    } catch {
      onFallbackToSynthesis();
    }
  }

  /**
   * Dự phòng cấp 2: Đọc 1 phân đoạn bằng Web Speech API bản địa (khi hoàn toàn ngoại tuyến)
   * Đảm bảo: Tiếng Anh dùng giọng en-US, Tiếng Việt dùng giọng vi-VN!
   */
  private speakChunkWithBrowserSynthesis(
    chunk: BilingualSpeechChunk,
    targetRate: number,
    sessionId: number,
    onFirstStart: () => void,
    onDone: () => void
  ): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      onDone();
      return;
    }

    try {
      const utterance = new SpeechSynthesisUtterance(chunk.text.normalize('NFC'));
      if (chunk.lang === 'en') {
        utterance.lang = 'en-US';
        const enVoice = this.getBestEnglishVoice();
        if (enVoice) utterance.voice = enVoice;
        utterance.rate = Math.max(0.68, Math.min(0.95, targetRate * 1.05));
        utterance.pitch = 1.0;
      } else {
        utterance.lang = 'vi-VN';
        const viVoice = this.getBestVietnameseVoice();
        if (viVoice) utterance.voice = viVoice;
        utterance.rate = targetRate;
        utterance.pitch = 1.02;
      }
      utterance.volume = 1.0; // Âm lượng tối đa 100%

      utterance.onstart = () => {
        if (sessionId === this.currentSpeechSessionId) {
          onFirstStart();
        }
      };
      utterance.onend = () => {
        if (sessionId === this.currentSpeechSessionId) {
          onDone();
        }
      };
      utterance.onerror = () => {
        if (sessionId === this.currentSpeechSessionId) {
          onDone();
        }
      };

      window.speechSynthesis.speak(utterance);
    } catch {
      onDone();
    }
  }

  /**
   * Đọc tuần tự danh sách các mệnh đề với âm lượng TO RÕ RÀNG (khuếch đại 320% qua Web Audio GainNode + Vocal Presence EQ)
   * và phát âm chuẩn xác tuyệt đối cả Tiếng Việt (vi-VN) lẫn Tiếng Anh bản xứ (en-US).
   */
  private speakSegmentsSequentially(
    segments: string[],
    options?: {
      onStart?: () => void;
      onEnd?: () => void;
      interrupt?: boolean;
      pauseMsBetweenSegments?: number;
      rateOverride?: number;
    }
  ): void {
    if (this.isMuted) {
      options?.onEnd?.();
      return;
    }
    if (typeof window === 'undefined') {
      options?.onEnd?.();
      return;
    }

    this.unlockAudio();

    // Chuyển từng mệnh đề thành chuỗi các chunk song ngữ (vi / en) kèm thông tin có phải cuối mệnh đề không
    const queue: Array<{ chunk: BilingualSpeechChunk; isEndOfSegment: boolean }> = [];
    for (const seg of segments) {
      const chunks = this.tokenizeBilingualSpeech(seg);
      chunks.forEach((ch, idx) => {
        queue.push({
          chunk: ch,
          isEndOfSegment: idx === chunks.length - 1,
        });
      });
    }

    if (queue.length === 0) {
      options?.onEnd?.();
      return;
    }

    if (options?.interrupt !== false) {
      this.stopSpeech();
    }

    const sessionId = ++this.currentSpeechSessionId;
    const pauseBetweenSegments = options?.pauseMsBetweenSegments ?? 300;
    const pauseBetweenInlineLangSwitch = 35; // Chuyển ngữ mượt mà trong cùng 1 câu
    const targetRate = options?.rateOverride ?? this.speechRate;
    const ctx = this.getContext();

    // Tải trước (prefetch) song song toàn bộ các chunk âm thanh để đọc lưu loát, không bị ngắt quãng giữa câu!
    const prefetchedPromises: Array<Promise<AudioBuffer | null>> = queue.map((item) =>
      ctx ? this.fetchChunkAudioBuffer(item.chunk, ctx) : Promise.resolve(null)
    );

    let currentIndex = 0;
    let hasTriggeredStart = false;

    const triggerStartOnce = () => {
      if (!hasTriggeredStart && sessionId === this.currentSpeechSessionId) {
        hasTriggeredStart = true;
        options?.onStart?.();
      }
    };

    const speakNext = async () => {
      if (sessionId !== this.currentSpeechSessionId || this.isMuted) {
        options?.onEnd?.();
        return;
      }

      if (currentIndex >= queue.length) {
        options?.onEnd?.();
        return;
      }

      const item = queue[currentIndex];
      const bufferPromise = prefetchedPromises[currentIndex];
      currentIndex++;

      const nextPauseMs = item.isEndOfSegment
        ? pauseBetweenSegments
        : pauseBetweenInlineLangSwitch;

      const scheduleNext = () => {
        if (sessionId !== this.currentSpeechSessionId) return;
        if (currentIndex < queue.length) {
          this.speechQueueTimer = window.setTimeout(speakNext, nextPauseMs);
        } else {
          options?.onEnd?.();
        }
      };

      const audioBuffer = await bufferPromise;
      if (sessionId !== this.currentSpeechSessionId || this.isMuted) {
        options?.onEnd?.();
        return;
      }

      // Ưu tiên số 1: Phát AudioBuffer chất lượng cao qua bộ khuếch đại GainNode 3.2x + Vocal Presence EQ + Compressor
      if (audioBuffer && ctx) {
        try {
          if (ctx.state === 'suspended') {
            await ctx.resume().catch(() => {});
          }
          const source = ctx.createBufferSource();
          source.buffer = audioBuffer;
          source.playbackRate.value = this.getEffectivePlaybackRate(
            targetRate,
            item.chunk.lang
          );
          source.connect(this.getSpeechOutputNode(ctx));
          this.activeSpeechSource = source;

          triggerStartOnce();

          source.onended = () => {
            if (this.activeSpeechSource === source) {
              this.activeSpeechSource = null;
            }
            scheduleNext();
          };

          // Khởi chạy với độ trễ siêu nhỏ 20ms (0.02s) trên đồng hồ phần cứng để không bao giờ bị nuốt phụ âm đầu (như chữ "m" trong "màn hình")
          source.start(ctx.currentTime + 0.02);
          return;
        } catch {
          this.activeSpeechSource = null;
        }
      }

      // Ưu tiên số 2: Phát trực tiếp qua HTML5 Audio từ /api/tts, và nếu lỗi mới chuyển sang Browser SpeechSynthesis
      this.playChunkWithHtmlAudioElement(
        item.chunk,
        targetRate,
        sessionId,
        triggerStartOnce,
        scheduleNext,
        () => {
          this.speakChunkWithBrowserSynthesis(
            item.chunk,
            targetRate,
            sessionId,
            triggerStartOnce,
            scheduleNext
          );
        }
      );
    };

    speakNext();
  }

  /**
   * Đọc to, chậm rãi, rõ ràng và lưu loát một đoạn văn bản tiếng Việt + tiếng Anh
   */
  public speakVietnameseText(
    text: string,
    options?: {
      onStart?: () => void;
      onEnd?: () => void;
      interrupt?: boolean;
      rateOverride?: number;
    }
  ): void {
    const normalizedText = repairTruncatedVietnameseText(String(text || '').normalize('NFC'));
    const rawParts = normalizedText
      .split(/(?<=[.!?;\n])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const segments = rawParts.length > 0 ? rawParts : [normalizedText.trim()].filter(Boolean);

    this.speakSegmentsSequentially(segments, {
      onStart: options?.onStart,
      onEnd: options?.onEnd,
      interrupt: options?.interrupt,
      pauseMsBetweenSegments: 290,
      rateOverride: options?.rateOverride,
    });
  }

  /**
   * Đọc lời mời học sinh khi chú vịt 3D của học sinh đó bơi về đích đầu tiên:
   * "Mời bạn + Họ và tên của học sinh đó" (Đọc TO, CHẬM, RÕ RÀNG)
   */
  public speakInviteStudent(studentName: string): void {
    const cleanName = String(studentName || '').normalize('NFC').trim();
    if (!cleanName) return;
    this.playSpeechAttentionBell();
    this.speakSegmentsSequentially([`Mời bạn ${cleanName}.`], {
      interrupt: true,
      pauseMsBetweenSegments: 260,
      rateOverride: 0.72,
    });
  }

  /**
   * Đọc trọn vẹn Câu hỏi và 4 Đáp án A, B, C, D với âm lượng TO RÕ RÀNG, LƯU LOÁT,
   * phát âm chuẩn xác cả Tiếng Việt (vi-VN) lẫn Tiếng Anh bản xứ (en-US).
   * Tự động loại bỏ tiền tố A., B., C., D. bị thừa trong nội dung đáp án để không bao giờ đọc lặp "Đáp án A: A. ...".
   */
  public speakQuestionAndOptions(
    questionNumber: number | undefined,
    questionText: string,
    optionsList: string[],
    callbacks?: {
      onStart?: () => void;
      onEnd?: () => void;
    }
  ): void {
    this.playSpeechAttentionBell();

    const prefix = questionNumber ? `Câu hỏi số ${questionNumber}.` : 'Câu hỏi.';
    const cleanQ = repairTruncatedVietnameseText(
      String(questionText || '')
        .normalize('NFC')
        .replace(/^câu\s*(?:hỏi)?\s*\d+\s*[:.)-]?\s*/i, '')
        .trim()
    );
    const labels = ['A', 'B', 'C', 'D'];
    const optionSegments = (optionsList || [])
      .slice(0, 4)
      .map((opt, idx) => {
        const strippedOpt = this.stripOptionLabelPrefix(opt);
        return `Đáp án ${labels[idx]}: ${strippedOpt}.`;
      });

    const segments = [prefix, `${cleanQ}.`, ...optionSegments];

    this.speakSegmentsSequentially(segments, {
      interrupt: true,
      pauseMsBetweenSegments: 340,
      onStart: callbacks?.onStart,
      onEnd: callbacks?.onEnd,
    });
  }

  /**
   * Phát âm thanh TÓM TẮT NỘI DUNG BÀI HỌC theo đúng trình tự 3 phần chuẩn xác:
   * 1. Đầu tiên là âm thanh TÊN BÀI HỌC ("Tên bài học: ...")
   * 2. Tiếp theo là cụm tiêu đề "Nội dung tóm tắt bài học"
   * 3. Tiếp theo là PHẦN NỘI DUNG CẦN TÓM TẮT (tổng quan, đầy đủ từng mục trọng tâm không bỏ sót ý nào, và ghi nhớ trọng tâm)
   */
  public speakLessonSummary(
    summary: LessonSummaryData,
    callbacks?: {
      onStart?: () => void;
      onEnd?: () => void;
    }
  ): void {
    if (!summary) {
      callbacks?.onEnd?.();
      return;
    }

    this.playSpeechAttentionBell();

    const cleanTitle = repairTruncatedVietnameseText(
      String(summary.lessonTitle || 'Bài học').normalize('NFC').trim()
    );

    const segments: string[] = [];

    // 1. Đầu tiên: Âm thanh tên bài học
    segments.push(`Tên bài học: ${cleanTitle}.`);

    // 2. Tiếp theo: Cụm giới thiệu "Nội dung tóm tắt bài học"
    segments.push('Nội dung tóm tắt bài học.');

    // 3. Tiếp theo: Phần nội dung cần tóm tắt (không bỏ sót bất kỳ nội dung nào)
    if (summary.overview && summary.overview.trim()) {
      segments.push(repairTruncatedVietnameseText(summary.overview.trim()));
    }

    if (Array.isArray(summary.sections)) {
      summary.sections.forEach((sec) => {
        const heading = repairTruncatedVietnameseText(String(sec.heading || '').trim());
        if (heading) {
          segments.push(`${heading}.`);
        }
        if (Array.isArray(sec.points)) {
          sec.points.forEach((pt) => {
            const cleanPt = repairTruncatedVietnameseText(String(pt || '').trim());
            if (cleanPt) {
              segments.push(cleanPt.endsWith('.') ? cleanPt : `${cleanPt}.`);
            }
          });
        }
      });
    }

    if (summary.keyTakeaway && summary.keyTakeaway.trim()) {
      const cleanTakeaway = repairTruncatedVietnameseText(summary.keyTakeaway.trim());
      segments.push(`Ghi nhớ trọng tâm: ${cleanTakeaway}`);
    }

    this.speakSegmentsSequentially(segments, {
      interrupt: true,
      pauseMsBetweenSegments: 350,
      onStart: callbacks?.onStart,
      onEnd: callbacks?.onEnd,
    });
  }

  /**
   * HIỆU ỨNG ÂM THANH CHÚ VỊT BƠI DƯỚI NƯỚC NGOÀI ĐỜI THỰC (REALISTIC DUCK WATER SWIMMING SOUND)
   * Kết hợp 3 tầng âm thanh vật lý chân thực:
   * 1. Dòng nước mặt hồ gợn sóng liên tục (Pink/Brown Water Flow Noise qua bộ lọc Bandpass/Lowpass điều biến LFO).
   * 2. Tiếng chân vịt có màng đạp nước bì bõm, rẽ nước nhịp nhàng (Webbed-foot water paddling swishes).
   * 3. Tiếng bong bóng nước & giọt nước bắn (Minnaert acoustic water droplets & bubbles - tần số sine vuốt cong lên).
   */
  public startDuckSwimmingSound(): void {
    this.stopDuckSwimmingSound();
    if (this.isMuted) return;

    const ctx = this.getContext();
    if (!ctx) return;

    this.isDuckSwimmingPlaying = true;

    try {
      const now = ctx.currentTime;
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.01, now);
      masterGain.gain.linearRampToValueAtTime(0.65, now + 0.25);
      masterGain.connect(ctx.destination);
      this.duckSwimMasterGain = masterGain;

      // Tầng 1: Âm nền dòng nước mặt hồ rì rào liên tục (Continuous Flowing Water Bed)
      const bufferSize = ctx.sampleRate * 3;
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const output = noiseBuffer.getChannelData(0);
      let b0 = 0,
        b1 = 0,
        b2 = 0,
        b3 = 0,
        b4 = 0,
        b5 = 0,
        b6 = 0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        output[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.04;
        b6 = white * 0.115926;
      }

      const ambientNoise = ctx.createBufferSource();
      ambientNoise.buffer = noiseBuffer;
      ambientNoise.loop = true;

      const waterFilter = ctx.createBiquadFilter();
      waterFilter.type = 'bandpass';
      waterFilter.frequency.setValueAtTime(420, now);
      waterFilter.Q.setValueAtTime(1.4, now);

      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.setValueAtTime(880, now);

      // LFO tạo hiệu ứng sóng nước nhấp nhô tự nhiên
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(1.6, now);
      lfoGain.gain.setValueAtTime(180, now);
      lfo.connect(lfoGain);
      lfoGain.connect(waterFilter.frequency);

      const ambientGain = ctx.createGain();
      ambientGain.gain.setValueAtTime(0.32, now);

      ambientNoise.connect(waterFilter);
      waterFilter.connect(lowpass);
      lowpass.connect(ambientGain);
      ambientGain.connect(masterGain);

      ambientNoise.start(now);
      lfo.start(now);
      this.duckSwimAmbientNodes.push(ambientNoise, lfo, waterFilter, lowpass, ambientGain);

      // Tầng 2 & 3: Tiếng chân vịt đạp nước bì bõm + Tiếng giọt nước / bong bóng nước ngoài đời thực
      const triggerSwimStrokeAndBubbles = () => {
        if (!this.isDuckSwimmingPlaying || this.isMuted || !this.duckSwimMasterGain) return;
        const audioCtx = this.getContext();
        if (!audioCtx) return;

        try {
          const t = audioCtx.currentTime;

          // A. Tiếng chân vịt đạp nước / rẽ nước ("bì bõm / lướt nước")
          const splashDur = 0.14 + Math.random() * 0.08;
          const splashFrames = Math.floor(audioCtx.sampleRate * splashDur);
          const splashBuf = audioCtx.createBuffer(1, splashFrames, audioCtx.sampleRate);
          const splashData = splashBuf.getChannelData(0);
          for (let i = 0; i < splashFrames; i++) {
            const env = Math.sin((i / splashFrames) * Math.PI);
            splashData[i] = (Math.random() * 2 - 1) * env;
          }

          const splashSrc = audioCtx.createBufferSource();
          splashSrc.buffer = splashBuf;

          const bp = audioCtx.createBiquadFilter();
          bp.type = 'bandpass';
          const startFreq = 260 + Math.random() * 140;
          const peakFreq = 680 + Math.random() * 320;
          bp.frequency.setValueAtTime(startFreq, t);
          bp.frequency.exponentialRampToValueAtTime(peakFreq, t + splashDur * 0.55);
          bp.frequency.exponentialRampToValueAtTime(240, t + splashDur);
          bp.Q.setValueAtTime(2.2, t);

          const splashGain = audioCtx.createGain();
          splashGain.gain.setValueAtTime(0.01, t);
          splashGain.gain.linearRampToValueAtTime(0.28 + Math.random() * 0.12, t + splashDur * 0.3);
          splashGain.gain.exponentialRampToValueAtTime(0.005, t + splashDur);

          splashSrc.connect(bp);
          bp.connect(splashGain);
          splashGain.connect(this.duckSwimMasterGain);
          splashSrc.start(t);
          splashSrc.stop(t + splashDur + 0.01);

          // B. Tiếng giọt nước & bong bóng nước ("bõm / plop" - đặc trưng vật lý của nước thật)
          const bubbleCount = 1 + Math.floor(Math.random() * 3);
          for (let b = 0; b < bubbleCount; b++) {
            const bt = t + b * (0.045 + Math.random() * 0.04);
            const bDur = 0.045 + Math.random() * 0.025;
            const bubbleOsc = audioCtx.createOscillator();
            const bubbleGain = audioCtx.createGain();

            bubbleOsc.type = 'sine';
            const baseBubbleFreq = 280 + Math.random() * 260;
            const endBubbleFreq = baseBubbleFreq * (2.1 + Math.random() * 0.7);
            bubbleOsc.frequency.setValueAtTime(baseBubbleFreq, bt);
            bubbleOsc.frequency.exponentialRampToValueAtTime(endBubbleFreq, bt + bDur);

            bubbleGain.gain.setValueAtTime(0.005, bt);
            bubbleGain.gain.linearRampToValueAtTime(0.14 + Math.random() * 0.08, bt + bDur * 0.25);
            bubbleGain.gain.exponentialRampToValueAtTime(0.001, bt + bDur);

            bubbleOsc.connect(bubbleGain);
            bubbleGain.connect(this.duckSwimMasterGain);
            bubbleOsc.start(bt);
            bubbleOsc.stop(bt + bDur + 0.01);
          }
        } catch {}
      };

      triggerSwimStrokeAndBubbles();
      this.duckSwimInterval = window.setInterval(triggerSwimStrokeAndBubbles, 175);
    } catch {}
  }

  /**
   * Dừng hiệu ứng âm thanh vịt bơi dưới nước khi kết thúc cuộc đua hoặc đặt lại
   */
  public stopDuckSwimmingSound(): void {
    this.isDuckSwimmingPlaying = false;
    if (this.duckSwimInterval !== null) {
      clearInterval(this.duckSwimInterval);
      this.duckSwimInterval = null;
    }
    this.duckSwimAmbientNodes.forEach((node) => {
      try {
        (node as AudioScheduledSourceNode).stop?.();
        node.disconnect();
      } catch {}
    });
    this.duckSwimAmbientNodes = [];
    if (this.duckSwimMasterGain) {
      try {
        this.duckSwimMasterGain.disconnect();
      } catch {}
      this.duckSwimMasterGain = null;
    }
  }

  // Tiếng động cơ / xuất phát hào hứng
  public playEngineRev(): void {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';

      const now = ctx.currentTime;
      osc.frequency.setValueAtTime(80, now);
      osc.frequency.exponentialRampToValueAtTime(220, now + 0.2);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.45);

      gain.gain.setValueAtTime(0.18, now);
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.45);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.45);
    } catch (e) {
      // Audio not permitted yet
    }
  }

  // Tiếng click vui nhộn
  public playClick(): void {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(360, now);
      osc.frequency.exponentialRampToValueAtTime(720, now + 0.1);

      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.005, now + 0.11);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.12);
    } catch (e) {}
  }

  // Tiếng trả lời đúng (Chuông ngân vui tươi C - E - G - C5)
  public playCorrect(): void {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const notes = [523.25, 659.25, 783.99, 1046.5]; // C5, E5, G5, C6
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = ctx.currentTime + idx * 0.08;

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, start);

        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.28, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(start);
        osc.stop(start + 0.36);
      });
    } catch (e) {}
  }

  // Tiếng trả lời sai (Âm trầm khích lệ nhẹ nhàng)
  public playWrong(): void {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const notes = [300, 250, 200];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = ctx.currentTime + idx * 0.12;

        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, start);

        gain.gain.setValueAtTime(0.18, start);
        gain.gain.exponentialRampToValueAtTime(0.008, start + 0.22);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(start);
        osc.stop(start + 0.24);
      });
    } catch (e) {}
  }

  // Tiếng kích hoạt Nitro Bứt Tốc (Combo 3x!)
  public playNitro(): void {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(1200, now + 0.35);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.6);

      gain.gain.setValueAtTime(0.3, now);
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.65);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.65);
    } catch (e) {}
  }

  // Tiếng kèn Chiến thắng cuộc đua + Khởi chạy nhạc nền ăn mừng
  public playVictory(): void {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const melody = [
        { freq: 523.25, delay: 0, dur: 0.15 },
        { freq: 523.25, delay: 0.16, dur: 0.15 },
        { freq: 523.25, delay: 0.32, dur: 0.15 },
        { freq: 659.25, delay: 0.5, dur: 0.4 },
        { freq: 587.33, delay: 0.92, dur: 0.25 },
        { freq: 659.25, delay: 1.2, dur: 0.25 },
        { freq: 783.99, delay: 1.5, dur: 0.6 },
        { freq: 1046.5, delay: 2.15, dur: 0.8 },
      ];

      melody.forEach((n) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = ctx.currentTime + n.delay;

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(n.freq, start);

        gain.gain.setValueAtTime(0.28, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + n.dur);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(start);
        osc.stop(start + n.dur + 0.02);
      });

      this.startCelebrationMusic();
    } catch (e) {}
  }

  // Nhạc nền ăn mừng chiến thắng sôi động (Upbeat Victory Fanfare Loop)
  public startCelebrationMusic(): void {
    this.stopCelebrationMusic();
    if (this.isMuted) return;

    const ctx = this.getContext();
    if (!ctx) return;

    this.isBgmPlaying = true;

    const playLoopIteration = () => {
      if (!this.isBgmPlaying || this.isMuted) return;
      const audioCtx = this.getContext();
      if (!audioCtx) return;

      try {
        const now = audioCtx.currentTime;
        const step = 0.22;

        const leadNotes: { stepIdx: number; freq: number; dur: number }[] = [
          { stepIdx: 0, freq: 523.25, dur: 0.18 },
          { stepIdx: 1, freq: 659.25, dur: 0.18 },
          { stepIdx: 2, freq: 783.99, dur: 0.18 },
          { stepIdx: 3, freq: 1046.5, dur: 0.38 },
          { stepIdx: 5, freq: 783.99, dur: 0.18 },
          { stepIdx: 6, freq: 1046.5, dur: 0.38 },
          { stepIdx: 8, freq: 880.0, dur: 0.18 },
          { stepIdx: 9, freq: 1046.5, dur: 0.18 },
          { stepIdx: 10, freq: 1174.66, dur: 0.18 },
          { stepIdx: 11, freq: 1318.51, dur: 0.38 },
          { stepIdx: 13, freq: 1174.66, dur: 0.18 },
          { stepIdx: 14, freq: 1046.5, dur: 0.42 },
        ];

        const bassNotes: { stepIdx: number; freq: number; dur: number }[] = [
          { stepIdx: 0, freq: 130.81, dur: 0.35 },
          { stepIdx: 2, freq: 196.0, dur: 0.35 },
          { stepIdx: 4, freq: 130.81, dur: 0.35 },
          { stepIdx: 6, freq: 196.0, dur: 0.35 },
          { stepIdx: 8, freq: 174.61, dur: 0.35 },
          { stepIdx: 10, freq: 220.0, dur: 0.35 },
          { stepIdx: 12, freq: 196.0, dur: 0.35 },
          { stepIdx: 14, freq: 130.81, dur: 0.4 },
        ];

        const chordHits: { stepIdx: number; freqs: number[]; dur: number }[] = [
          { stepIdx: 0, freqs: [261.63, 329.63, 392.0], dur: 0.35 },
          { stepIdx: 3, freqs: [261.63, 329.63, 392.0], dur: 0.3 },
          { stepIdx: 6, freqs: [261.63, 329.63, 392.0], dur: 0.35 },
          { stepIdx: 8, freqs: [349.23, 440.0, 523.25], dur: 0.35 },
          { stepIdx: 11, freqs: [392.0, 493.88, 587.33], dur: 0.3 },
          { stepIdx: 14, freqs: [261.63, 329.63, 523.25], dur: 0.4 },
        ];

        leadNotes.forEach((n) => {
          const t = now + n.stepIdx * step;
          const osc = audioCtx.createOscillator();
          const gain = audioCtx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(n.freq, t);

          gain.gain.setValueAtTime(0.001, t);
          gain.gain.linearRampToValueAtTime(0.22, t + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, t + n.dur);

          osc.connect(gain);
          gain.connect(audioCtx.destination);
          osc.start(t);
          osc.stop(t + n.dur + 0.02);
          this.activeNodes.push(osc);
        });

        bassNotes.forEach((b) => {
          const t = now + b.stepIdx * step;
          const osc = audioCtx.createOscillator();
          const gain = audioCtx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(b.freq, t);

          gain.gain.setValueAtTime(0.001, t);
          gain.gain.linearRampToValueAtTime(0.12, t + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, t + b.dur);

          osc.connect(gain);
          gain.connect(audioCtx.destination);
          osc.start(t);
          osc.stop(t + b.dur + 0.02);
          this.activeNodes.push(osc);
        });

        chordHits.forEach((c) => {
          const t = now + c.stepIdx * step;
          c.freqs.forEach((f) => {
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(f, t);

            gain.gain.setValueAtTime(0.001, t);
            gain.gain.linearRampToValueAtTime(0.08, t + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, t + c.dur);

            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start(t);
            osc.stop(t + c.dur + 0.02);
            this.activeNodes.push(osc);
          });
        });

        for (let i = 0; i < 16; i += 2) {
          const t = now + i * step;
          const kickOsc = audioCtx.createOscillator();
          const kickGain = audioCtx.createGain();
          kickOsc.type = 'sine';
          kickOsc.frequency.setValueAtTime(130, t);
          kickOsc.frequency.exponentialRampToValueAtTime(42, t + 0.12);
          kickGain.gain.setValueAtTime(0.2, t);
          kickGain.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
          kickOsc.connect(kickGain);
          kickGain.connect(audioCtx.destination);
          kickOsc.start(t);
          kickOsc.stop(t + 0.15);
          this.activeNodes.push(kickOsc);
        }
      } catch (e) {}
    };

    playLoopIteration();
    this.bgmTimer = window.setInterval(playLoopIteration, 3520);
  }

  public stopCelebrationMusic(): void {
    this.isBgmPlaying = false;
    if (this.bgmTimer !== null) {
      clearInterval(this.bgmTimer);
      this.bgmTimer = null;
    }
    this.activeNodes.forEach((node) => {
      try {
        (node as OscillatorNode).stop?.();
        node.disconnect();
      } catch {}
    });
    this.activeNodes = [];
  }
}

export const sound = new SoundSynthesizer();
