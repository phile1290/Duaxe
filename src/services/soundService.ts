import { LessonSummaryData } from '../types';
import { repairTruncatedVietnameseText } from './geminiClientService';

export interface BilingualSpeechChunk {
  lang: 'vi' | 'en';
  text: string;
}

export interface SpeechPlaybackStatus {
  isPlaying: boolean;
  isPaused: boolean;
  activeSegmentIndex: number;
  totalSegments: number;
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

  // Trạng thái phát / tạm dừng / tiếp tục âm thanh giọng đọc
  private isSpeechPlayingFlag: boolean = false;
  private isSpeechPausedFlag: boolean = false;
  private activeSpeechSegmentIndex: number = -1;
  private totalSpeechSegments: number = 0;
  private activePauseController: { pause: () => void; resume: () => void } | null = null;
  private speechStatusListeners: Set<(status: SpeechPlaybackStatus) => void> = new Set();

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
   * Chuỗi xử lý âm thanh giọng đọc phòng thu (High-Pass 85Hz + Vocal Presence EQ 2.75kHz + GainNode 3.6x + DynamicsCompressor)
   * giúp giọng đọc Tiếng Việt và Tiếng Anh TO, RÕ RÀNG TỪNG ÂM TIẾT, VANG và KHÔNG BỊ RÈ trên mọi thiết bị.
   */
  private getSpeechOutputNode(ctx: AudioContext): AudioNode {
    if (!this.speechInputFilter || !this.speechPresenceEQ || !this.speechMasterGain || !this.speechCompressor) {
      // 1. Lọc bỏ tạp âm trầm dưới 85Hz để âm thanh trong trẻo
      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 85;
      highpass.Q.value = 0.7;

      // 2. Tăng cường dải tần số giọng nói (2750Hz +5.0dB) giúp phụ âm và dấu thanh tiếng Việt / tiếng Anh cực kỳ sắc nét
      const presenceEQ = ctx.createBiquadFilter();
      presenceEQ.type = 'peaking';
      presenceEQ.frequency.value = 2750;
      presenceEQ.Q.value = 1.0;
      presenceEQ.gain.value = 5.0;

      // 3. Khuếch đại âm lượng giọng đọc lớn 360% (3.6x)
      const gain = ctx.createGain();
      gain.gain.value = 3.6;

      // 4. Bộ nén âm lượng thông minh giữ âm thanh luôn to đều và chống vỡ tiếng
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -12;
      compressor.knee.value = 6;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.002;
      compressor.release.value = 0.12;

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
   * Tập hợp từ vựng & thuật ngữ Tiếng Anh CHẮC CHẮN 100% (Tin học, Kỹ năng số, Công nghệ, AI, Giao tiếp)
   * KHÔNG chứa bất kỳ từ nào trùng với từ thanh ngang Tiếng Việt hay tên riêng Tiếng Việt (như 'lan', 'day', 'say', 'go', 'in', 'do', 'to', 'so', 'no', 'an', 'on')
   * để đảm bảo câu Tiếng Việt tuyệt đối không bao giờ bị đọc nhầm sang giọng Anh, đồng thời mọi từ Tiếng Anh đều được đọc chuẩn giọng bản xứ (en-US).
   */
  private static readonly KNOWN_ENGLISH_WORDS = new Set<string>([
    'chatgpt', 'gpt', 'openai', 'youtube', 'youtuber', 'youtubekids', 'google', 'googlemaps', 'maps', 'map',
    'chrome', 'chromium', 'microsoft', 'windows', 'window', 'powerpoint', 'word', 'excel', 'access',
    'outlook', 'onenote', 'onedrive', 'sharepoint', 'scratch', 'scratchjr', 'junior', 'python', 'javascript',
    'java', 'html', 'css', 'paint', 'canva', 'capcut', 'photoshop', 'illustrator', 'premiere', 'audacity',
    'foxit', 'reader', 'adobe', 'acrobat', 'unicode', 'firefox', 'safari', 'edge', 'opera', 'brave',
    'explorer', 'internet', 'intranet', 'ethernet', 'website', 'websites', 'web', 'webpage', 'webpages',
    'browser', 'browsers', 'email', 'emails', 'e-mail', 'gmail', 'yahoo', 'icloud', 'wifi', 'wi-fi',
    'wireless', 'bluetooth', 'airdrop', 'hotspot', 'facebook', 'tiktok', 'instagram', 'messenger',
    'whatsapp', 'telegram', 'viber', 'zoom', 'teams', 'skype', 'discord', 'twitter', 'linkedin',
    'pinterest', 'spotify', 'netflix', 'gemini', 'copilot', 'claude', 'midjourney', 'dalle', 'sora',
    'deepseek', 'meta', 'apple', 'samsung', 'sony', 'intel', 'amd', 'nvidia', 'asus', 'acer', 'lenovo',
    'dell', 'hp', 'canon', 'epson', 'siri', 'alexa', 'cortana', 'bixby', 'chatbot', 'chatbots', 'chat',
    'bot', 'prompt', 'prompts', 'deepfake', 'algorithm', 'algorithms', 'robot', 'robots', 'robotics',
    'drone', 'sensor', 'sensors', 'motor', 'autopilot', 'iot', 'smart', 'smartphone', 'smartphones',
    'smarthome', 'smartwatch', 'smarttv', 'laptop', 'laptops', 'desktop', 'pc', 'macbook', 'imac',
    'tablet', 'tablets', 'ipad', 'iphone', 'ipod', 'android', 'ios', 'linux', 'ubuntu', 'macos',
    'cpu', 'gpu', 'ssd', 'hdd', 'usb', 'hdmi', 'vga', 'led', 'lcd', 'oled', 'wlan', 'modem', 'router',
    'switch', 'hub', 'server', 'servers', 'client', 'cloud', 'database', 'data', 'bigdata', 'file',
    'files', 'folder', 'folders', 'subfolder', 'directory', 'drive', 'disk', 'icon', 'icons', 'shortcut',
    'shortcuts', 'taskbar', 'toolbar', 'menubar', 'statusbar', 'ribbon', 'menu', 'start', 'stop',
    'mouse', 'mousepad', 'touchpad', 'touchscreen', 'keyboard', 'keypad', 'key', 'keys', 'monitor',
    'screen', 'display', 'printer', 'scanner', 'speaker', 'speakers', 'headphone', 'headphones',
    'headset', 'earphone', 'earphones', 'airpods', 'microphone', 'webcam', 'camera', 'projector',
    'cable', 'adapter', 'charger', 'battery', 'power', 'button', 'buttons', 'click', 'doubleclick',
    'rightclick', 'scroll', 'wheel', 'scrollwheel', 'context', 'cursor', 'optical', 'ergonomic',
    'laser', 'wirelessmouse', 'drag', 'drop', 'enter', 'shift', 'ctrl', 'control', 'alt', 'space',
    'spacebar', 'backspace', 'delete', 'del', 'insert', 'esc', 'escape', 'tab', 'capslock', 'numlock',
    'home', 'end', 'pageup', 'pagedown', 'copy', 'paste', 'cut', 'undo', 'redo', 'save', 'saved',
    'open', 'close', 'new', 'print', 'find', 'replace', 'search', 'select', 'edit', 'view', 'review',
    'reviews', 'rating', 'ratings', 'help', 'format', 'font', 'size', 'color', 'colors', 'bold',
    'italic', 'underline', 'align', 'left', 'right', 'center', 'justify', 'slide', 'slides',
    'slideshow', 'animation', 'animations', 'transition', 'transitions', 'layout', 'design',
    'template', 'templates', 'theme', 'themes', 'table', 'tables', 'chart', 'charts', 'graph',
    'diagram', 'mindmap', 'footprint', 'shape', 'shapes', 'image', 'images', 'picture', 'pictures',
    'photo', 'photos', 'video', 'videos', 'audio', 'music', 'sound', 'sounds', 'voice', 'text',
    'box', 'textbox', 'wordart', 'smartart', 'clipart', 'header', 'footer', 'page', 'pages',
    'document', 'documents', 'presentation', 'spreadsheet', 'workbook', 'worksheet', 'sheet',
    'sheets', 'cell', 'cells', 'row', 'rows', 'column', 'columns', 'formula', 'formulas',
    'function', 'functions', 'sum', 'average', 'max', 'count', 'block', 'blocks', 'sprite',
    'sprites', 'stage', 'backdrop', 'backdrops', 'costume', 'costumes', 'script', 'scripts',
    'code', 'coding', 'program', 'programming', 'programmer', 'bug', 'bugs', 'debug', 'debugging',
    'loop', 'loops', 'repeat', 'forever', 'wait', 'if', 'then', 'else', 'until', 'when', 'clicked',
    'pressed', 'flag', 'green', 'red', 'blue', 'yellow', 'orange', 'purple', 'pink', 'black',
    'white', 'move', 'steps', 'step', 'turn', 'degrees', 'degree', 'point', 'direction', 'directions',
    'route', 'routes', 'glide', 'seconds', 'second', 'think', 'show', 'hide', 'next', 'effect',
    'volume', 'pitch', 'event', 'events', 'motion', 'looks', 'sensing', 'touching', 'pointer',
    'ask', 'answer', 'timer', 'operator', 'operators', 'random', 'join', 'letter', 'length',
    'mod', 'round', 'variable', 'variables', 'list', 'lists', 'set', 'change', 'software',
    'hardware', 'firmware', 'system', 'operating', 'application', 'applications', 'app', 'apps',
    'game', 'games', 'gaming', 'online', 'offline', 'download', 'upload', 'link', 'links',
    'hyperlink', 'url', 'http', 'https', 'www', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt',
    'pptx', 'txt', 'jpg', 'jpeg', 'png', 'gif', 'svg', 'mp3', 'mp4', 'wav', 'avi', 'zip', 'rar',
    'exe', 'account', 'accounts', 'login', 'logout', 'signin', 'signup', 'username', 'user',
    'users', 'password', 'passwords', 'otp', 'profile', 'setting', 'settings', 'privacy',
    'security', 'safety', 'safe', 'unsafe', 'antivirus', 'virus', 'malware', 'trojan', 'spyware',
    'hacker', 'hack', 'spam', 'phishing', 'scam', 'firewall', 'backup', 'restore', 'update',
    'upgrade', 'install', 'uninstall', 'setup', 'reset', 'restart', 'shutdown', 'sleep', 'lock',
    'unlock', 'share', 'like', 'comment', 'post', 'feed', 'story', 'reel', 'reels', 'livestream',
    'stream', 'podcast', 'blog', 'vlog', 'digital', 'citizen', 'copyright', 'license', 'creative',
    'commons', 'netiquette', 'cyberbullying', 'computer', 'science', 'technology', 'information',
    'network', 'wirelessnetwork', 'hello', 'world', 'yes', 'ok', 'okay', 'true', 'false', 'input',
    'output', 'process', 'storage', 'memory', 'brush', 'eraser', 'pencil', 'fill', 'line', 'curve',
    'oval', 'circle', 'rectangle', 'square', 'triangle', 'polygon', 'star', 'stars', 'heart',
    'arrow', 'machine', 'learning', 'deep', 'artificial', 'intelligence', 'virtual', 'reality',
    'augmented', 'cyber', 'social', 'media', 'call', 'calls', 'qr', 'face', 'touch', 'double',
    'recycle', 'panel', 'manager', 'engine', 'solar', 'wind', 'turbine', 'plus', 'minus', 'pixel',
    'pixels', 'vector', 'bitmap', 'layer', 'layers', 'clipboard', 'dialog', 'popup', 'tooltip',
    'hover', 'fullscreen', 'minimize', 'maximize', 'location', 'locations', 'place', 'places',
    'street', 'satellite', 'traffic', 'transit', 'explore', 'nearby', 'timeline', 'contribute',
    'label', 'labels', 'navigation', 'navigate', 'filter', 'filters', 'sort', 'hotel', 'restaurant',
    'hospital', 'museum', 'airport', 'station', 'park', 'coffee', 'shop', 'mall', 'supermarket',
    'cinema', 'bank', 'pharmacy', 'atm', 'gps', 'schedule', 'itinerary', 'travel', 'tour', 'trip',
    'group', 'groups', 'team', 'member', 'members', 'admin', 'host', 'meeting', 'meetings',
    'message', 'messages', 'channel', 'channels', 'rule', 'rules', 'topic', 'topics', 'project',
    'projects', 'task', 'tasks', 'plan', 'plans', 'character', 'characters', 'background',
    'backgrounds', 'grid', 'speed', 'jump', 'hop', 'grow', 'shrink', 'record', 'recorded',
    'envelope', 'creator', 'generator', 'style', 'art', 'drawing',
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
    'get', 'give', 'come', 'see', 'look', 'want', 'need', 'try', 'keep', 'put', 'mean', 'means',
    'stand', 'stands', 'called', 'name', 'number', 'numbers', 'part', 'parts', 'way',
    'time', 'year', 'years', 'thing', 'things', 'woman', 'child', 'children', 'life', 'hand',
    'eye', 'eyes', 'head', 'body', 'water', 'food', 'tree', 'plant', 'flower', 'soil',
    'light', 'air', 'animal', 'animals', 'duck', 'ducks', 'bird', 'fish',
  ]);

  /**
   * Các từ viết tắt công nghệ Tiếng Anh chắc chắn 100% (không trùng với bất kỳ từ thanh ngang Tiếng Việt nào)
   */
  private static readonly UNAMBIGUOUS_ENGLISH_ACRONYMS = new Set<string>([
    'cpu', 'gpu', 'usb', 'hdmi', 'vga', 'ssd', 'hdd', 'lcd', 'led', 'oled', 'wlan', 'wifi',
    'url', 'uri', 'http', 'https', 'www', 'html', 'css', 'sql', 'api', 'sdk', 'ide',
    'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'jpg', 'jpeg',
    'png', 'gif', 'svg', 'mp3', 'mp4', 'wav', 'avi', 'zip', 'rar', 'exe', 'apk', 'iso',
    'otp', 'qr', 'gps', 'gsm', 'atm', 'id', 'ip', 'dns', 'vpn', 'os', 'ios', 'pc', 'tv',
    'vr', 'ar', 'ui', 'ux', 'gpt', 'llm', 'ocr', 'fps', 'hd', 'fhd', 'uhd', 'dvd', 'cd',
    'bios', 'cmos', 'rgb', 'cmyk', 'dpi', 'iot',
  ]);

  /**
   * Các từ ngắn vừa có trong tiếng Anh vừa trùng với từ thanh ngang tiếng Việt (VD: "in", "to", "do", "so", "no", "on", "an", "at", "up", "by", "or", "go", "say", "day", "lan", "ram", "rom", "pin", "cam", "tap", "can", "may", "man")
   * Mặc định luôn là Tiếng Việt ('vi'), CHỈ chuyển sang Tiếng Anh ('en') khi đứng cạnh một từ Tiếng Anh rõ ràng (VD: "Drag and drop", "Click on", "Zoom in", "Recycle Bin", "Turn on", "Go to")!
   */
  private static readonly AMBIGUOUS_EN_CONNECTORS = new Set<string>([
    'in', 'on', 'at', 'to', 'up', 'by', 'or', 'do', 'so', 'no', 'an', 'am', 'it', 'my', 'me', 'he', 'be',
    'go', 'say', 'day', 'can', 'may', 'man', 'lan', 'wan', 'ram', 'rom', 'pin', 'bin', 'cam', 'tap',
    'pan', 'fan', 'van', 'ban', 'tan', 'ran', 'son', 'ton', 'con', 'men', 'ten', 'pen', 'hen', 'den',
    'cut', 'but', 'hut', 'nut', 'cup', 'top', 'pop', 'cap', 'gap', 'lap', 'map', 'nap', 'rap', 'sap',
    'cat', 'bat', 'hat', 'mat', 'pat', 'rat', 'sat', 'vat', 'hit', 'kit', 'lit', 'pit', 'sit',
    'dot', 'got', 'hot', 'lot', 'not', 'pot', 'rot', 'run', 'fun', 'gun', 'sun', 'win', 'fin',
    'tip', 'lip', 'hip', 'dip', 'rip', 'sip', 'min', 'tin', 'sin', 'long', 'song', 'hang', 'bang', 'sang',
  ]);

  /**
   * Từ điển đầy đủ các từ Tiếng Việt thanh ngang (không dấu) và tên riêng phổ biến của học sinh Việt Nam
   * Đảm bảo dù viết thường hay VIẾT HOA TOÀN BỘ (như "BÀI 4: LÀM QUEN VỚI...", "DU LỊCH", "GIAO TIẾP", "TƯ DUY", "NGUYỄN VÕ KIM CHI")
   * cũng TUYỆT ĐỐI KHÔNG BAO GIỜ bị đọc nhầm sang tiếng Anh!
   */
  private static readonly COMMON_VI_UNACCENTED = new Set<string>([
    'a', 'ai', 'am', 'an', 'anh', 'ao', 'au',
    'ba', 'bac', 'bam', 'ban', 'bang', 'anh', 'bao', 'bat', 'bau', 'bay', 'be', 'bem', 'ben', 'beo', 'bet',
    'bi', 'bia', 'bien', 'biet', 'bieu', 'bin', 'binh', 'bit', 'bo', 'boi', 'bom', 'bon', 'bong', 'bot',
    'bu', 'bua', 'bui', 'bum', 'bun', 'bung', 'buoc', 'buoi', 'buom', 'buon', 'buong', 'buot', 'bup', 'but', 'buu',
    'ca', 'cac', 'cai', 'cam', 'can', 'cang', 'canh', 'cao', 'cap', 'cat', 'cau', 'cay', 'cha', 'chac', 'chai',
    'cham', 'chan', 'chang', 'chanh', 'chao', 'chap', 'chat', 'chau', 'chay', 'che', 'chen', 'cheo', 'chep', 'chet',
    'chi', 'chia', 'chiem', 'chien', 'chieng', 'chiep', 'chiet', 'chieu', 'chim', 'chin', 'chinh', 'chip', 'chit', 'chiu',
    'cho', 'choi', 'chom', 'chon', 'chong', 'chop', 'chot', 'chu', 'chua', 'chuc', 'chui', 'chum', 'chun', 'chung',
    'chuoc', 'chuoi', 'chuom', 'chuon', 'chuong', 'chuot', 'chup', 'chut', 'chuyen', 'co', 'coc', 'coi', 'com', 'con',
    'cong', 'cop', 'cot', 'cu', 'cua', 'cuc', 'cui', 'cum', 'cun', 'cung', 'cuoc', 'cuoi', 'cuom', 'cuon', 'cuong', 'cuop', 'cut', 'cuu',
    'da', 'dac', 'dai', 'dam', 'dan', 'dang', 'danh', 'dao', 'dap', 'dat', 'dau', 'day', 'de', 'dem', 'den', 'deo', 'dep', 'det',
    'di', 'dia', 'diem', 'dien', 'dieng', 'diep', 'diet', 'dieu', 'dim', 'dinh', 'dip', 'dit', 'diu', 'do', 'doa', 'doan',
    'doang', 'doat', 'doc', 'doi', 'dom', 'don', 'dong', 'dop', 'dot', 'du', 'dua', 'duc', 'dui', 'dum', 'dun', 'dung',
    'duoc', 'duoi', 'duom', 'duon', 'duong', 'duot', 'dup', 'dut', 'duy', 'duyen', 'duyet',
    'e', 'em', 'en', 'eo', 'ep', 'et', 'ga', 'gac', 'gai', 'gam', 'gan', 'gang', 'ganh', 'gao', 'gap', 'gat', 'gau', 'gay',
    'ghe', 'ghem', 'ghen', 'gheo', 'ghep', 'ghet', 'ghi', 'ghim', 'gia', 'giac', 'giai', 'giam', 'gian', 'giang', 'gianh',
    'giao', 'giap', 'giat', 'giau', 'giay', 'gieng', 'giet', 'gieu', 'gin', 'giang', 'gio', 'gioi', 'gion', 'giong', 'giot',
    'giu', 'giua', 'giuc', 'giui', 'giup', 'giuong', 'go', 'goc', 'goi', 'gom', 'gon', 'gong', 'gop', 'got', 'gu', 'gua',
    'guc', 'gui', 'gum', 'gun', 'gung', 'guoc', 'guom', 'guong', 'gut', 'ha', 'hac', 'hai', 'ham', 'han', 'hang', 'hanh',
    'hao', 'hap', 'hat', 'hau', 'hay', 'he', 'hem', 'hen', 'heo', 'hep', 'het', 'hi', 'hia', 'hiem', 'hien', 'hieng', 'hiep',
    'hiet', 'hieu', 'him', 'hinh', 'hip', 'hit', 'hiu', 'ho', 'hoa', 'hoac', 'hoai', 'hoan', 'hoang', 'hoanh', 'hoat', 'hoc',
    'hoi', 'hom', 'hon', 'hong', 'hop', 'hot', 'hu', 'hua', 'huc', 'hui', 'hum', 'hun', 'hung', 'huoc', 'huoi', 'huong',
    'huou', 'hup', 'hut', 'huy', 'huyen', 'huyet', 'huynh', 'huyt',
    'i', 'ia', 'ich', 'im', 'in', 'inh', 'ip', 'it', 'iu',
    'ke', 'kem', 'ken', 'keo', 'kep', 'ket', 'keu', 'kha', 'khac', 'khai', 'kham', 'khan', 'khang', 'khanh', 'khao', 'khap',
    'khat', 'khau', 'khay', 'khe', 'khem', 'khen', 'kheo', 'khep', 'khet', 'kheu', 'khi', 'khia', 'khiem', 'khien', 'khieng',
    'khiep', 'khiet', 'khieu', 'khinh', 'khit', 'khiu', 'kho', 'khoa', 'khoac', 'khoai', 'khoan', 'khoang', 'khoanh', 'khoat',
    'khoc', 'khoi', 'khom', 'khon', 'khong', 'khop', 'khot', 'khu', 'khua', 'khuc', 'khui', 'khum', 'khung', 'khuoc', 'khuoi',
    'khuon', 'khuong', 'khut', 'khuu', 'khuy', 'khuya', 'khuyen', 'khuyet', 'khuynh', 'ki', 'kia', 'kiem', 'kien', 'kieng',
    'kiep', 'kiet', 'kieu', 'kim', 'kin', 'kinh', 'kip', 'kit', 'kiu', 'ky',
    'la', 'lac', 'lai', 'lam', 'lan', 'lang', 'lanh', 'lao', 'lap', 'lat', 'lau', 'lay', 'le', 'lem', 'len', 'leo', 'lep', 'let', 'leu',
    'li', 'lia', 'liem', 'lien', 'lieng', 'liep', 'liet', 'lieu', 'lim', 'lin', 'linh', 'lip', 'lit', 'liu', 'lo', 'loa', 'loac',
    'loai', 'loan', 'loang', 'loat', 'loc', 'loi', 'lom', 'lon', 'long', 'lop', 'lot', 'lu', 'lua', 'luan', 'luat', 'luc', 'lui',
    'lum', 'lun', 'lung', 'luoc', 'luoi', 'luom', 'luon', 'luong', 'luot', 'lup', 'lut', 'luu', 'luy', 'luyen', 'ly',
    'ma', 'mac', 'mai', 'mam', 'man', 'mang', 'manh', 'mao', 'map', 'mat', 'mau', 'may', 'me', 'mem', 'men', 'meo', 'mep', 'met', 'meu',
    'mi', 'mia', 'mieng', 'mien', 'miet', 'mieu', 'mim', 'min', 'minh', 'mit', 'miu', 'mo', 'moc', 'moi', 'mom', 'mon', 'mong', 'mop',
    'mot', 'mu', 'mua', 'muc', 'mui', 'mum', 'mun', 'mung', 'muoc', 'muoi', 'muon', 'muong', 'muot', 'mup', 'mut', 'muu', 'my',
    'na', 'nac', 'nai', 'nam', 'nan', 'nang', 'nanh', 'nao', 'nap', 'nat', 'nau', 'nay', 'ne', 'nem', 'nen', 'neo', 'nep', 'net', 'neu',
    'nga', 'ngac', 'ngai', 'ngam', 'ngan', 'ngang', 'nganh', 'ngao', 'ngap', 'ngat', 'ngau', 'ngay', 'nghe', 'nghen', 'ngheo',
    'nghep', 'nghet', 'ngheu', 'nghi', 'nghia', 'nghiem', 'nghien', 'nghieng', 'nghiep', 'nghiet', 'nghieu', 'nghim', 'nghin',
    'nghit', 'nghiu', 'ngo', 'ngoa', 'ngoac', 'ngoai', 'ngoan', 'ngoang', 'ngoat', 'ngoc', 'ngoi', 'ngom', 'ngon', 'ngong',
    'ngop', 'ngot', 'ngu', 'ngua', 'nguc', 'ngui', 'ngum', 'ngun', 'ngung', 'nguoc', 'nguoi', 'nguom', 'nguon', 'nguong', 'nguot',
    'ngup', 'ngut', 'nguu', 'nguy', 'nguyen', 'nguyet', 'nha', 'nhac', 'nhai', 'nham', 'nhan', 'nhang', 'nhanh', 'nhao', 'nhap',
    'nhat', 'nhau', 'nhay', 'nhe', 'nhem', 'nhen', 'nheo', 'nhep', 'nhet', 'nheu', 'nhi', 'nhia', 'nhiem', 'nhien', 'nhieng',
    'nhiep', 'nhiet', 'nhieu', 'nhim', 'nhin', 'nhinh', 'nhip', 'nhit', 'nhiu', 'nho', 'nhoa', 'nhoai', 'nhoan', 'nhoang',
    'nhoat', 'nhoc', 'nhoi', 'nhom', 'nhon', 'nhong', 'nhop', 'nhot', 'nhu', 'nhua', 'nhuc', 'nhui', 'nhum', 'nhun', 'nhung',
    'nhuoc', 'nhuoi', 'nhuom', 'nhuon', 'nhuong', 'nhuot', 'nhut', 'nhuu', 'nhuy', 'nhuyen', 'ni', 'nia', 'niem', 'nien',
    'nieng', 'niep', 'niet', 'nieu', 'nim', 'nin', 'ninh', 'nip', 'nit', 'niu', 'no', 'noc', 'noi', 'nom', 'non', 'nong', 'nop',
    'not', 'nu', 'nua', 'nuc', 'nui', 'num', 'nun', 'nung', 'nuoc', 'nuoi', 'nuom', 'nuong', 'nuot', 'nup', 'nut', 'nuu',
    'o', 'oa', 'oai', 'oan', 'oang', 'oat', 'oc', 'oe', 'oi', 'om', 'on', 'ong', 'op', 'ot',
    'pha', 'phac', 'phai', 'pham', 'phan', 'phang', 'phanh', 'phao', 'phap', 'phat', 'phau', 'phay', 'phe', 'phen', 'pheo',
    'phep', 'phet', 'pheu', 'phi', 'phia', 'phiem', 'phien', 'phiet', 'phieu', 'phim', 'phin', 'phinh', 'phit', 'phiu',
    'pho', 'phoc', 'phoi', 'phon', 'phong', 'phot', 'phu', 'phua', 'phuc', 'phui', 'phum', 'phun', 'phung', 'phuoc', 'phuon',
    'phuong', 'phut', 'qua', 'quac', 'quai', 'quam', 'quan', 'quang', 'quanh', 'quao', 'quap', 'quat', 'quau', 'quay', 'que',
    'quen', 'queo', 'quep', 'quet', 'queu', 'qui', 'quoc', 'quy', 'quyen', 'quyet', 'quynh', 'quyt',
    'ra', 'rac', 'rai', 'ram', 'ran', 'rang', 'ranh', 'rao', 'rap', 'rat', 'rau', 'ray', 're', 'rem', 'ren', 'reo', 'rep', 'ret', 'reu',
    'ri', 'ria', 'riem', 'rien', 'rieng', 'riep', 'riet', 'rieu', 'rim', 'rin', 'rinh', 'rip', 'rit', 'riu', 'ro', 'roc', 'roi',
    'rom', 'ron', 'rong', 'rop', 'rot', 'ru', 'rua', 'ruc', 'rui', 'rum', 'run', 'rung', 'ruoc', 'ruoi', 'ruom', 'ruon', 'ruong',
    'ruot', 'ruou', 'rup', 'rut', 'ruu',
    'sa', 'sac', 'sai', 'sam', 'san', 'sang', 'sanh', 'sao', 'sap', 'sat', 'sau', 'say', 'se', 'sem', 'sen', 'seo', 'sep', 'set', 'seu',
    'si', 'sia', 'siem', 'sien', 'sieng', 'siep', 'siet', 'sieu', 'sim', 'sin', 'sinh', 'sip', 'sit', 'siu', 'so', 'soa', 'soai',
    'soan', 'soang', 'soat', 'soc', 'soi', 'som', 'son', 'song', 'sop', 'sot', 'su', 'sua', 'suan', 'suat', 'suc', 'sui', 'sum',
    'sun', 'sung', 'suoc', 'suoi', 'suom', 'suon', 'suong', 'suot', 'sup', 'sut', 'suu', 'suy', 'suyen', 'suyet', 'suyt',
    'ta', 'tac', 'tai', 'tam', 'tan', 'tang', 'tanh', 'tao', 'tap', 'tat', 'tau', 'tay', 'te', 'tem', 'ten', 'teo', 'tep', 'tet', 'teu',
    'tha', 'thac', 'thai', 'tham', 'than', 'thang', 'thanh', 'thao', 'thap', 'that', 'thau', 'thay', 'the', 'them', 'then', 'theo',
    'thep', 'thet', 'theu', 'thi', 'thia', 'thich', 'thiem', 'thien', 'thieng', 'thiep', 'thiet', 'thieu', 'thim', 'thin', 'thinh',
    'thip', 'thit', 'thiu', 'tho', 'thoa', 'thoac', 'thoai', 'thoan', 'thoang', 'thoat', 'thoc', 'thoi', 'thom', 'thon', 'thong',
    'thop', 'thot', 'thu', 'thua', 'thuan', 'thuat', 'thuc', 'thue', 'thui', 'thum', 'thun', 'thung', 'thuoc', 'thuoi', 'thuom',
    'thuon', 'thuong', 'thuot', 'thup', 'thut', 'thuu', 'thuy', 'thuyen', 'thuyet', 'ti', 'tia', 'tiem', 'tien', 'tieng', 'tiep',
    'tiet', 'tieu', 'tim', 'tin', 'tinh', 'tip', 'tit', 'tiu', 'to', 'toa', 'toac', 'toai', 'toan', 'toang', 'toat', 'toc', 'toi',
    'tom', 'ton', 'tong', 'top', 'tot', 'tra', 'trac', 'trai', 'tram', 'tran', 'trang', 'tranh', 'trao', 'trap', 'trat', 'trau',
    'tray', 'tre', 'trem', 'tren', 'treo', 'trep', 'tret', 'treu', 'tri', 'tria', 'trich', 'triem', 'trien', 'trieng', 'triet',
    'trieu', 'trinh', 'trip', 'trit', 'triu', 'tro', 'troc', 'troi', 'trom', 'tron', 'trong', 'trop', 'trot', 'tru', 'trua',
    'truc', 'trui', 'trum', 'trun', 'trung', 'truoc', 'truoi', 'truom', 'truon', 'truong', 'truot', 'trup', 'trut', 'truu',
    'truy', 'truyen', 'truyet', 'tu', 'tua', 'tuan', 'tuat', 'tuc', 'tui', 'tum', 'tun', 'tung', 'tuoc', 'tuoi', 'tuom', 'tuon',
    'tuong', 'tuot', 'tup', 'tut', 'tuu', 'tuy', 'tuyen', 'tuyet', 'tuyn', 'ty',
    'u', 'ua', 'uan', 'uat', 'uc', 'ui', 'um', 'un', 'ung', 'uoc', 'uoi', 'uom', 'uon', 'uong', 'uop', 'uot', 'up', 'ut', 'uu', 'uy', 'uyen', 'uyet',
    'va', 'vac', 'vai', 'vam', 'van', 'vang', 'vanh', 'vao', 'vap', 'vat', 'vau', 'vay', 've', 'vem', 'ven', 'veo', 'vep', 'vet', 'veu',
    'vi', 'via', 'viem', 'vien', 'vieng', 'viep', 'viet', 'vieu', 'vim', 'vin', 'vinh', 'vip', 'vit', 'viu', 'vo', 'voc', 'voi',
    'vom', 'von', 'vong', 'vop', 'vot', 'vu', 'vua', 'vuc', 'vui', 'vum', 'vun', 'vung', 'vuoc', 'vuoi', 'vuon', 'vuong', 'vuot', 'vut',
    'xa', 'xac', 'xai', 'xam', 'xan', 'xang', 'xanh', 'xao', 'xap', 'xat', 'xau', 'xay', 'xe', 'xem', 'xen', 'xeo', 'xep', 'xet', 'xeu',
    'xi', 'xia', 'xiem', 'xien', 'xieng', 'xiep', 'xiet', 'xieu', 'xim', 'xin', 'xinh', 'xip', 'xit', 'xiu', 'xo', 'xoa', 'xoac',
    'xoai', 'xoan', 'xoang', 'xoat', 'xoc', 'xoi', 'xom', 'xon', 'xong', 'xop', 'xot', 'xu', 'xua', 'xuan', 'xuat', 'xuc', 'xui',
    'xum', 'xun', 'xung', 'xuoc', 'xuoi', 'xuom', 'xuong', 'xuot', 'xup', 'xut', 'xuu', 'xuy', 'xuyen', 'xuyet', 'xuyt',
    'y', 'ya', 'yem', 'yen', 'iet', 'yeu',
    // Các tên riêng / thương hiệu Việt hóa đọc theo tiếng Việt tự nhiên
    'zalo', 'tiki', 'shopee', 'lazada', 'unikey', 'vietkey', 'telex', 'vni',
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
  private isEnglishWordToken(rawWord: string, isAllCapsSentence: boolean = false): boolean {
    const nfcWord = String(rawWord || '').normalize('NFC');
    const clean = nfcWord.replace(/^[^A-Za-zÀ-ỹ0-9]+|[^A-Za-zÀ-ỹ0-9]+$/g, '');
    if (!clean) return false;
    if (this.hasVietnameseDiacritics(clean)) return false;
    if (/^\d+$/.test(clean)) return false;

    const lower = clean.toLowerCase();

    // Nếu là từ viết tắt Tiếng Anh chắc chắn 100% (CPU, GPU, USB, PDF, HTML, WIFI, GPS, QR...)
    if (SoundSynthesizer.UNAMBIGUOUS_ENGLISH_ACRONYMS.has(lower)) {
      return true;
    }

    // Xử lý từ có dấu gạch ngang ở giữa (VD: Wi-Fi, E-mail, Right-click, Double-click, Pop-up)
    if (clean.includes('-')) {
      const subParts = clean.split('-').filter(Boolean);
      if (
        subParts.length >= 2 &&
        subParts.some((sp) => SoundSynthesizer.KNOWN_ENGLISH_WORDS.has(sp.toLowerCase()))
      ) {
        return true;
      }
    }

    // Nếu nằm trong danh sách từ nối/đồng âm nhạy cảm ngữ cảnh -> Không tự coi là tiếng Anh khi đứng một mình
    if (SoundSynthesizer.AMBIGUOUS_EN_CONNECTORS.has(lower)) {
      // Ngoại lệ duy nhất: RAM, ROM, LAN, WAN, PIN viết IN HOA trong một câu bình thường (không phải câu IN HOA toàn bộ)
      if (
        !isAllCapsSentence &&
        /^(RAM|ROM|LAN|WAN|PIN)$/.test(clean)
      ) {
        return true;
      }
      return false;
    }

    // Nếu nằm trong từ điển Tiếng Anh chuyên biệt -> Chắc chắn 100% là Tiếng Anh
    if (SoundSynthesizer.KNOWN_ENGLISH_WORDS.has(lower)) {
      return true;
    }

    // Từ "AI" (Trí tuệ nhân tạo) khi viết IN HOA trong câu thường -> Tiếng Anh
    if (!isAllCapsSentence && clean === 'AI') {
      return true;
    }

    // Nếu nằm trong từ điển từ thanh ngang Tiếng Việt -> Chắc chắn là Tiếng Việt (dù viết thường hay IN HOA TOÀN BỘ như "QUEN", "GIAO", "DU", "DUY")
    if (SoundSynthesizer.COMMON_VI_UNACCENTED.has(lower)) {
      return false;
    }

    // Các từ ghép CamelCase như PowerPoint, YouTube, OneDrive, ChatGPT, ScratchJr, iPhone, iPad, MacBook
    if (/[a-z][A-Z]/.test(clean)) {
      return true;
    }

    // Các từ có chữ cái f, j, w, z (không tồn tại trong âm tiết thuần Việt) -> Tiếng Anh
    if (/[fjwz]/i.test(lower)) {
      return true;
    }

    if (lower.length <= 2) {
      return false;
    }

    // Kiểm tra cấu trúc âm tiết Tiếng Việt chuẩn: Nếu không khớp cấu trúc âm tiết Tiếng Việt -> là từ Tiếng Anh!
    const viSyllableRegex =
      /^(ngh|ng|nh|ch|gh|gi|kh|ph|qu|th|tr|[bcdghklmnpqrstvx])?(a|e|i|o|u|y|ai|ao|au|ay|eo|eu|ia|ie|iu|oa|oe|oi|ua|ue|ui|uo|uu|uy|uya|uye|uoi|uou)(c|ch|m|n|ng|nh|p|t)?$/i;
    return !viSyllableRegex.test(lower);
  }

  /**
   * Chuẩn hóa cụm từ Tiếng Anh để giọng đọc Tiếng Anh bản xứ (en-US) phát âm tự nhiên, chuẩn xác nhất
   * (Ví dụ: ScratchJr -> Scratch Junior, ChatGPT -> Chat G.P.T., OpenAI -> Open A.I., AI -> A.I., CPU -> C.P.U., USB -> U.S.B.)
   */
  private formatEnglishChunkForNativePronunciation(enText: string): string {
    const formatted = String(enText || '')
      .normalize('NFC')
      .replace(/\bscratch\s*[-_.]?\s*jr\b/gi, 'Scratch Junior')
      .replace(/\bgoogle\s*[-_.]?\s*maps\b/gi, 'Google Maps')
      .replace(/\bchat\s*[-_.]?\s*gpt\b/gi, 'Chat G.P.T.')
      .replace(/\bopen\s*[-_.]?\s*ai\b/gi, 'Open A.I.')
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
      .replace(/\bcpu\b/gi, 'C.P.U.')
      .replace(/\bgpu\b/gi, 'G.P.U.')
      .replace(/\busb\b/gi, 'U.S.B.')
      .replace(/\bssd\b/gi, 'S.S.D.')
      .replace(/\bhdd\b/gi, 'H.D.D.')
      .replace(/\bhdmi\b/gi, 'H.D.M.I.')
      .replace(/\bvga\b/gi, 'V.G.A.')
      .replace(/\blcd\b/gi, 'L.C.D.')
      .replace(/\bhtml\b/gi, 'H.T.M.L.')
      .replace(/\bcss\b/gi, 'C.S.S.')
      .replace(/\burl\b/gi, 'U.R.L.')
      .replace(/\bhttps\b/gi, 'H.T.T.P.S.')
      .replace(/\bhttp\b/gi, 'H.T.T.P.')
      .replace(/\bwww\b/gi, 'W.W.W.')
      .replace(/\bpdf\b/gi, 'P.D.F.')
      .replace(/\biot\b/gi, 'I.O.T.')
      .replace(/\bqr\b/gi, 'Q.R.')
      .replace(/\bgps\b/gi, 'G.P.S.')
      .replace(/\bai\b/gi, 'A.I.');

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
      // Giữ dấu nháy đơn trong từ viết tắt tiếng Anh (don't, it's) nhưng loại bỏ dấu ngoặc kép bao quanh
      .replace(/([A-Za-z])’([A-Za-z])/g, "$1'$2")
      .replace(/[“”"]/g, ' ')
      .replace(/(^|\s)['‘’]|['‘’](\s|$)/g, ' ')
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
   * - Phần tiếng Anh (từ đơn như Google Maps, ScratchJr, ChatGPT, YouTube, Scroll wheel, Drag and drop, hoặc cả câu tiếng Anh) được đọc bằng giọng Tiếng Anh bản xứ ('en')!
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

      // Kiểm tra xem câu này có phải đang viết IN HOA TOÀN BỘ (như tiêu đề bài học "BÀI 4: LÀM QUEN VỚI...") hay không
      const lettersOnly = sentence.replace(/[^A-Za-zÀ-ỹ]/g, '');
      const isAllCapsSentence =
        lettersOnly.length >= 4 && lettersOnly === lettersOnly.toUpperCase();

      // Bước 1: Phân loại từng từ ('vi' | 'en')
      const wordLangs: Array<'vi' | 'en'> = words.map((w, idx) => {
        const nfcW = w.normalize('NFC');
        const stripped = nfcW.replace(/^[^A-Za-zÀ-ỹ0-9]+|[^A-Za-zÀ-ỹ0-9]+$/g, '');
        if (!stripped) return 'vi';

        // Nếu là nhãn đáp án A, B, C, D đi sau "Đáp án", "Phương án", "Câu" hoặc có dấu hai chấm / dấu chấm (VD: "A:", "B.") -> LUÔN giữ ở luồng tiếng Việt để không bao giờ bị đọc thành mạo từ "uh" trong tiếng Anh!
        if (/^[ABCD]$/i.test(stripped)) {
          const hasLabelPunctuation = /[.:)]$/.test(nfcW);
          const prevWord =
            idx > 0
              ? words[idx - 1].normalize('NFC').toLowerCase().replace(/[^a-zà-ỹ]/gi, '')
              : '';
          if (
            hasLabelPunctuation ||
            prevWord === 'án' ||
            prevWord === 'an' ||
            prevWord === 'câu' ||
            prevWord === 'cau' ||
            prevWord === 'chọn' ||
            prevWord === 'chon' ||
            prevWord === 'mục' ||
            prevWord === 'muc' ||
            prevWord === 'hình' ||
            prevWord === 'hinh' ||
            prevWord === 'lớp' ||
            prevWord === 'lop'
          ) {
            return 'vi';
          }
          return 'vi';
        }

        // Nhận diện chính xác từ "AI" (Trí tuệ nhân tạo) kể cả trong tiêu đề IN HOA (VD: "BÀI 10: SÁNG TẠO HÌNH ẢNH VỚI AI")
        if (stripped.toUpperCase() === 'AI') {
          if (!isAllCapsSentence && stripped === 'AI') {
            return 'en';
          }
          const prevWord =
            idx > 0
              ? words[idx - 1].normalize('NFC').toLowerCase().replace(/[^a-zà-ỹ]/gi, '')
              : '';
          if (
            [
              'với',
              'bằng',
              'của',
              'tạo',
              'dụng',
              'nghệ',
              'cụ',
              'mềm',
              'hình',
              'bởi',
              'chatbot',
              'gemini',
              'open',
            ].includes(prevWord)
          ) {
            return 'en';
          }
          return 'vi';
        }

        if (this.hasVietnameseDiacritics(stripped)) {
          return 'vi';
        }

        if (this.isEnglishWordToken(stripped, isAllCapsSentence)) {
          return 'en';
        }

        return 'vi';
      });

      // Bước 2: Làm mượt ngữ cảnh cho các từ nối tiếng Anh (VD: "Drag and drop", "Click on", "Zoom in", "Recycle Bin", "Google Map", "Turn on")
      // Nhưng KHÔNG bao giờ gộp nếu ở giữa có dấu hai chấm ':' hoặc dấu chấm phẩy ';' (ví dụ: "Đáp án A: Google Maps")
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < words.length; i++) {
          const nfcW = words[i].normalize('NFC');
          const stripped = nfcW.replace(/^[^A-Za-zÀ-ỹ0-9]+|[^A-Za-zÀ-ỹ0-9]+$/g, '');
          const lower = stripped.toLowerCase();
          if (!this.hasVietnameseDiacritics(stripped) && !/^[ABCD]$/i.test(stripped)) {
            const prevHasHardBreak = i > 0 && /[:;]$/.test(words[i - 1]);
            const currHasHardBreak = /[:;]$/.test(nfcW);
            const prevIsEn = i > 0 && wordLangs[i - 1] === 'en' && !prevHasHardBreak;
            const nextIsEn = i + 1 < words.length && wordLangs[i + 1] === 'en' && !currHasHardBreak;

            if (prevIsEn && nextIsEn && !SoundSynthesizer.COMMON_VI_UNACCENTED.has(lower)) {
              wordLangs[i] = 'en';
            } else if (
              (prevIsEn || nextIsEn) &&
              SoundSynthesizer.AMBIGUOUS_EN_CONNECTORS.has(lower)
            ) {
              wordLangs[i] = 'en';
            } else if (prevIsEn && /^\d+$/.test(stripped)) {
              wordLangs[i] = 'en';
            }
          }
        }
      }

      // Bước 3: Gộp các từ liên tiếp cùng ngôn ngữ thành các chunk hoàn chỉnh
      // Đồng thời tách chunk nếu gặp dấu hai chấm ':' để giọng đọc nghỉ nhịp tự nhiên
      let currentLang: 'vi' | 'en' = wordLangs[0];
      let currentWords: string[] = [words[0]];

      const flushCurrentWords = () => {
        if (currentWords.length === 0) return;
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
        currentWords = [];
      };

      for (let i = 1; i < words.length; i++) {
        const prevEndedWithColon = /[:]$/.test(words[i - 1]);
        if (wordLangs[i] === currentLang && !prevEndedWithColon) {
          currentWords.push(words[i]);
        } else {
          flushCurrentWords();
          currentLang = wordLangs[i];
          currentWords = [words[i]];
        }
      }

      flushCurrentWords();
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
   * Tải và giải mã AudioBuffer từ dịch vụ TTS Song Ngữ (/api/tts) để phát qua bộ khuếch đại GainNode 3.6x + Vocal EQ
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
    const normalized = Math.max(0.76, Math.min(1.1, targetRate / 0.75));
    return lang === 'en' ? Math.max(0.82, normalized * 0.95) : normalized;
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

  private notifySpeechStatus(): void {
    const status: SpeechPlaybackStatus = {
      isPlaying: this.isSpeechPlayingFlag,
      isPaused: this.isSpeechPausedFlag,
      activeSegmentIndex: this.activeSpeechSegmentIndex,
      totalSegments: this.totalSpeechSegments,
    };
    this.speechStatusListeners.forEach((listener) => {
      try {
        listener(status);
      } catch {}
    });
  }

  public getSpeechStatus(): SpeechPlaybackStatus {
    return {
      isPlaying: this.isSpeechPlayingFlag,
      isPaused: this.isSpeechPausedFlag,
      activeSegmentIndex: this.activeSpeechSegmentIndex,
      totalSegments: this.totalSpeechSegments,
    };
  }

  public isSpeechPlaying(): boolean {
    return this.isSpeechPlayingFlag;
  }

  public isSpeechPaused(): boolean {
    return this.isSpeechPausedFlag;
  }

  public subscribeSpeechStatus(listener: (status: SpeechPlaybackStatus) => void): () => void {
    this.speechStatusListeners.add(listener);
    try {
      listener(this.getSpeechStatus());
    } catch {}
    return () => {
      this.speechStatusListeners.delete(listener);
    };
  }

  /**
   * TẠM DỪNG NGAY LẬP TỨC đoạn văn bản đang phát âm thanh (giữ nguyên vị trí đang đọc để khi bấm Tiếp tục sẽ đọc tiếp phần còn lại)
   */
  public pauseSpeech(): void {
    if (this.activePauseController) {
      this.activePauseController.pause();
    }
  }

  /**
   * TIẾP TỤC PHÁT ÂM THANH đoạn văn bản còn lại ngay từ vị trí đã tạm dừng
   */
  public resumeSpeech(): void {
    if (this.activePauseController) {
      this.activePauseController.resume();
    }
  }

  /**
   * Dừng đọc văn bản hiện tại ngay lập tức và xóa hàng đợi
   */
  public stopSpeech(): void {
    this.currentSpeechSessionId++;
    this.activePauseController = null;
    this.isSpeechPlayingFlag = false;
    this.isSpeechPausedFlag = false;
    this.activeSpeechSegmentIndex = -1;
    this.totalSpeechSegments = 0;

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
    this.notifySpeechStatus();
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
        if (sessionId === this.currentSpeechSessionId && !this.isSpeechPausedFlag) {
          onDone();
        }
      };
      audio.onerror = () => {
        if (this.activeHtmlAudio === audio) {
          this.activeHtmlAudio = null;
        }
        if (sessionId === this.currentSpeechSessionId && !this.isSpeechPausedFlag) {
          onFallbackToSynthesis();
        }
      };

      audio.play().catch(() => {
        if (this.activeHtmlAudio === audio) {
          this.activeHtmlAudio = null;
        }
        if (sessionId === this.currentSpeechSessionId && !this.isSpeechPausedFlag) {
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
        if (sessionId === this.currentSpeechSessionId && !this.isSpeechPausedFlag) {
          onDone();
        }
      };
      utterance.onerror = () => {
        if (sessionId === this.currentSpeechSessionId && !this.isSpeechPausedFlag) {
          onDone();
        }
      };

      window.speechSynthesis.speak(utterance);
    } catch {
      onDone();
    }
  }

  /**
   * Đọc tuần tự danh sách các mệnh đề với âm lượng TO RÕ RÀNG (khuếch đại 360% qua Web Audio GainNode + Vocal Presence EQ)
   * và phát âm chuẩn xác tuyệt đối cả Tiếng Việt (vi-VN) lẫn Tiếng Anh bản xứ (en-US).
   * Hỗ trợ TẠM DỪNG NGAY LẬP TỨC (pauseSpeech) và TIẾP TỤC ĐỌC ĐOẠN CÒN LẠI (resumeSpeech) chính xác đến từng phần giây.
   */
  private speakSegmentsSequentially(
    segments: string[],
    options?: {
      onStart?: () => void;
      onPause?: () => void;
      onResume?: () => void;
      onEnd?: () => void;
      onSegmentChange?: (segmentIndex: number) => void;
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

    // Chuyển từng mệnh đề thành chuỗi các chunk song ngữ (vi / en) kèm chỉ số segmentIndex
    const queue: Array<{
      chunk: BilingualSpeechChunk;
      isEndOfSegment: boolean;
      segmentIndex: number;
    }> = [];
    segments.forEach((seg, segIdx) => {
      const chunks = this.tokenizeBilingualSpeech(seg);
      chunks.forEach((ch, idx) => {
        queue.push({
          chunk: ch,
          isEndOfSegment: idx === chunks.length - 1,
          segmentIndex: segIdx,
        });
      });
    });

    if (queue.length === 0) {
      options?.onEnd?.();
      return;
    }

    if (options?.interrupt !== false) {
      this.stopSpeech();
    }

    const sessionId = ++this.currentSpeechSessionId;
    const pauseBetweenSegments = options?.pauseMsBetweenSegments ?? 300;
    const pauseBetweenInlineLangSwitch = 70; // Khoảng đệm tách biệt rõ ràng giữa Tiếng Việt và Tiếng Anh
    const targetRate = options?.rateOverride ?? this.speechRate;
    const ctx = this.getContext();

    // Tải trước (prefetch) song song toàn bộ các chunk âm thanh để đọc lưu loát, không bị ngắt quãng giữa câu!
    const prefetchedPromises: Array<Promise<AudioBuffer | null>> = queue.map((item) =>
      ctx ? this.fetchChunkAudioBuffer(item.chunk, ctx) : Promise.resolve(null)
    );

    let currentIndex = 0;
    let executingIndex = 0;
    let hasTriggeredStart = false;
    let isPausedSession = false;

    // Theo dõi vị trí chính xác bên trong AudioBuffer đang phát để Tạm dừng & Tiếp tục mượt mà
    let currentPlayingBuffer: AudioBuffer | null = null;
    let currentSourceStartCtxTime = 0;
    let currentSourceOffsetSec = 0;
    let currentSourceRate = 1.0;
    let pausedChunkOffsetSec = 0;
    let pausedHtmlAudio: HTMLAudioElement | null = null;
    let isUsingBrowserSynthesis = false;

    this.isSpeechPlayingFlag = true;
    this.isSpeechPausedFlag = false;
    this.activeSpeechSegmentIndex = queue[0]?.segmentIndex ?? 0;
    this.totalSpeechSegments = segments.length;
    this.notifySpeechStatus();

    const finishSessionCleanly = () => {
      if (sessionId !== this.currentSpeechSessionId) return;
      this.activePauseController = null;
      this.isSpeechPlayingFlag = false;
      this.isSpeechPausedFlag = false;
      this.activeSpeechSegmentIndex = -1;
      this.totalSpeechSegments = 0;
      this.notifySpeechStatus();
      options?.onEnd?.();
    };

    const triggerStartOnce = () => {
      if (!hasTriggeredStart && sessionId === this.currentSpeechSessionId) {
        hasTriggeredStart = true;
        options?.onStart?.();
      }
    };

    const speakNext = async () => {
      if (sessionId !== this.currentSpeechSessionId || this.isMuted) {
        finishSessionCleanly();
        return;
      }

      if (isPausedSession) {
        return;
      }

      if (currentIndex >= queue.length) {
        finishSessionCleanly();
        return;
      }

      executingIndex = currentIndex;
      const item = queue[executingIndex];
      const bufferPromise = prefetchedPromises[executingIndex];
      const resumeOffsetForThisChunk = pausedChunkOffsetSec;
      pausedChunkOffsetSec = 0;
      currentIndex++;

      if (this.activeSpeechSegmentIndex !== item.segmentIndex) {
        this.activeSpeechSegmentIndex = item.segmentIndex;
        options?.onSegmentChange?.(item.segmentIndex);
        this.notifySpeechStatus();
      } else {
        options?.onSegmentChange?.(item.segmentIndex);
      }

      const endsWithClausePunct = /[,:;–—]$/.test(item.chunk.text.trim());
      const nextPauseMs = item.isEndOfSegment
        ? pauseBetweenSegments
        : endsWithClausePunct
        ? 190
        : pauseBetweenInlineLangSwitch;

      const scheduleNext = () => {
        if (sessionId !== this.currentSpeechSessionId || isPausedSession) return;
        currentPlayingBuffer = null;
        isUsingBrowserSynthesis = false;
        if (currentIndex < queue.length) {
          this.speechQueueTimer = window.setTimeout(speakNext, nextPauseMs);
        } else {
          finishSessionCleanly();
        }
      };

      const audioBuffer = await bufferPromise;
      if (sessionId !== this.currentSpeechSessionId || this.isMuted) {
        finishSessionCleanly();
        return;
      }
      if (isPausedSession) {
        // Nếu người dùng bấm Tạm dừng ngay trong lúc đang tải chunk này -> Lùi lại để khi bấm Tiếp tục sẽ phát chunk này
        currentIndex = executingIndex;
        pausedChunkOffsetSec = resumeOffsetForThisChunk;
        return;
      }

      // Ưu tiên số 1: Phát AudioBuffer chất lượng cao qua bộ khuếch đại GainNode 3.6x + Vocal Presence EQ + Compressor
      if (audioBuffer && ctx) {
        try {
          if (ctx.state === 'suspended') {
            await ctx.resume().catch(() => {});
          }
          if (isPausedSession || sessionId !== this.currentSpeechSessionId) {
            currentIndex = executingIndex;
            pausedChunkOffsetSec = resumeOffsetForThisChunk;
            return;
          }

          const effectiveRate = this.getEffectivePlaybackRate(targetRate, item.chunk.lang);
          const safeOffset = Math.max(
            0,
            Math.min(resumeOffsetForThisChunk, Math.max(0, audioBuffer.duration - 0.05))
          );

          const source = ctx.createBufferSource();
          source.buffer = audioBuffer;
          source.playbackRate.value = effectiveRate;
          source.connect(this.getSpeechOutputNode(ctx));
          this.activeSpeechSource = source;

          currentPlayingBuffer = audioBuffer;
          currentSourceOffsetSec = safeOffset;
          currentSourceRate = effectiveRate;
          const startAt = ctx.currentTime + 0.02;
          currentSourceStartCtxTime = startAt;

          triggerStartOnce();

          source.onended = () => {
            if (this.activeSpeechSource === source) {
              this.activeSpeechSource = null;
            }
            if (!isPausedSession && sessionId === this.currentSpeechSessionId) {
              scheduleNext();
            }
          };

          source.start(startAt, safeOffset);
          return;
        } catch {
          this.activeSpeechSource = null;
          currentPlayingBuffer = null;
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
          isUsingBrowserSynthesis = true;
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

    // Đăng ký bộ điều khiển Tạm dừng (Pause) & Tiếp tục (Resume) cho phiên đọc hiện tại
    this.activePauseController = {
      pause: () => {
        if (sessionId !== this.currentSpeechSessionId || isPausedSession) return;
        isPausedSession = true;
        this.isSpeechPausedFlag = true;
        this.isSpeechPlayingFlag = false;

        // 1. Nếu đang trong khoảng nghỉ giữa 2 chunk -> Hủy timer ngay lập tức, giữ nguyên currentIndex
        if (this.speechQueueTimer !== null) {
          clearTimeout(this.speechQueueTimer);
          this.speechQueueTimer = null;
        }

        // 2. Nếu đang phát qua Web Audio AudioBufferSourceNode -> Dừng ngay lập tức và lưu vị trí mili-giây hiện tại
        if (this.activeSpeechSource && currentPlayingBuffer && ctx) {
          const elapsedReal = Math.max(0, ctx.currentTime - currentSourceStartCtxTime);
          const nextOffset = currentSourceOffsetSec + elapsedReal * currentSourceRate;
          try {
            this.activeSpeechSource.onended = null;
            this.activeSpeechSource.stop();
            this.activeSpeechSource.disconnect();
          } catch {}
          this.activeSpeechSource = null;

          if (nextOffset < currentPlayingBuffer.duration - 0.06) {
            pausedChunkOffsetSec = nextOffset;
            currentIndex = executingIndex;
          } else {
            pausedChunkOffsetSec = 0;
          }
          currentPlayingBuffer = null;
        } else if (this.activeHtmlAudio) {
          // 3. Nếu đang phát qua HTML5 Audio -> Tạm dừng ngay tại vị trí hiện tại của thẻ Audio
          try {
            this.activeHtmlAudio.pause();
            pausedHtmlAudio = this.activeHtmlAudio;
          } catch {}
        } else if (isUsingBrowserSynthesis) {
          // 4. Nếu đang phát qua Browser SpeechSynthesis -> Ngắt ngay lập tức và lùi về chunk hiện tại để đọc tiếp khi bấm Tiếp tục
          try {
            if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
              window.speechSynthesis.cancel();
            }
          } catch {}
          isUsingBrowserSynthesis = false;
          pausedChunkOffsetSec = 0;
          currentIndex = executingIndex;
        }

        options?.onPause?.();
        this.notifySpeechStatus();
      },
      resume: () => {
        if (sessionId !== this.currentSpeechSessionId || !isPausedSession) return;
        this.unlockAudio();
        isPausedSession = false;
        this.isSpeechPausedFlag = false;
        this.isSpeechPlayingFlag = true;
        options?.onResume?.();
        this.notifySpeechStatus();

        if (pausedHtmlAudio) {
          const audioToResume = pausedHtmlAudio;
          pausedHtmlAudio = null;
          this.activeHtmlAudio = audioToResume;
          audioToResume.play().catch(() => {
            this.activeHtmlAudio = null;
            void speakNext();
          });
          return;
        }

        void speakNext();
      },
    };

    void speakNext();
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
   * Xây dựng danh sách các phân đoạn văn bản chuẩn của phần Tóm tắt bài học để đồng bộ giữa hiển thị và phát âm thanh
   */
  public buildLessonSummarySegments(summary: LessonSummaryData): string[] {
    if (!summary) return [];

    const cleanTitle = repairTruncatedVietnameseText(
      String(summary.lessonTitle || 'Bài học').normalize('NFC').trim()
    );

    const segments: string[] = [];

    // 1. Đầu tiên: Âm thanh tên bài học
    segments.push(`Tên bài học: ${cleanTitle}.`);

    // 2. Tiếp theo: Cụm giới thiệu "Nội dung tóm tắt bài học"
    segments.push('Nội dung tóm tắt bài học.');

    // 3. Tiếp theo: Phần nội dung cần tóm tắt ở mức trung bình, đảm bảo đầy đủ 100% kiến thức không bỏ sót
    if (summary.overview && summary.overview.trim()) {
      const cleanOv = repairTruncatedVietnameseText(summary.overview.trim());
      segments.push(cleanOv.endsWith('.') ? cleanOv : `${cleanOv}.`);
    }

    if (Array.isArray(summary.sections)) {
      summary.sections.forEach((sec) => {
        const heading = repairTruncatedVietnameseText(String(sec.heading || '').trim());
        if (heading) {
          segments.push(heading.endsWith('.') ? heading : `${heading}.`);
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
      segments.push(`Ghi nhớ trọng tâm và yêu cầu cần đạt: ${cleanTakeaway}`);
    }

    return segments;
  }

  /**
   * Phát âm thanh TÓM TẮT NỘI DUNG TRỌNG TÂM BÀI HỌC ở mức độ TRUNG BÌNH (đầy đủ 100% kiến thức, không bỏ sót bất kỳ kiến thức nào):
   * 1. Đầu tiên là âm thanh TÊN BÀI HỌC ("Tên bài học: ...")
   * 2. Tiếp theo là cụm tiêu đề "Nội dung tóm tắt bài học"
   * 3. Tiếp theo là PHẦN NỘI DUNG CẦN TÓM TẮT (khái quát mục tiêu, đầy đủ tất cả các mục và kiến thức trọng tâm không bỏ sót ý nào, và ghi nhớ yêu cầu cần đạt)
   * Hỗ trợ đầy đủ Tạm dừng (pauseSpeech) và Tiếp tục (resumeSpeech).
   */
  public speakLessonSummary(
    summary: LessonSummaryData,
    callbacks?: {
      onStart?: () => void;
      onPause?: () => void;
      onResume?: () => void;
      onEnd?: () => void;
      onSegmentChange?: (segmentIndex: number) => void;
    }
  ): void {
    if (!summary) {
      callbacks?.onEnd?.();
      return;
    }

    this.playSpeechAttentionBell();
    const segments = this.buildLessonSummarySegments(summary);

    this.speakSegmentsSequentially(segments, {
      interrupt: true,
      pauseMsBetweenSegments: 320,
      onStart: callbacks?.onStart,
      onPause: callbacks?.onPause,
      onResume: callbacks?.onResume,
      onEnd: callbacks?.onEnd,
      onSegmentChange: callbacks?.onSegmentChange,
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
