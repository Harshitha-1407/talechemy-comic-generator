const authShell = document.getElementById('auth-shell')
const authForm = document.getElementById('auth-form')
const identityInput = document.getElementById('identity')
const passwordInput = document.getElementById('password')
const displayNameInput = document.getElementById('display-name')
const displayNameField = document.getElementById('display-name-field')
const optionalToggle = document.getElementById('auth-optional-toggle')
const optionalFields = document.getElementById('auth-optional-fields')
const authChecks = document.getElementById('auth-checks')
const defaultThemeInput = document.getElementById('default-theme')
const rememberInput = document.getElementById('remember')
const legacyInput = document.getElementById('import-legacy')
const authError = document.getElementById('auth-error')
const submitButton = document.getElementById('auth-submit')
const demoButton = document.getElementById('demo-button')
const themeButton = document.getElementById('auth-theme-toggle')
let authMode = 'signin'

function applyAuthTheme(theme) {
  const selected = theme === 'dark' ? 'dark' : 'light'
  authShell.classList.toggle('theme-dark', selected === 'dark')
  themeButton.textContent = selected === 'dark' ? '☀' : '☾'
  themeButton.setAttribute('aria-label', selected === 'dark' ? 'Switch to light theme' : 'Switch to dark theme')
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', selected === 'dark' ? '#1A1B26' : '#FDFCF0')
  if (defaultThemeInput) defaultThemeInput.value = selected
}

function showAuthError(message) {
  authError.textContent = message || ''
  authError.hidden = !message
}

function setBusy(button, label, busy) {
  if (!button) return
  if (busy) {
    button.dataset.originalLabel = button.dataset.originalLabel || button.textContent
    button.textContent = label
  } else if (button.dataset.originalLabel) {
    button.textContent = button.dataset.originalLabel
    delete button.dataset.originalLabel
  }
  button.disabled = busy
}

function setOptionalFields(open) {
  optionalFields.hidden = !open
  optionalToggle.setAttribute('aria-expanded', String(open))
  optionalToggle.querySelector('[aria-hidden="true"]').textContent = open ? '−' : '＋'
}

function setAuthMode(mode) {
  authMode = mode === 'signup' ? 'signup' : 'signin'
  const signup = authMode === 'signup'
  document.querySelectorAll('[data-auth-mode]').forEach((tab) => {
    const active = tab.dataset.authMode === authMode
    tab.classList.toggle('active', active)
    tab.setAttribute('aria-selected', String(active))
  })
  displayNameField.hidden = !signup
  optionalToggle.hidden = !signup
  authChecks.hidden = !signup
  if (!signup) setOptionalFields(false)
  displayNameInput.required = signup
  passwordInput.autocomplete = signup ? 'new-password' : 'current-password'
  passwordInput.placeholder = signup ? 'At least 6 characters' : 'Your passphrase'
  document.getElementById('auth-mode-title').textContent = signup ? 'Create your author profile' : 'Sign in to Talechemy'
  document.getElementById('auth-mode-copy').textContent = signup ? 'Only a name and sign-in details are required.' : 'Enter your details or continue with the local demo author.'
  setBusy(submitButton, '', false)
  submitButton.textContent = signup ? 'Create profile' : 'Sign in'
  delete submitButton.dataset.originalLabel
  showAuthError('')
}

async function authRequest(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const contentType = response.headers.get('content-type') || ''
  const data = contentType.includes('application/json') ? await response.json() : await response.text()
  if (!response.ok) {
    throw new Error(data && typeof data === 'object' ? data.error || 'Request failed.' : data || 'Request failed.')
  }
  return data
}

function finishSignIn(data) {
  const theme = data?.project?.settings?.theme || data?.user?.default_theme || 'light'
  localStorage.setItem('talechemy-theme', theme)
  window.location.assign('/')
}

document.querySelectorAll('[data-auth-mode]').forEach((tab) => {
  tab.addEventListener('click', () => setAuthMode(tab.dataset.authMode))
})

optionalToggle.addEventListener('click', () => setOptionalFields(optionalFields.hidden))

authForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  showAuthError('')
  const identity = identityInput.value.trim()
  const password = passwordInput.value
  const signup = authMode === 'signup'
  const displayName = displayNameInput.value.trim()
  if (!identity) return showAuthError('Enter your email or handle.')
  if (signup && displayName.length < 2) return showAuthError('Enter an author name with at least 2 characters.')
  if (password.length < 6) return showAuthError('Use a password or passphrase with at least 6 characters.')

  const body = {
    identity,
    password,
    remember: rememberInput.checked,
    import_legacy: legacyInput.checked,
  }
  if (signup) {
    body.display_name = displayName
    body.author_role = document.getElementById('author-role').value.trim()
    body.bio = document.getElementById('bio').value.trim()
    body.default_theme = defaultThemeInput.value
  }

  setBusy(submitButton, signup ? 'Creating profile…' : 'Signing in…', true)
  demoButton.disabled = true
  try {
    const data = await authRequest(signup ? '/api/auth/register' : '/api/auth/login', body)
    finishSignIn(data)
  } catch (error) {
    showAuthError(error.message)
    setBusy(submitButton, '', false)
    demoButton.disabled = false
  }
})

demoButton.addEventListener('click', async () => {
  showAuthError('')
  setBusy(demoButton, 'Opening demo workspace…', true)
  submitButton.disabled = true
  try {
    const data = await authRequest('/api/auth/demo', { remember: true })
    finishSignIn(data)
  } catch (error) {
    showAuthError(error.message)
    setBusy(demoButton, '', false)
    submitButton.disabled = false
  }
})

document.querySelectorAll('.auth-profile-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    setAuthMode('signin')
    identityInput.value = chip.dataset.identity || ''
    showAuthError('')
    passwordInput.focus()
  })
})

themeButton.addEventListener('click', () => {
  const next = authShell.classList.contains('theme-dark') ? 'light' : 'dark'
  localStorage.setItem('talechemy-theme', next)
  applyAuthTheme(next)
})

const savedTheme = localStorage.getItem('talechemy-theme')
const systemTheme = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
applyAuthTheme(savedTheme || systemTheme)
