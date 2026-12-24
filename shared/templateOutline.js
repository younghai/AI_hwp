// 업로드한 양식의 본문 구조 계약 — Python 아웃라인 워커, 서버 프롬프트, 클라이언트
// UI 가 같은 정규화·상한을 쓴다. 클라이언트가 보낸 outline 은 다시 프롬프트로
// 들어가므로 서버 요청 경계에서 이 normalizer 로 재검증한다.
export const MAX_TEMPLATE_OUTLINE_SECTIONS = 40
export const MAX_TEMPLATE_OUTLINE_TITLE = 200
export const MAX_TEMPLATE_HEADING_CHARS = 120
// 한 섹션이 가질 수 있는 본문 단락 수 상한 — 프롬프트 문구와 UI 표시를 오염시키는
// 비정상 값(음수/거대 수/NaN)을 잘라 낸다.
export const MAX_TEMPLATE_SECTION_SLOTS = 30

const OUTLINE_MODES = ['sections', 'append', 'unmappable']

function cleanText(value, limit) {
  // 제목은 프롬프트와 UI 한 줄 표시로 들어가므로 줄바꿈·연속 공백을 접는다.
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : ''
}

function toSlotCount(value) {
  const count = Math.floor(Number(value))
  if (!Number.isFinite(count)) return 0
  return Math.min(Math.max(count, 0), MAX_TEMPLATE_SECTION_SLOTS)
}

/**
 * 아웃라인을 `{mode, title, sections:[{heading, bodySlots}]}` 로 정규화한다.
 * 해석 불가(mode 없음, sections 모드인데 섹션 0개)는 null — 호출부는 아웃라인
 * 없음으로 취급하고 기존 휴리스틱 경로를 유지한다.
 */
export function normalizeTemplateOutline(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const mode = OUTLINE_MODES.includes(raw.mode) ? raw.mode : ''
  if (!mode) return null
  const sections = (Array.isArray(raw.sections) ? raw.sections : [])
    .map((section) => {
      if (!section || typeof section !== 'object') return null
      const heading = cleanText(section.heading, MAX_TEMPLATE_HEADING_CHARS)
      return heading ? { heading, bodySlots: toSlotCount(section.bodySlots) } : null
    })
    .filter(Boolean)
    .slice(0, MAX_TEMPLATE_OUTLINE_SECTIONS)
  if (mode === 'sections' && sections.length === 0) return null
  return { mode, title: cleanText(raw.title, MAX_TEMPLATE_OUTLINE_TITLE), sections }
}

export function countOutlineBodySlots(outline) {
  if (!outline || !Array.isArray(outline.sections)) return 0
  return outline.sections.reduce((total, section) => total + (section.bodySlots || 0), 0)
}
