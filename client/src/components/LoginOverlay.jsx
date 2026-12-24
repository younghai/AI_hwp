import { useRef, useState } from 'react'
import { useFocusTrap } from '../hooks/useFocusTrap.js'

export function LoginOverlay({ onLogin, onClose }) {
  const overlayRef = useRef(null)
  const [popupBlocked, setPopupBlocked] = useState(false)
  useFocusTrap(overlayRef, true)

  return (
    <div
      className="login-overlay"
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="download-login-title"
      aria-describedby="download-login-description"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
    >
      <div className="login-card">
        <h2 id="download-login-title">다운로드하려면 로그인하세요</h2>
        <p className="login-desc" id="download-login-description">
          Google 계정으로 로그인하면 지금 만든 문서를 받을 수 있습니다.
        </p>
        <button type="button" className="google-login-btn" onClick={() => setPopupBlocked(onLogin({ keepWorkspace: true }) === false)}>
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
          </svg>
          Google 로그인
        </button>
        {popupBlocked && <p className="login-popup-error" role="alert">브라우저에서 팝업을 허용한 뒤 다시 시도해 주세요.</p>}
        <button type="button" className="login-dismiss-btn" onClick={onClose}>나중에</button>
      </div>
    </div>
  )
}
