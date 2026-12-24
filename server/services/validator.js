import path from 'path'
import { runProcess } from '../lib/utils.js'
import { validateWithPolarisDvc } from './polarisValidator.js'
import { repoRoot, scriptsDir, pythonCmd } from '../lib/paths.js'
import { createHttpError } from '../lib/errors.js'

const validatorScript = path.join(scriptsDir, 'validators', 'validate.py')

function validationUnavailable() {
  const error = createHttpError('문서 검증기를 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.', 503)
  error.code = 'HWPX_VALIDATION_UNAVAILABLE'
  return error
}

function isViolation(value) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    typeof value.axis === 'string' &&
    typeof value.code === 'string' &&
    (value.severity === 'error' || value.severity === 'warning') &&
    typeof value.message === 'string'
  )
}

async function runNativeValidator(hwpxPath, signal) {
  const result = await runProcess(
    pythonCmd,
    [validatorScript, hwpxPath, '--format=json'],
    repoRoot,
    { timeoutMs: 15000, signal }
  )
  const raw = result.stdout.trim()
  if (!raw) throw validationUnavailable()

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw validationUnavailable()
  }
  if (
    !parsed ||
    typeof parsed.ok !== 'boolean' ||
    !Array.isArray(parsed.violations) ||
    !parsed.violations.every(isViolation)
  ) {
    throw validationUnavailable()
  }
  const violations = parsed.violations.map((violation) => ({ ...violation, source: 'v3-native' }))
  const hasErrors = violations.some((violation) => violation.severity === 'error')
  if (parsed.ok === hasErrors) throw validationUnavailable()
  const documentViolationExit = result.reason === 'exit 1' && hasErrors
  if (!result.ok && !documentViolationExit) throw validationUnavailable()
  if (result.ok && parsed.ok === false) throw validationUnavailable()
  return { violations, budgetChecks: parsed.budgetChecks }
}

/**
 * HWPX 검증 — native + (옵션) polaris_dvc 를 병행 실행해 결과를 합친다.
 *
 * 반환:
 *   {
 *     ok: boolean,
 *     errorCount, warningCount,
 *     violations: [{ axis, code, severity, message, location, source }],
 *     engines: [{ name, available, violationCount, note? }]
 *   }
 */
export async function validateHwpx(hwpxPath, { docType, signal, fieldWarnings = [] } = {}) {
  const [native, polaris] = await Promise.all([
    runNativeValidator(hwpxPath, signal),
    validateWithPolarisDvc(hwpxPath, { docType, signal })
  ])

  const polarisViolations = (polaris.violations || []).map((v) => ({ ...v, source: 'polaris-dvc' }))
  const mappingWarnings = fieldWarnings
    .filter((value) => isViolation(value) && value.axis === 'content' && value.severity === 'warning')
  const violations = [...native.violations, ...mappingWarnings, ...polarisViolations]
  const errorCount = violations.filter((v) => v.severity === 'error').length
  const warningCount = violations.filter((v) => v.severity === 'warning').length

  return {
    ok: errorCount === 0,
    errorCount,
    warningCount,
    violations,
    ...(native.budgetChecks && { budgetChecks: native.budgetChecks }),
    engines: [
      { name: 'v3-native', available: true, violationCount: native.violations.length },
      {
        name: 'polaris-dvc',
        available: !!polaris.available,
        violationCount: polarisViolations.length,
        note: polaris.reason || polaris.note,
        dvcStrict: polaris.dvcStrict,
        enableSchema: polaris.enableSchema,
        specPath: polaris.specPath
      }
    ]
  }
}
