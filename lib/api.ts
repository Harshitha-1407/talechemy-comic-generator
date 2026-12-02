export interface World {
  id: string
  title: string
  genre: string
  writing_style?: string
  art_style?: string
  description: string
  first_spark?: string
  story_seed?: string
  character_seed?: string
  status: 'Draft' | 'Completed' | 'Archived'
  cover_url?: string
  word_count: number
  chapter_count: number
  character_count: number
  panel_count: number
  progress?: number
  last_edited?: string
  last_scene_id?: string
  last_chapter_number?: number
  last_scene_number?: number
  last_scene_count?: number
  created_at?: string
  updated_at?: string
  chapters?: Chapter[]
  characters?: Character[]
  relationships?: Relationship[]
}

export interface Chapter {
  id: string
  world_id: string
  title: string
  position: number
  scenes: Scene[]
}

export interface Scene {
  id: string
  chapter_id: string
  world_id: string
  title: string
  content: string
  notes?: string
  word_count: number
  position: number
  updated_at?: string
}

export interface Character {
  id: string
  world_id: string
  name: string
  role?: string
  age?: number | null
  appearance?: string
  personality?: string
  background?: string
  motivation?: string
  strengths?: string
  weaknesses?: string
  goals?: string
  secrets?: string
  portrait_url?: string
  visual?: {
    hairstyle?: string
    hair_length?: string
    hair_color?: string
    eye_shape?: string
    eye_color?: string
    skin_tone?: string
    facial_detail?: string
    expression?: string
    outfit?: string
    accessories?: string[]
    art_style?: string
  }
}

export interface Relationship {
  id: string
  world_id: string
  from_character_id: string
  to_character_id: string
  relationship_type: string
  notes?: string
}

export interface Panel {
  id: string
  scene_id: string
  world_id: string
  position: number
  description?: string
  dialogue?: string
  caption?: string
  art_style?: string
  mood?: string
  lighting?: string
  camera?: string
  layout?: string
  image_upload_id?: string
  image_url?: string
  character_refs?: string[]
}

export interface BootstrapData {
  project: {
    id: string
    name: string
    settings: Record<string, any>
  }
  worlds: World[]
}

export async function fetchApi<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {})
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  const response = await fetch(path, {
    credentials: 'include',
    ...options,
    headers,
  })

  const contentType = response.headers.get('content-type') || ''
  const isJson = contentType.includes('application/json')
  const body = isJson ? await response.json() : await response.text()

  if (!response.ok) {
    // A 401 means the Flask session is missing or expired, not that the
    // backend is down. Send the author to the sign-in page instead of
    // showing a misleading "Backend offline" state.
    if (response.status === 401 && typeof window !== 'undefined' && window.location.pathname !== '/login') {
      window.location.assign('/login')
    }
    const errorMsg = body && typeof body === 'object' ? body.error || 'Request failed' : String(body) || 'Request failed'
    throw new Error(errorMsg)
  }

  return body as T
}

export const api = {
  getBootstrap: () => fetchApi<BootstrapData>('/api/bootstrap'),
  getWorlds: () => fetchApi<World[]>('/api/worlds'),
  getWorld: (id: string) => fetchApi<World>(`/api/worlds/${id}`),
  createWorld: (data: Partial<World>) => fetchApi<World>('/api/worlds', { method: 'POST', body: JSON.stringify(data) }),
  updateWorld: (id: string, data: Partial<World>) => fetchApi<World>(`/api/worlds/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteWorld: (id: string) => fetchApi<{ deleted: boolean }>(`/api/worlds/${id}`, { method: 'DELETE' }),
  duplicateWorld: (id: string) => fetchApi<World>(`/api/worlds/${id}/duplicate`, { method: 'POST' }),

  createChapter: (worldId: string, title: string) => fetchApi<Chapter>('/api/chapters', { method: 'POST', body: JSON.stringify({ world_id: worldId, title }) }),
  updateChapter: (id: string, title: string) => fetchApi<Chapter>(`/api/chapters/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  deleteChapter: (id: string) => fetchApi<{ deleted: boolean }>(`/api/chapters/${id}`, { method: 'DELETE' }),
  reorderChapter: (id: string, direction: number) => fetchApi<{ ok: boolean }>(`/api/chapters/${id}/reorder`, { method: 'POST', body: JSON.stringify({ direction }) }),

  createScene: (chapterId: string, title: string) => fetchApi<Scene>('/api/scenes', { method: 'POST', body: JSON.stringify({ chapter_id: chapterId, title }) }),
  getScene: (id: string) => fetchApi<Scene>(`/api/scenes/${id}`),
  updateScene: (id: string, data: Partial<Scene>) => fetchApi<Scene>(`/api/scenes/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteScene: (id: string) => fetchApi<{ deleted: boolean }>(`/api/scenes/${id}`, { method: 'DELETE' }),
  reorderScene: (id: string, direction: number) => fetchApi<{ ok: boolean }>(`/api/scenes/${id}/reorder`, { method: 'POST', body: JSON.stringify({ direction }) }),
  getSceneVersions: (id: string) => fetchApi<any[]>(`/api/scenes/${id}/versions`),
  restoreSceneVersion: (sceneId: string, versionId: string) => fetchApi<Scene>(`/api/scenes/${sceneId}/versions/${versionId}/restore`, { method: 'POST' }),

  createCharacter: (worldId: string, data: Partial<Character>) => fetchApi<Character>('/api/characters', { method: 'POST', body: JSON.stringify({ ...data, world_id: worldId }) }),
  updateCharacter: (id: string, data: Partial<Character>) => fetchApi<Character>(`/api/characters/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteCharacter: (id: string) => fetchApi<{ deleted: boolean }>(`/api/characters/${id}`, { method: 'DELETE' }),

  createRelationship: (worldId: string, data: Partial<Relationship>) => fetchApi<Relationship>('/api/relationships', { method: 'POST', body: JSON.stringify({ ...data, world_id: worldId }) }),
  updateRelationship: (id: string, data: Partial<Relationship>) => fetchApi<Relationship>(`/api/relationships/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteRelationship: (id: string) => fetchApi<{ deleted: boolean }>(`/api/relationships/${id}`, { method: 'DELETE' }),

  getPanels: (sceneId: string) => fetchApi<Panel[]>(`/api/panels?scene_id=${encodeURIComponent(sceneId)}`),
  createPanel: (sceneId: string, data?: Partial<Panel>) => fetchApi<Panel>('/api/panels', { method: 'POST', body: JSON.stringify({ scene_id: sceneId, ...data }) }),
  updatePanel: (id: string, data: Partial<Panel>) => fetchApi<Panel>(`/api/panels/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deletePanel: (id: string) => fetchApi<{ deleted: boolean }>(`/api/panels/${id}`, { method: 'DELETE' }),
  reorderPanel: (id: string, direction: number) => fetchApi<{ ok: boolean }>(`/api/panels/${id}/reorder`, { method: 'POST', body: JSON.stringify({ direction }) }),

  getInsights: (worldId: string) => fetchApi<{ insights: any[]; summary: Record<string, number> }>(`/api/worlds/${worldId}/insights`),
  getSettings: () => fetchApi<Record<string, any>>('/api/settings'),
  updateSettings: (settings: Record<string, any>) => fetchApi<any>('/api/settings', { method: 'PATCH', body: JSON.stringify(settings) }),

  requestSuggestion: (data: { feature: string; world_id: string; scene_id?: string; selection?: string; duration_ms?: number }) =>
    fetchApi<any>('/api/ai/suggestions', { method: 'POST', body: JSON.stringify(data) }),
  decideSuggestion: (id: string, decision: 'accepted' | 'edited' | 'rejected', text: string) =>
    fetchApi<any>(`/api/ai/suggestions/${id}/decision`, { method: 'POST', body: JSON.stringify({ decision, text }) }),
  regenerateSuggestion: (id: string) => fetchApi<any>(`/api/ai/suggestions/${id}/regenerate`, { method: 'POST', body: '{}' }),

  generatePanels: (sceneId: string, count: number, layout = 'Grid') =>
    fetchApi<Panel[]>(`/api/scenes/${sceneId}/panels/generate`, { method: 'POST', body: JSON.stringify({ count, layout }) }),
  regeneratePanel: (panelId: string) => fetchApi<Panel>(`/api/panels/${panelId}/regenerate`, { method: 'POST', body: '{}' }),

  getStudyMetrics: () => fetchApi<any>('/api/study/metrics'),
  getStudyActivity: () => fetchApi<Array<{ date: string; saves: number }>>('/api/study/activity'),
  getStudyRatings: () => fetchApi<any[]>('/api/study/ratings'),
  saveRating: (rating: { satisfaction: number; creative_control: number; ai_helpfulness: number; feedback: string }) =>
    fetchApi<any>('/api/study/ratings', { method: 'POST', body: JSON.stringify(rating) }),
  track: (feature: string, action: string, payload: Record<string, any> = {}, duration_ms = 0, world_id?: string) =>
    fetchApi<any>('/api/study/events', { method: 'POST', body: JSON.stringify({ feature, action, payload, duration_ms, world_id }) }),
  uploadFile: async (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return fetchApi<{ id: string; url: string }>('/api/uploads', { method: 'POST', body: formData })
  },
}
