import { getPasswordValidationChecks, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../lib/auth'

type PasswordRequirementsProps = {
  password: string
}

export function PasswordRequirements({ password }: PasswordRequirementsProps) {
  const checks = getPasswordValidationChecks(password)
  const hasInput = password.length > 0

  const rules = [
    {
      label: `Độ dài từ ${PASSWORD_MIN_LENGTH} đến ${PASSWORD_MAX_LENGTH} ký tự (hiện tại: ${password.length})`,
      passed: checks.length,
    },
    {
      label: 'Có ít nhất 1 chữ cái (a-z hoặc A-Z)',
      passed: checks.hasLetter,
    },
    {
      label: 'Có ít nhất 1 chữ số (0-9)',
      passed: checks.hasNumber,
    },
  ]

  return (
    <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
      <p className="font-bold text-slate-700">Yêu cầu mật khẩu:</p>
      <ul className="mt-1.5 space-y-1">
        {rules.map((rule) => {
          const colorClass = rule.passed
            ? 'text-emerald-700 font-semibold'
            : hasInput
              ? 'text-amber-700'
              : 'text-slate-500'
          return (
            <li key={rule.label} className={`flex items-center gap-1.5 ${colorClass}`}>
              <span aria-hidden="true">{rule.passed ? '✓' : '•'}</span>
              <span>{rule.label}</span>
            </li>
          )
        })}
      </ul>
      <p className="mt-1.5 text-[11px] text-slate-500">
        Có thể kèm ký tự đặc biệt. Ví dụ hợp lệ: <code className="rounded bg-white px-1 py-0.5 font-semibold text-slate-700">PcStore12</code> hoặc <code className="rounded bg-white px-1 py-0.5 font-semibold text-slate-700">User@2026</code>.
      </p>
    </div>
  )
}
