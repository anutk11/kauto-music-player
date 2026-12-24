import React from 'react'
import ReactDOM from 'react-dom/client'
import { installAndroidApi } from '../src/android/shim'
import '../src/index.css'

// קודם מתחילים להתקין את ה-API (במקום Electron): החיבור עצמו מוגדר מיד, והנתונים נטענים ברקע.
// קוד המסך נטען במקביל לנתונים (ולא אחריהם), והמסך מוצג כשהנתונים מוכנים
const ready = installAndroidApi()
const appModule = import('../src/App')
ready.then(async () => {
  const { default: App } = await appModule
  ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)
  // אחרי שהמסך הראשון צויר: רישום זמני הפתיחה
  requestAnimationFrame(() => setTimeout(() => (window as any).__kauto?.bootDone?.(), 0))
})
