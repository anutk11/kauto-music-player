import React from 'react'
import ReactDOM from 'react-dom/client'
import { installAndroidApi } from '../src/android/shim'
import '../src/index.css'

// קודם מתקינים את ה-API (במקום Electron), ורק אחר כך טוענים את האפליקציה
installAndroidApi().then(async () => {
  const { default: App } = await import('../src/App')
  ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)
  // אחרי שהמסך הראשון צויר: רישום זמני הפתיחה
  requestAnimationFrame(() => setTimeout(() => (window as any).__kauto?.bootDone?.(), 0))
})
