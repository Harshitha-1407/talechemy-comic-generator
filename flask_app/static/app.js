const screen = document.getElementById('screen')
const shell = document.getElementById('app-shell')
const modalRoot = document.getElementById('modal-root')
const drawerRoot = document.getElementById('drawer-root')
const toastRoot = document.getElementById('toast-root')
const state = { project: null, user: null, worlds: [], world: null, view: 'home', sceneId: null, characterId: null, panelId: null, panels: [], settings: {}, filter: 'All', sort: 'Recent', search: '', selectedExcerpt: '', museTool: 'Brainstorm', theme: 'light', saveTimer: null, saveRequest: null, notificationsOpen: false, fullScreen: false, insightData: null, ai: null, viewStartedAt: Date.now(), undoStack: [], redoStack: [], historySceneId: null, lastEditorValue: '', collapsedChapters: new Set(), relationshipView: 'dossiers', graphNodes: {}, graphLayoutKey: '', graphZoom: 1, graphPan: { x: 0, y: 0 }, graphSelected: null, graphFilterType: 'All', graphStrength: 1, graphSearch: '', graphHover: null, graphLinkMode: false, graphLinkFrom: null, graphDrag: null, graphPanDrag: null, graphSuppressClick: false, panelsLoading: false, panelsError: '', panelBusy: {}, panelDraftCount: 4 }
let coverPreviewUrl = null
const navigationNames = { home: 'My worlds', world: 'World overview', characters: 'The Cast', manuscript: 'Manuscript', muse: 'The Muse', comic: 'Comic studio', insights: 'Insights & folio', inspiration: 'Inspiration shelf', settings: 'Preferences & study' }

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])
}

function prettyDate(value) {
  if (!value) return 'Not edited yet'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Recently'
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000))
  if (seconds < 60) return 'Just now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} hr ago`
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function countWords(text) {
  return (String(text || '').match(/[\p{L}\p{N}’'-]+/gu) || []).length
}

function setSaveState(value, label) {
  const status = document.getElementById('save-state')
  const text = document.getElementById('save-state-text')
  if (!status || !text) return
  status.dataset.state = value
  text.textContent = label
}

function notify(message, type = 'success') {
  if (state.settings?.notifications === false && type !== 'error') return
  const toast = document.createElement('div')
  toast.className = `toast ${type}`
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status')
  toast.textContent = message
  toastRoot.append(toast)
  window.setTimeout(() => toast.remove(), 3800)
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {})
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  const method = String(options.method || 'GET').toUpperCase()
  const isMutation = !['GET', 'HEAD'].includes(method) && !path.startsWith('/api/ai/')
  if (isMutation) setSaveState('saving', 'Saving…')
  let response
  try {
    response = await fetch(path, { credentials: 'same-origin', ...options, headers })
  } catch {
    if (isMutation) setSaveState('failed', 'Save failed')
    throw new Error('Could not reach the Talechemy server. Your unsaved text is still in this page; check that the Flask server is running.')
  }
  const contentType = response.headers.get('content-type') || ''
  const body = contentType.includes('application/json') ? await response.json() : await response.text()
  if (!response.ok) {
    if (isMutation) setSaveState('failed', 'Save failed')
    const error = new Error(body && typeof body === 'object' ? body.error || 'Request failed.' : body || 'Request failed.')
    error.status = response.status
    if (response.status === 401 && !path.startsWith('/api/auth/')) window.location.assign('/login')
    throw error
  }
  if (isMutation) setSaveState('saved', 'Saved')
  return body
}

async function uploadFile(file) {
  if (!file) return null
  const form = new FormData()
  form.append('file', file)
  return api('/api/uploads', { method: 'POST', body: form })
}

async function loadWorkspace() {
  screen.innerHTML = '<div class="empty-state"><span class="empty-icon">*</span><h3>Opening your sanctuary…</h3><p>Connecting to your local story library.</p></div>'
  try {
    const data = await api('/api/bootstrap')
    state.project = data.project
    state.user = data.user || null
    state.settings = data.project.settings || {}
    state.worlds = data.worlds || []
    state.theme = state.settings.theme || state.user?.default_theme || (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    applyTheme()
    document.getElementById('workspace-name').textContent = data.project.name || 'My workspace'
    updateProfileChrome()
    document.getElementById('world-count').textContent = String(state.worlds.length)
    const recentCount = state.worlds.filter((world) => Date.now() - new Date(world.updated_at || 0).getTime() < 86400000).length
    const badge = document.getElementById('notification-count')
    if (badge) badge.textContent = String(recentCount)
    const selected = state.worlds.find((world) => world.id === state.world?.id) || state.worlds[0] || null
    state.world = selected ? await api(`/api/worlds/${selected.id}`) : null
    if (state.world && !state.sceneId) state.sceneId = state.world.last_scene_id || state.world.chapters[0]?.scenes[0]?.id || null
    setSaveState('saved', 'Saved')
    render()
  } catch (error) {
    if (error.status === 401) {
      window.location.assign('/login')
      return
    }
    screen.innerHTML = `<div class="empty-state"><span class="empty-icon">!</span><h3>We couldn’t open this workspace.</h3><p>${escapeHtml(error.message)}</p><button class="primary-button" data-action="reload">Try again</button></div>`
    setSaveState('failed', 'Load failed')
  }
}

function authorName() {
  return state.user?.display_name || state.settings.author_name || 'Story keeper'
}

function updateProfileChrome() {
  const name = authorName()
  const nameNode = document.getElementById('profile-name')
  if (nameNode) nameNode.textContent = name
  const avatar = document.querySelector('.profile-row .avatar')
  if (avatar) {
    avatar.innerHTML = state.user?.avatar_url ? `<img src="${escapeHtml(state.user.avatar_url)}" alt="">` : escapeHtml(name.charAt(0).toUpperCase() || 'A')
  }
  const subtitle = document.querySelector('.profile-row .profile-copy small')
  if (subtitle) subtitle.textContent = state.user?.author_role || 'Local workspace'
}

function applyTheme() {
  shell.classList.toggle('theme-dark', state.theme === 'dark')
  localStorage.setItem('talechemy-theme', state.theme)
  shell.classList.toggle('sidebar-collapsed', state.settings.sidebar_collapsed === true)
  document.querySelectorAll('.sidebar .nav-link').forEach((item) => { item.title = state.settings.sidebar_collapsed === true ? item.textContent.trim() : '' })
  const sidebarToggle = document.getElementById('sidebar-toggle')
  sidebarToggle?.setAttribute('aria-expanded', String(state.settings.sidebar_collapsed !== true))
  sidebarToggle?.setAttribute('aria-label', state.settings.sidebar_collapsed === true ? 'Expand navigation' : 'Collapse navigation')
  const toggle = document.getElementById('theme-toggle')
  toggle.setAttribute('aria-label', state.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme')
  toggle.innerHTML = state.theme === 'dark' ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>' : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.5 15.5A8 8 0 0 1 8.5 4.5a8 8 0 1 0 11 11Z"/></svg>'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', state.theme === 'dark' ? '#1A1B26' : '#FDFCF0')
}

function currentScene() {
  for (const chapter of state.world?.chapters || []) {
    const scene = chapter.scenes.find((item) => item.id === state.sceneId)
    if (scene) return { ...scene, chapterTitle: chapter.title, chapterId: chapter.id }
  }
  const firstChapter = state.world?.chapters?.[0]
  const firstScene = firstChapter?.scenes?.[0]
  if (firstScene) {
    state.sceneId = firstScene.id
    return { ...firstScene, chapterTitle: firstChapter.title, chapterId: firstChapter.id }
  }
  return null
}

function requireWorldScreen(title = 'Choose a world first') {
  return `<div class="section-head"><div><span class="section-kicker">YOUR STORY SANCTUARY</span><h1>${escapeHtml(title)}</h1><p>Choose a world to open its studio, or start a new one.</p></div><button class="primary-button" data-action="create-world">+ Create a world</button></div><div class="empty-state"><span class="empty-icon">T</span><h3>Your creative studios need a world</h3><p>Create a world to begin collecting chapters, scenes, characters, and comic panels. Everything you save is scoped to this workspace.</p></div>`
}

function render() {
  document.getElementById('breadcrumb-current').textContent = navigationNames[state.view] || 'Workspace'
  document.querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('active', button.dataset.view === state.view))
  document.getElementById('world-count').textContent = String(state.worlds.length)
  updateProfileChrome()
  shell.classList.toggle('editor-focus', state.fullScreen)
  if (state.view === 'home') return renderHome()
  if (state.view === 'world') return renderWorldOverview()
  if (state.view === 'characters') return renderCharacters()
  if (state.view === 'manuscript') return renderManuscript()
  if (state.view === 'muse') return renderMuse()
  if (state.view === 'comic') return renderComic()
  if (state.view === 'insights') return renderInsights()
  if (state.view === 'settings') return renderSettings()
  if (state.view === 'inspiration') return renderInspiration()
  screen.innerHTML = requireWorldScreen()
}

function greeting() {
  const hour = new Date().getHours()
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
}

function renderHome() {
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  const worlds = state.worlds.filter((world) => state.filter === 'All' || world.status === state.filter)
    .filter((world) => `${world.title} ${world.genre}`.toLowerCase().includes(state.search.toLowerCase()))
    .sort((a, b) => state.sort === 'Title' ? a.title.localeCompare(b.title) : state.sort === 'Created' ? a.created_at.localeCompare(b.created_at) : b.updated_at.localeCompare(a.updated_at))
  const current = state.world
  const lastScene = current?.chapters.flatMap((chapter) => chapter.scenes).find((scene) => scene.id === current.last_scene_id)
  screen.innerHTML = `
    <div class="welcome-row"><div><div class="eyebrow"><span class="eyebrow-line"></span>${escapeHtml(today.toUpperCase())}</div><h1 class="page-title">${greeting()}, ${escapeHtml(authorName())}.</h1><p class="page-subtitle">Your next favorite story is just a few words away.</p></div><button class="primary-button" data-action="create-world">+ Create a world</button></div>
    ${current ? `<section class="continue-card"><img class="continue-cover" src="${current.cover_url || '/assets/whispering-woods.png'}" alt="Cover art for ${escapeHtml(current.title)}"><div class="continue-overlay"></div><div class="continue-copy"><span class="continue-label">* &nbsp; PICK UP WHERE YOU LEFT OFF</span><h2>${escapeHtml(current.title)}</h2><p>${escapeHtml(current.description || current.first_spark || 'A new story is just beginning to unfold.')}</p><div class="continue-meta"><span>Chapter ${current.last_chapter_number || 1} of ${current.chapter_count}</span><span>Scene ${current.last_scene_number || 1} of ${current.last_scene_count || 1}</span><span>${Number(current.word_count).toLocaleString()} words</span><span>Edited ${escapeHtml(prettyDate(current.last_edited))}</span></div><div class="continue-actions"><button class="primary-button" data-action="continue">Continue writing ></button><button class="secondary-button" data-action="open-world" data-id="${current.id}">World overview</button></div></div><span class="progress-pill">${lastScene ? `Last scene · ${escapeHtml(lastScene.title)}` : 'First page is waiting'}</span></section>` : ''}
    <section class="collection-section"><div class="section-heading"><div><div class="section-kicker">T &nbsp; YOUR COLLECTION</div><h2>Your worlds <span class="nav-count">${state.worlds.length}</span></h2></div><button class="text-button section-action" data-action="show-all">View all ></button></div>
    <div class="toolbar"><div class="filter-row">${['All','Draft','Completed','Archived'].map((item) => `<button class="filter-button ${state.filter === item ? 'selected' : ''}" data-filter="${item}">${item}${item === 'All' ? ` (${state.worlds.length})` : ''}</button>`).join('')}</div><div class="toolbar-tools"><label><span class="sr-only">Search worlds</span><input class="search-input" id="world-search" type="search" placeholder="Find a world…" value="${escapeHtml(state.search)}"></label><label><span class="sr-only">Sort worlds</span><select class="select-input" id="world-sort"><option value="Recent" ${state.sort === 'Recent' ? 'selected' : ''}>Recently edited</option><option value="Created" ${state.sort === 'Created' ? 'selected' : ''}>Created date</option><option value="Title" ${state.sort === 'Title' ? 'selected' : ''}>Title A–Z</option></select></label></div></div>
    ${worlds.length ? `<div class="world-grid">${worlds.map(worldCard).join('')}</div>` : `<div class="empty-state"><span class="empty-icon">T</span><h3>${state.worlds.length ? 'No worlds match those filters' : 'The first page is yours to begin'}</h3><p>${state.worlds.length ? 'Try another filter or search term.' : 'Give your story a name and a first spark. You can build its cast and chapters as the ideas arrive.'}</p><button class="primary-button" data-action="${state.worlds.length ? 'clear-filters' : 'create-world'}">${state.worlds.length ? 'Clear filters' : 'Create your first world'}</button></div>`}</section>
    <div class="lower-grid"><article class="panel lower-card"><div class="section-kicker">* &nbsp; A SPARK FOR LATER</div><h3>Make a little room for the unexpected.</h3><p>“What if the moon kept a library of every dream people forgot?”</p><button class="text-button" data-action="use-prompt">Plant this seed ></button></article><article class="panel lower-card"><div class="section-kicker">YOUR STORY GARDEN</div><h3>Made of small, returning moments.</h3><p>${state.worlds.length ? `${state.worlds.length} worlds are growing here. Your writing and character details are saved to this local workspace.` : 'Your workspace is ready when you are. Create a world and keep your writing close.'}</p><div class="week-bars" id="week-bars" aria-label="Loading saved writing activity">${Array.from({length: 7}, () => '<span></span>').join('')}</div><small id="writing-activity-summary">Loading saved writing activity…</small></article></div>`
  loadActivityStrip()
}

async function loadActivityStrip() {
  try {
    const days = await api('/api/study/activity')
    const bars = document.getElementById('week-bars')
    const summary = document.getElementById('writing-activity-summary')
    if (!bars || !summary) return
    bars.innerHTML = days.map((day) => `<span class="${day.saves ? 'active' : ''}" title="${day.date}: ${day.saves} saves" aria-label="${day.date}, ${day.saves} saved writing actions"></span>`).join('')
    const total = days.reduce((sum, day) => sum + day.saves, 0)
    bars.setAttribute('aria-label', `${total} saved writing actions in the last seven days`)
    summary.textContent = total ? `${total} saved writing action${total === 1 ? '' : 's'} in the last seven days.` : 'Your saved writing activity will appear here.'
  } catch (error) {
    const summary = document.getElementById('writing-activity-summary')
    if (summary) summary.textContent = 'Writing activity is unavailable right now.'
  }
}

function worldCard(world) {
  const cover = world.cover_url ? `<img src="${world.cover_url}" alt="Cover art for ${escapeHtml(world.title)}">` : `<div class="world-cover-placeholder" aria-hidden="true">${escapeHtml(world.title.slice(0, 1).toUpperCase())}</div>`
  return `<article class="world-card"><div class="world-cover">${cover}<span class="world-status">${escapeHtml(world.status)}</span><button class="icon-button world-menu-button" aria-label="More actions for ${escapeHtml(world.title)}" data-action="world-menu" data-id="${world.id}">···</button></div><div class="world-card-body"><div class="world-title-row"><h3>${escapeHtml(world.title)}</h3><span class="genre-tag">${escapeHtml(world.genre)}</span></div><p class="world-description">${escapeHtml(world.description || world.first_spark || 'A story just beginning to take shape.')}</p><div class="world-stats"><span>${Number(world.word_count).toLocaleString()} words</span><span>${world.chapter_count} chapters</span><span>${world.character_count} characters</span><span>${world.panel_count} panels</span></div><div class="world-card-footer"><small>Edited ${escapeHtml(prettyDate(world.last_edited))}</small><div class="card-actions"><button class="small-action" data-action="open-world" data-id="${world.id}">Open</button><button class="small-action" data-action="rename-world" data-id="${world.id}">Rename</button><button class="small-action" data-action="duplicate-world" data-id="${world.id}">Duplicate</button><button class="small-action" data-action="archive-world" data-id="${world.id}" data-status="${world.status === 'Archived' || world.status === 'Completed' ? 'Draft' : 'Archived'}">${world.status === 'Archived' ? 'Restore' : world.status === 'Completed' ? 'Reopen' : 'Archive'}</button><button class="small-action" data-action="archive-world" data-id="${world.id}" data-status="Completed" ${world.status === 'Completed' ? 'disabled' : ''}>Complete</button><label class="small-action cover-change">Cover<input class="sr-only" type="file" accept="image/png,image/jpeg,image/webp" data-action="change-cover" data-id="${world.id}" aria-label="Change cover for ${escapeHtml(world.title)}"></label><button class="small-action" data-action="delete-world" data-id="${world.id}">Delete</button></div></div></div></article>`
}

function renderWorldOverview() {
  if (!state.world) { screen.innerHTML = requireWorldScreen(); return }
  const world = state.world
  const chapters = world.chapters || []
  const scenes = chapters.flatMap((chapter) => chapter.scenes)
  screen.innerHTML = `<div class="section-head"><div><span class="section-kicker">WORLD OVERVIEW · ${escapeHtml(world.genre.toUpperCase())}</span><h1>${escapeHtml(world.title)}</h1><p>${escapeHtml(world.description || 'Add a description as this world takes shape.')}</p></div><div class="inline-actions"><div class="world-context"><span>Active world</span><select id="active-world-select">${state.worlds.map((item) => `<option value="${item.id}" ${item.id === world.id ? 'selected' : ''}>${escapeHtml(item.title)}</option>`).join('')}</select></div><button class="secondary-button" data-action="edit-world">Edit details</button></div></div><div class="continue-card"><img class="continue-cover" src="${world.cover_url || '/assets/whispering-woods.png'}" alt="Cover for ${escapeHtml(world.title)}"><div class="continue-overlay"></div><div class="continue-copy"><span class="continue-label">FIRST SPARK</span><h2>${escapeHtml(world.first_spark || 'The first spark is waiting.')}</h2><p>${escapeHtml(world.story_seed || world.character_seed || 'Add a story or character seed in world settings when it feels right.')}</p><div class="continue-actions"><button class="primary-button" data-view="manuscript">Open manuscript</button><button class="secondary-button" data-view="characters">Meet the cast</button></div></div></div><div class="study-stats world-stats-panel"><div class="stat-card"><strong>${world.word_count.toLocaleString()}</strong><small>Words</small></div><div class="stat-card"><strong>${world.chapter_count}</strong><small>Chapters</small></div><div class="stat-card"><strong>${world.character_count}</strong><small>Characters</small></div><div class="stat-card"><strong>${world.panel_count}</strong><small>Comic panels</small></div></div><div class="lower-grid"><article class="panel lower-card"><div class="section-heading"><h3>Chapters & scenes</h3><button class="text-button" data-action="add-chapter">+ Add chapter</button></div>${chapters.length ? chapters.map((chapter) => `<div class="activity-item"><strong>${escapeHtml(chapter.title)}</strong><small>${chapter.scenes.length} scenes · ${chapter.scenes.reduce((total, scene) => total + scene.word_count, 0).toLocaleString()} words</small></div>`).join('') : '<p>No chapters yet.</p>'}</article><article class="panel lower-card"><div class="section-heading"><h3>Story people</h3><button class="text-button" data-view="characters">Open cast ></button></div>${world.characters.length ? world.characters.slice(0, 4).map((character) => `<div class="activity-item"><span class="character-avatar">${escapeHtml(character.name.slice(0,1))}</span><strong>${escapeHtml(character.name)}</strong><small>${escapeHtml(character.role || 'Character')}</small></div>`).join('') : '<p>Your character list is empty. Add a cast member whenever you are ready.</p>'}</article></div>`
}

function renderCharacters() {
  if (!state.world) { screen.innerHTML = requireWorldScreen('Build your cast'); return }
  const characters = state.world.characters || []
  const selected = characters.find((character) => character.id === state.characterId) || characters[0] || null
  if (selected && !state.characterId) state.characterId = selected.id
  const active = characters.find((character) => character.id === state.characterId) || selected
  const mapMode = state.relationshipView === 'map'
  const tabs = `<div class="studio-tabs" role="tablist" aria-label="Character studio sections"><button class="studio-tab ${mapMode ? '' : 'active'}" role="tab" aria-selected="${!mapMode}" data-action="character-tab" data-view-mode="dossiers">Character dossiers</button><button class="studio-tab ${mapMode ? 'active' : ''}" role="tab" aria-selected="${mapMode}" data-action="character-tab" data-view-mode="map">Relationship map</button></div>`
  screen.innerHTML = `<div class="section-head"><div><span class="section-kicker">THE CAST · ${escapeHtml(state.world.title.toUpperCase())}</span><h1>Every story has a heartbeat.</h1><p>Looks, notes, and bonds stay tied to this world’s saved characters.</p></div><div class="inline-actions"><button class="secondary-button" data-action="new-relationship">+ Add relationship</button><button class="primary-button" data-action="new-character">+ Add character</button></div></div>${tabs}${mapMode ? renderRelationshipGraph() : renderCharacterDossiers(characters, active)}`
  if (mapMode) bindGraphInteractions()
  else if (active) bindPortraitCanvas(active.id, document.getElementById('character-form'))
}

function renderCharacterDossiers(characters, active) {
  const relations = state.world.relationships || []
  return `<div class="character-layout"><aside class="panel character-list"><div class="section-kicker">${characters.length} CHARACTER${characters.length === 1 ? '' : 'S'}</div><label class="field" style="margin:10px 0"><span>Search cast</span><input id="character-search" placeholder="Find a character…"></label>${characters.length ? characters.map((character) => `<button class="character-row ${active?.id === character.id ? 'active' : ''}" data-action="select-character" data-id="${character.id}"><span class="character-avatar">${character.portrait_url ? `<img src="${escapeHtml(character.portrait_url)}" alt="">` : escapeHtml(character.name.slice(0, 1).toUpperCase())}</span><span class="character-row-copy"><strong>${escapeHtml(character.name)}</strong><small>${escapeHtml(character.role || 'Role not set')}</small></span></button>`).join('') : `<div class="empty-state"><span class="empty-icon">C</span><h3>Your cast starts here</h3><p>Add a character and keep their details and layered visual reference close at hand.</p><button class="primary-button" data-action="new-character">Add character</button></div>`}</aside>${active ? `<article class="panel character-editor"><div class="section-heading"><div><div class="section-kicker">CHARACTER DOSSIER</div><h2>${escapeHtml(active.name)}</h2></div><div class="inline-actions"><button class="secondary-button" data-action="suggest-character" data-id="${active.id}">Ask the Muse</button><button class="danger-button" data-action="delete-character" data-id="${active.id}">Delete</button></div></div><form id="character-form" data-id="${active.id}"><div class="form-grid">${characterField('name', 'Name', active.name, true)}${characterField('role', 'Role', active.role)}${characterField('age', 'Age (optional)', active.age ?? '', false, 'number')}${characterField('appearance', 'Appearance', active.appearance, false, 'textarea')}${characterField('personality', 'Personality', active.personality, false, 'textarea')}${characterField('background', 'Background', active.background, false, 'textarea')}${characterField('motivation', 'Motivation', active.motivation, false, 'textarea')}${characterField('strengths', 'Strengths', active.strengths, false, 'textarea')}${characterField('weaknesses', 'Weaknesses', active.weaknesses, false, 'textarea')}${characterField('goals', 'Goals', active.goals, false, 'textarea')}${characterField('secrets', 'Secrets', active.secrets, false, 'textarea')}<label class="field"><span>Portrait image · optional reference</span><input name="portrait" type="file" accept="image/png,image/jpeg,image/webp"></label></div><div class="visual-studio"><div class="visual-preview-pane">${characterPortraitPreview(active)}</div><div class="visual-controls"><div class="visual-title">LAYERED LOOK · UPDATES AS YOU CHOOSE</div><div class="visual-grid">${visualSelect('hairstyle', 'Hairstyle', active.visual?.hairstyle, VISUAL_OPTIONS.hairstyle)}${visualSelect('hair_length', 'Hair length', active.visual?.hair_length, VISUAL_OPTIONS.hair_length)}${visualSelect('hair_color', 'Hair color', active.visual?.hair_color, VISUAL_OPTIONS.hair_color.map((option) => option.name))}${visualSelect('eye_shape', 'Eye shape', active.visual?.eye_shape, VISUAL_OPTIONS.eye_shape)}${visualSelect('eye_color', 'Eye color', active.visual?.eye_color, VISUAL_OPTIONS.eye_color.map((option) => option.name))}${visualSelect('skin_tone', 'Skin tone', active.visual?.skin_tone, VISUAL_OPTIONS.skin_tone.map((option) => option.name))}${visualSelect('facial_detail', 'Facial detail', active.visual?.facial_detail, VISUAL_OPTIONS.facial_detail)}${visualSelect('expression', 'Expression', active.visual?.expression, VISUAL_OPTIONS.expression)}${visualSelect('outfit', 'Signature outfit', active.visual?.outfit, VISUAL_OPTIONS.outfit)}${visualSelect('art_style', 'Art style', active.visual?.art_style, [state.world.art_style, ...VISUAL_OPTIONS.art_style])}${visualSelect('mood', 'Portrait mood', active.visual?.mood, VISUAL_OPTIONS.mood)}${visualSelect('lighting', 'Lighting', active.visual?.lighting, VISUAL_OPTIONS.lighting)}${visualSelect('camera', 'Camera', active.visual?.camera, ['Portrait', 'Front-facing', 'Three-quarter', 'Low angle'])}${visualChecks(active.visual?.accessories)}</div><div class="visual-actions"><button class="secondary-button" type="button" data-action="reset-visual">Reset to default look</button><button class="secondary-button" type="button" data-action="reload-visual">Reload saved look</button><button class="secondary-button" type="button" data-action="generate-portrait" data-id="${active.id}" ${active.reference_locked ? 'disabled title="Unlock the reference first"' : ''}>Generate local portrait</button><button class="secondary-button" type="button" data-action="draw-portrait" data-id="${active.id}" ${active.reference_locked ? 'disabled title="Unlock the reference first"' : ''}>Draw on canvas</button><button class="secondary-button ${active.reference_locked ? 'locked-button' : ''}" type="button" data-action="toggle-reference-lock" data-id="${active.id}">${active.reference_locked ? 'Unlock reference' : 'Lock reference'}</button></div><p class="visual-note">${active.reference_locked ? 'Reference locked for this project. Unlock it to change the saved look or regenerate the portrait.' : 'This preview is drawn from the selected layers. Saved looks also guide the local comic illustrations, and portraits are rendered as real PNG files on this device.'}</p></div></div>${active ? sketchMarkup(active) : ''}<div class="form-actions"><span class="muted" id="character-save-hint"></span><button class="primary-button" type="submit">Save character</button></div></form></article>` : ''}<section class="panel bond-summary"><div class="section-heading"><div><div class="section-kicker">BOND WEB</div><h3>${relations.length} saved relationship${relations.length === 1 ? '' : 's'}</h3></div><button class="text-button" data-action="character-tab" data-view-mode="map">Open relationship map ></button></div><p class="muted">${relations.length ? 'Relationships are drawn from this world’s saved cast. Drag, zoom, and edit them in the map.' : 'No bonds yet. Add two characters, then connect them in the relationship map.'}</p></section></div>`
}

const VISUAL_OPTIONS = {
  hairstyle: ['Loose waves', 'Soft braid', 'Tucked bob', 'High ponytail', 'Tight curls', 'Buzzed'],
  hair_length: ['Short', 'Shoulder length', 'Long', 'Waist length', 'Flowing'],
  hair_color: [
    { name: 'Espresso', color: '#4b352e' }, { name: 'Chestnut', color: '#89553c' },
    { name: 'Copper', color: '#bd7351' }, { name: 'Silver ash', color: '#a9a6ae' },
    { name: 'Ink black', color: '#2e2933' }, { name: 'Midnight blue', color: '#33415f' },
    { name: 'Auburn', color: '#9b5238' }, { name: 'Honey blonde', color: '#d9b35f' },
    { name: 'Silver', color: '#c9cbd2' }, { name: 'Rose gold', color: '#d79e86' },
    { name: 'Violet', color: '#7e5c9b' }, { name: 'Teal', color: '#3e8d8a' },
  ],
  eye_shape: ['Almond', 'Round', 'Hooded', 'Wide', 'Sharp'],
  eye_color: [
    { name: 'Moss green', color: '#71816b' }, { name: 'Hazel', color: '#a8794d' },
    { name: 'Storm blue', color: '#758da2' }, { name: 'Warm brown', color: '#684b3d' },
    { name: 'Amber', color: '#b57936' }, { name: 'Green', color: '#4f8a67' },
    { name: 'Blue', color: '#4c7fb3' }, { name: 'Violet eyes', color: '#7b5ba0' },
    { name: 'Gray', color: '#7c818b' },
  ],
  skin_tone: [
    { name: 'Warm umber', color: '#a86f55' }, { name: 'Golden tan', color: '#cb9673' },
    { name: 'Olive', color: '#b58e70' }, { name: 'Rose beige', color: '#d6ad9b' },
    { name: 'Porcelain', color: '#f3d7c8' }, { name: 'Ivory', color: '#efd3be' },
    { name: 'Sand', color: '#d8a982' }, { name: 'Bronze', color: '#9a6748' },
    { name: 'Deep brown', color: '#65402f' },
  ],
  facial_detail: ['Soft freckles', 'Beauty mark', 'Clean features', 'Small scar', 'Sharp cheekbones'],
  expression: ['Thoughtful', 'Curious', 'Resolute', 'Warm smile', 'Stern', 'Melancholy'],
  outfit: ['Field coat', 'Travel cloak', 'Market dress', 'Layered scarf', 'Ceremonial robe', 'Simple tunic'],
  accessories: ['Brass compass', 'Round glasses', 'Star pin', 'Silver locket', 'Leather satchel'],
  art_style: ['Watercolor storybook', 'Ink & wash', 'Soft pastel', 'Manga ink', 'Graphic novel', 'Dreamlike surrealism', 'Cinematic realism', 'Pixel art', 'Woodcut folktale'],
  mood: ['Quiet', 'Warm', 'Tense', 'Hopeful', 'Mysterious', 'Gloomy'],
  lighting: ['Soft daylight', 'Golden hour', 'Moonlight', 'Warm lamplight', 'Cool morning light', 'Candlelight'],
}
const DEFAULT_VISUAL = {
  hairstyle: 'Loose waves', hair_length: 'Shoulder length', hair_color: 'Espresso',
  eye_shape: 'Almond', eye_color: 'Moss green', skin_tone: 'Warm umber',
  facial_detail: 'Soft freckles', expression: 'Thoughtful', outfit: 'Field coat',
  accessories: ['Brass compass'], art_style: 'Watercolor storybook',
}
const SKETCH_SWATCHES = [
  { group: 'Pastel Zen', colors: ['#FDFCF0', '#E0D7FF', '#FFD8BE', '#D4F1F4', '#685D7A'] },
  { group: 'Skin', colors: VISUAL_OPTIONS.skin_tone.map((option) => option.color) },
  { group: 'Hair', colors: VISUAL_OPTIONS.hair_color.map((option) => option.color) },
  { group: 'Outfit', colors: ['#6C7160', '#555F78', '#B46F78', '#8A6B9C', '#D2A45C'] },
]
let portraitGradientCounter = 0

function mergedVisual(visual) {
  return { ...DEFAULT_VISUAL, ...(visual && typeof visual === 'object' ? visual : {}) }
}

function optionColor(options, name, fallback) {
  return options.find((option) => option.name === name)?.color || fallback
}

function outfitColor(outfit) {
  if (outfit === 'Travel cloak') return '#555f78'
  if (outfit === 'Market dress') return '#b46f78'
  if (outfit === 'Layered scarf') return '#8a6b9c'
  if (outfit === 'Ceremonial robe') return '#d2a45c'
  if (outfit === 'Simple tunic') return '#8b9a86'
  return '#6c7160'
}

function portraitStyle(visual) {
  const style = visual.art_style || 'Watercolor storybook'
  const bold = ['Ink & wash', 'Manga ink', 'Graphic novel', 'Woodcut folktale'].includes(style)
  const backgrounds = {
    'Ink & wash': ['#d7d4e1', '#c2c7d2'],
    'Soft pastel': ['#f4e6f2', '#ffe6d5'],
    'Manga ink': ['#eceaf2', '#d9dce6'],
    'Graphic novel': ['#dcd8eb', '#b9d8dc'],
    'Dreamlike surrealism': ['#e5dcff', '#ffd0e4'],
    'Cinematic realism': ['#cfd8e4', '#e8d6c6'],
    'Pixel art': ['#d8d0f0', '#ffd7bc'],
    'Woodcut folktale': ['#e6d7bb', '#c9d9c4'],
  }
  const [backgroundA, backgroundB] = backgrounds[style] || ['#e0d7ff', '#ffd8be']
  return {
    backgroundA,
    backgroundB,
    line: bold ? '#3d3b50' : '#6b5b6b',
    ink: bold ? '#3d3b50' : 'none',
    bold,
  }
}

function portraitHairBottom(length) {
  if (length === 'Short') return 252
  if (length === 'Long') return 402
  if (length === 'Waist length' || length === 'Flowing') return 448
  return 352
}

function portraitSvgShape(shape) {
  const attrs = []
  if (shape.type === 'path') attrs.push(`d="${shape.d}"`)
  if (shape.type === 'circle') attrs.push(`cx="${shape.cx}" cy="${shape.cy}" r="${shape.r}"`)
  if (shape.type === 'ellipse') attrs.push(`cx="${shape.cx}" cy="${shape.cy}" rx="${shape.rx}" ry="${shape.ry}"`)
  if (shape.type === 'line') attrs.push(`x1="${shape.x1}" y1="${shape.y1}" x2="${shape.x2}" y2="${shape.y2}"`)
  if (shape.type === 'rect') attrs.push(`x="${shape.x}" y="${shape.y}" width="${shape.width}" height="${shape.height}"`)
  attrs.push(`fill="${shape.fill || 'none'}"`)
  if (shape.stroke) attrs.push(`stroke="${shape.stroke}"`, `stroke-width="${shape.width || 1}"`)
  if (shape.cap) attrs.push(`stroke-linecap="${shape.cap}"`)
  if (shape.join) attrs.push(`stroke-linejoin="${shape.join}"`)
  if (shape.opacity != null) attrs.push(`opacity="${shape.opacity}"`)
  if (shape.role) attrs.push(`data-role="${shape.role}"`)
  if (shape.transform) attrs.push(`transform="${shape.transform}"`)
  return `<${shape.type} ${attrs.join(' ')}/>`
}

function paintPortraitShapes(context, groups) {
  groups.forEach((group) => {
    group.shapes.forEach((shape) => {
      context.save()
      context.globalAlpha = shape.opacity == null ? 1 : shape.opacity
      if (shape.transform) {
        const match = /rotate\(([-\d.]+) ([-\d.]+) ([-\d.]+)\)/.exec(shape.transform)
        if (match) {
          const angle = Number(match[1]) * Math.PI / 180
          const px = Number(match[2])
          const py = Number(match[3])
          context.translate(px, py)
          context.rotate(angle)
          context.translate(-px, -py)
        }
      }
      let path
      if (shape.type === 'path') {
        path = new Path2D(shape.d)
      } else if (shape.type === 'circle') {
        path = new Path2D(); path.arc(shape.cx, shape.cy, shape.r, 0, Math.PI * 2)
      } else if (shape.type === 'ellipse') {
        path = new Path2D(); path.ellipse(shape.cx, shape.cy, shape.rx, shape.ry, shape.rotation || 0, 0, Math.PI * 2)
      } else if (shape.type === 'line') {
        path = new Path2D(); path.moveTo(shape.x1, shape.y1); path.lineTo(shape.x2, shape.y2)
      } else {
        path = new Path2D(); path.rect(shape.x, shape.y, shape.width, shape.height)
      }
      if (shape.fill && shape.fill !== 'none') {
        context.fillStyle = shape.fill
        context.fill(path)
      }
      if (shape.stroke) {
        context.strokeStyle = shape.stroke
        context.lineWidth = shape.width || 1
        context.lineCap = shape.cap || 'butt'
        context.lineJoin = shape.join || 'miter'
        context.stroke(path)
      }
      context.restore()
    })
  })
}

function portraitEyeShapes(cx, eye, hair, style, visual, rolePrefix = '') {
  const cy = 188
  const lineWidth = style.bold ? 2.2 : 1.2
  const shapes = []
  if (visual.eye_shape === 'Round') {
    shapes.push({ type: 'ellipse', cx, cy, rx: 13, ry: 15, fill: '#fffdf5', stroke: style.line, width: lineWidth })
  } else if (visual.eye_shape === 'Wide') {
    shapes.push({ type: 'ellipse', cx, cy, rx: 15, ry: 17, fill: '#fffdf5', stroke: style.line, width: lineWidth })
  } else if (visual.eye_shape === 'Sharp') {
    shapes.push({ type: 'path', d: `M${cx - 18} 188 L${cx - 9} 180 L${cx + 9} 180 L${cx + 18} 188 L${cx + 9} 198 L${cx - 9} 198 Z`, fill: '#fffdf5', stroke: style.line, width: lineWidth, join: 'round' })
  } else if (visual.eye_shape === 'Hooded') {
    shapes.push({ type: 'path', d: `M${cx - 17} 190 Q${cx} 178 ${cx + 17} 190 Q${cx} 202 ${cx - 17} 190 Z`, fill: '#fffdf5', stroke: style.line, width: lineWidth })
    shapes.push({ type: 'path', d: `M${cx - 18} 186 Q${cx} 172 ${cx + 18} 186`, stroke: hair, width: 5, cap: 'round' })
  } else {
    shapes.push({ type: 'path', d: `M${cx - 17} 188 Q${cx} 176 ${cx + 17} 188 Q${cx} 201 ${cx - 17} 188 Z`, fill: '#fffdf5', stroke: style.line, width: lineWidth })
  }
  const iris = visual.eye_shape === 'Wide' ? 7.5 : 6.5
  shapes.push({ type: 'circle', cx, cy: cy + 1, r: iris, fill: eye })
  shapes.push({ type: 'circle', cx, cy: cy + 1, r: 2.8, fill: '#1a1b26' })
  shapes.push({ type: 'circle', cx: cx - 3, cy: cy - 3, r: 1.8, fill: '#ffffff', opacity: 0.9 })
  if (rolePrefix) {
    shapes[0] = { ...shapes[0], role: `${rolePrefix}-eye` }
    shapes[3] = { ...shapes[3], role: `${rolePrefix}-iris` }
  }
  return shapes
}

function portraitExpressionShapes(visual, hair) {
  const shapes = []
  if (visual.expression === 'Curious') {
    shapes.push({ type: 'path', d: 'M132 158 Q148 149 164 157', stroke: hair, width: 6, cap: 'round' })
    shapes.push({ type: 'path', d: 'M196 157 Q212 149 228 158', stroke: hair, width: 6, cap: 'round' })
    shapes.push({ type: 'ellipse', cx: 180, cy: 250, rx: 6, ry: 8, fill: '#8c5b5b' })
  } else if (visual.expression === 'Resolute' || visual.expression === 'Stern') {
    shapes.push({ type: 'line', x1: 132, y1: 162, x2: 164, y2: 158, stroke: hair, width: 6, cap: 'round' })
    shapes.push({ type: 'line', x1: 196, y1: 158, x2: 228, y2: 162, stroke: hair, width: 6, cap: 'round' })
    shapes.push({ type: 'line', x1: 166, y1: 250, x2: 194, y2: 250, stroke: '#8c5b5b', width: 3, cap: 'round' })
  } else if (visual.expression === 'Melancholy') {
    shapes.push({ type: 'line', x1: 132, y1: 156, x2: 164, y2: 163, stroke: hair, width: 5, cap: 'round' })
    shapes.push({ type: 'line', x1: 196, y1: 163, x2: 228, y2: 156, stroke: hair, width: 5, cap: 'round' })
    shapes.push({ type: 'path', d: 'M166 255 Q180 244 194 255', stroke: '#8c5b5b', width: 3, cap: 'round' })
  } else if (visual.expression === 'Warm smile') {
    shapes.push({ type: 'path', d: 'M132 161 Q148 153 164 160', stroke: hair, width: 5, cap: 'round' })
    shapes.push({ type: 'path', d: 'M196 160 Q212 153 228 161', stroke: hair, width: 5, cap: 'round' })
    shapes.push({ type: 'path', d: 'M162 245 Q180 260 198 245', stroke: '#8c5b5b', width: 3, cap: 'round' })
  } else {
    shapes.push({ type: 'path', d: 'M132 163 Q148 157 164 162', stroke: hair, width: 5, cap: 'round' })
    shapes.push({ type: 'path', d: 'M196 162 Q212 157 228 163', stroke: hair, width: 5, cap: 'round' })
    shapes.push({ type: 'path', d: 'M166 248 Q180 255 194 248', stroke: '#8c5b5b', width: 3, cap: 'round' })
  }
  return shapes
}

function portraitDetailShapes(visual) {
  if (visual.facial_detail === 'Soft freckles') {
    return [[130, 214, 2.1], [138, 220, 1.7], [126, 223, 1.5], [230, 214, 2.1], [222, 220, 1.7], [234, 223, 1.5]].map(([cx, cy, r]) => ({ type: 'circle', cx, cy, r, fill: '#7a5147', opacity: 0.68 }))
  }
  if (visual.facial_detail === 'Beauty mark') return [{ type: 'circle', cx: 218, cy: 232, r: 3.2, fill: '#5c3f3a', opacity: 0.85 }]
  if (visual.facial_detail === 'Small scar') {
    return [
      { type: 'line', x1: 218, y1: 202, x2: 226, y2: 226, stroke: '#b77b72', width: 3, cap: 'round' },
      { type: 'line', x1: 214, y1: 209, x2: 222, y2: 205, stroke: '#b77b72', width: 2, cap: 'round' },
      { type: 'line', x1: 222, y1: 216, x2: 230, y2: 212, stroke: '#b77b72', width: 2, cap: 'round' },
    ]
  }
  if (visual.facial_detail === 'Sharp cheekbones') {
    return [
      { type: 'path', d: 'M118 212 Q138 228 156 230 Q138 238 122 228 Z', fill: '#000000', opacity: 0.07 },
      { type: 'path', d: 'M242 212 Q222 228 204 230 Q222 238 238 228 Z', fill: '#000000', opacity: 0.07 },
    ]
  }
  return []
}

function portraitCollarShapes(visual, clothing, style) {
  const outline = style.bold ? { stroke: style.line, width: 1.6 } : {}
  if (visual.outfit === 'Travel cloak') {
    return [
      { type: 'path', d: 'M112 324 Q132 298 156 314 L180 350 L204 314 Q228 298 248 324 L226 356 Q206 326 180 360 Q154 326 134 356 Z', fill: clothing, ...outline, join: 'round' },
      { type: 'path', d: 'M124 320 Q180 294 236 320', stroke: '#fff5e8', width: 3, opacity: 0.55, cap: 'round' },
    ]
  }
  if (visual.outfit === 'Market dress') {
    return [
      { type: 'path', d: 'M132 326 Q150 312 162 328 L180 352 L198 328 Q210 312 228 326 L216 350 Q198 366 180 368 Q162 366 144 350 Z', fill: clothing, ...outline, join: 'round' },
      { type: 'path', d: 'M150 320 L180 356 L210 320', stroke: '#fff5e8', width: 3, opacity: 0.65, cap: 'round' },
    ]
  }
  if (visual.outfit === 'Layered scarf') {
    return [
      { type: 'path', d: 'M120 320 Q180 296 240 320 L246 350 Q180 374 114 350 Z', fill: clothing, ...outline, join: 'round' },
      { type: 'path', d: 'M132 326 Q180 346 228 326', stroke: '#fff5e8', width: 3, opacity: 0.55, cap: 'round' },
      { type: 'path', d: 'M204 346 L224 430 L202 434 L186 356 Z', fill: clothing, opacity: 0.92, ...outline, join: 'round' },
    ]
  }
  if (visual.outfit === 'Ceremonial robe') {
    return [
      { type: 'path', d: 'M110 318 Q140 296 160 310 L180 346 L200 310 Q220 296 250 318 L232 352 Q208 326 180 360 Q152 326 128 352 Z', fill: clothing, ...outline, join: 'round' },
      { type: 'line', x1: 180, y1: 350, x2: 180, y2: 446, stroke: '#e6c37a', width: 3, opacity: 0.8 },
    ]
  }
  if (visual.outfit === 'Simple tunic') {
    return [
      { type: 'path', d: 'M136 322 Q180 304 224 322 L218 348 Q180 366 142 348 Z', fill: clothing, ...outline, join: 'round' },
      { type: 'path', d: 'M148 328 Q180 344 212 328', stroke: '#fff5e8', width: 2.5, opacity: 0.5, cap: 'round' },
    ]
  }
  return [
    { type: 'path', d: 'M120 320 L158 312 L180 352 L151 358 Z', fill: clothing, ...outline, join: 'round' },
    { type: 'path', d: 'M240 320 L202 312 L180 352 L209 358 Z', fill: clothing, ...outline, join: 'round' },
    { type: 'path', d: 'M158 312 L180 348 L202 312 L194 308 L180 332 L166 308 Z', fill: '#fdf7ea', opacity: 0.86, ...outline, join: 'round' },
    { type: 'line', x1: 180, y1: 352, x2: 180, y2: 460, stroke: '#3d4039', width: 2, opacity: 0.35 },
  ]
}

function portraitFrontHairShapes(visual, hair, style, hairBottom) {
  const sideEnd = hairBottom >= 380 ? 282 : hairBottom >= 330 ? 250 : 216
  const shapes = []
  if (visual.hairstyle === 'Buzzed') {
    shapes.push({ type: 'path', d: 'M112 158 C116 112 145 94 180 94 C215 94 244 112 248 158 C232 142 214 132 198 128 C185 145 164 150 142 142 C128 138 118 146 112 158 Z', fill: hair, role: 'front-hair-mass', ...(style.bold ? { stroke: style.line, width: 1.5 } : {}) })
    return shapes
  }
  shapes.push({ type: 'path', d: 'M104 164 C110 106 145 80 180 80 C219 80 250 108 256 164 C238 145 220 132 202 126 C188 150 160 158 137 144 C123 139 112 151 104 164 Z', fill: hair, ...(style.bold ? { stroke: style.line, width: 1.5 } : {}) })
  if (visual.hairstyle === 'Soft braid') {
    shapes.push({ type: 'path', d: `M250 146 C272 176 270 ${sideEnd - 30} 256 ${sideEnd}`, stroke: hair, width: 17, cap: 'round' })
    for (let index = 0; index < 4; index += 1) {
      const by = 158 + index * 25
      shapes.push({ type: 'ellipse', cx: 263 - index * 2, cy: by, rx: 11, ry: 9, fill: hair, stroke: '#ffffff', width: 1.2, opacity: 0.94, transform: `rotate(${index % 2 ? 18 : -18} ${263 - index * 2} ${by})` })
    }
  } else if (visual.hairstyle === 'Tucked bob') {
    shapes.push({ type: 'path', d: `M104 166 C104 116 136 86 180 86 C224 86 256 116 256 166 L252 ${Math.min(sideEnd, 228)} C240 210 236 190 234 176 C214 158 194 148 176 148 C150 148 128 160 118 178 C116 196 110 212 104 222 Z`, fill: hair })
    shapes.push({ type: 'path', d: 'M116 166 Q148 130 180 130 Q212 130 244 166', stroke: '#ffffff', width: 3, opacity: 0.3, cap: 'round' })
  } else if (visual.hairstyle === 'High ponytail') {
    shapes.push({ type: 'path', d: `M248 116 C275 132 282 168 268 ${sideEnd - 8} C258 ${sideEnd + 4} 244 ${sideEnd - 6} 242 ${sideEnd - 20} C252 174 250 142 240 124 Z`, fill: hair })
    shapes.push({ type: 'circle', cx: 250, cy: 122, r: 11, fill: hair, stroke: '#e6c37a', width: 2 })
    shapes.push({ type: 'path', d: 'M122 138 Q164 104 206 126', stroke: '#ffffff', width: 3.5, opacity: 0.28, cap: 'round' })
  } else if (visual.hairstyle === 'Tight curls') {
    for (const [cx, cy, r] of [[120, 130, 18], [146, 108, 18], [176, 98, 19], [208, 108, 18], [238, 130, 18], [112, 164, 17], [248, 164, 17]]) {
      shapes.push({ type: 'circle', cx, cy, r, fill: hair })
    }
    shapes.push({ type: 'path', d: 'M128 156 Q180 130 232 156', stroke: '#ffffff', width: 3, opacity: 0.22, cap: 'round' })
  } else {
    shapes.push({ type: 'path', d: `M104 158 Q91 190 100 ${sideEnd - 16} Q108 ${sideEnd + 6} 99 ${sideEnd + 12}`, stroke: hair, width: 15, cap: 'round' })
    shapes.push({ type: 'path', d: `M256 158 Q269 190 260 ${sideEnd - 16} Q252 ${sideEnd + 6} 261 ${sideEnd + 12}`, stroke: hair, width: 15, cap: 'round' })
    shapes.push({ type: 'path', d: 'M132 120 Q161 101 193 112', stroke: '#ffffff', width: 4, opacity: 0.26, cap: 'round' })
  }
  if (shapes[0]) shapes[0] = { ...shapes[0], role: 'front-hair-mass' }
  return shapes
}

function portraitAccessoryShapes(visual, style) {
  const shapes = []
  const accessories = Array.isArray(visual.accessories) ? visual.accessories : []
  if (accessories.includes('Round glasses')) {
    shapes.push({ type: 'circle', cx: 148, cy: 188, r: 22, stroke: '#4a3b50', width: 3.4, opacity: 0.92 })
    shapes.push({ type: 'circle', cx: 212, cy: 188, r: 22, stroke: '#4a3b50', width: 3.4, opacity: 0.92 })
    shapes.push({ type: 'path', d: 'M170 186 Q180 180 190 186', stroke: '#4a3b50', width: 3.4, cap: 'round' })
    shapes.push({ type: 'line', x1: 126, y1: 185, x2: 105, y2: 181, stroke: '#4a3b50', width: 3.4 })
    shapes.push({ type: 'line', x1: 234, y1: 185, x2: 255, y2: 181, stroke: '#4a3b50', width: 3.4 })
  }
  if (accessories.includes('Star pin')) {
    shapes.push({ type: 'path', d: 'M224 350 L229 362 L242 362 L232 370 L236 383 L224 375 L212 383 L216 370 L206 362 L219 362 Z', fill: '#e6c37a', stroke: '#8a6d3f', width: 1.5, join: 'round' })
  }
  if (accessories.includes('Brass compass')) {
    shapes.push({ type: 'circle', cx: 142, cy: 366, r: 17, fill: '#d8b26b', stroke: '#7b6135', width: 2.5 })
    shapes.push({ type: 'circle', cx: 142, cy: 366, r: 11, fill: '#fff7df', stroke: '#7b6135', width: 1.2 })
    shapes.push({ type: 'path', d: 'M142 357 L146 366 L142 375 L138 366 Z', fill: '#9b4f45' })
  }
  if (accessories.includes('Silver locket')) {
    shapes.push({ type: 'path', d: 'M152 318 Q180 346 208 318', stroke: '#c9cdd4', width: 3, cap: 'round' })
    shapes.push({ type: 'line', x1: 180, y1: 336, x2: 180, y2: 356, stroke: '#c9cdd4', width: 3 })
    shapes.push({ type: 'circle', cx: 180, cy: 364, r: 10, fill: '#e6e9ee', stroke: '#8d939f', width: 2 })
  }
  if (accessories.includes('Leather satchel')) {
    shapes.push({ type: 'path', d: 'M118 330 L246 438', stroke: '#7b5a46', width: 9, cap: 'round' })
    shapes.push({ type: 'path', d: 'M222 408 L272 408 L282 452 L212 452 Z', fill: '#8b6048', stroke: '#5f4234', width: 2, join: 'round' })
    shapes.push({ type: 'path', d: 'M226 424 Q248 436 270 424', stroke: '#d8b26b', width: 3, cap: 'round' })
  }
  return shapes
}

function buildPortraitShapes(visual) {
  const v = mergedVisual(visual)
  const style = portraitStyle(v)
  const hair = optionColor(VISUAL_OPTIONS.hair_color, v.hair_color, '#4b352e')
  const eye = optionColor(VISUAL_OPTIONS.eye_color, v.eye_color, '#71816b')
  const skin = optionColor(VISUAL_OPTIONS.skin_tone, v.skin_tone, '#a86f55')
  const clothing = outfitColor(v.outfit)
  const hairBottom = portraitHairBottom(v.hair_length)
  const groups = []

  groups.push({ name: 'background-art', shapes: [
    { type: 'circle', cx: 64, cy: 72, r: 58, fill: '#ffffff', opacity: style.bold ? 0.14 : 0.26 },
    { type: 'circle', cx: 306, cy: 118, r: 80, fill: '#ffffff', opacity: style.bold ? 0.08 : 0.16 },
  ] })

  const backHair = `M112 160 C108 112 138 74 180 74 C222 74 252 112 248 160 C253 224 248 ${hairBottom - 42} 238 ${hairBottom} C226 ${hairBottom + 10} 212 ${hairBottom - 4} 202 ${hairBottom - 10} L158 ${hairBottom - 10} C148 ${hairBottom - 4} 134 ${hairBottom + 10} 122 ${hairBottom} C112 ${hairBottom - 42} 107 224 112 160 Z`
  groups.push({ name: 'back-hair', shapes: [
    { type: 'path', d: backHair, fill: hair, role: 'back-hair-mass', ...(style.bold ? { stroke: style.line, width: 1.5 } : {}) },
    { type: 'path', d: 'M126 136 Q180 88 234 136', stroke: '#ffffff', width: 4, opacity: 0.2, cap: 'round' },
  ] })

  const bodyShapes = [
    { type: 'path', d: 'M30 460 Q44 360 118 322 Q140 312 156 316 L180 340 L204 316 Q220 312 242 322 Q316 360 330 460 Z', fill: clothing, role: 'shoulders', ...(style.bold ? { stroke: style.line, width: 1.5 } : {}) },
    { type: 'path', d: 'M52 460 Q60 368 122 328 L138 460 Z', fill: '#000000', opacity: 0.07 },
    { type: 'path', d: 'M308 460 Q300 368 238 328 L222 460 Z', fill: '#ffffff', opacity: 0.06 },
  ]
  if (v.outfit === 'Travel cloak') {
    bodyShapes.push({ type: 'path', d: 'M30 460 Q38 350 112 318 L142 460 Z', fill: '#000000', opacity: 0.09 })
    bodyShapes.push({ type: 'path', d: 'M330 460 Q322 350 248 318 L218 460 Z', fill: '#ffffff', opacity: 0.07 })
  }
  if (v.outfit === 'Ceremonial robe') {
    bodyShapes.push({ type: 'path', d: 'M18 460 Q34 344 116 318 L150 460 Z', fill: clothing, opacity: 0.85 })
    bodyShapes.push({ type: 'path', d: 'M342 460 Q326 344 244 318 L210 460 Z', fill: clothing, opacity: 0.85 })
  }
  groups.push({ name: 'shoulders-body', shapes: bodyShapes })

  groups.push({ name: 'neck', shapes: [
    { type: 'path', d: 'M154 246 C154 280 154 314 157 327 C160 338 168 344 180 344 C192 344 200 338 203 327 C206 314 206 280 206 246 Z', fill: skin, role: 'neck', ...(style.bold ? { stroke: style.line, width: 1.4 } : {}) },
    { type: 'path', d: 'M154 246 C154 280 154 314 157 327 C160 337 168 343 180 344 L180 246 Z', fill: '#000000', opacity: 0.08 },
    { type: 'path', d: 'M206 246 C206 280 206 314 203 327 C200 337 192 343 180 344 L180 246 Z', fill: '#000000', opacity: 0.1 },
    { type: 'path', d: 'M167 268 C165 294 166 320 171 334', stroke: '#ffffff', width: 6, opacity: 0.12, cap: 'round' },
  ] })

  const collarShapes = portraitCollarShapes(v, clothing, style)
  if (collarShapes[0]) collarShapes[0] = { ...collarShapes[0], role: 'collar' }
  groups.push({ name: 'collar', shapes: collarShapes })

  const headShapes = [
    { type: 'ellipse', cx: 106, cy: 190, rx: 13, ry: 21, fill: skin, role: 'ear-left', ...(style.bold ? { stroke: style.line, width: 1.4 } : {}) },
    { type: 'ellipse', cx: 254, cy: 190, rx: 13, ry: 21, fill: skin, role: 'ear-right', ...(style.bold ? { stroke: style.line, width: 1.4 } : {}) },
    { type: 'path', d: 'M101 184 Q108 190 103 200', stroke: '#000000', width: 2, opacity: 0.12, cap: 'round' },
    { type: 'path', d: 'M259 184 Q252 190 257 200', stroke: '#000000', width: 2, opacity: 0.12, cap: 'round' },
    { type: 'path', d: 'M180 96 C221 96 252 123 252 166 C252 211 226 274 180 274 C134 274 108 211 108 166 C108 123 139 96 180 96 Z', fill: skin, role: 'face', stroke: style.ink === 'none' ? 'none' : style.ink, width: style.bold ? 2 : 0, join: 'round' },
    { type: 'ellipse', cx: 148, cy: 148, rx: 24, ry: 30, fill: '#ffffff', opacity: 0.08 },
    { type: 'path', d: 'M150 257 Q180 279 210 257', stroke: '#000000', width: 4, opacity: 0.1, cap: 'round' },
  ]
  headShapes.push(...portraitEyeShapes(148, eye, hair, style, v, 'left'))
  headShapes.push(...portraitEyeShapes(212, eye, hair, style, v, 'right'))
  headShapes.push({ type: 'path', d: 'M178 202 Q172 220 180 225 Q188 222 187 218', stroke: '#6d4b43', width: 2, opacity: 0.7, cap: 'round' })
  headShapes.push(...portraitExpressionShapes(v, hair))
  headShapes.push(...portraitDetailShapes(v))
  groups.push({ name: 'head-features', shapes: headShapes })

  groups.push({ name: 'front-hair', shapes: portraitFrontHairShapes(v, hair, style, hairBottom) })
  groups.push({ name: 'accessories', shapes: portraitAccessoryShapes(v, style) })

  const atmosphere = []
  const mood = String(v.mood || '').toLowerCase()
  const lighting = String(v.lighting || '').toLowerCase()
  if (['tense', 'gloomy', 'mysterious'].some((word) => mood.includes(word))) atmosphere.push({ type: 'rect', x: 0, y: 0, width: 360, height: 460, fill: '#282640', opacity: 0.12 })
  if (['moonlight', 'cool'].some((word) => lighting.includes(word))) atmosphere.push({ type: 'rect', x: 0, y: 0, width: 360, height: 460, fill: '#96c8ff', opacity: 0.11 })
  if (['golden', 'warm', 'candle'].some((word) => lighting.includes(word)) || mood.includes('warm') || mood.includes('hopeful')) atmosphere.push({ type: 'rect', x: 0, y: 0, width: 360, height: 460, fill: '#ffbe78', opacity: 0.1 })
  groups.push({ name: 'atmosphere', shapes: atmosphere })

  return groups
}

function characterPortraitSvg(visual, name) {
  const v = mergedVisual(visual)
  const style = portraitStyle(v)
  const gradientId = `portrait-${++portraitGradientCounter}`
  const layers = buildPortraitShapes(v).map((group) => `<g data-layer="${group.name}">${group.shapes.map(portraitSvgShape).join('')}</g>`).join('')
  return `<svg class="portrait-svg" viewBox="0 0 360 460" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Layered visual preview${name ? ` of ${escapeHtml(name)}` : ''}"><defs><linearGradient id="${gradientId}-bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${style.backgroundA}"/><stop offset="100%" stop-color="${style.backgroundB}"/></linearGradient></defs><rect width="360" height="460" fill="url(#${gradientId}-bg)"/>${layers}</svg>`
}

function characterPortraitPreview(character) {
  const v = mergedVisual(character.visual)
  const details = `${v.hair_length} ${v.hairstyle} · ${v.hair_color} hair · ${v.eye_shape} ${v.eye_color} eyes`
  const finish = `${v.skin_tone} · ${v.facial_detail} · ${v.expression} · ${v.outfit} · ${v.art_style}`
  return `<div class="character-live-preview" id="character-live-preview"><div class="portrait-stage" id="character-portrait">${characterPortraitSvg(v, character.name)}</div>${character.portrait_url ? `<div class="uploaded-reference"><span>Uploaded reference</span><img src="${escapeHtml(character.portrait_url)}" alt="Uploaded portrait reference for ${escapeHtml(character.name)}"></div>` : ''}<div class="character-live-copy"><strong>Live layered portrait</strong><small class="look-summary">${escapeHtml(details)}</small><small class="look-finish">${escapeHtml(finish)}</small></div></div>`
}

function sketchMarkup(character, compact = false) {
  const swatches = SKETCH_SWATCHES.map((group) => `<div class="swatch-group"><small>${escapeHtml(group.group)}</small><div class="swatch-row">${group.colors.map((color) => `<button type="button" class="color-swatch" data-canvas-swatch="${color}" style="--swatch:${color}" aria-label="Use ${escapeHtml(color)}" title="${escapeHtml(color)}"></button>`).join('')}</div></div>`).join('')
  return `<section class="sketch-studio ${compact ? 'drawer-sketch' : ''}" data-sketch-root data-character-id="${escapeHtml(character.id)}"><div class="sketch-head"><div><div class="section-kicker">SKETCH & PAINT STUDIO</div><strong>${escapeHtml(character.name)} · character canvas</strong></div>${compact ? '' : `<button type="button" class="text-button" data-action="draw-portrait" data-id="${escapeHtml(character.id)}">Open larger canvas</button>`}</div><div class="sketch-body"><div class="sketch-canvas-wrap"><canvas data-portrait-canvas width="720" height="900" aria-label="Sketch and paint canvas for ${escapeHtml(character.name)}"></canvas></div><div class="sketch-controls"><div class="canvas-mode-row"><button type="button" class="small-action active" data-canvas-mode="brush">Brush</button><button type="button" class="small-action" data-canvas-mode="eraser">Eraser</button></div><label class="field"><span>Brush size <output data-canvas-size-output>14</output>px</span><input type="range" data-canvas-size min="2" max="48" value="14"></label><label class="field"><span>Custom color</span><input type="color" data-canvas-color value="#685D7A"></label><div class="swatch-palette">${swatches}</div><div class="canvas-action-row"><button type="button" class="small-action" data-canvas-action="undo" disabled>Undo</button><button type="button" class="small-action" data-canvas-action="clear">Clear canvas</button><button type="button" class="small-action" data-canvas-action="load-base">Load base silhouette</button><button type="button" class="small-action" data-canvas-action="load-portrait">Load saved portrait</button></div><button type="button" class="primary-button canvas-save" data-canvas-action="save">Save drawing as portrait</button><p class="visual-note">Paint on the 720 × 900 canvas. Saving writes a real PNG to this workspace and updates the character portrait immediately.</p></div></div></section>`
}

function paintBaseSilhouette(canvas, visual, name) {
  const context = canvas.getContext('2d')
  if (!context) return
  const v = mergedVisual(visual)
  const style = portraitStyle(v)
  const width = canvas.width
  const height = canvas.height
  context.clearRect(0, 0, width, height)
  context.save()
  context.scale(width / 360, height / 460)
  const gradient = context.createLinearGradient(0, 0, 360, 460)
  gradient.addColorStop(0, style.backgroundA)
  gradient.addColorStop(1, style.backgroundB)
  context.fillStyle = gradient
  context.fillRect(0, 0, 360, 460)
  paintPortraitShapes(context, buildPortraitShapes(v))
  context.fillStyle = style.bold ? '#3d3b50' : '#4a3b50'
  context.font = '600 16px "DM Sans", Arial, sans-serif'
  context.fillText(String(name || 'Character').slice(0, 28), 20, 440)
  context.restore()
}

function visualFromForm(form) {
  const value = (name, fallback) => form.querySelector(`[name="visual_${name}"]`)?.value || fallback
  const accessoryInputs = Array.from(form.querySelectorAll('[name="visual_accessories"]'))
  const accessories = accessoryInputs.some((input) => input.type === 'checkbox')
    ? accessoryInputs.filter((input) => input.checked).map((input) => input.value)
    : String(accessoryInputs[0]?.value || '').split(',').map((item) => item.trim()).filter(Boolean)
  return {
    hairstyle: value('hairstyle', DEFAULT_VISUAL.hairstyle),
    hair_length: value('hair_length', DEFAULT_VISUAL.hair_length),
    hair_color: value('hair_color', DEFAULT_VISUAL.hair_color),
    eye_shape: value('eye_shape', DEFAULT_VISUAL.eye_shape),
    eye_color: value('eye_color', DEFAULT_VISUAL.eye_color),
    skin_tone: value('skin_tone', DEFAULT_VISUAL.skin_tone),
    facial_detail: value('facial_detail', DEFAULT_VISUAL.facial_detail),
    expression: value('expression', DEFAULT_VISUAL.expression),
    outfit: value('outfit', DEFAULT_VISUAL.outfit),
    art_style: value('art_style', state.world?.art_style || DEFAULT_VISUAL.art_style),
    mood: value('mood', 'Quiet'),
    lighting: value('lighting', 'Soft daylight'),
    camera: value('camera', 'Portrait'),
    accessories,
  }
}

function refreshCharacterPreview() {
  const form = document.getElementById('character-form')
  const stage = document.getElementById('character-portrait')
  if (!form || !stage) return
  const visual = visualFromForm(form)
  stage.innerHTML = characterPortraitSvg(visual, form.querySelector('[name=name]')?.value || '')
  const name = form.querySelector('[name=name]')?.value || ''
  const summary = document.querySelector('#character-live-preview .look-summary')
  const finish = document.querySelector('#character-live-preview .look-finish')
  if (summary) summary.textContent = `${visual.hair_length} ${visual.hairstyle} · ${visual.hair_color} hair · ${visual.eye_shape} ${visual.eye_color} eyes`
  if (finish) finish.textContent = `${visual.skin_tone} · ${visual.facial_detail} · ${visual.expression} · ${visual.outfit} · ${visual.art_style}${name ? ` · ${name}` : ''}`
}

function visualSelect(name, label, value, options) {
  const unique = [...new Set(options.filter(Boolean))]
  const current = unique.includes(value) ? value : unique[0]
  return `<label class="field"><span>${label}</span><select name="visual_${name}">${unique.map((option) => `<option value="${escapeHtml(option)}" ${option === current ? 'selected' : ''}>${escapeHtml(option)}</option>`).join('')}</select></label>`
}

function visualChecks(selected) {
  const current = Array.isArray(selected) ? selected : []
  return `<fieldset class="field accessory-field"><legend>Accessories</legend><div class="choice-options">${VISUAL_OPTIONS.accessories.map((option) => `<label class="choice"><input type="checkbox" name="visual_accessories" value="${escapeHtml(option)}" ${current.includes(option) ? 'checked' : ''}><span>${escapeHtml(option)}</span></label>`).join('')}</div></fieldset>`
}

function characterField(name, label, value, required = false, type = 'text') {
  const safe = escapeHtml(value)
  if (type === 'textarea') return `<label class="field"><span>${label}</span><textarea name="${name}" maxlength="4000">${safe}</textarea></label>`
  return `<label class="field"><span>${label}</span><input name="${name}" value="${safe}" ${required ? 'required' : ''} ${type === 'number' ? 'min="0" max="130" step="1"' : 'maxlength="100"'}></label>`
}

function graphCharacters() { return state.world?.characters || [] }
function graphRelationships() { return state.world?.relationships || [] }

function graphDegrees(characters = graphCharacters(), relations = graphRelationships()) {
  const degrees = Object.fromEntries(characters.map((character) => [character.id, 0]))
  relations.forEach((relation) => {
    if (relation.from_character_id in degrees) degrees[relation.from_character_id] += 1
    if (relation.to_character_id in degrees) degrees[relation.to_character_id] += 1
  })
  return degrees
}

function prepareGraphLayout(characters, relations) {
  const signature = `${characters.map((character) => character.id).join('|')}::${relations.map((relation) => relation.id).join('|')}`
  if (state.graphLayoutKey === signature && characters.every((character) => Number.isFinite(state.graphNodes[character.id]?.x))) return
  const nodes = {}
  const radius = Math.min(225, 78 + characters.length * 18)
  characters.forEach((character, index) => {
    const angle = characters.length === 1 ? 0 : (Math.PI * 2 * index) / characters.length - Math.PI / 2
    nodes[character.id] = { x: 500 + Math.cos(angle) * radius, y: 310 + Math.sin(angle) * radius }
  })
  relaxGraphLayout(nodes, relations)
  state.graphNodes = nodes
  state.graphLayoutKey = signature
}

function relaxGraphLayout(nodes, relations) {
  const ids = Object.keys(nodes)
  for (let iteration = 0; iteration < 160; iteration += 1) {
    const forces = Object.fromEntries(ids.map((id) => [id, { x: 0, y: 0 }]))
    for (let first = 0; first < ids.length; first += 1) {
      for (let second = first + 1; second < ids.length; second += 1) {
        const a = nodes[ids[first]]
        const b = nodes[ids[second]]
        const dx = b.x - a.x || 1
        const dy = b.y - a.y || 1
        const distance = Math.max(24, Math.hypot(dx, dy))
        const force = 42000 / (distance * distance)
        forces[ids[first]].x -= (dx / distance) * force
        forces[ids[first]].y -= (dy / distance) * force
        forces[ids[second]].x += (dx / distance) * force
        forces[ids[second]].y += (dy / distance) * force
      }
    }
    relations.forEach((relation) => {
      const a = nodes[relation.from_character_id]
      const b = nodes[relation.to_character_id]
      if (!a || !b) return
      const dx = b.x - a.x
      const dy = b.y - a.y
      const distance = Math.max(1, Math.hypot(dx, dy))
      const force = (distance - 190) * 0.012
      forces[relation.from_character_id].x += (dx / distance) * force
      forces[relation.from_character_id].y += (dy / distance) * force
      forces[relation.to_character_id].x -= (dx / distance) * force
      forces[relation.to_character_id].y -= (dy / distance) * force
    })
    ids.forEach((id) => {
      const node = nodes[id]
      forces[id].x += (500 - node.x) * 0.006
      forces[id].y += (310 - node.y) * 0.006
      node.x = Math.min(930, Math.max(70, node.x + Math.max(-14, Math.min(14, forces[id].x))))
      node.y = Math.min(550, Math.max(70, node.y + Math.max(-14, Math.min(14, forces[id].y))))
    })
  }
}

function graphSelection() {
  if (!state.graphSelected) return null
  if (state.graphSelected.kind === 'character') {
    const character = graphCharacters().find((item) => item.id === state.graphSelected.id)
    if (character) return { kind: 'character', item: character }
  }
  if (state.graphSelected.kind === 'relationship') {
    const relation = graphRelationships().find((item) => item.id === state.graphSelected.id)
    if (relation) return { kind: 'relationship', item: relation }
  }
  state.graphSelected = null
  return null
}

function renderRelationshipGraph() {
  const characters = graphCharacters()
  const relations = graphRelationships()
  if (!characters.length) return `<div class="empty-state"><span class="empty-icon">C</span><h3>The map needs a cast</h3><p>Relationship lines are drawn only from saved characters and bonds in this world.</p><button class="primary-button" data-action="new-character">Add character</button></div>`
  prepareGraphLayout(characters, relations)
  const degrees = graphDegrees(characters, relations)
  const maxDegree = Math.max(1, ...Object.values(degrees))
  const centralNames = characters.filter((character) => degrees[character.id] === maxDegree && maxDegree > 0).map((character) => character.name)
  const typeOptions = [...new Set(relations.map((relation) => relation.relationship_type).filter(Boolean))].sort()
  const query = state.graphSearch.trim().toLowerCase()
  const visibleIds = new Set(characters.filter((character) => !query || `${character.name} ${character.role || ''}`.toLowerCase().includes(query)).map((character) => character.id))
  const visibleRelations = relations.filter((relation) => visibleIds.has(relation.from_character_id) && visibleIds.has(relation.to_character_id) && (state.graphFilterType === 'All' || relation.relationship_type === state.graphFilterType) && Number(relation.strength || 3) >= state.graphStrength)
  const selected = graphSelection()
  const edgeMarkup = visibleRelations.map((relation) => {
    const from = state.graphNodes[relation.from_character_id]
    const to = state.graphNodes[relation.to_character_id]
    if (!from || !to) return ''
    const color = relation.color || '#8a7fb5'
    const width = 1.4 + Number(relation.strength || 3) * 0.55
    const isSelected = selected?.kind === 'relationship' && selected.item.id === relation.id
    const markerEnd = relation.direction !== 'backward' ? ' marker-end="url(#graph-arrow-end)"' : ''
    const markerStart = relation.direction !== 'forward' ? ' marker-start="url(#graph-arrow-start)"' : ''
    return `<g class="graph-edge-group ${isSelected ? 'is-selected' : ''}"><line class="graph-edge" data-relation-id="${escapeHtml(relation.id)}" data-from="${escapeHtml(relation.from_character_id)}" data-to="${escapeHtml(relation.to_character_id)}" x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" stroke="${escapeHtml(color)}" stroke-width="${width}"${markerEnd}${markerStart}/><text class="graph-edge-label" data-label-for="${escapeHtml(relation.id)}" x="${(from.x + to.x) / 2}" y="${(from.y + to.y) / 2 - 7}">${escapeHtml(relation.relationship_type)}</text></g>`
  }).join('')
  const nodeMarkup = characters.filter((character) => visibleIds.has(character.id)).map((character) => {
    const node = state.graphNodes[character.id]
    if (!node) return ''
    const degree = degrees[character.id] || 0
    const radius = 22 + Math.min(18, degree * 4)
    const isSelected = selected?.kind === 'character' && selected.item.id === character.id
    const isLinkSource = state.graphLinkFrom === character.id
    const skin = optionColor(VISUAL_OPTIONS.skin_tone, character.visual?.skin_tone, '#a86f55')
    return `<g class="graph-node ${isSelected ? 'is-selected' : ''} ${isLinkSource ? 'is-link-source' : ''}" data-character-id="${escapeHtml(character.id)}" transform="translate(${node.x} ${node.y})" style="--node-color:${skin}"><circle class="graph-node-halo" r="${radius + 9}"/><circle class="graph-node-core" r="${radius}"/><text class="graph-node-degree" y="5">${degree}</text><text class="graph-node-name" y="${radius + 21}">${escapeHtml(character.name)}</text></g>`
  }).join('')
  const summary = `${characters.length} saved character${characters.length === 1 ? '' : 's'} · ${relations.length} saved relationship${relations.length === 1 ? '' : 's'}${centralNames.length ? ` · Most connected: ${escapeHtml(centralNames.join(', '))} (${maxDegree})` : ''}`
  return `<div class="relationship-map-layout"><section class="panel graph-panel"><div class="graph-toolbar"><label class="field"><span>Find a character</span><input id="graph-search" type="search" value="${escapeHtml(state.graphSearch)}" placeholder="Search saved cast"></label><label class="field"><span>Bond type</span><select id="graph-type-filter"><option value="All" ${state.graphFilterType === 'All' ? 'selected' : ''}>All types</option>${typeOptions.map((type) => `<option ${state.graphFilterType === type ? 'selected' : ''}>${escapeHtml(type)}</option>`).join('')}</select></label><label class="field"><span>Strength</span><select id="graph-strength-filter">${[1, 2, 3, 4, 5].map((strength) => `<option value="${strength}" ${state.graphStrength === strength ? 'selected' : ''}>${strength}+</option>`).join('')}</select></label><div class="graph-toolbar-actions"><button class="secondary-button ${state.graphLinkMode ? 'active' : ''}" data-action="graph-link-mode">${state.graphLinkMode ? 'Cancel linking' : 'Link characters'}</button><button class="secondary-button" data-action="graph-fit">Fit</button><button class="secondary-button" data-action="graph-reset-layout">Reset layout</button></div></div><div class="graph-summary">${summary}</div><div class="graph-canvas"><svg id="relationship-graph-svg" viewBox="0 0 1000 620" role="img" aria-label="Relationship graph of saved characters"><defs><marker id="graph-arrow-end" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10Z" fill="#8a7fb5"/></marker><marker id="graph-arrow-start" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L10 5 L0 10Z" fill="#8a7fb5"/></marker></defs><rect class="graph-background" width="1000" height="620" fill="transparent"></rect><g id="graph-viewport" transform="translate(${state.graphPan.x} ${state.graphPan.y}) scale(${state.graphZoom})">${edgeMarkup}${nodeMarkup}</g></svg>${relations.length ? '' : `<div class="graph-empty-hint"><strong>No saved relationships yet.</strong><span>Choose “Link characters”, then click two nodes to save a bond.</span></div>`}${state.graphLinkMode ? `<div class="graph-mode-hint">${state.graphLinkFrom ? `Now choose the second character. First: ${escapeHtml(graphCharacters().find((item) => item.id === state.graphLinkFrom)?.name || '')}` : 'Choose the first character on the map.'}</div>` : ''}</div><div class="graph-legend"><span><i class="graph-legend-node"></i> Node size = number of bonds</span><span><i class="graph-legend-line"></i> Arrow = direction</span><span>Drag nodes · drag background to pan · scroll to zoom</span></div></section><aside class="panel graph-details">${renderGraphDetails(selected, degrees, maxDegree)}</aside></div>`
}

function renderGraphDetails(selected, degrees, maxDegree) {
  if (!selected) return `<div class="section-kicker">MAP DETAILS</div><h3>Select a node or bond</h3><p class="muted">Click a character to see their saved look and notes. Click a line to edit the relationship.</p><button class="secondary-button" data-action="new-relationship">+ Add relationship</button>`
  if (selected.kind === 'character') {
    const character = selected.item
    const relationList = graphRelationships().filter((relation) => relation.from_character_id === character.id || relation.to_character_id === character.id)
    const connections = relationList.map((relation) => {
      const otherId = relation.from_character_id === character.id ? relation.to_character_id : relation.from_character_id
      const other = graphCharacters().find((item) => item.id === otherId)
      return `<div class="graph-connection"><button class="text-button" data-action="graph-focus-character" data-id="${escapeHtml(otherId)}">${escapeHtml(other?.name || 'Unknown character')}</button><small>${escapeHtml(relation.relationship_type)}</small><button class="small-action" data-action="graph-select-relationship" data-id="${escapeHtml(relation.id)}">View</button></div>`
    }).join('')
    return `<div class="section-kicker">CHARACTER DETAILS</div><div class="graph-detail-portrait">${characterPortraitSvg(character.visual, character.name)}</div><h3>${escapeHtml(character.name)}</h3><p class="graph-role">${escapeHtml(character.role || 'Role not set')}</p><div class="graph-facts"><span><strong>${degrees[character.id] || 0}</strong><small>bonds</small></span><span><strong>${Math.round(((degrees[character.id] || 0) / maxDegree) * 100)}%</strong><small>centrality</small></span></div><p>${escapeHtml(character.description || character.personality || 'No saved description yet.')}</p><div class="section-kicker">SAVED CONNECTIONS</div><div class="graph-connection-list">${connections || '<p class="muted">No saved bonds for this character.</p>'}</div><button class="secondary-button" data-action="graph-link-mode">Connect this character</button>`
  }
  const relation = selected.item
  const from = graphCharacters().find((item) => item.id === relation.from_character_id)
  const to = graphCharacters().find((item) => item.id === relation.to_character_id)
  return `<div class="section-kicker">RELATIONSHIP DETAILS</div><h3>${escapeHtml(relation.relationship_type)}</h3><div class="graph-pair"><button class="text-button" data-action="graph-focus-character" data-id="${escapeHtml(relation.from_character_id)}">${escapeHtml(from?.name || 'Unknown')}</button><span>→</span><button class="text-button" data-action="graph-focus-character" data-id="${escapeHtml(relation.to_character_id)}">${escapeHtml(to?.name || 'Unknown')}</button></div><div class="graph-facts"><span><strong>${escapeHtml(relation.direction || 'forward')}</strong><small>direction</small></span><span><strong>${escapeHtml(relation.strength || 3)}/5</strong><small>strength</small></span></div><p>${escapeHtml(relation.notes || 'No notes saved for this bond.')}</p>${(relation.progression || []).length ? `<div class="section-kicker">PROGRESSION</div><ul class="graph-progression">${relation.progression.map((note) => `<li>${escapeHtml(note)}</li>`).join('')}</ul>` : ''}<div class="graph-detail-actions"><button class="secondary-button" data-action="edit-relationship" data-id="${escapeHtml(relation.id)}">Edit</button><button class="danger-button" data-action="delete-relationship" data-id="${escapeHtml(relation.id)}">Delete</button></div>`
}

function graphSvgPoint(svg, event) {
  const point = svg.createSVGPoint ? svg.createSVGPoint() : new DOMPoint()
  point.x = event.clientX
  point.y = event.clientY
  const matrix = svg.getScreenCTM()
  return matrix ? point.matrixTransform(matrix.inverse()) : { x: 500, y: 310 }
}

function graphViewportPoint(svg, viewport, event) {
  const point = svg.createSVGPoint ? svg.createSVGPoint() : new DOMPoint()
  point.x = event.clientX
  point.y = event.clientY
  const matrix = viewport.getScreenCTM()
  return matrix ? point.matrixTransform(matrix.inverse()) : { x: 500, y: 310 }
}

function updateGraphDom() {
  const viewport = document.getElementById('graph-viewport')
  if (!viewport) return
  viewport.setAttribute('transform', `translate(${state.graphPan.x} ${state.graphPan.y}) scale(${state.graphZoom})`)
  document.querySelectorAll('.graph-node').forEach((element) => {
    const node = state.graphNodes[element.dataset.characterId]
    if (node) element.setAttribute('transform', `translate(${node.x} ${node.y})`)
  })
  document.querySelectorAll('.graph-edge').forEach((element) => {
    const relation = graphRelationships().find((item) => item.id === element.dataset.relationId)
    const from = relation && state.graphNodes[relation.from_character_id]
    const to = relation && state.graphNodes[relation.to_character_id]
    if (!from || !to) return
    element.setAttribute('x1', from.x)
    element.setAttribute('y1', from.y)
    element.setAttribute('x2', to.x)
    element.setAttribute('y2', to.y)
    const label = Array.from(document.querySelectorAll('.graph-edge-label')).find((item) => item.dataset.labelFor === relation.id)
    if (label) { label.setAttribute('x', (from.x + to.x) / 2); label.setAttribute('y', (from.y + to.y) / 2 - 7) }
  })
}

function applyGraphHighlight(id) {
  const svg = document.getElementById('relationship-graph-svg')
  if (!svg) return
  const related = new Set([id])
  graphRelationships().forEach((relation) => {
    if (relation.from_character_id === id) related.add(relation.to_character_id)
    if (relation.to_character_id === id) related.add(relation.from_character_id)
  })
  svg.querySelectorAll('.graph-node').forEach((node) => node.classList.toggle('is-muted', !related.has(node.dataset.characterId)))
  svg.querySelectorAll('.graph-edge-group').forEach((edge) => edge.classList.toggle('is-muted', edge.querySelector('.graph-edge')?.dataset.from !== id && edge.querySelector('.graph-edge')?.dataset.to !== id))
}

function clearGraphHighlight() {
  document.querySelectorAll('.graph-node.is-muted,.graph-edge-group.is-muted').forEach((element) => element.classList.remove('is-muted'))
}

function handleGraphNodeClick(id) {
  if (state.graphLinkMode) {
    if (!state.graphLinkFrom) {
      state.graphLinkFrom = id
      render()
      notify('First character chosen. Click another character to save their bond.')
      return
    }
    if (id === state.graphLinkFrom) { notify('Choose a different character.', 'error'); return }
    const from = state.graphLinkFrom
    const existing = graphRelationships().find((relation) => (relation.from_character_id === from && relation.to_character_id === id) || (relation.from_character_id === id && relation.to_character_id === from))
    state.graphLinkMode = false
    state.graphLinkFrom = null
    if (existing) {
      state.graphSelected = { kind: 'relationship', id: existing.id }
      render()
      notify('These characters are already connected. Edit the existing bond instead.')
      return
    }
    render()
    openRelationshipModal(null, { from_character_id: from, to_character_id: id })
    return
  }
  state.graphSelected = { kind: 'character', id }
  render()
}

function handleGraphWheel(event) {
  const svg = event.currentTarget
  event.preventDefault()
  const point = graphSvgPoint(svg, event)
  const previous = state.graphZoom
  const next = Math.min(2.6, Math.max(0.45, previous * (event.deltaY < 0 ? 1.12 : 0.89)))
  if (next === previous) return
  state.graphPan = {
    x: point.x - ((point.x - state.graphPan.x) / previous) * next,
    y: point.y - ((point.y - state.graphPan.y) / previous) * next,
  }
  state.graphZoom = next
  updateGraphDom()
}

function bindGraphInteractions() {
  const svg = document.getElementById('relationship-graph-svg')
  if (!svg || svg.dataset.bound === 'true') return
  svg.dataset.bound = 'true'
  svg.addEventListener('wheel', handleGraphWheel, { passive: false })
  svg.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('.graph-node')) return
    const point = graphSvgPoint(svg, event)
    state.graphPanDrag = { start: point, origin: { ...state.graphPan } }
    event.preventDefault()
  })
  svg.querySelectorAll('.graph-node').forEach((node) => {
    const id = node.dataset.characterId
    node.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return
      const viewport = document.getElementById('graph-viewport')
      const nodePoint = viewport ? graphViewportPoint(svg, viewport, event) : { x: 0, y: 0 }
      const position = state.graphNodes[id]
      if (!position) return
      state.graphDrag = { id, offsetX: nodePoint.x - position.x, offsetY: nodePoint.y - position.y, moved: false }
      event.stopPropagation()
      event.preventDefault()
    })
    node.addEventListener('pointerenter', () => applyGraphHighlight(id))
    node.addEventListener('pointerleave', clearGraphHighlight)
    node.addEventListener('click', () => {
      if (state.graphSuppressClick) { state.graphSuppressClick = false; return }
      handleGraphNodeClick(id)
    })
  })
  svg.querySelectorAll('.graph-edge').forEach((edge) => {
    edge.addEventListener('click', () => {
      state.graphSelected = { kind: 'relationship', id: edge.dataset.relationId }
      render()
    })
  })
}

function onGraphPointerMove(event) {
  if (state.view !== 'characters' || state.relationshipView !== 'map') return
  const svg = document.getElementById('relationship-graph-svg')
  if (!svg) return
  if (state.graphDrag) {
    const viewport = document.getElementById('graph-viewport')
    const point = viewport ? graphViewportPoint(svg, viewport, event) : null
    const node = state.graphNodes[state.graphDrag.id]
    if (!point || !node) return
    const nextX = Math.min(950, Math.max(50, point.x - state.graphDrag.offsetX))
    const nextY = Math.min(590, Math.max(40, point.y - state.graphDrag.offsetY))
    if (Math.abs(nextX - node.x) + Math.abs(nextY - node.y) > 2) state.graphDrag.moved = true
    node.x = nextX
    node.y = nextY
    updateGraphDom()
    return
  }
  if (state.graphPanDrag) {
    const point = graphSvgPoint(svg, event)
    state.graphPan.x = state.graphPanDrag.origin.x + point.x - state.graphPanDrag.start.x
    state.graphPan.y = state.graphPanDrag.origin.y + point.y - state.graphPanDrag.start.y
    updateGraphDom()
  }
}

function onGraphPointerUp() {
  if (state.graphDrag) state.graphSuppressClick = state.graphDrag.moved
  state.graphDrag = null
  state.graphPanDrag = null
  window.setTimeout(() => { state.graphSuppressClick = false }, 0)
}

function fitGraph() {
  const nodes = Object.values(state.graphNodes).filter((node) => Number.isFinite(node.x))
  if (!nodes.length) return
  const minX = Math.min(...nodes.map((node) => node.x))
  const maxX = Math.max(...nodes.map((node) => node.x))
  const minY = Math.min(...nodes.map((node) => node.y))
  const maxY = Math.max(...nodes.map((node) => node.y))
  const width = Math.max(220, maxX - minX + 140)
  const height = Math.max(180, maxY - minY + 140)
  state.graphZoom = Math.min(1.8, Math.max(0.5, Math.min(960 / width, 580 / height)))
  state.graphPan = { x: 500 - state.graphZoom * ((minX + maxX) / 2), y: 310 - state.graphZoom * ((minY + maxY) / 2) }
  render()
}

function resetGraphLayout() {
  state.graphNodes = {}
  state.graphLayoutKey = ''
  state.graphZoom = 1
  state.graphPan = { x: 0, y: 0 }
  state.graphSelected = null
  state.graphLinkFrom = null
  state.graphLinkMode = false
  render()
}

function renderManuscript() {
  if (!state.world) { screen.innerHTML = requireWorldScreen('Open a manuscript'); return }
  const scene = currentScene()
  if (state.historySceneId !== (scene?.id || null)) {
    state.historySceneId = scene?.id || null
    state.undoStack = [scene?.content || '']
    state.redoStack = []
    state.lastEditorValue = scene?.content || ''
  }
  const tree = state.world.chapters.map((chapter, chapterIndex) => `<div class="chapter-group"><div class="tree-head"><button class="tree-chapter" data-action="toggle-chapter" data-id="${chapter.id}"><span>${state.collapsedChapters.has(chapter.id) ? '>' : 'v'}</span><strong>${escapeHtml(chapter.title)}</strong><span>${chapter.scenes.reduce((sum, item) => sum + item.word_count, 0).toLocaleString()}</span></button><div class="tree-actions"><button class="small-action" data-action="move-chapter" data-id="${chapter.id}" data-direction="-1" aria-label="Move ${escapeHtml(chapter.title)} up" ${chapterIndex === 0 ? 'disabled' : ''}>^</button><button class="small-action" data-action="move-chapter" data-id="${chapter.id}" data-direction="1" aria-label="Move ${escapeHtml(chapter.title)} down" ${chapterIndex === state.world.chapters.length - 1 ? 'disabled' : ''}>v</button><button class="small-action" data-action="rename-chapter" data-id="${chapter.id}" aria-label="Rename ${escapeHtml(chapter.title)}">Rename</button><button class="small-action" data-action="delete-chapter" data-id="${chapter.id}" aria-label="Delete ${escapeHtml(chapter.title)}">x</button></div></div>${state.collapsedChapters.has(chapter.id) ? '' : chapter.scenes.map((item,index) => `<div class="scene-tree-row"><button class="tree-scene ${item.id === scene?.id ? 'active' : ''}" data-action="select-scene" data-id="${item.id}"><span class="tree-dot"></span>${escapeHtml(item.title)}<small>${item.word_count}</small></button><span class="scene-order-actions"><button class="small-action" data-action="move-scene" data-id="${item.id}" data-direction="-1" data-chapter="${chapter.id}" aria-label="Move ${escapeHtml(item.title)} up" ${index === 0 ? 'disabled' : ''}>^</button><button class="small-action" data-action="move-scene" data-id="${item.id}" data-direction="1" data-chapter="${chapter.id}" aria-label="Move ${escapeHtml(item.title)} down" ${index === chapter.scenes.length - 1 ? 'disabled' : ''}>v</button></span></div>`).join('')}<button class="text-button" data-action="add-scene" data-id="${chapter.id}">+ Add scene</button></div>`).join('')
  screen.innerHTML = `<div class="section-head"><div><span class="section-kicker">THE MANUSCRIPT · ${escapeHtml(state.world.title.toUpperCase())}</span><h1>Make room for the words.</h1><p>Autosave records each edit as a version. Original writing stays yours.</p></div><div class="inline-actions"><button class="secondary-button" data-action="add-chapter">+ Chapter</button><button class="secondary-button" data-action="toggle-fullscreen">${state.fullScreen ? 'Exit focus' : 'Focus mode'}</button></div></div><div class="split-layout"><aside class="tree-panel"><div class="tree-head"><span class="tree-heading">CHAPTERS & SCENES</span><button class="text-button" data-action="add-chapter">+</button></div>${tree || '<p class="muted">Add a chapter to begin.</p>'}</aside><article class="editor-paper"><div class="editor-toolbar"><div><small>${escapeHtml(scene?.chapterTitle || 'No chapter')} / </small>${escapeHtml(scene?.title || 'No scene selected')}</div><span class="inline-actions"><small id="editor-status">${scene ? `Saved · ${prettyDate(scene.updated_at)}` : 'Create a scene to start writing'}</small>${scene ? '<button class="text-button" data-action="versions">History</button><button class="danger-button" data-action="delete-scene">Delete scene</button>' : ''}</span></div>${scene ? `<div class="editor-body"><span class="editor-overline">${escapeHtml(state.world.title.toUpperCase())}</span><input class="editor-title-input" id="scene-title" value="${escapeHtml(scene.title)}" maxlength="160" aria-label="Scene title"><span class="editor-count" id="editor-count">${countWords(scene.content)} words · ${String(scene.content || '').length} characters</span><div class="editor-tools" aria-label="Manuscript formatting"><button class="small-action" type="button" data-format="undo" aria-label="Undo last edit">Undo</button><button class="small-action" type="button" data-format="redo" aria-label="Redo last undone edit">Redo</button><button class="small-action" type="button" data-format="bold">Bold</button><button class="small-action" type="button" data-format="italic">Italic</button><button class="small-action" type="button" data-format="heading">Heading</button></div><textarea class="manuscript-input" id="scene-content" aria-label="Scene manuscript" placeholder="Let the first line arrive when it is ready…">${escapeHtml(scene.content)}</textarea><label class="field"><span>Scene notes & continuity constraints</span><textarea class="editor-notes" id="scene-notes" maxlength="4000" placeholder="A detail you want to remember for this scene…">${escapeHtml(scene.notes)}</textarea></label><div class="selection-bar hidden" id="selection-bar"><span id="selection-length">Selected passage</span><button class="text-button" data-action="send-to-muse">Send to Muse ></button></div></div><div class="editor-footer"><span>Last edited ${escapeHtml(prettyDate(scene.updated_at))}</span><span>${state.settings.autosave === false ? '<button class="primary-button" data-action="save-scene">Save changes</button>' : 'Autosave on'}</span></div>` : '<div class="empty-state"><span class="empty-icon">W</span><h3>Your writing canvas is ready</h3><p>Add a chapter or scene in the contents panel to begin.</p></div>'}</article><aside class="context-panel"><div class="context-head"><span class="tree-heading">WORLD CONTEXT</span><button class="text-button" data-view="characters">Open cast ></button></div><div class="context-card"><strong>${escapeHtml(state.world.title)}</strong><p>${escapeHtml(state.world.description || 'No world description yet.')}</p>${state.world.first_spark ? `<p><b>First spark:</b> ${escapeHtml(state.world.first_spark)}</p>` : ''}</div>${state.world.characters.slice(0,3).map((character) => `<div class="context-card"><strong>${escapeHtml(character.name)} · ${escapeHtml(character.role || 'Character')}</strong><p>${escapeHtml(character.appearance || character.personality || 'Add a trait to keep continuity close.')}</p></div>`).join('') || '<div class="context-card"><strong>No active characters</strong><p>Add character details to make context useful.</p></div>'}${state.world.relationships.slice(0,2).map((relation) => { const from=state.world.characters.find((character)=>character.id===relation.from_character_id)?.name||'Character'; const to=state.world.characters.find((character)=>character.id===relation.to_character_id)?.name||'Character'; return `<div class="context-card"><strong>${escapeHtml(from)} · ${escapeHtml(relation.relationship_type)} · ${escapeHtml(to)}</strong><p>${escapeHtml(relation.notes||'Bond noted in this world.')}</p></div>` }).join('')}<div class="context-card"><strong>Scene continuity</strong><p>${escapeHtml(scene?.notes || 'No scene constraints saved yet.')}</p></div><button class="text-button" data-action="add-scene-note">+ Add scene note</button><button class="text-button" data-action="quick-character">+ Quick-create character</button></aside></div>`
}

function renderMuse() {
  if (!state.world) { screen.innerHTML = requireWorldScreen('Open the Muse'); return }
  const scene = currentScene()
  const excerpt = state.selectedExcerpt || scene?.content || ''
  const tools = ['Brainstorm','Plot alternatives','Twist','Conflict','Dialogue','Continue scene','Rewrite selection','Improve description','Summarize chapter','Scene description','Character help','Relationship progression']
  const ai = state.ai
  const selectedIndex = ai?.index || 0
  const chosen = ai?.options?.[selectedIndex]?.text || ''
  screen.innerHTML = `<div class="section-head"><div><span class="section-kicker">THE MUSE · ${escapeHtml(state.world.title.toUpperCase())}</span><h1>Invite ideas. Keep the pen.</h1><p>Ideas are generated from your saved world and kept separate. Nothing is written into the manuscript until you accept it.</p></div><button class="secondary-button" data-view="manuscript">< Back to manuscript</button></div><div class="toolbar"><div class="filter-row">${tools.map((tool) => `<button class="filter-button ${state.museTool === tool ? 'selected' : ''}" data-action="muse-tool" data-tool="${escapeHtml(tool)}">${escapeHtml(tool)}</button>`).join('')}</div></div><div class="muse-layout"><article class="panel muse-card"><div class="section-kicker">YOUR ORIGINAL · ${escapeHtml(scene?.title || 'No scene selected')}</div><h2>This remains untouched.</h2><div class="muse-original">${excerpt ? escapeHtml(excerpt) : '<span class="muted">Select a passage in the manuscript to bring it here, or write in the canvas first.</span>'}</div><p class="muted">Context: ${escapeHtml(state.world.title)} · ${state.world.characters.length} saved characters · ${escapeHtml(state.world.art_style)}</p><button class="secondary-button" data-view="manuscript">Edit original in manuscript</button></article><article class="panel muse-card"><div class="section-kicker">A SEPARATE SUGGESTION</div><h2>${escapeHtml(state.museTool)}</h2><p class="muted">${ai ? escapeHtml(ai.source_label || 'Ideas grounded in your saved story.') : 'Choose a tool and request ideas. Your original text is never replaced automatically.'}</p><div class="muse-suggestion" id="muse-suggestion">${ai && ai.options?.length ? ai.options.map((option, index) => `<button class="suggestion-option ${selectedIndex === index ? 'selected' : ''}" data-action="select-ai-option" data-index="${index}"><span>0${index + 1}</span>${escapeHtml(option.text)}</button>`).join('') : '<span class="muted">No suggestions yet.</span>'}</div>${ai && ai.decision ? `<p class="muted">Decision recorded: ${escapeHtml(ai.decision)}.</p>` : ''}<div class="inline-actions muse-decisions"><button class="primary-button" data-action="request-ai">${ai ? 'New request' : 'Request suggestions'}</button><button class="secondary-button" data-action="regenerate-ai" ${ai ? '' : 'disabled'}>Regenerate</button><button class="primary-button" data-action="accept-ai" ${chosen ? '' : 'disabled'}>Accept</button><button class="secondary-button" data-action="edit-ai" ${chosen ? '' : 'disabled'}>Edit</button><button class="danger-button" data-action="reject-ai" ${chosen && !ai?.decision ? '' : 'disabled'}>Reject</button></div></article></div>`
}

async function requestAi(feature, selectionOverride = null) {
  state.museTool = feature
  if (!state.world) return notify('Create or open a world first.', 'error')
  if (!selectionOverride) state.selectedExcerpt = document.getElementById('scene-content')?.value || state.selectedExcerpt || ''
  const started = Date.now()
  const suggestionBox = document.getElementById('muse-suggestion')
  if (suggestionBox) suggestionBox.innerHTML = '<span class="muted">Gathering ideas from your saved world…</span>'
  try {
    const result = await api('/api/ai/suggestions', { method: 'POST', body: JSON.stringify({
      feature, world_id: state.world.id, scene_id: state.sceneId,
      selection: selectionOverride ?? state.selectedExcerpt, duration_ms: Date.now() - started,
    }) })
    state.ai = { id: result.id, options: result.options, index: 0, source_label: result.source_label, decision: null }
    await track('muse', 'request', { feature, world_id: state.world.id, suggestion_id: result.id }, Date.now() - started)
    if (state.view === 'muse') renderMuse()
    return result
  } catch (error) {
    if (state.view === 'muse') {
      const target = document.getElementById('muse-suggestion')
      if (target) target.innerHTML = `<span class="muted">${escapeHtml(error.message)}</span>`
    }
    notify(error.message, 'error')
    return null
  }
}

async function regenerateAi() {
  if (!state.ai?.id) return
  try {
    const result = await api(`/api/ai/suggestions/${state.ai.id}/regenerate`, { method: 'POST', body: '{}' })
    state.ai = { ...state.ai, options: result.options, index: 0, decision: null }
    renderMuse()
    notify('A different set of ideas is ready.')
  } catch (error) { notify(error.message, 'error') }
}

async function decideAi(decision) {
  if (!state.ai?.id || !state.ai.options?.length) return
  let text = state.ai.options[state.ai.index]?.text || ''
  if (decision === 'edited') {
    const edited = window.prompt('Edit this idea before keeping it. Your manuscript is still unchanged.', text)
    if (edited === null) return
    text = edited.trim()
    if (!text) return notify('The edited idea cannot be empty.', 'error')
  }
  if (decision === 'rejected' && !window.confirm('Reject these suggestions?')) return
  if (decision === 'accepted' && !window.confirm('Add this idea to the scene? The original text stays in its version history.')) return
  try {
    const updated = await api(`/api/ai/suggestions/${state.ai.id}/decision`, { method: 'POST', body: JSON.stringify({ decision, text }) })
    state.ai = { ...state.ai, decision: updated.decision }
    if (decision === 'accepted') {
      const scene = currentScene()
      if (scene) {
        const original = scene.content || ''
        await api(`/api/scenes/${scene.id}`, { method: 'PATCH', body: JSON.stringify({ content: original ? `${original.trimEnd()}\n\n${text}` : text }) })
        await refreshWorld(state.world.id)
      }
      notify('Idea added to the scene. Your earlier text is in the scene history.')
    } else if (decision === 'edited') {
      notify('Edited idea saved with your decision. Copy it into the manuscript when you are ready.')
    } else {
      notify('Suggestion rejected. Your writing was not changed.')
    }
    renderMuse()
  } catch (error) { notify(error.message, 'error') }
}

function panelFrameClass(panel, layout) {
  const value = layout === 'Vertical Webtoon' ? 'Webtoon' : panel?.aspect_ratio || '16:9'
  if (value === '4:3') return 'aspect-4-3'
  if (value === '1:1') return 'aspect-1-1'
  if (value === 'Webtoon') return 'aspect-webtoon'
  return 'aspect-16-9'
}

function panelCaptionClass(panel) {
  return panel?.caption_position === 'top' ? 'caption-top' : 'caption-bottom'
}

function panelBubbleClass(panel) {
  const value = panel?.bubble_position || 'right'
  return ['left', 'center', 'right'].includes(value) ? `bubble-${value}` : 'bubble-right'
}

function renderComic() {
  if (!state.world) { screen.innerHTML = requireWorldScreen('Open comic studio'); return }
  const scene = currentScene()
  const activePanel = state.panels.find((item) => item.id === state.panelId) || state.panels[0] || null
  const layout = state.panels[0]?.layout || 'Grid'
  const scenes = state.world.chapters.flatMap((chapter) => chapter.scenes)
  const errorBanner = state.panelsError ? `<div class="panel-state error" role="alert"><div><strong>Panel studio could not load.</strong><span>${escapeHtml(state.panelsError)}</span></div><button class="secondary-button" data-action="reload-panels">Try again</button></div>` : ''
  const loadingBanner = state.panelsLoading ? `<div class="panel-state loading" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>${state.panelBusy.generate ? 'Drawing local illustrations…' : 'Loading saved panels…'}</span></div>` : ''
  const panelGrid = state.panelsLoading && !state.panels.length
    ? `<div class="panel-state loading"><span class="loading-spinner" aria-hidden="true"></span><span>Loading this scene’s saved panels…</span></div>`
    : state.panels.length
      ? `<section class="comic-page ${layout === 'Vertical Webtoon' ? 'webtoon' : ''}" aria-label="Illustrated comic page"><div class="comic-page-head"><span>TALECHEMY PANEL PRESS</span><strong>${escapeHtml(scene?.title || 'Scene')}</strong><small>${state.panels.length} frame${state.panels.length === 1 ? '' : 's'} · ${layout === 'Vertical Webtoon' ? 'vertical webtoon' : 'grid strip'}</small></div><div class="panel-grid ${layout === 'Vertical Webtoon' ? 'webtoon' : ''}">${state.panels.map((item, index) => {
        const busy = Boolean(state.panelBusy[item.id])
        return `<div class="comic-panel ${panelFrameClass(item, layout)} ${panelCaptionClass(item)} ${panelBubbleClass(item)} ${item.id === activePanel?.id ? 'selected' : ''} ${busy ? 'is-busy' : ''}" role="button" tabIndex="0" draggable="${busy ? 'false' : 'true'}" data-action="select-panel" data-id="${escapeHtml(item.id)}" data-panel-id="${escapeHtml(item.id)}" ${busy ? 'aria-busy="true"' : ''}><div class="panel-art">${item.image_url ? `<img src="${escapeHtml(item.image_url)}" alt="Local illustration for panel ${index + 1}">` : `<span class="panel-missing">No illustration saved yet</span>`}<span class="panel-number">${String(index + 1).padStart(2, '0')}</span>${item.dialogue ? `<span class="panel-dialogue-overlay">“${escapeHtml(item.dialogue.slice(0, 120))}”</span>` : ''}${item.caption ? `<span class="panel-caption-overlay">${escapeHtml(item.caption.slice(0, 90))}</span>` : ''}${busy ? '<span class="panel-busy">Drawing…</span>' : ''}</div><div class="panel-meta"><small class="panel-setting">${escapeHtml(item.setting || item.action || 'Setting and action not set')}</small><span class="panel-caption">${escapeHtml(item.caption || item.dialogue || `Panel ${index + 1}`)}</span></div></div>`
      }).join('')}</div></section>`
      : `<div class="empty-state"><span class="empty-icon">C</span><h3>No panels in this scene yet</h3><p>Add a panel by hand, or build a breakdown from the scene’s saved text and visual direction. Illustrations are drawn locally from your saved cast.</p><button class="primary-button" data-action="generate-panels" ${scene && !state.panelBusy.generate ? '' : 'disabled'}>Generate panels</button><button class="secondary-button" data-action="add-panel" ${scene ? '' : 'disabled'}>Add a blank panel</button></div>`
  const editor = activePanel && !state.panelsLoading ? renderPanelEditor(activePanel) : ''
  screen.innerHTML = `<div class="section-head"><div><span class="section-kicker">THE PANEL PRESS · ${escapeHtml(state.world.title.toUpperCase())}</span><h1>A scene, frame by frame.</h1><p>Each panel keeps its own setting, action, dialogue, cast, and local illustration. Regenerating one panel leaves the others alone.</p></div><div class="inline-actions"><button class="secondary-button" data-action="toggle-layout" ${state.panels.length ? '' : 'disabled'}>${layout === 'Vertical Webtoon' ? 'Switch to grid' : 'Vertical webtoon'}</button><button class="secondary-button" data-action="reload-panels">Reload panels</button><button class="secondary-button" data-action="generate-panels" ${scene && !state.panelBusy.generate ? '' : 'disabled'}>${state.panelBusy.generate ? 'Drawing…' : 'Generate panels'}</button><button class="primary-button" data-action="add-panel" ${scene ? '' : 'disabled'}>+ Add panel</button></div></div><div class="comic-toolbar"><label class="field"><span>Scene</span><select id="comic-scene-select">${scenes.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === scene?.id ? 'selected' : ''}>${escapeHtml(item.title)}</option>`).join('')}</select></label><label class="field panel-count-field"><span>Panels</span><input id="panel-count" type="number" min="1" max="12" value="${state.panelDraftCount || 4}"></label><span class="saved-indicator">${state.panels.length} saved panel${state.panels.length === 1 ? '' : 's'} · local illustrations · drag to reorder</span></div>${errorBanner}${loadingBanner}${panelGrid}${editor}`
}

function renderPanelEditor(panel) {
  const busy = Boolean(state.panelBusy[panel.id])
  const cast = state.world.characters || []
  return `<form class="panel panel-editor" id="panel-form" data-id="${escapeHtml(panel.id)}"><div class="panel-editor-head"><div><div class="section-kicker">PANEL BREAKDOWN</div><h2>${escapeHtml(panel.caption || panel.description || 'New panel')}</h2></div><div class="inline-actions">${panel.image_url ? `<a class="secondary-button" href="/api/panels/${escapeHtml(panel.id)}/image" download>Download image</a>` : ''}<button type="button" class="secondary-button" data-action="regenerate-panel" data-id="${escapeHtml(panel.id)}" ${busy ? 'disabled' : ''}>${busy ? 'Drawing…' : panel.image_url ? 'Regenerate panel' : 'Illustrate panel'}</button></div></div><div class="panel-breakdown"><div><span>Setting</span><strong>${escapeHtml(panel.setting || 'Not set')}</strong></div><div><span>Action</span><strong>${escapeHtml(panel.action || 'Not set')}</strong></div><div><span>Camera</span><strong>${escapeHtml(panel.camera || 'Not set')}</strong></div><div><span>Cast</span><strong>${escapeHtml((panel.character_refs || []).map((id) => cast.find((character) => character.id === id)?.name).filter(Boolean).join(', ') || 'No saved cast references')}</strong></div></div><div class="form-grid"><label class="field"><span>Setting</span><textarea name="setting" maxlength="2000" placeholder="Where this panel happens">${escapeHtml(panel.setting || '')}</textarea></label><label class="field"><span>Action</span><textarea name="action" maxlength="2000" placeholder="What happens in this beat">${escapeHtml(panel.action || '')}</textarea></label><label class="field full"><span>Visual prompt · used by the local renderer</span><textarea name="visual_prompt" placeholder="Describe the shot the generator should draw">${escapeHtml(panel.visual_prompt || '')}</textarea></label><label class="field"><span>Illustration notes</span><textarea name="description">${escapeHtml(panel.description || '')}</textarea></label><label class="field"><span>Dialogue overlay</span><textarea name="dialogue">${escapeHtml(panel.dialogue || '')}</textarea></label><label class="field"><span>Narration caption overlay</span><textarea name="caption">${escapeHtml(panel.caption || '')}</textarea></label><label class="field"><span>Art style</span><input name="art_style" value="${escapeHtml(panel.art_style || state.world.art_style)}"></label><label class="field"><span>Mood</span><input name="mood" value="${escapeHtml(panel.mood || '')}"></label><label class="field"><span>Lighting</span><input name="lighting" value="${escapeHtml(panel.lighting || '')}"></label><label class="field"><span>Camera perspective</span><input name="camera" value="${escapeHtml(panel.camera || '')}"></label><label class="field"><span>Frame shape</span><select name="aspect_ratio">${['16:9', '4:3', '1:1', 'Webtoon'].map((value) => `<option value="${value}" ${(panel.aspect_ratio || '16:9') === value ? 'selected' : ''}>${value === 'Webtoon' ? 'Vertical Webtoon' : value}</option>`).join('')}</select></label><label class="field"><span>Narration box</span><select name="caption_position"><option value="bottom" ${panel.caption_position !== 'top' ? 'selected' : ''}>Bottom banner</option><option value="top" ${panel.caption_position === 'top' ? 'selected' : ''}>Top banner</option></select></label><label class="field"><span>Speech bubble</span><select name="bubble_position">${['right', 'left', 'center'].map((value) => `<option value="${value}" ${(panel.bubble_position || 'right') === value ? 'selected' : ''}>${value[0].toUpperCase() + value.slice(1)}</option>`).join('')}</select></label><label class="field"><span>Cast references</span><select name="character_refs" multiple size="${Math.max(3, Math.min(6, cast.length))}">${cast.map((character) => `<option value="${escapeHtml(character.id)}" ${(panel.character_refs || []).includes(character.id) ? 'selected' : ''}>${escapeHtml(character.name)} · ${escapeHtml(character.role || 'Character')}</option>`).join('')}</select><small>Saved looks from these characters guide the local illustration.</small></label><label class="field"><span>Attach panel image</span><input name="image" type="file" accept="image/png,image/jpeg,image/webp"></label></div><p class="panel-form-error form-error hidden" id="panel-form-error"></p><div class="form-actions"><button type="button" class="secondary-button" data-action="move-panel" data-id="${escapeHtml(panel.id)}" data-direction="-1">Move left</button><button type="button" class="secondary-button" data-action="move-panel" data-id="${escapeHtml(panel.id)}" data-direction="1">Move right</button><button type="button" class="danger-button" data-action="delete-panel" data-id="${escapeHtml(panel.id)}">Delete panel</button><button class="primary-button" type="submit" ${busy ? 'disabled' : ''}>Save panel</button></div><p class="visual-note">Illustrations are deterministic local drafts generated from saved notes and character looks. No external image service is configured.</p></form>`
}

async function generatePanels() {
  const scene = currentScene()
  if (!scene) return notify('Add a scene before generating panels.', 'error')
  if (state.panelBusy.generate) return
  const input = document.getElementById('panel-count')
  const count = Number(input?.value || state.panelDraftCount || 4)
  if (!Number.isInteger(count) || count < 1 || count > 12) return notify('Choose a number between 1 and 12.', 'error')
  state.panelDraftCount = count
  const started = Date.now()
  state.panelBusy.generate = true
  state.panelsError = ''
  state.panelsLoading = true
  render()
  try {
    const panels = await api(`/api/scenes/${scene.id}/panels/generate`, { method: 'POST', body: JSON.stringify({ count, layout: state.panels[0]?.layout || 'Grid' }) })
    state.panels = panels
    state.panelId = panels[0]?.id || null
    state.panelsError = ''
    notify(`${panels.length} local illustrations saved for this scene.`)
    await track('comic', 'generate_panels', { world_id: state.world.id, scene_id: scene.id, count }, Date.now() - started)
  } catch (error) {
    state.panelsError = error.message
    notify(error.message, 'error')
  } finally {
    delete state.panelBusy.generate
    state.panelsLoading = false
    render()
  }
}

async function regeneratePanel(panelId) {
  const panel = state.panels.find((item) => item.id === panelId)
  if (!panel || state.panelBusy[panelId]) return
  const started = Date.now()
  state.panelBusy[panelId] = true
  state.panelsError = ''
  render()
  try {
    await api(`/api/panels/${panelId}/regenerate`, { method: 'POST', body: '{}' })
    delete state.panelBusy[panelId]
    await loadPanels(panel.scene_id)
    notify('This panel was redrawn; the others were untouched.')
    await track('comic', 'regenerate_panel', { world_id: state.world.id, panel_id: panelId }, Date.now() - started)
  } catch (error) {
    delete state.panelBusy[panelId]
    state.panelsError = error.message
    render()
    notify(error.message, 'error')
  }
}

async function renderInsights() {
  if (!state.world) { screen.innerHTML = requireWorldScreen('Explore your story'); return }
  screen.innerHTML = `<div class="empty-state"><span class="empty-icon">I</span><h3>Gathering your story details…</h3><p>Insights are derived from the words, scenes, and cast saved in this world.</p></div>`
  try {
    state.insightData = await api(`/api/worlds/${state.world.id}/insights`)
    const insights = state.insightData.insights
    screen.innerHTML = `<div class="section-head"><div><span class="section-kicker">THE PRISM & FOLIO · ${escapeHtml(state.world.title.toUpperCase())}</span><h1>See what your story is becoming.</h1><p>These local observations are based on saved content, not an AI score.</p></div></div><div class="insights-layout"><section class="insight-list"><div class="section-kicker">A FEW THINGS WE CAN COUNT</div>${insights.map((item) => `<details class="insight-card" open><summary>${escapeHtml(item.title)}</summary><p>${escapeHtml(item.summary)}</p><p class="insight-tip">${escapeHtml(item.tip)} ${item.scene_id ? `<button class="text-button" data-action="jump-scene" data-id="${item.scene_id}">Open scene ></button>` : ''}</p></details>`).join('')}<div class="study-stats">${Object.entries(state.insightData.summary).map(([label,value]) => `<div class="stat-card"><strong>${Number(value).toLocaleString()}</strong><small>${escapeHtml(label.replace('_',' '))}</small></div>`).join('')}</div></section><aside class="panel export-card"><div class="folio-preview"><span>TALECHEMY FOLIO</span><h2>${escapeHtml(state.world.title)}</h2><small>${escapeHtml(state.world.genre)}${state.settings.author_name ? ` · ${escapeHtml(state.settings.author_name)}` : ''}</small></div><div class="section-kicker">READY WHEN YOU ARE</div><h2>${escapeHtml(state.world.title)}</h2><p>Export what is saved in this workspace. Your original remains unchanged.</p><label class="field"><span>Page size</span><select id="export-page-size"><option ${state.settings.page_size === 'A4' ? 'selected' : ''}>A4</option><option ${state.settings.page_size === 'Letter' ? 'selected' : ''}>Letter</option></select></label><label class="field"><span>Author name</span><input id="export-author" value="${escapeHtml(state.settings.author_name || '')}" placeholder="Optional"></label><label class="settings-row"><span>Include cover page<small>Uses world title, genre, and author name.</small></span><input class="toggle" id="export-cover-page" type="checkbox" ${state.settings.cover_page !== false ? 'checked' : ''}></label><label class="settings-row"><span>Include character notes<small>Secrets are excluded from this optional section.</small></span><input class="toggle" id="export-characters" type="checkbox" ${state.settings.include_characters === true ? 'checked' : ''}></label><div class="export-options"><a href="/api/worlds/${state.world.id}/export/story?format=markdown">Download story · Markdown</a><a href="/api/worlds/${state.world.id}/export/story?format=txt">Download story · Plain text</a><a href="/api/worlds/${state.world.id}/export/story?format=pdf">Download story · PDF</a><a href="/api/worlds/${state.world.id}/export/comic.pdf">Download comic · PDF</a></div></aside></div>`
  } catch (error) { screen.innerHTML = `<div class="empty-state"><h3>Insights could not load</h3><p>${escapeHtml(error.message)}</p><button class="secondary-button" data-action="reload">Try again</button></div>` }
}

async function renderSettings() {
  screen.innerHTML = `<div class="section-head"><div><span class="section-kicker">YOUR WORKSPACE</span><h1>Preferences & study notes.</h1><p>Keep a few choices close; they’re saved with this workspace.</p></div></div><div class="settings-layout"><section class="panel settings-card"><h2>Writing preferences</h2><label class="settings-row"><span>Theme<small>Choose a quiet light or dark palette.</small></span><select id="setting-theme" class="select-input"><option value="light" ${state.theme === 'light' ? 'selected' : ''}>Light · Cream</option><option value="dark" ${state.theme === 'dark' ? 'selected' : ''}>Dark · Midnight</option></select></label><label class="settings-row"><span>Autosave<small>Save scene text after a short pause.</small></span><input class="toggle" id="setting-autosave" type="checkbox" ${state.settings.autosave !== false ? 'checked' : ''}></label><label class="settings-row"><span>Notifications<small>Show save and workspace activity.</small></span><input class="toggle" id="setting-notifications" type="checkbox" ${state.settings.notifications !== false ? 'checked' : ''}></label><label class="settings-row"><span>PDF cover page<small>Include story title and author in exports.</small></span><input class="toggle" id="setting-cover-page" type="checkbox" ${state.settings.cover_page !== false ? 'checked' : ''}></label><label class="settings-row"><span>Character notes in PDFs<small>Include non-sensitive dossier details by default.</small></span><input class="toggle" id="setting-include-characters" type="checkbox" ${state.settings.include_characters === true ? 'checked' : ''}></label><label class="settings-row"><span>Default genre<small>Suggested when a new world starts.</small></span><select id="setting-genre" class="select-input">${['Fantasy','Magical realism','Mystery','Romance','Science fiction','Historical fiction'].map((genre) => `<option ${state.settings.default_genre === genre ? 'selected' : ''}>${genre}</option>`).join('')}</select></label><label class="settings-row"><span>Writing style<small>Optional default for new worlds.</small></span><input id="setting-writing-style" class="search-input" value="${escapeHtml(state.settings.default_writing_style || '')}" placeholder="e.g. lyrical, spare"></label><label class="settings-row"><span>Art style<small>Used as a starting point for new panels.</small></span><input id="setting-art-style" class="search-input" value="${escapeHtml(state.settings.default_art_style || 'Watercolor storybook')}"></label><label class="settings-row"><span>Author name<small>Appears in export metadata.</small></span><input id="setting-author-name" class="search-input" value="${escapeHtml(state.settings.author_name || '')}"></label><button class="primary-button" data-action="save-settings">Save preferences</button></section><section class="panel settings-card"><h2>Human–AI study tracking</h2><p class="muted">Events and ratings are stored in this SQLite workspace. No manuscript content is included in study-event payloads by default.</p><a class="text-button" href="/api/study/export.csv">Download study data CSV</a><div id="study-metrics" class="study-stats"><div class="stat-card"><strong>—</strong><small>Loading events</small></div></div><form id="study-rating-form" class="modal-form"><label class="field"><span>Satisfaction · 1–5</span><select name="satisfaction" required>${ratingOptions()}</select></label><label class="field"><span>Creative control · 1–5</span><select name="creative_control" required>${ratingOptions()}</select></label><label class="field"><span>AI helpfulness · 1–5</span><select name="ai_helpfulness" required>${ratingOptions()}</select></label><label class="field"><span>Feedback</span><textarea name="feedback" maxlength="2000" placeholder="Optional notes for your study log"></textarea></label><button class="secondary-button" type="submit">Save study rating</button></form><button class="danger-button" data-action="delete-workspace">Delete this local workspace</button></section></div>`
  loadStudyMetrics()
}

function ratingOptions() { return [1,2,3,4,5].map((value) => `<option value="${value}">${value}</option>`).join('') }

async function loadStudyMetrics() {
  try {
    const data = await api('/api/study/metrics')
    const count = data.events.reduce((sum, item) => sum + item.count, 0)
    const duration = data.events.reduce((sum, item) => sum + item.duration_ms, 0)
    const metrics = document.getElementById('study-metrics')
    if (metrics) metrics.innerHTML = `<div class="stat-card"><strong>${count}</strong><small>Logged actions</small></div><div class="stat-card"><strong>${Math.round(duration/60000)}</strong><small>Tracked minutes</small></div><div class="stat-card"><strong>${data.ratings.count || 0}</strong><small>Ratings</small></div>`
  } catch (error) { notify(error.message, 'error') }
}

function renderInspiration() {
  const prompts = [
    'What if the moon kept a library of every dream people forgot?',
    'A lighthouse begins sending its keeper letters in her own handwriting.',
    'Every spring, the town wakes to find one street has moved.',
    'A cartographer discovers a place that only appears on maps drawn by children.',
  ]
  screen.innerHTML = `<div class="section-head"><div><span class="section-kicker">YOUR INSPIRATION SHELF</span><h1>Seeds for a story, when you want one.</h1><p>These are prompts, not AI suggestions. Keep, edit, or leave any of them.</p></div><button class="primary-button" data-action="create-world">+ New world</button></div><div class="world-grid">${prompts.map((prompt,index) => `<article class="panel lower-card"><div class="section-kicker">SPARK 0${index+1}</div><h3>${escapeHtml(prompt)}</h3><p>Take the part that catches. Change the rest.</p><button class="text-button" data-action="use-prompt" data-prompt="${escapeHtml(prompt)}">Start with this ></button></article>`).join('')}</div>`
}

function setWorkspaceInert(inert) {
  document.querySelector('.sidebar').inert = inert
  document.querySelector('.main-column').inert = inert
}

function toggleProfileMenu(open) {
  const popover = document.getElementById('profile-popover')
  const button = document.getElementById('profile-menu')
  if (!popover || !button) return
  popover.hidden = !open
  button.setAttribute('aria-expanded', String(open))
}

function avatarMarkup(size = '') {
  const url = state.user?.avatar_url
  const initial = escapeHtml(authorName().charAt(0).toUpperCase() || 'A')
  return url ? `<img src="${escapeHtml(url)}" alt="">` : initial
}

function openProfileModal() {
  const user = state.user
  if (!user) {
    notify('Sign in again to edit your author profile.', 'error')
    return window.location.assign('/login')
  }
  setWorkspaceInert(true)
  modalRoot.innerHTML = `<div class="modal-backdrop" data-close-backdrop><section class="modal-card profile-modal" role="dialog" aria-modal="true" aria-labelledby="profile-title"><div class="modal-head"><h2 id="profile-title">Your author profile</h2><button class="icon-button" data-action="close-modal" aria-label="Close dialog">x</button></div><p class="page-subtitle">Your name appears in greetings, exports, and this workspace. Only you can see these details.</p><div class="profile-avatar-row"><span class="profile-avatar-large" id="profile-avatar-preview">${avatarMarkup()}</span><div><label class="field"><span>Profile image · optional</span><input id="profile-avatar-input" type="file" accept="image/png,image/jpeg,image/webp"></label><small>PNG, JPEG, or WebP up to 2 MB.</small></div></div><form class="modal-form" id="profile-form" novalidate><label class="field"><span>Author / display name</span><input id="profile-display-name" value="${escapeHtml(user.display_name || '')}" required maxlength="80" autofocus></label><label class="field"><span>Email or handle</span><input id="profile-email" value="${escapeHtml(user.email || '')}" required maxlength="160"></label><label class="field"><span>Author role</span><input id="profile-role" value="${escapeHtml(user.author_role || '')}" maxlength="80" placeholder="Storyteller & Comic Creator"></label><label class="field"><span>Short bio</span><textarea id="profile-bio" rows="3" maxlength="500" placeholder="A line about the stories you tell">${escapeHtml(user.bio || '')}</textarea></label><label class="field"><span>Default theme</span><select id="profile-theme"><option value="light" ${user.default_theme === 'dark' ? '' : 'selected'}>Light · Cream</option><option value="dark" ${user.default_theme === 'dark' ? 'selected' : ''}>Dark · Midnight</option></select></label><div class="form-grid"><label class="field"><span>New password · optional</span><input id="profile-new-password" type="password" autocomplete="new-password" minlength="6" maxlength="200" placeholder="At least 6 characters"></label><label class="field"><span>Current password</span><input id="profile-current-password" type="password" autocomplete="current-password" maxlength="200" placeholder="Required to change password"></label></div><div class="modal-footer"><button class="secondary-button" type="button" data-action="close-modal">Cancel</button><button class="primary-button" type="submit" data-action="save-profile">Save profile</button></div></form></section></div>`
  modalRoot.querySelector('#profile-avatar-input')?.addEventListener('change', (event) => uploadProfileAvatar(event.currentTarget))
  modalRoot.querySelector('#profile-form')?.addEventListener('submit', (event) => {
    event.preventDefault()
    saveProfile()
  })
  modalRoot.querySelector('#profile-display-name')?.focus()
}

async function uploadProfileAvatar(input) {
  const file = input.files?.[0]
  if (!file) return
  if (file.size > 2 * 1024 * 1024) {
    notify('Avatar images must be smaller than 2 MB.', 'error')
    input.value = ''
    return
  }
  const reader = new FileReader()
  reader.onload = async () => {
    try {
      const data = await api('/api/auth/avatar', { method: 'POST', body: JSON.stringify({ image: String(reader.result) }) })
      state.user = data.user
      updateProfileChrome()
      const preview = document.getElementById('profile-avatar-preview')
      if (preview) preview.innerHTML = avatarMarkup()
      notify('Profile image updated.')
    } catch (error) { notify(error.message, 'error') }
  }
  reader.onerror = () => notify('That image could not be read.', 'error')
  reader.readAsDataURL(file)
}

async function saveProfile() {
  const displayName = document.getElementById('profile-display-name')?.value.trim() || ''
  const email = document.getElementById('profile-email')?.value.trim() || ''
  const newPassword = document.getElementById('profile-new-password')?.value || ''
  const currentPassword = document.getElementById('profile-current-password')?.value || ''
  if (displayName.length < 2) return notify('Enter an author name with at least 2 characters.', 'error')
  if (!email) return notify('Enter an email or handle.', 'error')
  if (newPassword && newPassword.length < 6) return notify('Use a new password with at least 6 characters.', 'error')
  if (newPassword && !currentPassword) return notify('Enter your current password to change it.', 'error')
  const payload = {
    display_name: displayName,
    email,
    author_role: document.getElementById('profile-role')?.value.trim() || 'Author',
    bio: document.getElementById('profile-bio')?.value.trim() || '',
    default_theme: document.getElementById('profile-theme')?.value || 'light',
  }
  if (newPassword) {
    payload.new_password = newPassword
    payload.current_password = currentPassword
  }
  try {
    const data = await api('/api/auth/profile', { method: 'PATCH', body: JSON.stringify(payload) })
    state.user = data.user
    state.settings = data.settings || data.project?.settings || {}
    state.theme = state.settings.theme || data.user.default_theme || 'light'
    applyTheme()
    updateProfileChrome()
    modalRoot.innerHTML = ''
    setWorkspaceInert(false)
    render()
    notify('Author profile saved.')
  } catch (error) { notify(error.message, 'error') }
}

async function signOut() {
  try { await api('/api/auth/logout', { method: 'POST', body: '{}' }) }
  catch (error) { console.warn('Sign-out request failed', error.message) }
  window.location.assign('/login')
}

function openWorldCreate(prefill = {}, existing = null) {
  if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl)
  coverPreviewUrl = null
  setWorkspaceInert(true)
  modalRoot.innerHTML = `<div class="modal-backdrop" data-close-backdrop><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="create-world-title"><div class="modal-head"><h2 id="create-world-title">${existing ? 'Edit world details' : 'Create a new world'}</h2><button class="icon-button" data-action="close-modal" aria-label="Close dialog">x</button></div><p class="page-subtitle">Title, seeds, and writing context stay editable after creation.</p><form class="modal-form" id="world-form" data-id="${existing?.id || ''}"><label class="field"><span>World title</span><input name="title" required maxlength="120" autofocus value="${escapeHtml(existing?.title || '')}" placeholder="e.g. The City Beneath the Sea"></label><div class="form-grid"><label class="field"><span>Genre</span><select name="genre">${['Fantasy','Magical realism','Mystery','Romance','Science fiction','Historical fiction','Other'].map((genre) => `<option ${ (existing?.genre || state.settings.default_genre) === genre ? 'selected' : ''}>${genre}</option>`).join('')}</select></label><label class="field"><span>Writing style</span><input name="writing_style" value="${escapeHtml(existing?.writing_style || state.settings.default_writing_style || '')}" placeholder="Optional"></label><label class="field"><span>Visual art style</span><input name="art_style" value="${escapeHtml(existing?.art_style || state.settings.default_art_style || 'Watercolor storybook')}"></label><div class="field"><span>Cover image</span><input name="cover" type="file" accept="image/png,image/jpeg,image/webp"><div id="cover-preview" class="cover-preview">${existing?.cover_url ? `<img src="${existing.cover_url}" alt="Current world cover preview">` : 'No cover selected'}</div></div><label class="field full"><span>Description</span><textarea name="description" maxlength="4000" placeholder="A few words about this world">${escapeHtml(existing?.description || '')}</textarea></label><label class="field full"><span>First spark · used as story context</span><textarea name="first_spark" maxlength="2000" placeholder="A question, image, or moment that started it…">${escapeHtml(existing?.first_spark || prefill.first_spark || '')}</textarea></label><label class="field"><span>Story seed</span><textarea name="story_seed" maxlength="2000" placeholder="Optional plot seed">${escapeHtml(existing?.story_seed || '')}</textarea></label><label class="field"><span>Character seed</span><textarea name="character_seed" maxlength="2000" placeholder="Optional cast seed">${escapeHtml(existing?.character_seed || '')}</textarea></label></div><div class="modal-footer"><button class="secondary-button" type="button" data-action="close-modal">Cancel</button><button class="primary-button" type="submit">${existing ? 'Save details' : 'Create world'}</button></div><p class="form-error hidden" id="world-form-error" role="alert"></p></form></section></div>`
  modalRoot.querySelector('[name=title]')?.focus()
}

function openCharacterDrawer(character = null) {
  if (!state.world) return
  const isNew = !character
  setWorkspaceInert(true)
  drawerRoot.innerHTML = `<div class="drawer-backdrop" data-close-drawer><aside class="drawer-card" role="dialog" aria-modal="true" aria-labelledby="character-drawer-title"><div class="modal-head"><h2 id="character-drawer-title">${isNew ? 'Quick-create a character' : 'Edit character'}</h2><button class="icon-button" data-action="close-drawer" aria-label="Close drawer">x</button></div><p class="page-subtitle">Keep this small. You can fill in the rest later, without leaving the story.</p><form class="modal-form" id="quick-character-form" data-id="${character?.id || ''}"><label class="field"><span>Name</span><input name="name" required maxlength="100" value="${escapeHtml(character?.name || '')}" placeholder="What do they go by?"></label><label class="field"><span>Role</span><select name="role"><option>Supporting character</option><option>Protagonist</option><option>Antagonist</option><option>Mentor</option><option>Other</option></select></label><label class="field"><span>Age · optional</span><input type="number" min="0" max="130" name="age" value="${escapeHtml(character?.age ?? '')}"></label><label class="field"><span>Appearance</span><textarea name="appearance" maxlength="4000" placeholder="A first impression…">${escapeHtml(character?.appearance || '')}</textarea></label><details class="quick-look"><summary>Visual look · optional</summary><div class="form-grid"><label class="field"><span>Hairstyle</span><select name="visual_hairstyle"><option>Loose waves</option><option>Soft braid</option><option>Tucked bob</option></select></label><label class="field"><span>Hair length</span><select name="visual_hair_length"><option>Shoulder length</option><option>Short</option><option>Long</option></select></label><label class="field"><span>Hair color</span><select name="visual_hair_color"><option>Espresso</option><option>Chestnut</option><option>Copper</option><option>Silver ash</option></select></label><label class="field"><span>Eye shape</span><select name="visual_eye_shape"><option>Almond</option><option>Round</option><option>Hooded</option></select></label><label class="field"><span>Eye color</span><select name="visual_eye_color"><option>Moss green</option><option>Hazel</option><option>Storm blue</option><option>Warm brown</option></select></label><label class="field"><span>Skin tone</span><select name="visual_skin_tone"><option>Warm umber</option><option>Golden tan</option><option>Olive</option><option>Rose beige</option></select></label><label class="field"><span>Expression</span><select name="visual_expression"><option>Thoughtful</option><option>Curious</option><option>Resolute</option></select></label><label class="field"><span>Signature outfit</span><select name="visual_outfit"><option>Field coat</option><option>Travel cloak</option><option>Market dress</option></select></label><label class="field full"><span>Accessories</span><input name="visual_accessories" placeholder="Brass compass, star pin"></label></div></details><label class="field"><span>Portrait reference · optional</span><input type="file" name="portrait" accept="image/png,image/jpeg,image/webp"></label><div class="modal-footer"><button type="button" class="secondary-button" data-action="close-drawer">Maybe later</button><button class="primary-button" type="submit">${isNew ? 'Add to the cast' : 'Save character'}</button></div><p class="form-error hidden" id="character-form-error" role="alert"></p></form></aside></div>`
  drawerRoot.querySelector('[name=name]')?.focus()
}

function openRelationshipModal(relation = null, prefill = {}) {
  if (!state.world) return
  const characters = state.world.characters
  if (characters.length < 2) { notify('Add at least two characters before creating a relationship.', 'error'); return }
  const fromId = relation?.from_character_id || prefill.from_character_id || characters[0].id
  const toId = relation?.to_character_id || prefill.to_character_id || characters.find((character) => character.id !== fromId)?.id || characters[1].id
  setWorkspaceInert(true)
  modalRoot.innerHTML = `<div class="modal-backdrop"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="relationship-title"><div class="modal-head"><h2 id="relationship-title">${relation ? 'Edit this bond' : 'Add a relationship'}</h2><button class="icon-button" data-action="close-modal" aria-label="Close dialog">x</button></div><p class="page-subtitle">This bond is saved only in this world. Connecting the same two characters twice is prevented.</p><form class="modal-form" id="relationship-form" data-id="${escapeHtml(relation?.id || '')}"><input type="hidden" name="from_character_id" value="${escapeHtml(fromId)}"><input type="hidden" name="to_character_id" value="${escapeHtml(toId)}"><p class="relationship-modal-pair"><strong>${escapeHtml(characters.find((character) => character.id === fromId)?.name || 'First character')}</strong><span>→</span><strong>${escapeHtml(characters.find((character) => character.id === toId)?.name || 'Second character')}</strong></p><label class="field"><span>Relationship type</span><select name="relationship_type">${['Friend', 'Rival', 'Family', 'Mentor', 'Enemy', 'Alliance', 'Reluctant allies'].map((item) => `<option ${relation?.relationship_type === item ? 'selected' : ''}>${item}</option>`).join('')}</select></label><div class="form-grid"><label class="field"><span>Direction</span><select name="direction">${['forward', 'backward', 'bidirectional'].map((item) => `<option value="${item}" ${(relation?.direction || 'forward') === item ? 'selected' : ''}>${item}</option>`).join('')}</select></label><label class="field"><span>Strength</span><select name="strength">${[1, 2, 3, 4, 5].map((item) => `<option value="${item}" ${Number(relation?.strength || 3) === item ? 'selected' : ''}>${item}</option>`).join('')}</select></label></div><label class="field"><span>Line color · optional hex</span><input name="color" value="${escapeHtml(relation?.color || '')}" placeholder="#8A7AD6" maxlength="20"></label><label class="field"><span>Notes</span><textarea name="notes" maxlength="2000">${escapeHtml(relation?.notes || '')}</textarea></label><label class="field"><span>Progression · one saved update per line</span><textarea name="progression" maxlength="4000">${escapeHtml((relation?.progression || []).join('\n'))}</textarea></label><div class="modal-footer"><button class="secondary-button" type="button" data-action="close-modal">Cancel</button><button class="primary-button" type="submit">Save relationship</button></div></form></section></div>`
}

function openPortraitDrawer(characterId) {
  const character = state.world?.characters.find((item) => item.id === characterId)
  if (!character) return
  setWorkspaceInert(true)
  drawerRoot.innerHTML = `<div class="drawer-backdrop"><aside class="drawer-card portrait-drawer" role="dialog" aria-modal="true" aria-labelledby="portrait-drawer-title"><div class="modal-head"><h2 id="portrait-drawer-title">Draw ${escapeHtml(character.name)}’s portrait</h2><button class="icon-button" data-action="close-drawer" aria-label="Close drawing canvas">x</button></div>${sketchMarkup(character, true)}<div class="form-actions"><button type="button" class="small-action" data-action="close-drawer">Cancel</button></div></aside></div>`
  bindPortraitCanvas(characterId, drawerRoot.querySelector('[data-sketch-root]'))
}

function bindPortraitCanvas(characterId, root = document) {
  const scope = root instanceof Element ? root : document
  const canvas = scope.querySelector('[data-portrait-canvas]')
  if (!(canvas instanceof HTMLCanvasElement)) return
  const context = canvas.getContext('2d')
  if (!context) return
  const colorInput = scope.querySelector('[data-canvas-color]')
  const sizeInput = scope.querySelector('[data-canvas-size]')
  const sizeOutput = scope.querySelector('[data-canvas-size-output]')
  const undoButtons = scope.querySelectorAll('[data-canvas-action="undo"]')
  const saveButtons = scope.querySelectorAll('[data-canvas-action="save"]')
  const history = []
  let mode = 'brush'
  let drawing = false
  const background = '#FDFCF0'
  context.fillStyle = background
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.lineCap = 'round'
  context.lineJoin = 'round'

  function setUndoState() {
    undoButtons.forEach((item) => { item.disabled = history.length === 0 })
  }
  function snapshot() {
    history.push(context.getImageData(0, 0, canvas.width, canvas.height))
    if (history.length > 25) history.shift()
    setUndoState()
  }
  function point(event) {
    const rect = canvas.getBoundingClientRect()
    return { x: (event.clientX - rect.left) * canvas.width / rect.width, y: (event.clientY - rect.top) * canvas.height / rect.height }
  }
  canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    canvas.setPointerCapture(event.pointerId)
    snapshot()
    drawing = true
    const start = point(event)
    context.beginPath()
    context.moveTo(start.x, start.y)
  })
  canvas.addEventListener('pointermove', (event) => {
    if (!drawing) return
    const position = point(event)
    context.strokeStyle = mode === 'eraser' ? background : colorInput?.value || '#685D7A'
    context.lineWidth = Number(sizeInput?.value || 14) * (mode === 'eraser' ? 2 : 1)
    context.lineTo(position.x, position.y)
    context.stroke()
  })
  const stop = () => { drawing = false }
  canvas.addEventListener('pointerup', stop)
  canvas.addEventListener('pointercancel', stop)
  sizeInput?.addEventListener('input', () => { if (sizeOutput) sizeOutput.textContent = sizeInput.value })
  scope.querySelectorAll('[data-canvas-swatch]').forEach((swatch) => swatch.addEventListener('click', () => {
    if (colorInput) colorInput.value = swatch.dataset.canvasSwatch
    scope.querySelectorAll('[data-canvas-swatch]').forEach((item) => item.classList.toggle('active', item === swatch))
  }))
  scope.querySelectorAll('[data-canvas-mode]').forEach((button) => button.addEventListener('click', () => {
    mode = button.dataset.canvasMode
    scope.querySelectorAll('[data-canvas-mode]').forEach((item) => item.classList.toggle('active', item === button))
  }))
  scope.querySelectorAll('[data-canvas-action]').forEach((button) => button.addEventListener('click', async () => {
    const action = button.dataset.canvasAction
    if (action === 'undo') {
      const previous = history.pop()
      if (previous) context.putImageData(previous, 0, 0)
      setUndoState()
    } else if (action === 'clear') {
      snapshot()
      context.fillStyle = background
      context.fillRect(0, 0, canvas.width, canvas.height)
    } else if (action === 'load-base') {
      snapshot()
      const form = scope.closest('form') || document.getElementById('character-form')
      const character = state.world?.characters.find((item) => item.id === characterId)
      paintBaseSilhouette(canvas, form ? visualFromForm(form) : character?.visual, form?.querySelector('[name=name]')?.value || character?.name || 'Character')
      notify('Base silhouette loaded. Paint over it with the brush tools.')
    } else if (action === 'load-portrait') {
      const character = state.world?.characters.find((item) => item.id === characterId)
      if (!character?.portrait_url) { notify('Generate or upload a portrait first, then load it onto the canvas.', 'error'); return }
      const image = new Image()
      image.onload = () => {
        snapshot()
        const scale = Math.max(canvas.width / image.width, canvas.height / image.height)
        const drawWidth = image.width * scale
        const drawHeight = image.height * scale
        context.drawImage(image, (canvas.width - drawWidth) / 2, (canvas.height - drawHeight) / 2, drawWidth, drawHeight)
        notify('Saved portrait loaded onto the canvas.')
      }
      image.onerror = () => notify('That portrait could not be loaded.', 'error')
      image.src = character.portrait_url
    } else if (action === 'save') {
      saveButtons.forEach((item) => { item.disabled = true; item.textContent = 'Saving…' })
      try {
        await api(`/api/characters/${characterId}/portrait/draw`, { method: 'POST', body: JSON.stringify({ image: canvas.toDataURL('image/png') }) })
        await refreshWorld(state.world.id)
        if (scope.closest('.drawer-card')) { drawerRoot.innerHTML = ''; setWorkspaceInert(false) }
        else render()
        notify('Drawing saved as a local PNG portrait.')
      } catch (error) {
        saveButtons.forEach((item) => { item.disabled = false; item.textContent = 'Save drawing as portrait' })
        notify(error.message, 'error')
      }
    }
  }))
  setUndoState()
}

function openVersionDrawer() {
  const scene = currentScene()
  if (!scene) return
  setWorkspaceInert(true)
  drawerRoot.innerHTML = `<div class="drawer-backdrop"><aside class="drawer-card" role="dialog" aria-modal="true" aria-labelledby="versions-title"><div class="modal-head"><h2 id="versions-title">Scene history</h2><button class="icon-button" data-action="close-drawer" aria-label="Close history">x</button></div><p class="page-subtitle">Restoring a version saves the current text as a new version first.</p><div id="version-list" class="activity-list">Loading snapshots…</div></aside></div>`
  api(`/api/scenes/${scene.id}/versions`).then((versions) => {
    const target = document.getElementById('version-list')
    if (!target) return
    target.innerHTML = versions.length ? versions.map((version) => `<div class="activity-item"><span><strong>${escapeHtml(version.title)}</strong><small>${escapeHtml(prettyDate(version.created_at))} · ${version.character_count} characters</small></span><button class="small-action" data-action="restore-version" data-scene="${scene.id}" data-id="${version.id}">Restore</button></div>`).join('') : '<p class="muted">No earlier saved versions. They appear after a scene changes.</p>'
  }).catch((error) => { const target = document.getElementById('version-list'); if (target) target.textContent = error.message })
}

function openNotifications() {
  const recent = [...state.worlds].sort((a,b) => b.updated_at.localeCompare(a.updated_at)).slice(0,5)
  setWorkspaceInert(true)
  drawerRoot.innerHTML = `<div class="drawer-backdrop" data-close-drawer><aside class="drawer-card" role="dialog" aria-modal="true" aria-labelledby="activity-title"><div class="modal-head"><h2 id="activity-title">Recent activity</h2><button class="icon-button" data-action="close-drawer" aria-label="Close activity">x</button></div><p class="page-subtitle">A list of saved workspace updates—no sample notifications.</p><div class="activity-list">${recent.length ? recent.map((world) => `<div class="activity-item"><span class="empty-icon">T</span><strong>${escapeHtml(world.title)}</strong><small>Saved ${escapeHtml(prettyDate(world.updated_at))}</small></div>`).join('') : '<div class="empty-state"><h3>No saved activity yet</h3><p>Updates will appear here after you create or edit a world.</p></div>'}</div></aside></div>`
}

function openHelp() {
  setWorkspaceInert(true)
  modalRoot.innerHTML = `<div class="modal-backdrop"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="help-title"><div class="modal-head"><h2 id="help-title">A gentle guide to Talechemy</h2><button class="icon-button" data-action="close-modal" aria-label="Close help">x</button></div><p class="page-subtitle">Your writing is the source of truth. Edits are saved in this browser workspace’s SQLite database.</p><div class="activity-list"><div class="activity-item"><strong>My worlds</strong><small>Create, rename, duplicate, archive, or remove a story.</small></div><div class="activity-item"><strong>Manuscript</strong><small>Write in scenes; autosave keeps version history separate.</small></div><div class="activity-item"><strong>The Muse</strong><small>Ideas come from a deterministic local mock grounded in your saved world. Original text is never replaced until you accept a suggestion.</small></div><div class="activity-item"><strong>Images</strong><small>Portraits and panels are real local PNG drafts saved on this device. Uploads are limited to PNG, JPEG, or WebP and 5 MB per image.</small></div><div class="activity-item"><strong>Privacy</strong><small>Each browser workspace has a signed project session and all database queries are scoped to its project ID.</small></div></div><div class="modal-footer"><button class="primary-button" data-action="close-modal">Got it</button></div></section></div>`
}

async function navigate(view) {
  if (!navigationNames[view]) return
  if (['characters','manuscript','muse','comic','insights','world'].includes(view) && !state.world) {
    state.view = 'home'
    render()
    notify('Create a world first to open this studio.', 'error')
    return
  }
  if (state.view === 'manuscript' && view !== state.view && !(await protectUnsavedDraft())) return
  if (state.view !== view && state.viewStartedAt) track(state.view, 'duration', { next_view: view }, Date.now() - state.viewStartedAt)
  state.viewStartedAt = Date.now()
  state.view = view
  document.getElementById('sidebar').classList.remove('open')
  document.getElementById('mobile-menu').setAttribute('aria-expanded','false')
  if (view === 'comic' && currentScene()) await loadPanels(currentScene().id)
  render()
}

async function refreshWorld(worldId = state.world?.id) {
  const data = await api('/api/bootstrap')
  state.project = data.project
  state.settings = data.project.settings || {}
  state.worlds = data.worlds || []
  state.world = state.worlds.find((world) => world.id === worldId) ? await api(`/api/worlds/${worldId}`) : state.worlds[0] ? await api(`/api/worlds/${state.worlds[0].id}`) : null
  if (state.world && !state.world.chapters.flatMap((chapter) => chapter.scenes).some((scene) => scene.id === state.sceneId)) state.sceneId = state.world.last_scene_id || state.world.chapters[0]?.scenes[0]?.id || null
  state.characterId = state.world?.characters.find((character) => character.id === state.characterId)?.id || state.world?.characters[0]?.id || null
  document.getElementById('world-count').textContent = String(state.worlds.length)
  render()
}

async function selectWorld(worldId, view = 'world') {
  if (state.saveTimer) await saveScene()
  state.world = await api(`/api/worlds/${worldId}`)
  state.sceneId = state.world.last_scene_id || state.world.chapters[0]?.scenes[0]?.id || null
  state.characterId = state.world.characters[0]?.id || null
  state.view = view
  render()
}

async function saveScene() {
  const scene = currentScene()
  if (!scene) return
  if (state.saveTimer) { clearTimeout(state.saveTimer); state.saveTimer = null }
  if (state.saveRequest) return state.saveRequest
  const title = document.getElementById('scene-title')?.value ?? scene.title
  const content = document.getElementById('scene-content')?.value ?? scene.content
  const notes = document.getElementById('scene-notes')?.value ?? scene.notes
  setSaveState('saving','Saving…')
  const status = document.getElementById('editor-status')
  if (status) status.textContent = 'Saving…'
  const sceneId = scene.id
  const worldId = state.world.id
  state.saveRequest = api(`/api/scenes/${sceneId}`, { method: 'PATCH', body: JSON.stringify({ title, content, notes }) })
    .then(async () => {
      track('manuscript', 'save', { scene_id: sceneId })
      const latestTitle = document.getElementById('scene-title')?.value ?? title
      const latestContent = document.getElementById('scene-content')?.value ?? content
      const latestNotes = document.getElementById('scene-notes')?.value ?? notes
      if (latestTitle !== title || latestContent !== content || latestNotes !== notes) {
        setSaveState('unsaved','Unsaved changes')
        const editorStatus = document.getElementById('editor-status')
        if (editorStatus) editorStatus.textContent = 'Unsaved changes'
        state.saveTimer = window.setTimeout(() => saveScene(), 750)
        return true
      }
      setSaveState('saved','Saved')
      const editorStatus = document.getElementById('editor-status')
      if (editorStatus) editorStatus.textContent = 'Saved just now'
      await refreshWorld(worldId)
      return true
    })
    .catch((error) => {
      setSaveState('failed','Save failed')
      const editorStatus = document.getElementById('editor-status')
      if (editorStatus) editorStatus.textContent = 'Save failed · your text remains here'
      notify(error.message, 'error')
      return false
    })
    .finally(() => { state.saveRequest = null })
  return state.saveRequest
}

async function protectUnsavedDraft() {
  const stateName = document.getElementById('save-state')?.dataset.state
  if (!['unsaved', 'saving', 'failed'].includes(stateName)) return true
  if (stateName === 'failed') return window.confirm('The last save failed. Leave this scene and discard the unsaved changes?')
  if (state.settings.autosave !== false) return await saveScene()
  if (window.confirm('This scene has unsaved changes. Save before continuing?')) return await saveScene()
  return window.confirm('Discard the unsaved changes and continue?')
}

function queueSceneSave() {
  setSaveState('unsaved','Unsaved changes')
  const status = document.getElementById('editor-status')
  if (status) status.textContent = 'Unsaved changes'
  const content = document.getElementById('scene-content')?.value || ''
  const count = document.getElementById('editor-count')
  if (count) count.textContent = `${countWords(content)} words · ${content.length} characters`
  if (state.settings.autosave === false) return
  clearTimeout(state.saveTimer)
  state.saveTimer = window.setTimeout(() => saveScene(), 750)
}

async function loadPanels(sceneId) {
  state.panelsLoading = true
  state.panelsError = ''
  if (state.view === 'comic') render()
  try {
    const panels = await api(`/api/scenes/${sceneId}/panels`)
    state.panels = panels
    if (!state.panels.some((panel) => panel.id === state.panelId)) state.panelId = state.panels[0]?.id || null
  } catch (error) {
    state.panels = []
    state.panelId = null
    state.panelsError = error.message
  } finally {
    state.panelsLoading = false
    if (state.view === 'comic') render()
  }
}

async function changeTheme(theme) {
  state.theme = theme
  applyTheme()
  state.settings.theme = theme
  try { await api('/api/settings', { method: 'PUT', body: JSON.stringify({ theme }) }) }
  catch (error) { notify(error.message, 'error') }
}

async function handleWorldForm(event) {
  event.preventDefault()
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  const submit = form.querySelector('[type=submit]')
  submit.disabled = true
  submit.textContent = form.dataset.id ? 'Saving…' : 'Creating…'
  const data = Object.fromEntries(new FormData(form).entries())
  try {
    let cover = null
    if (data.cover instanceof File && data.cover.size) cover = await uploadFile(data.cover)
    const payload = { title: data.title, genre: data.genre, writing_style: data.writing_style, art_style: data.art_style, description: data.description, first_spark: data.first_spark, story_seed: data.story_seed, character_seed: data.character_seed }
    if (cover) payload.cover_upload_id = cover.id
    const wasEditing = Boolean(form.dataset.id)
    const world = wasEditing
      ? await api(`/api/worlds/${form.dataset.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
      : await api('/api/worlds', { method: 'POST', body: JSON.stringify(payload) })
    modalRoot.innerHTML = ''
    setWorkspaceInert(false)
    if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl)
    coverPreviewUrl = null
    if (!wasEditing) {
      state.sceneId = world.chapters[0]?.scenes[0]?.id || null
      state.view = 'world'
    }
    await refreshWorld(world.id)
    notify(wasEditing ? 'World details saved.' : 'World saved. Its first chapter and scene are ready.')
    await track('worlds', wasEditing ? 'edit' : 'create', { world_id: world.id })
  } catch (error) {
    const target = document.getElementById('world-form-error')
    if (target) { target.textContent = error.message; target.classList.remove('hidden') }
    submit.disabled = false
    submit.textContent = form.dataset.id ? 'Save details' : 'Create world'
  }
}

async function handleCharacterForm(event) {
  event.preventDefault()
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  const submit = form.querySelector('[type=submit]')
  submit.disabled = true
  const data = Object.fromEntries(new FormData(form).entries())
  try {
    const portrait = data.portrait instanceof File && data.portrait.size ? await uploadFile(data.portrait) : null
    const visual = visualFromForm(form)
    const payload = { name: data.name, role: data.role, age: data.age ? Number(data.age) : null, appearance: data.appearance, visual }
    if (portrait) payload.portrait_upload_id = portrait.id
    const wasEditing = Boolean(form.dataset.id)
    const saved = wasEditing
      ? await api(`/api/characters/${form.dataset.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
      : await api('/api/worlds/' + state.world.id + '/characters', { method: 'POST', body: JSON.stringify(payload) })
    drawerRoot.innerHTML = ''
    setWorkspaceInert(false)
    state.characterId = saved.id
    await refreshWorld(state.world.id)
    notify(wasEditing ? `${saved.name} was updated.` : `${saved.name} was added to the cast.`)
    await track('characters', wasEditing ? 'edit' : 'create', { world_id: state.world.id, character_id: saved.id })
  } catch (error) {
    const target = document.getElementById('character-form-error')
    if (target) { target.textContent = error.message; target.classList.remove('hidden') }
    submit.disabled = false
    notify(error.message, 'error')
  }
}

async function handleCharacterEdit(event) {
  event.preventDefault()
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  const data = Object.fromEntries(new FormData(form).entries())
  const visual = visualFromForm(form)
  const payload = {
    visual, name: data.name, role: data.role, age: data.age ? Number(data.age) : null,
    appearance: data.appearance, personality: data.personality, background: data.background,
    motivation: data.motivation, strengths: data.strengths, weaknesses: data.weaknesses,
    goals: data.goals, secrets: data.secrets,
  }
  const hint = document.getElementById('character-save-hint')
  try {
    const image = data.portrait instanceof File && data.portrait.size ? await uploadFile(data.portrait) : null
    if (image) payload.portrait_upload_id = image.id
    setSaveState('saving', 'Saving…')
    const updated = await api(`/api/characters/${form.dataset.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
    setSaveState('saved', 'Saved')
    state.characterId = updated.id
    await refreshWorld(state.world.id)
    if (hint) hint.textContent = 'Saved just now.'
    notify('Character details and saved look were updated.')
  } catch (error) {
    setSaveState('failed', 'Save failed')
    if (hint) hint.textContent = `Save failed: ${error.message}`
    notify(error.message, 'error')
  }
}

async function handleRelationshipForm(event) {
  event.preventDefault()
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  const data = Object.fromEntries(new FormData(form).entries())
  const payload = {
    relationship_type: data.relationship_type, notes: data.notes,
    progression: String(data.progression || '').split('\n').map((item) => item.trim()).filter(Boolean),
    direction: data.direction || 'forward', strength: Number(data.strength || 3), color: data.color || '',
  }
  try {
    let saved
    if (form.dataset.id) saved = await api(`/api/relationships/${form.dataset.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
    else saved = await api(`/api/worlds/${state.world.id}/relationships`, { method: 'POST', body: JSON.stringify({ ...data, ...payload }) })
    modalRoot.innerHTML = ''
    setWorkspaceInert(false)
    await refreshWorld(state.world.id)
    state.graphSelected = { kind: 'relationship', id: saved.id }
    state.graphLinkMode = false
    state.graphLinkFrom = null
    notify('Relationship saved.')
  } catch (error) { notify(error.message, 'error') }
}

async function handlePanelForm(event) {
  event.preventDefault()
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  const data = Object.fromEntries(new FormData(form).entries())
  const errorTarget = document.getElementById('panel-form-error')
  try {
    const image = data.image instanceof File && data.image.size ? await uploadFile(data.image) : null
    const payload = {
      description: data.description, visual_prompt: data.visual_prompt, dialogue: data.dialogue, caption: data.caption,
      art_style: data.art_style, mood: data.mood, lighting: data.lighting, camera: data.camera,
      setting: data.setting, action: data.action,
      aspect_ratio: data.aspect_ratio, caption_position: data.caption_position, bubble_position: data.bubble_position,
    }
    payload.character_refs = Array.from(form.querySelector('[name=character_refs]')?.selectedOptions || []).map((option) => option.value)
    if (image) payload.image_upload_id = image.id
    await api(`/api/panels/${form.dataset.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
    state.panelsError = ''
    if (errorTarget) { errorTarget.textContent = ''; errorTarget.classList.add('hidden') }
    await loadPanels(currentScene().id)
    notify('Panel details saved.')
  } catch (error) {
    if (errorTarget) { errorTarget.textContent = error.message; errorTarget.classList.remove('hidden') }
    notify(error.message, 'error')
  }
}

async function handleSettingsSave() {
  const payload = {
    theme: document.getElementById('setting-theme').value,
    autosave: document.getElementById('setting-autosave').checked,
    notifications: document.getElementById('setting-notifications').checked,
    cover_page: document.getElementById('setting-cover-page').checked,
    include_characters: document.getElementById('setting-include-characters').checked,
    default_genre: document.getElementById('setting-genre').value,
    default_writing_style: document.getElementById('setting-writing-style').value,
    default_art_style: document.getElementById('setting-art-style').value,
    author_name: document.getElementById('setting-author-name').value,
  }
  try {
    state.settings = await api('/api/settings', { method:'PUT', body: JSON.stringify(payload) })
    state.theme = state.settings.theme || 'light'
    applyTheme()
    updateProfileChrome()
    notify('Preferences saved.')
  } catch (error) { notify(error.message, 'error') }
}

async function track(feature, action, payload = {}, duration_ms = 0) {
  try { await api('/api/study/events', { method:'POST', body: JSON.stringify({ feature, action, payload, duration_ms, world_id: state.world?.id }) }) }
  catch (error) { console.warn('Study event could not be recorded', error.message) }
}

async function actionClick(button) {
  const action = button.dataset.action
  const id = button.dataset.id
  const draftSafeActions = ['toggle-chapter','add-chapter','rename-chapter','delete-chapter','add-scene','move-chapter','move-scene','delete-scene','select-scene']
  if (state.view === 'manuscript' && draftSafeActions.includes(action) && !(await protectUnsavedDraft())) return
  if (action === 'create-world') return openWorldCreate()
  if (action === 'edit-world') return openWorldCreate({}, state.world)
  if (action === 'close-modal') { modalRoot.innerHTML = ''; setWorkspaceInert(false); return }
  if (action === 'close-drawer') { drawerRoot.innerHTML = ''; setWorkspaceInert(false); return }
  if (action === 'open-profile') return openProfileModal()
  if (action === 'save-profile') return saveProfile()
  if (action === 'sign-out' || action === 'switch-profile') return signOut()
  if (action === 'reload') return loadWorkspace()
  if (action === 'show-all' || action === 'clear-filters') { state.filter='All'; state.search=''; return render() }
  if (action === 'continue') { state.view='manuscript'; state.sceneId=state.world?.last_scene_id || state.sceneId; return render() }
  if (action === 'open-world') return selectWorld(id, 'world')
  if (action === 'world-menu') { button.closest('.world-card')?.classList.toggle('menu-open'); return }
  if (action === 'rename-world') {
    const world = state.worlds.find((item) => item.id === id)
    const title = window.prompt('Rename this world', world?.title || '')
    if (!title?.trim()) return
    try { await api(`/api/worlds/${id}`, { method:'PATCH', body:JSON.stringify({ title:title.trim() }) }); await refreshWorld(state.world?.id); notify('World renamed.') } catch (error) { notify(error.message,'error') }
    return
  }
  if (action === 'duplicate-world') {
    try { await api(`/api/worlds/${id}/duplicate`, { method:'POST', body:'{}' }); await refreshWorld(state.world?.id); notify('World duplicated, including its scenes and cast.') } catch (error) { notify(error.message,'error') }
    return
  }
  if (action === 'archive-world') {
    try { await api(`/api/worlds/${id}`, { method:'PATCH', body:JSON.stringify({ status:button.dataset.status }) }); await refreshWorld(state.world?.id); notify(button.dataset.status === 'Archived' ? 'World archived.' : button.dataset.status === 'Completed' ? 'World marked completed.' : 'World moved back to drafts.') } catch (error) { notify(error.message,'error') }
    return
  }
  if (action === 'delete-world') {
    const world = state.worlds.find((item) => item.id === id)
    if (!window.confirm(`Delete “${world?.title || 'this world'}” and its scenes, characters, and panels? This cannot be undone.`)) return
    try { await api(`/api/worlds/${id}`, { method:'DELETE' }); if (state.world?.id === id) state.world=null; await refreshWorld(); state.view='home'; render(); notify('World and its scoped content deleted.') } catch (error) { notify(error.message,'error') }
    return
  }
  if (action === 'use-prompt') return openWorldCreate({ first_spark: button.dataset.prompt || 'What if the moon kept a library of every dream people forgot?' })
  if (action === 'select-character') { state.characterId=id; return render() }
  if (action === 'character-tab') { state.relationshipView=button.dataset.viewMode; state.graphSelected=null; state.graphLinkMode=false; state.graphLinkFrom=null; return render() }
  if (action === 'graph-focus-character') { state.graphSelected={ kind:'character', id }; return render() }
  if (action === 'graph-select-relationship') { state.graphSelected={ kind:'relationship', id }; return render() }
  if (action === 'graph-link-mode') { state.graphLinkMode=!state.graphLinkMode; state.graphLinkFrom=null; return render() }
  if (action === 'graph-fit') return fitGraph()
  if (action === 'graph-reset-layout') return resetGraphLayout()
  if (action === 'reset-visual') {
    const form=document.getElementById('character-form')
    if (form) {
      Object.entries(DEFAULT_VISUAL).forEach(([key,value]) => {
        if (Array.isArray(value)) form.querySelectorAll('[name="visual_accessories"]').forEach((input) => { input.checked=value.includes(input.value) })
        else { const input=form.querySelector(`[name="visual_${key}"]`); if (input && Array.from(input.options || []).some((option) => option.value === value)) input.value=value }
      })
      refreshCharacterPreview()
      notify('Preview reset to the default look. Save to keep it.')
    }
    return
  }
  if (action === 'reload-visual') { notify('Unsaved look changes discarded; the saved look is back.'); return render() }
  if (action === 'toggle-reference-lock') {
    const character = state.world?.characters.find((item) => item.id === id)
    if (!character) return
    const locked = !character.reference_locked
    if (locked && !window.confirm(`Lock ${character.name}’s reference for this project? Their saved look and portrait will stay fixed until you unlock it.`)) return
    try {
      await api(`/api/characters/${id}`, { method: 'PATCH', body: JSON.stringify({ reference_locked: locked }) })
      await refreshWorld(state.world.id)
      notify(locked ? 'Reference locked for this project.' : 'Reference unlocked. You can edit the look again.')
    } catch (error) { notify(error.message, 'error') }
    return
  }
  if (action === 'generate-portrait') {
    const form = document.getElementById('character-form')
    const visual = form ? visualFromForm(form) : state.world?.characters.find((item) => item.id === id)?.visual || {}
    try {
      await api(`/api/characters/${id}/portrait/generate`, { method: 'POST', body: JSON.stringify({
        visual,
        mood: visual.mood || 'Quiet',
        lighting: visual.lighting || 'Soft daylight',
        art_style: visual.art_style || state.world?.art_style || 'Watercolor storybook',
        variant: Date.now() % 97,
      }) })
      await refreshWorld(state.world.id)
      notify('A local portrait draft was saved for this character.')
    } catch (error) { notify(error.message, 'error') }
    return
  }
  if (action === 'draw-portrait') return openPortraitDrawer(id)
  if (action === 'new-character' || action === 'quick-character') return openCharacterDrawer()
  if (action === 'edit-character') { const character=state.world.characters.find((item)=>item.id===id); return openCharacterDrawer(character) }
  if (action === 'delete-character') {
    const character=state.world.characters.find((item)=>item.id===id)
    if (!window.confirm(`Delete ${character?.name || 'this character'} and their relationships?`)) return
    try { await api(`/api/characters/${id}`,{method:'DELETE'}); state.characterId=null; await refreshWorld(state.world.id); notify('Character removed from the cast.') } catch(error){notify(error.message,'error')}
    return
  }
  if (action === 'new-relationship') return openRelationshipModal()
  if (action === 'edit-relationship') { const relation=state.world.relationships.find((item)=>item.id===id); return openRelationshipModal(relation) }
  if (action === 'delete-relationship') {
    if (!window.confirm('Remove this relationship?')) return
    try { await api(`/api/relationships/${id}`,{method:'DELETE'}); await refreshWorld(state.world.id); notify('Relationship removed.') } catch(error){notify(error.message,'error')}
    return
  }
  if (action === 'suggest-character') { state.view = 'muse'; state.selectedExcerpt = ''; state.museTool = 'Character help'; render(); return requestAi('Character help', '') }
  if (action === 'toggle-chapter') { state.collapsedChapters.has(id) ? state.collapsedChapters.delete(id) : state.collapsedChapters.add(id); return render() }
  if (action === 'add-chapter') {
    const title=window.prompt('Chapter title','New chapter')
    if(!title?.trim())return
    try{await api(`/api/worlds/${state.world.id}/chapters`,{method:'POST',body:JSON.stringify({title:title.trim()})});await refreshWorld(state.world.id);notify('Chapter added.')}catch(error){notify(error.message,'error')}
    return
  }
  if (action === 'move-chapter') {
    const chapters = [...state.world.chapters]
    const index = chapters.findIndex((item) => item.id === id)
    const next = index + Number(button.dataset.direction)
    if (index < 0 || next < 0 || next >= chapters.length) return
    ;[chapters[index], chapters[next]] = [chapters[next], chapters[index]]
    try { await api(`/api/worlds/${state.world.id}/chapters/order`, { method: 'PUT', body: JSON.stringify({ chapter_ids: chapters.map((item) => item.id) }) }); await refreshWorld(state.world.id) } catch (error) { notify(error.message, 'error') }
    return
  }
  if (action === 'move-scene') {
    const chapter = state.world.chapters.find((item) => item.id === button.dataset.chapter)
    if (!chapter) return
    const scenes = [...chapter.scenes]
    const index = scenes.findIndex((item) => item.id === id)
    const next = index + Number(button.dataset.direction)
    if (index < 0 || next < 0 || next >= scenes.length) return
    ;[scenes[index], scenes[next]] = [scenes[next], scenes[index]]
    try { await api(`/api/chapters/${chapter.id}/scenes/order`, { method: 'PUT', body: JSON.stringify({ scene_ids: scenes.map((item) => item.id) }) }); await refreshWorld(state.world.id) } catch (error) { notify(error.message, 'error') }
    return
  }
  if (action === 'rename-chapter') {
    const chapter=state.world.chapters.find((item)=>item.id===id)
    const title=window.prompt('Rename chapter',chapter?.title||'')
    if(!title?.trim())return
    try{await api(`/api/chapters/${id}`,{method:'PATCH',body:JSON.stringify({title:title.trim()})});await refreshWorld(state.world.id)}catch(error){notify(error.message,'error')}
    return
  }
  if (action === 'delete-chapter') {
    if(!window.confirm('Delete this chapter and all its scenes?'))return
    try{await api(`/api/chapters/${id}`,{method:'DELETE'});state.sceneId=null;await refreshWorld(state.world.id);notify('Chapter deleted.')}catch(error){notify(error.message,'error')}
    return
  }
  if (action === 'add-scene') {
    const title=window.prompt('Scene title','New scene')
    if(!title?.trim())return
    try{const scene=await api(`/api/chapters/${id}/scenes`,{method:'POST',body:JSON.stringify({title:title.trim()})});state.sceneId=scene.id;await refreshWorld(state.world.id);state.view='manuscript';render()}catch(error){notify(error.message,'error')}
    return
  }
  if (action === 'select-scene') {
    const saved = await saveScene()
    if (saved === false) return
    state.sceneId=id;state.panelId=null
    if(state.view==='comic')await loadPanels(id)
    return render()
  }
  if (action === 'delete-scene') {
    const scene = currentScene()
    if (!scene || !window.confirm(`Delete “${scene.title}” and its panel records?`)) return
    try { await api(`/api/scenes/${scene.id}`, { method: 'DELETE' }); state.sceneId = null; await refreshWorld(state.world.id); notify('Scene deleted.') } catch (error) { notify(error.message, 'error') }
    return
  }
  if (action === 'save-scene') return saveScene()
  if (action === 'versions') return openVersionDrawer()
  if (action === 'restore-version') {
    if(!window.confirm('Restore this snapshot? The current text will be saved as another version first.'))return
    try{await api(`/api/scenes/${button.dataset.scene}/versions/${id}/restore`,{method:'POST',body:'{}'});drawerRoot.innerHTML='';setWorkspaceInert(false);await refreshWorld(state.world.id);notify('Scene restored.')}catch(error){notify(error.message,'error')}
    return
  }
  if (action === 'send-to-muse') {
    const input=document.getElementById('scene-content')
    state.selectedExcerpt=input?.value.slice(input.selectionStart,input.selectionEnd) || ''
    if (!(await protectUnsavedDraft())) return
    state.view='muse';state.viewStartedAt=Date.now();await track('muse','open-with-selection',{world_id:state.world.id});return render()
  }
  if (action === 'toggle-fullscreen') { state.fullScreen=!state.fullScreen;return render() }
  if (action === 'add-scene-note') { document.getElementById('scene-notes')?.focus();return }
  if (action === 'muse-tool') { state.museTool=button.dataset.tool;return render() }
  if (action === 'request-ai') return requestAi(state.museTool)
  if (action === 'select-ai-option') { state.ai.index = Number(button.dataset.index); return renderMuse() }
  if (action === 'accept-ai') return decideAi('accepted')
  if (action === 'edit-ai') return decideAi('edited')
  if (action === 'reject-ai') return decideAi('rejected')
  if (action === 'regenerate-ai') return regenerateAi()
  if (action === 'regenerate-panel') return regeneratePanel(id)
  if (action === 'reload-panels') { const scene=currentScene(); return scene ? loadPanels(scene.id) : notify('Add a scene first.', 'error') }
  if (action === 'select-panel') { state.panelId=id;return render() }
  if (action === 'add-panel') {
    const scene=currentScene()
    if(!scene)return
    const reference=state.panels[0]||{}
    try{const panel=await api(`/api/scenes/${scene.id}/panels`,{method:'POST',body:JSON.stringify({description:'',art_style:state.world.art_style,layout:reference.layout||'Grid',aspect_ratio:reference.aspect_ratio||'16:9',caption_position:reference.caption_position||'bottom',bubble_position:reference.bubble_position||'right'})});state.panels.push(panel);state.panelId=panel.id;render();notify('A blank panel was added. Add your own visual notes or attach artwork.')}catch(error){notify(error.message,'error')}
    return
  }
  if (action === 'delete-panel') {
    if(!window.confirm('Delete this panel?'))return
    try{await api(`/api/panels/${id}`,{method:'DELETE'});await loadPanels(currentScene().id);render();notify('Panel deleted.')}catch(error){notify(error.message,'error')}
    return
  }
  if (action === 'move-panel') {
    const index=state.panels.findIndex((panel)=>panel.id===id)
    const next=index+Number(button.dataset.direction)
    if(index<0||next<0||next>=state.panels.length)return
    const ordered=[...state.panels];[ordered[index],ordered[next]]=[ordered[next],ordered[index]]
    try{await api(`/api/scenes/${currentScene().id}/panels/order`,{method:'PUT',body:JSON.stringify({panel_ids:ordered.map((item)=>item.id)})});state.panels=ordered;render()}catch(error){notify(error.message,'error')}
    return
  }
  if (action === 'toggle-layout') {
    const layout=state.panels[0]?.layout==='Vertical Webtoon'?'Grid':'Vertical Webtoon'
    try{const updated=await Promise.all(state.panels.map((panel)=>api(`/api/panels/${panel.id}`,{method:'PATCH',body:JSON.stringify({layout})})));state.panels=updated;render()}catch(error){notify(error.message,'error')}
    return
  }
  if (action === 'generate-panels') return generatePanels()
  if (action === 'jump-scene') { state.sceneId=id;state.view='manuscript';return render() }
  if (action === 'save-settings') return handleSettingsSave()
  if (action === 'delete-workspace') {
    if(!window.confirm('Permanently delete all worlds, scenes, characters, panels, uploads, and study records in this local workspace?'))return
    try{await api('/api/workspace',{method:'DELETE'});state.world=null;state.worlds=[];state.sceneId=null;await loadWorkspace();notify('Local workspace data deleted.')}catch(error){notify(error.message,'error')}
    return
  }
  if (action === 'close-menu') { document.querySelectorAll('.world-card.menu-open').forEach((card)=>card.classList.remove('menu-open'));return }
}

async function handleUploadChange(input) {
  const worldId=input.dataset.id
  const file=input.files?.[0]
  if(!file)return
  try{const upload=await uploadFile(file);await api(`/api/worlds/${worldId}`,{method:'PATCH',body:JSON.stringify({cover_upload_id:upload.id})});await refreshWorld(state.world?.id);notify('Cover image saved.')}catch(error){notify(error.message,'error')}
}

screen.addEventListener('click', async (event) => {
  const formatButton = event.target.closest('[data-format]')
  if (formatButton) { applyFormatting(formatButton.dataset.format); return }
  const filterButton = event.target.closest('[data-filter]')
  if (filterButton) { state.filter = filterButton.dataset.filter; renderHome(); return }
  const viewButton=event.target.closest('[data-view]')
  if(viewButton){event.preventDefault();await navigate(viewButton.dataset.view);return}
  const button=event.target.closest('[data-action]')
  if(button && button.type!=='file') await actionClick(button)
})

function handlePanelImageError(event) {
  const image = event.target
  if (!(image instanceof HTMLImageElement) || !image.closest('.comic-panel')) return
  const art = image.closest('.panel-art')
  if (!art || art.querySelector('.panel-image-error')) return
  image.remove()
  art.insertAdjacentHTML('afterbegin', '<div class="panel-image-error" role="alert"><span>Illustration could not load.</span><button class="small-action" type="button" data-action="reload-panels">Retry</button></div>')
}

screen.addEventListener('error', handlePanelImageError, true)
screen.addEventListener('keydown', (event) => {
  const panel = event.target.closest?.('.comic-panel')
  if (panel && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); actionClick(panel) }
})

let draggedPanelId = null
screen.addEventListener('dragstart', (event) => {
  const panel = event.target.closest?.('.comic-panel')
  if (!panel) return
  draggedPanelId = panel.dataset.panelId || null
  panel.classList.add('dragging')
  event.dataTransfer?.setData('text/plain', draggedPanelId || '')
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
})
screen.addEventListener('dragover', (event) => {
  const panel = event.target.closest?.('.comic-panel')
  if (!panel || !draggedPanelId || panel.dataset.panelId === draggedPanelId) return
  event.preventDefault()
  document.querySelectorAll('.comic-panel.drop-target').forEach((item) => item.classList.remove('drop-target'))
  panel.classList.add('drop-target')
})
screen.addEventListener('dragleave', (event) => {
  event.target.closest?.('.comic-panel')?.classList.remove('drop-target')
})
screen.addEventListener('drop', async (event) => {
  const panel = event.target.closest?.('.comic-panel')
  if (!panel || !draggedPanelId || panel.dataset.panelId === draggedPanelId) return
  event.preventDefault()
  const targetId = panel.dataset.panelId
  const ids = state.panels.map((item) => item.id)
  const from = ids.indexOf(draggedPanelId)
  const to = ids.indexOf(targetId)
  if (from < 0 || to < 0) return
  ids.splice(to, 0, ids.splice(from, 1)[0])
  draggedPanelId = null
  document.querySelectorAll('.comic-panel.dragging, .comic-panel.drop-target').forEach((item) => item.classList.remove('dragging', 'drop-target'))
  try {
    await api(`/api/scenes/${currentScene().id}/panels/order`, { method: 'PUT', body: JSON.stringify({ panel_ids: ids }) })
    await loadPanels(currentScene().id)
    notify('Panel order saved.')
  } catch (error) { notify(error.message, 'error') }
})
screen.addEventListener('dragend', () => {
  draggedPanelId = null
  document.querySelectorAll('.comic-panel.dragging, .comic-panel.drop-target').forEach((item) => item.classList.remove('dragging', 'drop-target'))
})

document.querySelector('.sidebar').addEventListener('click', async (event) => {
  const button=event.target.closest('[data-view]')
  if(button) await navigate(button.dataset.view)
})

screen.addEventListener('input', (event) => {
  if (event.target.id === 'panel-count') { state.panelDraftCount = Number(event.target.value) || 4; return }
  if (event.target.name?.startsWith('visual_')) refreshCharacterPreview()
  if(event.target.id==='graph-search'){state.graphSearch=event.target.value;const cursor=event.target.selectionStart;render();const next=document.getElementById('graph-search');next?.focus();next?.setSelectionRange(cursor,cursor);return}
  if(event.target.id==='world-search'){state.search=event.target.value;const cursor=event.target.selectionStart;renderHome();const next=document.getElementById('world-search');next?.focus();next?.setSelectionRange(cursor,cursor);return}
  if(event.target.id==='scene-content') {
    const value = event.target.value
    if (value !== state.lastEditorValue) {
      state.undoStack.push(value)
      if (state.undoStack.length > 100) state.undoStack.shift()
      state.redoStack = []
      state.lastEditorValue = value
    }
    queueSceneSave()
    return
  }
  if(event.target.id==='scene-title'||event.target.id==='scene-notes')queueSceneSave()
  if(event.target.id==='character-search'){
    const query=event.target.value.toLowerCase()
    document.querySelectorAll('.character-row').forEach((row)=>row.classList.toggle('hidden',!row.textContent.toLowerCase().includes(query)))
  }
})

screen.addEventListener('change', async (event) => {
  if (event.target.closest('#character-form') && event.target.name?.startsWith('visual_')) refreshCharacterPreview()
  if(event.target.id==='graph-type-filter'){state.graphFilterType=event.target.value;return render()}
  if(event.target.id==='graph-strength-filter'){state.graphStrength=Number(event.target.value);return render()}
  if(event.target.id==='world-sort'){state.sort=event.target.value;renderHome()}
  if(event.target.id==='active-world-select')await selectWorld(event.target.value,'world')
  if(event.target.id==='comic-scene-select'){
    const saved=await saveScene();if(saved===false)return
    state.sceneId=event.target.value;state.panelId=null;await loadPanels(state.sceneId);render()
  }
  if(event.target.matches('[data-action="change-cover"]'))await handleUploadChange(event.target)
})

screen.addEventListener('mouseup', updateSelectionBar)
screen.addEventListener('keyup', updateSelectionBar)
function applyFormatting(format) {
  const input = document.getElementById('scene-content')
  if (!input) return
  if (format === 'undo' || format === 'redo') {
    if (format === 'undo' && state.undoStack.length > 1) {
      state.redoStack.push(state.undoStack.pop())
      input.value = state.undoStack[state.undoStack.length - 1]
    } else if (format === 'redo' && state.redoStack.length) {
      const redone = state.redoStack.pop()
      state.undoStack.push(redone)
      input.value = redone
    }
    state.lastEditorValue = input.value
    input.setSelectionRange(input.value.length, input.value.length)
    input.focus()
    queueSceneSave()
    return
  }
  const originalValue = input.value
  const start = input.selectionStart
  const end = input.selectionEnd
  const selected = input.value.slice(start, end)
  if (format === 'heading') {
    const lineStart = input.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1
    input.setRangeText('## ', lineStart, lineStart, 'end')
  } else {
    const marker = format === 'bold' ? '**' : '*'
    input.setRangeText(`${marker}${selected}${marker}`, start, end, 'select')
  }
  if (input.value !== originalValue) {
    state.undoStack.push(input.value)
    if (state.undoStack.length > 100) state.undoStack.shift()
    state.redoStack = []
    state.lastEditorValue = input.value
  }
  input.focus()
  queueSceneSave()
}

function updateSelectionBar(){
  const input=document.getElementById('scene-content')
  const bar=document.getElementById('selection-bar')
  if(!input||!bar)return
  const hasSelection=input.selectionEnd>input.selectionStart
  bar.classList.toggle('hidden',!hasSelection)
  if(hasSelection)document.getElementById('selection-length').textContent=`${input.selectionEnd-input.selectionStart} characters selected`
}

screen.addEventListener('submit', async (event) => {
  if(event.target.id==='world-form')return handleWorldForm(event)
  if(event.target.id==='quick-character-form')return handleCharacterForm(event)
  if(event.target.id==='character-form')return handleCharacterEdit(event)
  if(event.target.id==='relationship-form')return handleRelationshipForm(event)
  if(event.target.id==='panel-form')return handlePanelForm(event)
  if(event.target.id==='study-rating-form'){
    event.preventDefault();const data=Object.fromEntries(new FormData(event.target).entries());data.satisfaction=Number(data.satisfaction);data.creative_control=Number(data.creative_control);data.ai_helpfulness=Number(data.ai_helpfulness)
    try{await api('/api/study/ratings',{method:'POST',body:JSON.stringify(data)});await track('study','rating-submitted');notify('Study rating saved.');await loadStudyMetrics()}catch(error){notify(error.message,'error')}
  }
})

screen.addEventListener('change', async (event) => {
  if(event.target.id==='export-page-size'||event.target.id==='export-author'||event.target.id==='export-cover-page'||event.target.id==='export-characters'){
    const payload={page_size:document.getElementById('export-page-size').value,author_name:document.getElementById('export-author').value,cover_page:document.getElementById('export-cover-page').checked,include_characters:document.getElementById('export-characters').checked}
    try{state.settings=await api('/api/settings',{method:'PUT',body:JSON.stringify(payload)})}catch(error){notify(error.message,'error')}
  }
})

modalRoot.addEventListener('submit', (event) => {
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  if (form.id === 'world-form') return handleWorldForm(event)
  if (form.id === 'relationship-form') return handleRelationshipForm(event)
})
modalRoot.addEventListener('click', (event) => {
  if(event.target.matches('[data-close-backdrop]') || event.target.closest('[data-action="close-modal"]')) {
    modalRoot.innerHTML=''
    setWorkspaceInert(false)
    if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl)
    coverPreviewUrl=null
  }
})
modalRoot.addEventListener('change', (event) => {
  if(event.target.name!=='cover')return
  const file=event.target.files?.[0]
  const preview=document.getElementById('cover-preview')
  if(!preview)return
  if(coverPreviewUrl)URL.revokeObjectURL(coverPreviewUrl)
  if(!file){coverPreviewUrl=null;preview.textContent='No cover selected';return}
  coverPreviewUrl=URL.createObjectURL(file)
  preview.innerHTML=`<img src="${coverPreviewUrl}" alt="Preview of ${escapeHtml(file.name)}">`
})
drawerRoot.addEventListener('submit', (event) => { if(event.target.id==='quick-character-form')handleCharacterForm(event) })
drawerRoot.addEventListener('click', async (event) => {
  if (event.target.matches('[data-close-drawer]')) { drawerRoot.innerHTML=''; setWorkspaceInert(false); return }
  const button = event.target.closest('[data-action]')
  if (button) await actionClick(button)
})

document.getElementById('theme-toggle').addEventListener('click', () => changeTheme(state.theme==='dark'?'light':'dark'))
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (event) => {
  if (state.settings.theme) return
  state.theme = event.matches ? 'dark' : 'light'
  applyTheme()
})
document.getElementById('notifications-button').addEventListener('click', openNotifications)
document.getElementById('help-button').addEventListener('click', openHelp)
document.getElementById('sidebar-toggle').addEventListener('click', async (event) => {
  const collapsed = shell.classList.toggle('sidebar-collapsed')
  event.currentTarget.setAttribute('aria-expanded', String(!collapsed))
  event.currentTarget.setAttribute('aria-label', collapsed ? 'Expand navigation' : 'Collapse navigation')
  try { state.settings = await api('/api/settings', { method: 'PUT', body: JSON.stringify({ sidebar_collapsed: collapsed }) }) }
  catch (error) { shell.classList.toggle('sidebar-collapsed', !collapsed); notify(error.message, 'error') }
})
document.getElementById('mobile-menu').addEventListener('click', (event) => {
  const sidebar=document.getElementById('sidebar')
  const open=sidebar.classList.toggle('open')
  if(open)shell.classList.remove('sidebar-collapsed')
  event.currentTarget.setAttribute('aria-expanded',String(open))
})
const profileMenuButton = document.getElementById('profile-menu')
const profilePopover = document.getElementById('profile-popover')
profileMenuButton.addEventListener('click', (event) => {
  event.stopPropagation()
  toggleProfileMenu(profilePopover.hidden)
})
profilePopover.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]')
  if (!button) return
  toggleProfileMenu(false)
  await actionClick(button)
})
document.addEventListener('click', (event) => {
  if (!event.target.closest('.profile-menu-wrap')) toggleProfileMenu(false)
})

document.addEventListener('click', (event) => {
  if (!event.target.closest('.world-card')) document.querySelectorAll('.world-card.menu-open').forEach((card) => card.classList.remove('menu-open'))
})

document.addEventListener('keydown', (event) => {
  if(event.key==='Escape'){modalRoot.innerHTML='';drawerRoot.innerHTML='';setWorkspaceInert(false);toggleProfileMenu(false);document.getElementById('sidebar').classList.remove('open')}
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'&&state.view==='manuscript'){event.preventDefault();saveScene()}
})

window.addEventListener('pointermove', onGraphPointerMove)
window.addEventListener('pointerup', onGraphPointerUp)
window.addEventListener('pointercancel', onGraphPointerUp)
loadWorkspace()
