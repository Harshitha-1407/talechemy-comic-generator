const screen = document.getElementById('screen')
const shell = document.getElementById('app-shell')
const modalRoot = document.getElementById('modal-root')
const drawerRoot = document.getElementById('drawer-root')
const toastRoot = document.getElementById('toast-root')
const state = { project: null, worlds: [], world: null, view: 'home', sceneId: null, characterId: null, panelId: null, panels: [], settings: {}, filter: 'All', sort: 'Recent', search: '', selectedExcerpt: '', museTool: 'Brainstorm', theme: 'light', saveTimer: null, saveRequest: null, notificationsOpen: false, fullScreen: false, insightData: null, ai: null, viewStartedAt: Date.now(), undoStack: [], redoStack: [], historySceneId: null, lastEditorValue: '', collapsedChapters: new Set() }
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
    throw new Error(body && typeof body === 'object' ? body.error || 'Request failed.' : body || 'Request failed.')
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
    state.settings = data.project.settings || {}
    state.worlds = data.worlds || []
    state.theme = state.settings.theme || (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    applyTheme()
    document.getElementById('workspace-name').textContent = data.project.name || 'My workspace'
    document.getElementById('profile-name').textContent = state.settings.author_name || 'Story keeper'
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
    screen.innerHTML = `<div class="empty-state"><span class="empty-icon">!</span><h3>We couldn’t open this workspace.</h3><p>${escapeHtml(error.message)}</p><button class="primary-button" data-action="reload">Try again</button></div>`
    setSaveState('failed', 'Load failed')
  }
}

function applyTheme() {
  shell.classList.toggle('theme-dark', state.theme === 'dark')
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
  document.getElementById('profile-name').textContent = state.settings.author_name || 'Story keeper'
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
    <div class="welcome-row"><div><div class="eyebrow"><span class="eyebrow-line"></span>${escapeHtml(today.toUpperCase())}</div><h1 class="page-title">${greeting()}, story keeper.</h1><p class="page-subtitle">Your next favorite story is just a few words away.</p></div><button class="primary-button" data-action="create-world">+ Create a world</button></div>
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
  const relations = (state.world.relationships || []).map((relation) => {
    const from = characters.find((item) => item.id === relation.from_character_id)?.name || 'Unknown character'
    const to = characters.find((item) => item.id === relation.to_character_id)?.name || 'Unknown character'
    return `<div class="relationship-row"><span class="character-avatar">${escapeHtml(from.slice(0,1))}</span><div><strong>${escapeHtml(from)} with ${escapeHtml(to)}</strong><small>${escapeHtml(relation.relationship_type)} · ${escapeHtml(relation.notes || 'Add a note about this bond.')}</small></div><div class="row-actions"><button class="small-action" data-action="edit-relationship" data-id="${relation.id}">Edit</button><button class="small-action" data-action="delete-relationship" data-id="${relation.id}">Delete</button></div></div>`
  }).join('')
  screen.innerHTML = `<div class="section-head"><div><span class="section-kicker">THE CAST · ${escapeHtml(state.world.title.toUpperCase())}</span><h1>Every story has a heartbeat.</h1><p>Character notes and visual references stay tied to this world.</p></div><div class="inline-actions"><button class="secondary-button" data-action="new-relationship">+ Add relationship</button><button class="primary-button" data-action="new-character">+ Add character</button></div></div><div class="character-layout"><aside class="panel character-list"><div class="section-kicker">${characters.length} CHARACTER${characters.length === 1 ? '' : 'S'}</div><label class="field" style="margin:10px 0"><span>Search cast</span><input id="character-search" placeholder="Find a character…"></label>${characters.length ? characters.map((character) => `<button class="character-row ${active?.id === character.id ? 'active' : ''}" data-action="select-character" data-id="${character.id}"><span class="character-avatar">${character.portrait_url ? `<img src="${character.portrait_url}" alt="">` : escapeHtml(character.name.slice(0,1).toUpperCase())}</span><span class="character-row-copy"><strong>${escapeHtml(character.name)}</strong><small>${escapeHtml(character.role || 'Role not set')}</small></span></button>`).join('') : `<div class="empty-state"><span class="empty-icon">C</span><h3>Your cast starts here</h3><p>Add a character and keep their details and visual reference close at hand.</p><button class="primary-button" data-action="new-character">Add character</button></div>`}</aside>${active ? `<article class="panel character-editor"><div class="section-heading"><div><div class="section-kicker">CHARACTER DOSSIER</div><h2>${escapeHtml(active.name)}</h2></div><div class="inline-actions"><button class="secondary-button" data-action="suggest-character" data-id="${active.id}">Ask the Muse</button><button class="danger-button" data-action="delete-character" data-id="${active.id}">Delete</button></div></div>${characterPortraitPreview(active)}<form id="character-form" data-id="${active.id}"><div class="form-grid">${characterField('name','Name',active.name,true)}${characterField('role','Role',active.role)}${characterField('age','Age (optional)',active.age ?? '',false,'number')}${characterField('appearance','Appearance',active.appearance,false,'textarea')}${characterField('personality','Personality',active.personality,false,'textarea')}${characterField('background','Background',active.background,false,'textarea')}${characterField('motivation','Motivation',active.motivation,false,'textarea')}${characterField('strengths','Strengths',active.strengths,false,'textarea')}${characterField('weaknesses','Weaknesses',active.weaknesses,false,'textarea')}${characterField('goals','Goals',active.goals,false,'textarea')}${characterField('secrets','Secrets',active.secrets,false,'textarea')}<label class="field"><span>Portrait image</span><input name="portrait" type="file" accept="image/png,image/jpeg,image/webp"></label></div><div class="visual-title">VISUAL LOOK & REUSABLE REFERENCE</div><div class="visual-grid">${visualSelect('hairstyle','Hairstyle',active.visual?.hairstyle,['Loose waves','Soft braid','Tucked bob'])}${visualSelect('hair_length','Hair length',active.visual?.hair_length,['Short','Shoulder length','Long'])}${visualSelect('hair_color','Hair color',active.visual?.hair_color,['Espresso','Chestnut','Copper','Silver ash'])}${visualSelect('eye_shape','Eye shape',active.visual?.eye_shape,['Almond','Round','Hooded'])}${visualSelect('eye_color','Eye color',active.visual?.eye_color,['Moss green','Hazel','Storm blue','Warm brown'])}${visualSelect('skin_tone','Skin tone',active.visual?.skin_tone,['Warm umber','Golden tan','Olive','Rose beige'])}${visualSelect('expression','Expression',active.visual?.expression,['Thoughtful','Curious','Resolute'])}${visualSelect('outfit','Signature outfit',active.visual?.outfit,['Field coat','Travel cloak','Market dress'])}${visualSelect('art_style','Art style',active.visual?.art_style,[state.world.art_style,'Watercolor storybook','Ink & wash','Soft pastel'])}<label class="field"><span>Accessories</span><input name="visual_accessories" value="${escapeHtml((active.visual?.accessories || []).join(', '))}" placeholder="Brass compass, star pin"></label></div><div class="form-actions"><span class="muted" id="character-save-hint"></span><button class="primary-button" type="submit">Save character</button></div></form></article>` : ''}<section class="panel lower-card"><div class="section-heading"><div><div class="section-kicker">BOND WEB</div><h3>Relationships</h3></div></div>${relations || `<p class="muted">No character relationships yet. Add two characters to start mapping their bonds.</p>`}</section></div>`
}

function characterField(name, label, value, required = false, type = 'text') {
  const safe = escapeHtml(value)
  if (type === 'textarea') return `<label class="field"><span>${label}</span><textarea name="${name}" maxlength="4000">${safe}</textarea></label>`
  return `<label class="field"><span>${label}</span><input name="${name}" value="${safe}" ${required ? 'required' : ''} ${type === 'number' ? 'min="0" max="130" step="1"' : 'maxlength="100"'}></label>`
}

const previewHairColors = { Espresso:'#4b352e', Chestnut:'#89553c', Copper:'#bd7351', 'Silver ash':'#a9a6ae' }
const previewSkinTones = { 'Warm umber':'#a86f55', 'Golden tan':'#cb9673', Olive:'#b58e70', 'Rose beige':'#d6ad9b' }
const previewEyeColors = { 'Moss green':'#71816b', Hazel:'#a8794d', 'Storm blue':'#758da2', 'Warm brown':'#684b3d' }

function characterPortraitPreview(character) {
  const visual = character.visual || {}
  const hair = visual.hair_color || 'Espresso'
  const skin = visual.skin_tone || 'Warm umber'
  const eyes = visual.eye_color || 'Moss green'
  const details = `${visual.hair_length || 'Shoulder length'} ${visual.hairstyle || 'Loose waves'} · ${hair} hair · ${visual.eye_shape || 'Almond'} ${eyes} eyes`
  const finish = `${skin} · ${visual.expression || 'Thoughtful'} · ${visual.outfit || 'Field coat'} · ${visual.art_style || state.world.art_style}`
  const preview = character.portrait_url
    ? `<img src="${escapeHtml(character.portrait_url)}" alt="Portrait reference for ${escapeHtml(character.name)}">`
    : `<div class="portrait-mini" data-hairstyle="${escapeHtml(visual.hairstyle || 'Loose waves')}" style="--hair-color:${previewHairColors[hair] || previewHairColors.Espresso};--skin-color:${previewSkinTones[skin] || previewSkinTones['Warm umber']};--eye-color:${previewEyeColors[eyes] || previewEyeColors['Moss green']}"><span class="mini-hair"></span><span class="mini-face"><i></i><i></i><b></b></span></div>`
  return `<div class="character-live-preview" id="character-live-preview">${preview}<div class="character-live-copy"><strong>Portrait style preview</strong><small class="look-summary">${escapeHtml(details)}</small><small class="look-finish">${escapeHtml(finish)}</small></div></div>`
}

function refreshCharacterPreview() {
  const form = document.getElementById('character-form')
  const preview = document.getElementById('character-live-preview')
  if (!form || !preview) return
  const value = (name) => form.querySelector(`[name="visual_${name}"]`)?.value || ''
  const hair = value('hair_color') || 'Espresso'
  const skin = value('skin_tone') || 'Warm umber'
  const eyes = value('eye_color') || 'Moss green'
  const mini = preview.querySelector('.portrait-mini')
  if (mini) {
    mini.style.setProperty('--hair-color', previewHairColors[hair] || previewHairColors.Espresso)
    mini.style.setProperty('--skin-color', previewSkinTones[skin] || previewSkinTones['Warm umber'])
    mini.style.setProperty('--eye-color', previewEyeColors[eyes] || previewEyeColors['Moss green'])
    mini.dataset.hairstyle = value('hairstyle') || 'Loose waves'
  }
  const summary = preview.querySelector('.look-summary')
  const finish = preview.querySelector('.look-finish')
  if (summary) summary.textContent = `${value('hair_length') || 'Shoulder length'} ${value('hairstyle') || 'Loose waves'} · ${hair} hair · ${value('eye_shape') || 'Almond'} ${eyes} eyes`
  if (finish) finish.textContent = `${skin} · ${value('expression') || 'Thoughtful'} · ${value('outfit') || 'Field coat'} · ${value('art_style') || state.world.art_style}`
}

function visualSelect(name, label, value, options) {
  const current = value || options[0]
  return `<label class="field"><span>${label}</span><select name="visual_${name}">${[...new Set(options)].map((option) => `<option value="${escapeHtml(option)}" ${option === current ? 'selected' : ''}>${escapeHtml(option)}</option>`).join('')}</select></label>`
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

function renderComic() {
  if (!state.world) { screen.innerHTML = requireWorldScreen('Open comic studio'); return }
  const scene = currentScene()
  const activePanel = state.panels.find((item) => item.id === state.panelId) || state.panels[0] || null
  const layout = state.panels[0]?.layout || 'Grid'
  const scenes = state.world.chapters.flatMap((chapter) => chapter.scenes)
  screen.innerHTML = `<div class="section-head"><div><span class="section-kicker">THE PANEL PRESS · ${escapeHtml(state.world.title.toUpperCase())}</span><h1>A scene, frame by frame.</h1><p>Panel notes, dialogue, and illustrations are saved with this scene. Regenerating one panel leaves the others alone.</p></div><div class="inline-actions"><button class="secondary-button" data-action="toggle-layout">${layout === 'Vertical Webtoon' ? 'Switch to grid' : 'Vertical webtoon'}</button><button class="secondary-button" data-action="generate-panels" ${scene ? '' : 'disabled'}>Generate panels</button><button class="primary-button" data-action="add-panel" ${scene ? '' : 'disabled'}>+ Add panel</button></div></div><div class="comic-toolbar"><label class="field"><span>Scene</span><select id="comic-scene-select">${scenes.map((item) => `<option value="${item.id}" ${item.id === scene?.id ? 'selected' : ''}>${escapeHtml(item.title)}</option>`).join('')}</select></label><span class="saved-indicator"><Check size="${13}"/> ${state.panels.length} saved panel${state.panels.length === 1 ? '' : 's'}</span></div>${state.panels.length ? `<div class="panel-grid ${layout === 'Vertical Webtoon' ? 'webtoon' : ''}">${state.panels.map((item, index) => `<button class="comic-panel ${item.id === activePanel?.id ? 'selected' : ''}" data-action="select-panel" data-id="${item.id}"><div class="panel-art">${item.image_url ? `<img src="${item.image_url}" alt="Illustration for panel ${index + 1}">` : `<span>${escapeHtml(item.description || 'Panel illustration not added')}</span>`}<span class="panel-number">${String(index + 1).padStart(2, '0')}</span></div><div class="panel-caption">${escapeHtml(item.caption || item.dialogue || `Panel ${index + 1}`)}</div></button>`).join('')}</div>${activePanel ? `<form class="panel panel-editor" id="panel-form" data-id="${activePanel.id}"><label class="field"><span>Illustration prompt</span><textarea name="description">${escapeHtml(activePanel.description || '')}</textarea></label><label class="field"><span>Dialogue</span><textarea name="dialogue">${escapeHtml(activePanel.dialogue || '')}</textarea></label><label class="field"><span>Narration caption</span><textarea name="caption">${escapeHtml(activePanel.caption || '')}</textarea></label><label class="field"><span>Art style</span><input name="art_style" value="${escapeHtml(activePanel.art_style || state.world.art_style)}"></label><label class="field"><span>Mood</span><input name="mood" value="${escapeHtml(activePanel.mood || '')}"></label><label class="field"><span>Lighting</span><input name="lighting" value="${escapeHtml(activePanel.lighting || '')}"></label><label class="field"><span>Camera perspective</span><input name="camera" value="${escapeHtml(activePanel.camera || '')}"></label><label class="field"><span>Cast references</span><select name="character_refs" multiple size="3">${state.world.characters.map((character) => `<option value="${character.id}" ${(activePanel.character_refs || []).includes(character.id) ? 'selected' : ''}>${escapeHtml(character.name)} · ${escapeHtml(character.role || 'Character')}</option>`).join('')}</select></label><label class="field"><span>Attach panel image</span><input name="image" type="file" accept="image/png,image/jpeg,image/webp"></label><div class="form-actions">${activePanel.image_url ? `<a class="secondary-button" href="/api/panels/${activePanel.id}/image" download>Download panel image</a><button type="button" class="secondary-button" data-action="regenerate-panel" data-id="${activePanel.id}">Regenerate panel</button>` : `<button type="button" class="secondary-button" data-action="regenerate-panel" data-id="${activePanel.id}">Illustrate panel</button>`}<button type="button" class="secondary-button" data-action="move-panel" data-id="${activePanel.id}" data-direction="-1">Move left</button><button type="button" class="secondary-button" data-action="move-panel" data-id="${activePanel.id}" data-direction="1">Move right</button><button type="button" class="danger-button" data-action="delete-panel" data-id="${activePanel.id}">Delete panel</button><button class="primary-button" type="submit">Save panel</button></div></form>` : ''}` : `<div class="empty-state"><span class="empty-icon">C</span><h3>No panels in this scene yet</h3><p>Add a panel by hand, or generate a set from the scene's saved text and visual direction.</p><button class="primary-button" data-action="generate-panels">Generate panels</button><button class="secondary-button" data-action="add-panel">Add a blank panel</button></div>`}`
}

async function generatePanels() {
  const scene = currentScene()
  if (!scene) return notify('Add a scene before generating panels.', 'error')
  const answer = window.prompt('How many panels should this scene have? (1–12)', '4')
  if (answer === null) return
  const count = Number(answer)
  if (!Number.isInteger(count) || count < 1 || count > 12) return notify('Choose a number between 1 and 12.', 'error')
  const started = Date.now()
  try {
    const panels = await api(`/api/scenes/${scene.id}/panels/generate`, { method: 'POST', body: JSON.stringify({ count, layout: state.panels[0]?.layout || 'Grid' }) })
    state.panels = panels
    state.panelId = panels[0]?.id || null
    render()
    notify(`${panels.length} local illustrations saved for this scene.`)
    await track('comic', 'generate_panels', { world_id: state.world.id, scene_id: scene.id, count }, Date.now() - started)
  } catch (error) { notify(error.message, 'error') }
}

async function regeneratePanel(panelId) {
  const panel = state.panels.find((item) => item.id === panelId)
  if (!panel) return
  const started = Date.now()
  try {
    await api(`/api/panels/${panelId}/regenerate`, { method: 'POST', body: '{}' })
    await loadPanels(panel.scene_id)
    render()
    notify('This panel was redrawn; the others were untouched.')
    await track('comic', 'regenerate_panel', { world_id: state.world.id, panel_id: panelId }, Date.now() - started)
  } catch (error) { notify(error.message, 'error') }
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

function openRelationshipModal(relation = null) {
  if (!state.world) return
  const characters = state.world.characters
  if (characters.length < 2) { notify('Add at least two characters before creating a relationship.', 'error'); return }
  setWorkspaceInert(true)
  modalRoot.innerHTML = `<div class="modal-backdrop"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="relationship-title"><div class="modal-head"><h2 id="relationship-title">${relation ? 'Edit this bond' : 'Add a relationship'}</h2><button class="icon-button" data-action="close-modal" aria-label="Close dialog">x</button></div><form class="modal-form" id="relationship-form" data-id="${relation?.id || ''}"><label class="field"><span>First character</span><select name="from_character_id">${characters.map((character) => `<option value="${character.id}" ${relation?.from_character_id === character.id ? 'selected' : ''}>${escapeHtml(character.name)}</option>`).join('')}</select></label><label class="field"><span>Second character</span><select name="to_character_id">${characters.map((character) => `<option value="${character.id}" ${relation?.to_character_id === character.id ? 'selected' : ''}>${escapeHtml(character.name)}</option>`).join('')}</select></label><label class="field"><span>Relationship type</span><select name="relationship_type">${['Friend','Rival','Family','Mentor','Enemy','Alliance','Reluctant allies'].map((item) => `<option ${relation?.relationship_type === item ? 'selected' : ''}>${item}</option>`).join('')}</select></label><label class="field"><span>Notes</span><textarea name="notes" maxlength="2000">${escapeHtml(relation?.notes || '')}</textarea></label><label class="field"><span>Progression · one approved update per line</span><textarea name="progression" maxlength="4000">${escapeHtml((relation?.progression || []).join('\n'))}</textarea></label><div class="modal-footer"><button class="secondary-button" type="button" data-action="close-modal">Cancel</button><button class="primary-button" type="submit">Save relationship</button></div></form></section></div>`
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
  modalRoot.innerHTML = `<div class="modal-backdrop"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="help-title"><div class="modal-head"><h2 id="help-title">A gentle guide to Talechemy</h2><button class="icon-button" data-action="close-modal" aria-label="Close help">x</button></div><p class="page-subtitle">Your writing is the source of truth. Edits are saved in this browser workspace’s SQLite database.</p><div class="activity-list"><div class="activity-item"><strong>My worlds</strong><small>Create, rename, duplicate, archive, or remove a story.</small></div><div class="activity-item"><strong>Manuscript</strong><small>Write in scenes; autosave keeps version history separate.</small></div><div class="activity-item"><strong>The Muse</strong><small>AI is disabled until a server-side provider is configured. Original text is never replaced.</small></div><div class="activity-item"><strong>Images</strong><small>Uploads are limited to PNG, JPEG, or WebP and 5 MB per image.</small></div><div class="activity-item"><strong>Privacy</strong><small>Each browser workspace has a signed project session and all database queries are scoped to its project ID.</small></div></div><div class="modal-footer"><button class="primary-button" data-action="close-modal">Got it</button></div></section></div>`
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
  try {
    state.panels = await api(`/api/scenes/${sceneId}/panels`)
    if (!state.panels.some((panel) => panel.id === state.panelId)) state.panelId = state.panels[0]?.id || null
  } catch (error) { notify(error.message, 'error') }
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
    const visualKeys = ['hairstyle','hair_length','hair_color','eye_shape','eye_color','skin_tone','expression','outfit']
    const visual = Object.fromEntries(visualKeys.map((key) => [key, data[`visual_${key}`]]).filter(([, value]) => Boolean(value)))
    visual.accessories = String(data.visual_accessories || '').split(',').map((item) => item.trim()).filter(Boolean)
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
  }
}

async function handleCharacterEdit(event) {
  event.preventDefault()
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  const data = Object.fromEntries(new FormData(form).entries())
  const visual = {
    hairstyle: data.visual_hairstyle, hair_length: data.visual_hair_length, hair_color: data.visual_hair_color,
    eye_shape: data.visual_eye_shape, eye_color: data.visual_eye_color, skin_tone: data.visual_skin_tone,
    expression: data.visual_expression, outfit: data.visual_outfit, art_style: data.visual_art_style,
    accessories: String(data.visual_accessories || '').split(',').map((item) => item.trim()).filter(Boolean),
  }
  const payload = { visual, name: data.name, role: data.role, age: data.age ? Number(data.age) : null, appearance: data.appearance, personality: data.personality, background: data.background, motivation: data.motivation, strengths: data.strengths, weaknesses: data.weaknesses, goals: data.goals, secrets: data.secrets }
  try {
    const image = data.portrait instanceof File && data.portrait.size ? await uploadFile(data.portrait) : null
    if (image) payload.portrait_upload_id = image.id
    setSaveState('saving','Saving…')
    const updated = await api(`/api/characters/${form.dataset.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
    setSaveState('saved','Saved')
    state.characterId = updated.id
    await refreshWorld(state.world.id)
    notify('Character details saved.')
  } catch (error) { notify(error.message, 'error'); setSaveState('failed','Save failed') }
}

async function handleRelationshipForm(event) {
  event.preventDefault()
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  const data = Object.fromEntries(new FormData(form).entries())
  try {
    if (form.dataset.id) await api(`/api/relationships/${form.dataset.id}`, { method:'PATCH', body: JSON.stringify({ relationship_type: data.relationship_type, notes: data.notes, progression: String(data.progression || '').split('\n').map((item) => item.trim()).filter(Boolean) }) })
    else await api(`/api/worlds/${state.world.id}/relationships`, { method:'POST', body: JSON.stringify({ ...data, progression: String(data.progression || '').split('\n').map((item) => item.trim()).filter(Boolean) }) })
    modalRoot.innerHTML = ''
    setWorkspaceInert(false)
    await refreshWorld(state.world.id)
    notify('Relationship saved.')
  } catch (error) { notify(error.message, 'error') }
}

async function handlePanelForm(event) {
  event.preventDefault()
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  const data = Object.fromEntries(new FormData(form).entries())
  try {
    const image = data.image instanceof File && data.image.size ? await uploadFile(data.image) : null
    const payload = { description: data.description, dialogue: data.dialogue, caption: data.caption, art_style: data.art_style, mood: data.mood, lighting: data.lighting, camera: data.camera }
    payload.character_refs = Array.from(form.querySelector('[name=character_refs]')?.selectedOptions || []).map((option) => option.value)
    if (image) payload.image_upload_id = image.id
    await api(`/api/panels/${form.dataset.id}`, { method:'PATCH', body: JSON.stringify(payload) })
    await loadPanels(currentScene().id)
    render()
    notify('Panel details saved.')
  } catch (error) { notify(error.message, 'error') }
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
    document.getElementById('profile-name').textContent = state.settings.author_name || 'Story keeper'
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
  if (action === 'select-panel') { state.panelId=id;return render() }
  if (action === 'add-panel') {
    const scene=currentScene()
    if(!scene)return
    try{const panel=await api(`/api/scenes/${scene.id}/panels`,{method:'POST',body:JSON.stringify({description:'',art_style:state.world.art_style})});state.panels.push(panel);state.panelId=panel.id;render();notify('A blank panel was added. Add your own visual notes or attach artwork.')}catch(error){notify(error.message,'error')}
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
    try{await Promise.all(state.panels.map((panel)=>api(`/api/panels/${panel.id}`,{method:'PATCH',body:JSON.stringify({layout})})));state.panels=state.panels.map((panel)=>({...panel,layout}));render()}catch(error){notify(error.message,'error')}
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

document.querySelector('.sidebar').addEventListener('click', async (event) => {
  const button=event.target.closest('[data-view]')
  if(button) await navigate(button.dataset.view)
})

screen.addEventListener('input', (event) => {
  if (event.target.name === 'visual_accessories') refreshCharacterPreview()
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
document.getElementById('profile-menu').addEventListener('click', () => navigate('settings'))

document.addEventListener('click', (event) => {
  if (!event.target.closest('.world-card')) document.querySelectorAll('.world-card.menu-open').forEach((card) => card.classList.remove('menu-open'))
})

document.addEventListener('keydown', (event) => {
  if(event.key==='Escape'){modalRoot.innerHTML='';drawerRoot.innerHTML='';setWorkspaceInert(false);document.getElementById('sidebar').classList.remove('open')}
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'&&state.view==='manuscript'){event.preventDefault();saveScene()}
})

loadWorkspace()
