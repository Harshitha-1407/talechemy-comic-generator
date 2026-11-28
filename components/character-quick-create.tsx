'use client'

import { useState } from 'react'
import { Check, Sparkles, X } from 'lucide-react'

export function CharacterQuickCreate({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [saved, setSaved] = useState(false)
  const [name, setName] = useState('')
  if (!open) return null

  return <div className="quick-drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><aside className="quick-drawer" role="dialog" aria-modal="true" aria-labelledby="quick-create-title"><div className="quick-drawer-head"><span className="modal-symbol"><Sparkles size={17}/></span><button className="icon-button" aria-label="Close character drawer" onClick={onClose}><X size={18}/></button></div><span className="section-kicker">A NEW FACE IN YOUR WORLD</span><h2 id="quick-create-title">A character, in a moment.</h2><p>Capture the details you know now. The rest can wait.</p><form onSubmit={(event) => { event.preventDefault(); if (name.trim()) setSaved(true) }}><label className="form-label">Name<input required autoFocus placeholder="What do they go by?" value={name} onChange={(event) => { setName(event.target.value); setSaved(false) }}/></label><label className="form-label">Their place in the story<select defaultValue="Supporting character"><option>Protagonist</option><option>Supporting character</option><option>Antagonist</option><option>Mentor</option><option>Other</option></select></label><label className="form-label">A first impression<textarea rows={3} placeholder="A look, a feeling, a detail you can&apos;t forget..."/></label><div className="quick-style-preview"><span className="quick-style-avatar">{name.trim().charAt(0).toUpperCase() || '?'}</span><span><strong>Portrait style</strong><small>Watercolor storybook · matches this world</small></span><Sparkles size={15}/></div><button className="create-button quick-save" type="submit">{saved ? <Check size={15}/> : <Sparkles size={15}/>} {saved ? 'Character added' : 'Add to the cast'}</button></form></aside></div>
}
