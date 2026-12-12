export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 12
export const PASSWORD_RULE_MESSAGE =
  'Password must be 8 to 12 characters and include both letters and numbers'

/** Returns true when the password is an 8-12 character string containing at least one letter and one digit. */
export function isValidPassword(password: unknown): password is string {
  return (
    typeof password === 'string'
    && password.length >= PASSWORD_MIN_LENGTH
    && password.length <= PASSWORD_MAX_LENGTH
    && /[A-Za-z]/.test(password)
    && /\d/.test(password)
  )
}
