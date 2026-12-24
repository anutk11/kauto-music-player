import Database from 'better-sqlite3';
import path from 'node:path';
import { app } from 'electron';

function addColumn(db: Database.Database, table: string, column: string, def: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  }
}

export function setupDB() {
  const dbPath = path.join(app.getPath('userData'), 'music-app-v3.sqlite');
  const db = new Database(dbPath);

  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS artists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      mbid TEXT,
      image_path TEXT
    );

    CREATE TABLE IF NOT EXISTS tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      artist_id INTEGER,
      album TEXT,
      file_path TEXT UNIQUE NOT NULL,
      duration INTEGER,
      FOREIGN KEY(artist_id) REFERENCES artists(id)
    );
  `);

  // מיגרציות - מוסיפות עמודות חדשות למסד קיים בלי למחוק אותו
  addColumn(db, 'artists', 'image_source', 'TEXT');            // embedded | web | manual
  addColumn(db, 'artists', 'image_checked', 'INTEGER DEFAULT 0'); // ניסינו להוריד ולא נמצא
  addColumn(db, 'tracks', 'replay_gain', 'REAL');              // dB, לנרמול עוצמה
  addColumn(db, 'tracks', 'track_no', 'INTEGER');
  addColumn(db, 'tracks', 'added_at', 'INTEGER');
  addColumn(db, 'tracks', 'file_mtime', 'INTEGER');            // זמן שינוי הקובץ בעת הקריאה האחרונה (לריענון)

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist_id);
    CREATE INDEX IF NOT EXISTS idx_artists_name ON artists(name);
  `);

  // פלייליסטים שמורים (אוסף אמנים) ושורשי התיקיות שיובאו לספרייה
  db.exec(`
    CREATE TABLE IF NOT EXISTS playlists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS playlist_artists (
      playlist_id INTEGER NOT NULL,
      artist_id INTEGER NOT NULL,
      PRIMARY KEY (playlist_id, artist_id)
    );
    CREATE TABLE IF NOT EXISTS library_roots (
      path TEXT PRIMARY KEY
    );
  `);

  // מנוע ההמלצות: תוצאת ניתוח לכל שיר + הגדרות. נמחק אוטומטית יחד עם השיר (טריגר, כי foreign_keys כבוי)
  db.exec(`
    CREATE TABLE IF NOT EXISTS track_analysis (
      track_id INTEGER PRIMARY KEY,
      status TEXT NOT NULL,          -- done | skipped_long | error
      algo_version TEXT,
      vector BLOB,                   -- 1280 float32, מנורמל L2
      activations BLOB,              -- 400 float32 (סגנונות Discogs)
      patches INTEGER,
      duration_sec REAL,
      decode_ms INTEGER,
      infer_ms INTEGER,
      fingerprint TEXT,              -- גודל + hash של אמצע וסוף הקובץ, לזיהוי שיר בין מכשירים
      exclude_radio INTEGER DEFAULT 0, -- מחרוזת/מיקס לפי השם: מוצא מהרדיו בלבד
      error TEXT,
      analyzed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_analysis_status ON track_analysis(status);
    CREATE TRIGGER IF NOT EXISTS trg_tracks_delete_analysis AFTER DELETE ON tracks
      BEGIN DELETE FROM track_analysis WHERE track_id = OLD.id; END;
    CREATE TABLE IF NOT EXISTS track_cluster (  -- סגנון שהתגלה אוטומטית (אשכול) לכל שיר מנותח
      track_id INTEGER PRIMARY KEY,
      cluster INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS artist_style (  -- קבוצת סגנון (בהגדרת המשתמש) לכל אמן, למשל "מזרחי" או "שקט"
      artist_id INTEGER PRIMARY KEY,
      grp TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS artist_not_same (  -- זוגות אמנים שהמשתמש קבע שהם שונים (a < b)
      a INTEGER NOT NULL,
      b INTEGER NOT NULL,
      PRIMARY KEY (a, b)
    );
    CREATE TABLE IF NOT EXISTS rec_dislikes (  -- 'פחות אהוב' ידני, על שיר או על אמן
      kind TEXT NOT NULL,              -- track | artist
      id INTEGER NOT NULL,
      PRIMARY KEY (kind, id)
    );
    CREATE TABLE IF NOT EXISTS track_harmony (  -- פרופיל הרמוני (24 רבעי טון) לכל שיר, בנפרד מהווקטור כדי שהוספתו לא תפסול ניתוחים קיימים
      track_id INTEGER PRIMARY KEY,
      version INTEGER NOT NULL,
      profile BLOB
    );
    CREATE TRIGGER IF NOT EXISTS trg_tracks_delete_harmony AFTER DELETE ON tracks
      BEGIN DELETE FROM track_harmony WHERE track_id = OLD.id; END;
    CREATE TABLE IF NOT EXISTS track_live (  -- מאפייני "הופעה חיה" מהשמע (רעש קהל, מחיאות כפיים וכו'), 16 מספרים; NULL = נבדק ואין
      track_id INTEGER PRIMARY KEY,
      version INTEGER NOT NULL,
      feats BLOB
    );
    CREATE TABLE IF NOT EXISTS track_tags (  -- סיווגים נוספים (מצב רוח, קול וכו'): JSON {ראש: [הסתברויות]}; sig = אילו ראשים היו בזמן הניתוח
      track_id INTEGER PRIMARY KEY,
      sig TEXT NOT NULL,
      data TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS trg_tracks_delete_tags AFTER DELETE ON tracks
      BEGIN DELETE FROM track_tags WHERE track_id = OLD.id; END;
    CREATE TABLE IF NOT EXISTS play_stats (  -- השמעות: כמה פעמים (30 שניות או חצי שיר), עד הסוף, דילוגים מהירים, ומתי לאחרונה
      track_id INTEGER PRIMARY KEY,
      plays INTEGER NOT NULL DEFAULT 0,
      full_plays INTEGER NOT NULL DEFAULT 0,
      quick_skips INTEGER NOT NULL DEFAULT 0,
      last_played INTEGER
    );
    CREATE TRIGGER IF NOT EXISTS trg_tracks_delete_plays AFTER DELETE ON tracks
      BEGIN DELETE FROM play_stats WHERE track_id = OLD.id; END;
    CREATE TABLE IF NOT EXISTS track_flow (  -- "זרימה": התחלה/סוף אמיתיים, דעיכה, קצב ועוצמה (8 מספרים); NULL = נבדק ואין
      track_id INTEGER PRIMARY KEY,
      version INTEGER NOT NULL,
      feats BLOB
    );
    CREATE TRIGGER IF NOT EXISTS trg_tracks_delete_flow AFTER DELETE ON tracks
      BEGIN DELETE FROM track_flow WHERE track_id = OLD.id; END;
    CREATE TABLE IF NOT EXISTS rec_live (  -- סימון ידני: 1 = הופעה, 0 = לא הופעה (גובר על הזיהוי האוטומטי)
      track_id INTEGER PRIMARY KEY,
      live INTEGER NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS trg_tracks_delete_live AFTER DELETE ON tracks
      BEGIN DELETE FROM track_live WHERE track_id = OLD.id; DELETE FROM rec_live WHERE track_id = OLD.id; END;
    CREATE TABLE IF NOT EXISTS rec_skips (  -- דילוג מהיר על שיר שהתור החכם הציע (אות שלילי חלש)
      track_id INTEGER NOT NULL,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rec_skips_track ON rec_skips(track_id);
    CREATE TABLE IF NOT EXISTS rec_mark_state (  -- זמן השינוי האחרון של כל סימון (גם ביטול), לסנכרון עם הטלפון: השינוי המאוחר מנצח
      kind TEXT NOT NULL,              -- like | dt (פחות אהוב לשיר) | da (פחות אהוב לאמן)
      id INTEGER NOT NULL,
      on_ INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      PRIMARY KEY (kind, id)
    );
    CREATE TABLE IF NOT EXISTS rec_likes (  -- לייק על שיר
      track_id INTEGER PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS rec_picks (  -- שירים שהתור החכם הציע, ומה דחף כל אחד (וקטור מול סגנונות), ללמידת המשקל
      track_id INTEGER PRIMARY KEY,
      vec_dev REAL NOT NULL,
      act_dev REAL NOT NULL,
      ts INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rec_feedback (  -- משוב (לייק/פחות אהוב) על שירים שהוצעו; שיר אחד = סימון אחרון
      track_id INTEGER PRIMARY KEY,
      positive INTEGER NOT NULL,
      vec_dev REAL NOT NULL,
      act_dev REAL NOT NULL,
      ts INTEGER NOT NULL
    );
    -- שיר שנמחק מהספרייה: גם הלייק, "פחות אהוב", האשכול, הדילוגים וההצעות שלו נמחקים (אחרת נשארות שורות יתומות שמשפיעות על הלמידה)
    CREATE TRIGGER IF NOT EXISTS trg_tracks_delete_prefs AFTER DELETE ON tracks
      BEGIN
        DELETE FROM rec_likes WHERE track_id = OLD.id;
        DELETE FROM rec_dislikes WHERE kind = 'track' AND id = OLD.id;
        DELETE FROM track_cluster WHERE track_id = OLD.id;
        DELETE FROM rec_skips WHERE track_id = OLD.id;
        DELETE FROM rec_picks WHERE track_id = OLD.id;
        DELETE FROM rec_feedback WHERE track_id = OLD.id;
      END;
    CREATE TABLE IF NOT EXISTS rec_settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  return db;
}
