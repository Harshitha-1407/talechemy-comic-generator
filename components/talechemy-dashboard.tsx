'use client'

import { useEffect, useMemo, useState, useCallback } from 'react'
import { StudioWorkspace } from '@/components/studio-workspace'
import { api, World } from '@/lib/api'
import {
  BookOpen, ChevronDown, ChevronRight, CircleHelp, Clock3, Compass, Feather,
  FileText, Filter, FolderHeart, Grid2X2, Heart, Lightbulb, ListFilter, Menu,
  MoreHorizontal, Moon, Plus, Search, Settings2, Sparkles, Sun, WandSparkles,
  X, ArrowUpRight, Users, PanelsTopLeft,
} from 'lucide-react'

const fallbackWorlds: any[] = [
  { id: '1', title: 'The Whispering Woods', genre: 'Folk fantasy', description: 'A cartographer follows a map that redraws itself whenever the forest sleeps.', image: '/worlds/whispering-woods.png', status: 'Draft', words: '18.4k', chapters: 8, characters: 6, edited: '12 min ago', created: 3, progress: 68 },
  { id: '2', title: 'An Atlas of Elsewhere', genre: 'Magical realism', description: 'Every constellation is a place someone, somewhere, has forgotten.', image: '/worlds/atlas-of-elsewhere.png', status: 'Draft', words: '9.2k', chapters: 4, characters: 4, edited: 'Yesterday', created: 2, progress: 42 },
  { id: '3', title: 'Tidebound', genre: 'Coastal mystery', description: 'A lighthouse keeper receives letters from a ship lost at sea a century ago.', image: '/worlds/tidebound.png', status: 'Completed', words: '32.8k', chapters: 14, characters: 9, edited: '3 days ago', created: 1, progress: 100 },
]

const navItems = [
  { label: 'My worlds', icon: Grid2X2 },
  { label: 'Characters', icon: Users },
  { label: 'Manuscript', icon: BookOpen },
  { label: 'Comic studio', icon: PanelsTopLeft },
  { label: 'Insights & export', icon: Compass },
]

export function TalechemyDashboard() {
  const [worlds, setWorlds] = useState<any[]>(fallbackWorlds)
  const [activeWorldId, setActiveWorldId] = useState<string | null>(null)
  const [activeWorldDetail, setActiveWorldDetail] = useState<any | null>(null)
  const [filter, setFilter] = useState('All worlds')
  const [sort, setSort] = useState('Recently edited')
  const [query, setQuery] = useState('')
  const [dark, setDark] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [activeNav, setActiveNav] = useState('My worlds')
  const [notice, setNotice] = useState('')
  const [authorName, setAuthorName] = useState('Alex Morgan')

  const loadBootstrap = useCallback(async () => {
    try {
      const data = await api.getBootstrap()
      if (data && data.worlds && data.worlds.length > 0) {
        const formatted = data.worlds.map((w: any) => ({
          ...w,
          image: w.cover_url || '/worlds/whispering-woods.png',
          words: `${w.word_count || 0}`,
          chapters: w.chapter_count || 0,
          characters: w.character_count || 0,
          edited: w.last_edited ? new Date(w.last_edited).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'Recently',
          created: new Date(w.created_at || Date.now()).getTime(),
          progress: 50,
        }))
        setWorlds(formatted)
        if (!activeWorldId && formatted[0]?.id) {
          setActiveWorldId(formatted[0].id)
        }
      }
      if (data?.project?.settings?.author_name) {
        setAuthorName(data.project.settings.author_name)
      }
    } catch (err) {
      console.log('Connecting to local backend... Using offline cache until Flask server starts.')
    }
  }, [activeWorldId])

  useEffect(() => {
    loadBootstrap()
  }, [loadBootstrap])

  const refreshActiveWorld = useCallback(async () => {
    if (!activeWorldId) return
    try {
      const detail = await api.getWorld(activeWorldId)
      setActiveWorldDetail(detail)
    } catch (err) {
      console.error('Failed to refresh world detail:', err)
    }
  }, [activeWorldId])

  useEffect(() => {
    if (activeWorldId) {
      api.getWorld(activeWorldId).then((res) => {
        setActiveWorldDetail(res)
      }).catch(() => {})
    }
  }, [activeWorldId])

  const shownWorlds = useMemo(() => {
    const result = worlds.filter((world) => {
      const matchesFilter = filter === 'All worlds' || world.status === (filter === 'Drafts' ? 'Draft' : 'Completed')
      const matchesSearch = `${world.title} ${world.genre}`.toLowerCase().includes(query.toLowerCase())
      return matchesFilter && matchesSearch
    })
    return result.sort((a, b) => sort === 'Title A–Z' ? a.title.localeCompare(b.title) : sort === 'Oldest first' ? (a.created || 0) - (b.created || 0) : (b.created || 0) - (a.created || 0))
  }, [worlds, filter, sort, query])

  async function handleCreateWorld(newWorldData: any) {
    try {
      const created = await api.createWorld({
        title: newWorldData.title,
        genre: newWorldData.genre,
        description: newWorldData.description,
        first_spark: newWorldData.prompt,
      })
      setCreateOpen(false)
      setNotice(`World "${created.title}" created successfully!`)
      await loadBootstrap()
      setActiveWorldId(created.id)
    } catch (err) {
      console.error('Failed to create world via API:', err)
      setWorlds((current) => [{
        ...newWorldData,
        id: String(Date.now()),
        image: '/worlds/whispering-woods.png',
        status: 'Draft',
        words: '0',
        chapters: 0,
        characters: 0,
        edited: 'Just now',
        created: Date.now(),
        progress: 0,
      }, ...current])
      setFilter('All worlds')
      setCreateOpen(false)
      setNotice('Your new world is ready to take shape.')
    }
  }

  function openWorldInStudio(world: any, navTarget: string = 'Manuscript') {
    setActiveWorldId(world.id)
    setActiveNav(navTarget)
    setNotice(`Opening ${world.title}…`)
  }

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
            <button key={label} className={`nav-link ${activeNav === label ? 'active' : ''}`} onClick={() => { setActiveNav(label); setNotice('') }}>
              <Icon size={17} strokeWidth={1.8} /><span>{label}</span>{label === 'My worlds' && <span className="nav-count">{worlds.length}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-rule" />
        <button className="nav-link quiet-link" onClick={() => setNotice('Your inspiration shelf is waiting for a little magic.')}><Heart size={17} strokeWidth={1.8} /><span>Inspiration shelf</span></button>
        <button className="nav-link quiet-link" onClick={() => setNotice('Your preferences are all in one peaceful place.')}><Settings2 size={17} strokeWidth={1.8} /><span>Preferences</span></button>
        <div className="sidebar-spacer" />
        <div className="sidebar-note"><span className="note-icon"><Sparkles size={16} /></span><p><strong>A little goes a long way.</strong><br />Your stories are growing, one page at a time.</p><span className="note-sparkle"><Sparkles size={14} aria-hidden="true" /></span></div>
        <div className="profile-row"><div className="avatar">A</div><div className="profile-copy"><strong>{authorName}</strong><span>Free plan</span></div><button className="icon-button profile-more" aria-label="Profile options"><MoreHorizontal size={19} /></button></div>
      </aside>

      <section className="main-column" id="home">
        <header className="topbar">
          <div className="breadcrumb"><span>Workspace</span><ChevronRight size={14} /><strong>{activeNav}</strong></div>
          <div className="top-actions"><span className="saved-state"><span /> All changes saved</span><button className="icon-button theme-toggle" onClick={() => setDark(!dark)} aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button><button className="help-button" onClick={() => setNotice('Need a hand? Your creative guide is always here.') }><CircleHelp size={17} /><span>Help</span></button><button className="mobile-menu" aria-label="Open navigation"><Menu size={20} /></button></div>
        </header>

        <div className="page-content">
          {activeNav === 'My worlds' ? <>
          <div className="welcome-row"><div><div className="eyebrow"><span className="eyebrow-line" /> SATURDAY, NOVEMBER 28, 2026</div><h1>Good morning, {authorName.split(' ')[0]} <span className="wave"><Sparkles size={18} aria-hidden="true" /></span></h1><p className="intro">Your next favorite story is just a few words away.</p></div><button className="create-button" onClick={() => setCreateOpen(true)}><Plus size={18} /> Create a world</button></div>

          <section className="continue-card" aria-label="Continue writing spotlight">
            <img className="continue-art" src={worlds[0]?.image || '/worlds/whispering-woods.png'} alt="Watercolor illustration of a traveler in an enchanted forest" />
            <div className="continue-shade" />
            <div className="continue-content"><span className="spotlight-label"><span className="spot-dot" /> PICK UP WHERE YOU LEFT OFF</span><div className="continue-title-row"><h2>{worlds[0]?.title || 'A new story awaits'}</h2><span className="genre-chip">{worlds[0]?.genre || 'Untitled world'}</span></div><p>{worlds[0]?.description || 'Create your first world and let the story find its way.'}</p><div className="continue-meta"><span><BookOpen size={15} /> Chapter 1 of {worlds[0]?.chapters || 1}</span><span className="meta-divider" /><span><Clock3 size={15} /> Edited {worlds[0]?.edited || 'recently'}</span></div><button className="continue-button" onClick={() => openWorldInStudio(worlds[0] || fallbackWorlds[0], 'Manuscript')}>Continue writing <ArrowUpRight size={16} /></button></div>
            <div className="progress-orbit" aria-label="68 percent complete"><svg viewBox="0 0 72 72"><circle className="orbit-track" cx="36" cy="36" r="31"/><circle className="orbit-progress" cx="36" cy="36" r="31"/></svg><span><strong>68</strong><small>%</small></span></div>
            <span className="art-caption">A map that remembers</span>
          </section>

          <section className="library-section">
            <div className="section-heading"><div><div className="section-kicker"><FolderHeart size={15} /> YOUR COLLECTION</div><h2>Your worlds <span className="world-total">{worlds.length}</span></h2></div><button className="text-action" onClick={() => setNotice('You’re viewing every story in your collection.')}>View all <ArrowUpRight size={15} /></button></div>
            <div className="library-toolbar"><div className="filter-group" role="group" aria-label="Filter worlds">{['All worlds', 'Drafts', 'Completed'].map((item) => <button key={item} className={`filter-pill ${filter === item ? 'selected' : ''}`} onClick={() => setFilter(item)}>{item}{item === 'All worlds' && <span className="filter-count">{worlds.length}</span>}</button>)}</div><div className="toolbar-right"><label className="search-field"><Search size={15} /><span className="sr-only">Search worlds</span><input aria-label="Search worlds" placeholder="Find a world..." value={query} onChange={(event) => setQuery(event.target.value)} /></label><label className="sort-field"><ListFilter size={14} /><span className="sr-only">Sort worlds</span><select aria-label="Sort worlds" value={sort} onChange={(event) => setSort(event.target.value)}><option>Recently edited</option><option>Oldest first</option><option>Title A–Z</option></select><ChevronDown size={13} /></label></div></div>

            {shownWorlds.length ? <div className="world-grid">{shownWorlds.map((world) => <article className="world-card" key={world.id}><div className="world-cover"><img src={world.image} alt={`Cover art for ${world.title}`} /><span className={`status-tag ${world.status === 'Completed' ? 'complete' : ''}`}><span />{world.status}</span><button className="card-menu" aria-label={`More options for ${world.title}`} onClick={async () => { const next = window.prompt('Rename this world', world.title); if (next?.trim()) { try { await api.updateWorld(world.id, { title: next.trim() }); loadBootstrap() } catch { setWorlds((curr) => curr.map((w) => w.id === world.id ? { ...w, title: next.trim() } : w)) } } }}><MoreHorizontal size={18} /></button></div><div className="world-card-body"><div className="world-card-title"><h3>{world.title}</h3><span className="genre-label">{world.genre}</span></div><p className="world-description">{world.description}</p><div className="world-stats"><span><FileText size={14} />{world.words}</span><span><BookOpen size={14} />{world.chapters} chapters</span><span><Users size={14} />{world.characters}</span></div><div className="card-footer"><span className="edited-label"><Clock3 size={13} />{world.edited}</span><button className="open-world" onClick={() => openWorldInStudio(world, 'Manuscript')}>Open world <ArrowUpRight size={14} /></button></div></div></article>)}<button className="add-world-card" onClick={() => setCreateOpen(true)}><span className="add-world-icon"><Plus size={22} /></span><strong>Make room for a new story</strong><span>Every world starts somewhere.</span><span className="add-world-link">Create a world <ArrowUpRight size={14} /></span></button></div> : <div className="empty-state"><span><Filter size={20} /></span><strong>No worlds found</strong><p>Try another filter or search term.</p><button onClick={() => { setFilter('All worlds'); setQuery('') }}>Clear filters</button></div>}
          </section>

          <section className="bottom-row"><article className="prompt-card"><div className="prompt-top"><span className="prompt-icon"><WandSparkles size={17} /></span><span className="prompt-label">A SPARK FOR LATER</span><button className="icon-button prompt-more" aria-label="More prompt options"><MoreHorizontal size={18} /></button></div><p>What if the moon kept a library of every dream people forgot?</p><button className="prompt-action" onClick={() => { setCreateOpen(true); setNotice('A new world can begin with this spark.') }}>Plant this seed <ArrowUpRight size={14} /></button><div className="prompt-orb orb-one"/><div className="prompt-orb orb-two"/></article><article className="health-card"><div className="health-title"><span className="health-check"><Sparkles size={15} /></span><div><span className="prompt-label">YOUR STORY GARDEN</span><h3>Growing beautifully</h3></div><button className="icon-button health-more" aria-label="Story insights"><MoreHorizontal size={18} /></button></div><p>You’ve shown up for your stories <strong>4 days this week.</strong> Keep following that thread.</p><div className="week-dots" aria-label="Four writing days this week"><span className="filled"/><span className="filled"/><span/><span className="filled"/><span className="filled"/><span/><span/></div><div className="week-labels"><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span><span>S</span></div></article></section>
          <footer className="page-footer"><span>Made for the stories only you can tell.</span><span>Take your time. <span className="footer-star"><Sparkles size={11} aria-hidden="true" /></span></span></footer>
          </> : <StudioWorkspace activeNav={activeNav} onBack={() => setActiveNav('My worlds')} world={activeWorldDetail || worlds.find((w) => w.id === activeWorldId) || fallbackWorlds[0]} onUpdateWorld={refreshActiveWorld} />}
        </div>
      </section>

      {notice && <div className="toast-note" role="status"><Sparkles size={16} />{notice}<button aria-label="Dismiss notification" onClick={() => setNotice('')}><X size={15}/></button></div>}
      {createOpen && <CreateWorldModal onClose={() => setCreateOpen(false)} onCreate={handleCreateWorld} />}
    </main>
  )
}

function CreateWorldModal({ onClose, onCreate }: { onClose: () => void; onCreate: (world: any) => void }) {
  const [title, setTitle] = useState('')
  const [genre, setGenre] = useState('Fantasy')
  const [description, setDescription] = useState('')
  const [prompt, setPrompt] = useState('')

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
        <form onSubmit={(event) => {
          event.preventDefault()
          if (title.trim()) onCreate({ title: title.trim(), genre, description: description.trim() || 'A new story is just beginning to unfold.', prompt })
        }}>
          <label className="form-label">
            World name
            <input autoFocus required maxLength={48} placeholder="e.g. The City Beneath the Sea" value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <label className="form-label">
            Genre
            <select value={genre} onChange={(event) => setGenre(event.target.value)}>
              <option>Fantasy</option>
              <option>Magical realism</option>
              <option>Romance</option>
              <option>Mystery</option>
              <option>Science fiction</option>
              <option>Historical fiction</option>
              <option>Other</option>
            </select>
          </label>
          <label className="form-label">
            A little about this world
            <textarea rows={3} placeholder="What is this story about?" value={description} onChange={(event) => setDescription(event.target.value)} />
          </label>
          <label className="form-label optional-label">
            A first spark <span>OPTIONAL</span>
            <textarea rows={2} placeholder="A character, a question, a moment…" value={prompt} onChange={(event) => setPrompt(event.target.value)} />
          </label>
          <div className="modal-footer">
            <button type="button" className="cancel-button" onClick={onClose}>Maybe later</button>
            <button className="create-button modal-submit" type="submit" disabled={!title.trim()}><Plus size={17} /> Create world</button>
          </div>
        </form>
      </section>
    </div>
  )
}
