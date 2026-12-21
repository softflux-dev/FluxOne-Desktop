// App shell: Redux → theme → auth funnel → POS context → router.

import { Provider } from 'react-redux'
import { RouterProvider } from 'react-router-dom'
import { Toaster } from 'sonner'
import { AuthProvider } from '@/context/AuthContext'
import { ThemeProvider } from '@/context/ThemeContext'
import { store } from '@/rtk/store'
import { router } from '@/router'

export default function App() {
  return (
    <Provider store={store}>
      <ThemeProvider>
        <AuthProvider>
          <RouterProvider router={router} />
          {/* Below sticky h-14 header so toasts never cover nav (QA TC-Header view block) */}
          <Toaster
            position="top-right"
            richColors
            closeButton
            offset={{ top: '4.5rem' }}
          />
        </AuthProvider>
      </ThemeProvider>
    </Provider>
  )
}
