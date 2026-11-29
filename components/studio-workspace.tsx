'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { CharacterQuickCreate } from '@/components/character-quick-create'
import { CharacterVisualCustomizer } from '@/components/character-visual-customizer'
import { api, Chapter, Character, Panel, Relationship, Scene, World } from '@/lib/api'
import {
  ArrowLeft, ArrowRight, BookOpen, Check, ChevronDown, Clock3, Download,
  Feather, Lightbulb, Loader2, MessageCircle, MoreHorizontal, PanelTop,
  Plus, RefreshCw, Sparkles, WandSparkles, X,
} from 'lucide-react'

export interface StudioWorkspaceProps {
  activeNav: string
  onBack: () => void
  world?: World | null
  onUpdateWorld?: () => void
}

const MUSE_TOOLS = [
  'Brainstorm', 'Plot alternatives', 'Twist', 'Conflict', 'Dialogue',
  'Continue scene', 'Rewrite selection', 'Improve description',
  'Summarize chapter', 'Scene description', 'Character help',
  'Relationship progression',
]

function trackEvent(feature: string, action: string, payload: Record<string, any> = {}, duration_ms = 0) {
  void api.track(feature, action, payload, duration_ms).catch(() => {})
}

function messageOf(err: unknown) {
  return err instanceof Error ? err.message : 'Something went wrong.'
}

export function StudioWorkspace({ activeNav, onBack, world, onUpdateWorld }: StudioWorkspaceProps) {
  if (activeNav === 'Characters') return <CharacterStudio onBack={onBack} world={world} onUpdateWorld={onUpdateWorld} />
  if (activeNav === 'Manuscript') return <ManuscriptStudio onBack={onBack} world={world} onUpdateWorld={onUpdateWorld} />
  if (activeNav === 'Comic studio') return <ComicStudio onBack={onBack} world={world} onUpdateWorld={onUpdateWorld} />
  return <InsightsStudio onBack={onBack} world={world} />
}

function StudioHeader({
  eyebrow, title, detail, onBack, action, onAction,
}: {
  eyebrow: string
  title: string
  detail: string
  onBack: () => void
  action?: string
  onAction?: () => void | Promise<void>
}) {
  return (
    <>
      <button className="studio-back" onClick={onBack}><ArrowLeft size={15} /> All worlds</button>
      <div className="studio-heading">
        <div>
          <div className="section-kicker"><Sparkles size={14} /> {eyebrow}</div>
          <h1>{title}</h1>
          <p>{detail}</p>
        </div>
        {action && <button className="create-button" onClick={() => void onAction?.()}><Plus size={17} /> {action}</button>}
      </div>
    </>
  )
}

function EmptyStudio({
  eyebrow, title, detail, onBack, message, action,
}: {
  eyebrow: string
  title: string
  detail: string
  onBack: () => void
  message: string
  action?: string
}) {
  return (
    <div className="studio-screen">
      <StudioHeader eyebrow={eyebrow} title={title} detail={detail} onBack={onBack} />
      <div className="empty-state">
        <span><Feather size={20} /></span>
        <strong>Nothing here yet</strong>
        <p>{message}</p>
        {action && <span>{action}</span>}
      </div>
    </div>
  )
}

function CharacterStudio({
  onBack, world, onUpdateWorld,
}: {
  onBack: () => void
  world?: World | null
  onUpdateWorld?: () => void
}) {
  const [tab, setTab] = useState('Dossier')
  const [selectedCharId, setSelectedCharId] = useState<string | null>(null)
  const [quickCreate, setQuickCreate] = useState(false)
  const [message, setMessage] = useState('')
  const [bondForm, setBondForm] = useState({ from: '', to: '', type: 'Ally', notes: '' })

  const characters: Character[] = world?.characters || []
  const activeChar = characters.find((item) => item.id === selectedCharId) || characters[0] || null
  const relationships: Relationship[] = world?.relationships || []

  useEffect(() => {
    if (!characters.some((item) => item.id === selectedCharId)) {
      setSelectedCharId(characters[0]?.id || null)
    }
  }, [characters, selectedCharId])

  async function handleSaveVisual(visual: any) {
    if (!activeChar) return
    try {
      await api.updateCharacter(activeChar.id, { visual })
      onUpdateWorld?.()
      setMessage('Character look saved.')
    } catch (err) {
      setMessage(messageOf(err))
    }
  }

  async function handleCreateBond(event: React.FormEvent) {
    event.preventDefault()
    if (!world?.id || !bondForm.from || !bondForm.to || bondForm.from === bondForm.to) {
      setMessage('Choose two different characters.')
      return
    }
    try {
      await api.createRelationship(world.id, {
        from_character_id: bondForm.from,
        to_character_id: bondForm.to,
        relationship_type: bondForm.type,
        notes: bondForm.notes,
      })
      setBondForm({ from: '', to: '', type: 'Ally', notes: '' })
      onUpdateWorld?.()
      setMessage('Relationship saved.')
      trackEvent('characters', 'relationship_create', { world_id: world.id })
    } catch (err) {
      setMessage(messageOf(err))
    }
  }

  if (!world) {
    return (
      <EmptyStudio
        eyebrow="THE CAST"
        title="Every story has a heartbeat."
        detail="Character notes and visual references stay tied to a world."
        onBack={onBack}
        message="Open a world from My worlds before building its cast."
      />
    )
  }

  return (
    <div className="studio-screen">
      <StudioHeader
        eyebrow={`THE CAST · ${world.title.toUpperCase()}`}
        title="Every story has a heartbeat."
        detail="Meet the people who make this world feel alive."
        onBack={onBack}
        action="Add character"
        onAction={() => setQuickCreate(true)}
      />
      <div className="studio-tabs">
        {['Dossier', 'Visual style', 'Relationships', 'Consistency'].map((item) => (
          <button key={item} className={tab === item ? 'selected' : ''} onClick={() => setTab(item)}>{item}</button>
        ))}
      </div>
      {message && <p className="studio-message">{message}</p>}

      {tab === 'Visual style' ? (
        activeChar ? <CharacterVisualCustomizer key={activeChar.id} character={activeChar} onSave={handleSaveVisual} /> : (
          <div className="empty-state"><span><Feather size={20} /></span><strong>No character selected</strong><p>Add a character to customize their look.</p></div>
        )
      ) : tab === 'Relationships' ? (
        <div className="relationship-layout">
          <article className="studio-card bond-card">
            <div className="section-kicker">BOND WEB</div>
            <h2>How they find one another</h2>
            {relationships.length ? relationships.map((rel) => {
              const first = characters.find((item) => item.id === rel.from_character_id)?.name || 'Unknown character'
              const second = characters.find((item) => item.id === rel.to_character_id)?.name || 'Unknown character'
              return (
                <div className="bond-row expanded" key={rel.id}>
                  <span className="bond-avatar">{first.charAt(0)}</span>
                  <span className="bond-names">
                    <strong>{first} <span>↔</span> {second}</strong>
                    <small>{rel.relationship_type}<em>{rel.notes || 'No notes recorded.'}</em></small>
                  </span>
                </div>
              )
            }) : <p className="muted">No relationships recorded yet.</p>}
          </article>
          <aside className="studio-card soft-card">
            <span className="soft-symbol"><Sparkles size={18} /></span>
            <h3>Stories are made of connection.</h3>
            <p>Record a bond when it matters to the story. You can add detail later.</p>
            {characters.length > 1 ? (
              <form className="bond-form" onSubmit={handleCreateBond}>
                <label className="form-label">From
                  <select value={bondForm.from} onChange={(event) => setBondForm({ ...bondForm, from: event.target.value })}>
                    <option value="">Choose…</option>
                    {characters.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
                <label className="form-label">To
                  <select value={bondForm.to} onChange={(event) => setBondForm({ ...bondForm, to: event.target.value })}>
                    <option value="">Choose…</option>
                    {characters.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
                <label className="form-label">Bond<input value={bondForm.type} onChange={(event) => setBondForm({ ...bondForm, type: event.target.value })} /></label>
                <label className="form-label">Notes<textarea rows={2} value={bondForm.notes} onChange={(event) => setBondForm({ ...bondForm, notes: event.target.value })} /></label>
                <button className="studio-outline" type="submit"><Plus size={13} /> Add relationship</button>
              </form>
            ) : <p className="muted">Add at least two characters to record a relationship.</p>}
          </aside>
        </div>
      ) : !activeChar ? (
        <div className="empty-state">
          <span><Feather size={20} /></span>
          <strong>No characters yet</strong>
          <p>Add the first person who lives in this world.</p>
          <button onClick={() => setQuickCreate(true)}>Add character</button>
        </div>
      ) : (
        <div className="character-layout">
          <article className="character-portrait">
            {activeChar.portrait_url ? (
              <img src={activeChar.portrait_url} alt={`Portrait of ${activeChar.name}`} />
            ) : (
              <div className="portrait-placeholder" aria-hidden="true">{activeChar.name.charAt(0).toUpperCase()}</div>
            )}
            <span className="portrait-initial">{activeChar.name.charAt(0).toUpperCase()}</span>
            <span className="character-name">{activeChar.name}</span>
            <span className="character-role">{(activeChar.role || 'Character').toUpperCase()}</span>
          </article>
          <article className="studio-card dossier-card">
            {characters.length > 1 && (
              <div className="character-switcher">
                {characters.map((item) => (
                  <button key={item.id} className={`filter-pill ${activeChar.id === item.id ? 'selected' : ''}`} onClick={() => setSelectedCharId(item.id)}>{item.name}</button>
                ))}
              </div>
            )}
            <div className="dossier-top">
              <div>
                <span className="section-kicker">CHARACTER DOSSIER</span>
                <h2>{activeChar.name} {activeChar.age ? <span className="age-tag">{activeChar.age}</span> : null}</h2>
                <p>{activeChar.role || 'A character in this world.'}</p>
              </div>
              <button className="icon-button" aria-label="Character options" onClick={() => setTab('Visual style')}><MoreHorizontal size={18} /></button>
            </div>
            {tab === 'Consistency' ? (
              <div className="consistency-report">
                <span className="section-kicker">DOCUMENTED TRAITS</span>
                {[
                  ['Appearance', activeChar.appearance], ['Personality', activeChar.personality],
                  ['Motivation', activeChar.motivation], ['Goals', activeChar.goals],
                ].map(([label, value]) => (
                  <div className="consistency-row" key={label}>
                    <strong>{label}</strong>
                    <span className={value ? 'filled' : ''}>{value ? 'Documented' : 'Not documented yet'}</span>
                  </div>
                ))}
                <p className="muted">Consistency here reflects the details you have saved, not an automated judgement of the writing.</p>
              </div>
            ) : (
              <div className="trait-grid">
                {[
                  ['Appearance', activeChar.appearance], ['Personality', activeChar.personality],
                  ['Motivation', activeChar.motivation], ['Background', activeChar.background],
                  ['Strengths', activeChar.strengths], ['A secret', activeChar.secrets],
                ].map(([label, value]) => (
                  <div className="trait-cell" key={label}>
                    <span>{label}</span>
                    <p>{value || 'Not documented yet.'}</p>
                  </div>
                ))}
              </div>
            )}
            <button className="studio-outline" onClick={() => setTab('Visual style')}>Customize look & style <ArrowRight size={14} /></button>
          </article>
        </div>
      )}
      <CharacterQuickCreate
        open={quickCreate}
        onClose={() => setQuickCreate(false)}
        worldId={world.id}
        worldArtStyle={world.art_style}
        onCreated={() => { onUpdateWorld?.(); setMessage('Character added to the cast.') }}
      />
    </div>
  )
}

function ManuscriptStudio({
  onBack, world, onUpdateWorld,
}: {
  onBack: () => void
  world?: World | null
  onUpdateWorld?: () => void
}) {
  const chapters: Chapter[] = world?.chapters || []
  const allScenes: Scene[] = chapters.flatMap((chapter) => chapter.scenes || [])
  const sceneIds = allScenes.map((scene) => scene.id).join(',')

  const [activeSceneId, setActiveSceneId] = useState<string | null>(allScenes[0]?.id || null)
  const currentScene = allScenes.find((scene) => scene.id === activeSceneId) || allScenes[0] || null
  const [text, setText] = useState('')
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'failed'>('saved')
  const [notice, setNotice] = useState('')
  const [selectedPassage, setSelectedPassage] = useState('')
  const [tool, setTool] = useState('Brainstorm')
  const [workshop, setWorkshop] = useState(false)
  const [suggestion, setSuggestion] = useState<any | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiError, setAiError] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [versions, setVersions] = useState<any[]>([])

  const saveTimeoutRef = useRef<number | null>(null)

  useEffect(() => {
    setActiveSceneId((current) => (current && sceneIds.split(',').includes(current) ? current : sceneIds.split(',')[0] || null))
  }, [sceneIds])

  useEffect(() => {
    if (saveTimeoutRef.current) window.clearTimeout(saveTimeoutRef.current)
    setText(currentScene?.content || '')
    setSelectedPassage('')
    setSuggestion(null)
    setAiError('')
    setSaveStatus('saved')
  }, [currentScene?.id])

  useEffect(() => () => {
    if (saveTimeoutRef.current) window.clearTimeout(saveTimeoutRef.current)
  }, [])

  const loadVersions = useCallback(async () => {
    if (!currentScene?.id) return setVersions([])
    try {
      setVersions(await api.getSceneVersions(currentScene.id))
    } catch {
      setVersions([])
    }
  }, [currentScene?.id])

  useEffect(() => {
    if (historyOpen) loadVersions()
  }, [historyOpen, loadVersions])

  function handleTextChange(value: string) {
    setText(value)
    if (!currentScene?.id || !world?.id) return
    setSaveStatus('saving')
    if (saveTimeoutRef.current) window.clearTimeout(saveTimeoutRef.current)
    saveTimeoutRef.current = window.setTimeout(async () => {
      const started = Date.now()
      try {
        await api.updateScene(currentScene.id, { content: value })
        setSaveStatus('saved')
        onUpdateWorld?.()
        trackEvent('manuscript', 'save', {
          world_id: world.id, scene_id: currentScene.id,
          word_count: (value.match(/[\p{L}\p{N}’'-]+/gu) || []).length,
        }, Date.now() - started)
      } catch (err) {
        setSaveStatus('failed')
        setNotice(messageOf(err))
      }
    }, 800)
  }

  async function handleAddChapter() {
    if (!world?.id) return
    const title = window.prompt('Chapter title:', `Chapter ${chapters.length + 1}`)
    if (!title?.trim()) return
    try {
      await api.createChapter(world.id, title.trim())
      onUpdateWorld?.()
      trackEvent('manuscript', 'chapter_create', { world_id: world.id })
    } catch (err) {
      setNotice(messageOf(err))
    }
  }

  async function handleAddScene(chapterId: string) {
    const title = window.prompt('Scene title:', 'New scene')
    if (!title?.trim()) return
    try {
      const created = await api.createScene(chapterId, title.trim())
      setActiveSceneId(created.id)
      onUpdateWorld?.()
      trackEvent('manuscript', 'scene_create', { world_id: world?.id, scene_id: created.id })
    } catch (err) {
      setNotice(messageOf(err))
    }
  }

  async function requestSuggestions() {
    if (!world?.id || !currentScene?.id) {
      setNotice('Add a scene before inviting the Muse.')
      return
    }
    const started = Date.now()
    setAiBusy(true)
    setAiError('')
    try {
      const result = await api.requestSuggestion({
        feature: tool,
        world_id: world.id,
        scene_id: currentScene.id,
        selection: selectedPassage || text,
      })
      setSuggestion({ ...result, index: 0, decision: null })
      trackEvent('muse', 'request', { world_id: world.id, scene_id: currentScene.id, feature: tool, suggestion_id: result.id }, Date.now() - started)
    } catch (err) {
      setAiError(messageOf(err))
    } finally {
      setAiBusy(false)
    }
  }

  async function regenerateSuggestions() {
    if (!suggestion?.id) return
    setAiBusy(true)
    setAiError('')
    try {
      const updated = await api.regenerateSuggestion(suggestion.id)
      setSuggestion({ ...suggestion, options: updated.options, index: 0, decision: null })
      trackEvent('muse', 'regenerate', { suggestion_id: suggestion.id, world_id: world?.id })
    } catch (err) {
      setAiError(messageOf(err))
    } finally {
      setAiBusy(false)
    }
  }

  async function decideSuggestion(decision: 'accepted' | 'edited' | 'rejected') {
    if (!suggestion?.id || !world?.id || !currentScene?.id) return
    let chosen = suggestion.options[suggestion.index]?.text || ''
    if (decision === 'edited') {
      const edited = window.prompt('Edit this idea. Your original text stays in version history.', chosen)
      if (edited === null) return
      chosen = edited.trim()
      if (!chosen) return setNotice('The edited idea cannot be empty.')
    }
    if (decision === 'accepted' && !window.confirm('Add this idea to the scene? The original text stays in version history.')) return
    if (decision === 'rejected' && !window.confirm('Reject these suggestions? Your writing will not change.')) return
    try {
      const updated = await api.decideSuggestion(suggestion.id, decision, chosen)
      if (decision !== 'rejected') {
        const original = currentScene.content || ''
        const next = original ? `${original.trimEnd()}\n\n${chosen}` : chosen
        await api.updateScene(currentScene.id, { content: next })
        setText(next)
        onUpdateWorld?.()
      }
      setSuggestion({ ...suggestion, decision: updated.decision, chosenText: updated.chosen_text })
      setNotice(decision === 'rejected' ? 'Suggestion rejected. Your writing was not changed.' : 'Idea added. Your earlier text is in scene history.')
      trackEvent('muse', decision, { suggestion_id: suggestion.id, world_id: world.id, scene_id: currentScene.id })
    } catch (err) {
      setNotice(messageOf(err))
    }
  }

  async function restoreVersion(versionId: string) {
    if (!currentScene?.id || !window.confirm('Replace the current scene text with this saved version?')) return
    try {
      const restored = await api.restoreSceneVersion(currentScene.id, versionId)
      setText(restored.content)
      onUpdateWorld?.()
      loadVersions()
      setNotice('Scene version restored. The current text was saved first.')
    } catch (err) {
      setNotice(messageOf(err))
    }
  }

  const wordCount = (text.match(/[\p{L}\p{N}’'-]+/gu) || []).length
  const readTime = Math.max(1, Math.ceil(wordCount / 200))
  const chapterOfScene = chapters.find((chapter) => chapter.scenes.some((scene) => scene.id === currentScene?.id))

  if (!world) {
    return (
      <EmptyStudio
        eyebrow="THE MANUSCRIPT"
        title="Make room for the words."
        detail="A quiet place to follow the thread wherever it leads."
        onBack={onBack}
        message="Open a world from My worlds to start writing."
      />
    )
  }

  return (
    <div className="studio-screen manuscript-screen">
      <StudioHeader
        eyebrow={`THE MANUSCRIPT · ${world.title.toUpperCase()}`}
        title="Make room for the words."
        detail="A quiet place to follow the thread wherever it leads. Autosave snapshots your progress."
        onBack={onBack}
        action="New scene"
        onAction={() => (chapters[0]?.id ? handleAddScene(chapters[0].id) : handleAddChapter())}
      />
      {notice && <p className="studio-message">{notice}</p>}
      <div className="manuscript-layout">
        <aside className="scene-tree studio-card">
          <div className="tree-header">
            <span className="section-kicker">CONTENTS</span>
            <button className="icon-button" aria-label="Add chapter" onClick={handleAddChapter}><Plus size={16} /></button>
          </div>
          {chapters.length ? chapters.map((chapter) => (
            <div key={chapter.id} style={{ marginBottom: '8px' }}>
              <button className="chapter-row" onClick={() => handleAddScene(chapter.id)}>
                <ChevronDown size={13} /><strong>{chapter.title}</strong>
                <span>{chapter.scenes.reduce((sum, scene) => sum + (scene.word_count || 0), 0).toLocaleString()}</span>
              </button>
              {chapter.scenes.map((scene) => (
                <button
                  key={scene.id}
                  className={`scene-row ${currentScene?.id === scene.id ? 'active' : ''}`}
                  onClick={() => setActiveSceneId(scene.id)}
                >
                  <span className="scene-dot" />{scene.title}<span>{scene.word_count || 0}</span>
                </button>
              ))}
            </div>
          )) : <p className="muted">No chapters yet. Add one to begin.</p>}
          <button className="scene-add" onClick={() => (chapters[0]?.id ? handleAddScene(chapters[0].id) : handleAddChapter())}>
            <Plus size={14} /> Add a scene
          </button>
          <div className="tree-footer">
            <span>{chapters.length} chapters · {allScenes.length} scenes</span>
            <span>{numberLabel(world.word_count || 0)} words</span>
          </div>
        </aside>

        <article className="manuscript-editor">
          {!currentScene ? (
            <div className="empty-state">
              <span><BookOpen size={20} /></span><strong>No scene selected</strong>
              <p>Create a chapter and scene to start the manuscript.</p>
              <button onClick={handleAddChapter}>Add a chapter</button>
            </div>
          ) : (
            <>
              <div className="editor-toolbar">
                <div>
                  <span className="editor-chapter">{(chapterOfScene?.title || 'Untitled chapter').toUpperCase()}</span>
                  <span className="editor-separator">/</span>
                  <span className="editor-scene">{currentScene.title}</span>
                </div>
                <button className="studio-link" onClick={() => setHistoryOpen(!historyOpen)}>
                  <Clock3 size={13} /> {historyOpen ? 'Hide history' : 'Scene history'}
                </button>
                <span className="saved-indicator">
                  {saveStatus === 'saving' ? <><Loader2 size={13} className="animate-spin" /> Saving…</> : saveStatus === 'failed' ? 'Save failed' : <><Check size={13} /> Saved to SQLite</>}
                </span>
              </div>
              {historyOpen && (
                <div className="version-drawer">
                  <span className="section-kicker">PREVIOUS VERSIONS</span>
                  {versions.length ? versions.map((version) => (
                    <button key={version.id} onClick={() => restoreVersion(version.id)}>
                      <span>{new Date(version.created_at).toLocaleString()}</span>
                      <small>{version.character_count || 0} characters</small>
                      <RefreshCw size={13} />
                    </button>
                  )) : <p className="muted">No earlier versions saved for this scene yet.</p>}
                </div>
              )}
              <div className="editor-paper">
                <span className="editor-overline">{world.title.toUpperCase()}</span>
                <h2>{currentScene.title}</h2>
                <span className="editor-count">{wordCount} words · {readTime} min read</span>
                <textarea
                  aria-label="Scene manuscript"
                  value={text}
                  onChange={(event) => handleTextChange(event.target.value)}
                  onSelect={(event) => {
                    const target = event.target as HTMLTextAreaElement
                    const selected = target.value.substring(target.selectionStart, target.selectionEnd)
                    if (selected.trim()) setSelectedPassage(selected)
                  }}
                />
                <div className="selection-prompt">
                  <Sparkles size={14} />
                  <span>{selectedPassage ? `Selected passage: “${selectedPassage.slice(0, 32)}…”` : 'Select a passage to invite a little inspiration.'}</span>
                  <button onClick={() => setWorkshop(!workshop)}>Open the Muse <ArrowRight size={13} /></button>
                </div>
              </div>
              <div className="editor-bottom">
                <span><Clock3 size={13} /> Last edited {relativeDate(currentScene.updated_at)}</span>
                <span>Words are yours. Always.</span>
              </div>
            </>
          )}
        </article>

        <aside className="context-rail">
          <div className="rail-title">
            <span className="section-kicker">SCENE CONTEXT</span>
            <button className="icon-button" aria-label="Scene history" onClick={() => setHistoryOpen(!historyOpen)}><MoreHorizontal size={17} /></button>
          </div>
          {world.characters?.length ? world.characters.slice(0, 3).map((character) => (
            <div className="rail-card" key={character.id}>
              <span className="rail-icon lavender"><Feather size={15} /></span>
              <strong>{character.name}</strong>
              <p>{character.appearance || character.personality || 'No visual details recorded yet.'}</p>
              <span className="rail-tag">{character.role || 'CHARACTER'}</span>
            </div>
          )) : <div className="rail-card"><span className="rail-icon lavender"><Feather size={15} /></span><p>No characters in this world yet.</p></div>}
          <div className="rail-card mint-rail">
            <span className="rail-icon mint"><Lightbulb size={15} /></span>
            <strong>Keep in mind</strong>
            <p>{currentScene?.notes || 'No continuity note for this scene yet.'}</p>
            <span className="rail-tag">SCENE NOTE</span>
          </div>
          <button
            className="context-add"
            disabled={!currentScene}
            onClick={async () => {
              if (!currentScene) return
              const note = window.prompt('Add scene continuity note:', currentScene.notes || '')
              if (note === null) return
              try {
                await api.updateScene(currentScene.id, { notes: note })
                onUpdateWorld?.()
                setNotice('Scene note saved.')
              } catch (err) {
                setNotice(messageOf(err))
              }
            }}
          >
            <Plus size={14} /> Add context note
          </button>

          {workshop && currentScene && (
            <div className="workshop-pop">
              <button className="workshop-close" aria-label="Close workshop" onClick={() => setWorkshop(false)}><X size={14} /></button>
              <span className="section-kicker"><WandSparkles size={13} /> THE MUSE</span>
              <h3>A companion, not a co-author.</h3>
              <p className="muted">{suggestion?.source_label || 'Ideas are drawn from your saved world and kept separate from the manuscript.'}</p>
              <div className="workshop-tools">
                {MUSE_TOOLS.map((item) => (
                  <button key={item} className={tool === item ? 'selected' : ''} onClick={() => setTool(item)}>{item}</button>
                ))}
              </div>
              {aiError && <p className="ai-error">{aiError}</p>}
              {suggestion ? (
                <div className="suggestion-card">
                  <span>AN IDEA, NOT AN EDIT</span>
                  <div className="ai-options">
                    {suggestion.options.map((option: any, index: number) => (
                      <button
                        key={`${suggestion.id}-${index}`}
                        className={`ai-option ${suggestion.index === index ? 'selected' : ''}`}
                        onClick={() => setSuggestion({ ...suggestion, index })}
                        disabled={Boolean(suggestion.decision)}
                      >
                        <small>{String(index + 1).padStart(2, '0')}</small>{option.text}
                      </button>
                    ))}
                  </div>
                  {suggestion.decision && <p className="muted">Decision recorded: {suggestion.decision}.</p>}
                  <div className="ai-actions">
                    <button onClick={() => void decideSuggestion('accepted')} disabled={Boolean(suggestion.decision)}><Check size={13} /> Accept</button>
                    <button onClick={() => void decideSuggestion('edited')} disabled={Boolean(suggestion.decision)}>Edit</button>
                    <button onClick={() => void decideSuggestion('rejected')} disabled={Boolean(suggestion.decision)}><X size={13} /> Reject</button>
                    <button onClick={() => void regenerateSuggestions()} disabled={aiBusy || Boolean(suggestion.decision)}><RefreshCw size={13} /> {aiBusy ? 'Thinking…' : 'Regenerate'}</button>
                  </div>
                </div>
              ) : (
                <button className="create-button" onClick={() => void requestSuggestions()} disabled={aiBusy}>
                  {aiBusy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />} {aiBusy ? 'Gathering ideas…' : 'Request suggestions'}
                </button>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}

function numberLabel(value: number) {
  return new Intl.NumberFormat().format(value)
}

function relativeDate(value?: string) {
  if (!value) return 'not yet'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'recently'
  const minutes = Math.round((Date.now() - date.getTime()) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function ComicStudio({
  onBack, world, onUpdateWorld,
}: {
  onBack: () => void
  world?: World | null
  onUpdateWorld?: () => void
}) {
  const allScenes: Scene[] = (world?.chapters || []).flatMap((chapter) => chapter.scenes || [])
  const sceneIds = allScenes.map((scene) => scene.id).join(',')
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(allScenes[0]?.id || null)
  const activeScene = allScenes.find((scene) => scene.id === selectedSceneId) || allScenes[0] || null
  const [panels, setPanels] = useState<Panel[]>([])
  const [selectedPanelId, setSelectedPanelId] = useState<string | null>(null)
  const [layout, setLayout] = useState('Grid')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setSelectedSceneId((current) => (current && sceneIds.split(',').includes(current) ? current : sceneIds.split(',')[0] || null))
  }, [sceneIds])

  useEffect(() => {
    if (!activeScene?.id) {
      setPanels([])
      setSelectedPanelId(null)
      return
    }
    api.getPanels(activeScene.id).then((rows) => {
      setPanels(rows)
      setSelectedPanelId(rows[0]?.id || null)
      setLayout(rows[0]?.layout || 'Grid')
    }).catch((err) => setMessage(messageOf(err)))
  }, [activeScene?.id])

  const activePanel = panels.find((panel) => panel.id === selectedPanelId) || panels[0] || null

  async function generatePanels() {
    if (!activeScene?.id) return setMessage('Add a scene before generating panels.')
    const answer = window.prompt('How many panels? (1–12)', '4')
    if (answer === null) return
    const count = Number(answer)
    if (!Number.isInteger(count) || count < 1 || count > 12) return setMessage('Choose a number between 1 and 12.')
    setBusy(true)
    const started = Date.now()
    try {
      const created = await api.generatePanels(activeScene.id, count, layout)
      setPanels(created)
      setSelectedPanelId(created[0]?.id || null)
      setMessage(`${created.length} local illustrations saved for this scene.`)
      onUpdateWorld?.()
      trackEvent('comic', 'generate_panels', { world_id: world?.id, scene_id: activeScene.id, count }, Date.now() - started)
    } catch (err) {
      setMessage(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  async function addPanel() {
    if (!activeScene?.id) return setMessage('Add a scene first.')
    try {
      const created = await api.createPanel(activeScene.id, { description: '', caption: '', layout })
      setPanels((current) => [...current, created])
      setSelectedPanelId(created.id)
      setMessage('Blank panel added.')
      onUpdateWorld?.()
    } catch (err) {
      setMessage(messageOf(err))
    }
  }

  async function toggleLayout() {
    const next = layout === 'Grid' ? 'Vertical Webtoon' : 'Grid'
    try {
      await Promise.all(panels.map((panel) => api.updatePanel(panel.id, { layout: next })))
      setLayout(next)
      setPanels((current) => current.map((panel) => ({ ...panel, layout: next })))
      setMessage(next === 'Grid' ? 'Grid layout applied.' : 'Vertical webtoon layout applied.')
    } catch (err) {
      setMessage(messageOf(err))
    }
  }

  async function savePanel(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!activePanel) return
    const form = event.currentTarget
    const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement).value
    const refs = Array.from((form.elements.namedItem('character_refs') as HTMLSelectElement).selectedOptions).map((option) => option.value)
    const file = (form.elements.namedItem('image') as HTMLInputElement).files?.[0]
    setBusy(true)
    try {
      const payload: Record<string, any> = {
        description: value('description'),
        dialogue: value('dialogue'),
        caption: value('caption'),
        art_style: value('art_style'),
        mood: value('mood'),
        lighting: value('lighting'),
        camera: value('camera'),
        character_refs: refs,
      }
      if (file) {
        const upload = await api.uploadFile(file)
        payload.image_upload_id = upload.id
      }
      const updated = await api.updatePanel(activePanel.id, payload)
      setPanels((current) => current.map((panel) => (panel.id === updated.id ? updated : panel)))
      setMessage('Panel saved.')
      onUpdateWorld?.()
    } catch (err) {
      setMessage(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  async function regeneratePanel(panelId: string) {
    setBusy(true)
    const started = Date.now()
    try {
      const updated = await api.regeneratePanel(panelId)
      setPanels((current) => current.map((panel) => (panel.id === updated.id ? updated : panel)))
      setMessage('This panel was redrawn; the others were untouched.')
      trackEvent('comic', 'regenerate_panel', { world_id: world?.id, panel_id: panelId }, Date.now() - started)
    } catch (err) {
      setMessage(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  async function movePanel(panelId: string, direction: number) {
    if (!activeScene?.id) return
    try {
      await api.reorderPanel(panelId, direction)
      setPanels(await api.getPanels(activeScene.id))
      setMessage('Panel order updated.')
    } catch (err) {
      setMessage(messageOf(err))
    }
  }

  async function deletePanel(panelId: string) {
    if (!window.confirm('Delete this panel?')) return
    try {
      await api.deletePanel(panelId)
      const remaining = panels.filter((panel) => panel.id !== panelId)
      setPanels(remaining)
      setSelectedPanelId(remaining[0]?.id || null)
      setMessage('Panel deleted.')
      onUpdateWorld?.()
    } catch (err) {
      setMessage(messageOf(err))
    }
  }

  if (!world) {
    return (
      <EmptyStudio
        eyebrow="THE PANEL PRESS"
        title="A scene, frame by frame."
        detail="Panel notes, dialogue, and illustrations stay with a scene."
        onBack={onBack}
        message="Open a world from My worlds before building comic panels."
      />
    )
  }

  return (
    <div className="studio-screen">
      <StudioHeader
        eyebrow={`THE PANEL PRESS · ${world.title.toUpperCase()}`}
        title="A scene, frame by frame."
        detail="Shape your story into panels without losing the heart of the words."
        onBack={onBack}
        action="Generate panels"
        onAction={generatePanels}
      />
      {message && <p className="studio-message">{message}</p>}
      <div className="comic-toolbar">
        <label className="field"><span>Scene</span>
          <select value={selectedSceneId || ''} onChange={(event) => setSelectedSceneId(event.target.value)}>
            {allScenes.map((scene) => <option key={scene.id} value={scene.id}>{scene.title}</option>)}
          </select>
        </label>
        <button className="studio-outline" onClick={() => void toggleLayout()} disabled={!panels.length}>
          <PanelTop size={13} /> {layout === 'Grid' ? 'Switch to webtoon' : 'Switch to grid'}
        </button>
        <span className="saved-indicator"><Check size={13} /> {panels.length} saved panel{panels.length === 1 ? '' : 's'}</span>
      </div>

      {!activeScene ? (
        <div className="empty-state"><span><PanelTop size={20} /></span><strong>No scene selected</strong><p>Add a scene in the manuscript before creating panels.</p></div>
      ) : !panels.length ? (
        <div className="empty-state">
          <span><PanelTop size={20} /></span><strong>No panels in this scene yet</strong>
          <p>Generate a set from the saved scene text, or add a blank panel by hand.</p>
          <button onClick={() => void generatePanels()} disabled={busy}>Generate panels</button>
          <button onClick={() => void addPanel()}>Add a blank panel</button>
        </div>
      ) : (
        <>
          <div className={`panel-strip ${layout === 'Vertical Webtoon' ? 'webtoon' : ''}`}>
            {panels.map((panel, index) => (
              <button
                className={`comic-panel ${activePanel?.id === panel.id ? 'active' : ''}`}
                onClick={() => setSelectedPanelId(panel.id)}
                key={panel.id}
              >
                <div className={`panel-art panel-art-${(index % 4) + 1}`}>
                  {panel.image_url ? <img src={panel.image_url} alt={`Illustration for panel ${index + 1}`} /> : <span className="panel-placeholder">No illustration yet</span>}
                  <span className="panel-number">{String(index + 1).padStart(2, '0')}</span>
                  {panel.dialogue && <span className="speech-bubble">{panel.dialogue}</span>}
                </div>
                <div className="panel-caption">
                  <span>{panel.caption || panel.description || `Panel ${index + 1}`}</span>
                  <MoreHorizontal size={15} />
                </div>
              </button>
            ))}
            <button className="add-panel" onClick={() => void addPanel()}><Plus size={20} /><span>Add panel</span></button>
          </div>

          {activePanel && (
            <form className="panel-inspector studio-card" key={activePanel.id} onSubmit={savePanel}>
              <div className="inspector-title">
                <div>
                  <span className="section-kicker">PANEL {String(panels.indexOf(activePanel) + 1).padStart(2, '0')} · INSPECTOR</span>
                  <h2>{activePanel.caption || 'Panel details'}</h2>
                </div>
                <span className="art-style-chip">{activePanel.art_style || world.art_style || 'Illustrated'} <ChevronDown size={12} /></span>
              </div>
              <div className="inspector-fields">
                <label>Illustration prompt<textarea name="description" rows={2} defaultValue={activePanel.description || ''} /></label>
                <label>Dialogue<input name="dialogue" defaultValue={activePanel.dialogue || ''} placeholder="Add dialogue for this panel..." /></label>
                <label>Narration caption<input name="caption" defaultValue={activePanel.caption || ''} placeholder="A thought, a moment, a little context..." /></label>
                <label>Art style<input name="art_style" defaultValue={activePanel.art_style || world.art_style || ''} /></label>
                <label>Mood<input name="mood" defaultValue={activePanel.mood || ''} /></label>
                <label>Lighting<input name="lighting" defaultValue={activePanel.lighting || ''} /></label>
                <label>Camera<input name="camera" defaultValue={activePanel.camera || ''} /></label>
                <label>Cast references
                  <select name="character_refs" multiple size={3} defaultValue={(activePanel.character_refs || []) as any}>
                    {(world.characters || []).map((character) => <option key={character.id} value={character.id}>{character.name}</option>)}
                  </select>
                </label>
                <label>Attach image<input name="image" type="file" accept="image/png,image/jpeg,image/webp" /></label>
              </div>
              <div className="inspector-actions">
                <span>{activePanel.image_url ? <a href={`/api/panels/${activePanel.id}/image`} download>Download panel image</a> : 'No illustration saved yet.'}</span>
                <div>
                  <button type="button" className="studio-outline" onClick={() => void movePanel(activePanel.id, -1)}>Move earlier</button>
                  <button type="button" className="studio-outline" onClick={() => void movePanel(activePanel.id, 1)}>Move later</button>
                  <button type="button" className="studio-outline" onClick={() => void regeneratePanel(activePanel.id)} disabled={busy}>
                    <RefreshCw size={13} /> {activePanel.image_url ? 'Regenerate' : 'Illustrate'}
                  </button>
                  <button type="button" className="studio-outline" onClick={() => void deletePanel(activePanel.id)}>Delete</button>
                  <button type="submit" className="create-button" disabled={busy}><Check size={15} /> {busy ? 'Saving…' : 'Save panel'}</button>
                </div>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  )
}

function InsightsStudio({ onBack, world }: { onBack: () => void; world?: World | null }) {
  const [expanded, setExpanded] = useState('')
  const [data, setData] = useState<{ insights: any[]; summary: Record<string, number> } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!world?.id) {
      setData(null)
      return
    }
    api.getInsights(world.id).then(setData).catch((err) => setError(messageOf(err)))
  }, [world?.id])

  if (!world) {
    return (
      <EmptyStudio
        eyebrow="THE PRISM & FOLIO"
        title="See what your story is becoming."
        detail="A gentle reflection, not a report card."
        onBack={onBack}
        message="Open a world to see insights drawn from its saved writing."
      />
    )
  }

  return (
    <div className="studio-screen">
      <StudioHeader
        eyebrow={`THE PRISM & FOLIO · ${world.title.toUpperCase()}`}
        title="See what your story is becoming."
        detail="A gentle reflection, not a report card. You are always the author."
        onBack={onBack}
      />
      {error && <p className="studio-message">{error}</p>}
      {data?.summary && (
        <div className="insight-summary">
          <span>{numberLabel(data.summary.word_count || 0)} words</span>
          <span>{data.summary.scene_count || 0} scenes</span>
          <span>{data.summary.character_count || 0} characters</span>
          <span>{data.summary.relationship_count || 0} bonds</span>
        </div>
      )}
      <div className="insights-layout">
        <section className="insights-list">
          <div className="section-kicker">A FEW THINGS WE NOTICED</div>
          {data?.insights?.length ? data.insights.map((item) => (
            <button
              className={`insight-item ${expanded === item.title ? 'expanded' : ''}`}
              key={item.title}
              onClick={() => setExpanded(expanded === item.title ? '' : item.title)}
            >
              <span className="insight-mark"><Sparkles size={15} /></span>
              <span className="insight-copy">
                <strong>{item.title}</strong><small>{item.summary}</small>
                {expanded === item.title && <em>{item.tip}</em>}
              </span>
              <ChevronDown size={15} />
            </button>
          )) : <div className="empty-state"><span><Sparkles size={20} /></span><strong>No insights yet</strong><p>Save a scene and add character details to see reflections here.</p></div>}
        </section>

        <aside className="folio-card studio-card">
          <div className="folio-art">
            {world.cover_url ? <img src={world.cover_url} alt={`Cover art for ${world.title}`} /> : <div className="cover-placeholder" aria-hidden="true">{world.title.charAt(0).toUpperCase()}</div>}
            <div className="folio-preview-copy">
              <span>TALECHEMY FOLIO</span><h2>{world.title}</h2><small>{world.genre || 'Unsorted'}</small>
            </div>
          </div>
          <div className="folio-detail">
            <div><span className="section-kicker">READY WHEN YOU ARE</span><p>A quiet little book, just for you.</p></div>
            <a className="export-icon" aria-label="Download preview" href={`/api/worlds/${world.id}/export/story?format=markdown`} download><Download size={16} /></a>
          </div>
          <div className="export-actions">
            <a className="action-button" href={`/api/worlds/${world.id}/export/story?format=pdf`} download><BookOpen size={15} /> Export PDF story</a>
            <a className="action-button" href={`/api/worlds/${world.id}/export/comic.pdf`} download><PanelTop size={15} /> Story + comic PDF</a>
          </div>
        </aside>
      </div>
    </div>
  )
}
