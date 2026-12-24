import React, { useState, useEffect, useRef, useMemo, useLayoutEffect } from 'react';
import Lab from './Lab';
import {
  Play, Pause, Mic, SkipForward, SkipBack, Volume2, Volume1, VolumeX, Home, Search, Library, Plus, Loader2,
  ArrowRight, ListMusic, ImageDown, Shuffle, Repeat, Repeat1, X, Trash2, GripVertical, RefreshCw, Upload,
  Pencil, Sparkles, Download, Clock, Check, Music, Folder, FolderPlus, Users, ChevronLeft, ChevronDown, Settings, ThumbsDown, Heart, MoreVertical,
  FolderOpen, ExternalLink, Share2, ScanLine,
  Moon, Radio, Copy,
} from 'lucide-react';

/* ------------------------------- טיפוסים ------------------------------- */
interface Artist { id: number; name: string; image_path: string | null; image_source?: string | null; mbid?: string | null; track_count?: number; }
interface Track { id: number; title: string; artist_id: number; artist_name?: string; album: string; file_path: string; duration: number; replay_gain?: number | null; }
interface QItem { uid: number; track: Track; }
interface DupGroup { artists: { id: number; name: string; track_count: number }[]; kind?: 'similar' | 'translit' | 'duet'; alts?: { id: number; name: string; track_count: number }[] }
interface Playlist { id: number; name: string; artist_ids: number[]; track_count: number; }
interface FolderEntry { name: string; path: string; track_count: number; }
interface FolderListing { path: string | null; root: string | null; sep: string; folders: FolderEntry[]; tracks: Track[]; total_tracks: number; }
type View = 'home' | 'search' | 'artist' | 'mix' | 'improve' | 'playlist' | 'lab' | 'settings';
type RepeatMode = 'off' | 'all' | 'one';

declare global {
  interface Window {
    electronAPI: {
      selectFolder: () => Promise<string | null>;
      scanFolder: (path: string, deleteNomedia?: boolean) => Promise<{ added: number; total: number; inFolder?: number; index?: any; debug?: any }>;
      refreshLibrary: () => Promise<{ added: number; relinked: number; changed: number; removed: number; offline: number; removalSkipped: boolean }>;
      onScanProgress: (cb: (d: { current: number; total: number; currentFile: string }) => void) => void;
      fetchMissingCovers: (force?: boolean) => Promise<{ total: number; found: number }>;
      setCoversPaused: (paused: boolean) => Promise<void>;
      onCoverProgress: (cb: (d: { current: number; total: number; artist: string }) => void) => void;
      fetchArtistImage: (id: number) => Promise<Artist | null>;
      setArtistImage: (id: number) => Promise<Artist | null>;
      getArtists: () => Promise<Artist[]>;
      getArtistTracks: (id: number) => Promise<Track[]>;
      getTracksByArtists: (ids: number[]) => Promise<Track[]>;
      getAllTracks: () => Promise<Track[]>;
      search: (q: string) => Promise<{ artists: Artist[]; tracks: Track[] }>;
      getRadioTracks: (artistIds: number[], excludeIds: number[], limit?: number, opts?: { analyzedOnly?: boolean; lastArtistId?: number | null }) => Promise<Track[]>;
      findDuplicateArtists: (mode?: 'normal' | 'separated') => Promise<DupGroup[]>;
      markArtistsDifferent: (pairs: [number, number][]) => Promise<boolean>;
      mergeArtists: (targetId: number, sourceIds: number[], newName?: string) => Promise<boolean>;
      renameArtist: (id: number, name: string) => Promise<boolean>;
      exportM3U: (trackIds: number[], name: string) => Promise<string | null>;
      getPlaylists: () => Promise<Playlist[]>;
      createPlaylist: (name: string, artistIds: number[]) => Promise<number>;
      updatePlaylist: (id: number, patch: { name?: string; artistIds?: number[] }) => Promise<boolean>;
      deletePlaylist: (id: number) => Promise<boolean>;
      getPlaylistTracks: (id: number) => Promise<Track[]>;
      browseFolder: (dir: string | null) => Promise<FolderListing>;
      searchLibrary: (q: string) => Promise<{ folders: { path: string; name: string; parent: string; track_count: number }[]; tracks: Track[] }>;
      getFolderTracks: (dir: string, recursive: boolean) => Promise<Track[]>;
      removeRoot: (rootPath: string) => Promise<boolean>;
      moveTrack: (trackId: number, artistId: number | null, newName?: string) => Promise<{ artistId: number } | null>;
    };
  }
}

const api = window.electronAPI;

/* -------------------------------- עזרים -------------------------------- */
const K: any = (window as any).__kauto; // קיים רק באפליקציית האנדרואיד
const isAndroid = !!K?.isAndroid;
/** למה התור החכם לא מצא המשך לפי הדמיון (מוצג כשהוא נופל לשירים מגוונים) */
const RADIO_WHY: Record<string, string> = { noSeed: 'אף אחד מהשירים האחרונים בתור עוד לא נותח', noMatch: 'אין שירים מנותחים דומים מספיק לשירים האחרונים', noIndex: 'אין ניתוח מיובא בטלפון' };
const mediaUrl = (p: string) => (isAndroid ? K.mediaUrl(p) : `media://file/${encodeURIComponent(p.replace(/\\/g, '/'))}`);

const formatTime = (s: number) => {
  if (!s || !isFinite(s)) return '0:00';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec < 10 ? '0' : ''}${sec}`;
};

const shuffleArr = <T,>(arr: T[]): T[] => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

let uidCounter = 1;
const mk = (t: Track): QItem => ({ uid: uidCounter++, track: t });

const greeting = () => {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return 'בוקר טוב';
  if (h >= 12 && h < 18) return 'צהריים טובים';
  if (h >= 18 && h < 22) return 'ערב טוב';
  return 'לילה טוב';
};

/** מצב הניתוח של שיר, במילים (לתפריט השיר) */
function analysisLabel(a?: { status: string; where?: string; mix?: boolean; tags?: string[] } | null) {
  if (!a) return <span className="text-[#7f7f7f]">בודק ניתוח…</span>;
  const where = a.where === 'phone' ? 'בטלפון' : a.where === 'pc' && isAndroid ? 'במחשב' : '';
  const base: Record<string, [string, string]> = {
    done: [`✓ נותח${where ? ' ' + where : ''}`, 'text-[#1ed760]'], long: ['לא נותח: ארוך מהסף (סט או מיקס)', 'text-[#b3b3b3]'], short: ['לא נותח: קצר מדי', 'text-[#b3b3b3]'],
    error: ['לא נותח: שגיאה בקריאת הקובץ', 'text-[#f3727f]'], old: ['נותח בגרסה קודמת, צריך ניתוח מחדש', 'text-[#ffa42b]'], none: ['עוד לא נותח', 'text-[#b3b3b3]'],
  };
  const [txt, cls] = base[a.status] ?? base.none;
  return (
    <span className={cls}>{txt}{a.mix ? <span className="text-[#b3b3b3]"> · לא נכנס לתור החכם (מחרוזת/מיקס)</span> : null}
      {a.tags?.length ? <span className="block text-[#b3b3b3]">{a.tags.join(' · ')}</span> : null}
    </span>
  );
}

const loadSetting = <T,>(key: string, def: T): T => {
  try { const v = localStorage.getItem(key); return v === null ? def : (JSON.parse(v) as T); } catch { return def; }
};
const saveSetting = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* ignore */ } };

/* ------------------------------- רכיבים ------------------------------- */
// הצגת תמונות אמנים (הגדרה). משתנה ברמת המודול כדי שכל רכיבי התמונה יקראו אותו; App מרנדר מחדש כשהוא משתנה
let SHOW_IMG = loadSetting('showArtistImages', true);
const imgOf = (a?: Artist | null) => (SHOW_IMG && a?.image_path ? a.image_path : null);
// בלי תמונה: האות הראשונה על רקע בצבע קבוע לפי השם (במקום ריבוע אפור זהה לכולם)
const hueOf = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 360; };
function ArtistImg({ artist, className = '', src }: { artist?: Artist | null; className?: string; src?: string | null }) {
  const p = src || imgOf(artist);
  if (p) return <img src={mediaUrl(p)} alt="" draggable={false} loading="lazy" decoding="async" className={`object-cover ${className}`} />;
  const name = (artist?.name || '').trim();
  if (!name) return (
    <div className={`bg-[#282828] flex items-center justify-center text-[#7f7f7f] ${className}`}>
      <Music className="w-1/2 h-1/2" />
    </div>
  );
  const h = hueOf(name);
  return (
    <div className={`flex items-center justify-center font-black select-none [container-type:size] ${className}`} style={{ background: `linear-gradient(135deg, hsl(${h} 32% 30%), hsl(${(h + 40) % 360} 28% 18%))`, color: `hsl(${h} 45% 80%)` }}>
      <span style={{ fontSize: '42cqmin' }}>{[...name][0]}</span>
    </div>
  );
}

/* ------------- רשימות וירטואליות: מציירים רק מה שנראה, ופס הגלילה מייצג את הגודל האמיתי ------------- */
// scrollRef = אלמנט הגלילה (main), host = הקונטיינר של הרשימה. מחשבים אילו שורות נראות כרגע (+ שוליים).
function useVirtualRange(scrollRef: React.RefObject<HTMLElement | null>, host: React.RefObject<HTMLElement | null>, rowH: number, rowCount: number, overscan = 6) {
  const [range, setRange] = useState({ a: 0, b: Math.min(rowCount, 24) });
  const raf = useRef(0);
  const compute = React.useCallback(() => {
    const sc = scrollRef.current, h = host.current;
    if (!sc || !h || rowH <= 0) return;
    const top = h.getBoundingClientRect().top - sc.getBoundingClientRect().top; // שלילי כשהרשימה גוללה מעלה
    const a = Math.max(0, Math.floor(-top / rowH) - overscan);
    const b = Math.min(rowCount, Math.ceil((sc.clientHeight - top) / rowH) + overscan);
    setRange((r) => (r.a === a && r.b === b ? r : { a, b }));
  }, [scrollRef, host, rowH, rowCount, overscan]);
  useLayoutEffect(() => { compute(); }, [compute]);
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc) return;
    const on = () => { cancelAnimationFrame(raf.current); raf.current = requestAnimationFrame(compute); };
    sc.addEventListener('scroll', on, { passive: true });
    window.addEventListener('resize', on);
    return () => { sc.removeEventListener('scroll', on); window.removeEventListener('resize', on); cancelAnimationFrame(raf.current); };
  }, [compute, scrollRef]);
  return range;
}

// שורות בגובה קבוע (שירים): רק ~20 שורות ב-DOM גם ברשימה של אלפים
function VirtualRows<T>({ items, rowH, scrollRef, keyOf, render }: {
  items: T[]; rowH: number; scrollRef: React.RefObject<HTMLElement | null>; keyOf: (it: T) => React.Key; render: (it: T, i: number) => React.ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const { a, b } = useVirtualRange(scrollRef, host, rowH, items.length);
  return (
    <div ref={host} style={{ position: 'relative', height: items.length * rowH }}>
      {items.slice(a, b).map((it, k) => (
        <div key={keyOf(it)} style={{ position: 'absolute', top: (a + k) * rowH, left: 0, right: 0, height: rowH }}>{render(it, a + k)}</div>
      ))}
    </div>
  );
}

// רשת כרטיסים (אמנים): מספר העמודות והגובה מחושבים מהרוחב, כך שגובה הגלילה נכון מההתחלה
function VirtualGrid<T>({ items, scrollRef, keyOf, render, minCol = 170, gap = 16, extra = 64 }: {
  items: T[]; scrollRef: React.RefObject<HTMLElement | null>; keyOf: (it: T) => React.Key; render: (it: T) => React.ReactNode; minCol?: number; gap?: number; extra?: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el); setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const cols = Math.max(1, Math.floor((w + gap) / (minCol + gap)));
  const cardW = (w - gap * (cols - 1)) / cols;
  const rowH = w > 0 ? Math.round(cardW + extra + gap) : 0; // כרטיס = ריבוע + כותרת + שורת משנה
  const rows = Math.ceil(items.length / cols);
  const { a, b } = useVirtualRange(scrollRef, host, rowH, rows);
  return (
    <div ref={host} style={{ position: 'relative', height: rows * rowH }}>
      {w > 0 && Array.from({ length: Math.max(0, b - a) }, (_, k) => a + k).map((r) => (
        <div key={r} style={{ position: 'absolute', top: r * rowH, left: 0, right: 0, height: rowH - gap, display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap }}>
          {items.slice(r * cols, (r + 1) * cols).map((it) => <React.Fragment key={keyOf(it)}>{render(it)}</React.Fragment>)}
        </div>
      ))}
    </div>
  );
}

// תפריט צף (לחיצה ימנית): תמיד בתוך החלון, נפתח כלפי מעלה אם אין מקום למטה, ובעל גלילה אם הוא גבוה מהמסך
function FloatingMenu({ x, y, className = 'w-56', children }: { x: number; y: number; className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxH: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const m = 8, vw = window.innerWidth, vh = window.innerHeight, maxH = vh - 2 * m;
    const h = Math.min(el.scrollHeight, maxH), w = el.offsetWidth;
    let top = y;
    if (top + h > vh - m) top = y - h >= m ? y - h : Math.max(m, vh - m - h);
    const left = Math.max(m, Math.min(x, vw - m - w));
    setPos({ left, top, maxH });
  }, [x, y]);
  return (
    <div
      ref={ref} data-floating-menu
      className={`fixed bg-[#282828] rounded-md shadow-2xl py-1 z-[100] text-sm overflow-y-auto ${className}`}
      style={{ left: pos?.left ?? x, top: pos?.top ?? y, maxHeight: pos?.maxH ?? window.innerHeight - 16, visibility: pos ? 'visible' : 'hidden' }}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );
}

// החלקות במגע (לא בעכבר): ימינה/שמאלה/למטה/למעלה, עם תזוזה שעוקבת אחרי האצבע. לחיצה אחרי החלקה לא נחשבת
function useSwipe(o: { onLeft?: () => void; onRight?: () => void; onDown?: () => void; onUp?: () => void; axis?: 'x' | 'y' | 'both' }) {
  const s = useRef<{ x: number; y: number; id: number; dx: number; dy: number; lock: '' | 'x' | 'y'; moved: boolean } | null>(null);
  const [off, setOff] = useState({ x: 0, y: 0, active: false });
  const ax = o.axis || 'both';
  const reset = () => { s.current = null; setOff({ x: 0, y: 0, active: false }); };
  const handlers = {
    onPointerDown: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') return; s.current = { x: e.clientX, y: e.clientY, id: e.pointerId, dx: 0, dy: 0, lock: '', moved: false }; },
    onPointerMove: (e: React.PointerEvent) => {
      const c = s.current; if (!c || c.id !== e.pointerId) return;
      c.dx = e.clientX - c.x; c.dy = e.clientY - c.y;
      if (!c.lock && Math.hypot(c.dx, c.dy) > 12) {
        const l = Math.abs(c.dx) > Math.abs(c.dy) ? 'x' : 'y';
        if ((l === 'x' && ax === 'y') || (l === 'y' && ax === 'x')) { s.current = null; return; }
        c.lock = l; c.moved = true;
        try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* ignore */ }
      }
      if (c.lock) setOff({ x: c.lock === 'x' ? c.dx : 0, y: c.lock === 'y' ? (o.onDown && !o.onUp ? Math.max(0, c.dy) : c.dy) : 0, active: true });
    },
    onPointerUp: (e: React.PointerEvent) => {
      const c = s.current; if (!c || c.id !== e.pointerId) return;
      if (c.lock === 'x' && Math.abs(c.dx) > 60) (c.dx > 0 ? o.onRight : o.onLeft)?.();
      else if (c.lock === 'y' && c.dy > 90) o.onDown?.();
      else if (c.lock === 'y' && c.dy < -60) o.onUp?.();
      const moved = c.moved; reset();
      if (moved) { const stop = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); }; window.addEventListener('click', stop, { capture: true, once: true }); setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 50); }
    },
    onPointerCancel: () => reset(),
  };
  const style: React.CSSProperties = { transform: off.x || off.y ? `translate(${off.x}px, ${off.y}px)` : undefined, transition: off.active ? 'none' : 'transform .2s ease', touchAction: ax === 'x' ? 'pan-y' : 'none' };
  return { handlers, style, off };
}

// פס התקדמות דק לנגן המוקטן בטלפון
function MiniProgress({ audioRef, duration }: { audioRef: React.RefObject<HTMLAudioElement | null>; duration: number }) {
  const [t, setT] = useState(0);
  useEffect(() => {
    const a = audioRef.current; if (!a) return;
    const upd = () => setT(a.currentTime), reset = () => setT(0);
    a.addEventListener('timeupdate', upd); a.addEventListener('seeked', upd); a.addEventListener('loadstart', reset);
    return () => { a.removeEventListener('timeupdate', upd); a.removeEventListener('seeked', upd); a.removeEventListener('loadstart', reset); };
  }, [audioRef]);
  return <div className="h-0.5 bg-white/15 rounded-full overflow-hidden" dir="ltr"><div className="h-full bg-white" style={{ width: `${duration ? Math.min(100, (100 * t) / duration) : 0}%` }} /></div>;
}

// זמן ההתקדמות מתעדכן ברכיב משלו: בלי זה כל עדכון נגן (4 בשנייה) צייר מחדש את כל האפליקציה
function PlayerProgress({ audioRef, duration, onSeek }: { audioRef: React.RefObject<HTMLAudioElement | null>; duration: number; onSeek: (v: number) => void }) {
  const [t, setT] = useState(0);
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const upd = () => setT(a.currentTime), reset = () => setT(0);
    a.addEventListener('timeupdate', upd); a.addEventListener('seeked', upd); a.addEventListener('loadstart', reset); a.addEventListener('emptied', reset);
    return () => { a.removeEventListener('timeupdate', upd); a.removeEventListener('seeked', upd); a.removeEventListener('loadstart', reset); a.removeEventListener('emptied', reset); };
  }, [audioRef]);
  return (
    <>
      <span className="w-10 text-right">{formatTime(t)}</span>
      <Slider value={t} max={duration} onChange={(v) => { setT(v); onSeek(v); }} />
    </>
  );
}

function PlaylistCover({ artists, className = '' }: { artists: Artist[]; className?: string }) {
  const withImg = artists.filter((a) => imgOf(a));
  if (withImg.length >= 4) {
    return (
      <div className={`grid grid-cols-2 grid-rows-2 overflow-hidden ${className}`}>
        {withImg.slice(0, 4).map((a) => <img key={a.id} src={mediaUrl(a.image_path!)} alt="" draggable={false} className="w-full h-full object-cover" />)}
      </div>
    );
  }
  if (withImg.length > 0) return <img src={mediaUrl(withImg[0].image_path!)} alt="" draggable={false} className={`object-cover ${className}`} />;
  return (
    <div className={`bg-[#282828] flex items-center justify-center text-[#7f7f7f] ${className}`}>
      <Music className="w-1/2 h-1/2" />
    </div>
  );
}

function Slider({ value, max, onChange }: { value: number; max: number; onChange: (v: number) => void }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <input
      type="range" min={0} max={max > 0 ? max : 1} step="any" value={Math.min(value, max > 0 ? max : 1)}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="spot-range" style={{ '--p': `${pct}%` } as React.CSSProperties}
    />
  );
}

function Equalizer() {
  return (
    <div className="flex items-end gap-[2px] h-4" dir="ltr">
      <span className="eq-bar" style={{ animationDelay: '0s' }} />
      <span className="eq-bar" style={{ animationDelay: '0.3s' }} />
      <span className="eq-bar" style={{ animationDelay: '0.6s' }} />
    </div>
  );
}

function TrackRow({ index, track, artist, isCurrent, isPlaying, onPlay, onMenu, showAlbum }: {
  index: number; track: Track; artist?: Artist | null; isCurrent: boolean; isPlaying: boolean;
  onPlay: () => void; onMenu: (e: React.MouseEvent) => void; showAlbum: boolean;
}) {
  return (
    <div
      onDoubleClick={onPlay} onClick={onPlay} onContextMenu={onMenu}
      className={`group grid grid-cols-[minmax(0,1fr)_44px] ${showAlbum ? 'sm:grid-cols-[40px_minmax(0,4fr)_minmax(0,3fr)_64px]' : 'sm:grid-cols-[40px_minmax(0,1fr)_64px]'} gap-2 sm:gap-4 px-2 sm:px-4 h-14 items-center rounded-md cursor-pointer hover:bg-white/10`}
    >
      {/* מסך קטן: בלי עמודת המספר והאלבום, כדי שלשם השיר יישאר מקום */}
      <div className="hidden sm:flex justify-center items-center text-[#b3b3b3] text-sm">
        {isCurrent && isPlaying ? <Equalizer /> : (
          <>
            <span className={`group-hover:hidden ${isCurrent ? 'text-[#1ed760]' : ''}`}>{index + 1}</span>
            <Play size={16} className="hidden group-hover:block text-white" fill="currentColor" />
          </>
        )}
      </div>
      <div className="flex items-center gap-3 min-w-0">
        {artist !== undefined && <ArtistImg artist={artist} className="w-9 h-9 sm:w-10 sm:h-10 rounded shrink-0" />}
        <div className="min-w-0">
          <div className={`truncate text-sm sm:text-base ${isCurrent ? 'text-[#1ed760]' : 'text-white'}`}>{track.title}</div>
          {artist !== undefined && <div className="truncate text-xs sm:text-sm text-[#b3b3b3]">{track.artist_name}</div>}
        </div>
      </div>
      {showAlbum && <div className="hidden sm:block truncate text-sm text-[#b3b3b3]">{track.album}</div>}
      <div className="text-xs sm:text-sm text-[#b3b3b3] text-left" dir="ltr">{formatTime(track.duration)}</div>
    </div>
  );
}

function DupGroupCard({ group, onMerge, onSkip, separated }: {
  group: DupGroup; onMerge: (keepId: number, sourceIds: number[], name: string, uncheckedIds: number[]) => void; onSkip: () => void; separated: boolean;
}) {
  // שיר משותף: אפשר לבחור לאיזה מהזמרים לצרף (ברירת מחדל: הראשון בשם שקיים בספרייה)
  const [anchor, setAnchor] = useState(group.artists[0]);
  const list = [anchor, ...group.artists.slice(1)];
  const [keepId, setKeepId] = useState(group.artists[0].id);
  const [checked, setChecked] = useState<number[]>(group.artists.map((a) => a.id));
  const [name, setName] = useState(group.artists[0].name);
  const switchAnchor = (a: { id: number; name: string; track_count: number }) => {
    setChecked((c) => [a.id, ...c.filter((x) => x !== anchor.id)]);
    if (keepId === anchor.id) { setKeepId(a.id); setName(a.name); }
    setAnchor(a);
  };
  const alts = group.kind === 'duet' ? [group.artists[0], ...(group.alts || [])].filter((a) => a.id !== anchor.id) : [];

  const toggle = (id: number) => setChecked((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  const pick = (id: number) => {
    setKeepId(id);
    setName(list.find((a) => a.id === id)!.name);
    setChecked((c) => (c.includes(id) ? c : [...c, id]));
  };

  return (
    <div className="bg-[#181818] rounded-lg p-5 flex flex-col gap-4">
      {group.kind && group.kind !== 'similar' && (
        <div className="text-xs text-[#b3b3b3] -mb-1">
          {group.kind === 'duet' ? `שירים משותפים של כמה זמרים (עד 3): השירים יצורפו ל"${anchor.name}".` : 'אותו שם בעברית ובאנגלית.'}
        </div>
      )}
      {alts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[#b3b3b3]">לצרף לזמר אחר:</span>
          {alts.map((a) => <button key={a.id} onClick={() => switchAnchor(a)} className="px-2.5 py-1 rounded-full bg-[#2a2a2a] hover:bg-[#333]">{a.name}</button>)}
        </div>
      )}
      <div className="flex flex-col gap-2">
        {list.map((a) => (
          <div key={a.id} className="flex items-center gap-3 text-sm">
            <input type="checkbox" checked={checked.includes(a.id)} onChange={() => toggle(a.id)} className="accent-[#1ed760] w-4 h-4" />
            <button onClick={() => pick(a.id)} title="השאר את השם הזה" className={`w-4 h-4 rounded-full border-2 ${keepId === a.id ? 'border-[#1ed760] bg-[#1ed760]' : 'border-[#7f7f7f]'}`} />
            <span className="text-white font-bold">{a.name}</span>
            <span className="text-[#b3b3b3]">({a.track_count} שירים)</span>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <span className="text-[#b3b3b3] text-sm shrink-0">השם הסופי:</span>
        <input value={name} onChange={(e) => setName(e.target.value)} className="flex-1 bg-[#2a2a2a] rounded px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-white" />
      </div>
      <div className="flex gap-3">
        <button
          disabled={checked.filter((c) => c !== keepId).length === 0}
          onClick={() => onMerge(keepId, checked, name, list.map((a) => a.id).filter((id) => !checked.includes(id)))}
          className="bg-[#1ed760] text-black font-bold px-5 py-2 rounded-full text-sm hover:scale-105 transition disabled:opacity-40 disabled:hover:scale-100"
        >
          מזג לאמן אחד
        </button>
        <button onClick={onSkip} title={separated ? 'מסתיר את הקבוצה עד להפעלה הבאה' : 'נזכר שהם שונים ולא יוצעו שוב'} className="text-[#b3b3b3] hover:text-white font-bold text-sm px-3">{separated ? 'השאר נפרדים' : 'אלה אמנים שונים'}</button>
      </div>
    </div>
  );
}

/* --------------------------------- האפליקציה --------------------------------- */
export default function App() {
  const [view, setView] = useState<View>('home');
  const mainRef = useRef<HTMLElement>(null);

  // ספרייה
  const [artists, setArtists] = useState<Artist[]>([]);
  const artistsById = useMemo(() => new Map(artists.map((a) => [a.id, a])), [artists]);
  const [libFilter, setLibFilter] = useState('');
  const [libResults, setLibResults] = useState<{ folders: { path: string; name: string; parent: string; track_count: number }[]; tracks: Track[] }>({ folders: [], tracks: [] });
  const [selectedArtist, setSelectedArtist] = useState<Artist | null>(null);
  const [viewTracks, setViewTracks] = useState<Track[]>([]);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [imgBusy, setImgBusy] = useState(false);

  // סריקה ותמונות
  const [isScanning, setIsScanning] = useState(false);
  const [scanData, setScanData] = useState({ current: 0, total: 0, currentFile: '' });
  const [isFetchingCovers, setIsFetchingCovers] = useState(false);
  const [coversPaused, setCoversPausedState] = useState(false);
  const toggleCoversPause = () => { const next = !coversPaused; setCoversPausedState(next); api.setCoversPaused(next); };
  const [coverData, setCoverData] = useState({ current: 0, total: 0, artist: '' });
  const [forceNext, setForceNext] = useState(false);

  // חיפוש / מיקס / שיפור
  const [searchQuery, setSearchQuery] = useState('');
  const [searchRes, setSearchRes] = useState<{ artists: Artist[]; tracks: Track[] }>({ artists: [], tracks: [] });
  const [mixSelected, setMixSelected] = useState<number[]>([]);
  const [mixQuery, setMixQuery] = useState('');
  const [mixCollapsed, setMixCollapsed] = useState(false); // אחרי נגינה בלי שמירה: מכווצים את אזור השמירה
  const mixTimer = useRef<number | undefined>(undefined);
  const collapseMixSoon = () => { window.clearTimeout(mixTimer.current); mixTimer.current = window.setTimeout(() => setMixCollapsed(true), 4000); };
  const [dupGroups, setDupGroups] = useState<DupGroup[]>([]);

  // פלייליסטים שמורים
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<number | null>(null);
  const [playlistTracks, setPlaylistTracks] = useState<Track[]>([]);
  const [plTracksLimit, setPlTracksLimit] = useState(100);
  const [plRenaming, setPlRenaming] = useState(false);
  const [plRenameValue, setPlRenameValue] = useState('');
  const [plConfirmDel, setPlConfirmDel] = useState(false);
  const [editingPlaylistId, setEditingPlaylistId] = useState<number | null>(null);
  const [savingPl, setSavingPl] = useState(false);
  const [plName, setPlName] = useState('');

  // סרגל צד: פלייליסטים ועץ תיקיות
  const [libTab, setLibTab] = useState<'playlists' | 'folders'>('playlists');
  const [plusMenu, setPlusMenu] = useState(false);
  // בטלפון: הספרייה וההגדרות הם דפים מלאים שנפתחים מעל הדף הנוכחי (שנשאר טעון מתחת, כדי שהמעבר בין הלשוניות יהיה מיידי:
  // בלי זה דף הבית, עם כל האמנים, נבנה מחדש בכל חזרה אליו). במחשב הספרייה תמיד בצד, וההגדרות הן דף רגיל
  const [page, setPage] = useState<null | 'library' | 'settings'>(null);
  const libOpen = page === 'library';
  const [importOpen, setImportOpen] = useState(false);
  const [importMsg, setImportMsg] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [importInfo, setImportInfo] = useState<any>(null);
  useEffect(() => { if (importOpen) setImportInfo(K?.importInfo?.() ?? null); }, [importOpen, importBusy]);
  const [learnInfo, setLearnInfo] = useState<any>(null); // בטלפון: מצב הלמידה ממשוב (במחשב זה במעבדה)
  // בטלפון: ניתוח שירים במכשיר עצמו (מצב, התקדמות, בדיקת התאמה למחשב)
  const [phoneInfo, setPhoneInfo] = useState<any>(null);
  const [phoneBusy, setPhoneBusy] = useState('');
  useEffect(() => {
    if (!isAndroid || !importOpen) return;
    const load = () => (window as any).electronAPI.recPhoneStatus?.().then(setPhoneInfo).catch(() => {});
    load();
    window.addEventListener('kauto-analysis', load);
    const t = window.setInterval(load, 4000);
    return () => { window.removeEventListener('kauto-analysis', load); window.clearInterval(t); };
  }, [importOpen, importBusy]);
  const phoneAct = async (what: 'start' | 'stop' | 'model' | 'compare' | 'retry') => {
    const a = (window as any).electronAPI;
    setPhoneBusy(what);
    try {
      if (what === 'model') { const r = await a.recPhonePickModel(); if (r?.cancelled) return; showToast(r?.ok ? 'המודל נטען ונבדק בהצלחה' : `המודל לא נטען: ${r?.error || 'שגיאה'}`); }
      else if (what === 'start') { const r = await a.recPhoneStart(); if (r?.message) showToast(r.message); }
      else if (what === 'stop') await a.recPhoneStop();
      else if (what === 'compare') { const r = await a.recPhoneCompare(); if (r?.error) showToast(r.error); }
      else await a.recPhoneRetryErrors();
    } catch (e: any) { showToast(String(e?.message || e)); }
    finally { setPhoneBusy(''); a.recPhoneStatus?.().then(setPhoneInfo).catch(() => {}); }
  };
  useEffect(() => { if (importOpen) (window as any).electronAPI.recFeedbackSummary?.().then(setLearnInfo).catch(() => {}); }, [importOpen, importBusy]);
  const doImport = async (files: FileList | null) => {
    if (!files || !files.length) return;
    const list = Array.from(files);
    const man = list.find((f) => /manifest\.json$/i.test(f.name)), vec = list.find((f) => /vectors\.bin$/i.test(f.name));
    const marksFile = list.find((f) => /marks.*\.json$/i.test(f.name));
    if (!man && marksFile) {
      setImportBusy(true);
      try { const m = await (window as any).electronAPI.recImportMarksFile(marksFile); setImportMsg(`סימונים מהמחשב: עודכנו ${m.applied}${m.styles ? `, ${m.styles} קבוצות סגנון` : ''}${m.unmatched ? ` (${m.unmatched} שירים שלא נמצאו בטלפון)` : ''}`); }
      catch (e: any) { setImportMsg('שגיאה: ' + (e?.message || e)); }
      setImportBusy(false); return;
    }
    if (!man || !vec) { setImportMsg('צריך לבחור את שני הקבצים יחד: manifest.json ו-vectors.bin'); return; }
    setImportBusy(true); setImportMsg('מתחיל...');
    try {
      const acts = list.find((f) => /acts\.bin$/i.test(f.name));
      const r = await K.importAnalysis(man, vec, setImportMsg, acts);
      const notMatched = r.exported - r.claimed - r.dupOnPc;
      setImportMsg([
        `הושלם: הותאמו ${r.claimed} מתוך ${r.exported} השירים שנותחו במחשב${r.dupOnPc ? ` (ועוד ${r.dupOnPc} עותקים כפולים במחשב של שירים שהותאמו)` : ''}.`,
        `איך: ${r.byFp} לפי טביעת אצבע, ${r.byPath} לפי נתיב בכרטיס, ${r.byFile} לפי שם קובץ, ${r.byName} לפי שם שיר.`,
        r.outsideLibrary ? `${r.outsideLibrary} מהם בתיקיות שלא נבחרו לספרייה בטלפון (הניתוח שלהם ישמש כשתוסיף את התיקיות).` : '',
        notMatched > 0 ? `${notMatched} לא הותאמו: ${r.missingOnPhone} לא נמצאים בטלפון (אנדרואיד לא מכיר את הקבצים, או שהם לא בכרטיס)${r.other ? `, ${r.other} יש בטלפון קובץ דומה שלא הותאם בוודאות` : ''}.` : '',
        notMatched > 0 && r.sample?.length ? `דוגמאות:\n${(r.sample as string[]).join('\n')}` : '',
        r.unmatched ? `${r.unmatched} שירים בספרייה בטלפון בלי ניתוח מהמחשב (אפשר לנתח אותם בטלפון).` : '',
        r.marks ? `סימונים מהמחשב (אהבתי / פחות אהוב): עודכנו ${r.marks.applied}${r.marks.styles ? `, ${r.marks.styles} קבוצות סגנון` : ''}.` : '',
      ].filter(Boolean).join('\n'));
    } catch (e: any) { setImportMsg('שגיאה: ' + (e?.message || e)); }
    setImportBusy(false);
  };
  const [settingsMenu, setSettingsMenu] = useState(false);
  const [roots, setRoots] = useState<FolderEntry[]>([]);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [folderCache, setFolderCache] = useState<Record<string, FolderListing>>({});
  const [folderMenu, setFolderMenu] = useState<{ x: number; y: number; path: string; name: string; isRoot: boolean } | null>(null);

  // מסך נגינה גדול והעברת שיר לאמן אחר
  const [showNow, setShowNow] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  // החלקות (בטלפון): נגן מוקטן ותמונה במסך הנגינה - ימינה = הבא, שמאלה = הקודם (כיוון הקריאה מימין לשמאל); למעלה פותח, למטה סוגר
  const miniSwipe = useSwipe({ onRight: () => goNextRef.current(true), onLeft: () => goPrevRef.current(), onUp: () => setShowNow(true) });
  const artSwipe = useSwipe({ onRight: () => goNextRef.current(true), onLeft: () => goPrevRef.current(), onDown: () => setShowNow(false) });
  const nowSwipe = useSwipe({ onDown: () => setShowNow(false), axis: 'y' });
  const [nowColor, setNowColor] = useState('#3a3a3a');
  const [moveFor, setMoveFor] = useState<Track | null>(null);
  const [moveQuery, setMoveQuery] = useState('');
  // מיזוג אמן לאמן אחר (לחיצה ימנית על כרטיס אמן)
  const [artistMenu, setArtistMenu] = useState<{ x: number; y: number; artist: Artist } | null>(null);
  const [mergeFor, setMergeFor] = useState<Artist | null>(null);
  // קבוצת סגנון לאמן (למשל "מזרחי", "שקט"): התור החכם לא עובר בין קבוצות
  const [styleFor, setStyleFor] = useState<Artist | null>(null);
  const [styleGroups, setStyleGroups] = useState<{ name: string; artists: { id: number; name: string }[] }[]>([]);
  const [styleInput, setStyleInput] = useState('');
  const refreshStyles = async () => setStyleGroups(await (window as any).electronAPI.recGetStyles());
  useEffect(() => { if (styleFor) { setStyleInput(''); refreshStyles(); } }, [styleFor]);
  const setStyle = async (name: string | null) => { if (!styleFor) return; setStyleGroups(await (window as any).electronAPI.recSetArtistStyle(styleFor.id, name)); setStyleInput(''); };
  // סימון סגנונות מהיר: כל האמנים ברשימה אחת, הלא מסומנים קודם (לפי מספר שירים), לחיצה על קבוצה משייכת
  const [quickTag, setQuickTag] = useState(false);
  const [qtQuery, setQtQuery] = useState('');
  const [qtNew, setQtNew] = useState('');
  const [qtExtra, setQtExtra] = useState<string[]>([]);
  useEffect(() => { if (quickTag) { refreshStyles(); setQtQuery(''); } }, [quickTag]);
  const tagArtist = async (artistId: number, name: string | null) => setStyleGroups(await (window as any).electronAPI.recSetArtistStyle(artistId, name));
  const [mergeQuery, setMergeQuery] = useState('');
  const [artistDis, setArtistDis] = useState(false);
  useEffect(() => {
    if (!artistMenu) return;
    (window as any).electronAPI.recGetPrefs(-1, artistMenu.artist.id).then((p: any) => setArtistDis(!!p?.artist)).catch(() => {});
  }, [artistMenu]);

  // נגן
  const audioRef = useRef<HTMLAudioElement>(null);
  const [queue, setQueue] = useState<QItem[]>([]);
  const [idx, setIdx] = useState(0);
  const [history, setHistory] = useState<Track[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState<number>(() => loadSetting('volume', 1));
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const [normalize, setNormalize] = useState<boolean>(() => loadSetting('normalize', true));
  // גודל כרטיסי האמנים: רגיל / קטן / קטן מאוד (למסכים של 3-4 אינץ')
  const [artistSize, setArtistSize] = useState<'normal' | 'small' | 'tiny'>(() => loadSetting<'normal' | 'small' | 'tiny'>('artistSize', 'normal'));
  const AS = { normal: { min: isAndroid ? 140 : 170, extra: 64, gap: isAndroid ? 12 : 16 }, small: { min: 96, extra: 52, gap: 8 }, tiny: { min: 62, extra: 40, gap: 5 } }[artistSize] ?? { min: 170, extra: 64, gap: 16 };
  // לחיצה ארוכה על כפתורי העוצמה מעבירה שיר (אנדרואיד). נשמר גם בצד המכשיר, כי שם הכפתורים נקלטים
  const [volumeSkip, setVolumeSkip] = useState(false);
  useEffect(() => { if (isAndroid) K?.getVolumeSkip?.().then((v: boolean) => setVolumeSkip(!!v)); }, []);
  const [autoplay, setAutoplay] = useState<boolean>(() => loadSetting('autoplay', true));
  // מעבר רך בין שירים (שניות; 0 = כבוי): סוף השיר נחלש בזמן שהבא מתחזק
  const [crossfade, setCrossfade] = useState<number>(() => loadSetting('crossfade', 0));
  useEffect(() => saveSetting('crossfade', crossfade), [crossfade]);
  // מעבר חכם: לפי הסוף האמיתי של השיר ותחילת הדעיכה שלו (מהניתוח), ובלי השקט שבהתחלה
  const [smartXf, setSmartXf] = useState<boolean>(() => loadSetting('smartXf', true));
  useEffect(() => saveSetting('smartXf', smartXf), [smartXf]);
  const fadeMul = useRef(1);
  // תור חכם: שירי המקור נשמרים בין הרחבות, כדי שהתור לא יסחף רחוק מהשיר שממנו התחלנו. ננעלים מחדש כשמשמיעים משהו אחר בעצמנו
  const radioSeeds = useRef<number[] | null>(null);
  const [smartOpen, setSmartOpen] = useState(false);
  const [smartOpts, setSmartOpts] = useState<{ minScore: number; maxPerArtist: number; windowSize: number; clusterPenalty: number; actWeight: number; simMode?: "relative" | "legacy"; minZ?: number; tasteWeight?: number; skipPenalty?: number; harmonyWeight?: number; liveFilter?: boolean; liveThr?: number } | null>(null);
  useEffect(() => { if (smartOpen) (window as any).electronAPI.recGetRadioOpts().then(setSmartOpts).catch(() => {}); }, [smartOpen]);
  // סינון לפי קול (רק כשיש סיווג קול)
  const [voiceF, setVoiceF] = useState<{ available: boolean; on: boolean } | null>(null);
  useEffect(() => { if (smartOpen) (api as any).recVoiceFilter?.().then(setVoiceF).catch(() => {}); }, [smartOpen]);
  const [smartStats, setSmartStats] = useState<any>(null);
  useEffect(() => { if (smartOpen) (window as any).electronAPI.recRadioStats?.().then(setSmartStats).catch(() => {}); }, [smartOpen, smartOpts?.simMode, smartOpts?.minZ, smartOpts?.actWeight]);
  const saveSmart = async (patch: any) => { setSmartOpts((o) => (o ? { ...o, ...patch } : o)); setSmartOpts(await (window as any).electronAPI.recSetRadioOpts(patch)); };
  const [showQueue, setShowQueue] = useState(false);
  const [queueTab, setQueueTab] = useState<'queue' | 'history'>('queue');
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; track: Track; uid?: number } | null>(null);
  const [curLiked, setCurLiked] = useState(false); // לב בנגן: האם השיר המתנגן סומן "אהבתי"
  const [ctxPrefs, setCtxPrefs] = useState<{ track: boolean; artist: boolean; liked?: boolean; analysis?: { status: string; where?: string; mix?: boolean; error?: string }; live?: { manual: boolean | null; named: boolean; prob: number | null; auto: boolean; live: boolean } }>({ track: false, artist: false }); // 'פחות אהוב' - למנוע ההמלצות
  useEffect(() => {
    if (!contextMenu) return;
    (window as any).electronAPI.recGetPrefs(contextMenu.track.id, contextMenu.track.artist_id ?? null).then(setCtxPrefs).catch(() => {});
  }, [contextMenu]);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const curItem: QItem | undefined = queue[idx];
  const curItemRef = useRef<QItem | undefined>(curItem); curItemRef.current = curItem;
  useEffect(() => {
    if (!curItem) { setCurLiked(false); return; }
    (window as any).electronAPI.recGetPrefs(curItem.track.id, curItem.track.artist_id ?? null).then((p: any) => setCurLiked(!!p?.liked)).catch(() => {});
  }, [curItem?.track.id]);
  const curTrack = curItem?.track;
  const curArtist = curTrack ? artistsById.get(curTrack.artist_id) : undefined;

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3500);
  };

  /* ------------------------------ טעינה ראשונית ------------------------------ */
  const loadArtists = async () => setArtists(await api.getArtists());
  const [showImg, setShowImgState] = useState<boolean>(SHOW_IMG);
  const setShowImg = (on: boolean) => { SHOW_IMG = on; saveSetting('showArtistImages', on); setShowImgState(on); if (isAndroid) (api as any).setShowArtistImages?.(on); };
  // בטלפון: תמונות האמנים נאספות ברקע מתיקיות השירים / מהתמונה שבקובץ, ומגיעות בהדרגה
  useEffect(() => {
    if (!isAndroid) return;
    const on = () => { loadArtists(); };
    window.addEventListener('kauto-artists', on);
    return () => window.removeEventListener('kauto-artists', on);
  }, []);
  // בטלפון: קובץ שמע שנפתח מבחוץ ("פתח באמצעות" מסייר הקבצים, וואטסאפ וכו') מתנגן מיד, עם מסך הנגינה
  const playOpenedRef = useRef<(t: Track) => void>(() => {});
  playOpenedRef.current = (t: Track) => { closeOverlays(); setPage(null); playList([t], 0); setShowNow(true); };
  useEffect(() => {
    if (!isAndroid) return;
    const take = (e?: any) => {
      const t = K?.takeOpened?.();
      if (t) playOpenedRef.current(t);
      else if (e?.detail) showToastRef.current(`לא ניתן לפתוח את הקובץ: ${e.detail}`);
    };
    take();
    window.addEventListener('kauto-open', take);
    return () => window.removeEventListener('kauto-open', take);
  }, []);
  // בטלפון: אם האחסון נמחק (למשל בעדכון) והנתונים שוחזרו מהגיבוי - מודיעים
  useEffect(() => { if (!isAndroid) return; const t = window.setTimeout(() => { const m = K?.restoredInfo?.(); if (m) showToastRef.current(`שוחזר מהגיבוי: ${m}`); }, 1500); return () => window.clearTimeout(t); }, []);
  // בטלפון: שמירת הנתונים נכשלה (למשל אין מקום). מציגים אזהרה, לכל היותר פעם בדקה
  const showToastRef = useRef(showToast); showToastRef.current = showToast;
  useEffect(() => {
    if (!isAndroid) return;
    let last = 0;
    const on = (e: any) => {
      if (Date.now() - last < 60000) return;
      last = Date.now();
      showToastRef.current(`שמירת הנתונים בטלפון נכשלה${e?.detail ? ` (${e.detail})` : ''}. ייתכן שאין מספיק מקום פנוי`);
    };
    window.addEventListener('kauto-save-error', on);
    return () => window.removeEventListener('kauto-save-error', on);
  }, []);
  const refreshDuplicates = async () => setDupGroups(await api.findDuplicateArtists('normal'));
  // "שהפרדתי": אמנים דומים שסימנתי בעבר כשונים, כדי למזג אותם בכמות אם התחרטתי
  const [dupMode, setDupMode] = useState<'normal' | 'separated'>('normal');
  const [sepGroups, setSepGroups] = useState<DupGroup[] | null>(null);
  const showDupMode = async (m: 'normal' | 'separated') => {
    setDupMode(m);
    if (m === 'separated') setSepGroups(await api.findDuplicateArtists('separated'));
    else refreshDuplicates();
  };
  const loadPlaylists = async () => setPlaylists(await api.getPlaylists());
  const loadRoots = async () => setRoots((await api.browseFolder(null)).folders);
  const refreshFolders = async () => {
    await loadRoots();
    const entries = await Promise.all(expanded.map(async (p) => [p, await api.browseFolder(p)] as const));
    setFolderCache(Object.fromEntries(entries));
  };

  useEffect(() => {
    loadArtists();
    refreshDuplicates();
    loadPlaylists();
    loadRoots();
    api.onScanProgress((d) => setScanData(d));
    api.onCoverProgress((d) => setCoverData(d));
    const close = () => { setContextMenu(null); setArtistMenu(null); setPlusMenu(false); setSettingsMenu(false); setFolderMenu(null); };
    window.addEventListener('click', close);
    // תפריטי לחיצה ימנית (שיר/תיקייה) נסגרים גם בלחיצת עכבר או גלילה מחוץ להם. תפריט ההגדרות והפלוס נסגרים רק בקליק רגיל, אחרת הלחיצה על פריט בהם לא הייתה נקלטת
    const closeOutside = (e: Event) => { if (!(e.target as HTMLElement)?.closest?.('[data-floating-menu]')) { setContextMenu(null); setFolderMenu(null); setArtistMenu(null); } };
    window.addEventListener('mousedown', closeOutside, true);
    window.addEventListener('wheel', closeOutside, { capture: true, passive: true });
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('mousedown', closeOutside, true);
      window.removeEventListener('wheel', closeOutside, true);
      window.removeEventListener('blur', close);
    };
  }, []);

  useEffect(() => saveSetting('volume', volume), [volume]);
  useEffect(() => saveSetting('normalize', normalize), [normalize]);
  useEffect(() => saveSetting('artistSize', artistSize), [artistSize]);
  useEffect(() => saveSetting('autoplay', autoplay), [autoplay]);

  // חיפוש (עם השהיה קצרה)
  useEffect(() => {
    if (!searchQuery.trim()) { setSearchRes({ artists: [], tracks: [] }); return; }
    const t = setTimeout(async () => setSearchRes(await api.search(searchQuery)), 200);
    return () => clearTimeout(t);
  }, [searchQuery]);

  /* ------------------------------- ניהול ספרייה ------------------------------- */
  const handleAddFolder = async () => {
    const folder = await api.selectFolder();
    if (!folder) return;
    setIsScanning(true);
    setScanData({ current: 0, total: 0, currentFile: '' });
    let res: any = await api.scanFolder(folder);
    // אנדרואיד: אם בתיקייה יש קובץ .nomedia (מסתיר אותה מהספרייה), שואלים אם למחוק אותו ולאנדקס
    if (isAndroid && (res.inFolder ?? 0) === 0 && res.index?.nomedia > 0 && window.confirm(`בתיקייה שבחרת יש ${res.index.nomedia} קבצי ‎.nomedia‎ שמסתירים אותה מהספרייה (נמצאו ${res.index.found} קבצי שמע). למחוק אותם ולהוסיף את התיקייה? זה משנה גם איך אפליקציות אחרות רואות את התיקייה.`)) {
      res = await api.scanFolder(folder, true);
    }
    await loadArtists();
    await refreshFolders();
    await refreshDuplicates();
    setIsScanning(false);
    setLibTab('folders');
    if (!isAndroid) { showToast(res.added > 0 ? `נוספו ${res.added} שירים חדשים. אפשר להוריד עכשיו תמונות אמנים` : 'לא נמצאו שירים חדשים בתיקייה'); return; }
    const ix = res.index;
    if ((res.inFolder ?? 0) > 0) { showToast(`הספרייה כוללת עכשיו את התיקייה שבחרת (${res.inFolder} שירים)${ix?.indexedNow ? `. אנדרואיד אינדקס ${ix.indexedNow} קבצים חדשים` : ''}`); return; }
    const why = !ix ? 'אין שירים בתיקייה לפי מסד המדיה של המכשיר.'
      : ix.error ? `שגיאה בסריקת התיקייה: ${ix.error}`
      : ix.found === 0 ? `בתיקייה (ובתיקיות שבתוכה, ${ix.dirs} בסך הכול) לא נמצאו קבצי שמע.`
      : ix.nomedia > 0 ? `נמצאו ${ix.found} קבצי שמע אבל הם מוסתרים על ידי קובץ ‎.nomedia‎.`
      : `נמצאו ${ix.found} קבצי שמע, אבל אנדרואיד לא אינדקס אותם (${ix.requested} נשלחו לאינדוקס, ${ix.indexedNow} הצליחו). אפשר לנסות הפעלה מחדש של הטלפון, והדבר חוזר.`;
    window.alert(`${why}\n\nהספרייה לא שונתה.\nנבחר: ${res.debug?.picked}\nדוגמה לנתיב שיר שהמכשיר מכיר: ${res.debug?.sample ?? 'אין'}${ix?.sampleMissing ? `\nדוגמה לקובץ שלא אונדקס: ${ix.sampleMissing}` : ''}`);
  };

  // אנדרואיד: חזרה לכל המוזיקה במכשיר (במקום תיקיות נבחרות)
  const showAllDeviceMusic = async () => {
    await (window as any).electronAPI.showAllMusic?.();
    await loadArtists(); await refreshFolders(); await refreshDuplicates();
    showToast('מוצגת כל המוזיקה במכשיר');
  };

  // ריענון כל הספרייה: שירים חדשים, קבצים שהוזזו, תגיות/תמונות ששונו, קבצים שנמחקו
  const handleRefresh = async () => {
    if (isScanning) return;
    setIsScanning(true);
    setScanData({ current: 0, total: 0, currentFile: 'מרענן...' });
    try {
      const r = await api.refreshLibrary();
      await loadArtists();
      await refreshFolders();
      await refreshDuplicates();
      loadPlaylists();
      const parts = [
        r.added && `${r.added} חדשים`, r.relinked && `${r.relinked} הוזזו`, r.changed && `${r.changed} עודכנו`, r.removed && `${r.removed} הוסרו`,
      ].filter(Boolean);
      let msg = parts.length ? `הספרייה רועננה: ${parts.join(', ')}` : 'הספרייה מעודכנת, לא נמצאו שינויים';
      if (r.removalSkipped) msg += '. רוב הקבצים לא נמצאו, לא הסרתי כלום (בדוק שהכונן מחובר)';
      else if (r.offline) msg += `. ${r.offline} תיקיות לא זמינות ודולגו`;
      showToast(msg);
    } catch { showToast('הריענון נכשל'); }
    setIsScanning(false);
  };

  const handleFetchCovers = async () => {
    setIsFetchingCovers(true);
    setCoversPausedState(false);
    setCoverData({ current: 0, total: 1, artist: 'מתחבר לשרתים...' });
    try {
      const res = await api.fetchMissingCovers(forceNext);
      await loadArtists();
      if (res.total === 0) {
        setForceNext(true);
        showToast('כל האמנים כבר נבדקו. לחיצה נוספת תנסה שוב גם את אלה שלא נמצאו');
      } else {
        setForceNext(false);
        showToast(`נמצאו תמונות ל-${res.found} מתוך ${res.total} אמנים`);
      }
    } catch {
      showToast('לא הצלחתי להתחבר לאינטרנט');
    }
    setIsFetchingCovers(false);
    setCoversPausedState(false);
  };

  const patchArtist = (u: Artist) => {
    setArtists((prev) => prev.map((a) => (a.id === u.id ? { ...a, ...u } : a)));
    setSelectedArtist((s) => (s && s.id === u.id ? { ...s, ...u } : s));
  };

  const fetchOneImage = async (a: Artist) => {
    setImgBusy(true);
    try {
      const u = await api.fetchArtistImage(a.id);
      if (u) {
        patchArtist(u);
        showToast(u.image_path && u.image_path !== a.image_path ? 'התמונה עודכנה' : 'לא נמצאה תמונה לאמן הזה');
      }
    } catch { showToast('שגיאה בהורדת התמונה'); }
    setImgBusy(false);
  };

  const uploadOneImage = async (a: Artist) => {
    const u = await api.setArtistImage(a.id);
    if (u) patchArtist(u);
  };

  const submitRename = async () => {
    if (!selectedArtist) return;
    const name = renameValue.trim();
    if (name && name !== selectedArtist.name) {
      await api.renameArtist(selectedArtist.id, name);
      await loadArtists();
      setSelectedArtist({ ...selectedArtist, name });
      await refreshDuplicates();
    }
    setRenaming(false);
  };

  const handleMerge = async (keepId: number, ids: number[], name: string, uncheckedIds: number[] = []) => {
    await api.mergeArtists(keepId, ids, name);
    // מי שלא סומן למיזוג נשאר נפרד: זוכרים את זה כדי שלא יוצע שוב
    if (uncheckedIds.length) api.markArtistsDifferent(uncheckedIds.map((u) => [keepId, u] as [number, number]));
    // עדכון מקומי: בלי לטעון מחדש אלפי אמנים ובלי לחשב כפילויות מחדש (זה מה שגרם לעיכוב של שניות אחרי כל איחוד)
    const gone = new Set(ids.filter((i) => i !== keepId));
    setArtists((prev) => {
      const removed = prev.filter((a) => gone.has(a.id));
      const extra = removed.reduce((n, a) => n + (a.track_count || 0), 0);
      const img = removed.find((a) => a.image_path);
      return prev
        .filter((a) => !gone.has(a.id))
        .map((a) => (a.id === keepId
          ? { ...a, name: name?.trim() || a.name, track_count: (a.track_count || 0) + extra, image_path: a.image_path || img?.image_path || null, image_source: a.image_path ? a.image_source : img?.image_source }
          : a))
        .sort((x, y) => x.name.localeCompare(y.name));
    });
    const dropGroup = (g: DupGroup) => !g.artists.some((a) => a.id === keepId || gone.has(a.id));
    setDupGroups((prev) => prev.filter(dropGroup));
    setSepGroups((prev) => (prev ? prev.filter(dropGroup) : prev));
    loadPlaylists();
    // אמן יכול להופיע בכמה הצעות (למשל שם באנגלית וגם שיר משותף): מחשבים מחדש אחרי כל מיזוג
    window.setTimeout(() => { void refreshDuplicates(); }, 300);
    showToast('האמנים אוחדו');
  };

  /* --------------------------------- ניווט --------------------------------- */
  // בטלפון: הסרגל התחתון תמיד גלוי. הגובה שלו נשמר במשתנה CSS (--navh), וחלונות ומסך הנגינה נגמרים מעליו
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = navRef.current; if (!el) return;
    const set = () => document.documentElement.style.setProperty('--navh', `${window.innerWidth < 768 ? el.offsetHeight : 0}px`);
    set();
    const ro = new ResizeObserver(set); ro.observe(el);
    window.addEventListener('resize', set);
    return () => { ro.disconnect(); window.removeEventListener('resize', set); };
  }, []);
  const closeOverlays = () => { setShowNow(false); setShowQueue(false); setContextMenu(null); setFolderMenu(null); setArtistMenu(null); setMoveFor(null); setMergeFor(null); setStyleFor(null); setQuickTag(false); };
  // הגדרות התור החכם והניתוח בטלפון הם חלק מדף ההגדרות (נטענים כשהדף פתוח)
  const settingsOn = view === 'settings' || page === 'settings';
  // אחרי הפתיחה הראשונה דף ההגדרות נשאר טעון (מוסתר), כך שהפתיחה הבאה מיידית
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  useEffect(() => { if (page === 'settings') setSettingsLoaded(true); }, [page]);
  // הגדרות התור החכם נטענות פעם אחת ונשארות. מצב הניתוח בטלפון מתעדכן רק כשהדף פתוח, וקצת אחרי שהוא כבר מוצג,
  // כדי שהטעינה לא תעכב את המעבר עצמו (כל עדכון כזה מצייר מחדש את כל האפליקציה)
  useEffect(() => { if (settingsOn) setSmartOpen(true); }, [settingsOn]);
  useEffect(() => {
    if (!settingsOn || !isAndroid) { setImportOpen(false); return; }
    const t = window.setTimeout(() => setImportOpen(true), 350);
    return () => window.clearTimeout(t);
  }, [settingsOn]);
  // סנכרון דרך כרטיס הזיכרון: מצב (נטען כשההגדרות פתוחות), ועדכונים מהמחשב / הודעות מהטלפון
  const [cardSt, setCardSt] = useState<any>(null);
  const [cardBusy, setCardBusy] = useState(false);
  useEffect(() => { if (settingsOn) (api as any).cardSyncStatus?.().then(setCardSt).catch(() => {}); }, [settingsOn]);
  useEffect(() => {
    if (!isAndroid) { (window as any).electronAPI.onCardSync?.((s0: any) => setCardSt(s0)); return; }
    const on = (e: any) => { showToastRef.current(String(e.detail || '')); (api as any).cardSyncStatus?.().then(setCardSt).catch(() => {}); };
    window.addEventListener('kauto-sync', on);
    return () => window.removeEventListener('kauto-sync', on);
  }, []);
  const cardAct = async (what: 'choose' | 'now' | 'off') => {
    const a = api as any;
    setCardBusy(true);
    try {
      if (what === 'choose') { const s0 = await a.cardSyncChoose(); if (s0) setCardSt(s0); }
      else if (what === 'off') setCardSt(await a.cardSyncOff());
      else { const r = await a.cardSyncNow(); if (r?.status) setCardSt(r.status); if (r?.ok === false && r.reason === 'notConnected') showToastRef.current('הכרטיס לא מחובר כרגע'); else if (!isAndroid && r?.ok) showToastRef.current(`נכתב לכרטיס: ${r.count ?? ''} שירים מנותחים`); }
    } catch (e: any) { showToastRef.current(String(e?.message || e)); }
    finally { setCardBusy(false); }
  };
  const fmtTime = (t?: number | null) => (t ? new Date(t).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'עוד לא');
  /** בטלפון: דף שכבה מעל הדף הנוכחי; במחשב: דף רגיל */
  const openSettings = () => { if (window.innerWidth < 768) { setShowNow(false); setShowQueue(false); setPage('settings'); } else goTo('settings'); };
  const goTo = (v: View) => { setView(v); setPage(null); setShowNow(false); setShowQueue(false); mainRef.current?.scrollTo(0, 0); };

  // חזרה: זוכרים מאיפה פתחנו (מסך + מיקום גלילה) כדי לחזור בדיוק לאותו מקום
  const backRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!isAndroid) return;
    const h = () => backRef.current();
    window.addEventListener('kauto-back', h);
    return () => window.removeEventListener('kauto-back', h);
  }, []);
  const returnTo = useRef<{ view: View; top: number } | null>(null);
  const rememberReturn = () => { if (view !== 'artist' && view !== 'playlist') returnTo.current = { view, top: mainRef.current?.scrollTop ?? 0 }; };
  const goBack = () => {
    const r = returnTo.current;
    returnTo.current = null;
    if (!r) { goTo('home'); return; }
    setView(r.view); setPage(null); setShowNow(false);
    requestAnimationFrame(() => requestAnimationFrame(() => mainRef.current?.scrollTo(0, r.top)));
  };
  // אנדרואיד: כפתור "חזרה" סוגר קודם חלונות ופאנלים, אחר כך חוזר אחורה, ובסוף ממזער
  backRef.current = () => {
    if (styleFor) return setStyleFor(null);
    if (mergeFor) return setMergeFor(null);
    if (moveFor) return setMoveFor(null);
    if (contextMenu || artistMenu || folderMenu || settingsMenu || plusMenu) { setContextMenu(null); setArtistMenu(null); setFolderMenu(null); setSettingsMenu(false); setPlusMenu(false); return; }
    if (showNow) return setShowNow(false);
    if (showQueue) return setShowQueue(false);
    if (page) return setPage(null);
    if (view !== 'home') return returnTo.current ? goBack() : goTo('home');
    K?.minimize?.();
  };
  // אנדרואיד: שירות רקע שומר על הנגינה כשהאפליקציה ברקע
  // השירות נשאר פעיל כל עוד יש שיר טעון (גם בהשהיה), כדי שכפתורי האוזניות ימשיכו להגיע אלינו
  // מסך הנעילה וההתראה: תמונת האמן, משך ומיקום (המערכת ממשיכה לספור לבד מהמיקום האחרון)
  const pushNativeRef = useRef(() => {});
  pushNativeRef.current = () => {
    if (!isAndroid) return;
    const a = audioRef.current;
    K.setPlaying(!!curTrack, isPlaying, curTrack?.title, curTrack?.artist_name, { art: nowImg, duration: a && Number.isFinite(a.duration) ? a.duration : curTrack?.duration || 0, position: a ? a.currentTime : 0 });
  };
  useEffect(() => { pushNativeRef.current(); }, [isPlaying, curTrack?.id, showImg, curArtist?.image_path]);
  useEffect(() => {
    if (!isAndroid) return;
    const a = audioRef.current; if (!a) return;
    const h = () => pushNativeRef.current();
    a.addEventListener('loadedmetadata', h); a.addEventListener('seeked', h);
    return () => { a.removeEventListener('loadedmetadata', h); a.removeEventListener('seeked', h); };
  }, []);
  // כפתורי מדיה מהאוזניות (AirPods וכו'), ממסך הנעילה ומהתראת המערכת
  const mediaRef = useRef<(a: string) => void>(() => {});
  mediaRef.current = (a) => {
    if (a === 'play') { if (!isPlaying) togglePlay(); }
    else if (a === 'pause') { if (isPlaying) togglePlay(); }
    else if (a === 'next') goNext(true);
    else if (a === 'prev') goPrev();
    else if (a.startsWith('seek:')) { const ms = Number(a.slice(5)); if (audioRef.current && Number.isFinite(ms)) audioRef.current.currentTime = ms / 1000; }
  };
  useEffect(() => {
    if (!isAndroid) return;
    const h = (e: any) => mediaRef.current(e.detail);
    window.addEventListener('kauto-media', h);
    return () => window.removeEventListener('kauto-media', h);
  }, []);
  const openArtist = async (a: Artist) => {
    rememberReturn();
    setSelectedArtist(a);
    setRenaming(false);
    setViewTracks(await api.getArtistTracks(a.id));
    goTo('artist');
  };

  /* ---------------------------- פלייליסטים ---------------------------- */
  const openPlaylist = async (p: Playlist) => {
    rememberReturn();
    setSelectedPlaylistId(p.id);
    setPlRenaming(false);
    setPlConfirmDel(false);
    setPlTracksLimit(100);
    setPlaylistTracks(await api.getPlaylistTracks(p.id));
    goTo('playlist');
  };

  const playPlaylist = async (p: Playlist, shuf = false) => {
    const tracks = await api.getPlaylistTracks(p.id);
    if (!tracks.length) { showToast('אין שירים בפלייליסט הזה'); return; }
    playList(tracks, 0, shuf);
  };

  const startNewPlaylist = () => {
    setEditingPlaylistId(null); setMixSelected([]); setPlName(''); setSavingPl(false); setMixQuery(''); setMixCollapsed(false);
    goTo('mix');
  };

  const editPlaylist = (p: Playlist) => {
    setEditingPlaylistId(p.id); setMixSelected(p.artist_ids); setPlName(p.name); setSavingPl(false); setMixQuery(''); setMixCollapsed(false);
    goTo('mix');
  };

  const savePlaylist = async () => {
    const name = plName.trim();
    if (!name || !mixSelected.length) return;
    let id = editingPlaylistId;
    if (id !== null) await api.updatePlaylist(id, { name, artistIds: mixSelected });
    else id = await api.createPlaylist(name, mixSelected);
    const list = await api.getPlaylists();
    setPlaylists(list);
    setSavingPl(false); setEditingPlaylistId(null); setMixSelected([]); setPlName('');
    setLibTab('playlists');
    const pl = list.find((x) => x.id === id);
    if (pl) await openPlaylist(pl);
    showToast('הפלייליסט נשמר');
  };

  const submitPlRename = async () => {
    const pl = playlists.find((p) => p.id === selectedPlaylistId);
    if (!pl) return;
    const name = plRenameValue.trim();
    if (name && name !== pl.name) { await api.updatePlaylist(pl.id, { name }); await loadPlaylists(); }
    setPlRenaming(false);
  };

  const deletePlaylist = async (p: Playlist) => {
    if (!plConfirmDel) { setPlConfirmDel(true); return; }
    await api.deletePlaylist(p.id);
    await loadPlaylists();
    setPlConfirmDel(false);
    goTo('home');
    showToast('הפלייליסט נמחק');
  };

  /* ------------------------------ עץ תיקיות ------------------------------ */
  // חיפוש בתיקיות: מוצא תיקיות (בכל עומק) ושירים
  useEffect(() => {
    const q = libFilter.trim();
    if (libTab !== 'folders' || !q) { setLibResults({ folders: [], tracks: [] }); return; }
    const t = setTimeout(async () => setLibResults(await api.searchLibrary(q)), 200);
    return () => clearTimeout(t);
  }, [libFilter, libTab]);

  // פותח את העץ עד התיקייה הנבחרת (טוען ופותח את כל התיקיות שמעליה) וגולל אליה
  const revealFolder = async (p: string) => {
    const root = roots.find((r) => p === r.path || p.startsWith(r.path + '\\') || p.startsWith(r.path + '/'));
    if (!root) return;
    const sep = p.includes('\\') ? '\\' : '/';
    const chain = [root.path];
    for (const seg of p.slice(root.path.length).split(sep).filter(Boolean)) chain.push(chain[chain.length - 1] + (chain[chain.length - 1].endsWith(sep) ? '' : sep) + seg);
    const listings = await Promise.all(chain.map(async (c) => [c, folderCache[c] ?? (await api.browseFolder(c))] as const));
    setFolderCache((c) => ({ ...c, ...Object.fromEntries(listings) }));
    setExpanded((e) => [...new Set([...e, ...chain])]);
    setLibFilter('');
    setTimeout(() => {
      const el = [...document.querySelectorAll<HTMLElement>('[data-folder-path]')].find((x) => x.dataset.folderPath === p);
      el?.scrollIntoView({ block: 'center' });
    }, 120);
  };

  const toggleFolder = async (p: string) => {
    if (expanded.includes(p)) { setExpanded((e) => e.filter((x) => x !== p)); return; }
    setExpanded((e) => [...e, p]);
    if (!folderCache[p]) {
      const l = await api.browseFolder(p);
      setFolderCache((c) => ({ ...c, [p]: l }));
    }
  };

  const playFolder = async (dir: string, shuf = false, recursive = true) => {
    const tracks = await api.getFolderTracks(dir, recursive);
    if (!tracks.length) { showToast('אין שירים בתיקייה הזו'); return; }
    playList(tracks, 0, shuf);
  };

  const queueFolder = async (dir: string) => {
    const tracks = await api.getFolderTracks(dir, true);
    if (!tracks.length) return;
    if (!queue.length) { playList(tracks); return; }
    setQueue((q) => [...q, ...tracks.map(mk)]);
    showToast(`נוספו ${tracks.length} שירים לתור`);
  };

  const removeRoot = async (rootPath: string) => {
    if (!window.confirm(isAndroid ? 'להסתיר את התיקייה מהספרייה? הקבצים עצמם לא יימחקו, ואפשר להחזיר אותם דרך "הצג את כל המוזיקה במכשיר".' : 'להסיר את התיקייה מהספרייה? הקבצים עצמם לא יימחקו.')) return;
    await api.removeRoot(rootPath);
    setExpanded((e) => e.filter((x) => x !== rootPath && !x.startsWith(rootPath)));
    await Promise.all([loadArtists(), loadPlaylists()]);
    await refreshFolders();
    await refreshDuplicates();
    showToast('התיקייה הוסרה מהספרייה');
  };

  const renderFolderNode = (f: FolderEntry, depth: number, isRoot: boolean): React.ReactNode => {
    const open = expanded.includes(f.path);
    const listing = folderCache[f.path];
    return (
      <div key={f.path}>
        <div
          data-folder-path={f.path}
          onClick={() => toggleFolder(f.path)}
          onContextMenu={(e) => {
            e.preventDefault(); e.stopPropagation();
            setContextMenu(null);
            setFolderMenu({ x: e.clientX, y: e.clientY, path: f.path, name: f.name, isRoot });
          }}
          className="group flex items-center gap-2 h-9 pl-2 rounded-md cursor-pointer hover:bg-[#1f1f1f]"
          style={{ paddingRight: 8 + depth * 14 }}
        >
          {open ? <ChevronDown size={14} className="text-[#7f7f7f] shrink-0" /> : <ChevronLeft size={14} className="text-[#7f7f7f] shrink-0" />}
          <Folder size={isRoot ? 20 : 18} className="text-[#b3b3b3] shrink-0" />
          <span className="truncate flex-1 text-sm">{f.name}</span>
          <span className="text-xs text-[#7f7f7f] group-hover:hidden">{f.track_count}</span>
          <button onClick={(e) => { e.stopPropagation(); playFolder(f.path); }} title="נגן הכול (כולל תתי־תיקיות)" className="hidden group-hover:flex w-6 h-6 rounded-full bg-[#1ed760] text-black items-center justify-center shrink-0">
            <Play size={12} fill="currentColor" />
          </button>
        </div>
        {open && listing && (
          <>
            {listing.folders.map((c) => renderFolderNode(c, depth + 1, false))}
            {listing.tracks.map((t) => (
              <div
                key={t.id}
                onClick={() => playFrom(t, listing.tracks)}
                onContextMenu={(e) => openTrackMenu(e, t)}
                className="group flex items-center gap-2 h-8 pl-2 rounded-md cursor-pointer hover:bg-[#1f1f1f]"
                style={{ paddingRight: 8 + (depth + 1) * 14 + 16 }}
              >
                <Music size={14} className={`shrink-0 ${curTrack?.id === t.id ? 'text-[#1ed760]' : 'text-[#7f7f7f]'}`} />
                <span className={`truncate text-sm ${curTrack?.id === t.id ? 'text-[#1ed760]' : 'text-[#d0d0d0]'}`}>{t.title}</span>
              </div>
            ))}
          </>
        )}
      </div>
    );
  };

  /* ---------------------- העברת שיר לאמן אחר / חדש ---------------------- */
  const doMove = async (targetId: number | null, name?: string) => {
    const t = moveFor;
    if (!t) return;
    setMoveFor(null);
    const r = await api.moveTrack(t.id, targetId, name);
    if (!r) { showToast('לא הצלחתי להעביר את השיר'); return; }
    const list = await api.getArtists();
    setArtists(list);
    const target = list.find((a) => a.id === r.artistId);
    const apply = (x: Track): Track => (x.id === t.id ? { ...x, artist_id: r.artistId, artist_name: target?.name } : x);
    setQueue((q) => q.map((i) => ({ ...i, track: apply(i.track) })));
    setHistory((h) => h.map(apply));
    if (selectedArtist) {
      if (list.some((a) => a.id === selectedArtist.id)) setViewTracks(await api.getArtistTracks(selectedArtist.id));
      else if (view === 'artist') goTo('home');
    }
    if (searchQuery.trim()) setSearchRes(await api.search(searchQuery));
    if (selectedPlaylistId !== null) setPlaylistTracks(await api.getPlaylistTracks(selectedPlaylistId));
    await Promise.all([loadPlaylists(), refreshDuplicates()]);
    showToast(`הועבר אל ${target?.name ?? 'האמן'}`);
  };

  /* --------------------------------- ניגון --------------------------------- */
  const playList = (tracks: Track[], start = 0, shuf = false) => {
    if (!tracks.length) return;
    radioSeeds.current = null;
    skippedRef.current = new Set();
    const list = shuf ? shuffleArr(tracks) : tracks;
    setQueue(list.map(mk));
    setIdx(shuf ? 0 : start);
    if (shuf) setShuffle(true);
  };

  const playArtist = async (a: Artist, shuf = false) => playList(await api.getArtistTracks(a.id), 0, shuf);

  const playFrom = (track: Track, list: Track[]) => playList(list, Math.max(0, list.findIndex((t) => t.id === track.id)));

  // רדיו מהשיר: השיר ואחריו שירים דומים לו
  const startRadio = async (t: Track) => {
    let more: Track[] = [];
    try { more = (await (window as any).electronAPI.recRadio([t.id], [t.id], [t.id, ...history.map((h) => h.id)], 25, { anchors: [t.id] })).tracks; } catch { /* ignore */ }
    for (const x of more) radioIdsRef.current.add(x.id);
    if (!more.length) { showToast('אין התאמות לשיר הזה (עוד לא נותח, או שאין שירים דומים מספיק)'); return; }
    playList([t, ...more], 0);
    radioSeeds.current = [t.id]; // playList מאפס, מחזירים את המקור
    showToast('רדיו מהשיר');
  };

  // תחנה לפי סגנון: מתחילים מאחד השירים, והתור החכם ממשיך לפי כל השירים שנבחרו לתחנה
  const startStation = async (st0: { name: string; seeds: Track[] }) => {
    const seeds = st0.seeds; if (!seeds.length) return;
    const ids = seeds.map((x) => x.id);
    let more: Track[] = [];
    try { more = (await (window as any).electronAPI.recRadio(ids, ids, [...ids, ...history.map((h) => h.id)], 25, { anchors: ids })).tracks; } catch { /* ignore */ }
    for (const x of more) radioIdsRef.current.add(x.id);
    playList([seeds[0], ...more], 0);
    radioSeeds.current = ids;
    showToast(`תחנה: ${st0.name}`);
  };

  const addToQueue = (t: Track) => {
    if (!queue.length) { playList([t]); return; }
    setQueue((q) => [...q, mk(t)]);
    showToast('נוסף לסוף התור');
  };

  const playNext = (t: Track) => {
    if (!queue.length) { playList([t]); return; }
    setQueue((q) => { const a = [...q]; a.splice(idx + 1, 0, mk(t)); return a; });
    showToast('יתנגן מיד אחרי השיר הנוכחי');
  };

  const removeFromQueue = (uid: number) => {
    const i = queue.findIndex((x) => x.uid === uid);
    if (i < 0 || i === idx) return;
    setQueue(queue.filter((x) => x.uid !== uid));
    if (i < idx) setIdx(idx - 1);
  };

  const moveItem = (from: number, to: number) => {
    if (from === to || from <= idx || to <= idx) return;
    const uid = queue[idx].uid;
    const arr = [...queue];
    const [m] = arr.splice(from, 1);
    arr.splice(to, 0, m);
    setQueue(arr);
    setIdx(arr.findIndex((x) => x.uid === uid));
  };

  const clearQueue = () => { if (curItem) { setQueue([curItem]); setIdx(0); } };

  const jumpTo = (absIndex: number) => setIdx(absIndex);

  const toggleShuffle = () => {
    const on = !shuffle;
    setShuffle(on);
    if (on && queue.length > idx + 1) setQueue([...queue.slice(0, idx + 1), ...shuffleArr(queue.slice(idx + 1))]);
  };

  const cycleRepeat = () => setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'));

  const togglePlay = () => {
    const a = audioRef.current;
    if (!a || !curItem) return;
    if (a.paused) a.play().catch(() => undefined); else a.pause();
  };

  // שירים שהתור החכם הציע: דילוג מהיר (פחות מ-30 שניות) עליהם נרשם כאות שלילי חלש למנוע
  const radioIdsRef = useRef<Set<number>>(new Set());
  // שירים שדילגת עליהם מהר בתור הזה: לא נחשבים חלק מ"מה ששמעת" כשהתור החכם מחפש המשך
  const skippedRef = useRef<Set<number>>(new Set());
  const goNext = async (user = false) => {
    const a = audioRef.current;
    if (user && curItem && a && a.currentTime < 30) {
      skippedRef.current.add(curItem.track.id);
      if (radioIdsRef.current.has(curItem.track.id)) (window as any).electronAPI.recSkip?.(curItem.track.id)?.catch?.(() => {});
    }
    if (idx < queue.length - 1) { setIdx(idx + 1); return; }
    if (repeat === 'all' && queue.length > 0) {
      if (queue.length === 1 && a) { a.currentTime = 0; a.play().catch(() => undefined); } else setIdx(0);
      return;
    }
    // תור חכם: ממשיכים אוטומטית לפי דמיון לשירי המקור; אם הם לא נותחו, חוזרים לשירים מאותם אמנים
    if (autoplay && queue.length > 0) {
      // הרחבה מוקדמת שעוד רצה (לקראת מעבר רך): מחכים לה; אם לא מצאה כלום, מנסים שוב עם הודעות
      const pending = extendP.current;
      let added = pending ? await pending : false;
      if (!added) added = await extendQueue(false);
      if (added) { setIdx(idx + 1); return; }
    }
    setIsPlaying(false);
  };

  /** מאריך את התור עם התור החכם. silent = הרחבה מוקדמת (לקראת מעבר רך): בלי הודעות. מחזיר האם נוספו שירים */
  const extendP = useRef<Promise<boolean> | null>(null);
  const extendQueue = (silent: boolean): Promise<boolean> => {
    if (extendP.current) return extendP.current;
    const p = (async () => {
      let more: Track[] = [], radioWhy = '', radioReason = '', nearest = false;
      try {
        // מקור: כל התור הזה עד עכשיו (מה שהושמע, ומה שבחרת בעצמך להמשך), בלי שירים שדילגת עליהם מהר ובלי הצעות של התור החכם שעוד לא הושמעו
        // (אחרת התור נסחף אחרי ההצעות של עצמו). המנוע משלב את האחרונים עם הפרופיל של כל התור. שירי ההתחלה של הרדיו נשמרים כעוגן
        const seeds = queue.filter((q, i) => (i <= idx || !radioIdsRef.current.has(q.track.id)) && !skippedRef.current.has(q.track.id)).map((q) => q.track.id);
        // חלון האמנים: מה שיתנגן ממש לפני השירים החדשים (סוף התור)
        const before = queue.slice(-30).map((q) => q.track.id);
        // לא יחזרו: כל מה שבתור, ומה שהושמע לאחרונה (גם מתורים קודמים)
        const exclude = [...history.slice().reverse().map((t) => t.id), ...queue.map((q) => q.track.id)];
        const r = await (window as any).electronAPI.recRadio(seeds, before, exclude, 20, { anchors: radioSeeds.current ?? [] });
        more = r.tracks;
        for (const t of more) radioIdsRef.current.add(t.id);
        if (more.length && !radioSeeds.current) radioSeeds.current = r.seeds;
        if (!more.length) { radioWhy = RADIO_WHY[r.reason as string] || (r.error ? `שגיאה: ${r.error}` : ''); radioReason = r.reason || 'error'; }
        else if (r.mode === 'nearest') nearest = true;
      } catch (e: any) { more = []; radioWhy = `שגיאה: ${String(e?.message || e)}`; radioReason = 'error'; }
      // שירים אקראיים רק כשאין למנוע על מה להתבסס (השירים האחרונים לא נותחו / אין ניתוח). כשיש מקור אבל אין התאמה - לא ממלאים בשירים אקראיים מאמנים אחרים
      if (!more.length && (radioReason === 'noSeed' || radioReason === 'noIndex')) {
        // אין המשך מתאים לפי הדמיון: שירים מגוונים משירים שנותחו (אם יש ניתוח בספרייה), בלי האמנים האחרונים ובלי אמן השיר האחרון
        const artistIds = [...new Set(queue.slice(-30).map((q) => q.track.artist_id))];
        more = await api.getRadioTracks(artistIds, queue.map((q) => q.track.id), 20, { analyzedOnly: true, lastArtistId: queue[queue.length - 1]?.track.artist_id ?? null });
        if (more.length && !silent) showToast(`אין המשך דומה מספיק${radioWhy ? ` (${radioWhy})` : ''}. מוסיף שירים מגוונים שנותחו`);
      }
      if (more.length) {
        setQueue((q) => [...q, ...more.map(mk)]);
        if (!radioWhy && !silent) showToast(nearest ? 'אין המשך דומה מאוד: נוספו השירים הקרובים ביותר מאותו סגנון' : 'התור הורחב אוטומטית עם שירים נוספים');
        return true;
      }
      if (!silent) showToast(`התור החכם לא מצא המשך${radioWhy ? `: ${radioWhy}` : ''}`);
      return false;
    })().catch(() => false);
    extendP.current = p;
    p.finally(() => { if (extendP.current === p) extendP.current = null; });
    return p;
  };

  // התור החכם מתמלא מראש: כשנשארו פחות מ-10 שירים, מוסיפים עוד ברקע (ולא רק כשמגיעים לשיר האחרון)
  const extendRef = useRef(extendQueue); extendRef.current = extendQueue;
  const topUpSig = useRef('');
  useEffect(() => {
    if (!autoplay || repeat !== 'off' || !queue.length || queue.length - idx - 1 >= 10) return;
    const sig = `${queue.length}|${idx}`;
    if (topUpSig.current === sig) return; // כבר ניסינו במצב הזה (למשל לא נמצאה התאמה): מנסים שוב רק כשמשהו משתנה
    topUpSig.current = sig;
    const t = window.setTimeout(() => { void extendRef.current(true); }, 1200);
    return () => window.clearTimeout(t);
  }, [idx, queue.length, autoplay, repeat]);

  const goPrev = () => {
    const a = audioRef.current;
    if (a && a.currentTime > 3) { a.currentTime = 0; return; }
    if (idx > 0) setIdx(idx - 1); else if (a) a.currentTime = 0;
  };

  const goNextRef = useRef(goNext); goNextRef.current = goNext;
  const togglePlayRef = useRef(togglePlay); togglePlayRef.current = togglePlay;
  const goPrevRef = useRef(goPrev); goPrevRef.current = goPrev;
  const curUidRef = useRef<number | undefined>(undefined); curUidRef.current = curItem?.uid;

  // מעקב האזנה: כמה שניות השיר הושמע בפועל (בלי קפיצות), נרשם כשעוברים לשיר אחר. משמש לדף הבית וללמידת הטעם
  const listen = useRef<{ id?: number; secs: number; last: number; dur: number }>({ secs: 0, last: -1, dur: 0 });
  const flushListen = () => {
    const l = listen.current;
    if (l.id != null && l.secs > 1) (api as any).recordPlay?.(l.id, l.secs, l.dur > 0 ? Math.min(1, l.secs / l.dur) : 0)?.catch?.(() => {});
    listen.current = { secs: 0, last: -1, dur: 0 };
  };
  useEffect(() => {
    flushListen();
    listen.current.id = curItem?.track.id;
    homeAt.current = 0; // דף הבית יתעדכן בכניסה הבאה
  }, [curItem?.uid]);
  useEffect(() => {
    const a = audioRef.current; if (!a) return;
    const h = () => {
      const l = listen.current, t = a.currentTime;
      if (!a.paused && l.last >= 0) { const d = t - l.last; if (d > 0 && d < 1.5) l.secs += d; }
      l.last = t;
      if (Number.isFinite(a.duration)) l.dur = a.duration;
    };
    const off = () => flushListen();
    a.addEventListener('timeupdate', h); window.addEventListener('pagehide', off);
    return () => { a.removeEventListener('timeupdate', h); window.removeEventListener('pagehide', off); };
  }, []);

  // דף הבית "חי": המשך להאזין, הכי מושמעים, מזמן לא שמעת, תחנות לפי סגנון
  type HomeData = { recent: Track[]; most: Track[]; forgotten: Track[]; stations: { name: string; count: number; artists: number; seeds: Track[] }[] };
  const [home, setHome] = useState<HomeData | null>(null);
  const homeAt = useRef(0);
  useEffect(() => {
    if (view !== 'home' || !(api as any).homeData || Date.now() - homeAt.current < 30000) return;
    homeAt.current = Date.now();
    (api as any).homeData().then(setHome).catch(() => {});
  }, [view, page, artists.length]);

  // טיימר שינה: אחרי זמן שנבחר (או בסוף השיר) המוזיקה נחלשת לאט ונעצרת
  const [sleepAt, setSleepAt] = useState<number | 'end' | null>(null);
  const [sleepMenu, setSleepMenu] = useState(false);
  const [, setSleepTick] = useState(0);
  const sleepFade = useRef<number | undefined>(undefined);
  const stopForSleep = () => {
    const a = audioRef.current; if (!a) { setSleepAt(null); return; }
    const v0 = a.volume, t0 = performance.now();
    window.clearInterval(sleepFade.current);
    sleepFade.current = window.setInterval(() => {
      const k = Math.min(1, (performance.now() - t0) / 8000);
      a.volume = Math.max(0, v0 * (1 - k));
      if (k >= 1) { window.clearInterval(sleepFade.current); a.pause(); a.volume = targetVolRef.current(); showToastRef.current('טיימר השינה עצר את הנגינה'); }
    }, 100);
    setSleepAt(null);
  };
  useEffect(() => {
    if (typeof sleepAt !== 'number') return;
    const t = window.setInterval(() => { if (Date.now() >= sleepAt) stopForSleep(); else setSleepTick((x) => x + 1); }, 5000);
    return () => window.clearInterval(t);
  }, [sleepAt]);
  const sleepLeft = typeof sleepAt === 'number' ? Math.max(1, Math.ceil((sleepAt - Date.now()) / 60000)) : null;

  // תמונת האלבום של השיר המתנגן (מהקובץ או מהתיקייה), ואם אין - תמונת האמן
  const artCache = useRef(new Map<string, string>());
  const [curArt, setCurArt] = useState<string | null>(null);
  useEffect(() => {
    const p = curItem?.track.file_path, nx = queue[idx + 1]?.track.file_path;
    if (!p || !(api as any).trackArt) { setCurArt(null); return; }
    const c = artCache.current;
    setCurArt(c.get(p) || null);
    const need = [p, nx].filter((x): x is string => !!x && !c.has(x));
    if (!need.length) return;
    let dead = false;
    (api as any).trackArt(need).then((r: Record<string, string>) => {
      for (const k of need) c.set(k, r?.[k] || '');
      if (c.size > 500) { const first = c.keys().next().value; if (first) c.delete(first); }
      if (!dead) setCurArt(c.get(p) || null);
    }).catch(() => {});
    return () => { dead = true; };
  }, [curItem?.uid, queue[idx + 1]?.uid]);
  /** התמונה שמוצגת לשיר המתנגן */
  const nowImg = curArt || imgOf(curArtist);
  // ההתראה של הטלפון מתעדכנת כשהתמונה נטענת
  useEffect(() => { pushNativeRef.current?.(); }, [curArt]);

  // זרימה (מהניתוח): התחלה וסוף אמיתיים ותחילת הדעיכה, לשיר הנוכחי ולבא אחריו (נטען מראש)
  type FlowInfo = { start: number; end: number; fade: number; bpm: number; conf: number } | null;
  const flowRef = useRef(new Map<number, FlowInfo>());
  const fetchFlow = async (ids: number[]) => {
    const need = ids.filter((id) => id != null && !flowRef.current.has(id));
    if (!need.length || !(api as any).recFlow) return;
    need.forEach((id) => flowRef.current.set(id, null));
    try { const r = await (api as any).recFlow(need); for (const [k, v] of Object.entries(r || {})) flowRef.current.set(Number(k), v as FlowInfo); } catch { /* בלי */ }
    if (flowRef.current.size > 3000) flowRef.current.clear();
  };
  const flowOfId = (id?: number): FlowInfo => (id != null ? flowRef.current.get(id) ?? null : null);
  /** הסוף האמיתי (בלי שקט בסוף) */
  const tailOf = (a: HTMLAudioElement): number => {
    const d = a.duration, f = smartXf ? flowOfId(curItem?.track.id) : null;
    if (!Number.isFinite(d)) return d;
    return f && f.end > 10 && f.end < d - 0.3 && f.end > d - 30 ? f.end + 0.05 : d;
  };
  // דילוג על השקט שבהתחלה (רק כשהשיר מתחיל מההתחלה)
  const skipLead = (a: HTMLAudioElement, id: number) => {
    const f = smartXf ? flowOfId(id) : null;
    if (!f || !(f.start > 0.4 && f.start < 20) || a.currentTime >= 0.5) return;
    a.currentTime = f.start - 0.05;
    // אם הקובץ עוד לא מוכן לקפיצה, מנסים שוב רגע אחר כך
    window.setTimeout(() => { if (a.currentTime < 0.5 && curItemRef.current?.track.id === id) a.currentTime = f.start - 0.05; }, 400);
  };
  useEffect(() => {
    const id = curItem?.track.id, nx = queue[idx + 1]?.track.id;
    void fetchFlow([id, nx].filter((x): x is number => x != null));
  }, [curItem?.uid, queue[idx + 1]?.uid]);

  // טעינת השיר הנוכחי - תלוי רק במזהה הפריט, כך שהוספה/סידור של התור לא מאתחלים את השיר
  useEffect(() => {
    const a = audioRef.current;
    if (!a || !curItem) return;
    setDuration(curItem.track.duration || 0);
    a.src = mediaUrl(curItem.track.file_path);
    const tid = curItem.track.id;
    const onMeta = () => { if (flowRef.current.has(tid) && flowRef.current.get(tid) !== null) skipLead(a, tid); else void fetchFlow([tid]).then(() => skipLead(a, tid)); };
    a.addEventListener('canplay', onMeta, { once: true });
    a.play().catch((e) => console.error('Playback error', e));
    setHistory((h) => [curItem.track, ...h.filter((t) => t.id !== curItem.track.id)].slice(0, 50));
  }, [curItem?.uid]);

  // עוצמה + נרמול (ReplayGain). fadeMul = מכפיל זמני בזמן מעבר רך
  const targetVolRef = useRef<() => number>(() => 1);
  targetVolRef.current = () => {
    const gain = normalize && curTrack?.replay_gain != null ? Math.min(1, Math.pow(10, curTrack.replay_gain / 20)) : 1;
    return muted ? 0 : Math.max(0, Math.min(1, volume * gain));
  };
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    a.volume = targetVolRef.current() * fadeMul.current;
  }, [volume, muted, normalize, curItem?.uid]);

  // מעבר רך: נגן "צל" ממשיך את סוף השיר הנוכחי ונחלש, והנגן הראשי עובר לשיר הבא ומתחזק. כך שאר הנגן נשאר עם נגן אחד.
  // הקפיצה בתחילת המעבר: הצל התחיל לנגן מהמיקום שהיה לפני שהטעינה שלו הסתיימה (באיחור של עשרות עד מאות מילישניות),
  // ולרגע שני הנגנים נשמעו יחד. עכשיו הצל מתחיל בשקט כמה שניות קודם, "מדביק" את הנגן הראשי בשינוי קטן של המהירות
  // (לא נשמע, כי הוא בעוצמה 0), ורק כשהם מסונכרנים (עד 20 מילישניות) הוא מקבל את העוצמה והראשי עובר לשיר הבא, באותו רגע
  const XF_SYNC_SECS = 3, XF_SYNC_OK = 0.02;
  const xf = useRef<{ uid?: number; prefetched?: number; ghost?: HTMLAudioElement | null; timer?: number }>({});
  const endFade = () => {
    const x = xf.current;
    if (x.timer) window.clearInterval(x.timer);
    x.timer = undefined;
    if (x.ghost) { try { x.ghost.pause(); x.ghost.removeAttribute('src'); x.ghost.load(); } catch { /* ignore */ } x.ghost = null; }
    fadeMul.current = 1;
    const a = audioRef.current; if (a) a.volume = targetVolRef.current();
  };
  /** fadeSecs = אורך המעבר. מתחיל XF_SYNC_SECS לפני כן (סנכרון שקט), והמעבר עצמו מתחיל כשנשארו fadeSecs */
  const startCrossfade = (a: HTMLAudioElement, fadeSecs: number, tail: number) => {
    const g = new Audio();
    g.preload = 'auto';
    g.src = a.currentSrc || a.src;
    g.volume = 0;
    xf.current.ghost = g;
    const alive = () => xf.current.ghost === g;
    // שלב 2: הצל מקבל את העוצמה ברגע אחד, הראשי עובר לשיר הבא ומתחזק
    const handover = () => {
      if (!alive()) return;
      if (xf.current.timer) window.clearInterval(xf.current.timer);
      g.playbackRate = 1;
      const v0 = a.volume;
      g.volume = v0; a.volume = 0; fadeMul.current = 0;
      goNextRef.current(false);
      const t0 = performance.now(), dur = Math.max(1, fadeSecs) * 1000;
      xf.current.timer = window.setInterval(() => {
        const k = Math.min(1, (performance.now() - t0) / dur);
        // עקומת עוצמה שווה: הסכום נשמע אחיד לאורך המעבר
        g.volume = Math.max(0, v0 * Math.cos((k * Math.PI) / 2));
        fadeMul.current = Math.sin((k * Math.PI) / 2);
        const m = audioRef.current; if (m) m.volume = targetVolRef.current() * fadeMul.current;
        if (k >= 1 || g.ended) endFade();
      }, 50);
    };
    // שלב 1: סנכרון שקט
    const go = () => {
      if (!alive()) return;
      g.currentTime = Math.min(a.currentTime + 0.15, Math.max(0, (a.duration || 0) - 0.1));
      g.play().then(() => {
        if (!alive()) return;
        const t0 = performance.now();
        xf.current.timer = window.setInterval(() => {
          if (!alive()) return;
          const left = tail - a.currentTime;
          const drift = a.currentTime - g.currentTime; // חיובי: הצל מאחור
          const synced = Math.abs(drift) < XF_SYNC_OK;
          g.playbackRate = synced ? 1 : drift > 0 ? Math.min(1.5, 1 + Math.max(0.01, drift * 2)) : Math.max(0.6, 1 - Math.max(0.01, -drift * 2));
          // מעבירים כשמסונכרנים והגיע הזמן; ואם הסנכרון לא מצליח (מכשיר איטי) - בכל זאת, כדי לא לפספס את סוף השיר
          if ((synced && left <= fadeSecs + 0.1) || left <= Math.max(0.3, fadeSecs - 0.5) || performance.now() - t0 > (XF_SYNC_SECS + fadeSecs) * 1000) handover();
        }, 15);
      }).catch(() => endFade());
    };
    if (g.readyState >= 1) go(); else g.addEventListener('loadedmetadata', go, { once: true });
    g.addEventListener('error', () => endFade(), { once: true });
  };
  const xfTick = useRef(() => {});
  xfTick.current = () => {
    const a = audioRef.current, x = xf.current;
    if (!a || !curItem || repeat === 'one' || a.paused || sleepAt === 'end') return; // טיימר "סוף השיר": בלי מעבר לשיר הבא
    const d = a.duration;
    if (!Number.isFinite(d)) return;
    const tail = tailOf(a);
    // בלי מעבר רך: שקט ארוך בסוף השיר מדולג (עוברים לבא כשהצליל נגמר)
    if (crossfade <= 0) {
      if (tail < d - 1 && a.currentTime >= tail && x.uid !== curItem.uid) { x.uid = curItem.uid; handleEndedRef.current(); }
      return;
    }
    if (d < crossfade * 3 + 10) return;
    const left = tail - a.currentTime;
    // מעבר חכם: אם השיר דועך בסוף, המעבר מתחיל בתחילת הדעיכה (עד 12 שניות)
    const f = smartXf ? flowOfId(curItem.track.id) : null;
    const natural = f && f.fade < f.end - 1.5 && Math.abs(f.end + 0.05 - tail) < 0.5 ? f.end - f.fade : 0;
    const len = natural > crossfade ? Math.min(12, natural) : crossfade;
    // התור החכם: מרחיבים מעט לפני הסוף, כדי שיהיה שיר הבא למעבר
    if (left < len + 15 && idx >= queue.length - 1 && autoplay && repeat === 'off' && x.prefetched !== curItem.uid) { x.prefetched = curItem.uid; void extendQueue(true); }
    if (left > len + XF_SYNC_SECS || x.uid === curItem.uid || x.ghost) return;
    if (!(idx < queue.length - 1 || (repeat === 'all' && queue.length > 1))) return;
    x.uid = curItem.uid;
    startCrossfade(a, Math.min(len, Math.max(1, left - XF_SYNC_SECS)), tail);
  };
  useEffect(() => {
    const a = audioRef.current; if (!a) return;
    const h = () => xfTick.current();
    const p = () => { if (xf.current.ghost) endFade(); }; // השהיה באמצע מעבר: מסיימים מיד
    a.addEventListener('timeupdate', h); a.addEventListener('pause', p);
    return () => { a.removeEventListener('timeupdate', h); a.removeEventListener('pause', p); };
  }, []);

  // מקשי מדיה של מערכת ההפעלה
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    ms.metadata = curTrack
      ? new MediaMetadata({
          title: curTrack.title,
          artist: curArtist?.name || curTrack.artist_name || '',
          album: curTrack.album,
          artwork: nowImg ? [{ src: mediaUrl(nowImg), sizes: '512x512' }] : [],
        })
      : null;
    // נגן/השהה מפורשים (לא החלפה): מקש "נגן" כשכבר מתנגן לא יעצור את השיר
    ms.setActionHandler('play', () => { const a = audioRef.current; if (a && a.paused && a.src) a.play().catch(() => undefined); });
    ms.setActionHandler('pause', () => { const a = audioRef.current; if (a && !a.paused) a.pause(); });
    ms.setActionHandler('nexttrack', () => goNextRef.current(true));
    ms.setActionHandler('previoustrack', () => goPrevRef.current());
  }, [curItem?.uid, curArtist?.image_path, showImg, nowImg]);

  // צבע רקע למסך הנגינה הגדול - ממוצע צבעי התמונה (האלבום או האמן)
  useEffect(() => {
    const p = nowImg;
    if (!p) { setNowColor('#3a3a3a'); return; }
    let dead = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 8;
        const x = c.getContext('2d')!;
        x.drawImage(img, 0, 0, 8, 8);
        const d = x.getImageData(0, 0, 8, 8).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
        const f = 0.62 / n;
        if (!dead) setNowColor(`rgb(${Math.round(r * f)}, ${Math.round(g * f)}, ${Math.round(b * f)})`);
      } catch { if (!dead) setNowColor('#3a3a3a'); }
    };
    img.onerror = () => { if (!dead) setNowColor('#3a3a3a'); };
    img.src = mediaUrl(p);
    return () => { dead = true; };
  }, [curArtist?.image_path, showImg]);

  // רווח = ניגון/השהיה
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.code === 'Escape') { setShowNow(false); setMoveFor(null); setMergeFor(null); setStyleFor(null); setFolderMenu(null); setArtistMenu(null); }
      if (e.code === 'Space' && tag !== 'INPUT' && tag !== 'TEXTAREA') { e.preventDefault(); togglePlayRef.current(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleEnded = () => {
    const a = audioRef.current;
    if (sleepAt === 'end') { setSleepAt(null); showToast('טיימר השינה עצר את הנגינה בסוף השיר'); return; }
    if (repeat === 'one' && a) { a.currentTime = 0; a.play().catch(() => undefined); return; }
    goNext();
  };
  const handleEndedRef = useRef(handleEnded); handleEndedRef.current = handleEnded;

  // שגיאות ברצף (למשל כונן שנותק): אחרי כמה שירים שלא נוגנו עוצרים, במקום לדלג בלי סוף על כל התור
  const audioErrRun = useRef(0);
  const MAX_AUDIO_ERRORS = 5;
  const handleAudioError = () => {
    audioErrRun.current++;
    if (audioErrRun.current >= MAX_AUDIO_ERRORS) {
      audioErrRun.current = 0;
      setIsPlaying(false);
      showToast(`${MAX_AUDIO_ERRORS} שירים ברצף לא נוגנו, הנגינה נעצרה. ייתכן שהכונן או התיקייה לא זמינים`);
      return;
    }
    showToast('לא ניתן לנגן את הקובץ הזה');
    const uid = curUidRef.current;
    setTimeout(() => { if (curUidRef.current === uid) goNextRef.current(); }, 1200);
  };

  const seek = (v: number) => { if (audioRef.current) audioRef.current.currentTime = v; };

  const exportM3U = async (tracks: Track[], name: string) => {
    const p = await api.exportM3U(tracks.map((t) => t.id), name);
    if (p) showToast('הפלייליסט נשמר');
  };

  /** פותח את תפריט השיר: מלחיצה ימנית במקום העכבר, ומכפתור שלוש הנקודות מתחת לכפתור */
  const openMenuAt = (e: React.MouseEvent, track: Track, uid?: number) => {
    e.preventDefault(); e.stopPropagation();
    setFolderMenu(null);
    const fromBtn = e.type === 'click';
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setContextMenu({ x: fromBtn ? Math.max(8, r.left) : e.clientX, y: fromBtn ? r.bottom + 4 : e.clientY, track, uid });
  };
  const toggleLike = async (track: Track) => {
    const on = await (window as any).electronAPI.recToggleLike(track.id);
    if (curItemRef.current?.track.id === track.id) setCurLiked(!!on);
    showToast(on ? 'נוסף ל"אהבתי"' : 'הוסר מ"אהבתי"');
  };
  /** "פחות אהוב" על שיר או אמן: יוצא מהתור (ומדולג אם הוא מתנגן), והדירוג שלו במנוע ההמלצות יורד קצת */
  const markDislike = async (kind: 'track' | 'artist', track: Track) => {
    const id = kind === 'track' ? track.id : track.artist_id;
    const on = await (window as any).electronAPI.recToggleDislike(kind, id);
    if (!on) { showToast('בוטל "פחות אהוב"'); return; }
    const match = (q: QItem) => (kind === 'track' ? q.track.id === track.id : q.track.artist_id === track.artist_id);
    const cur = queue[idx];
    const nq = queue.filter((q, i) => i === idx || i < idx || !match(q));
    const curGone = !!cur && match(cur);
    setQueue(nq);
    if (curGone) {
      if (nq.length > idx + 1) setIdx(idx + 1); else setTimeout(() => goNextRef.current(), 0);
    }
    if (curItemRef.current?.track.id === track.id || (kind === 'artist' && cur && match(cur))) setCurLiked(false);
    showToast(kind === 'track' ? 'השיר הוצא מהתור ויופיע פחות' : 'שירי האמן הוצאו מהתור ויופיעו פחות');
  };

  /* ---------------- תפריט השיר: התיקייה, פתח באמצעות, ניתוח ---------------- */
  const dirOf = (p: string) => p.slice(0, Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')));
  /** התיקייה של השיר בסייר התיקיות של הנגן (בטלפון: בדף הספרייה) */
  const openTrackFolderInApp = async (t: Track) => {
    setLibTab('folders');
    if (isAndroid || window.innerWidth < 768) { setShowNow(false); setShowQueue(false); setPage('library'); }
    await revealFolder(dirOf(t.file_path));
  };
  /** במחשב: הסייר של חלונות עם הקובץ מסומן. בטלפון: סייר הקבצים של המערכת, ואם אין כזה שיודע לפתוח תיקייה - בנגן */
  const showTrackInFolder = async (t: Track) => {
    let ok = false;
    try { ok = !!(await (api as any).showInFolder?.(t.file_path)); } catch { ok = false; }
    if (ok) return;
    if (isAndroid) { showToast('סייר הקבצים לא פתח את התיקייה, פותח אותה בנגן'); await openTrackFolderInApp(t); }
    else showToast('הקובץ לא נמצא');
  };
  const openTrackWith = async (t: Track, share = false) => {
    try {
      const ok = share ? await (api as any).shareTrack?.(t.file_path, t.id) : await (api as any).openWith?.(t.file_path, t.id);
      if (!ok) showToast('לא הצלחתי לפתוח את הקובץ');
    } catch (e: any) { showToast(String(e?.message || e)); }
  };
  /** מחיקת שיר מהמכשיר: במחשב לסל המיחזור, בטלפון לצמיתות (אחרי אישור של אנדרואיד). אחר כך השיר יוצא מכל מקום בנגן */
  /** שירים שנמחקו: יוצאים מהתור (אם אחד מהם מתנגן - עוברים לבא), מהרשימות, מההיסטוריה ומהחיפוש */
  const removeTracksFromUi = (ids: Set<number>) => {
    const gone = (x: Track) => !ids.has(x.id);
    const before = queue.slice(0, idx).filter((q) => ids.has(q.track.id)).length;
    const curGone = !!queue[idx] && ids.has(queue[idx].track.id);
    const nq = queue.filter((q) => !ids.has(q.track.id));
    if (curGone) { const a = audioRef.current; if (a) { a.pause(); a.removeAttribute('src'); } }
    setQueue(nq);
    if (!nq.length) { setIdx(0); setIsPlaying(false); }
    else if (curGone && idx - before >= nq.length) { setIdx(nq.length - 1); setIsPlaying(false); }
    else setIdx(idx - before);
    setViewTracks((v) => v.filter(gone));
    setPlaylistTracks((v) => v.filter(gone));
    setHistory((v) => v.filter(gone));
    setSearchRes((r0) => ({ ...r0, tracks: r0.tracks.filter(gone) }));
    setLibResults((r0) => ({ ...r0, tracks: r0.tracks.filter(gone) }));
    setFolderCache((c) => Object.fromEntries(Object.entries(c).map(([k, v]) => { const n0 = v.tracks.filter((x) => ids.has(x.id)).length; return [k, n0 ? { ...v, tracks: v.tracks.filter(gone), total_tracks: Math.max(0, v.total_tracks - n0) } : v]; })));
  };
  // כפילויות: חיפוש, בחירה (הכול חוץ מהמומלץ להשאיר) ומחיקה מהמכשיר
  type DupGroupUi = { reason: 'name' | 'sound' | 'both'; keep: number; tracks: (Track & { size?: number | null })[] };
  const [dupes, setDupes] = useState<DupGroupUi[] | null>(null);
  const [dupSel, setDupSel] = useState<Set<number>>(new Set());
  const [dupBusy, setDupBusy] = useState<string>('');
  const findDupes = async () => {
    setDupBusy('מחפש…');
    try {
      const g: DupGroupUi[] = await (api as any).findDuplicates();
      setDupes(g);
      setDupSel(new Set(g.flatMap((x) => x.tracks.filter((t) => t.id !== x.keep).map((t) => t.id))));
    } catch (e: any) { showToast(String(e?.message || e)); }
    finally { setDupBusy(''); }
  };
  const deleteDupes = async () => {
    const ids = [...dupSel];
    if (!ids.length) return;
    if (!window.confirm(isAndroid ? `למחוק ${ids.length} קבצים כפולים מהטלפון?\nהקבצים יימחקו לצמיתות (אנדרואיד יבקש אישור).` : `להעביר ${ids.length} קבצים כפולים לסל המיחזור?`)) return;
    const done = new Set<number>();
    for (let k = 0; k < ids.length; k++) {
      setDupBusy(`מוחק ${k + 1}/${ids.length}…`);
      try { const r = await (api as any).deleteTrack(ids[k]); if (r?.deleted) done.add(ids[k]); else if (r?.cancelled) break; } catch { /* ממשיכים */ }
    }
    setDupBusy('');
    if (done.size) { removeTracksFromUi(done); loadArtists(); }
    setDupes((g) => (g || []).map((x) => ({ ...x, tracks: x.tracks.filter((t) => !done.has(t.id)) })).filter((x) => x.tracks.length >= 2));
    setDupSel((s0) => new Set([...s0].filter((id) => !done.has(id))));
    showToast(done.size ? `נמחקו ${done.size} קבצים כפולים` : 'לא נמחק כלום');
  };

  const deleteTrackFromDevice = async (t: Track) => {
    const msg = isAndroid ? `למחוק את "${t.title}" מהטלפון?\nהקובץ יימחק לצמיתות.` : `למחוק את "${t.title}" מהמחשב?\nהקובץ יועבר לסל המיחזור.`;
    if (!window.confirm(msg)) return;
    let r: any;
    try { r = await (api as any).deleteTrack(t.id); } catch (e: any) { showToast(`המחיקה נכשלה: ${String(e?.message || e)}`); return; }
    if (!r?.deleted) { if (!r?.cancelled) showToast(`המחיקה נכשלה${r?.error ? `: ${r.error}` : ''}`); return; }
    removeTracksFromUi(new Set([t.id]));
    loadArtists();
    showToast(isAndroid ? 'השיר נמחק מהטלפון' : 'השיר הועבר לסל המיחזור');
  };
  const analyzeTrack = async (t: Track) => {
    const a = (window as any).electronAPI;
    try {
      if (isAndroid) { const r = await a.recAnalyzeOne(t.id); showToast(r?.message || ''); return; }
      showToast('מנתח את השיר…');
      const r = await a.recScanOne(t.id);
      showToast(r?.ok ? 'השיר נותח, ועכשיו הוא חלק מהתור החכם' : `הניתוח נכשל${r?.error ? `: ${r.error}` : ''}`);
    } catch (e: any) { showToast(String(e?.message || e)); }
  };

  const openTrackMenu = (e: React.MouseEvent, track: Track) => {
    e.preventDefault(); e.stopPropagation();
    setFolderMenu(null);
    setContextMenu({ x: e.clientX, y: e.clientY, track });
  };

  /* ------------------------------ נגזרות לתצוגה ------------------------------ */
  const lf = libFilter.trim().toLowerCase();
  const filteredPlaylists = lf ? playlists.filter((p) => p.name.toLowerCase().includes(lf)) : playlists;
  const filteredRoots = lf ? roots.filter((r) => r.name.toLowerCase().includes(lf)) : roots;
  const coverArtists = (p: Playlist) => p.artist_ids.map((id) => artistsById.get(id)).filter(Boolean) as Artist[];
  const selPl = playlists.find((p) => p.id === selectedPlaylistId) || null;
  const plArtists = selPl ? coverArtists(selPl) : [];
  const upcoming = queue.slice(idx + 1);
  // תור ארוך (למשל מיקס מכל הספרייה): מציגים 80 ראשונים ומוסיפים עוד בגלילה, כדי שפתיחת התור תהיה מיידית
  const [queueShow, setQueueShow] = useState(80);
  useEffect(() => { if (showQueue) setQueueShow(80); }, [showQueue]);
  const queueMoreRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = queueMoreRef.current; if (!el) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setQueueShow((n) => n + 150); }, { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  });
  const VolIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  /* ------------------------------- רכיבי משנה ------------------------------- */
  const renderArtistCard = (artist: Artist, selectable?: boolean) => {
    const sel = mixSelected.includes(artist.id);
    return (
      <div
        key={artist.id}
        onContextMenu={(e) => { e.preventDefault(); setArtistMenu({ x: e.clientX, y: e.clientY, artist }); }}
        onClick={() => (selectable ? setMixSelected((p) => (p.includes(artist.id) ? p.filter((x) => x !== artist.id) : [...p, artist.id])) : openArtist(artist))}
        className={`group relative ${artistSize === 'normal' ? 'p-4' : artistSize === 'small' ? 'p-2.5' : 'p-1.5'} rounded-lg cursor-pointer transition bg-[#181818] hover:bg-[#282828] ${sel ? 'ring-2 ring-[#1ed760]' : ''}`}
      >
        <div className={`relative ${artistSize === 'normal' ? 'mb-4' : 'mb-1.5'}`}>
          <ArtistImg artist={artist} className="w-full aspect-square rounded-full shadow-[0_8px_24px_rgba(0,0,0,0.5)]" />
          {selectable ? (
            sel && <div className="absolute top-1 right-1 bg-[#1ed760] text-black rounded-full p-1"><Check size={16} strokeWidth={3} /></div>
          ) : (
            <button
              onClick={(e) => { e.stopPropagation(); playArtist(artist); }}
              className={`absolute bottom-1 left-1 ${artistSize === 'normal' ? 'w-12 h-12' : 'w-8 h-8'} rounded-full bg-[#1ed760] text-black flex items-center justify-center shadow-xl opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105 transition-all`}
            >
              <Play size={artistSize === 'normal' ? 22 : 14} fill="currentColor" />
            </button>
          )}
        </div>
        <div className={`font-bold text-white ${artistSize === 'normal' ? 'truncate' : artistSize === 'small' ? 'truncate text-sm' : 'text-[11px] leading-tight line-clamp-2 break-words'}`}>{artist.name}</div>
        {artistSize !== 'tiny' && <div className={`${artistSize === 'normal' ? 'text-sm mt-1' : 'text-xs'} text-[#b3b3b3] truncate`}>{artistSize === 'normal' ? 'אמן' : ''}{artist.track_count ? `${artistSize === 'normal' ? ' • ' : ''}${artist.track_count} שירים` : ''}</div>}
      </div>
    );
  };

  const gridCls = 'grid';
  const gridStyle = { gap: AS.gap, gridTemplateColumns: `repeat(auto-fill,minmax(${AS.min}px,1fr))` };

  /** דף ההגדרות (במחשב בתוך האזור המרכזי, בטלפון כשכבה מעל הדף הנוכחי) */
  const renderSettings = () => (
            <div className="p-3 sm:p-6 max-w-[760px] mx-auto space-y-4 pb-10">
              <h1 className="text-2xl sm:text-3xl font-black">הגדרות</h1>
              <div className="flex flex-wrap gap-2 text-sm">
                {[['set-play', 'נגינה'], ['set-view', 'תצוגה'], ['set-manage', 'ניהול'], ['set-sync', 'סנכרון'], ['set-smart', 'תור חכם'], ...(isAndroid ? [['set-analysis', 'ניתוח שירים']] : [])].map(([id, l]) => (
                  <button key={id} onClick={() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })} className="px-3 py-1.5 rounded-full bg-[#2a2a2a] hover:bg-[#333]">{l}</button>
                ))}
              </div>
              <section id="set-play" className="bg-[#181818] rounded-xl p-4 text-sm">
                <div className="font-bold text-base mb-1">נגינה</div>
                <label className="flex items-center justify-between gap-3 py-2.5 border-b border-white/5 cursor-pointer" title="מיישר עוצמה בין שירים לפי תגיות ReplayGain">
                  <span>נרמול עוצמת שמע</span>
                  <input type="checkbox" checked={normalize} onChange={(e) => setNormalize(e.target.checked)} className="accent-[#1ed760] w-4 h-4 shrink-0" />
                </label>
                <label className="flex items-center justify-between gap-3 py-2.5 border-b border-white/5 cursor-pointer">
                  <span>המשך אוטומטי כשהתור נגמר (תור חכם)</span>
                  <input type="checkbox" checked={autoplay} onChange={(e) => setAutoplay(e.target.checked)} className="accent-[#1ed760] w-4 h-4 shrink-0" />
                </label>
                <div className="flex items-center justify-between gap-3 py-2.5 border-b border-white/5" title="סוף השיר נחלש בזמן שהשיר הבא מתחזק (בשניות)">
                  <span>מעבר רך (שניות)</span>
                  <div className="flex gap-1">
                    {[0, 3, 6, 10].map((v) => (
                      <button key={v} onClick={() => setCrossfade(v)} className={`px-2.5 py-0.5 rounded-full text-xs transition ${crossfade === v ? 'bg-white text-black font-bold' : 'bg-white/10 hover:bg-white/20'}`}>{v === 0 ? 'כבוי' : v}</button>
                    ))}
                  </div>
                </div>
                <label className="flex items-center justify-between gap-3 py-2.5 border-b border-white/5 cursor-pointer" title="לפי הניתוח: המעבר מתחיל כשהשיר מתחיל לדעוך, ושקט בתחילת שיר ובסופו מדולג">
                  <span>מעבר חכם (לפי הסוף האמיתי והדעיכה של השיר)</span>
                  <input type="checkbox" checked={smartXf} onChange={(e) => setSmartXf(e.target.checked)} className="accent-[#1ed760] w-4 h-4 shrink-0" />
                </label>
                {isAndroid && (
                  <label className="flex items-center justify-between gap-3 py-2.5 cursor-pointer" title="לחיצה ארוכה: עוצמה למעלה = השיר הבא, למטה = הקודם. כשהאפליקציה פתוחה על המסך">
                    <span>לחיצה ארוכה על עוצמה מעבירה שיר</span>
                    <input type="checkbox" checked={volumeSkip} onChange={async (e) => setVolumeSkip(!!(await K?.setVolumeSkip?.(e.target.checked)))} className="accent-[#1ed760] w-4 h-4 shrink-0" />
                  </label>
                )}
              </section>
              <section id="set-view" className="bg-[#181818] rounded-xl p-4 text-sm">
                <div className="font-bold text-base mb-1">תצוגה</div>
                <div className="flex items-center justify-between gap-3 py-2.5 border-b border-white/5">
                  <span>גודל אמנים</span>
                  <div className="flex gap-1">
                    {(['normal', 'small', 'tiny'] as const).map((v) => (
                      <button key={v} onClick={() => setArtistSize(v)} className={`px-2.5 py-0.5 rounded-full text-xs transition ${artistSize === v ? 'bg-white text-black font-bold' : 'bg-white/10 hover:bg-white/20'}`}>{v === 'normal' ? 'רגיל' : v === 'small' ? 'קטן' : 'זעיר'}</button>
                    ))}
                  </div>
                </div>
                <label className="flex items-center justify-between gap-3 py-2.5 cursor-pointer" title={isAndroid ? 'מתמונה בתיקיית השירים (folder.jpg, cover.jpg, תמונה בשם האמן) או מהתמונה שבתוך קובץ השיר' : undefined}>
                  <span>הצג תמונות אמנים</span>
                  <input type="checkbox" checked={showImg} onChange={(e) => setShowImg(e.target.checked)} className="accent-[#1ed760] w-4 h-4 shrink-0" />
                </label>
              </section>
              <section id="set-manage" className="bg-[#181818] rounded-xl p-2 text-sm">
                <div className="font-bold text-base mb-1 px-2 pt-2">ספרייה וניהול</div>
                <button className="w-full text-right px-2 py-2.5 rounded-md hover:bg-white/10 flex items-center gap-3" onClick={() => goTo('improve')}>
                  <Sparkles size={16} className="text-[#b3b3b3]" /> שיפור זיהוי אמנים
                  {dupGroups.length > 0 && <span className="bg-[#1ed760] text-black rounded-full px-1.5 text-[10px] font-bold">{dupGroups.length}</span>}
                </button>
                <button className="w-full text-right px-2 py-2.5 rounded-md hover:bg-white/10 flex items-center gap-3" onClick={() => setQuickTag(true)}>
                  <Sparkles size={16} className="text-[#b3b3b3]" /> סימון סגנונות לאמנים
                </button>
                <button disabled={!!dupBusy} className="w-full text-right px-2 py-2.5 rounded-md hover:bg-white/10 flex items-center gap-3 disabled:opacity-50" onClick={findDupes}>
                  <Copy size={16} className="text-[#b3b3b3]" /> מצא שירים כפולים {dupBusy && !dupes && <Loader2 size={14} className="animate-spin" />}
                </button>
                {artists.length > 0 && !isAndroid && (
                  <button disabled={isFetchingCovers} className="w-full text-right px-2 py-2.5 rounded-md hover:bg-white/10 flex items-center gap-3 disabled:opacity-50" onClick={() => handleFetchCovers()}>
                    <ImageDown size={16} className="text-[#b3b3b3]" /> הורד תמונות אמנים {isFetchingCovers && <Loader2 size={14} className="animate-spin" />}
                  </button>
                )}
                {isAndroid ? (
                  <button className="w-full text-right px-2 py-2.5 rounded-md hover:bg-white/10 flex items-center gap-3" onClick={() => showAllDeviceMusic()}>
                    <Library size={16} className="text-[#b3b3b3]" /> הצג את כל המוזיקה במכשיר
                  </button>
                ) : (
                  <button className="w-full text-right px-2 py-2.5 rounded-md hover:bg-white/10 flex items-center gap-3" onClick={() => goTo('lab')}>
                    <Sparkles size={16} className="text-[#b3b3b3]" /> מעבדה (ניסיוני)
                  </button>
                )}
              </section>
              <section id="set-sync" className="bg-[#181818] rounded-xl p-4 text-sm">
                <div className="font-bold text-base mb-1">סנכרון דרך כרטיס הזיכרון</div>
                <div className="text-[#b3b3b3] mb-3">{isAndroid
                  ? 'הטלפון קולט לבד את הניתוח והסימונים שהמחשב כותב לכרטיס, ושולח אליו את הסימונים שלו. הניתוח וההגדרות של הטלפון מגובים בכרטיס (שורדים גם הסרה של האפליקציה). בחר את תיקיית המוזיקה בכרטיס, אותה תיקייה שבחרת במחשב.'
                  : 'המחשב כותב לכרטיס את הניתוח והסימונים (בתיקייה kauto-sync) אחרי כל ניתוח ושינוי, והטלפון קולט אותם לבד. הסימונים מהטלפון חוזרים למחשב באותה דרך. בחר את תיקיית המוזיקה בכרטיס.'}</div>
                {(cardSt?.root || cardSt?.configured) && (
                  <div className="space-y-1 text-xs text-[#b3b3b3] mb-3 bg-[#1f1f1f] rounded-lg p-3">
                    <div className="truncate">תיקייה: <span dir="ltr">{cardSt.root || cardSt.path || 'נבחרה'}</span></div>
                    {isAndroid ? (
                      <>
                        <div>ייבוא אחרון מהמחשב: {fmtTime(cardSt.pcAt)}</div>
                        <div>בדיקה אחרונה: {fmtTime(cardSt.lastCheck)}{cardSt.lastMsg ? ` · ${cardSt.lastMsg}` : ''}</div>
                        {cardSt.lastError && <div className="text-[#f3727f]">שגיאה: {cardSt.lastError}</div>}
                      </>
                    ) : (
                      <>
                        <div className={cardSt.connected ? 'text-[#1ed760]' : ''}>{cardSt.connected ? 'הכרטיס מחובר' : 'הכרטיס לא מחובר כרגע: הסנכרון יקרה לבד כשיחובר'}</div>
                        <div>נכתב לכרטיס: {fmtTime(cardSt.lastExport)}{cardSt.count ? ` (${cardSt.count} שירים)` : ''}{cardSt.needsExport ? ' · יש שינויים שעוד לא נכתבו' : ''}</div>
                        <div>סימונים מהטלפון: {fmtTime(cardSt.lastPhoneMarks)}{cardSt.phoneApplied ? ` (${cardSt.phoneApplied} עודכנו)` : ''}</div>
                      </>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <button disabled={cardBusy} onClick={() => cardAct('choose')} className="bg-white text-black font-bold px-4 py-1.5 rounded-full disabled:opacity-50">{cardSt?.root || cardSt?.configured ? 'החלף תיקייה' : 'בחר תיקייה בכרטיס'}</button>
                  {(cardSt?.root || cardSt?.configured) && <button disabled={cardBusy} onClick={() => cardAct('now')} className="bg-[#3a3a3a] hover:bg-[#444] px-4 py-1.5 rounded-full disabled:opacity-50">{cardBusy ? 'מסנכרן…' : 'סנכרן עכשיו'}</button>}
                  {(cardSt?.root || cardSt?.configured) && <button disabled={cardBusy} onClick={() => cardAct('off')} className="text-[#b3b3b3] underline px-2 disabled:opacity-50">הפסק סנכרון</button>}
                </div>
              </section>
              <section id="set-smart" className="bg-[#181818] rounded-xl p-4">
            <div className="font-black text-xl mb-1">הגדרות תור חכם</div>
            <div className="text-sm text-[#b3b3b3] mb-5">חל על "רדיו מהשיר" ועל ההמשך האוטומטי כשהתור נגמר</div>
            {!smartOpts ? <Loader2 className="animate-spin mx-auto" /> : (
              <div className="space-y-5 text-sm">
                {voiceF?.available && (
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input type="checkbox" checked={voiceF.on} onChange={async (e) => setVoiceF(await (api as any).recSetVoiceMaleOnly(e.target.checked))} className="accent-[#1ed760] w-4 h-4 mt-0.5 shrink-0" />
                    <span><span className="font-bold">רק שירים בקול גברי</span><span className="block text-xs text-[#b3b3b3]">לפי סיווג הקול: שירים שזוהו כשירה בקול אישה לא ייכנסו לתור החכם ולתחנות. זיהוי אוטומטי, לא מושלם</span></span>
                  </label>
                )}
                <div>
                  <div className="mb-1">שיטת התאמה</div>
                  <div className="flex gap-1">
                    {([['relative', 'יחסית (מומלץ)'], ['legacy', 'הישנה']] as const).map(([v, l]) => (
                      <button key={v} onClick={() => saveSmart({ simMode: v })} className={`px-3 py-1 rounded-full text-xs transition ${(smartOpts.simMode ?? 'relative') === v ? 'bg-white text-black font-bold' : 'bg-white/10 hover:bg-white/20'}`}>{l}</button>
                    ))}
                  </div>
                  <div className="text-xs text-[#b3b3b3] mt-1">{(smartOpts.simMode ?? 'relative') === 'relative' ? 'משווה כל שיר לשאר הספרייה שלך, כך שגם בסגנונות שקטים הוא נשאר באותו סגנון. הישנה = כמו קודם, להשוואה' : 'סף קבוע, כמו בגרסאות הקודמות'}</div>
                  {smartStats && <div className="text-xs text-[#7f7f7f] mt-1" dir="rtl">בספרייה שלך: שני שירים אקראיים דומים בממוצע ב-{smartStats.mean.toFixed(2)} (פיזור {smartStats.std.toFixed(2)}); הסף עכשיו {smartStats.minScore.toFixed(2)} · {smartStats.n} שירים מנותחים</div>}
                </div>
                {(smartOpts.simMode ?? 'relative') === 'relative' ? (
                  <label className="block">
                    <div className="flex justify-between mb-1"><span>קפדנות התאמה</span><b dir="ltr">{(smartOpts.minZ ?? 2).toFixed(1)}</b></div>
                    <input type="range" min={1} max={3.5} step={0.1} value={smartOpts.minZ ?? 2} onChange={(e) => saveSmart({ minZ: Number(e.target.value) })} className="w-full accent-[#1ed760]" />
                    <div className="text-xs text-[#b3b3b3] mt-1">כמה השיר הבא צריך להיות קרוב יותר משיר אקראי. גבוה יותר = קרוב יותר, פחות מגוון</div>
                  </label>
                ) : (
                  <label className="block">
                    <div className="flex justify-between mb-1"><span>רמת דמיון מינימלית</span><b dir="ltr">{smartOpts.minScore.toFixed(2)}</b></div>
                    <input type="range" min={0.6} max={0.98} step={0.01} value={smartOpts.minScore} onChange={(e) => saveSmart({ minScore: Number(e.target.value) })} className="w-full accent-[#1ed760]" />
                    <div className="text-xs text-[#b3b3b3] mt-1">גבוה יותר = פחות שירים, אבל קרובים יותר</div>
                  </label>
                )}
                {(smartOpts.simMode ?? 'relative') === 'relative' && (
                  <label className="block">
                    <div className="flex justify-between mb-1"><span>טעם אישי</span><b dir="ltr">{(smartOpts.tasteWeight ?? 0.6).toFixed(1)}</b></div>
                    <input type="range" min={0} max={1.5} step={0.1} value={smartOpts.tasteWeight ?? 0.6} onChange={(e) => saveSmart({ tasteWeight: Number(e.target.value) })} className="w-full accent-[#1ed760]" />
                    <div className="text-xs text-[#b3b3b3] mt-1">מעדיף שירים שקרובים למה שאהבת ורחוקים ממה שסימנת "פחות אהוב" (מ-5 סימונים). דילוג מהיר על שיר שהוצע מוריד אותו קצת. 0 = כבוי</div>
                  </label>
                )}
                <div>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span>לא להציע הופעות</span>
                    <input type="checkbox" checked={smartOpts.liveFilter ?? true} onChange={(e) => saveSmart({ liveFilter: e.target.checked })} className="accent-[#1ed760] w-4 h-4" />
                  </label>
                  {(smartOpts.liveFilter ?? true) && (
                    <label className="block mt-2">
                      <div className="flex justify-between mb-1"><span className="text-[#b3b3b3]">רגישות הזיהוי האוטומטי</span><b dir="ltr">{Math.round((1 - (smartOpts.liveThr ?? 0.5)) * 100)}%</b></div>
                      <input type="range" min={0.05} max={0.8} step={0.05} value={1 - (smartOpts.liveThr ?? 0.5)} onChange={(e) => saveSmart({ liveThr: Math.round((1 - Number(e.target.value)) * 100) / 100 })} className="w-full accent-[#1ed760]" />
                    </label>
                  )}
                  <div className="text-xs text-[#b3b3b3] mt-1">הופעות מזוהות לפי השם ("Live", "הופעה"...), ומודל שלומד מהן גם הופעות בלי שם. אם התחלת מהופעה, יוצעו גם הופעות. רגישות גבוהה = מסנן יותר. אפשר לתקן שיר בתפריט שלו</div>
                </div>
                {(smartOpts.simMode ?? 'relative') === 'relative' && (
                  <label className="block">
                    <div className="flex justify-between mb-1"><span>התאמה הרמונית</span><b dir="ltr">{(smartOpts.harmonyWeight ?? 0.35).toFixed(2)}</b></div>
                    <input type="range" min={0} max={1.2} step={0.05} value={smartOpts.harmonyWeight ?? 0.35} onChange={(e) => saveSmart({ harmonyWeight: Number(e.target.value) })} className="w-full accent-[#1ed760]" />
                    <div className="text-xs text-[#b3b3b3] mt-1">מעדיף שירים עם סוג סולם/מקאם דומה (כולל רבעי טונים של מוזיקה מזרחית), בלי קשר לטוניקה. 0 = כבוי</div>
                  </label>
                )}
                <label className="block">
                  <div className="flex justify-between mb-1"><span>קפדנות סגנון</span><b dir="ltr">{(smartOpts.clusterPenalty ?? 0.06).toFixed(2)}</b></div>
                  <input type="range" min={0} max={0.2} step={0.01} value={smartOpts.clusterPenalty ?? 0.06} onChange={(e) => saveSmart({ clusterPenalty: Number(e.target.value) })} className="w-full accent-[#1ed760]" />
                  <div className="text-xs text-[#b3b3b3] mt-1">מוריד שירים מסגנון רחוק ממה שמתנגן. 0 = כבוי</div>
                </label>
                <label className="block">
                  <div className="flex justify-between mb-1"><span>משקל סגנונות (Discogs)</span><b dir="ltr">{(smartOpts.actWeight ?? 0.3).toFixed(2)}</b></div>
                  <input type="range" min={0} max={0.8} step={0.05} value={smartOpts.actWeight ?? 0.3} onChange={(e) => saveSmart({ actWeight: Number(e.target.value) })} className="w-full accent-[#1ed760]" />
                  <div className="text-xs text-[#b3b3b3] mt-1">כמה להסתמך על זיהוי הסגנון (ז'אנר) לעומת הצליל הכללי. 0 = צליל בלבד</div>
                </label>
                <div>
                  <div className="mb-1">מקסימום שירים לאמן בתוך חלון</div>
                  <div className="flex items-center gap-2 text-[#b3b3b3]">
                    עד <input type="number" min={1} max={30} value={smartOpts.maxPerArtist} onChange={(e) => saveSmart({ maxPerArtist: Number(e.target.value) || 1 })} className="w-16 bg-[#3a3a3a] rounded-full px-3 py-1.5 text-white text-center outline-none focus:ring-2 focus:ring-white" />
                    שירים בכל <input type="number" min={5} max={100} value={smartOpts.windowSize} onChange={(e) => saveSmart({ windowSize: Number(e.target.value) || 5 })} className="w-16 bg-[#3a3a3a] rounded-full px-3 py-1.5 text-white text-center outline-none focus:ring-2 focus:ring-white" /> שירים
                  </div>
                  <div className="text-xs text-[#b3b3b3] mt-1">אותו אמן אף פעם לא מושמע פעמיים ברצף</div>
                </div>
              </div>
            )}
              </section>
              {isAndroid && (
                <section id="set-analysis" className="bg-[#181818] rounded-xl p-4">
            <div className="font-black text-xl mb-1">ניתוח שירים לתור החכם</div>
            <div className="text-sm text-[#b3b3b3] mb-4">התור החכם בוחר שירים לפי הצליל. כל שיר צריך ניתוח פעם אחת: בטלפון עצמו, או בייבוא מהמחשב (מהיר יותר). אפשר לשלב: מה שיובא מהמחשב לא מנותח שוב</div>
            {phoneInfo && (
              <div className="bg-[#1f1f1f] rounded-lg p-3 mb-5 text-sm">
                <div className="font-bold mb-1">ניתוח בטלפון</div>
                <div className="text-xs text-[#b3b3b3] mb-2">
                  נותחו: {phoneInfo.phone} בטלפון{phoneInfo.pc ? ` · ${phoneInfo.pc} מהמחשב` : ''} · נשארו {phoneInfo.todo}
                  {phoneInfo.long ? ` · ${phoneInfo.long} ארוכים מ-${Math.round(phoneInfo.maxSeconds / 60)} דקות (לא מנותחים)` : ''}
                  {phoneInfo.errors ? <> · {phoneInfo.errors} שגיאות <button onClick={() => phoneAct('retry')} className="underline hover:text-white">נסה שוב</button></> : null}
                </div>
                {phoneInfo.running && (
                  <div className="mb-2">
                    <div className="h-1.5 bg-white/10 rounded-full overflow-hidden"><div className="h-full bg-[#1ed760] transition-all" style={{ width: `${phoneInfo.total ? (100 * phoneInfo.done) / phoneInfo.total : 0}%` }} /></div>
                    <div className="text-xs text-[#b3b3b3] mt-1 truncate">{phoneInfo.done}/{phoneInfo.total}{phoneInfo.current ? ` · ${phoneInfo.current}` : ''} · {phoneInfo.state === 'auto' ? 'ניתוח אוטומטי בזמן טעינה' : 'ממשיך גם כשהמסך כבוי'}</div>
                  </div>
                )}
                {!phoneInfo.running && phoneInfo.state === 'waiting' && <div className="text-xs text-[#b3b3b3] mb-2">ממתין שהניתוח האוטומטי יסיים את השיר הנוכחי…</div>}
                {phoneInfo.engine && <div className="text-[11px] text-[#7f7f7f] mb-2" title={phoneInfo.engineInfo || ''}>מנוע: {phoneInfo.engine === 'xnn' ? 'מואץ (XNNPACK)' : 'רגיל'} · {phoneInfo.threads} תהליכים</div>}
                {(phoneInfo.state === 'error' || phoneInfo.state === 'stopped') && phoneInfo.error && <div className={`text-xs mb-2 ${phoneInfo.state === 'error' ? 'text-[#f3727f]' : 'text-[#b3b3b3]'}`}>{phoneInfo.error}</div>}
                {!phoneInfo.model ? (
                  <>
                    <div className="text-xs text-[#b3b3b3] mb-2">צריך פעם אחת את קובץ המודל effnet.onnx, אותו קובץ שבמחשב (בתיקיית models של התוכנה). העתק אותו לטלפון ובחר אותו כאן</div>
                    <button disabled={!!phoneBusy} onClick={() => phoneAct('model')} className="bg-white text-black font-bold px-4 py-1.5 rounded-full text-sm disabled:opacity-50">{phoneBusy === 'model' ? 'בודק את המודל…' : 'בחר קובץ מודל'}</button>
                  </>
                ) : (
                  <div className="flex flex-wrap gap-2 items-center">
                    {phoneInfo.running
                      ? <button disabled={!!phoneBusy} onClick={() => phoneAct('stop')} className="bg-white/10 hover:bg-white/20 font-bold px-4 py-1.5 rounded-full text-sm">עצור</button>
                      : <button disabled={!!phoneBusy || !phoneInfo.todo} onClick={() => phoneAct('start')} className="bg-[#1ed760] text-black font-bold px-4 py-1.5 rounded-full text-sm disabled:opacity-40">{phoneInfo.todo ? `נתח ${phoneInfo.todo} שירים` : 'הכול נותח'}</button>}
                    {!phoneInfo.running && phoneInfo.pc > 0 && <button disabled={!!phoneBusy} onClick={() => phoneAct('compare')} className="text-xs underline text-[#b3b3b3] hover:text-white" title="מנתח בטלפון 12 שירים שיובאו מהמחשב ובודק שיוצאת אותה תוצאה">בדיקת התאמה למחשב</button>}
                    <button disabled={!!phoneBusy} onClick={() => phoneAct('model')} className="text-xs underline text-[#7f7f7f] hover:text-white">החלף מודל</button>
                  </div>
                )}
                {phoneInfo.model && (
                  <label className="flex items-start gap-2 mt-3 text-xs text-[#b3b3b3] cursor-pointer">
                    <input type="checkbox" checked={!!phoneInfo.auto} onChange={async (e) => { const on = e.target.checked; try { setPhoneInfo(await (window as any).electronAPI.recPhoneSetAuto(on)); } catch (err: any) { showToast(String(err?.message || err)); } }} className="accent-[#1ed760] w-4 h-4 mt-0.5 shrink-0" />
                    <span>לנתח אוטומטית כשהטלפון בטעינה (בשקט, בלי התראה; מתאים ללילה)</span>
                  </label>
                )}
                {phoneInfo.compare && (
                  <div className="text-xs mt-2 text-[#b3b3b3]">
                    בדיקת התאמה: {phoneInfo.compare.pending ? `מנתח ${phoneInfo.compare.n + phoneInfo.compare.errors}/${phoneInfo.compare.n + phoneInfo.compare.errors + phoneInfo.compare.pending}…` : phoneInfo.compare.avg == null ? 'לא הצליחה' : (
                      <span className={phoneInfo.compare.min >= 0.98 ? 'text-[#1ed760]' : phoneInfo.compare.min >= 0.95 ? 'text-[#ffa42b]' : 'text-[#f3727f]'}>
                        דמיון ממוצע {phoneInfo.compare.avg.toFixed(4)}, הנמוך {phoneInfo.compare.min.toFixed(4)} ({phoneInfo.compare.n} שירים){phoneInfo.compare.min >= 0.98 ? ' · כמו במחשב' : phoneInfo.compare.min >= 0.95 ? ' · קרוב, הבדל קטן' : ' · שונה מהמחשב'}
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
            <div className="font-bold text-sm mb-1">ייבוא מהמחשב</div>
            <div className="text-sm text-[#b3b3b3] mb-4">העתק לטלפון את תיקיית kauto-analysis (מהמעבדה במחשב, "ייצוא לאפליקציית האנדרואיד") ובחר ממנה את הקבצים יחד: manifest.json, vectors.bin ו-acts.bin</div>
            {importInfo && <div className="text-xs text-[#b3b3b3] mb-4 bg-[#1f1f1f] rounded-lg p-3">מיובא כעת: {importInfo.matched} שירים מותאמים מתוך {importInfo.count} בייצוא</div>}
            <label className={`inline-block bg-white text-black font-bold px-6 py-2 rounded-full ${importBusy ? 'opacity-50' : 'cursor-pointer hover:scale-105'} transition`}>
              {importBusy ? 'מייבא...' : 'בחר קבצים'}
              <input type="file" multiple disabled={importBusy} onChange={(e) => doImport(e.target.files)} className="hidden" />
            </label>
            {importMsg && <div className="mt-4 text-sm whitespace-pre-line max-h-64 overflow-y-auto select-text">{importMsg}</div>}
            <div className="font-bold text-sm mt-5 mb-1">סנכרון סימונים</div>
            <div className="text-sm text-[#b3b3b3] mb-3">"אהבתי", "פחות אהוב" וקבוצות סגנון. מהמחשב לטלפון הם מגיעים עם הייבוא (או קובץ kauto-marks.json לבד). לכיוון המחשב: שמור כאן, העבר את הקובץ מתיקיית ההורדות וקלוט אותו במעבדה</div>
            <button disabled={importBusy} onClick={async () => { setImportBusy(true); try { const r = await (window as any).electronAPI.recExportMarks(); setImportMsg(`נשמר: ${r.path} (${r.count} סימונים${r.styles ? `, ${r.styles} אמנים עם קבוצה` : ''})`); } catch (e: any) { setImportMsg('שגיאה: ' + (e?.message || e)); } setImportBusy(false); }} className="bg-[#3a3a3a] hover:bg-[#444] rounded-full px-5 py-1.5 text-sm disabled:opacity-40">שמור סימונים למחשב</button>
            {learnInfo && (
              <div className="mt-4 text-xs text-[#b3b3b3] bg-[#1f1f1f] rounded-lg p-3">
                למידה מ"אהבתי" / "פחות אהוב" על שירים שהתור הציע: {learnInfo.attributed}/{learnInfo.needed} סימונים{learnInfo.learned != null ? ` · משקל סגנונות נלמד: ${learnInfo.learned.toFixed(2)}` : ''}
                {learnInfo.attributed > 0 && <button onClick={async () => { if (confirm('לאפס את מה שנלמד מהמשוב בטלפון? ("אהבתי" ו"פחות אהוב" עצמם נשארים)')) setLearnInfo(await (window as any).electronAPI.recResetFeedback()); }} className="underline mr-2 hover:text-white">אפס</button>}
              </div>
            )}
                </section>
              )}
            </div>
  );

  /* --------------------------------- תצוגה --------------------------------- */
  return (
    <div className="h-screen w-full bg-black text-white flex flex-col overflow-hidden select-none" dir="rtl">
      <audio
        ref={audioRef} onEnded={handleEnded} onError={handleAudioError}
        onLoadedMetadata={(e) => { if (isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration); }}
        onPlay={() => setIsPlaying(true)} onPause={() => setIsPlaying(false)} onPlaying={() => { audioErrRun.current = 0; }}
      />

      {/* ---------- שורת עליונה ---------- */}
      <header className="h-14 sm:h-16 flex items-center px-2 md:px-4 gap-1.5 sm:gap-2 md:gap-4 shrink-0">
        {/* בטלפון: חזרה בכל מסך שאינו הבית (בית, חיפוש, ספרייה ותור נמצאים בסרגל התחתון) */}
        {(view !== 'home' || page) && (
          <button onClick={() => (page ? setPage(null) : returnTo.current ? goBack() : goTo('home'))} title="חזרה" className="md:hidden w-10 h-10 sm:w-12 sm:h-12 shrink-0 rounded-full bg-[#1f1f1f] flex items-center justify-center text-[#b3b3b3]"><ArrowRight size={20} /></button>
        )}
        <div className="hidden md:flex w-[300px] items-center gap-2 text-white font-black text-lg">
          <div className="w-8 h-8 rounded-full bg-[#1ed760] text-black flex items-center justify-center"><Music size={18} /></div>
          נגן מוזיקה
        </div>
        <div className="flex-1 min-w-0 flex items-center justify-center gap-2">
          <button onClick={() => goTo('home')} title="בית" className={`hidden md:flex w-12 h-12 rounded-full bg-[#1f1f1f] hover:bg-[#2a2a2a] hover:scale-105 flex items-center justify-center transition ${view === 'home' ? 'text-white' : 'text-[#b3b3b3]'}`}>
            <Home size={24} />
          </button>
          <div className="relative w-full max-w-[480px] min-w-0">
            <Search size={20} className="absolute right-3 sm:right-4 top-1/2 -translate-y-1/2 text-[#b3b3b3] pointer-events-none" />
            <input
              ref={searchRef}
              value={view === 'mix' ? mixQuery : searchQuery}
              onChange={(e) => { if (view === 'mix') { setMixQuery(e.target.value); mainRef.current?.scrollTo(0, 0); return; } setSearchQuery(e.target.value); if (view !== 'search') goTo('search'); }}
              onFocus={() => view !== 'search' && view !== 'mix' && goTo('search')}
              placeholder={view === 'mix' ? 'חפש אמן לפלייליסט' : 'מה תרצה לשמוע?'}
              className="w-full h-10 sm:h-12 bg-[#1f1f1f] hover:bg-[#2a2a2a] focus:bg-[#2a2a2a] rounded-full pr-10 sm:pr-12 pl-9 sm:pl-10 text-sm outline-none focus:ring-2 focus:ring-white select-text min-w-0"
            />
            {(view === 'mix' ? mixQuery : searchQuery) && (
              <button onClick={() => (view === 'mix' ? setMixQuery('') : setSearchQuery(''))} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#b3b3b3] hover:text-white"><X size={18} /></button>
            )}
          </div>
        </div>
        <div className="hidden md:block w-[300px]" />
      </header>

      <div className="flex-1 flex gap-2 px-2 min-h-0 relative">
        {/* ---------- סרגל ספרייה ---------- */}
        <aside className={`${libOpen ? 'flex absolute inset-y-0 inset-x-2 z-20' : 'hidden'} md:flex md:static md:inset-auto md:z-auto md:w-[300px] shrink-0 bg-[#121212] rounded-lg flex-col min-h-0`}>
          <div className="flex items-center justify-between px-4 pt-4 pb-2 relative">
            <div className="flex items-center gap-3 text-[#b3b3b3] font-bold"><Library size={24} /> הספרייה שלך</div>
            <div className="flex items-center gap-1">
              <button onClick={(e) => { e.stopPropagation(); handleRefresh(); }} disabled={isScanning} title="רענן ספרייה (תגיות, תמונות, מיקום קבצים)" className="w-8 h-8 rounded-full text-[#b3b3b3] hover:text-white hover:bg-[#1f1f1f] flex items-center justify-center transition disabled:opacity-40">
                <RefreshCw size={18} className={isScanning ? 'animate-spin' : ''} />
              </button>
              <button onClick={(e) => { e.stopPropagation(); setPlusMenu((v) => !v); }} title="יצירה והוספה" className="w-8 h-8 rounded-full text-[#b3b3b3] hover:text-white hover:bg-[#1f1f1f] flex items-center justify-center transition">
                <Plus size={20} />
              </button>
            </div>
            {plusMenu && (
              <div onClick={(e) => e.stopPropagation()} className="absolute left-4 top-12 z-30 w-60 bg-[#282828] rounded-md shadow-2xl py-1 text-sm">
                <button className="w-full text-right px-3 py-2.5 hover:bg-white/10 flex items-center gap-3" onClick={() => { setPlusMenu(false); startNewPlaylist(); }}>
                  <ListMusic size={16} className="text-[#b3b3b3]" /> פלייליסט אמנים חדש
                </button>
                <button disabled={isScanning} className="w-full text-right px-3 py-2.5 hover:bg-white/10 flex items-center gap-3 disabled:opacity-50" onClick={() => { setPlusMenu(false); handleAddFolder(); }}>
                  <FolderPlus size={16} className="text-[#b3b3b3]" /> הוסף תיקיית מוזיקה
                </button>
              </div>
            )}
          </div>

          <div className="px-3 pb-2 flex gap-2">
            {(['playlists', 'folders'] as const).map((t) => (
              <button key={t} onClick={() => setLibTab(t)} className={`px-3 py-1.5 rounded-full text-sm font-medium transition ${libTab === t ? 'bg-white text-black' : 'bg-[#2a2a2a] hover:bg-[#333]'}`}>
                {t === 'playlists' ? 'פלייליסטים' : 'תיקיות'}
              </button>
            ))}
          </div>

          {isScanning && (
            <div className="mx-3 mb-2 p-3 rounded-lg bg-[#1f1f1f] text-sm">
              <div className="flex items-center gap-2 text-[#1ed760] font-bold"><Loader2 size={16} className="animate-spin" /> סורק ספרייה...</div>
              <div className="text-xs text-[#b3b3b3] mt-1 truncate" dir="ltr">{scanData.currentFile}</div>
              <div className="h-1 bg-[#4d4d4d] rounded mt-2"><div className="h-full bg-[#1ed760] rounded" style={{ width: `${scanData.total ? (scanData.current / scanData.total) * 100 : 0}%` }} /></div>
              <div className="text-xs text-[#b3b3b3] mt-1">{scanData.current} / {scanData.total}</div>
            </div>
          )}
          {isFetchingCovers && (
            <div className="mx-3 mb-2 p-3 rounded-lg bg-[#1f1f1f] text-sm">
              <div className="flex items-center gap-2 text-[#1ed760] font-bold">
                {coversPaused ? <Pause size={16} /> : <Loader2 size={16} className="animate-spin" />} {coversPaused ? 'מושהה' : 'מוריד תמונות...'}
                <button onClick={toggleCoversPause} title={coversPaused ? 'המשך' : 'השהה'} className="mr-auto w-7 h-7 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center">
                  {coversPaused ? <Play size={13} fill="currentColor" /> : <Pause size={13} fill="currentColor" />}
                </button>
              </div>
              <div className="text-xs text-[#b3b3b3] mt-1 truncate">{coverData.artist}</div>
              <div className="h-1 bg-[#4d4d4d] rounded mt-2"><div className="h-full bg-[#1ed760] rounded" style={{ width: `${coverData.total ? (coverData.current / coverData.total) * 100 : 0}%` }} /></div>
              <div className="text-xs text-[#b3b3b3] mt-1">{coverData.current} / {coverData.total}</div>
            </div>
          )}

          {(playlists.length > 0 || roots.length > 0) && (
            <div className="px-3 pb-2">
              <div className="relative">
                <Search size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-[#b3b3b3]" />
                <input value={libFilter} onChange={(e) => setLibFilter(e.target.value)} placeholder={libTab === 'playlists' ? 'חפש בפלייליסטים' : 'חפש תיקיות ושירים'} className="w-full bg-[#2a2a2a] rounded-md h-8 pr-8 pl-2 text-xs outline-none focus:ring-1 focus:ring-white select-text" />
              </div>
            </div>
          )}

          <div className="flex-1 overflow-y-auto px-2 pb-2">
            {libTab === 'playlists' ? (
              <>
                {playlists.length === 0 && (
                  <div className="m-2 p-5 rounded-lg bg-[#1f1f1f] text-center">
                    <div className="font-bold mb-1">צור את הפלייליסט הראשון שלך</div>
                    <p className="text-sm text-[#b3b3b3] mb-4">בחר אמנים ושמור אותם כפלייליסט</p>
                    <button onClick={startNewPlaylist} disabled={artists.length === 0} className="bg-white text-black font-bold px-4 py-1.5 rounded-full text-sm hover:scale-105 transition disabled:opacity-50">צור פלייליסט</button>
                  </div>
                )}
                {filteredPlaylists.map((p) => (
                  <div key={p.id} onClick={() => openPlaylist(p)} className={`flex items-center gap-3 p-2 rounded-md cursor-pointer hover:bg-[#1f1f1f] ${view === 'playlist' && selectedPlaylistId === p.id ? 'bg-[#2a2a2a]' : ''}`}>
                    <PlaylistCover artists={coverArtists(p)} className="w-12 h-12 rounded shrink-0" />
                    <div className="min-w-0">
                      <div className="truncate font-medium">{p.name}</div>
                      <div className="text-xs text-[#b3b3b3] truncate">פלייליסט • {p.artist_ids.length} אמנים</div>
                    </div>
                  </div>
                ))}
              </>
            ) : (
              <>
                {roots.length === 0 && !isScanning && (
                  <div className="m-2 p-5 rounded-lg bg-[#1f1f1f] text-center">
                    <div className="font-bold mb-1">בוא נתחיל</div>
                    <p className="text-sm text-[#b3b3b3] mb-4">{isAndroid ? 'בחר תיקיית מוזיקה מהמכשיר, או טען את כל המוזיקה שבו' : 'בחר תיקייה עם קבצי מוזיקה והאמנים יזוהו אוטומטית'}</p>
                    <button onClick={handleAddFolder} className="bg-white text-black font-bold px-4 py-1.5 rounded-full text-sm hover:scale-105 transition">בחר תיקייה</button>
                    {isAndroid && <button onClick={showAllDeviceMusic} className="block mx-auto mt-3 text-xs underline text-[#b3b3b3]">טען את כל המוזיקה במכשיר</button>}
                  </div>
                )}
                {lf ? (
                  <>
                    {libResults.folders.length > 0 && <div className="px-2 pt-2 pb-1 text-xs font-bold text-[#b3b3b3]">תיקיות ({libResults.folders.length})</div>}
                    {libResults.folders.map((f) => (
                      <div
                        key={f.path} onClick={() => revealFolder(f.path)} title={f.path}
                        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setContextMenu(null); setFolderMenu({ x: e.clientX, y: e.clientY, path: f.path, name: f.name, isRoot: roots.some((r) => r.path === f.path) }); }}
                        className="group flex items-center gap-2 h-10 px-2 rounded-md cursor-pointer hover:bg-[#1f1f1f]"
                      >
                        <Folder size={18} className="text-[#b3b3b3] shrink-0" />
                        <div className="min-w-0 flex-1"><div className="truncate text-sm">{f.name}</div><div className="truncate text-[11px] text-[#7f7f7f]">{f.parent}</div></div>
                        <span className="text-xs text-[#7f7f7f] group-hover:hidden">{f.track_count}</span>
                        <button onClick={(e) => { e.stopPropagation(); playFolder(f.path); }} title="נגן הכול" className="hidden group-hover:flex w-6 h-6 rounded-full bg-[#1ed760] text-black items-center justify-center shrink-0"><Play size={12} fill="currentColor" /></button>
                      </div>
                    ))}
                    {libResults.tracks.length > 0 && <div className="px-2 pt-3 pb-1 text-xs font-bold text-[#b3b3b3]">שירים ({libResults.tracks.length})</div>}
                    {libResults.tracks.map((t) => (
                      <div key={t.id} onClick={() => playFrom(t, libResults.tracks)} onContextMenu={(e) => openTrackMenu(e, t)} className="flex items-center gap-2 h-10 px-2 rounded-md cursor-pointer hover:bg-[#1f1f1f]">
                        <Music size={16} className={`shrink-0 ${curTrack?.id === t.id ? 'text-[#1ed760]' : 'text-[#7f7f7f]'}`} />
                        <div className="min-w-0"><div className={`truncate text-sm ${curTrack?.id === t.id ? 'text-[#1ed760]' : ''}`}>{t.title}</div><div className="truncate text-[11px] text-[#7f7f7f]">{t.artist_name}</div></div>
                      </div>
                    ))}
                    {libResults.folders.length === 0 && libResults.tracks.length === 0 && <div className="p-4 text-center text-sm text-[#b3b3b3]">לא נמצאו תיקיות או שירים</div>}
                  </>
                ) : filteredRoots.map((f) => renderFolderNode(f, 0, true))}
              </>
            )}
          </div>

          <div className="border-t border-white/10 p-2 relative">
            <button onClick={(e) => { e.stopPropagation(); openSettings(); }} className={`w-full px-3 py-2 rounded-md flex items-center gap-3 text-sm transition hover:bg-[#1f1f1f] ${settingsOn || view === 'improve' ? 'text-white' : 'text-[#b3b3b3] hover:text-white'}`}>
              <Settings size={18} /> ניהול והגדרות
              {dupGroups.length > 0 && <span className="w-2 h-2 rounded-full bg-[#1ed760]" />}
              {isFetchingCovers && <Loader2 size={14} className="animate-spin mr-auto" />}
            </button>
          </div>
        </aside>

        {/* ---------- אזור מרכזי ---------- */}
        <main ref={mainRef} className="flex-1 min-w-0 bg-[#121212] rounded-lg overflow-y-auto relative">
          {/* ----- בית ----- */}
          {view === 'home' && (
            <div className="relative">
              <div className="absolute inset-x-0 top-0 h-[300px] bg-gradient-to-b from-[#2d4a3a] to-[#121212] pointer-events-none" />
              <div className="relative p-3 sm:p-6">
                <h1 className="text-2xl sm:text-3xl font-black mb-4 sm:mb-6">{greeting()}</h1>
                {home && (
                  <>
                    {[
                      { k: 'recent', title: 'המשך להאזין', list: home.recent },
                      { k: 'most', title: 'הכי מושמעים אצלך', list: home.most },
                      { k: 'forgotten', title: 'מזמן לא שמעת', list: home.forgotten },
                    ].filter((r) => r.list.length >= 3).map((r) => (
                      <section key={r.k} className="mb-6">
                        <div className="flex items-center justify-between mb-2">
                          <h2 className="text-lg sm:text-xl font-bold">{r.title}</h2>
                          <button onClick={() => playList(r.list, 0)} title="נגן את כולם" className="w-9 h-9 rounded-full bg-[#1ed760] text-black flex items-center justify-center hover:scale-105 transition"><Play size={16} fill="currentColor" /></button>
                        </div>
                        <div className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1 snap-x">
                          {r.list.map((t, i) => (
                            <div key={t.id} onClick={() => playList(r.list, i)} onContextMenu={(e) => openMenuAt(e, t)} className="snap-start shrink-0 w-[120px] sm:w-[150px] p-2 rounded-lg bg-white/5 hover:bg-white/10 cursor-pointer transition">
                              <ArtistImg artist={artistsById.get(t.artist_id)} className="w-full aspect-square rounded-md mb-2" />
                              <div className={`text-sm font-medium truncate ${curTrack?.id === t.id ? 'text-[#1ed760]' : ''}`}>{t.title}</div>
                              <div className="text-xs text-[#b3b3b3] truncate">{t.artist_name}</div>
                            </div>
                          ))}
                        </div>
                      </section>
                    ))}
                    {home.stations.length > 0 && (
                      <section className="mb-6">
                        <h2 className="text-lg sm:text-xl font-bold mb-2">תחנות לפי סגנון</h2>
                        <div className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1 snap-x">
                          {home.stations.map((st0) => (
                            <div key={st0.name} onClick={() => startStation(st0)} title="תחנה: התור החכם לפי הסגנון" className="snap-start shrink-0 w-[150px] h-[90px] sm:w-[180px] rounded-lg p-3 cursor-pointer hover:scale-[1.03] transition flex flex-col justify-between" style={{ background: `linear-gradient(135deg, hsl(${hueOf(st0.name)} 55% 38%), hsl(${(hueOf(st0.name) + 40) % 360} 50% 22%))` }}>
                              <div className="font-bold leading-tight line-clamp-2">{st0.name}</div>
                              <div className="flex items-center justify-between text-xs text-white/80"><span>{st0.count} שירים</span><Radio size={16} /></div>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}
                  </>
                )}
                {artists.length > 0 && (
                  <>
                    <div className={`grid ${artistSize === 'normal' ? 'gap-3 mb-8' : 'gap-1.5 mb-4'} [grid-template-columns:repeat(auto-fill,minmax(200px,1fr))]`}>
                      {playlists.slice(0, artistSize === 'normal' ? 4 : 2).map((p) => (
                        <div key={'p' + p.id} onClick={() => openPlaylist(p)} className="group flex items-center gap-3 bg-white/10 hover:bg-white/20 rounded-md overflow-hidden cursor-pointer transition relative">
                          <PlaylistCover artists={coverArtists(p)} className={`${artistSize === 'normal' ? 'w-16 h-16' : 'w-10 h-10'} shrink-0`} />
                          <span className={`font-bold truncate flex-1 ${artistSize === 'normal' ? '' : 'text-sm'}`}>{p.name}</span>
                          <button onClick={(e) => { e.stopPropagation(); playPlaylist(p); }} className="ml-3 w-10 h-10 rounded-full bg-[#1ed760] text-black flex items-center justify-center shadow-xl opacity-0 group-hover:opacity-100 hover:scale-105 transition-all shrink-0">
                            <Play size={18} fill="currentColor" />
                          </button>
                        </div>
                      ))}
                      {artists.slice(0, (artistSize === 'normal' ? 8 : 4) - Math.min(playlists.length, artistSize === 'normal' ? 4 : 2)).map((a) => (
                        <div key={a.id} onClick={() => openArtist(a)} className="group flex items-center gap-3 bg-white/10 hover:bg-white/20 rounded-md overflow-hidden cursor-pointer transition relative">
                          <ArtistImg artist={a} className={`${artistSize === 'normal' ? 'w-16 h-16' : 'w-10 h-10'} shrink-0`} />
                          <span className={`font-bold truncate flex-1 ${artistSize === 'normal' ? '' : 'text-sm'}`}>{a.name}</span>
                          <button onClick={(e) => { e.stopPropagation(); playArtist(a); }} className="ml-3 w-10 h-10 rounded-full bg-[#1ed760] text-black flex items-center justify-center shadow-xl opacity-0 group-hover:opacity-100 hover:scale-105 transition-all shrink-0">
                            <Play size={18} fill="currentColor" />
                          </button>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center justify-between gap-2 mb-3 sm:mb-4">
                      <h2 className="text-xl sm:text-2xl font-bold">כל האמנים</h2>
                      <button onClick={async () => playList(await api.getAllTracks(), 0, true)} title="מיקס אקראי מכל הספרייה" className="px-3 sm:px-4 py-2 rounded-full bg-[#1ed760] text-black font-bold text-sm flex items-center gap-2 hover:scale-105 transition shrink-0">
                        <Shuffle size={16} /> <span className="hidden sm:inline">מיקס אקראי מכל הספרייה</span><span className="sm:hidden">ערבוב</span>
                      </button>
                    </div>
                    <VirtualGrid items={artists} scrollRef={mainRef} keyOf={(a) => a.id} render={(a) => renderArtistCard(a)} minCol={AS.min} extra={AS.extra} gap={AS.gap} />
                  </>
                )}
              </div>
            </div>
          )}

          {/* ----- חיפוש ----- */}
          {view === 'search' && (
            <div className="p-3 sm:p-6">
              {!searchQuery.trim() ? (
                <div className="text-center text-[#b3b3b3] mt-24">
                  <Search size={48} className="mx-auto mb-4" />
                  <div className="text-xl font-bold text-white mb-1">חפש אמנים ושירים</div>
                  <div>התחל להקליד בשורת החיפוש למעלה</div>
                </div>
              ) : searchRes.artists.length === 0 && searchRes.tracks.length === 0 ? (
                <div className="text-center mt-24"><div className="text-xl font-bold mb-1">לא נמצאו תוצאות עבור "{searchQuery}"</div><div className="text-[#b3b3b3]">נסה מילות חיפוש אחרות</div></div>
              ) : (
                <>
                  {searchRes.artists.length > 0 && (
                    <section className="mb-8">
                      <h2 className="text-xl sm:text-2xl font-bold mb-3 sm:mb-4">אמנים <span className="text-base font-normal text-[#b3b3b3]">({searchRes.artists.length})</span></h2>
                      <div className={gridCls} style={gridStyle}>{searchRes.artists.map((a) => renderArtistCard(artistsById.get(a.id) || a))}</div>
                    </section>
                  )}
                  {searchRes.tracks.length > 0 && (
                    <section>
                      <h2 className="text-xl sm:text-2xl font-bold mb-2">שירים <span className="text-base font-normal text-[#b3b3b3]">({searchRes.tracks.length})</span></h2>
                      <VirtualRows items={searchRes.tracks} rowH={56} scrollRef={mainRef} keyOf={(t) => t.id} render={(t, i) => (
                        <TrackRow
                          index={i} track={t} artist={artistsById.get(t.artist_id) ?? null} showAlbum
                          isCurrent={curTrack?.id === t.id} isPlaying={isPlaying}
                          onPlay={() => playFrom(t, searchRes.tracks)} onMenu={(e) => openTrackMenu(e, t)}
                        />
                      )} />
                    </section>
                  )}
                </>
              )}
            </div>
          )}

          {/* ----- עמוד אמן ----- */}
          {view === 'artist' && selectedArtist && (
            <div className="relative min-h-full">
              <div className="sticky top-0 z-30 h-0"><button onClick={goBack} title="חזרה" className="absolute top-4 right-4 w-9 h-9 rounded-full bg-black/60 hover:bg-black/80 backdrop-blur hidden md:flex items-center justify-center"><ArrowRight size={20} /></button></div>
              <div className="absolute inset-x-0 top-0 h-[340px] bg-gradient-to-b from-[#535353] to-[#121212] opacity-80 pointer-events-none" />
              <div className="relative">
                <div className="flex items-end gap-3 sm:gap-6 p-3 pt-4 sm:p-6 sm:pt-10">
                  <ArtistImg artist={selectedArtist} className="w-20 h-20 sm:w-[232px] sm:h-[232px] rounded-full shadow-[0_4px_60px_rgba(0,0,0,0.5)] shrink-0" />
                  <div className="min-w-0 pb-2">
                    <div className="text-xs sm:text-sm font-bold mb-1 sm:mb-2">אמן</div>
                    {renaming ? (
                      <form onSubmit={(e) => { e.preventDefault(); submitRename(); }} className="flex items-center gap-2 mb-4">
                        <input autoFocus value={renameValue} onChange={(e) => setRenameValue(e.target.value)} className="bg-black/40 rounded px-3 py-2 text-3xl font-black outline-none focus:ring-2 focus:ring-white select-text" />
                        <button type="submit" className="bg-[#1ed760] text-black rounded-full p-2"><Check size={20} /></button>
                        <button type="button" onClick={() => setRenaming(false)} className="bg-white/20 rounded-full p-2"><X size={20} /></button>
                      </form>
                    ) : (
                      <h1 className="text-2xl sm:text-6xl font-black mb-1 sm:mb-4 leading-tight break-words">{selectedArtist.name}</h1>
                    )}
                    <div className="text-sm text-[#d0d0d0]">{viewTracks.length} שירים</div>
                  </div>
                </div>

                <div className="px-3 sm:px-6 py-3 sm:py-4 flex flex-wrap items-center gap-x-4 gap-y-2 sm:gap-5">
                  <button onClick={() => playList(viewTracks, 0)} className="w-14 h-14 rounded-full bg-[#1ed760] text-black flex items-center justify-center hover:scale-105 transition shadow-xl"><Play size={26} fill="currentColor" /></button>
                  <button onClick={() => playList(viewTracks, 0, true)} title="ערבוב" className="text-[#b3b3b3] hover:text-white hover:scale-105 transition"><Shuffle size={28} /></button>
                  <button onClick={() => fetchOneImage(selectedArtist)} disabled={imgBusy} title="הורד תמונה מהאינטרנט" className="text-[#b3b3b3] hover:text-white hover:scale-105 transition disabled:opacity-50">
                    {imgBusy ? <Loader2 size={26} className="animate-spin" /> : <RefreshCw size={26} />}
                  </button>
                  <button onClick={() => uploadOneImage(selectedArtist)} title="בחר תמונה מהמחשב" className="text-[#b3b3b3] hover:text-white hover:scale-105 transition"><Upload size={26} /></button>
                  <button onClick={() => { setRenameValue(selectedArtist.name); setRenaming(true); }} title="שנה שם אמן" className="text-[#b3b3b3] hover:text-white hover:scale-105 transition"><Pencil size={26} /></button>
                  {!isAndroid && <button onClick={() => exportM3U(viewTracks, selectedArtist.name)} title="ייצא כקובץ M3U" className="text-[#b3b3b3] hover:text-white hover:scale-105 transition"><Download size={26} /></button>}
                </div>

                <div className="px-6 pb-8">
                  <div className="grid grid-cols-[minmax(0,1fr)_44px] sm:grid-cols-[40px_minmax(0,4fr)_minmax(0,3fr)_64px] gap-2 sm:gap-4 px-2 sm:px-4 h-9 items-center text-[#b3b3b3] text-sm border-b border-white/10 mb-2 sticky top-0 bg-[#121212] z-10">
                    <div className="hidden sm:block text-center">#</div><div>כותרת</div><div className="hidden sm:block">אלבום</div><div className="text-left"><Clock size={16} className="inline" /></div>
                  </div>
                  <VirtualRows items={viewTracks} rowH={56} scrollRef={mainRef} keyOf={(t) => t.id} render={(t, i) => (
                    <TrackRow
                      index={i} track={t} showAlbum
                      isCurrent={curTrack?.id === t.id} isPlaying={isPlaying}
                      onPlay={() => playFrom(t, viewTracks)} onMenu={(e) => openTrackMenu(e, t)}
                    />
                  )} />
                </div>
              </div>
            </div>
          )}

          {/* ----- יצירה / עריכת פלייליסט אמנים ----- */}
          {view === 'mix' && (
            <div>
              <div className="sticky top-0 z-10 bg-[#121212]/95 backdrop-blur px-6 pt-6 pb-4 border-b border-white/10">
                {mixCollapsed && !savingPl ? (
                  <div className="flex items-center gap-3">
                    <span className="font-bold">{mixSelected.length} אמנים נבחרו</span>
                    <button onClick={() => { setMixCollapsed(false); window.clearTimeout(mixTimer.current); }} className="px-4 py-2 rounded-full bg-[#2a2a2a] hover:bg-[#333] text-sm font-bold">שמירה ואפשרויות</button>
                  </div>
                ) : (<>
                <h2 className="text-3xl font-bold mb-2">{editingPlaylistId !== null ? 'עריכת פלייליסט' : 'פלייליסט אמנים חדש'}</h2>
                <p className="text-[#b3b3b3] mb-4">בחר אמנים. הפלייליסט כולל את כל השירים שלהם, ושירים חדשים שיתווספו לספרייה יצטרפו אליו אוטומטית</p>
                {savingPl ? (
                  <form onSubmit={(e) => { e.preventDefault(); savePlaylist(); }} className="flex flex-wrap items-center gap-3">
                    <input autoFocus value={plName} onChange={(e) => setPlName(e.target.value)} placeholder="שם הפלייליסט" className="bg-[#2a2a2a] rounded-full px-5 py-3 text-sm outline-none focus:ring-2 focus:ring-white w-72 select-text" />
                    <button type="submit" disabled={!plName.trim()} className="bg-[#1ed760] text-black font-bold px-6 py-3 rounded-full hover:scale-105 transition disabled:opacity-40 disabled:hover:scale-100">שמור</button>
                    <button type="button" onClick={() => setSavingPl(false)} className="px-4 py-3 text-[#b3b3b3] hover:text-white font-bold text-sm">ביטול</button>
                  </form>
                ) : (
                  <div className="flex flex-wrap gap-3">
                    <button
                      disabled={!mixSelected.length}
                      onClick={() => { if (!plName) setPlName(''); setSavingPl(true); }}
                      className={`px-6 py-3 rounded-full font-bold transition ${mixSelected.length ? 'bg-[#1ed760] text-black hover:scale-105' : 'bg-[#2a2a2a] text-[#7f7f7f] cursor-not-allowed'}`}
                    >
                      {editingPlaylistId !== null ? 'שמור שינויים' : 'שמור כפלייליסט'} ({mixSelected.length} אמנים)
                    </button>
                    <button
                      disabled={!mixSelected.length}
                      onClick={async () => { playList(await api.getTracksByArtists(mixSelected), 0, true); collapseMixSoon(); }}
                      className="px-6 py-3 rounded-full font-bold bg-[#2a2a2a] hover:bg-[#333] disabled:opacity-40 transition flex items-center gap-2"
                    >
                      <Play size={16} fill="currentColor" /> נגן עכשיו
                    </button>
                    <button
                      disabled={!mixSelected.length}
                      onClick={async () => { const t = await api.getTracksByArtists(mixSelected); setQueue((q) => [...q, ...shuffleArr(t).map(mk)]); showToast(`נוספו ${t.length} שירים לתור`); collapseMixSoon(); }}
                      className="px-6 py-3 rounded-full font-bold bg-[#2a2a2a] hover:bg-[#333] disabled:opacity-40 transition"
                    >
                      הוסף לתור
                    </button>
                    {!isAndroid && (
                    <button
                      disabled={!mixSelected.length}
                      onClick={async () => exportM3U(shuffleArr(await api.getTracksByArtists(mixSelected)), plName || 'mix')}
                      className="px-6 py-3 rounded-full font-bold bg-[#2a2a2a] hover:bg-[#333] disabled:opacity-40 transition flex items-center gap-2"
                    >
                      <Download size={16} /> ייצא M3U
                    </button>
                    )}
                    {editingPlaylistId !== null && (
                      <button onClick={() => { const p = playlists.find((x) => x.id === editingPlaylistId); setEditingPlaylistId(null); setMixSelected([]); if (p) openPlaylist(p); else goTo('home'); }} className="px-4 py-3 text-[#b3b3b3] hover:text-white font-bold text-sm">ביטול</button>
                    )}
                  </div>
                )}
                </>)}
              </div>
              <div className="p-6"><VirtualGrid items={mixQuery.trim() ? artists.filter((a) => a.name.toLowerCase().includes(mixQuery.trim().toLowerCase())) : artists} scrollRef={mainRef} keyOf={(a) => a.id} render={(a) => renderArtistCard(a, true)} minCol={AS.min} extra={AS.extra} gap={AS.gap} /></div>
            </div>
          )}

          {/* ----- עמוד פלייליסט ----- */}
          {view === 'playlist' && selPl && (
            <div className="relative min-h-full">
              <div className="sticky top-0 z-30 h-0"><button onClick={goBack} title="חזרה" className="absolute top-4 right-4 w-9 h-9 rounded-full bg-black/60 hover:bg-black/80 backdrop-blur hidden md:flex items-center justify-center"><ArrowRight size={20} /></button></div>
              <div className="absolute inset-x-0 top-0 h-[340px] bg-gradient-to-b from-[#4a4a6a] to-[#121212] opacity-70 pointer-events-none" />
              <div className="relative">
                <div className="flex items-end gap-3 sm:gap-6 p-3 pt-4 sm:p-6 sm:pt-10">
                  <PlaylistCover artists={plArtists} className="w-20 h-20 sm:w-[232px] sm:h-[232px] rounded-md shadow-[0_4px_60px_rgba(0,0,0,0.5)] shrink-0" />
                  <div className="min-w-0 pb-2">
                    <div className="text-xs sm:text-sm font-bold mb-1 sm:mb-2">פלייליסט</div>
                    {plRenaming ? (
                      <form onSubmit={(e) => { e.preventDefault(); submitPlRename(); }} className="flex items-center gap-2 mb-4">
                        <input autoFocus value={plRenameValue} onChange={(e) => setPlRenameValue(e.target.value)} className="bg-black/40 rounded px-3 py-2 text-3xl font-black outline-none focus:ring-2 focus:ring-white select-text" />
                        <button type="submit" className="bg-[#1ed760] text-black rounded-full p-2"><Check size={20} /></button>
                        <button type="button" onClick={() => setPlRenaming(false)} className="bg-white/20 rounded-full p-2"><X size={20} /></button>
                      </form>
                    ) : (
                      <h1 className="text-2xl sm:text-6xl font-black mb-1 sm:mb-4 leading-tight break-words">{selPl.name}</h1>
                    )}
                    <div className="text-sm text-[#d0d0d0]">{plArtists.length} אמנים • {playlistTracks.length} שירים</div>
                  </div>
                </div>

                <div className="px-3 sm:px-6 py-3 sm:py-4 flex flex-wrap items-center gap-x-4 gap-y-2 sm:gap-5">
                  <button onClick={() => playList(playlistTracks, 0)} className="w-14 h-14 rounded-full bg-[#1ed760] text-black flex items-center justify-center hover:scale-105 transition shadow-xl"><Play size={26} fill="currentColor" /></button>
                  <button onClick={() => playList(playlistTracks, 0, true)} title="ערבוב" className="text-[#b3b3b3] hover:text-white hover:scale-105 transition"><Shuffle size={28} /></button>
                  <button onClick={() => editPlaylist(selPl)} title="ערוך אמנים" className="text-[#b3b3b3] hover:text-white hover:scale-105 transition"><Users size={26} /></button>
                  <button onClick={() => { setPlRenameValue(selPl.name); setPlRenaming(true); }} title="שנה שם" className="text-[#b3b3b3] hover:text-white hover:scale-105 transition"><Pencil size={26} /></button>
                  {!isAndroid && <button onClick={() => exportM3U(playlistTracks, selPl.name)} title="ייצא כקובץ M3U" className="text-[#b3b3b3] hover:text-white hover:scale-105 transition"><Download size={26} /></button>}
                  {plConfirmDel ? (
                    <span className="flex items-center gap-2">
                      <button onClick={() => deletePlaylist(selPl)} className="px-4 py-2 rounded-full bg-red-500 text-white font-bold text-sm">לחץ שוב למחיקה</button>
                      <button onClick={() => setPlConfirmDel(false)} className="text-[#b3b3b3] hover:text-white text-sm font-bold">ביטול</button>
                    </span>
                  ) : (
                    <button onClick={() => deletePlaylist(selPl)} title="מחק פלייליסט" className="text-[#b3b3b3] hover:text-white hover:scale-105 transition"><Trash2 size={26} /></button>
                  )}
                </div>

                <div className="px-6 pb-6">
                  <h2 className="text-xl font-bold mb-3">אמנים בפלייליסט</h2>
                  <div className={gridCls} style={gridStyle}>{plArtists.map((a) => renderArtistCard(a))}</div>
                </div>

                <div className="px-6 pb-8">
                  <h2 className="text-xl font-bold mb-3">שירים</h2>
                  <div className="grid grid-cols-[minmax(0,1fr)_44px] sm:grid-cols-[40px_minmax(0,4fr)_minmax(0,3fr)_64px] gap-2 sm:gap-4 px-2 sm:px-4 h-9 items-center text-[#b3b3b3] text-sm border-b border-white/10 mb-2">
                    <div className="hidden sm:block text-center">#</div><div>כותרת</div><div className="hidden sm:block">אלבום</div><div className="text-left"><Clock size={16} className="inline" /></div>
                  </div>
                  <VirtualRows items={playlistTracks} rowH={56} scrollRef={mainRef} keyOf={(t) => t.id} render={(t, i) => (
                    <TrackRow
                      index={i} track={t} artist={artistsById.get(t.artist_id) ?? null} showAlbum
                      isCurrent={curTrack?.id === t.id} isPlaying={isPlaying}
                      onPlay={() => playFrom(t, playlistTracks)} onMenu={(e) => openTrackMenu(e, t)}
                    />
                  )} />
                </div>
              </div>
            </div>
          )}

          {/* ----- שיפור זיהוי אמנים ----- */}
          {view === 'lab' && <Lab onPlay={(t) => playList([t], 0)} />}
          {/* ----- הגדרות (במחשב: דף רגיל) ----- */}
          {view === 'settings' && renderSettings()}
          {view === 'improve' && (
            <div className="p-6">
              <h2 className="text-3xl font-bold mb-2 flex items-center gap-3"><Sparkles /> שיפור זיהוי אמנים</h2>
              <div className="flex gap-2 mb-4">
                {([['normal', 'חדשים'], ['separated', 'שהפרדתי']] as const).map(([m, label]) => (
                  <button key={m} onClick={() => showDupMode(m)} className={`px-4 py-1.5 rounded-full text-sm font-bold ${dupMode === m ? 'bg-white text-black' : 'bg-[#2a2a2a] text-white hover:bg-[#333]'}`}>
                    {label}{m === 'normal' && dupGroups.length > 0 ? ` (${dupGroups.length})` : ''}{m === 'separated' && sepGroups ? ` (${sepGroups.length})` : ''}
                  </button>
                ))}
              </div>
              <p className="text-[#b3b3b3] mb-6">
                {dupMode === 'normal'
                  ? 'אלה אמנים שנראים כמו אותו אמן: שגיאת כתיב, שם חלקי, תואר (הרב, החזן), אותו שם בעברית ובאנגלית, או שירים משותפים של 2-3 זמרים שאפשר לצרף לאחד מהם. סמן את מי למזג, בחר את השם שיישאר, ולחץ "מזג".'
                  : 'אלה אמנים דומים שסימנת בעבר כשונים. אם התחרטת, אפשר למזג אותם כאן בבת אחת.'}
              </p>
              {(() => {
                const groups = dupMode === 'normal' ? dupGroups : sepGroups;
                if (groups === null) return <div className="text-center text-[#b3b3b3] mt-20">טוען...</div>;
                if (groups.length === 0) return (
                  <div className="text-center text-[#b3b3b3] mt-20">
                    <Check size={48} className="mx-auto mb-3 text-[#1ed760]" />
                    <div className="text-xl font-bold text-white">{dupMode === 'normal' ? 'הכול נראה מסודר' : 'אין אמנים שהפרדת'}</div>
                    <div>{dupMode === 'normal' ? 'לא נמצאו אמנים עם שמות דומים' : 'כשתסמן "אלה אמנים שונים" הם יופיעו כאן'}</div>
                  </div>
                );
                const clear = (g: DupGroup) => (dupMode === 'normal' ? setDupGroups : (f: (p: DupGroup[]) => DupGroup[]) => setSepGroups((p) => (p ? f(p) : p)))((prev: DupGroup[]) => prev.filter((x) => x !== g));
                return (
                  <div className="grid gap-4 max-w-3xl">
                    {groups.map((g) => (
                      <DupGroupCard
                        key={dupMode + g.artists.map((a) => a.id).join('-')} group={g} separated={dupMode === 'separated'} onMerge={handleMerge}
                        onSkip={() => {
                          // במצב "חדשים": זוכרים שהם שונים (כל הזוגות בקבוצה). במצב "שהפרדתי": רק מסתירים
                          // שיר משותף: רק בין הזמר לשמות המשותפים (לא בין שני שמות משותפים)
                          if (dupMode === 'normal') api.markArtistsDifferent(g.kind === 'duet'
                            ? [g.artists[0], ...(g.alts || [])].flatMap((x) => g.artists.slice(1).map((y) => [x.id, y.id] as [number, number]))
                            : g.artists.flatMap((x, i) => g.artists.slice(i + 1).map((y) => [x.id, y.id] as [number, number])));
                          clear(g);
                        }}
                      />
                    ))}
                  </div>
                );
              })()}
            </div>
          )}
        </main>

        {/* ---------- הגדרות בטלפון: שכבה מעל הדף הנוכחי ---------- */}
        {settingsLoaded && <div className={`${page === 'settings' ? '' : 'hidden'} md:hidden absolute inset-y-0 inset-x-2 z-20 bg-[#121212] rounded-lg overflow-y-auto`}>{renderSettings()}</div>}

        {/* ---------- פאנל תור ---------- */}
        {showQueue && (
          <aside className="absolute md:static inset-y-0 inset-x-2 z-[45] md:inset-auto md:w-[340px] shrink-0 bg-[#121212] rounded-lg flex flex-col min-h-0">
            <div className="flex items-center justify-between px-4 pt-4 pb-2">
              <div className="flex gap-4 font-bold">
                <button onClick={() => setQueueTab('queue')} className={`pb-1 border-b-2 ${queueTab === 'queue' ? 'text-white border-[#1ed760]' : 'text-[#b3b3b3] border-transparent hover:text-white'}`}>תור</button>
                <button onClick={() => setQueueTab('history')} className={`pb-1 border-b-2 ${queueTab === 'history' ? 'text-white border-[#1ed760]' : 'text-[#b3b3b3] border-transparent hover:text-white'}`}>הושמעו לאחרונה</button>
              </div>
              <button onClick={() => setShowQueue(false)} className="text-[#b3b3b3] hover:text-white"><X size={20} /></button>
            </div>

            <div className="flex-1 overflow-y-auto px-2 pb-2">
              {queueTab === 'queue' ? (
                !curItem ? (
                  <div className="text-center text-[#b3b3b3] mt-16 px-6">
                    <ListMusic size={40} className="mx-auto mb-3" />
                    <div className="font-bold text-white mb-1">התור ריק</div>
                    <div className="text-sm">נגן שיר או הוסף שירים לתור בלחיצה ימנית</div>
                  </div>
                ) : (
                  <>
                    <div className="px-2 pt-2 pb-1 text-sm font-bold text-[#b3b3b3]">מנגן כעת</div>
                    <div onClick={() => { if (window.innerWidth < 768) setShowQueue(false); setShowNow(true); }} title="פתח את התצוגה הגדולה" onContextMenu={(e) => openMenuAt(e, curItem.track, curItem.uid)} className="flex items-center gap-3 p-2 rounded-md bg-white/5 cursor-pointer hover:bg-white/10">
                      <ArtistImg artist={curArtist} src={curArt} className="w-12 h-12 rounded shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[#1ed760] font-medium">{curItem.track.title}</div>
                        <div className="truncate text-xs text-[#b3b3b3]">{curArtist?.name || curItem.track.artist_name}</div>
                      </div>
                      {isPlaying && <Equalizer />}
                      <button onClick={(e) => { e.stopPropagation(); toggleLike(curItem.track); }} title="אהבתי" className={`shrink-0 ${curLiked ? 'text-[#1ed760]' : 'text-[#b3b3b3] hover:text-white'}`}><Heart size={16} fill={curLiked ? 'currentColor' : 'none'} /></button>
                      <button onClick={(e) => openMenuAt(e, curItem.track, curItem.uid)} title="עוד אפשרויות" className="shrink-0 text-[#b3b3b3] hover:text-white"><MoreVertical size={16} /></button>
                    </div>

                    <div className="flex items-center justify-between px-2 pt-4 pb-1">
                      <div className="text-sm font-bold text-[#b3b3b3]">הבא בתור ({upcoming.length})</div>
                      {upcoming.length > 0 && <button onClick={clearQueue} className="text-xs font-bold text-[#b3b3b3] hover:text-white hover:underline flex items-center gap-1"><Trash2 size={12} /> נקה תור</button>}
                    </div>
                    {upcoming.length === 0 && (
                      <div className="px-2 py-3 text-sm text-[#b3b3b3]">{autoplay ? 'כשהתור יסתיים, יתווספו אוטומטית שירים דומים' : 'אין עוד שירים בתור'}</div>
                    )}
                    {upcoming.slice(0, queueShow).map((item, k) => {
                      const absIdx = idx + 1 + k;
                      const a = artistsById.get(item.track.artist_id);
                      return (
                        <div
                          key={item.uid} draggable
                          onDragStart={() => setDragIdx(absIdx)}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={() => { if (dragIdx !== null) moveItem(dragIdx, absIdx); setDragIdx(null); }}
                          onDragEnd={() => setDragIdx(null)}
                          onClick={() => jumpTo(absIdx)} onContextMenu={(e) => openMenuAt(e, item.track, item.uid)}
                          className={`group flex items-center gap-2 p-2 rounded-md cursor-pointer hover:bg-white/10 ${dragIdx === absIdx ? 'opacity-40' : ''}`}
                        >
                          <GripVertical size={14} className="text-[#7f7f7f] opacity-0 group-hover:opacity-100 cursor-grab shrink-0" />
                          <div className="relative shrink-0">
                            <ArtistImg artist={a} className="w-10 h-10 rounded" />
                            <div className="absolute inset-0 bg-black/50 rounded hidden group-hover:flex items-center justify-center"><Play size={16} fill="white" /></div>
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm text-white">{item.track.title}</div>
                            <div className="truncate text-xs text-[#b3b3b3]">{a?.name || item.track.artist_name}</div>
                          </div>
                          <button onClick={(e) => openMenuAt(e, item.track, item.uid)} title="עוד אפשרויות" className="shrink-0 text-[#b3b3b3] hover:text-white md:opacity-0 md:group-hover:opacity-100"><MoreVertical size={16} /></button>
                          <span className="text-xs text-[#b3b3b3] group-hover:hidden" dir="ltr">{formatTime(item.track.duration)}</span>
                          <button onClick={(e) => { e.stopPropagation(); removeFromQueue(item.uid); }} title="הסר מהתור" className="hidden group-hover:block text-[#b3b3b3] hover:text-white"><X size={16} /></button>
                        </div>
                      );
                    })}
                    {upcoming.length > queueShow && <div ref={queueMoreRef} className="px-2 py-3 text-xs text-[#b3b3b3]">ועוד {upcoming.length - queueShow} שירים…</div>}
                  </>
                )
              ) : (
                history.length <= 1 ? (
                  <div className="text-center text-[#b3b3b3] mt-16 text-sm">עדיין לא הושמעו שירים קודמים</div>
                ) : (
                  history.slice(1).map((t) => {
                    const a = artistsById.get(t.artist_id);
                    return (
                      <div key={t.id} onClick={() => playList([t])} onContextMenu={(e) => openMenuAt(e, t)} className="group flex items-center gap-3 p-2 rounded-md cursor-pointer hover:bg-white/10">
                        <ArtistImg artist={a} className="w-10 h-10 rounded shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm text-white">{t.title}</div>
                          <div className="truncate text-xs text-[#b3b3b3]">{a?.name || t.artist_name}</div>
                        </div>
                        <button onClick={(e) => openMenuAt(e, t)} title="עוד אפשרויות" className="shrink-0 text-[#b3b3b3] hover:text-white md:opacity-0 md:group-hover:opacity-100"><MoreVertical size={16} /></button>
                      </div>
                    );
                  })
                )
              )}
            </div>

            {queue.length > 0 && !isAndroid && (
              <div className="border-t border-white/10 p-3">
                <button onClick={() => exportM3U(queue.map((q) => q.track), 'queue')} className="text-xs font-bold text-[#b3b3b3] hover:text-white flex items-center gap-1.5"><Download size={14} /> שמור את התור כקובץ M3U</button>
              </div>
            )}
          </aside>
        )}

        {/* ---------- תצוגת נגינה גדולה ---------- */}
        {showNow && curTrack && (
          <div className="above-nav fixed inset-0 z-40 md:absolute md:inset-x-2 md:inset-y-0 md:z-20 md:rounded-lg overflow-hidden flex flex-col transition-colors duration-500 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] md:p-0" style={{ background: `linear-gradient(180deg, ${nowColor} 0%, #121212 88%)`, transition: nowSwipe.style.transition, transform: nowSwipe.off.y > 0 ? `translateY(${nowSwipe.off.y}px)` : undefined }}>
            {/* פס עליון: החלקה למטה סוגרת */}
            <div {...nowSwipe.handlers} className="shrink-0 h-14 md:h-0 flex items-center justify-center md:block" style={{ touchAction: 'none' }}>
              <div className="md:hidden w-10 h-1 rounded-full bg-white/30" />
            </div>
            <button onClick={() => setShowNow(false)} title="סגור" className="absolute top-[max(0.75rem,env(safe-area-inset-top))] md:top-4 right-3 md:right-4 w-10 h-10 rounded-full bg-black/40 hover:bg-black/60 flex items-center justify-center transition"><ChevronDown size={22} /></button>
 <div className="flex-1 min-h-0 overflow-y-auto flex flex-col px-4 pb-2 md:p-8">
             <div className="m-auto w-full flex flex-col items-center gap-3 sm:gap-4 md:gap-8">
              <div {...artSwipe.handlers} className="w-[min(40vh,80vw,440px)] h-[min(40vh,80vw,440px)] [@media(max-height:560px)]:w-[min(30vh,70vw)] [@media(max-height:560px)]:h-[min(30vh,70vw)] md:w-[min(46vh,80vw,440px)] md:h-[min(46vh,80vw,440px)] shrink-0" style={{ ...artSwipe.style, opacity: 1 - Math.min(0.5, Math.abs(artSwipe.off.x) / 400) }}>
                <ArtistImg artist={curArtist} src={curArt} className="w-full h-full rounded-xl shadow-[0_16px_64px_rgba(0,0,0,0.6)] pointer-events-none" />
              </div>
              <div className="text-center max-w-[680px] w-full">
                <h2 className="text-xl sm:text-2xl md:text-4xl font-black leading-tight break-words">{curTrack.title}</h2>
                <button onClick={() => curArtist && openArtist(curArtist)} className="mt-2 text-lg text-white/80 hover:text-white hover:underline">{curArtist?.name || curTrack.artist_name || 'אמן לא ידוע'}</button>
                {curTrack.album && <div className="mt-1 text-sm text-white/50 [@media(max-height:560px)]:hidden">{curTrack.album}</div>}
                <div className="mt-3 sm:mt-4 flex items-center justify-center gap-3">
                  <button onClick={() => toggleLike(curTrack)} title="אהבתי" className={`w-10 h-10 rounded-full bg-black/30 hover:bg-black/50 flex items-center justify-center transition ${curLiked ? 'text-[#1ed760]' : 'text-white/80'}`}><Heart size={20} fill={curLiked ? 'currentColor' : 'none'} /></button>
                  <button onClick={(e) => openMenuAt(e, curTrack, curItem?.uid)} title="עוד אפשרויות" className="w-10 h-10 rounded-full bg-black/30 hover:bg-black/50 flex items-center justify-center text-white/80 transition"><MoreVertical size={20} /></button>
                  <button onClick={() => setShowQueue(true)} title="תור" className="md:hidden w-10 h-10 rounded-full bg-black/30 flex items-center justify-center text-white/80"><ListMusic size={20} /></button>
                  <div className="relative">
                    <button onClick={() => setSleepMenu((v) => !v)} title="טיימר שינה" className={`h-10 min-w-10 px-2 rounded-full bg-black/30 hover:bg-black/50 flex items-center justify-center gap-1 transition ${sleepAt ? 'text-[#1ed760]' : 'text-white/80'}`}>
                      <Moon size={19} />{sleepAt === 'end' ? <span className="text-xs font-bold">סוף</span> : sleepLeft ? <span className="text-xs font-bold">{sleepLeft}′</span> : null}
                    </button>
                    {sleepMenu && (
                      <>
                        <div className="fixed inset-0 z-[5]" onClick={() => setSleepMenu(false)} />
                        <div className="absolute bottom-12 left-1/2 -translate-x-1/2 z-[6] bg-[#282828] rounded-lg shadow-2xl p-1 w-44 text-sm text-right">
                          <div className="px-3 py-1.5 text-xs text-[#b3b3b3]">עצור את הנגינה בעוד…</div>
                          {[15, 30, 45, 60, 90].map((m) => (
                            <button key={m} onClick={() => { setSleepAt(Date.now() + m * 60000); setSleepMenu(false); showToast(`הנגינה תיעצר בעוד ${m} דקות`); }} className="w-full text-right px-3 py-2 rounded hover:bg-white/10">{m} דקות</button>
                          ))}
                          <button onClick={() => { setSleepAt('end'); setSleepMenu(false); showToast('הנגינה תיעצר בסוף השיר'); }} className="w-full text-right px-3 py-2 rounded hover:bg-white/10">בסוף השיר הזה</button>
                          {sleepAt && <button onClick={() => { setSleepAt(null); setSleepMenu(false); showToast('טיימר השינה בוטל'); }} className="w-full text-right px-3 py-2 rounded hover:bg-white/10 text-[#f3727f]">בטל טיימר</button>}
                        </div>
                      </>
                    )}
                  </div>
                </div>
                {/* בטלפון: כל הבקרות כאן (בנגן המוקטן יש רק נגן/השהה) */}
                <div className="md:hidden mt-4 [@media(max-height:560px)]:mt-2 w-full max-w-[440px] mx-auto">
                  <div className="w-full flex items-center gap-2 text-xs text-white/70" dir="ltr">
                    <PlayerProgress audioRef={audioRef} duration={duration} onSeek={seek} />
                    <span className="w-10">{formatTime(duration)}</span>
                  </div>
                  <div className="mt-3 flex items-center justify-between px-2" dir="ltr">
                    <button onClick={toggleShuffle} title="ערבוב" className={`relative ${shuffle ? 'text-[#1ed760]' : 'text-white/70'}`}><Shuffle size={22} />{shuffle && <span className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-[#1ed760]" />}</button>
                    <button onClick={goPrev} className="text-white"><SkipBack size={30} fill="currentColor" /></button>
                    <button onClick={togglePlay} className="w-16 h-16 rounded-full bg-white text-black flex items-center justify-center active:scale-95 transition">
                      {isPlaying ? <Pause size={28} fill="currentColor" /> : <Play size={28} fill="currentColor" className="ml-1" />}
                    </button>
                    <button onClick={() => goNext(true)} className="text-white"><SkipForward size={30} fill="currentColor" /></button>
                    <button onClick={cycleRepeat} title="חזרה" className={`relative ${repeat !== 'off' ? 'text-[#1ed760]' : 'text-white/70'}`}>
                      {repeat === 'one' ? <Repeat1 size={22} /> : <Repeat size={22} />}
                      {repeat !== 'off' && <span className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-[#1ed760]" />}
                    </button>
                  </div>
                </div>
              </div>
             </div>
            </div>
            {upcoming[0] && (
              <div className="shrink-0 px-6 pb-3 md:pb-5 text-xs md:text-sm [@media(max-height:560px)]:hidden text-white/60 truncate text-center">הבא בתור: <span className="text-white/90">{upcoming[0].track.title}</span> • {artistsById.get(upcoming[0].track.artist_id)?.name || upcoming[0].track.artist_name}</div>
            )}
          </div>
        )}
      </div>

      {/* ---------- תפריט לחיצה ימנית ---------- */}
      {dupes && (
        <div className="fixed inset-0 z-[90] bg-black/70 flex items-center justify-center p-3" onClick={() => !dupBusy && setDupes(null)}>
          <div className="bg-[#181818] rounded-xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="p-4 border-b border-white/10 flex items-start gap-3">
              <div className="flex-1">
                <div className="font-bold text-lg">שירים כפולים</div>
                <div className="text-sm text-[#b3b3b3]">{dupes.length ? `${dupes.length} שירים שיש מהם יותר מקובץ אחד. מסומנים למחיקה כל הקבצים חוץ מהגדול (האיכותי) בכל קבוצה; אפשר לשנות.` : 'לא נמצאו כפילויות.'}</div>
              </div>
              <button disabled={!!dupBusy} onClick={() => setDupes(null)} title="סגור" className="text-[#b3b3b3] hover:text-white"><X size={20} /></button>
            </div>
            <div className="overflow-y-auto p-2 flex-1">
              {dupes.map((g, gi) => (
                <div key={gi} className="mb-2 rounded-lg bg-white/5 p-2">
                  <div className="text-xs text-[#b3b3b3] px-1 pb-1">{g.reason === 'sound' ? 'אותו צליל (שם שונה)' : g.reason === 'both' ? 'אותו שם ואותו צליל' : 'אותו שם ואותו אורך'}</div>
                  {g.tracks.map((t) => (
                    <label key={t.id} className="flex items-center gap-2 px-1 py-1.5 rounded hover:bg-white/5 cursor-pointer">
                      <input type="checkbox" checked={dupSel.has(t.id)} onChange={(e) => setDupSel((s0) => { const n = new Set(s0); if (e.target.checked) n.add(t.id); else n.delete(t.id); return n; })} className="accent-[#f3727f] w-4 h-4 shrink-0" />
                      <div className="min-w-0 flex-1">
                        {t.id === g.keep && <span className="inline-block mb-0.5 text-[10px] bg-[#1ed760] text-black font-bold rounded px-1">מומלץ להשאיר</span>}
                        <div className="truncate text-sm">{t.title} <span className="text-[#b3b3b3]">· {t.artist_name}</span></div>
                        <div className="truncate text-xs text-[#7f7f7f]" dir="ltr">{t.file_path}</div>
                      </div>
                      <div className="text-xs text-[#b3b3b3] shrink-0 text-left" dir="ltr">{t.size ? `${(t.size / 1048576).toFixed(1)}MB · ` : ''}{formatTime(t.duration)}</div>
                    </label>
                  ))}
                </div>
              ))}
            </div>
            {dupes.length > 0 && (
              <div className="p-3 border-t border-white/10 flex items-center gap-2">
                <button disabled={!!dupBusy || !dupSel.size} onClick={deleteDupes} className="bg-[#f3727f] text-black font-bold px-4 py-2 rounded-full disabled:opacity-50">{dupBusy || `מחק ${dupSel.size} מסומנים`}</button>
                <button disabled={!!dupBusy} onClick={() => setDupSel(new Set())} className="text-sm text-[#b3b3b3] hover:text-white px-2">בטל סימון</button>
              </div>
            )}
          </div>
        </div>
      )}
      {contextMenu && (
        <FloatingMenu x={contextMenu.x} y={contextMenu.y}>
          <div className="px-3 pt-2 text-[#b3b3b3] truncate">{contextMenu.track.title}</div>
          <div className="px-3 pb-2 text-xs border-b border-white/10 mb-1" title={ctxPrefs.analysis?.error || ''}>
            {analysisLabel(ctxPrefs.analysis)}
            {ctxPrefs.live?.live && <span className="text-[#b3b3b3]"> · הופעה{ctxPrefs.live.manual === true ? ' (סימנת)' : ctxPrefs.live.named ? ' (לפי השם)' : ' (זוהתה)'}</span>}
          </div>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { playFrom(contextMenu.track, [contextMenu.track]); setContextMenu(null); }}><Play size={14} /> נגן עכשיו</button>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { startRadio(contextMenu.track); setContextMenu(null); }}><Shuffle size={14} /> רדיו מהשיר</button>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { playNext(contextMenu.track); setContextMenu(null); }}><SkipForward size={14} /> נגן אחרי השיר הנוכחי</button>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { addToQueue(contextMenu.track); setContextMenu(null); }}><Plus size={14} /> הוסף לסוף התור</button>
          {artistsById.get(contextMenu.track.artist_id) && (
            <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { openArtist(artistsById.get(contextMenu.track.artist_id)!); setContextMenu(null); }}><ArrowRight size={14} /> עבור לעמוד האמן</button>
          )}
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { setMoveFor(contextMenu.track); setMoveQuery(''); setContextMenu(null); }}><Users size={14} /> העבר לאמן אחר…</button>
          <div className="border-t border-white/10 my-1" />
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { const t = contextMenu.track; setContextMenu(null); showTrackInFolder(t); }}><FolderOpen size={14} /> {isAndroid ? 'פתח את התיקייה בסייר הקבצים' : 'הצג בתיקייה'}</button>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { const t = contextMenu.track; setContextMenu(null); openTrackFolderInApp(t); }}><Folder size={14} /> עבור לתיקייה בנגן</button>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { const t = contextMenu.track; setContextMenu(null); openTrackWith(t); }}><ExternalLink size={14} /> פתח באמצעות…</button>
          {isAndroid && <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { const t = contextMenu.track; setContextMenu(null); openTrackWith(t, true); }}><Share2 size={14} /> שתף…</button>}
          {ctxPrefs.analysis && ctxPrefs.analysis.status !== 'done' && (
            <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { const t = contextMenu.track; setContextMenu(null); analyzeTrack(t); }}><ScanLine size={14} /> {ctxPrefs.analysis.status === 'long' ? 'נתח את השיר בכל זאת' : 'נתח את השיר'}</button>
          )}
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2 text-[#f3727f]" onClick={() => { const t = contextMenu.track; setContextMenu(null); deleteTrackFromDevice(t); }}><Trash2 size={14} /> מחק מהמכשיר…</button>
          <div className="border-t border-white/10 my-1" />
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { toggleLike(contextMenu.track); setContextMenu(null); }}><Heart size={14} className={ctxPrefs.liked ? 'text-[#1ed760]' : ''} fill={ctxPrefs.liked ? 'currentColor' : 'none'} /> {ctxPrefs.liked ? 'בטל "אהבתי"' : 'אהבתי'}</button>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { markDislike('track', contextMenu.track); setContextMenu(null); }}><ThumbsDown size={14} /> {ctxPrefs.track ? 'בטל "פחות אהוב" לשיר' : 'פחות אהוב: השיר'}</button>
          {contextMenu.track.artist_id != null && (
            <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { markDislike('artist', contextMenu.track); setContextMenu(null); }}><ThumbsDown size={14} /> {ctxPrefs.artist ? 'בטל "פחות אהוב" לאמן' : 'פחות אהוב: האמן'}</button>
          )}
          {ctxPrefs.live && (
            <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => {
              const t = contextMenu.track, l = ctxPrefs.live!;
              // ידני שתואם לאוטומטי - חוזרים לאוטומטי; אחרת - הפוך ממה שמוצג
              const v = l.manual !== null && l.manual !== l.auto ? null : !l.live;
              (window as any).electronAPI.recSetLive?.(t.id, v).then((r: any) => showToast(r?.live ? 'סומן כהופעה: לא יוצע בתור החכם' : 'סומן כלא הופעה')).catch(() => {});
              setContextMenu(null);
            }}><Mic size={14} /> {ctxPrefs.live.live ? 'זה לא הופעה' : 'זו הופעה'}</button>
          )}
        </FloatingMenu>
      )}

      {folderMenu && (
        <FloatingMenu x={folderMenu.x} y={folderMenu.y}>
          <div className="px-3 py-2 text-[#b3b3b3] truncate border-b border-white/10 mb-1">{folderMenu.name}</div>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { playFolder(folderMenu.path); setFolderMenu(null); }}><Play size={14} /> נגן הכול (כולל תתי־תיקיות)</button>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { playFolder(folderMenu.path, false, false); setFolderMenu(null); }}><Folder size={14} /> נגן רק את התיקייה הזו</button>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { playFolder(folderMenu.path, true); setFolderMenu(null); }}><Shuffle size={14} /> ערבוב</button>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { queueFolder(folderMenu.path); setFolderMenu(null); }}><ListMusic size={14} /> הוסף לתור</button>
          {(folderMenu.isRoot || isAndroid) && (
            <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2 border-t border-white/10 mt-1" onClick={() => { const p = folderMenu.path; setFolderMenu(null); removeRoot(p); }}><Trash2 size={14} /> {folderMenu.isRoot ? 'הסר מהספרייה' : 'הסתר תיקייה זו'}</button>
          )}
        </FloatingMenu>
      )}

      {moveFor && (() => {
        const q = moveQuery.trim();
        const ql = q.toLowerCase();
        const list = artists.filter((a) => a.id !== moveFor.artist_id && (!ql || a.name.toLowerCase().includes(ql)));
        const exact = artists.find((a) => a.name.trim().toLowerCase() === ql);
        return (
          <div className="above-nav fixed inset-0 z-50 bg-black/70 flex items-center justify-center" onClick={() => setMoveFor(null)}>
            <div onClick={(e) => e.stopPropagation()} className="bg-[#282828] rounded-xl w-[440px] max-h-[70vh] flex flex-col shadow-2xl">
              <div className="p-5 pb-3">
                <div className="font-black text-xl">העבר שיר לאמן</div>
                <div className="text-sm text-[#b3b3b3] truncate mt-1">{moveFor.title}</div>
                <input
                  autoFocus value={moveQuery} onChange={(e) => setMoveQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || !q) return;
                    if (exact && exact.id !== moveFor.artist_id) doMove(exact.id);
                    else if (!exact && list.length === 0) doMove(null, q);
                  }}
                  placeholder="חפש אמן או הקלד שם חדש"
                  className="mt-4 w-full bg-[#3a3a3a] rounded-full px-5 py-2.5 text-sm outline-none focus:ring-2 focus:ring-white select-text"
                />
              </div>
              <div className="overflow-y-auto px-2 pb-3">
                {q && !exact && (
                  <button onClick={() => doMove(null, q)} className="w-full flex items-center gap-3 p-2 rounded-md hover:bg-white/10 text-right">
                    <div className="w-10 h-10 rounded-full bg-[#1ed760] text-black flex items-center justify-center shrink-0"><Plus size={20} /></div>
                    <div className="truncate font-medium">צור אמן חדש "{q}"</div>
                  </button>
                )}
                {list.slice(0, 50).map((a) => (
                  <button key={a.id} onClick={() => doMove(a.id)} className="w-full flex items-center gap-3 p-2 rounded-md hover:bg-white/10 text-right">
                    <ArtistImg artist={a} className="w-10 h-10 rounded-full shrink-0" />
                    <div className="min-w-0">
                      <div className="truncate font-medium">{a.name}</div>
                      <div className="text-xs text-[#b3b3b3]">{a.track_count} שירים</div>
                    </div>
                  </button>
                ))}
                {!q && list.length === 0 && <div className="text-center text-[#b3b3b3] text-sm py-6">אין אמנים אחרים</div>}
              </div>
            </div>
          </div>
        );
      })()}

      {artistMenu && (
        <FloatingMenu x={artistMenu.x} y={artistMenu.y}>
          <div className="px-3 py-2 text-[#b3b3b3] truncate border-b border-white/10 mb-1">{artistMenu.artist.name}</div>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { playArtist(artistMenu.artist); setArtistMenu(null); }}><Play size={14} /> נגן</button>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { setMergeFor(artistMenu.artist); setMergeQuery(''); setArtistMenu(null); }}><Users size={14} /> מזג לאמן אחר…</button>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { setStyleFor(artistMenu.artist); setArtistMenu(null); }}><Sparkles size={14} /> סגנון…</button>
          <button className="w-full text-right px-3 py-2 hover:bg-white/10 flex items-center gap-2" onClick={() => { (window as any).electronAPI.recToggleDislike('artist', artistMenu.artist.id); setArtistMenu(null); }}><ThumbsDown size={14} /> {artistDis ? 'בטל "פחות אהוב" לאמן' : 'פחות אהוב: האמן'}</button>
        </FloatingMenu>
      )}

      {quickTag && (() => {
        const groupOf = new Map<number, string>(); for (const g of styleGroups) for (const a of g.artists) groupOf.set(a.id, g.name);
        const names = [...new Set([...styleGroups.map((g) => g.name), ...qtExtra])];
        const ql = qtQuery.trim().toLowerCase();
        const list = artists.filter((a) => !ql || a.name.toLowerCase().includes(ql)).slice().sort((x, y) => (groupOf.has(x.id) ? 1 : 0) - (groupOf.has(y.id) ? 1 : 0) || (y.track_count || 0) - (x.track_count || 0)).slice(0, 300);
        const tagged = groupOf.size;
        return (
          <div className="above-nav fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-3" onClick={() => setQuickTag(false)}>
            <div onClick={(e) => e.stopPropagation()} className="bg-[#282828] rounded-xl w-full max-w-[520px] max-h-[90vh] flex flex-col p-4 sm:p-6 shadow-2xl">
              <div className="font-black text-xl mb-1">סימון סגנונות לאמנים</div>
              <div className="text-sm text-[#b3b3b3] mb-3">התור החכם לא עובר בין קבוצות. מספיקים 10-15 אמנים לקבוצה (למשל "מזרחי", "שקט"), והשאר משויכים לבד לפי הצליל. מסומנים: {tagged}</div>
              <div className="flex gap-2 mb-3">
                <input value={qtNew} onChange={(e) => setQtNew(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && qtNew.trim()) { setQtExtra((x) => [...x, qtNew.trim()]); setQtNew(''); } }} placeholder="קבוצה חדשה…" className="flex-1 min-w-0 bg-[#3a3a3a] rounded-full px-4 py-1.5 text-sm outline-none select-text" />
                <button disabled={!qtNew.trim()} onClick={() => { setQtExtra((x) => [...x, qtNew.trim()]); setQtNew(''); }} className="bg-white text-black font-bold px-4 py-1.5 rounded-full text-sm disabled:opacity-40">הוסף</button>
              </div>
              <input value={qtQuery} onChange={(e) => setQtQuery(e.target.value)} placeholder="חיפוש אמן…" className="bg-[#3a3a3a] rounded-full px-4 py-1.5 text-sm outline-none mb-3 select-text" />
              {!names.length && <div className="text-sm text-[#b3b3b3] mb-2">הוסף קבוצה ראשונה כדי להתחיל</div>}
              <div className="overflow-y-auto -mx-2 px-2 flex-1">
                {list.map((a) => {
                  const cur = groupOf.get(a.id);
                  return (
                    <div key={a.id} className="py-2 border-b border-white/5">
                      <div className="text-sm truncate">{a.name} <span className="text-xs text-[#7f7f7f]">{a.track_count} שירים</span></div>
                      <div className="flex flex-wrap gap-1 mt-1">
                        {names.map((g) => (
                          <button key={g} onClick={() => tagArtist(a.id, cur === g ? null : g)} className={`px-2.5 py-0.5 rounded-full text-xs transition ${cur === g ? 'bg-[#1ed760] text-black font-bold' : 'bg-white/10 hover:bg-white/20'}`}>{g}</button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
              <button onClick={() => setQuickTag(false)} className="mt-4 self-start bg-white text-black font-bold px-6 py-2 rounded-full">סגור</button>
            </div>
          </div>
        );
      })()}

      {styleFor && (() => {
        const mine = styleGroups.find((g) => g.artists.some((a) => a.id === styleFor.id))?.name ?? null;
        return (
          <div className="above-nav fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setStyleFor(null)}>
            <div onClick={(e) => e.stopPropagation()} className="bg-[#282828] rounded-xl w-full max-w-[440px] max-h-[80vh] overflow-y-auto p-6 shadow-2xl">
              <div className="font-black text-xl mb-1">סגנון: {styleFor.name}</div>
              <div className="text-sm text-[#b3b3b3] mb-4">התור החכם לא יעבור בין קבוצות. סמן כמה אמנים בכל קבוצה (עדיף 5 ומעלה, עם הרבה שירים מנותחים), והשאר יסווגו לפי הדמיון אליהם.</div>
              <div className="flex flex-wrap gap-2 mb-4">
                {styleGroups.map((g) => (
                  <button key={g.name} onClick={() => setStyle(g.name)} className={`px-3 py-1.5 rounded-full text-sm font-medium transition ${mine === g.name ? 'bg-[#1ed760] text-black' : 'bg-[#3a3a3a] hover:bg-[#444]'}`}>{g.name} · {g.artists.length}</button>
                ))}
              </div>
              <div className="flex gap-2">
                <input value={styleInput} onChange={(e) => setStyleInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && styleInput.trim()) setStyle(styleInput); }} placeholder="קבוצה חדשה, למשל: מזרחי" className="flex-1 min-w-0 bg-[#3a3a3a] rounded-full px-4 py-2 text-sm outline-none focus:ring-2 focus:ring-white select-text" />
                <button disabled={!styleInput.trim()} onClick={() => setStyle(styleInput)} className="bg-white text-black font-bold px-4 rounded-full text-sm disabled:opacity-40">הוסף</button>
              </div>
              <div className="mt-5 flex items-center justify-between">
                <button onClick={() => setStyleFor(null)} className="bg-white text-black font-bold px-6 py-2 rounded-full hover:scale-105 transition">סגור</button>
                {mine && <button onClick={() => setStyle(null)} className="text-sm text-[#b3b3b3] underline">הסר מקבוצה "{mine}"</button>}
              </div>
            </div>
          </div>
        );
      })()}

      {mergeFor && (() => {
        const ql = mergeQuery.trim().toLowerCase();
        const list = artists.filter((a) => a.id !== mergeFor.id && (!ql || a.name.toLowerCase().includes(ql)));
        const doMerge = async (target: Artist) => {
          setMergeFor(null);
          // האמן שנבחר נשאר (עם השם והתמונה שלו); האמן שממנו מיזגנו נעלם
          await handleMerge(target.id, [target.id, mergeFor.id], target.name);
        };
        return (
          <div className="above-nav fixed inset-0 z-50 bg-black/70 flex items-center justify-center" onClick={() => setMergeFor(null)}>
            <div onClick={(e) => e.stopPropagation()} className="bg-[#282828] rounded-xl w-[440px] max-h-[70vh] flex flex-col shadow-2xl">
              <div className="p-5 pb-3">
                <div className="font-black text-xl">מזג אמן לאמן אחר</div>
                <div className="text-sm text-[#b3b3b3] truncate mt-1">כל השירים של "{mergeFor.name}" יעברו לאמן שתבחר</div>
                <input autoFocus value={mergeQuery} onChange={(e) => setMergeQuery(e.target.value)} placeholder="חפש אמן יעד"
                  onKeyDown={(e) => { if (e.key === 'Enter' && list.length === 1) doMerge(list[0]); }}
                  className="mt-4 w-full bg-[#3a3a3a] rounded-full px-5 py-2.5 text-sm outline-none focus:ring-2 focus:ring-white select-text" />
              </div>
              <div className="overflow-y-auto px-2 pb-3">
                {list.slice(0, 50).map((a) => (
                  <button key={a.id} onClick={() => doMerge(a)} className="w-full flex items-center gap-3 p-2 rounded-md hover:bg-white/10 text-right">
                    <ArtistImg artist={a} className="w-10 h-10 rounded-full shrink-0" />
                    <div className="min-w-0"><div className="truncate font-medium">{a.name}</div><div className="text-xs text-[#b3b3b3]">{a.track_count} שירים</div></div>
                  </button>
                ))}
                {list.length === 0 && <div className="text-center text-[#b3b3b3] text-sm py-6">לא נמצא אמן</div>}
              </div>
            </div>
          </div>
        );
      })()}

      {/* ---------- הודעה קצרה ---------- */}
      {toast && (
        <div className="fixed bottom-36 md:bottom-28 left-1/2 -translate-x-1/2 max-w-[92vw] text-center bg-white text-black font-bold text-sm px-5 py-3 rounded-full shadow-2xl z-50">{toast}</div>
      )}

      {/* ---------- נגן תחתון ---------- */}
      <footer className={`${curTrack ? '' : 'hidden md:flex'} relative md:h-[84px] mx-2 md:mx-0 mt-1 md:mt-0 px-2 md:px-4 py-1.5 md:py-0 flex md:flex-nowrap items-center justify-between shrink-0 rounded-md md:rounded-none bg-[#2a2a2a] md:bg-transparent md:pb-[max(0px,env(safe-area-inset-bottom))]`}>
        {curTrack && <div className="md:hidden absolute bottom-0 inset-x-2"><MiniProgress audioRef={audioRef} duration={duration} /></div>}
        <div {...miniSwipe.handlers} style={miniSwipe.style} onContextMenu={(e) => curTrack && openMenuAt(e, curTrack, curItem?.uid)} className="w-full md:w-[30%] flex items-center gap-3 min-w-0">
          {curTrack ? (
            <>
              <div onClick={() => setShowNow((v) => !v)} title="פתח תצוגה גדולה" className="cursor-pointer shrink-0"><ArtistImg artist={curArtist} src={curArt} className="w-11 h-11 md:w-14 md:h-14 rounded shadow-md" /></div>
              <div onClick={() => isAndroid || window.innerWidth < 768 ? setShowNow(true) : undefined} className="min-w-0 flex-1 md:flex-none">
                <div onClick={(e) => { if (window.innerWidth >= 768) { e.stopPropagation(); setShowNow((v) => !v); } }} className="text-sm font-medium truncate md:hover:underline cursor-pointer">{curTrack.title}</div>
                <div onClick={(e) => { if (window.innerWidth >= 768) { e.stopPropagation(); if (curArtist) openArtist(curArtist); } }} className="text-xs text-[#b3b3b3] truncate md:hover:underline md:hover:text-white cursor-pointer">{curArtist?.name || curTrack.artist_name || 'אמן לא ידוע'}</div>
              </div>
              <button onClick={() => toggleLike(curTrack)} title="אהבתי" className={`shrink-0 transition hover:scale-110 ${curLiked ? 'text-[#1ed760]' : 'text-[#b3b3b3] hover:text-white'}`}><Heart size={18} fill={curLiked ? 'currentColor' : 'none'} /></button>
              <button onClick={(e) => openMenuAt(e, curTrack, curItem?.uid)} title="עוד אפשרויות" className="hidden md:block shrink-0 text-[#b3b3b3] hover:text-white"><MoreVertical size={18} /></button>
              <button onClick={togglePlay} title={isPlaying ? 'השהה' : 'נגן'} className="md:hidden shrink-0 w-9 h-9 flex items-center justify-center text-white">
                {isPlaying ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" />}
              </button>
            </>
          ) : (
            <div className="text-[#7f7f7f] text-sm">בחר שיר כדי להתחיל לנגן</div>
          )}
        </div>

        <div className="hidden md:flex w-[40%] max-w-[722px] flex-col items-center gap-2" dir="ltr">
          <div className="flex items-center gap-5">
            <button onClick={toggleShuffle} title="ערבוב" className={`relative transition hover:scale-105 ${shuffle ? 'text-[#1ed760]' : 'text-[#b3b3b3] hover:text-white'}`}>
              <Shuffle size={18} />{shuffle && <span className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-[#1ed760]" />}
            </button>
            <button onClick={goPrev} className="text-[#b3b3b3] hover:text-white transition"><SkipBack size={22} fill="currentColor" /></button>
            <button onClick={togglePlay} className="w-9 h-9 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 transition">
              {isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" className="ml-0.5" />}
            </button>
            <button onClick={() => goNext(true)} className="text-[#b3b3b3] hover:text-white transition"><SkipForward size={22} fill="currentColor" /></button>
            <button onClick={cycleRepeat} title="חזרה" className={`relative transition hover:scale-105 ${repeat !== 'off' ? 'text-[#1ed760]' : 'text-[#b3b3b3] hover:text-white'}`}>
              {repeat === 'one' ? <Repeat1 size={18} /> : <Repeat size={18} />}
              {repeat !== 'off' && <span className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-[#1ed760]" />}
            </button>
          </div>
          <div className="w-full flex items-center gap-2 text-xs text-[#b3b3b3]">
            <PlayerProgress audioRef={audioRef} duration={duration} onSeek={seek} />
            <span className="w-10">{formatTime(duration)}</span>
          </div>
        </div>

        <div className="hidden md:flex w-[30%] items-center justify-end gap-3 text-[#b3b3b3]" dir="ltr">
          <button onClick={() => setShowQueue((s) => !s)} title="תור" className={`transition ${showQueue ? 'text-[#1ed760]' : 'hover:text-white'}`}><ListMusic size={20} /></button>
          <button onClick={() => setMuted((m) => !m)} className="hover:text-white transition"><VolIcon size={20} /></button>
          <div className="w-24">
            <Slider value={muted ? 0 : volume} max={1} onChange={(v) => { setVolume(v); setMuted(false); }} />
          </div>
        </div>
      </footer>
      {/* ---------- סרגל ניווט תחתון (טלפון) ---------- */}
      <nav ref={navRef} className="md:hidden shrink-0 grid grid-cols-5 pt-1 pb-[max(0.35rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-black via-black to-black/90 text-[10px] relative z-[60]">
        {([
          { k: 'home', label: 'בית', icon: Home, on: view === 'home' && !page && !showQueue && !showNow, act: () => { closeOverlays(); setPage(null); if (view !== 'home') goTo('home'); } },
          { k: 'search', label: 'חיפוש', icon: Search, on: view === 'search' && !page && !showQueue && !showNow, act: () => { closeOverlays(); setPage(null); if (view !== 'search') goTo('search'); setTimeout(() => searchRef.current?.focus(), 50); } },
          { k: 'lib', label: 'הספרייה', icon: Library, on: page === 'library' && !showQueue && !showNow, act: () => { closeOverlays(); setPage('library'); } },
          { k: 'queue', label: 'תור', icon: ListMusic, on: showQueue, act: () => { const v = !showQueue; closeOverlays(); setShowQueue(v); } },
          { k: 'settings', label: 'הגדרות', icon: Settings, on: page === 'settings' && !showQueue && !showNow, act: () => { closeOverlays(); setPage('settings'); } },
        ] as const).map((it) => (
          <button key={it.k} onClick={it.act} className={`flex flex-col items-center gap-0.5 py-1 transition ${it.on ? 'text-white' : 'text-[#9a9a9a]'}`}>
            <it.icon size={22} strokeWidth={it.on ? 2.6 : 2} />
            <span className={it.on ? 'font-bold' : ''}>{it.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
