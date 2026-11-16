# Kauto Music Player

נגן מוזיקה עם המלצות מקומיות (בלי אינטרנט).

- **מחשב (Electron):** `npm install` ואז `npm run dev` / `npm run build`. הניתוח (EffNet ONNX) רץ במחשב.
- **טלפון (Android, Capacitor):** אותו ממשק React. נבנה אוטומטית ב-GitHub Actions; ה-APK העדכני ב-Releases (`apk-latest`).
  - הספרייה נטענת מהמכשיר. את הניתוח מייצאים מהמחשב (מעבדה > ייצוא לאפליקציית האנדרואיד) ומייבאים בטלפון (הגדרות > ייבוא ניתוח מהמחשב).
  - בניית ממשק הטלפון מקומית: `npm run android:sync`.
