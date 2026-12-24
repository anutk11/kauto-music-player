import React from 'react'
import ReactDOM from 'react-dom/client'
import { installAndroidApi } from '../src/android/shim'
import '../src/index.css'

// קודם מתקינים את ה-API (במקום Electron), ורק אחר כך טוענים את האפליקציה
// קוד המסך נטען במקביל לטעינת הנתונים (ולא אחריה)
const appModule = import('../src/App')
installAndroidApi().then(async () => {
  const { default: App } = await appModule
  ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)
  // אחרי שהמסך הראשון צויר: רישום זמני הפתיחה
  requestAnimationFrame(() => setTimeout(() => (window as any).__kauto?.bootDone?.(), 0))
})
