import {
  SystemSound,
  VoiceAction,
  VoiceDialect,
  VoiceKind,
  VoiceLine,
} from '../net/enums';
import { VOICE_LIBRARY_CLIPS, voiceLibraryUrl } from '../audio/voiceLibrary';
import type { VoiceClip } from '../audio/voiceManifest';
import { debugLog } from '../debug/debugLog';
import './voiceLibraryDemo.css';

const clips = VOICE_LIBRARY_CLIPS;

const DIALECT_META: Record<VoiceDialect, { label: string; color: string }> = {
  [VoiceDialect.Mandarin]: { label: '普通话', color: '#7fb8ff' },
  [VoiceDialect.Sichuan]: { label: '四川话', color: '#ff8f62' },
  [VoiceDialect.Cantonese]: { label: '广东话', color: '#f2c14e' },
  [VoiceDialect.Wuhan]: { label: '武汉话', color: '#63d6a3' },
  [VoiceDialect.Changsha]: { label: '长沙话', color: '#bf8cff' },
  [VoiceDialect.Sfx]: { label: '通用音效', color: '#93a4b5' },
};
const DIALECT_ORDER: readonly VoiceDialect[] = [
  VoiceDialect.Mandarin,
  VoiceDialect.Sichuan,
  VoiceDialect.Cantonese,
  VoiceDialect.Wuhan,
  VoiceDialect.Changsha,
  VoiceDialect.Sfx,
];

const KIND_LABELS: Record<VoiceKind, string> = {
  [VoiceKind.MaleCall]: '男声叫牌',
  [VoiceKind.FemaleCall]: '女声叫牌',
  [VoiceKind.MaleLine]: '男声台词',
  [VoiceKind.FemaleLine]: '女声台词',
  [VoiceKind.System]: '系统音',
  [VoiceKind.Sfx]: '音效',
  [VoiceKind.Other]: '其他',
  [VoiceKind.Untyped]: '未分类',
};
const KIND_ORDER: readonly VoiceKind[] = [
  VoiceKind.MaleCall,
  VoiceKind.FemaleCall,
  VoiceKind.MaleLine,
  VoiceKind.FemaleLine,
  VoiceKind.Other,
  VoiceKind.Sfx,
  VoiceKind.System,
  VoiceKind.Untyped,
];

const ACTION_LABELS: Record<VoiceAction, string> = {
  [VoiceAction.Chow]: '吃',
  [VoiceAction.Pung]: '碰',
  [VoiceAction.Kong]: '杠',
  [VoiceAction.Win]: '胡',
  [VoiceAction.SelfDraw]: '自摸',
  [VoiceAction.Ting]: '听牌',
  [VoiceAction.ReplaceFlower]: '补花',
  [VoiceAction.DrawHand]: '摸/发牌',
};

const LINE_LABELS: Record<VoiceLine, string> = {
  [VoiceLine.DeclareTing]: '听牌宣言',
  [VoiceLine.Hurry]: '催人快打',
  [VoiceLine.Rematch]: '再来一局',
  [VoiceLine.Leave]: '告别/离开',
  [VoiceLine.Greet]: '打招呼',
  [VoiceLine.Praise]: '夸赞',
  [VoiceLine.Disconnect]: '断线吐槽',
  [VoiceLine.Chat]: '闲聊',
};

const SOUND_LABELS: Record<SystemSound, string> = {
  [SystemSound.Shuffle]: '洗牌',
  [SystemSound.Dice]: '骰子',
  [SystemSound.RoundStart]: '对局开始',
  [SystemSound.Ranking]: '排行榜',
  [SystemSound.Achievement]: '成就',
  [SystemSound.Penalty]: '扣分/损失',
  [SystemSound.Trade]: '交易',
  [SystemSound.Tray]: '托盘',
  [SystemSound.UiButton]: '界面按钮',
  [SystemSound.UiSelect]: '选择',
  [SystemSound.UiSort]: '排序',
  [SystemSound.Timer]: '计时',
  [SystemSound.UiClick]: '界面点击',
  [SystemSound.GameOver]: '游戏结束',
  [SystemSound.Score]: '分数滚动',
  [SystemSound.Badge]: '徽章',
  [SystemSound.Rank]: '排名',
  [SystemSound.Unknown]: '未指定',
};

const FACE_LABELS: Record<string, string> = (() => {
  const map: Record<string, string> = {
    P: '白板',
    N: '北风',
    E: '东风',
    F: '发财',
    C: '红中',
    S: '南风',
    W: '西风',
  };
  const nums = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const suits: Record<string, string> = { m: '万', p: '筒', s: '条' };
  for (let n = 1; n <= 9; n += 1) {
    for (const [suit, label] of Object.entries(suits)) {
      map[`${n}${suit}`] = `${nums[n - 1]}${label}`;
    }
  }
  return map;
})();

interface DemoState {
  dialect: VoiceDialect | '';
  kind: VoiceKind | '';
  action: VoiceAction | '';
  line: VoiceLine | '';
  sound: SystemSound | '';
  keyword: string;
}

const state: DemoState = {
  dialect: '',
  kind: '',
  action: '',
  line: '',
  sound: '',
  keyword: '',
};

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`DEMO 缺少 DOM 节点: #${id}`);
  return node as T;
}

const el = {
  subtitle: byId<HTMLParagraphElement>('heroSubtitle'),
  heroStats: byId<HTMLDivElement>('heroStats'),
  search: byId<HTMLInputElement>('searchInput'),
  summary: byId<HTMLDivElement>('resultSummary'),
  tabs: byId<HTMLDivElement>('dialectTabs'),
  kind: byId<HTMLSelectElement>('kindFilter'),
  action: byId<HTMLSelectElement>('actionFilter'),
  line: byId<HTMLSelectElement>('lineFilter'),
  sound: byId<HTMLSelectElement>('soundFilter'),
  reset: byId<HTMLButtonElement>('resetBtn'),
  grid: byId<HTMLDivElement>('cardGrid'),
  empty: byId<HTMLDivElement>('emptyState'),
  emptyReset: byId<HTMLButtonElement>('emptyResetBtn'),
  player: byId<HTMLElement>('player'),
  audio: byId<HTMLAudioElement>('audio'),
  playBtn: byId<HTMLButtonElement>('playBtn'),
  prevBtn: byId<HTMLButtonElement>('prevBtn'),
  nextBtn: byId<HTMLButtonElement>('nextBtn'),
  nowLabel: byId<HTMLSpanElement>('nowLabel'),
  nowFile: byId<HTMLSpanElement>('nowFile'),
  nowBadges: byId<HTMLDivElement>('nowBadges'),
  progress: byId<HTMLInputElement>('progress'),
  currentTime: byId<HTMLSpanElement>('currentTime'),
  durationTime: byId<HTMLSpanElement>('durationTime'),
};

let filtered: readonly VoiceClip[] = [];
let currentItem: VoiceClip | null = null;
let isPlaying = false;

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (ch) => {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return map[ch] ?? ch;
  });

const formatTime = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const formatMs = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
};

const dialectColor = (dialect: VoiceDialect): string =>
  DIALECT_META[dialect]?.color ?? '#93a4b5';
const dialectLabel = (dialect: VoiceDialect): string =>
  DIALECT_META[dialect]?.label ?? dialect;
const dialectOf = (clip: VoiceClip): VoiceDialect => clip.dialect ?? VoiceDialect.Mandarin;
const kindLabel = (kind: VoiceKind): string => KIND_LABELS[kind] ?? kind;
const actionLabel = (action: VoiceAction): string => ACTION_LABELS[action] ?? action;
const lineLabel = (line: VoiceLine): string => LINE_LABELS[line] ?? line;
const soundLabel = (sound: SystemSound): string => SOUND_LABELS[sound] ?? sound;
const faceLabel = (face: string): string => FACE_LABELS[face] ?? face;

function countValues(pick: (clip: VoiceClip) => string | undefined): Map<string, number> {
  const map = new Map<string, number>();
  for (const clip of clips) {
    const value = pick(clip);
    if (value !== undefined) map.set(value, (map.get(value) ?? 0) + 1);
  }
  return map;
}

const dialectCounts = countValues((clip) => clip.dialect);
const kindCounts = countValues((clip) => clip.kind);
const actionCounts = countValues((clip) => clip.action);
const lineCounts = countValues((clip) => clip.line);
const soundCounts = countValues((clip) => clip.sound);

function badgesHtml(clip: VoiceClip): string {
  const dialect = dialectOf(clip);
  const parts = [
    `<span class="badge dialect" style="--c:${dialectColor(dialect)}">${escapeHtml(dialectLabel(dialect))}</span>`,
    `<span class="badge kind">${escapeHtml(kindLabel(clip.kind))}</span>`,
  ];
  if (clip.face) {
    parts.push(`<span class="badge">牌面 ${escapeHtml(faceLabel(clip.face))}</span>`);
  }
  if (clip.action) {
    parts.push(`<span class="badge">动作 ${escapeHtml(actionLabel(clip.action))}</span>`);
  }
  if (clip.line) {
    parts.push(`<span class="badge">台词 ${escapeHtml(lineLabel(clip.line))}</span>`);
  }
  if (clip.sound && clip.sound !== SystemSound.Unknown) {
    parts.push(`<span class="badge">音效 ${escapeHtml(soundLabel(clip.sound))}</span>`);
  }
  if (clip.durationMs > 0) {
    parts.push(`<span class="badge duration">${escapeHtml(formatMs(clip.durationMs))}</span>`);
  }
  return parts.join('');
}

function cardHtml(clip: VoiceClip): string {
  return `
    <article class="card" data-id="${escapeHtml(clip.id)}" tabindex="0" role="button" aria-label="播放 ${escapeHtml(clip.note ?? clip.file)}">
      <div class="card-top">
        <span class="card-play" aria-hidden="true">
          <svg class="icon-play" viewBox="0 0 24 24"><path d="M8.5 5.5v13l10-6.5z" fill="currentColor"/></svg>
          <svg class="icon-pause" viewBox="0 0 24 24"><rect x="7" y="5.5" width="3.4" height="13" rx="1" fill="currentColor"/><rect x="13.6" y="5.5" width="3.4" height="13" rx="1" fill="currentColor"/></svg>
        </span>
        <div class="card-title">
          <div class="card-label"><span>${escapeHtml(clip.note ?? '—')}</span></div>
          <div class="card-file">${escapeHtml(clip.file)}</div>
        </div>
        <span class="card-code">${escapeHtml(clip.id)}</span>
      </div>
      <div class="card-meta">${badgesHtml(clip)}</div>
    </article>
  `;
}

function renderHero(): void {
  const totalMs = clips.reduce((sum, clip) => sum + (clip.durationMs || 0), 0);
  el.subtitle.textContent = `共 ${clips.length} 条音频 · 来自 src/audio/voiceLibrary.ts · 音频位于 public/audio/voice-library`;
  const stats: ReadonlyArray<readonly [string | number, string]> = [
    [clips.length, '音频'],
    [DIALECT_ORDER.filter((name) => dialectCounts.has(name)).length, '语种 / 音效'],
    [KIND_ORDER.filter((name) => kindCounts.has(name)).length, '声音类型'],
    [formatTime(totalMs / 1000), '总时长'],
  ];
  el.heroStats.innerHTML = stats
    .map(([value, label]) => `<div class="stat"><strong>${escapeHtml(String(value))}</strong>${escapeHtml(label)}</div>`)
    .join('');
}

function renderTabs(): void {
  const dialects: ReadonlyArray<VoiceDialect | ''> = [
    '',
    ...DIALECT_ORDER.filter((name) => dialectCounts.has(name)),
  ];
  el.tabs.innerHTML = dialects
    .map((name) => {
      const count = name === '' ? clips.length : dialectCounts.get(name) ?? 0;
      const label = name === '' ? '全部' : dialectLabel(name);
      const color = name === '' ? '#63d6a3' : dialectColor(name);
      const active = state.dialect === name ? ' active' : '';
      return `
        <button class="dialect-tab${active}" type="button" role="tab" aria-selected="${state.dialect === name}" data-dialect="${name}" style="--c:${color}">
          <span class="dot"></span>${escapeHtml(label)}<span class="count">${count}</span>
        </button>
      `;
    })
    .join('');
}

function updateTabsActive(): void {
  el.tabs.querySelectorAll<HTMLButtonElement>('.dialect-tab').forEach((tab) => {
    const active = (tab.dataset.dialect ?? '') === state.dialect;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  });
}

function fillSelect(
  select: HTMLSelectElement,
  options: ReadonlyArray<readonly [string, string, number]>,
  allLabel: string,
): void {
  select.innerHTML = [
    `<option value="">${escapeHtml(allLabel)}</option>`,
    ...options.map(
      ([value, label, count]) =>
        `<option value="${escapeHtml(value)}">${escapeHtml(label)} (${count})</option>`,
    ),
  ].join('');
}

function renderSelects(): void {
  fillSelect(
    el.kind,
    KIND_ORDER.filter((name) => kindCounts.has(name)).map((name) => [
      name,
      kindLabel(name),
      kindCounts.get(name) ?? 0,
    ]),
    '全部类型',
  );
  fillSelect(
    el.action,
    Array.from(actionCounts.keys())
      .sort((a, b) => actionLabel(a as VoiceAction).localeCompare(actionLabel(b as VoiceAction), 'zh-Hans-CN'))
      .map((name) => [name, actionLabel(name as VoiceAction), actionCounts.get(name) ?? 0]),
    '全部动作',
  );
  fillSelect(
    el.line,
    Array.from(lineCounts.keys())
      .sort((a, b) => lineLabel(a as VoiceLine).localeCompare(lineLabel(b as VoiceLine), 'zh-Hans-CN'))
      .map((name) => [name, lineLabel(name as VoiceLine), lineCounts.get(name) ?? 0]),
    '全部台词',
  );
  fillSelect(
    el.sound,
    Array.from(soundCounts.keys())
      .sort((a, b) => soundLabel(a as SystemSound).localeCompare(soundLabel(b as SystemSound), 'zh-Hans-CN'))
      .map((name) => [name, soundLabel(name as SystemSound), soundCounts.get(name) ?? 0]),
    '全部系统音',
  );
}

function applyFilters(): void {
  const keyword = state.keyword.trim().toLowerCase();
  filtered = clips.filter((clip) => {
    if (state.dialect !== '' && clip.dialect !== state.dialect) return false;
    if (state.kind !== '' && clip.kind !== state.kind) return false;
    if (state.action !== '' && clip.action !== state.action) return false;
    if (state.line !== '' && clip.line !== state.line) return false;
    if (state.sound !== '' && clip.sound !== state.sound) return false;
    if (keyword) {
      const haystack = [
        clip.id,
        clip.file,
        clip.note ?? '',
        clip.dialect,
        dialectLabel(dialectOf(clip)),
        clip.kind,
        kindLabel(clip.kind),
        clip.action ? actionLabel(clip.action) : '',
        clip.line ? lineLabel(clip.line) : '',
        clip.sound ? soundLabel(clip.sound) : '',
        clip.face ? faceLabel(clip.face) : '',
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });
  renderGrid();
}

function highlightCards(): void {
  el.grid.querySelectorAll<HTMLElement>('.card').forEach((card) => {
    const isCurrent = Boolean(currentItem && card.dataset.id === currentItem.id);
    card.classList.toggle('current', isCurrent);
    card.classList.toggle('playing', isCurrent && isPlaying);
  });
}

function renderGrid(): void {
  el.grid.innerHTML = filtered.map(cardHtml).join('');
  el.empty.hidden = filtered.length > 0;

  if (filtered.length === clips.length) {
    el.summary.innerHTML = `共 <strong>${clips.length}</strong> 条音频`;
  } else {
    el.summary.innerHTML = `筛选出 <strong>${filtered.length}</strong> 条 / 共 ${clips.length} 条`;
  }

  highlightCards();
}

function showPlayError(message: string): void {
  el.nowFile.textContent = message;
  el.nowFile.classList.add('error');
}

function updateNowPlaying(): void {
  if (!currentItem) {
    el.nowLabel.textContent = '选择一条音频试听';
    el.nowFile.textContent = '';
    el.nowFile.classList.remove('error');
    el.nowBadges.innerHTML = '';
    el.currentTime.textContent = '0:00';
    el.durationTime.textContent = '0:00';
    el.progress.value = '0';
    el.progress.style.setProperty('--progress', '0%');
    el.progress.disabled = true;
    return;
  }
  el.nowLabel.textContent = currentItem.note ?? currentItem.file;
  el.nowFile.textContent = currentItem.file;
  el.nowFile.classList.remove('error');
  el.nowBadges.innerHTML = badgesHtml(currentItem);
  el.progress.disabled = false;
}

function updatePlayerState(): void {
  el.player.classList.toggle('is-playing', isPlaying);
  el.playBtn.setAttribute('aria-label', isPlaying ? '暂停' : '播放');
  highlightCards();
}

function handlePlayError(item: VoiceClip, error: unknown): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  if (error instanceof DOMException && error.name === 'AbortError') return;
  debugLog('VoiceLibraryDemo.play.error', { file: item.file, message });
  if (currentItem && currentItem.id === item.id) {
    showPlayError('播放失败，请确认音频文件路径');
  }
}

function playItem(item: VoiceClip | undefined): void {
  if (!item) return;
  if (currentItem && currentItem.id === item.id) {
    if (el.audio.paused) {
      el.audio.play().catch((error: unknown) => handlePlayError(item, error));
    } else {
      el.audio.pause();
    }
    return;
  }

  currentItem = item;
  updateNowPlaying();
  el.audio.src = voiceLibraryUrl(item);
  el.progress.value = '0';
  el.progress.style.setProperty('--progress', '0%');
  el.currentTime.textContent = '0:00';
  el.durationTime.textContent = '0:00';
  el.audio.play().catch((error: unknown) => handlePlayError(item, error));
}

function stepItem(direction: number): void {
  if (!filtered.length) return;
  let index = currentItem ? filtered.findIndex((item) => item.id === currentItem?.id) : -1;
  if (index === -1) index = direction > 0 ? -1 : 0;
  const nextIndex = (index + direction + filtered.length) % filtered.length;
  playItem(filtered[nextIndex]);
}

function resetFilters(): void {
  state.dialect = '';
  state.kind = '';
  state.action = '';
  state.line = '';
  state.sound = '';
  state.keyword = '';
  el.search.value = '';
  el.kind.value = '';
  el.action.value = '';
  el.line.value = '';
  el.sound.value = '';
  updateTabsActive();
  applyFilters();
}

el.tabs.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const tab = target.closest<HTMLElement>('.dialect-tab');
  if (!tab) return;
  state.dialect = (tab.dataset.dialect ?? '') as VoiceDialect | '';
  updateTabsActive();
  applyFilters();
});

el.search.addEventListener('input', () => {
  state.keyword = el.search.value;
  applyFilters();
});

el.kind.addEventListener('change', () => {
  state.kind = el.kind.value as VoiceKind | '';
  applyFilters();
});

el.action.addEventListener('change', () => {
  state.action = el.action.value as VoiceAction | '';
  applyFilters();
});

el.line.addEventListener('change', () => {
  state.line = el.line.value as VoiceLine | '';
  applyFilters();
});

el.sound.addEventListener('change', () => {
  state.sound = el.sound.value as SystemSound | '';
  applyFilters();
});

el.reset.addEventListener('click', resetFilters);
el.emptyReset.addEventListener('click', resetFilters);

el.grid.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const card = target.closest<HTMLElement>('.card');
  if (!card) return;
  playItem(filtered.find((item) => item.id === card.dataset.id));
});

el.grid.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  const card = target.closest<HTMLElement>('.card');
  if (!card) return;
  event.preventDefault();
  playItem(filtered.find((item) => item.id === card.dataset.id));
});

el.playBtn.addEventListener('click', () => {
  if (!currentItem) {
    if (filtered.length) playItem(filtered[0]);
    return;
  }
  playItem(currentItem);
});

el.prevBtn.addEventListener('click', () => stepItem(-1));
el.nextBtn.addEventListener('click', () => stepItem(1));

el.progress.addEventListener('input', () => {
  if (!currentItem || !Number.isFinite(el.audio.duration)) return;
  const value = Number(el.progress.value);
  el.audio.currentTime = (value / 100) * el.audio.duration;
  el.progress.style.setProperty('--progress', `${value}%`);
});

el.audio.addEventListener('play', () => {
  isPlaying = true;
  updatePlayerState();
});

el.audio.addEventListener('pause', () => {
  isPlaying = false;
  updatePlayerState();
});

el.audio.addEventListener('loadedmetadata', () => {
  el.durationTime.textContent = formatTime(el.audio.duration);
});

el.audio.addEventListener('timeupdate', () => {
  const duration = el.audio.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  const percent = Math.min(100, (el.audio.currentTime / duration) * 100);
  el.progress.value = String(percent);
  el.progress.style.setProperty('--progress', `${percent}%`);
  el.currentTime.textContent = formatTime(el.audio.currentTime);
});

el.audio.addEventListener('ended', () => {
  const index = currentItem ? filtered.findIndex((item) => item.id === currentItem?.id) : -1;
  if (index >= 0 && index < filtered.length - 1) {
    playItem(filtered[index + 1]);
  } else {
    isPlaying = false;
    updatePlayerState();
  }
});

el.audio.addEventListener('error', () => {
  if (!currentItem) return;
  debugLog('VoiceLibraryDemo.audio.error', { file: currentItem.file, src: el.audio.src });
  showPlayError('音频加载失败，请确认文件存在');
});

debugLog('VoiceLibraryDemo.init', { total: clips.length });

renderHero();
renderTabs();
renderSelects();
updateNowPlaying();
applyFilters();
