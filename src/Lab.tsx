import React, { useEffect, useState } from 'react';

// מסך מעבדה (ניסיוני): סריקת שירים למנוע ההמלצות. שלב 1 - בקרות סריקה, התקדמות, שירים ארוכים ושגיאות.
type Prog = { running: boolean; done: number; skipped: number; errors: number; total: number; perMinute: number; etaMinutes: number | null; current: string | null; message: string | null };
type Summary = { skippedShort: number; modelFound: boolean; algoVersion: string; maxSeconds: number; totalTracks: number; done: number; skippedLong: number; errors: number; excludedFromRadio: number; pending: { fresh: number; errors: number; outdated: number; upgradable?: number; tags?: number; harmony?: number; live?: number; flow?: number }; autoScan: boolean; liveScan?: boolean; algoUpgrade?: boolean; heads?: { files: string[]; loaded: string[]; errors: { file: string; error: string }[]; dir: string | null }; progress: Prog };
type Row = { id: number; title: string; duration: number; error?: string; artist_name?: string };

const api = () => (window as any).electronAPI;
const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

export default function Lab({ onPlay }: { onPlay: (t: any) => void }) {
  const [sum, setSum] = useState<Summary | null>(null);
  const [prog, setProg] = useState<Prog | null>(null);
  const [limit, setLimit] = useState(500);
  const [longRows, setLongRows] = useState<Row[]>([]);
  const [errRows, setErrRows] = useState<Row[]>([]);
  const [smoke, setSmoke] = useState<any>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<any[]>([]);
  const [nb, setNb] = useState<any>(null);
  const [exp, setExp] = useState<any>(null);
  const [marksMsg, setMarksMsg] = useState('');
  const [live, setLive] = useState<any>(null);
  const [liveBusy, setLiveBusy] = useState(false);
  const [clu, setClu] = useState<any>(null);
  const [cluBusy, setCluBusy] = useState(false);
  useEffect(() => { api().recClusterSummary().then(setClu).catch(() => {}); }, []);
  const [expBusy, setExpBusy] = useState(false);
  const [half, setHalf] = useState(true);
  const find = async (text: string) => setFound(await api().recFind(text));
  const [selId, setSelId] = useState<number | null>(null);
  const showNeighbors = async (t: any) => { setSelId(t.id); setNb(await api().recNeighbors(t.id)); };
  const [fb, setFb] = useState<any>(null);
  useEffect(() => { api().recFeedbackSummary().then(setFb).catch(() => {}); }, []);
  const [dg, setDg] = useState<any>(null);
  const [dgBusy, setDgBusy] = useState(false);
  const runDiag = async () => { if (selId == null) return; setDgBusy(true); try { setDg(await api().recDiagnose(selId)); } finally { setDgBusy(false); } };
  useEffect(() => { setDg(null); }, [selId]);
  const setW = async (key: string, v: number) => { await api().recSetWeights({ [key]: v }); if (selId != null) setNb(await api().recNeighbors(selId)); };

  const refresh = async () => {
    setSum(await api().recSummary());
    setLongRows(await api().recSkippedLong());
    setErrRows(await api().recErrors());
  };
  useEffect(() => {
    refresh();
    api().onRecProgress((p: Prog) => { setProg(p); if (!p.running) refresh(); });
  }, []);

  const p = prog ?? sum?.progress ?? null;
  const running = !!p?.running;
  const finished = p ? p.done + p.skipped + p.errors : 0;

  return (
    <div className="p-8 max-w-3xl" dir="rtl">
      <h1 className="text-2xl font-bold mb-1">מעבדה</h1>
      <p className="text-sm text-[#b3b3b3] mb-6">ניתוח שירים להמלצות. רץ ברקע בתהליך נפרד, בעדיפות נמוכה, בלי אינטרנט.</p>

      {sum && !sum.modelFound && (
        <div className="bg-[#3a2a1a] text-[#ffb35c] rounded-md p-3 text-sm mb-4">קובץ המודל לא נמצא. שים את <b>effnet.onnx</b> בתיקייה <b>models</b> בתוך תיקיית הפרויקט.</div>
      )}

      {sum?.pending && (
        <div className="bg-[#181818] rounded-lg px-4 py-3 mb-3 text-sm flex flex-wrap items-center gap-x-5 gap-y-2">
          <span>ממתינים לסריקה: <b>{sum.pending.fresh + sum.pending.errors + sum.pending.outdated}</b> <span className="text-xs text-[#b3b3b3]">(חדשים {sum.pending.fresh} · שגיאות לניסיון חוזר {sum.pending.errors} · גרסה ישנה {sum.pending.outdated}{sum.pending.harmony ? ` · השלמת פרופיל הרמוני ${sum.pending.harmony}` : ''}{sum.pending.live ? ` · בדיקת הופעות ${sum.pending.live}` : ''}{sum.pending.flow ? ` · קצב ומעברים ${sum.pending.flow}` : ''})</span></span>
          <label className="flex items-center gap-2 cursor-pointer text-xs text-[#b3b3b3]"><input type="checkbox" checked={!!sum.autoScan} onChange={async (e) => { await api().recSetAutoScan(e.target.checked); setSum(await api().recSummary()); }} className="accent-[#1ed760]" /> סרוק אוטומטית שירים חדשים אחרי הוספה או ריענון</label>
        </div>
      )}
      {sum && (
        <div className="grid grid-cols-4 gap-3 mb-6 text-center">
          {[['נותחו', sum.done], ['דולגו (ארוכים)', sum.skippedLong], ['שגיאות', sum.errors], ['מחוץ לרדיו (מחרוזות)', sum.excludedFromRadio]].map(([l, v]) => (
            <div key={l as string} className="bg-[#181818] rounded-lg py-3"><div className="text-2xl font-bold">{v}</div><div className="text-[11px] text-[#b3b3b3]">{l}</div></div>
          ))}
        </div>
      )}

      {sum?.heads && (
        <div className="bg-[#181818] rounded-lg px-4 py-3 mb-3 text-xs text-[#b3b3b3]">
          <span className="text-white font-bold">סיווגים נוספים (מצב רוח, קול וכו'): </span>
          {sum.heads.files.length
            ? <>נמצאו {sum.heads.files.length} קבצים{sum.heads.loaded.length ? ` (נטענו: ${sum.heads.loaded.join(', ')})` : ' (ייטענו בסריקה הבאה)'}</>
            : <>אין. כדי להוסיף: שים קבצי ‎.pb‎ ו-‎.json‎ בתיקייה <span dir="ltr" className="text-white">{sum.heads.dir || 'models/heads'}</span></>}
          {sum.heads.errors.map((e) => <div key={e.file} className="text-[#f3727f]">{e.file}: {e.error}</div>)}
        </div>
      )}
      {sum && sum.skippedShort > 0 && <div className="text-[11px] text-[#b3b3b3] -mt-4 mb-4">{sum.skippedShort} קבצים קצרים מדי (כנראה לא שירים) דולגו.</div>}
      <div className="bg-[#181818] rounded-lg p-4 mb-6">
        <div className="flex items-center gap-3 mb-3 flex-wrap">
          <label className="text-sm text-[#b3b3b3]">כמה שירים לסרוק (0 = כולם)</label>
          <input type="number" min={0} value={limit} onChange={(e) => setLimit(Number(e.target.value))} disabled={running} className="w-24 bg-[#2a2a2a] rounded px-2 py-1 text-sm" />
          {!running
            ? <button disabled={!sum?.modelFound} onClick={() => api().recStart(limit)} className="bg-[#1ed760] text-black font-bold rounded-full px-5 py-1.5 text-sm disabled:opacity-40">התחל סריקה</button>
            : <button onClick={() => api().recStop()} className="bg-white text-black font-bold rounded-full px-5 py-1.5 text-sm">עצור</button>}
        </div>
        {sum && (
          <label className="flex items-start gap-2 cursor-pointer text-xs text-[#b3b3b3] mb-3">
            <input type="checkbox" disabled={running} checked={!!sum.liveScan} onChange={async (e) => { setSum(await api().recSetLiveScan(e.target.checked)); }} className="accent-[#1ed760] mt-0.5" />
            <span>בדיקת הופעות גם בשירים שכבר נותחו (רעש קהל, מחיאות כפיים). פענוח בלבד, בערך שנייה לשיר. שירים חדשים נבדקים תמיד, בלי זמן נוסף. בלי הבדיקה, הזיהוי נעשה לפי השם וצליל השיר שכבר נותח</span>
          </label>
        )}
        {sum && (sum.pending?.upgradable || sum.pending?.tags || sum.algoUpgrade) ? (
          <label className="flex items-start gap-2 cursor-pointer text-xs text-[#b3b3b3] mb-3">
            <input type="checkbox" disabled={running} checked={!!sum.algoUpgrade} onChange={async (e) => { setSum(await api().recSetAlgoUpgrade(e.target.checked)); }} className="accent-[#1ed760] mt-0.5" />
            <span><b className="text-white">שדרוג הניתוח: בחירת קטעים חכמה{sum.heads?.files.length ? ' וסיווגים נוספים' : ''}</b> ({sum.pending?.upgradable ?? 0} שירים מהגרסה הקודמת{sum.pending?.tags ? `, ${sum.pending.tags} בלי הסיווגים הנוספים` : ''}). הסריקה תנתח מחדש גם אותם, רק מגוף השיר (בלי שקט, פתיחה, דעיכה והפסקות), כך שהדמיון בין שירים מדויק יותר. לוקח כמו ניתוח רגיל; אפשר לעצור ולהמשיך מתי שרוצים, והתור החכם ממשיך לעבוד כל הזמן.</span>
          </label>
        ) : null}
        {p && p.total > 0 && (
          <>
            <div className="h-1.5 bg-[#333] rounded overflow-hidden mb-2"><div className="h-full bg-[#1ed760]" style={{ width: `${(finished / p.total) * 100}%` }} /></div>
            <div className="text-xs text-[#b3b3b3]">
              {finished} / {p.total} · {p.perMinute} שירים בדקה{p.etaMinutes != null && running ? ` · נשארו בערך ${p.etaMinutes} דקות` : ''}
              {p.current && running ? ` · ${p.current}` : ''}
            </div>
          </>
        )}
        {p?.message && <div className="text-xs text-[#ffb35c] mt-2">{p.message}</div>}
      </div>


      <h2 className="font-bold mb-2">בדיקת שכנים: האם ההמלצות מתאימות?</h2>
      <p className="text-xs text-[#b3b3b3] mb-2">בחר שיר, ותראה את 5 השירים הקרובים אליו. לחץ על שם כדי להשמיע ולשפוט באוזן.</p>
      <div className="flex gap-2 mb-2">
        <input value={q} onChange={(e) => { setQ(e.target.value); find(e.target.value); }} placeholder="חפש שיר או אמן שנותחו..." className="flex-1 bg-[#2a2a2a] rounded px-3 py-1.5 text-sm" />
        <button onClick={() => { setQ(''); find(''); }} className="text-sm bg-[#2a2a2a] rounded-full px-4">10 אקראיים</button>
      </div>
      {found.length > 0 && (
        <div className="max-h-48 overflow-auto mb-3">
          {found.map((t) => (
            <div key={t.id} onClick={() => showNeighbors(t)} className="py-1.5 px-2 text-sm cursor-pointer hover:bg-white/10 rounded truncate">{t.title}<span className="text-[#b3b3b3]"> · {t.artist_name || ''}</span></div>
          ))}
        </div>
      )}
      {nb?.error && <div className="text-sm text-[#ffb35c] mb-3">{nb.error}</div>}
      {nb?.query && (
        <div className="bg-[#181818] rounded-lg p-4 mb-6">
          <div className="text-xs text-[#b3b3b3] mb-1">שיר נבחר ({nb.analyzedCount} שירים מנותחים בסך הכול)</div>
          <div className="font-bold cursor-pointer hover:underline" onClick={() => onPlay(nb.query.track)}>{nb.query.track.title}<span className="font-normal text-[#b3b3b3]"> · {nb.query.track.artist_name || ''}</span></div>
          <div className="text-xs text-[#b3b3b3] mb-3" dir="ltr">{nb.query.styles.map((s: any) => `${s.name} (${s.p})`).join('  ·  ')}</div>
          <div className="grid grid-cols-3 gap-3 mb-3 text-[11px] text-[#b3b3b3]">
            {[['sameArtist', 'קנס: אותו אמן'], ['dislikeTrack', 'קנס: שיר "פחות אהוב"'], ['dislikeArtist', 'קנס: אמן "פחות אהוב"']].map(([key, label]) => (
              <label key={key} className="block">{label}: <b className="text-white">{(nb.weights?.[key] ?? 0).toFixed(2)}</b>
                <input type="range" min={0} max={0.4} step={0.01} value={nb.weights?.[key] ?? 0} onChange={(e) => setW(key, Number(e.target.value))} className="w-full accent-[#1ed760]" />
              </label>
            ))}
          </div>
          <label className="block mb-3 text-[11px] text-[#b3b3b3]">משקל סגנונות (Discogs) בציון: <b className="text-white">{(nb.actWeight ?? 0).toFixed(2)}</b> (0 = וקטור בלבד)
            <input type="range" min={0} max={0.8} step={0.05} value={nb.actWeight ?? 0} onChange={async (e) => { await api().recSetRadioOpts({ actWeight: Number(e.target.value) }); api().recFeedbackSummary().then(setFb).catch(() => {}); if (selId != null) { setNb(await api().recNeighbors(selId)); setDg(null); } }} className="w-full accent-[#1ed760]" />
          </label>
          {nb.duplicateCount > 0 && <div className="text-[11px] text-[#ffb35c] mb-2">{nb.duplicateCount} עותקים זהים של השיר הזה בספרייה הוסתרו מהרשימה</div>}
          {nb.neighbors.map((n: any, i: number) => (
            <div key={n.track.id} className="py-2 border-t border-white/5">
              <div className="flex items-center gap-3">
                <span className="text-[#1ed760] font-bold w-12 text-sm" dir="ltr">{n.score.toFixed(3)}</span>
                <span className="flex-1 truncate cursor-pointer hover:underline text-sm" onClick={() => onPlay(n.track)}>{i + 1}. {n.track.title}<span className="text-[#b3b3b3]"> · {n.track.artist_name || ''}</span></span>
                {n.rawScore !== n.score && <span className="text-[10px] text-[#b3b3b3]" dir="ltr">({n.rawScore.toFixed(3)})</span>}
                {n.sameArtist && <span className="text-[10px] text-[#b3b3b3]">אותו אמן</span>}
                {(n.dislikedTrack || n.dislikedArtist) && <span className="text-[10px] text-[#ff7b7b]">פחות אהוב</span>}
                {n.excludedFromRadio && <span className="text-[10px] text-[#ffb35c]">מחרוזת</span>}
              </div>
              <div className="text-[11px] text-[#b3b3b3] pr-14" dir="ltr">{n.styles.map((s: any) => s.name).join('  ·  ')}{n.shared.length ? `   | משותף: ${n.shared.join(', ')}` : ''}</div>
            </div>
          ))}
          <div className="mt-3 pt-3 border-t border-white/10">
            <button onClick={runDiag} disabled={dgBusy} className="text-xs underline text-[#1ed760] disabled:opacity-40">{dgBusy ? 'מחשב...' : 'אבחון: השוואת שיטות דמיון לשיר הזה'}</button>
            {dg?.error && <div className="text-xs text-[#ffb35c] mt-1">{dg.error}</div>}
            {dg?.lists && (
              <div className="mt-3 space-y-4">
                <div className="text-[11px] text-[#b3b3b3]">קבוצה של השיר הנבחר: <b className="text-white">{dg.query.cluster}</b>. ליד כל שכן: קבוצה, ואז ציון וקטור / סגנונות / משולב. "=" פירושו אותה קבוצה.</div>
                {([['vec', 'הווקטור לבד'], ['acts', 'לפי 400 הסגנונות של דיסקוגס לבד'], ['mix', 'משולב (המשקל שנבחר, בלי קנסות)'], ['full', 'ציון מלא עם קנסות (מה שמוצג למעלה)']] as [string, string][]).map(([key, label]) => (
                  <div key={key}>
                    <div className="text-xs font-bold mb-1">{label}</div>
                    {(dg.lists[key] || []).length === 0 && <div className="text-[11px] text-[#b3b3b3]">אין נתונים.</div>}
                    {(dg.lists[key] || []).map((n: any, i: number) => (
                      <div key={n.track.id} className="flex items-center gap-2 text-[11px] py-0.5">
                        <span className="w-5 text-[#b3b3b3]" dir="ltr">{i + 1}</span>
                        <span className="flex-1 truncate cursor-pointer hover:underline" onClick={() => onPlay(n.track)}>{n.track.title}<span className="text-[#b3b3b3]"> · {n.track.artist_name || ''}</span></span>
                        <span className={n.sameCluster ? 'text-[#1ed760]' : 'text-[#ffb35c]'} dir="ltr">{n.sameCluster ? '=' : ''}{n.cluster}</span>
                        <span className="text-[#b3b3b3] w-36 text-left" dir="ltr">{n.vec.toFixed(3)} / {n.acts == null ? '-' : n.acts.toFixed(3)} / {n.mix.toFixed(3)}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <h2 className="font-bold mb-2">משוב ולמידה</h2>
      {fb ? (
        <div className="bg-[#181818] rounded-lg p-4 mb-6 text-sm">
          <p className="text-xs text-[#b3b3b3] mb-3">כל "אהבתי" או "פחות אהוב" על שיר שהתור החכם הציע מתועד יחד עם מה דחף אותו: הצליל הכללי או הסגנונות. אחרי {fb.needed} סימונים כאלה המשקל של הסגנונות מותאם בעדינות למה שאהבת ולמה שלא.</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-3 text-center">
            <div><div className="text-lg font-bold">{fb.likes}</div><div className="text-[11px] text-[#b3b3b3]">אהבתי</div></div>
            <div><div className="text-lg font-bold">{fb.dislikes}</div><div className="text-[11px] text-[#b3b3b3]">פחות אהוב</div></div>
            <div><div className="text-lg font-bold" dir="ltr">{fb.attributed}/{fb.needed}</div><div className="text-[11px] text-[#b3b3b3]">סימונים ללמידה</div></div>
            <div><div className="text-lg font-bold text-[#1ed760]" dir="ltr">{fb.effective.toFixed(2)}</div><div className="text-[11px] text-[#b3b3b3]">משקל סגנונות בשימוש</div></div>
          </div>
          <div className="text-xs text-[#b3b3b3] mb-3" dir="rtl">ידני: <b className="text-white" dir="ltr">{fb.base.toFixed(2)}</b> {fb.learned != null ? <>· נלמד: <b className="text-white" dir="ltr">{fb.learned.toFixed(2)}</b></> : '· עוד אין מספיק משוב ללמידה'}</div>
          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={fb.auto} onChange={async (e) => setFb(await api().recSetActAuto(e.target.checked))} className="accent-[#1ed760]" /> התאמה אוטומטית של המשקל</label>
            <button onClick={async () => { if (confirm('לאפס את המשוב שנאסף ללמידה? ("אהבתי" ו"פחות אהוב" עצמם נשארים)')) setFb(await api().recResetFeedback()); }} className="text-xs underline text-[#b3b3b3] hover:text-white">אפס למידה</button>
          </div>
        </div>
      ) : <div className="text-sm text-[#b3b3b3] mb-6">טוען...</div>}

      <h2 className="font-bold mb-2">לא נסרקו (ארוכים מ-{sum ? Math.round(sum.maxSeconds / 60) : 8} דקות)</h2>
      {longRows.length === 0 ? <div className="text-sm text-[#b3b3b3] mb-6">אין.</div> : (
        <div className="mb-6 max-h-60 overflow-auto">
          {longRows.map((r) => (
            <div key={r.id} className="flex items-center gap-3 py-1.5 text-sm border-b border-white/5">
              <span className="flex-1 truncate">{r.title}<span className="text-[#b3b3b3]"> · {r.artist_name || ''}</span></span>
              <span className="text-xs text-[#b3b3b3]">{fmtTime(r.duration || 0)}</span>
              <button disabled={busyId === r.id} onClick={async () => { setBusyId(r.id); await api().recScanOne(r.id); setBusyId(null); refresh(); }} className="text-xs underline text-[#1ed760] disabled:opacity-40">{busyId === r.id ? 'סורק...' : 'סרוק בכל זאת'}</button>
            </div>
          ))}
        </div>
      )}

      {errRows.length > 0 && (
        <>
          <h2 className="font-bold mb-2">שגיאות</h2>
          <div className="mb-6 max-h-48 overflow-auto text-xs">
            {errRows.map((r) => <div key={r.id} className="py-1 border-b border-white/5"><span>{r.title}</span> <span className="text-[#ff7b7b]">— {r.error}</span></div>)}
          </div>
        </>
      )}

      <h2 className="font-bold mb-2">סגנונות שהתגלו אוטומטית</h2>
      <div className="bg-[#181818] rounded-lg p-4 mb-6 text-sm">
        <p className="text-[#b3b3b3] mb-3">המערכת מקבצת את השירים המנותחים לסגנונות לפי הצליל, בלי סימון ידני. התור החכם מוריד שירים שעוברים לסגנון רחוק. הקבוצות מחושבות מחדש אוטומטית אחרי סריקה.</p>
        <button disabled={cluBusy} onClick={async () => { setCluBusy(true); try { await api().recComputeClusters(); setClu(await api().recClusterSummary()); } finally { setCluBusy(false); } }} className="bg-[#2a2a2a] hover:bg-[#333] rounded-full px-4 py-1.5 disabled:opacity-50">{cluBusy ? 'מחשב...' : clu?.computed ? 'חשב מחדש' : 'חשב סגנונות'}</button>
        {clu?.computed && (
          <div className="mt-4 space-y-3">
            {clu.clusters.map((c: any) => (
              <div key={c.id} className="border-t border-white/10 pt-3">
                <div className="flex justify-between"><b>סגנון {c.id + 1}</b><span className="text-[#b3b3b3]">{c.size} שירים</span></div>
                <div className="text-xs text-[#b3b3b3] mt-1">{c.artists.join(' · ')}</div>
                <div className="text-xs text-[#1ed760] mt-1" dir="ltr">{c.styles.join(' · ')}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      <h2 className="font-bold mb-2">ייצוא לאפליקציית האנדרואיד</h2>
      <div className="bg-[#181818] rounded-lg p-4 mb-6 text-sm">
        <p className="text-[#b3b3b3] mb-3">כותב לתיקייה שתבחר את הווקטורים ואת פרטי השירים (עם טביעת אצבע להתאמה בטלפון), יחד עם קובץ מפרט.</p>
        <label className="flex items-center gap-2 mb-3 cursor-pointer"><input type="checkbox" checked={half} onChange={(e) => setHalf(e.target.checked)} className="accent-[#1ed760] w-4 h-4" /> חצי דיוק (קובץ קטן פי 2; הפגיעה בדמיון נמדדת ומוצגת)</label>
        <button disabled={expBusy} onClick={async () => { setExpBusy(true); try { setExp(await api().recExport(half)); } finally { setExpBusy(false); } }} className="bg-[#2a2a2a] hover:bg-[#333] rounded-full px-4 py-1.5 disabled:opacity-50">{expBusy ? 'מייצא...' : 'ייצא ניתוח'}</button>
        {exp && (
          <div className="mt-3 text-xs text-[#b3b3b3]">
            <div className="mb-1 text-sm text-white">נשמר בתיקייה: <span dir="ltr" className="select-all">{exp.dir}</span> <button onClick={() => api().recOpenPath(exp.dir)} className="underline text-[#1ed760] mr-2">פתח תיקייה</button></div>
            <div className="mb-1">מעבירים לטלפון את שלושת הקבצים: manifest.json, vectors.bin, acts.bin.</div>
            יוצאו {exp.count} שירים ({(exp.bytes / 1048576).toFixed(0)}MB, {exp.dtype}).
            {exp.dtype === 'f16' && <> הפרש דמיון מרבי שנמדד על 2000 זוגות אקראיים: {exp.maxCosineError.toFixed(5)}.</>}
            {exp.fingerprintsComputed > 0 && <> חושבה טביעת אצבע ל-{exp.fingerprintsComputed} שירים.</>}
            {exp.withoutFingerprint > 0 && <span className="text-[#ffb35c]"> {exp.withoutFingerprint} שירים בלי טביעה (קובץ חסר).</span>}
          </div>
        )}
      </div>

      <h2 className="font-bold mb-2">זיהוי הופעות</h2>
      <div className="bg-[#181818] rounded-lg p-4 mb-6 text-sm">
        {!live ? <button onClick={async () => { setLiveBusy(true); try { setLive(await api().recLiveSummary()); } finally { setLiveBusy(false); } }} disabled={liveBusy} className="bg-[#2a2a2a] hover:bg-[#333] rounded-full px-4 py-1.5 disabled:opacity-50">{liveBusy ? 'בודק…' : 'הצג מה זוהה'}</button> : (
          <>
            <div className="mb-2">מזוהות כהופעה: <b>{live.total}</b> מתוך {live.analyzed} · לפי השם {live.named} · סימנת {live.manualLive} · המודל זיהה {live.byModel}{live.manualNot ? ` · סימנת "לא הופעה" ${live.manualNot}` : ''}</div>
            <div className="text-xs text-[#b3b3b3] mb-3">
              {live.model ? `המודל למד מ-${live.model.nPos} הופעות מסומנות; מאפייני קהל נבדקו ב-${live.withFeats} שירים.` : live.heuristic ? 'אין מספיק הופעות מסומנות ללימוד (צריך 12), הזיהוי לפי רעש קהל בלבד.' : 'אין מספיק הופעות מסומנות ללימוד (צריך 12). סמן כמה הופעות בתפריט השיר, או הפעל בדיקת הופעות בסריקה.'}
              {' '}סף: {live.thr} (נקבע ב"הגדרות תור חכם", ברגישות)
            </div>
            {live.found.length > 0 && (
              <>
                <div className="text-xs text-[#b3b3b3] mb-1">מה שהמודל זיהה (בלי שם שמעיד על הופעה), מהבטוח לפחות בטוח. מה שטעה - לחץ "לא הופעה", והמודל ילמד מזה:</div>
                <div className="max-h-72 overflow-y-auto -mx-1">
                  {live.found.map((t: any) => (
                    <div key={t.id} className="flex items-center gap-2 px-1 py-1 hover:bg-white/5 rounded">
                      <span className="w-10 text-xs text-[#b3b3b3]" dir="ltr">{Math.round(t.prob * 100)}%</span>
                      <span className="flex-1 truncate">{t.title} <span className="text-[#b3b3b3]">· {t.artist_name}</span></span>
                      <button onClick={async () => { await api().recSetLive(t.id, false); setLive({ ...live, found: live.found.filter((x: any) => x.id !== t.id) }); }} className="text-xs bg-[#2a2a2a] hover:bg-[#333] rounded-full px-3 py-0.5">לא הופעה</button>
                    </div>
                  ))}
                </div>
              </>
            )}
            <button onClick={async () => { setLiveBusy(true); try { setLive(await api().recLiveSummary()); } finally { setLiveBusy(false); } }} className="mt-3 text-xs underline text-[#b3b3b3]">{liveBusy ? 'מחשב…' : 'רענן'}</button>
          </>
        )}
      </div>

      <h2 className="font-bold mb-2">סנכרון סימונים עם הטלפון</h2>
      <div className="bg-[#181818] rounded-lg p-4 mb-6 text-sm">
        <p className="text-[#b3b3b3] mb-3">"אהבתי", "פחות אהוב" וקבוצות סגנון. השינוי האחרון בכל שיר קובע, כך שאפשר לסמן בשני המכשירים. הייצוא שלמעלה כבר כולל אותם; כאן אפשר להעביר רק אותם (קובץ קטן).</p>
        <div className="flex flex-wrap gap-2">
          <button onClick={async () => { const r = await api().recImportMarks(); if (r) setMarksMsg(`נקלטו מהטלפון: עודכנו ${r.applied} סימונים${r.styles ? `, ${r.styles} קבוצות סגנון` : ''}${r.unmatched ? ` · ${r.unmatched} שירים שלא נמצאו במחשב` : ''}`); }} className="bg-[#2a2a2a] hover:bg-[#333] rounded-full px-4 py-1.5">קלוט מהטלפון (kauto-marks.json)</button>
          <button onClick={async () => { const r = await api().recExportMarks(); if (r) setMarksMsg(`נשמר: ${r.file} (${r.count} סימונים). בטלפון: ייבוא מהמחשב ← בחר קבצים ← הקובץ הזה`); }} className="bg-[#2a2a2a] hover:bg-[#333] rounded-full px-4 py-1.5">ייצא סימונים בלבד</button>
        </div>
        {marksMsg && <div className="mt-3 text-xs text-[#b3b3b3] select-text">{marksMsg}</div>}
      </div>

      <h2 className="font-bold mb-2">בדיקת עשן (אריזה)</h2>
      <button onClick={async () => setSmoke(await api().recSmoke())} className="text-sm bg-[#2a2a2a] rounded-full px-4 py-1.5 mb-2">הרץ בדיקה</button>
      {smoke && <pre dir="ltr" className="text-[11px] bg-[#181818] rounded p-3 overflow-auto">{JSON.stringify(smoke, null, 2)}</pre>}
    </div>
  );
}
