import { lazy, Suspense, useEffect, useState } from 'react'
import { assetUrl } from './lib/asset'
import { applyTheme, getInitialTheme, type Theme } from './lib/theme'
import { useLabStore } from './lib/store'
import { TopBar } from './components/layout/TopBar'
import { LeftRail } from './components/layout/LeftRail'
import { BottomTrack } from './components/layout/BottomTrack'
import { RightPanel } from './components/panel/RightPanel'
import { EntryScreen } from './components/entry/EntryScreen'
import { Toast } from './components/ui/Toast'
import { BetaGate } from './components/BetaGate'
import { isBetaUnlocked, unlockBeta } from './lib/beta'

const AiPanel = lazy(() => import('./components/panel/AiPanel').then((m) => ({ default: m.AiPanel })))
const ExperimentsPanel = lazy(() => import('./components/panel/ExperimentsPanel').then((m) => ({ default: m.ExperimentsPanel })))
const SceneEditorPanel = lazy(() => import('./components/panel/SceneEditorPanel').then((m) => ({ default: m.SceneEditorPanel })))
const StagePanel = lazy(() => import('./components/stage/StagePanel').then((m) => ({ default: m.StagePanel })))

function BootScreen({ standalone = false }: { standalone?: boolean }) {
  return (
    <div
      className={`boot-screen ${standalone ? 'is-standalone' : ''}`}
      role="status"
      aria-live="polite"
    >
      <img className="boot-icon" src={assetUrl('icon.png')} alt="" />
      <div className="boot-title">PP LAB</div>
      <div className="boot-sub">正在载入</div>
      <div className="boot-line" aria-hidden="true" />
    </div>
  )
}

export default function App() {
  const hydrate = useLabStore((state) => state.hydrate)
  const hydrated = useLabStore((state) => state.hydrated)
  const experiment = useLabStore((state) => state.experiment)
  const aiPanelOpen = useLabStore((state) => state.aiPanelOpen)
  const experimentsPanelOpen = useLabStore((state) => state.experimentsPanelOpen)
  const sceneEditorOpen = useLabStore((state) => state.sceneEditorOpen)
  const [theme, setTheme] = useState<Theme>(getInitialTheme)
  const [unlocked, setUnlocked] = useState(isBetaUnlocked)
  // ?entry=1 可以随时回到起点页，不影响已有实验。
  const [entryOpen, setEntryOpen] = useState(
    () => new URLSearchParams(window.location.search).has('entry'),
  )

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  const toggleTheme = () => setTheme((current) => (current === 'light' ? 'dark' : 'light'))

  if (!unlocked) {
    return (
      <BetaGate
        onUnlock={() => {
          unlockBeta()
          setUnlocked(true)
        }}
      />
    )
  }

  const overlays = (
    <Suspense fallback={null}>
      {aiPanelOpen && <AiPanel />}
      {experimentsPanelOpen && <ExperimentsPanel />}
      {sceneEditorOpen && <SceneEditorPanel />}
    </Suspense>
  )

  if (!hydrated) return <BootScreen standalone />

  if (entryOpen || !experiment) {
    return (
      <>
        <EntryScreen theme={theme} onToggleTheme={toggleTheme} onDismiss={() => setEntryOpen(false)} />
        {overlays}
        <Toast />
      </>
    )
  }

  return (
    <div className="app-shell">
      <TopBar theme={theme} onToggleTheme={toggleTheme} />
      <main className="main-grid">
        <LeftRail />
        <Suspense fallback={<BootScreen />}>
          <StagePanel theme={theme} />
        </Suspense>
        <RightPanel />
      </main>
      <BottomTrack />
      {overlays}
      <Toast />
    </div>
  )
}
