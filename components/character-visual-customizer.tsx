'use client'

import { useState } from 'react'
import { Check, Glasses, Palette, RefreshCw, Sparkles } from 'lucide-react'

const hairStyles = ['Loose waves', 'Soft braid', 'Tucked bob']
const hairColors = [
  { name: 'Espresso', color: '#4b352e' },
  { name: 'Chestnut', color: '#89553c' },
  { name: 'Copper', color: '#bd7351' },
  { name: 'Silver ash', color: '#a9a6ae' },
]
const eyeColors = [
  { name: 'Moss green', color: '#71816b' },
  { name: 'Hazel', color: '#a8794d' },
  { name: 'Storm blue', color: '#758da2' },
  { name: 'Warm brown', color: '#684b3d' },
]
const skinTones = [
  { name: 'Warm umber', color: '#a86f55' },
  { name: 'Golden tan', color: '#cb9673' },
  { name: 'Olive', color: '#b58e70' },
  { name: 'Rose beige', color: '#d6ad9b' },
]
const filters: Record<string, string> = {
  Espresso: 'saturate(.72) brightness(.92)',
  Chestnut: 'sepia(.12) saturate(1.12)',
  Copper: 'sepia(.22) saturate(1.24) hue-rotate(-7deg)',
  'Silver ash': 'saturate(.58) brightness(1.08)',
}
const eyeFilters: Record<string, string> = {
  'Moss green': 'hue-rotate(0deg)',
  Hazel: 'hue-rotate(-4deg) saturate(1.06)',
  'Storm blue': 'hue-rotate(7deg) saturate(.96)',
  'Warm brown': 'sepia(.06)',
}
const skinFilters: Record<string, string> = {
  'Warm umber': 'brightness(1)',
  'Golden tan': 'sepia(.06) brightness(1.02)',
  Olive: 'sepia(.08) hue-rotate(-3deg)',
  'Rose beige': 'sepia(.04) saturate(.94) brightness(1.04)',
}

interface CharacterVisualCustomizerProps {
  character?: any
  onSave?: (visual: any) => void
}

export function CharacterVisualCustomizer({ character, onSave }: CharacterVisualCustomizerProps) {
  const initial = character?.visual || {}
  const [hairStyle, setHairStyle] = useState(initial.hairstyle || 'Loose waves')
  const [hairLength, setHairLength] = useState(initial.hair_length || 'Shoulder length')
  const [hairColor, setHairColor] = useState(initial.hair_color || 'Espresso')
  const [eyeShape, setEyeShape] = useState(initial.eye_shape || 'Almond')
  const [eyeColor, setEyeColor] = useState(initial.eye_color || 'Moss green')
  const [facialDetail, setFacialDetail] = useState(initial.facial_detail || 'Soft freckles')
  const [skinTone, setSkinTone] = useState(initial.skin_tone || 'Warm umber')
  const [expression, setExpression] = useState(initial.expression || 'Thoughtful')
  const [outfit, setOutfit] = useState(initial.outfit || 'Field coat')
  const [accessories, setAccessories] = useState<string[]>(initial.accessories || ['Brass compass'])
  const [artStyle, setArtStyle] = useState(initial.art_style || 'Watercolor storybook')
  const [saved, setSaved] = useState(false)
  const [refreshed, setRefreshed] = useState(false)

  const characterName = character?.name || 'Mara Venn'

  function toggleAccessory(item: string) {
    setAccessories((current) => current.includes(item) ? current.filter((value) => value !== item) : [...current, item])
    setSaved(false)
  }

  function handleSave() {
    const visual = {
      hairstyle: hairStyle,
      hair_length: hairLength,
      hair_color: hairColor,
      eye_shape: eyeShape,
      eye_color: eyeColor,
      skin_tone: skinTone,
      facial_detail: facialDetail,
      expression,
      outfit,
      accessories,
      art_style: artStyle,
    }
    onSave?.(visual)
    setSaved(true)
  }

  return (
    <section className="visual-customizer studio-card" aria-labelledby="visual-customizer-title">
      <div className="visual-customizer-header">
        <div>
          <span className="section-kicker"><Palette size={14}/> VISUAL LOOK & STYLE</span>
          <h2 id="visual-customizer-title">A face that feels like {characterName.split(' ')[0]}.</h2>
          <p>Small details make a character unmistakably your own.</p>
        </div>
        <span className="visual-sync"><span/> Consistent across scenes</span>
      </div>
      <div className="visual-editor-grid">
        <div className={`portrait-preview art-${artStyle === 'Ink & wash' ? 'ink' : artStyle === 'Soft pastel' ? 'pastel' : 'watercolor'}`}>
          <img
            src={character?.portrait_url || '/worlds/mara-portrait.png'}
            alt={`Illustrated portrait preview of ${characterName}`}
            style={{
              filter: `${filters[hairColor] || ''} ${eyeFilters[eyeColor] || ''} ${skinFilters[skinTone] || ''}`,
              transform: hairStyle === 'Soft braid' ? 'scale(1.025)' : hairStyle === 'Tucked bob' ? 'scale(1.045)' : 'scale(1)',
            }}
          />
          <div className="portrait-vignette" />
          <span className="portrait-live"><span/> LIVE PREVIEW</span>
          {accessories.includes('Round glasses') && <span className="portrait-glasses" aria-label="Round glasses selected"><Glasses size={22}/></span>}
          {accessories.includes('Star pin') && <span className="portrait-star-pin" aria-label="Star pin selected"><Sparkles size={13}/></span>}
          <div className="portrait-preview-caption">
            <span>{characterName.toUpperCase()} · CHARACTER PORTRAIT</span>
            <strong>{expression}</strong>
            <small>{hairLength} {hairStyle} · {hairColor} hair · {eyeShape} {eyeColor} eyes</small>
            <small>{skinTone} · {facialDetail} · {outfit}{accessories.length ? ` · ${accessories.join(', ')}` : ''}</small>
          </div>
          {refreshed && <span className="portrait-refreshed"><Check size={12}/> Portrait refreshed</span>}
        </div>
        <div className="look-controls">
          <div className="look-control">
            <div className="look-label"><strong>Hairstyle</strong><span>{hairStyle}</span></div>
            <div className="look-pills" role="group" aria-label="Hairstyle">
              {hairStyles.map((style) => <button key={style} className={hairStyle === style ? 'chosen' : ''} aria-pressed={hairStyle === style} onClick={() => { setHairStyle(style); setSaved(false) }}>{style}</button>)}
            </div>
          </div>
          <div className="look-control">
            <div className="look-label"><strong>Hair length</strong><span>{hairLength}</span></div>
            <div className="look-pills compact" role="group" aria-label="Hair length">
              {['Short', 'Shoulder length', 'Long'].map((item) => <button key={item} className={hairLength === item ? 'chosen' : ''} aria-pressed={hairLength === item} onClick={() => { setHairLength(item); setSaved(false) }}>{item}</button>)}
            </div>
          </div>
          <div className="look-control">
            <div className="look-label"><strong>Hair color</strong><span>{hairColor}</span></div>
            <div className="swatch-list" role="group" aria-label="Hair color">
              {hairColors.map((item) => <button key={item.name} className={`color-swatch ${hairColor === item.name ? 'chosen' : ''}`} style={{ '--swatch': item.color } as React.CSSProperties} aria-label={item.name} aria-pressed={hairColor === item.name} onClick={() => { setHairColor(item.name); setSaved(false) }}>{hairColor === item.name && <Check size={12}/>}</button>)}
            </div>
          </div>
          <div className="look-control">
            <div className="look-label"><strong>Eye shape</strong><span>{eyeShape}</span></div>
            <div className="look-pills compact" role="group" aria-label="Eye shape">
              {['Almond', 'Round', 'Hooded'].map((item) => <button key={item} className={eyeShape === item ? 'chosen' : ''} aria-pressed={eyeShape === item} onClick={() => { setEyeShape(item); setSaved(false) }}>{item}</button>)}
            </div>
          </div>
          <div className="look-control">
            <div className="look-label"><strong>Eye color</strong><span>{eyeColor}</span></div>
            <div className="swatch-list" role="group" aria-label="Eye color">
              {eyeColors.map((item) => <button key={item.name} className={`color-swatch ${eyeColor === item.name ? 'chosen' : ''}`} style={{ '--swatch': item.color } as React.CSSProperties} aria-label={item.name} aria-pressed={eyeColor === item.name} onClick={() => { setEyeColor(item.name); setSaved(false) }}>{eyeColor === item.name && <Check size={12}/>}</button>)}
            </div>
          </div>
          <div className="look-control">
            <div className="look-label"><strong>Skin tone</strong><span>{skinTone}</span></div>
            <div className="swatch-list" role="group" aria-label="Skin tone">
              {skinTones.map((item) => <button key={item.name} className={`color-swatch skin-swatch ${skinTone === item.name ? 'chosen' : ''}`} style={{ '--swatch': item.color } as React.CSSProperties} aria-label={item.name} aria-pressed={skinTone === item.name} onClick={() => { setSkinTone(item.name); setSaved(false) }}>{skinTone === item.name && <Check size={12}/>}</button>)}
            </div>
          </div>
          <div className="look-control">
            <div className="look-label"><strong>Facial details</strong><span>{facialDetail}</span></div>
            <div className="look-pills compact" role="group" aria-label="Facial details">
              {['Soft freckles', 'Beauty mark', 'Clean features'].map((item) => <button key={item} className={facialDetail === item ? 'chosen' : ''} aria-pressed={facialDetail === item} onClick={() => { setFacialDetail(item); setSaved(false) }}>{item}</button>)}
            </div>
          </div>
          <div className="look-control">
            <div className="look-label"><strong>Expression</strong><span>{expression}</span></div>
            <div className="look-pills compact" role="group" aria-label="Expression">
              {['Thoughtful', 'Curious', 'Resolute'].map((item) => <button key={item} className={expression === item ? 'chosen' : ''} aria-pressed={expression === item} onClick={() => { setExpression(item); setSaved(false) }}>{item}</button>)}
            </div>
          </div>
          <div className="look-control">
            <div className="look-label"><strong>Signature outfit</strong><span>{outfit}</span></div>
            <div className="look-pills compact" role="group" aria-label="Signature outfit">
              {['Field coat', 'Travel cloak', 'Market dress'].map((item) => <button key={item} className={outfit === item ? 'chosen' : ''} aria-pressed={outfit === item} onClick={() => { setOutfit(item); setSaved(false) }}>{item}</button>)}
            </div>
          </div>
          <div className="look-control">
            <div className="look-label"><strong>Accessories</strong><span>Choose the little things</span></div>
            <div className="look-pills compact" role="group" aria-label="Accessories">
              {['Brass compass', 'Round glasses', 'Star pin'].map((item) => <button key={item} className={accessories.includes(item) ? 'chosen' : ''} aria-pressed={accessories.includes(item)} onClick={() => { toggleAccessory(item) }}>{item}</button>)}
            </div>
          </div>
          <div className="look-control">
            <div className="look-label"><strong>Art style</strong><span>{artStyle}</span></div>
            <div className="look-pills compact" role="group" aria-label="Art style">
              {['Watercolor storybook', 'Ink & wash', 'Soft pastel'].map((item) => <button key={item} className={artStyle === item ? 'chosen' : ''} aria-pressed={artStyle === item} onClick={() => { setArtStyle(item); setSaved(false) }}>{item}</button>)}
            </div>
          </div>
        </div>
      </div>
      <div className="visual-customizer-footer">
        <p><Sparkles size={14}/> These choices are a guide for a consistent portrait across panels.</p>
        <div>
          <button className="studio-outline" onClick={() => { setRefreshed(!refreshed); setSaved(false) }}><RefreshCw size={13}/> Generate portrait</button>
          <button className="create-button visual-save" onClick={handleSave}>
            <Check size={14}/> {saved ? 'Look saved' : 'Save character look'}
          </button>
        </div>
      </div>
    </section>
  )
}
