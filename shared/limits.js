// Upload/data size limits shared by client (pre-flight UX) and server (multer
// hard limit). Keep both sides reading the SAME constant so the client never
// promises a size the server rejects (review FE-02).
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
export const MAX_UPLOAD_MB = Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))
// Client-rasterized diagram PNGs (review B1) — server rejects anything larger.
export const MAX_DIAGRAM_PNG_BYTES = 2 * 1024 * 1024
export const MAX_DIAGRAMS = 20
export const MAX_EDITABLE_TABLE_ROWS = 2000
export const MAX_EXPORT_BYTES = MAX_UPLOAD_BYTES + MAX_DIAGRAMS * MAX_DIAGRAM_PNG_BYTES + 1024 * 1024

// AI 프롬프트로 들어가는 입력의 상한. 클라이언트는 입력 UI에서, 서버는 요청 경계에서
// 같은 값을 강제한다 — 클라이언트만 자르면 API를 직접 호출해 우회할 수 있다.
export const MAX_SOURCE_TEXT_CHARS = 12000
export const MAX_GOAL_CHARS = 400
export const MAX_NOTES_CHARS = 300
// 회사명·제목·섹션 제목·문서 정보 값처럼 한 줄짜리 입력.
export const MAX_SHORT_FIELD_CHARS = 300
export const MAX_OTHER_HEADINGS = 100
