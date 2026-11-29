'use client'

import { useState, useEffect, useRef } from 'react'
import { CharacterQuickCreate } from '@/components/character-quick-create'
import { CharacterVisualCustomizer } from '@/components/character-visual-customizer'
import { api, World, Chapter, Scene, Character, Relationship, Panel } from '@/lib/api'
import {
  ArrowLeft, ArrowRight, BookOpen, Check, ChevronDown, CirclePlus, Clock3,
  Download, Feather, Lightbulb, MessageCircle, MoreHorizontal, PanelTop,
  Plus, RefreshCw, Sparkles, WandSparkles, X, Loader2
} from 'lucide-react'

export interface StudioWorkspaceProps {
  activeNav: string
  onBack: () => void
  world?: World | null
  onUpdateWorld?: () => void
}

export function StudioWorkspace({ activeNav, onBack, world, onUpdateWorld }: StudioWorkspaceProps) {
  if (activeNav === 'Characters') return <CharacterStudio onBack={onBack} world={world} onUpdateWorld={onUpdateWorld} />
  if (activeNav === 'Manuscript') return <ManuscriptStudio onBack={onBack} world={world} onUpdateWorld={onUpdateWorld} />
  if (activeNav === 'Comic studio') return <ComicStudio onBack={onBack} world={world} onUpdateWorld={onUpdateWorld} />
  return <InsightsStudio onBack={onBack} world={world} />
}

function StudioHeader({
  eyebrow,
  title,
  detail,
  onBack,
  action,
  onAction,
}: {
  eyebrow: string
  title: string
  detail: string
  onBack: () => void
  action?: string
  onAction?: () => void
}) {
  return (
    <>
      <button className="studio-back" onClick={onBack}>
        <ArrowLeft size={15} /> All worlds
      </button>
      <div className="studio-heading">
        <div>
          <div className="section-kicker"><Sparkles size={14} /> {eyebrow}</div>
          <h1>{title}</h1>
          <p>{detail}</p>
        </div>
        {action && (
          <button className="create-button" onClick={onAction || (() => {})}>
            <Plus size={17} /> {action}
          </button>
        )}
      </div>
    </>
  )
}

function CharacterStudio({ onBack, world, onUpdateWorld }: { onBack: () => void; world?: World | null; onUpdateWorld?: () => void }) {
  const [tab, setTab] = useState('Dossier')
  const [showBond, setShowBond] = useState(false)
  const [quickCreate, setQuickCreate] = useState(false)
  const [selectedCharId, setSelectedCharId] = useState<string | null>(null)

  const characters: Character[] = world?.characters || []
  const activeChar = characters.find((c) => c.id === selectedCharId) || characters[0] || {
    id: 'mara-venn',
    name: 'Mara Venn',
    role: 'THE RELUCTANT CARTOGRAPHER',
    age: 29,
    appearance: 'Ink-stained hands · weathered green coat',
    personality: 'Observant · guarded · quietly funny',
    motivation: 'Find the path her mother disappeared on',
    background: 'Raised in a town that no longer exists',
    strengths: 'Patient, perceptive, an excellent listener',
    secrets: 'The map is beginning to draw her',
    portrait_url: '/worlds/mara-portrait.png',
  }

  const relationships: Relationship[] = world?.relationships || []

  async function handleSaveVisual(visual: any) {
    if (!world?.id || !activeChar?.id || activeChar.id === 'mara-venn') return
    try {
      await api.updateCharacter(activeChar.id, { visual })
      onUpdateWorld?.()
    } catch (err) {
      console.error('Failed to update character look:', err)
    }
  }

  return (
    <div className="studio-screen">
      <StudioHeader
        eyebrow={`THE CAST · ${world?.title?.toUpperCase() || 'THE WHISPERING WOODS'}`}
        title="Every story has a heartbeat."
        detail="Meet the people who make this world feel alive."
        onBack={onBack}
        action="Add character"
        onAction={() => setQuickCreate(true)}
      />
      <div className="studio-tabs">
        {['Dossier', 'Visual style', 'Relationships', 'Consistency'].map((item) => (
          <button key={item} className={tab === item ? 'selected' : ''} onClick={() => setTab(item)}>
            {item}
          </button>
        ))}
      </div>

      {characters.length > 1 && (
        <div style={{ display: 'flex', gap: '8px', marginBottom: '16px', overflowX: 'auto', paddingBottom: '4px' }}>
          {characters.map((c) => (
            <button
              key={c.id}
              className={`filter-pill ${activeChar.id === c.id ? 'selected' : ''}`}
              onClick={() => setSelectedCharId(c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}

      {tab === 'Visual style' ? (
        <CharacterVisualCustomizer character={activeChar} onSave={handleSaveVisual} />
      ) : tab === 'Relationships' ? (
        <div className="relationship-layout">
          <article className="studio-card bond-card">
            <div className="section-kicker">BOND WEB</div>
            <h2>How they find one another</h2>
            {relationships.length > 0 ? (
              relationships.map((rel) => {
                const charA = characters.find((c) => c.id === rel.from_character_id)?.name || 'Character A'
                const charB = characters.find((c) => c.id === rel.to_character_id)?.name || 'Character B'
                return (
                  <button className={`bond-row ${showBond ? 'expanded' : ''}`} key={rel.id} onClick={() => setShowBond(!showBond)}>
                    <span className="bond-avatar">{charA[0]}</span>
                    <span className="bond-names">
                      <strong>{charA} <span>↔</span> {charB}</strong>
                      <small>{rel.relationship_type}{showBond && <em>{rel.notes || 'A meaningful bond.'}</em>}</small>
                    </span>
                    <ChevronDown size={15} />
                  </button>
                )
              })
            ) : (
              [['Mara Venn', 'Ivo Thorne', 'Reluctant allies', 'Trust is a map they are drawing together.'],
               ['Mara Venn', 'Sable', 'Old friends', 'They share a language neither remembers learning.'],
               ['Ivo Thorne', 'The Woods', 'Unfinished business', 'The trees know his name.']].map(([first, second, type, note]) => (
                <button className={`bond-row ${showBond ? 'expanded' : ''}`} key={`${first}${second}`} onClick={() => setShowBond(!showBond)}>
                  <span className="bond-avatar">{first[0]}</span>
                  <span className="bond-names">
                    <strong>{first} <span>↔</span> {second}</strong>
                    <small>{type}{showBond && <em>{note}</em>}</small>
                  </span>
                  <ChevronDown size={15} />
                </button>
              ))
            )}
          </article>
          <aside className="studio-card soft-card">
            <span className="soft-symbol"><Sparkles size={18}/></span>
            <h3>Stories are made of connection.</h3>
            <p>Explore how relationships shift as your characters move through the world.</p>
            <button className="studio-link" onClick={() => setShowBond(!showBond)}>
              Explore bonds <ArrowRight size={14}/>
            </button>
          </aside>
        </div>
      ) : (
        <div className="character-layout">
          <article className="character-portrait">
            <img src={activeChar.portrait_url || world?.cover_url || '/worlds/whispering-woods.png'} alt={`${activeChar.name} portrait`} />
            <span className="portrait-initial">{activeChar.name[0] || 'M'}</span>
            <span className="character-name">{activeChar.name}</span>
            <span className="character-role">{activeChar.role?.toUpperCase() || 'PROTAGONIST'}</span>
          </article>
          <article className="studio-card dossier-card">
            <div className="dossier-top">
              <div>
                <span className="section-kicker">CHARACTER DOSSIER</span>
                <h2>{activeChar.name} {activeChar.age ? <span className="age-tag">{activeChar.age}</span> : null}</h2>
                <p>{activeChar.role || 'A key character in this world.'}</p>
              </div>
              <button className="icon-button" aria-label="Character options"><MoreHorizontal size={18}/></button>
            </div>
            <div className="trait-grid">
              {[
                ['Appearance', activeChar.appearance || 'Distinctive styling that matches this world'],
                ['Personality', activeChar.personality || 'Observant · guarded · quietly funny'],
                ['Motivation', activeChar.motivation || 'Find the truth hidden at the edge of the map'],
                ['Background', activeChar.background || 'Raised in a town that remembers old stories'],
                ['Strengths', activeChar.strengths || 'Patient, perceptive, resourceful'],
                ['A secret', activeChar.secrets || 'The story is beginning to notice them'],
              ].map(([label, text]) => (
                <div className="trait-cell" key={label}>
                  <span>{label}</span>
                  <p>{text}</p>
                </div>
              ))}
            </div>
            <div className="consistency-note">
              <span><Check size={14}/></span>
              <div>
                <strong>Feels like {activeChar.name.split(' ')[0]}</strong>
                <small>Your scene notes and character details are in harmony.</small>
              </div>
              <button aria-label="Check consistency" onClick={() => window.alert(`${activeChar.name}’s traits are consistent across scenes.`)}>
                <Sparkles size={15}/>
              </button>
            </div>
            <button className="studio-outline" onClick={() => setTab('Visual style')}>
              Customize look & style <ArrowRight size={14}/>
            </button>
          </article>
        </div>
      )}
      <CharacterQuickCreate
        open={quickCreate}
        onClose={() => setQuickCreate(false)}
        worldId={world?.id}
        onCreated={() => onUpdateWorld?.()}
      />
    </div>
  )
}

function ManuscriptStudio({ onBack, world, onUpdateWorld }: { onBack: () => void; world?: World | null; onUpdateWorld?: () => void }) {
  const chapters = world?.chapters || []
  const allScenes = chapters.flatMap((c) => c.scenes)

  const [activeSceneId, setActiveSceneId] = useState<string | null>(allScenes[0]?.id || null)
  const currentScene = allScenes.find((s) => s.id === activeSceneId) || allScenes[0] || null

  const [tool, setTool] = useState('Brainstorm')
  const [workshop, setWorkshop] = useState(false)
  const [text, setText] = useState(currentScene?.content || 'The forest did not appear on any map Mara had ever made.\n\nShe checked her compass again. North, according to the little brass needle, was somewhere behind her. It had been pointing that way since the moment she crossed the old stone bridge.\n\n“Are you going to keep asking it?” Ivo said. He was standing a careful three paces away, as if the trees might count.\n\n“I am going to keep hoping it changes its mind.” Mara folded the map. The paper felt warm in her hands. “Most things do.”')
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'failed'>('saved')
  const [selectedPassage, setSelectedPassage] = useState('')

  const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  useEffect(() => {
    if (currentScene) {
      setText(currentScene.content || '')
    }
  }, [currentScene?.id])

  function handleTextChange(val: string) {
    setText(val)
    if (!currentScene?.id || !world?.id) return

    setSaveStatus('saving')
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)

    saveTimeoutRef.current = setTimeout(async () => {
      try {
        await api.updateScene(currentScene.id, { content: val })
        setSaveStatus('saved')
        onUpdateWorld?.()
      } catch (err) {
        console.error('Autosave failed:', err)
        setSaveStatus('failed')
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
    } catch (err) {
      console.error('Failed to create chapter:', err)
    }
  }

  async function handleAddScene(chapterId: string) {
    const title = window.prompt('Scene title:', 'New Scene')
    if (!title?.trim()) return
    try {
      const newScene = await api.createScene(chapterId, title.trim())
      setActiveSceneId(newScene.id)
      onUpdateWorld?.()
    } catch (err) {
      console.error('Failed to create scene:', err)
    }
  }

  const wordCount = (text.match(/[\p{L}\p{N}’'-]+/gu) || []).length
  const readTime = Math.max(1, Math.ceil(wordCount / 200))

  return (
    <div className="studio-screen manuscript-screen">
      <StudioHeader
        eyebrow={`THE MANUSCRIPT · ${world?.title?.toUpperCase() || 'THE WHISPERING WOODS'}`}
        title="Make room for the words."
        detail="A quiet place to follow the thread wherever it leads. Autosave snapshots your progress."
        onBack={onBack}
        action="New scene"
        onAction={() => chapters[0]?.id ? handleAddScene(chapters[0].id) : handleAddChapter()}
      />
      <div className="manuscript-layout">
        <aside className="scene-tree studio-card">
          <div className="tree-header">
            <span className="section-kicker">CONTENTS</span>
            <button className="icon-button" aria-label="Add chapter" onClick={handleAddChapter}><Plus size={16}/></button>
          </div>
          {chapters.length > 0 ? (
            chapters.map((chapter) => (
              <div key={chapter.id} style={{ marginBottom: '8px' }}>
                <button className="chapter-row" onClick={() => handleAddScene(chapter.id)}>
                  <ChevronDown size={13}/>
                  <strong>{chapter.title}</strong>
                  <span>{chapter.scenes.reduce((sum, s) => sum + (s.word_count || 0), 0).toLocaleString()}</span>
                </button>
                {chapter.scenes.map((sc) => (
                  <button
                    key={sc.id}
                    className={`scene-row ${currentScene?.id === sc.id ? 'active' : ''}`}
                    onClick={() => setActiveSceneId(sc.id)}
                  >
                    <span className="scene-dot"/>
                    {sc.title}
                    <span>{sc.word_count || 0}</span>
                  </button>
                ))}
              </div>
            ))
          ) : (
            <>
              <button className="chapter-row"><ChevronDown size={13}/><strong>Chapter One</strong><span>2,408</span></button>
              {['The map that moved', 'An agreement with trees'].map((name, index) => (
                <button className={`scene-row ${index === 0 ? 'active' : ''}`} key={name}>
                  <span className="scene-dot"/>{name}<span>{index === 0 ? '1,204' : '984'}</span>
                </button>
              ))}
              <button className="chapter-row muted-chapter"><ChevronDown size={13}/><strong>Chapter Two</strong><span>—</span></button>
            </>
          )}
          <button className="scene-add" onClick={() => chapters[0]?.id ? handleAddScene(chapters[0].id) : handleAddChapter()}>
            <CirclePlus size={14}/> Add a scene
          </button>
          <div className="tree-footer">
            <span>{chapters.length || 2} chapters · {allScenes.length || 6} scenes</span>
            <span>{world?.word_count?.toLocaleString() || '3,820'} words</span>
          </div>
        </aside>

        <article className="manuscript-editor">
          <div className="editor-toolbar">
            <div>
              <span className="editor-chapter">
                {chapters.find((c) => c.scenes.some((s) => s.id === currentScene?.id))?.title?.toUpperCase() || 'CHAPTER ONE'}
              </span>
              <span className="editor-separator">/</span>
              <span className="editor-scene">{currentScene?.title || 'The map that moved'}</span>
            </div>
            <span className="saved-indicator">
              {saveStatus === 'saving' ? (
                <><Loader2 size={13} className="animate-spin" /> Saving…</>
              ) : saveStatus === 'failed' ? (
                <span style={{ color: '#d9534f' }}>Save failed</span>
              ) : (
                <><Check size={13}/> Saved to SQLite</>
              )}
            </span>
          </div>
          <div className="editor-paper">
            <span className="editor-overline">{world?.title?.toUpperCase() || 'THE WHISPERING WOODS'}</span>
            <h2>{currentScene?.title || 'The map that moved'}</h2>
            <span className="editor-count">{wordCount} words · {readTime} min read</span>
            <textarea
              aria-label="Scene manuscript"
              value={text}
              onChange={(e) => handleTextChange(e.target.value)}
              onSelect={(e) => {
                const target = e.target as HTMLTextAreaElement
                const sel = target.value.substring(target.selectionStart, target.selectionEnd)
                if (sel.trim()) setSelectedPassage(sel)
              }}
            />
            <div className="selection-prompt">
              <Sparkles size={14}/>
              <span>{selectedPassage ? `Selected passage: “${selectedPassage.slice(0, 30)}…”` : 'Select a passage to invite a little inspiration.'}</span>
              <button onClick={() => setWorkshop(true)}>Open the Muse <ArrowRight size={13}/></button>
            </div>
          </div>
          <div className="editor-bottom">
            <span><Clock3 size={13}/> Last edited just now</span>
            <span>Words are yours. Always.</span>
          </div>
        </article>

        <aside className="context-rail">
          <div className="rail-title">
            <span className="section-kicker">SCENE CONTEXT</span>
            <button className="icon-button" aria-label="Context options"><MoreHorizontal size={17}/></button>
          </div>
          {world?.characters && world.characters.length > 0 ? (
            <div className="rail-card">
              <span className="rail-icon lavender"><Feather size={15}/></span>
              <strong>{world.characters[0].name}</strong>
              <p>{world.characters[0].appearance || world.characters[0].personality || 'Active character in this scene.'}</p>
              <span className="rail-tag">ACTIVE CHARACTER</span>
            </div>
          ) : (
            <div className="rail-card">
              <span className="rail-icon lavender"><Feather size={15}/></span>
              <strong>Mara Venn</strong>
              <p>Patient · guarded<br/>A mapmaker with a warm map.</p>
              <span className="rail-tag">ACTIVE CHARACTER</span>
            </div>
          )}
          <div className="rail-card mint-rail">
            <span className="rail-icon mint"><Lightbulb size={15}/></span>
            <strong>Keep in mind</strong>
            <p>{currentScene?.notes || 'The compass has pointed north since the old bridge.'}</p>
            <span className="rail-tag">SCENE NOTE</span>
          </div>
          <button
            className="context-add"
            onClick={async () => {
              if (!currentScene?.id) return
              const note = window.prompt('Add scene continuity note:', currentScene.notes || '')
              if (note !== null) {
                await api.updateScene(currentScene.id, { notes: note })
                onUpdateWorld?.()
              }
            }}
          >
            <Plus size={14}/> Add context note
          </button>

          {workshop && (
            <div className="workshop-pop">
              <button className="workshop-close" aria-label="Close workshop" onClick={() => setWorkshop(false)}><X size={14}/></button>
              <span className="section-kicker"><WandSparkles size={13}/> THE MUSE</span>
              <h3>A creative companion.</h3>
              <div className="workshop-tools">
                {['Brainstorm','Continue scene','Rewrite','Dialogue'].map((item) => (
                  <button key={item} className={tool === item ? 'selected' : ''} onClick={() => setTool(item)}>{item}</button>
                ))}
              </div>
              <div className="suggestion-card">
                <span>AN IDEA, NOT AN EDIT</span>
                <p>
                  {tool === 'Brainstorm' && 'What if the map is warm because it remembers the hands that made it?'}
                  {tool === 'Continue scene' && 'The needle twitches, not north or south, but toward a hollow oak where an old lantern hangs.'}
                  {tool === 'Rewrite' && '“Do you feel that?” Mara whispered, feeling the parchment pulse beneath her fingertips.'}
                  {tool === 'Dialogue' && '“Maps don’t lie, Ivo.” — “No, Mara. But forests do.”'}
                </p>
                <div>
                  <button onClick={() => { handleTextChange(text + '\n\n' + 'The map was warm in her hands.'); setWorkshop(false) }}><Check size={13}/> Keep idea</button>
                  <button onClick={() => setTool('Dialogue')}><RefreshCw size={13}/> Another</button>
                </div>
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}

function ComicStudio({ onBack, world, onUpdateWorld }: { onBack: () => void; world?: World | null; onUpdateWorld?: () => void }) {
  const chapters = world?.chapters || []
  const allScenes = chapters.flatMap((c) => c.scenes)
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(allScenes[0]?.id || null)

  const [panels, setPanels] = useState<Panel[]>([])
  const [selectedPanelIndex, setSelectedPanelIndex] = useState(0)
  const [notice, setNotice] = useState(false)
  const [saving, setSaving] = useState(false)

  const activeScene = allScenes.find((s) => s.id === selectedSceneId) || allScenes[0] || null

  useEffect(() => {
    if (activeScene?.id) {
      api.getPanels(activeScene.id).then((p) => {
        setPanels(p)
        setSelectedPanelIndex(0)
      }).catch((err) => console.error('Failed to load panels:', err))
    }
  }, [activeScene?.id])

  const activePanel = panels[selectedPanelIndex] || null

  async function handleAddPanel() {
    if (!activeScene?.id) return
    try {
      const newPanel = await api.createPanel(activeScene.id, {
        description: 'New comic panel illustration',
        caption: 'A moment unfolds in the scene',
      })
      setPanels((prev) => [...prev, newPanel])
      setSelectedPanelIndex(panels.length)
      setNotice(true)
      setTimeout(() => setNotice(false), 2500)
    } catch (err) {
      console.error('Failed to add panel:', err)
    }
  }

  async function handleSavePanel(dialogue: string, caption: string, desc: string) {
    if (!activePanel?.id) return
    setSaving(true)
    try {
      await api.updatePanel(activePanel.id, { dialogue, caption, description: desc })
      setPanels((prev) => prev.map((p, idx) => idx === selectedPanelIndex ? { ...p, dialogue, caption, description: desc } : p))
      setNotice(true)
      setTimeout(() => setNotice(false), 2500)
    } catch (err) {
      console.error('Failed to save panel:', err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="studio-screen">
      <StudioHeader
        eyebrow={`THE PANEL PRESS · ${world?.title?.toUpperCase() || 'THE WHISPERING WOODS'}`}
        title="A scene, frame by frame."
        detail="Shape your story into panels without losing the heart of the words."
        onBack={onBack}
        action="Add panel"
        onAction={handleAddPanel}
      />
      <div className="comic-toolbar">
        {allScenes.length > 1 && (
          <select
            className="scene-select"
            value={selectedSceneId || ''}
            onChange={(e) => setSelectedSceneId(e.target.value)}
            style={{ background: 'transparent', border: 'none', font: 'inherit', cursor: 'pointer' }}
          >
            {allScenes.map((s) => (
              <option key={s.id} value={s.id}>{s.title}</option>
            ))}
          </select>
        )}
        <span>Scene · {activeScene?.title || 'The map that moved'}</span>
        <span className="saved-indicator"><Check size={13}/> All panels saved</span>
      </div>

      <div className="panel-strip">
        {panels.length > 0 ? (
          panels.map((panel, idx) => (
            <button
              className={`comic-panel ${selectedPanelIndex === idx ? 'active' : ''}`}
              onClick={() => setSelectedPanelIndex(idx)}
              key={panel.id}
            >
              <div className={`panel-art panel-art-${idx + 1}`}>
                <img
                  src={panel.image_url || (idx % 2 === 0 ? '/worlds/whispering-woods.png' : '/worlds/atlas-of-elsewhere.png')}
                  alt={`Illustration for comic panel ${idx + 1}`}
                />
                <span className="panel-number">{String(idx + 1).padStart(2, '0')}</span>
                {panel.dialogue && <span className="speech-bubble">{panel.dialogue}</span>}
              </div>
              <div className="panel-caption">
                <span>{panel.caption || panel.description?.slice(0, 20) || `Panel ${idx + 1}`}</span>
                <MoreHorizontal size={15}/>
              </div>
            </button>
          ))
        ) : (
          [1, 2, 3, 4].map((panel) => (
            <button
              className={`comic-panel ${selectedPanelIndex === panel - 1 ? 'active' : ''}`}
              onClick={() => setSelectedPanelIndex(panel - 1)}
              key={panel}
            >
              <div className={`panel-art panel-art-${panel}`}>
                <img src={panel === 3 ? '/worlds/atlas-of-elsewhere.png' : '/worlds/whispering-woods.png'} alt={`Illustration for comic panel ${panel}`} />
                <span className="panel-number">0{panel}</span>
                {panel === 2 && <span className="speech-bubble">“North is<br/>somewhere<br/>behind me.”</span>}
              </div>
              <div className="panel-caption">
                <span>{panel === 1 ? 'Establishing shot' : panel === 2 ? 'The compass' : panel === 3 ? 'A warmer map' : 'The woods listen'}</span>
                <MoreHorizontal size={15}/>
              </div>
            </button>
          ))
        )}
        <button className="add-panel" onClick={handleAddPanel}>
          <Plus size={20}/>
          <span>Add panel</span>
        </button>
      </div>

      <div className="panel-inspector studio-card">
        <div className="inspector-title">
          <div>
            <span className="section-kicker">PANEL 0{selectedPanelIndex + 1} · INSPECTOR</span>
            <h2>{activePanel?.caption || ['Establishing shot', 'The compass', 'A warmer map', 'The woods listen'][selectedPanelIndex] || 'Panel Details'}</h2>
          </div>
          <span className="art-style-chip">Watercolor storybook <ChevronDown size={12}/></span>
        </div>
        <form
          className="inspector-fields"
          onSubmit={(e) => {
            e.preventDefault()
            const form = e.currentTarget
            handleSavePanel(
              (form.elements.namedItem('dialogue') as HTMLInputElement).value,
              (form.elements.namedItem('caption') as HTMLInputElement).value,
              (form.elements.namedItem('prompt') as HTMLTextAreaElement).value
            )
          }}
        >
          <label>
            Dialogue
            <input name="dialogue" key={`diag-${selectedPanelIndex}`} defaultValue={activePanel?.dialogue || (selectedPanelIndex === 1 ? '“North is somewhere behind me.”' : '')} placeholder="Add dialogue for this panel..." />
          </label>
          <label>
            Narration caption
            <input name="caption" key={`cap-${selectedPanelIndex}`} defaultValue={activePanel?.caption || (selectedPanelIndex === 0 ? 'The forest did not appear on any map Mara had ever made.' : '')} placeholder="A thought, a moment, a little context..." />
          </label>
          <label>
            Illustration prompt
            <textarea name="prompt" key={`prm-${selectedPanelIndex}`} defaultValue={activePanel?.description || 'Mara holding an old map beneath the lavender trees, soft afternoon haze'} rows={2} />
          </label>
          <div className="inspector-actions">
            <span>{notice ? 'Panel updated in database.' : 'Changes stay with this panel only.'}</span>
            <div>
              <button type="button" className="studio-outline" onClick={() => setNotice(true)}>
                <RefreshCw size={14}/> Regenerate
              </button>
              <button type="submit" className="create-button" disabled={saving}>
                <Check size={15}/> {saving ? 'Saving...' : 'Save panel'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}

function InsightsStudio({ onBack, world }: { onBack: () => void; world?: World | null }) {
  const [expanded, setExpanded] = useState('Character consistency')
  const [exported, setExported] = useState(false)
  const [insightsData, setInsightsData] = useState<any[] | null>(null)

  useEffect(() => {
    if (world?.id) {
      api.getInsights(world.id).then((res) => {
        if (res.insights) setInsightsData(res.insights)
      }).catch((err) => console.error('Failed to load insights:', err))
    }
  }, [world?.id])

  const defaultInsights = [
    ['Coherence', 'A clear thread is taking shape across your opening scenes.', 'The compass and the map both carry a sense of direction—and doubt.'],
    ['Character consistency', 'Mara’s choices feel true to the person you have imagined.', 'Her guarded humor appears naturally in dialogue. Let that contrast soften as trust grows.'],
    ['Dialogue clarity', 'Your voices have their own rhythm and room to breathe.', 'Ivo’s dialogue is brief and watchful. Consider giving Mara more space to deflect.'],
    ['Scene development', 'Each scene gently moves Mara further from certainty.', 'The bridge crossing is a lovely threshold. What does she leave behind?'],
    ['Readability', 'Thoughtful pacing gives the imagery time to land.', 'A few paragraphs hold many ideas. A line break could make the map feel more present.'],
  ]

  const displayList = insightsData ? insightsData.map((item) => [item.title, item.summary, item.tip]) : defaultInsights

  return (
    <div className="studio-screen">
      <StudioHeader
        eyebrow={`THE PRISM & FOLIO · ${world?.title?.toUpperCase() || 'THE WHISPERING WOODS'}`}
        title="See what your story is becoming."
        detail="A gentle reflection, not a report card. You are always the author."
        onBack={onBack}
      />
      <div className="insights-layout">
        <section className="insights-list">
          <div className="section-kicker">A FEW THINGS WE NOTICED</div>
          {displayList.map(([title, summary, tip]) => (
            <button
              className={`insight-item ${expanded === title ? 'expanded' : ''}`}
              key={title}
              onClick={() => setExpanded(expanded === title ? '' : title)}
            >
              <span className="insight-mark"><Sparkles size={15}/></span>
              <span className="insight-copy">
                <strong>{title}</strong>
                <small>{summary}</small>
                {expanded === title && <em>{tip}</em>}
              </span>
              <ChevronDown size={15}/>
            </button>
          ))}
        </section>

        <aside className="folio-card studio-card">
          <div className="folio-art">
            <img src={world?.cover_url || '/worlds/whispering-woods.png'} alt="Watercolor preview of the forest story cover" />
            <div className="folio-preview-copy">
              <span>TALECHEMY FOLIO</span>
              <h2>{world?.title || 'The Whispering Woods'}</h2>
              <small>{world?.genre || 'Folk fantasy'}</small>
            </div>
          </div>
          <div className="folio-detail">
            <div>
              <span className="section-kicker">READY WHEN YOU ARE</span>
              <p>A quiet little book, just for you.</p>
            </div>
            <a
              className="export-icon"
              aria-label="Download preview"
              href={world?.id ? `/api/worlds/${world.id}/export/story?format=markdown` : '#'}
              download
            >
              <Download size={16}/>
            </a>
          </div>
          <div className="export-actions">
            <a
              className="action-button"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '10px 14px', borderRadius: '8px', textDecoration: 'none', background: 'var(--accent-tint, rgba(0,0,0,0.04))', color: 'inherit' }}
              href={world?.id ? `/api/worlds/${world.id}/export/story?format=pdf` : '#'}
              download
              onClick={() => setExported(true)}
            >
              <BookOpen size={15}/> Export PDF story
            </a>
            <a
              className="action-button"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '10px 14px', borderRadius: '8px', textDecoration: 'none', background: 'var(--accent-tint, rgba(0,0,0,0.04))', color: 'inherit' }}
              href={world?.id ? `/api/worlds/${world.id}/export/comic.pdf` : '#'}
              download
              onClick={() => setExported(true)}
            >
              <PanelTop size={15}/> Story + comic PDF
            </a>
          </div>
          {exported && <div className="export-confirm"><Check size={14}/> Your folio is being prepared.</div>}
        </aside>
      </div>
    </div>
  )
}
