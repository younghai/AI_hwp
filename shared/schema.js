// 단일 데이터 계약 (SPEC-P1b): draft 섹션·다이어그램의 정식 스키마.
// 생성(validate.js)과 내보내기(server/lib/sections.js)가 같은 normalizer 를 쓰므로
// "생성은 엄격, 내보내기는 느슨" 하던 3중 계약 드리프트가 사라진다.
// 의존성 0 (Zod 등 금지 — 프로젝트 no-framework 원칙).

import { MAX_DIAGRAMS, MAX_EDITABLE_TABLE_ROWS } from './limits.js'
import { EDITABLE_DIAGRAM_TYPES } from './diagramTables.js'

export class ValidationError extends Error {
  constructor(message, path) {
    super(message)
    this.name = 'ValidationError'
    this.path = path
  }
}

export const DIAGRAM_TYPES = ['flowchart', ...EDITABLE_DIAGRAM_TYPES]

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 섹션 1개를 정규화한다. 반환 shape 은 `{heading, body}` — `id` 는 값이 있을 때만
 * 포함된다(id-less 소비자는 추가 키를 보지 않는다).
 *
 * `requireBody` 만 경로별로 다르다:
 * - 생성(AI 응답): true — AI 는 반드시 본문을 채워야 한다.
 * - 내보내기(편집 결과): false — 사용자가 비운 본문은 "빈 슬롯" 의도로 정당하다.
 *   (worker 가 해당 슬롯을 blank 처리해 미리보기==다운로드를 유지한다.)
 * heading 은 양 경로 모두 필수 — 빈 heading 은 깨진 문서를 만든다.
 */
export function normalizeSection(raw, { requireBody = true, index = 0 } = {}) {
  if (!isPlainObject(raw)) {
    throw new ValidationError(`sections[${index}] 가 객체가 아닙니다.`, `$.sections[${index}]`)
  }
  const heading = typeof raw.heading === 'string' ? raw.heading.trim() : ''
  if (typeof raw.body !== 'string') {
    throw new ValidationError(`sections[${index}].body 는 문자열이어야 합니다.`, `$.sections[${index}].body`)
  }
  const body = raw.body.trim()
  if (!heading) {
    throw new ValidationError(`sections[${index}].heading 누락`, `$.sections[${index}].heading`)
  }
  if (requireBody && !body) {
    throw new ValidationError(`sections[${index}].body 누락`, `$.sections[${index}].body`)
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  return id ? { id, heading, body } : { heading, body }
}

export function normalizeSections(raw, { requireBody = true } = {}) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ValidationError('sections 배열이 비어 있거나 잘못되었습니다.', '$.sections')
  }
  return raw.map((section, index) => normalizeSection(section, { requireBody, index }))
}

/**
 * 다이어그램 1개를 정규화한다. 무효(비객체/미지 type)는 null — 호출부가 걸러낸다.
 * `afterSectionId` 는 섹션 id 기반 exact 배치용(값이 있을 때만 포함); legacy
 * `afterSection`(heading 문자열) 은 폴백으로 항상 유지된다.
 * Combined sections+diagrams magic-key 계약은 server/lib/sections.js 문서 참조.
 */
export function normalizeDiagram(spec) {
  if (!isPlainObject(spec)) return null
  const type = typeof spec.type === 'string' ? spec.type.trim() : ''
  if (!DIAGRAM_TYPES.includes(type)) return null
  const title = typeof spec.title === 'string' ? spec.title.trim() : ''
  const afterSection = typeof spec.afterSection === 'string' ? spec.afterSection.trim() : ''
  const afterSectionId = typeof spec.afterSectionId === 'string' ? spec.afterSectionId.trim() : ''
  const data = Array.isArray(spec.data) ? spec.data : []
  if (EDITABLE_DIAGRAM_TYPES.includes(type) && data.some((row) => !isPlainObject(row))) {
    throw new ValidationError('표의 각 행에는 항목과 셀 값이 필요합니다.', '$.diagrams')
  }
  return {
    _diagram: true,
    type,
    title,
    afterSection,
    ...(afterSectionId ? { afterSectionId } : {}),
    data
  }
}

export function normalizeDiagrams(raw) {
  const list = Array.isArray(raw) ? raw : []
  if (list.length > MAX_DIAGRAMS) {
    throw new ValidationError(`다이어그램은 최대 ${MAX_DIAGRAMS}개까지 사용할 수 있습니다.`, '$.diagrams')
  }
  const diagrams = list.map((spec) => normalizeDiagram(spec)).filter(Boolean)
  // Each input row expands into multiple HWPX cell trees in the builder and preview.
  const tableRows = diagrams.reduce((total, spec) => total + (EDITABLE_DIAGRAM_TYPES.includes(spec.type) ? spec.data.length : 0), 0)
  if (tableRows > MAX_EDITABLE_TABLE_ROWS) {
    throw new ValidationError(`일정표와 비교표는 문서당 합계 ${MAX_EDITABLE_TABLE_ROWS.toLocaleString('ko-KR')}행까지 지원합니다.`, '$.diagrams')
  }
  return diagrams
}

// AI 초안 응답의 JSON Schema — 구조화 출력을 지원하는 제공자에게 그대로 보낸다.
// 위 normalizer 와 같은 계약을 서술하며, 응답은 스키마 강제 여부와 무관하게
// validateDraftPayload 를 다시 거친다. `_diagram` 표식은 normalizeDiagram 이 붙인다.
// 모든 object 는 additionalProperties:false + 전 필드 required (제공자 제약).
const TEXT = { type: 'string' }

function strictObject(properties) {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
}

function diagramSchema(type, item) {
  return strictObject({
    type: { type: 'string', enum: [type] },
    title: TEXT,
    afterSection: TEXT,
    data: { type: 'array', items: item }
  })
}

export const DRAFT_JSON_SCHEMA = strictObject({
  summary: TEXT,
  sections: { type: 'array', items: strictObject({ heading: TEXT, body: TEXT }) },
  diagrams: {
    type: 'array',
    items: {
      anyOf: [
        diagramSchema('flowchart', TEXT),
        diagramSchema('timeline', strictObject({ label: TEXT, date: TEXT })),
        diagramSchema('comparison', strictObject({ label: TEXT, a: TEXT, b: TEXT, header_a: TEXT, header_b: TEXT }))
      ]
    }
  }
})
