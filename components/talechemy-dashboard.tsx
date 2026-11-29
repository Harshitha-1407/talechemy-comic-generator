'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { StudioWorkspace } from '@/components/studio-workspace'
import { api, World } from '@/lib/api'
import {
  Archive, ArrowUpRight, BookOpen, Check, ChevronDown, ChevronRight, CircleHelp,
  Clock3, Compass, Copy, Feather, FileText, Filter, FolderHeart, Grid2X2,
  ListFilter, Menu, Moon, MoreHorizontal, PanelsTopLeft, Plus, Search,
  Settings2, Sparkles, Sun, Trash2, Users, WandSparkles, X,
} from 'lucide-react'

const navItems = [
  { label: 'My worlds', icon: Grid2X2 },
  { label: 'Characters', icon: Users },
  { label: 'Manuscript', icon: BookOpen },
  { label: 'Comic studio', icon: PanelsTopLeft },
  { label: 'Insights & export', icon: Compass },
]

const numberFormat = new Intl.NumberFormat()

function relativeDate(value?: string) {
  if (!value) return 'Not edited yet'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Recently'
  const minutes = Math.round((Date.now() - date.getTime()) / 60000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function greeting() {
  const hour = new Date().getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

export function TalechemyDashboard() {
  const [worlds, setWorlds] = useState<World[]>([])
  const [activeWorldId, setActiveWorldId] = useState<string | null>(null)
  const [activeWorldDetail, setActiveWorldDetail] = useState<World | null>(null)
  const [filter, setFilter] = useState('All worlds')
  const [sort, setSort] = useState('Recently edited')
  const [query, setQuery] = useState('')
  const [dark, setDark] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [activeNav, setActiveNav] = useState('My worlds')
  const [notice, setNotice] = useState('')
  const [authorName, setAuthorName] = useState('Story keeper')
  const [connection, setConnection] = useState<'connecting' | 'online' | 'offline'>('connecting')
  const [activity, setActivity] = useState<Array<{ date: string; saves: number }> | null>(null)
  const [menuWorldId, setMenuWorldId] = useState<string | null>(null)
  const [busyWorldId, setBusyWorldId] = useState<string | null>(null)

  const loadBootstrap = useCallback(async () => {
    setConnection('connecting')
    try {
      const data = await api.getBootstrap()
      setWorlds(data.worlds || [])
      setConnection('online')
      setActiveWorldId((current) => current || data.worlds?.[0]?.id || null)
      if (data.project?.settings?.author_name) setAuthorName(data.project.settings.author_name)
      if (data.project?.settings?.theme) setDark(data.project.settings.theme === 'dark')
    } catch (err) {
      console.error('Could not reach the Talechemy backend:', err)
      setConnection('offline')
      setWorlds([])
    }
  }, [])

  const loadActivity = useCallback(async () => {
    try {
      setActivity(await api.getStudyActivity())
    } catch {
      setActivity(null)
    }
  }, [])

  useEffect(() => {
    loadBootstrap()
    loadActivity()
  }, [loadBootstrap, loadActivity])

  useEffect(() => {
    if (!notice) return
    const timeout = window.setTimeout(() => setNotice(''), 4200)
    return () => window.clearTimeout(timeout)
  }, [notice])

  const refreshActiveWorld = useCallback(async () => {
    if (!activeWorldId) return
    try {
      const detail = await api.getWorld(activeWorldId)
      setActiveWorldDetail(detail)
      setWorlds((current) => current.map((world) => (world.id === detail.id ? detail : world)))
    } catch (err) {
      console.error('Failed to refresh world detail:', err)
    }
  }, [activeWorldId])

  useEffect(() => {
    if (!activeWorldId) {
      setActiveWorldDetail(null)
      return
    }
    refreshActiveWorld()
  }, [activeWorldId, refreshActiveWorld])

  const displayWorlds = useMemo(() => worlds.map((world) => ({
    ...world,
    createdAt: new Date(world.created_at || 0).getTime(),
    updatedAt: new Date(world.last_edited || world.updated_at || 0).getTime(),
  })), [worlds])

  const shownWorlds = useMemo(() => {
    const result = displayWorlds.filter((world) => {
      const matchesFilter = filter === 'All worlds' || world.status === (filter === 'Drafts' ? 'Draft' : 'Completed')
      const matchesSearch = `${world.title} ${world.genre || ''}`.toLowerCase().includes(query.toLowerCase())
      return matchesFilter && matchesSearch
    })
    return result.sort((a, b) => {
      if (sort === 'Title A–Z') return a.title.localeCompare(b.title)
      if (sort === 'Oldest first') return a.createdAt - b.createdAt
      return b.updatedAt - a.updatedAt
    })
  }, [displayWorlds, filter, sort, query])

  const featuredWorld = shownWorlds[0] || null
  const writingDays = activity?.filter((day) => day.saves > 0).length || 0

  async function handleCreateWorld(data: any) {
    try {
      const payload: Record<string, any> = {
        title: data.title,
        genre: data.genre,
        writing_style: data.writingStyle,
        art_style: data.artStyle,
        description: data.description,
        first_spark: data.firstSpark,
        story_seed: data.storySeed,
        character_seed: data.characterSeed,
      }
      if (data.cover) {
        const upload = await api.uploadFile(data.cover)
        payload.cover_upload_id = upload.id
      }
      const created = await api.createWorld(payload)
      setWorlds((current) => [created, ...current])
      setActiveWorldId(created.id)
      setCreateOpen(false)
      setNotice(`World “${created.title}” is ready.`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'The world could not be created.')
    }
  }

  async function handleWorldAction(world: World, action: 'rename' | 'duplicate' | 'complete' | 'archive' | 'delete') {
    setMenuWorldId(null)
    setBusyWorldId(world.id)
    try {
      if (action === 'rename') {
        const next = window.prompt('Rename this world', world.title)
        if (!next?.trim()) return
        await api.updateWorld(world.id, { title: next.trim() })
        await loadBootstrap()
        setNotice('World renamed.')
      } else if (action === 'duplicate') {
        const copy = await api.duplicateWorld(world.id)
        setWorlds((current) => [copy, ...current])
        setNotice(`A copy of “${world.title}” was created.`)
      } else if (action === 'complete' || action === 'archive') {
        const status = action === 'complete' ? 'Completed' : 'Archived'
        await api.updateWorld(world.id, { status })
        setWorlds((current) => current.map((item) => (item.id === world.id ? { ...item, status } : item)))
        setNotice(`World marked ${status.toLowerCase()}.`)
      } else {
        if (!window.confirm(`Delete “${world.title}”? This cannot be undone.`)) return
        await api.deleteWorld(world.id)
        setWorlds((current) => current.filter((item) => item.id !== world.id))
        if (activeWorldId === world.id) {
          setActiveWorldId(null)
          setActiveWorldDetail(null)
        }
        setNotice('World deleted.')
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'That action could not be completed.')
    } finally {
      setBusyWorldId(null)
    }
  }

  function openWorldInStudio(world: World, navTarget: string) {
    setActiveWorldId(world.id)
    setActiveNav(navTarget)
    setNotice('')
  }

  const activeWorld = activeWorldDetail || worlds.find((world) => world.id === activeWorldId) || null

  return (
    <main className={`app-shell ${dark ? 'theme-dark' : ''}`}>
      <aside className="sidebar">
        <a className="brand" href="#home" aria-label="Talechemy home">
          <span className="brand-mark"><Feather size={19} strokeWidth={1.8} /></span>
          <span>talechemy</span><span className="brand-period">.</span>
        </a>
        <div className="workspace-label">YOUR WORKSPACE</div>
        <nav aria-label="Main navigation" className="side-nav">
          {navItems.map(({ label, icon: Icon }) => (
            <button
              key={label}
              className={`nav-link ${activeNav === label ? 'active' : ''}`}
              onClick={() => { setActiveNav(label); setNotice('') }}
            >
              <Icon size={17} strokeWidth={1.8} /><span>{label}</span>
              {label === 'My worlds' && <span className="nav-count">{worlds.length}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-rule" />
        <button className="nav-link quiet-link" onClick={() => setSettingsOpen(true)}>
          <Settings2 size={17} strokeWidth={1.8} /><span>Preferences & study</span>
        </button>
        <div className="sidebar-spacer" />
        <div className="sidebar-note">
          <span className="note-icon"><Sparkles size={16} /></span>
          <p><strong>A little goes a long way.</strong><br />Your stories are growing, one page at a time.</p>
          <span className="note-sparkle"><Sparkles size={14} aria-hidden="true" /></span>
        </div>
        <div className="profile-row">
          <div className="avatar">{authorName.charAt(0).toUpperCase() || 'S'}</div>
          <div className="profile-copy"><strong>{authorName}</strong><span>Local workspace</span></div>
          <button className="icon-button profile-more" aria-label="Open preferences" onClick={() => setSettingsOpen(true)}><MoreHorizontal size={19} /></button>
        </div>
      </aside>

      <section className="main-column" id="home">
        <header className="topbar">
          <div className="breadcrumb"><span>Workspace</span><ChevronRight size={14} /><strong>{activeNav}</strong></div>
          <div className="top-actions">
            <span className={`saved-state ${connection === 'offline' ? 'offline' : ''}`}>
              <span />
              {connection === 'connecting' ? 'Connecting to SQLite…' : connection === 'online' ? 'Saved in SQLite' : 'Backend offline'}
            </span>
            <button
              className="icon-button theme-toggle"
              onClick={() => setDark((value) => !value)}
              aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {dark ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <button
              className="help-button"
              onClick={() => setNotice('Open a world, then write in Manuscript. Changes save automatically to the local SQLite database.')}
            >
              <CircleHelp size={17} /><span>Help</span>
            </button>
            <button className="mobile-menu" aria-label="Open navigation"><Menu size={20} /></button>
          </div>
        </header>

        <div className="page-content">
          {activeNav === 'My worlds' ? (
            <>
              <div className="welcome-row">
                <div>
                  <div className="eyebrow">
                    <span className="eyebrow-line" />
                    {new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).toUpperCase()}
                  </div>
                  <h1>{greeting()}, {authorName.split(' ')[0]} <span className="wave"><Sparkles size={18} aria-hidden="true" /></span></h1>
                  <p className="intro">Your next favorite story is just a few words away.</p>
                </div>
                <button className="create-button" onClick={() => setCreateOpen(true)}><Plus size={18} /> Create a world</button>
              </div>

              {connection === 'offline' ? (
                <section className="empty-state">
                  <span><CircleHelp size={20} /></span>
                  <strong>The local backend is not running</strong>
                  <p>Start Flask with <code>python flask_app/server.py</code>, then retry.</p>
                  <button onClick={loadBootstrap}>Retry connection</button>
                </section>
              ) : featuredWorld ? (
                <section className="continue-card" aria-label="Continue writing spotlight">
                  {featuredWorld.cover_url ? (
                    <img className="continue-art" src={featuredWorld.cover_url} alt={`Cover art for ${featuredWorld.title}`} />
                  ) : (
                    <div className="continue-art cover-placeholder" aria-hidden="true">{featuredWorld.title.charAt(0).toUpperCase()}</div>
                  )}
                  <div className="continue-shade" />
                  <div className="continue-content">
                    <span className="spotlight-label"><span className="spot-dot" /> PICK UP WHERE YOU LEFT OFF</span>
                    <div className="continue-title-row">
                      <h2>{featuredWorld.title}</h2>
                      <span className="genre-chip">{featuredWorld.genre || 'Untitled world'}</span>
                    </div>
                    <p>{featuredWorld.description || 'No description yet.'}</p>
                    <div className="continue-meta">
                      <span><BookOpen size={15} /> Chapter {featuredWorld.last_chapter_number || 1} of {featuredWorld.chapter_count || 1}</span>
                      <span className="meta-divider" />
                      <span><Clock3 size={15} /> Edited {relativeDate(featuredWorld.last_edited || featuredWorld.updated_at)}</span>
                    </div>
                    <button className="continue-button" onClick={() => openWorldInStudio(featuredWorld, 'Manuscript')}>
                      Continue writing <ArrowUpRight size={16} />
                    </button>
                  </div>
                  <div className="progress-orbit" aria-label={`${featuredWorld.progress || 0} percent complete`}>
                    <svg viewBox="0 0 72 72">
                      <circle className="orbit-track" cx="36" cy="36" r="31" />
                      <circle className="orbit-progress" cx="36" cy="36" r="31" />
                    </svg>
                    <span><strong>{featuredWorld.progress || 0}</strong><small>%</small></span>
                  </div>
                  <span className="art-caption">{featuredWorld.art_style || 'Illustrated world'}</span>
                </section>
              ) : (
                <section className="empty-state">
                  <span><FolderHeart size={20} /></span>
                  <strong>No worlds yet</strong>
                  <p>Create your first world to start the story.</p>
                  <button onClick={() => setCreateOpen(true)}>Create a world</button>
                </section>
              )}

              <section className="library-section">
                <div className="section-heading">
                  <div>
                    <div className="section-kicker"><FolderHeart size={15} /> YOUR COLLECTION</div>
                    <h2>Your worlds <span className="world-total">{worlds.length}</span></h2>
                  </div>
                </div>
                <div className="library-toolbar">
                  <div className="filter-group" role="group" aria-label="Filter worlds">
                    {['All worlds', 'Drafts', 'Completed'].map((item) => (
                      <button key={item} className={`filter-pill ${filter === item ? 'selected' : ''}`} onClick={() => setFilter(item)}>
                        {item}{item === 'All worlds' && <span className="filter-count">{worlds.length}</span>}
                      </button>
                    ))}
                  </div>
                  <div className="toolbar-right">
                    <label className="search-field">
                      <Search size={15} /><span className="sr-only">Search worlds</span>
                      <input aria-label="Search worlds" placeholder="Find a world..." value={query} onChange={(event) => setQuery(event.target.value)} />
                    </label>
                    <label className="sort-field">
                      <ListFilter size={14} /><span className="sr-only">Sort worlds</span>
                      <select aria-label="Sort worlds" value={sort} onChange={(event) => setSort(event.target.value)}>
                        <option>Recently edited</option><option>Oldest first</option><option>Title A–Z</option>
                      </select>
                      <ChevronDown size={13} />
                    </label>
                  </div>
                </div>

                {connection === 'connecting' ? (
                  <div className="empty-state"><span><LoaderDots /></span><strong>Loading your worlds…</strong></div>
                ) : shownWorlds.length ? (
                  <div className="world-grid">
                    {shownWorlds.map((world) => (
                      <article className="world-card" key={world.id}>
                        <div className="world-cover">
                          {world.cover_url ? (
                            <img src={world.cover_url} alt={`Cover art for ${world.title}`} />
                          ) : (
                            <div className="cover-placeholder" aria-hidden="true">{world.title.charAt(0).toUpperCase()}</div>
                          )}
                          <span className={`status-tag ${world.status === 'Completed' ? 'complete' : ''}`}>
                            <span />{world.status}
                          </span>
                          <button
                            className="card-menu"
                            aria-label={`More options for ${world.title}`}
                            aria-expanded={menuWorldId === world.id}
                            onClick={() => setMenuWorldId(menuWorldId === world.id ? null : world.id)}
                          >
                            <MoreHorizontal size={18} />
                          </button>
                          {menuWorldId === world.id && (
                            <div className="world-menu">
                              <button onClick={() => handleWorldAction(world, 'rename')}>Rename</button>
                              <button onClick={() => handleWorldAction(world, 'duplicate')}><Copy size={12} /> Duplicate</button>
                              <button onClick={() => handleWorldAction(world, 'complete')}><Check size={12} /> Mark complete</button>
                              <button onClick={() => handleWorldAction(world, 'archive')}><Archive size={12} /> Archive</button>
                              <button className="danger" onClick={() => handleWorldAction(world, 'delete')}><Trash2 size={12} /> Delete</button>
                            </div>
                          )}
                        </div>
                        <div className="world-card-body">
                          <div className="world-card-title">
                            <h3>{world.title}</h3><span className="genre-label">{world.genre || 'Unsorted'}</span>
                          </div>
                          <p className="world-description">{world.description || 'No description yet.'}</p>
                          <div className="world-stats">
                            <span><FileText size={14} />{numberFormat.format(world.word_count || 0)} words</span>
                            <span><BookOpen size={14} />{world.chapter_count || 0} chapters</span>
                            <span><Users size={14} />{world.character_count || 0}</span>
                          </div>
                          <div className="card-footer">
                            <span className="edited-label"><Clock3 size={13} />{busyWorldId === world.id ? 'Saving…' : relativeDate(world.last_edited || world.updated_at)}</span>
                            <button className="open-world" onClick={() => openWorldInStudio(world, 'Manuscript')}>
                              Open world <ArrowUpRight size={14} />
                            </button>
                          </div>
                        </div>
                      </article>
                    ))}
                    <button className="add-world-card" onClick={() => setCreateOpen(true)}>
                      <span className="add-world-icon"><Plus size={22} /></span>
                      <strong>Make room for a new story</strong>
                      <span>Every world starts somewhere.</span>
                      <span className="add-world-link">Create a world <ArrowUpRight size={14} /></span>
                    </button>
                  </div>
                ) : (
                  <div className="empty-state">
                    <span><Filter size={20} /></span><strong>No worlds found</strong>
                    <p>Try another filter or search term.</p>
                    <button onClick={() => { setFilter('All worlds'); setQuery('') }}>Clear filters</button>
                  </div>
                )}
              </section>

              <section className="bottom-row">
                <article className="prompt-card">
                  <div className="prompt-top">
                    <span className="prompt-icon"><WandSparkles size={17} /></span>
                    <span className="prompt-label">A SPARK FOR LATER</span>
                  </div>
                  <p>What if the moon kept a library of every dream people forgot?</p>
                  <button className="prompt-action" onClick={() => setCreateOpen(true)}>Plant this seed <ArrowUpRight size={14} /></button>
                  <div className="prompt-orb orb-one" /><div className="prompt-orb orb-two" />
                </article>
                <article className="health-card">
                  <div className="health-title">
                    <span className="health-check"><Sparkles size={15} /></span>
                    <div><span className="prompt-label">YOUR STORY GARDEN</span><h3>{writingDays ? 'Growing beautifully' : 'A quiet beginning'}</h3></div>
                  </div>
                  <p>
                    {activity
                      ? <>You’ve saved manuscript pages on <strong>{writingDays} day{writingDays === 1 ? '' : 's'}</strong> this week.</>
                      : 'Writing activity will appear here after your first saved scene.'}
                  </p>
                  <div className="week-dots" aria-label={`${writingDays} writing days this week`}>
                    {(activity || Array.from({ length: 7 }, () => ({ date: '', saves: 0 }))).map((day, index) => (
                      <span key={day.date || index} className={day.saves > 0 ? 'filled' : ''} />
                    ))}
                  </div>
                  <div className="week-labels"><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span><span>S</span></div>
                </article>
              </section>
              <footer className="page-footer">
                <span>Made for the stories only you can tell.</span>
                <span>Take your time. <span className="footer-star"><Sparkles size={11} aria-hidden="true" /></span></span>
              </footer>
            </>
          ) : (
            <StudioWorkspace
              activeNav={activeNav}
              onBack={() => setActiveNav('My worlds')}
              world={activeWorld}
              onUpdateWorld={refreshActiveWorld}
            />
          )}
        </div>
      </section>

      {notice && (
        <div className="toast-note" role="status">
          <Sparkles size={16} />{notice}
          <button aria-label="Dismiss notification" onClick={() => setNotice('')}><X size={15} /></button>
        </div>
      )}
      {createOpen && <CreateWorldModal onClose={() => setCreateOpen(false)} onCreate={handleCreateWorld} />}
      {settingsOpen && <PreferencesModal onClose={() => setSettingsOpen(false)} onSaved={(name, theme) => { setAuthorName(name); setDark(theme === 'dark') }} />}
    </main>
  )
}

function LoaderDots() {
  return <Sparkles size={20} className="animate-pulse" aria-hidden="true" />
}

function CreateWorldModal({ onClose, onCreate }: { onClose: () => void; onCreate: (world: any) => Promise<void> }) {
  const [title, setTitle] = useState('')
  const [genre, setGenre] = useState('Fantasy')
  const [writingStyle, setWritingStyle] = useState('Lyrical')
  const [artStyle, setArtStyle] = useState('Watercolor storybook')
  const [description, setDescription] = useState('')
  const [firstSpark, setFirstSpark] = useState('')
  const [storySeed, setStorySeed] = useState('')
  const [characterSeed, setCharacterSeed] = useState('')
  const [cover, setCover] = useState<File | null>(null)
  const [saving, setSaving] = useState(false)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!title.trim()) return
    setSaving(true)
    await onCreate({ title: title.trim(), genre, writingStyle, artStyle, description: description.trim(), firstSpark, storySeed, characterSeed, cover })
    setSaving(false)
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section className="create-modal" role="dialog" aria-modal="true" aria-labelledby="create-title">
        <div className="modal-header">
          <span className="modal-symbol"><Sparkles size={18} /></span>
          <button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={19} /></button>
        </div>
        <span className="section-kicker">A BLANK PAGE, A THOUSAND POSSIBILITIES</span>
        <h2 id="create-title">Create a new world</h2>
        <p className="modal-description">Start with a small idea. The rest will find its way.</p>
        <form onSubmit={submit}>
          <label className="form-label">World name<input autoFocus required maxLength={48} placeholder="e.g. The City Beneath the Sea" value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          <label className="form-label">Genre
            <select value={genre} onChange={(event) => setGenre(event.target.value)}>
              <option>Fantasy</option><option>Magical realism</option><option>Romance</option><option>Mystery</option><option>Science fiction</option><option>Historical fiction</option><option>Contemporary</option><option>Other</option>
            </select>
          </label>
          <label className="form-label">Writing style<input value={writingStyle} onChange={(event) => setWritingStyle(event.target.value)} placeholder="Lyrical, spare, playful…" /></label>
          <label className="form-label">Art style<input value={artStyle} onChange={(event) => setArtStyle(event.target.value)} placeholder="Watercolor storybook" /></label>
          <label className="form-label">A little about this world<textarea rows={3} placeholder="What is this story about?" value={description} onChange={(event) => setDescription(event.target.value)} /></label>
          <label className="form-label optional-label">First spark <span>OPTIONAL</span><textarea rows={2} placeholder="A character, a question, a moment…" value={firstSpark} onChange={(event) => setFirstSpark(event.target.value)} /></label>
          <label className="form-label optional-label">Story seed <span>OPTIONAL</span><textarea rows={2} placeholder="The through-line you want to keep returning to…" value={storySeed} onChange={(event) => setStorySeed(event.target.value)} /></label>
          <label className="form-label optional-label">Character seed <span>OPTIONAL</span><input value={characterSeed} onChange={(event) => setCharacterSeed(event.target.value)} placeholder="Who lives here first?" /></label>
          <label className="form-label optional-label">Cover image <span>OPTIONAL</span><input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => setCover(event.target.files?.[0] || null)} /></label>
          <div className="modal-footer">
            <button type="button" className="cancel-button" onClick={onClose}>Maybe later</button>
            <button className="create-button modal-submit" type="submit" disabled={saving || !title.trim()}>
              <Plus size={17} /> {saving ? 'Creating…' : 'Create world'}
            </button>
          </div>
        </form>
      </section>
    </div>
  )
}

function PreferencesModal({ onClose, onSaved }: { onClose: () => void; onSaved: (name: string, theme: string) => void }) {
  const [settings, setSettings] = useState<Record<string, any>>({})
  const [metrics, setMetrics] = useState<any>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [rating, setRating] = useState({ satisfaction: 4, creative_control: 5, ai_helpfulness: 4, feedback: '' })

  useEffect(() => {
    api.getSettings().then(setSettings).catch((err) => setMessage(err.message))
    api.getStudyMetrics().then(setMetrics).catch(() => setMetrics(null))
  }, [])

  async function save() {
    setSaving(true)
    try {
      const updated = await api.updateSettings(settings)
      setSettings(updated)
      onSaved(updated.author_name || 'Story keeper', updated.theme || 'light')
      setMessage('Preferences saved.')
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Preferences could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  async function submitRating(event: React.FormEvent) {
    event.preventDefault()
    try {
      await api.saveRating(rating)
      setMessage('Study note saved. Thank you.')
      setMetrics(await api.getStudyMetrics())
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'The study note could not be saved.')
    }
  }

  const events = metrics?.events || []

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section className="create-modal" role="dialog" aria-modal="true" aria-labelledby="preferences-title">
        <div className="modal-header">
          <span className="modal-symbol"><Settings2 size={18} /></span>
          <button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={19} /></button>
        </div>
        <h2 id="preferences-title">Preferences & study</h2>
        <p className="modal-description">These choices are saved with your local workspace.</p>
        <div className="settings-form">
          <label className="form-label">Author name<input value={settings.author_name || ''} onChange={(event) => setSettings({ ...settings, author_name: event.target.value })} /></label>
          <label className="form-label">Theme
            <select value={settings.theme || 'light'} onChange={(event) => setSettings({ ...settings, theme: event.target.value })}>
              <option value="light">Light</option><option value="dark">Dark</option>
            </select>
          </label>
          <label className="form-label">Default genre<input value={settings.default_genre || ''} onChange={(event) => setSettings({ ...settings, default_genre: event.target.value })} /></label>
          <label className="settings-check"><input type="checkbox" checked={settings.autosave !== false} onChange={(event) => setSettings({ ...settings, autosave: event.target.checked })} /> Autosave manuscript edits</label>
          <label className="settings-check"><input type="checkbox" checked={settings.notifications !== false} onChange={(event) => setSettings({ ...settings, notifications: event.target.checked })} /> Show workspace notifications</label>
          <button className="create-button" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save preferences'}</button>
        </div>

        <div className="study-block">
          <span className="section-kicker">HUMAN-AI STUDY</span>
          <p>Writing events are recorded locally so the study export reflects what actually happened.</p>
          {events.length ? (
            <ul className="study-events">{events.slice(0, 6).map((event: any) => (
              <li key={`${event.feature}-${event.action}`}><strong>{event.feature}</strong> · {event.action} <span>{event.count}×</span></li>
            ))}</ul>
          ) : (
            <p className="muted">No writing events recorded yet.</p>
          )}
          <a className="studio-link" href="/api/study/export.csv" download>Download study CSV <ArrowUpRight size={13} /></a>
          <form className="study-form" onSubmit={submitRating}>
            <label className="form-label">Satisfaction (1–5)<input type="number" min={1} max={5} value={rating.satisfaction} onChange={(event) => setRating({ ...rating, satisfaction: Number(event.target.value) })} /></label>
            <label className="form-label">Creative control (1–5)<input type="number" min={1} max={5} value={rating.creative_control} onChange={(event) => setRating({ ...rating, creative_control: Number(event.target.value) })} /></label>
            <label className="form-label">Muse usefulness (1–5)<input type="number" min={1} max={5} value={rating.ai_helpfulness} onChange={(event) => setRating({ ...rating, ai_helpfulness: Number(event.target.value) })} /></label>
            <label className="form-label">Feedback<textarea rows={2} value={rating.feedback} onChange={(event) => setRating({ ...rating, feedback: event.target.value })} /></label>
            <button className="studio-outline" type="submit">Save study note</button>
          </form>
        </div>
        {message && <p className="settings-message">{message}</p>}
      </section>
    </div>
  )
}
