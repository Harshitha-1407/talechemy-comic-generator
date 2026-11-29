'use client'

import { useState } from 'react'
import { Check, Sparkles, X } from 'lucide-react'
import { api } from '@/lib/api'

interface CharacterQuickCreateProps {
  open: boolean
  onClose: () => void
  worldId?: string
  worldArtStyle?: string
  onCreated?: (character: any) => void
}

export function CharacterQuickCreate({ open, onClose, worldId, worldArtStyle, onCreated }: CharacterQuickCreateProps) {
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [role, setRole] = useState('Supporting character')
  const [appearance, setAppearance] = useState('')

  if (!open) return null

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (!name.trim()) return
    if (!worldId) {
      setError('Open a world before adding a character.')
      return
    }

    setSaving(true)
    setError('')
    try {
      const char = await api.createCharacter(worldId, {
        name: name.trim(),
        role,
        appearance: appearance.trim(),
      })
      setSaved(true)
      onCreated?.(char)
      window.setTimeout(() => {
        onClose()
        setName('')
        setAppearance('')
        setSaved(false)
      }, 600)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The character could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="quick-drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <aside className="quick-drawer" role="dialog" aria-modal="true" aria-labelledby="quick-create-title">
        <div className="quick-drawer-head">
          <span className="modal-symbol"><Sparkles size={17}/></span>
          <button className="icon-button" aria-label="Close character drawer" onClick={onClose}><X size={18}/></button>
        </div>
        <span className="section-kicker">A NEW FACE IN YOUR WORLD</span>
        <h2 id="quick-create-title">A character, in a moment.</h2>
        <p>Capture the details you know now. The rest can wait.</p>
        <form onSubmit={handleSubmit}>
          <label className="form-label">
            Name
            <input required autoFocus placeholder="What do they go by?" value={name} onChange={(event) => { setName(event.target.value); setSaved(false); setError('') }}/>
          </label>
          <label className="form-label">
            Their place in the story
            <select value={role} onChange={(event) => setRole(event.target.value)}>
              <option>Protagonist</option>
              <option>Supporting character</option>
              <option>Antagonist</option>
              <option>Mentor</option>
              <option>Other</option>
            </select>
          </label>
          <label className="form-label">
            A first impression
            <textarea rows={3} placeholder="A look, a feeling, a detail you can't forget..." value={appearance} onChange={(event) => setAppearance(event.target.value)} />
          </label>
          <div className="quick-style-preview">
            <span className="quick-style-avatar">{name.trim().charAt(0).toUpperCase() || '?'}</span>
            <span><strong>Visual reference</strong><small>{worldArtStyle ? `${worldArtStyle} · this world's art style` : 'Saved with the character'}</small></span>
            <Sparkles size={15}/>
          </div>
          {error && <p className="quick-error">{error}</p>}
          {!worldId && <p className="muted">Open a world from My worlds before adding someone to its cast.</p>}
          <button className="create-button quick-save" type="submit" disabled={saving || !name.trim()}>
            {saved ? <Check size={15}/> : <Sparkles size={15}/>} {saving ? 'Adding...' : saved ? 'Character added' : 'Add to the cast'}
          </button>
        </form>
      </aside>
    </div>
  )
}
