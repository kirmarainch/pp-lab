import { useId, useState, type FormEvent, type KeyboardEvent } from 'react'
import { assetUrl } from '../../lib/asset'
import { useLabStore } from '../../lib/store'
import { EXPERIMENT_TEMPLATES } from '../../lib/templates'
import type { ExperimentFamily } from '../../lib/schema'
import type { Theme } from '../../lib/theme'
import { AiIcon, ArrowRightIcon, MoonIcon, SunIcon } from '../ui/Icons'
import { FlowField } from './FlowField'

const AI_CHIP_LABEL = {
  off: '连接 AI',
  untested: 'AI 未测试',
  connected: 'AI 已连接',
  error: 'AI 连接失败',
} as const

interface EntryScreenProps {
  theme: Theme
  onToggleTheme: () => void
  onDismiss: () => void
}

export function EntryScreen({ theme, onToggleTheme, onDismiss }: EntryScreenProps) {
  const aiKey = useLabStore((state) => state.aiKey)
  const aiStatus = useLabStore((state) => state.aiStatus)
  const aiModel = useLabStore((state) => state.aiConfig.model)
  const hasExperiment = useLabStore((state) => state.experiment !== null)
  const setAiPanelOpen = useLabStore((state) => state.setAiPanelOpen)
  const createExperimentFromAi = useLabStore((state) => state.createExperimentFromAi)
  const createExperiment = useLabStore((state) => state.createExperiment)

  const questionId = useId()
  const detailId = useId()
  const [question, setQuestion] = useState('')
  const [detail, setDetail] = useState('')
  const [detailOpen, setDetailOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    if (busy) return
    if (!aiKey) {
      setError('先连接 AI，或者从下面的示例开始。')
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await createExperimentFromAi({ question, description: detail })
      if (result.ok) onDismiss()
      else setError(result.message ?? 'AI 生成失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submit()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submit()
    }
  }

  const handleExample = async (family: ExperimentFamily, name: string) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (await createExperiment(family, name)) onDismiss()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="entry">
      <FlowField theme={theme} />
      <div className="entry-vignette" aria-hidden="true" />

      <header className="entry-top">
        <div className="brand">
          <img className="brand-plaque" src={assetUrl('icon.png')} alt="PP Lab 图标" />
          <span className="brand-word">
            PP
            <span className="brand-mark" aria-hidden="true" />
            <span className="thin">LAB</span>
          </span>
        </div>
        <div className="entry-top-right">
          <button
            type="button"
            className="theme-toggle"
            data-theme={theme}
            onClick={onToggleTheme}
            aria-label={theme === 'light' ? '切换到夜晚模式' : '切换到白天模式'}
            aria-pressed={theme === 'dark'}
          >
            <SunIcon />
            <MoonIcon />
            <span className="theme-toggle-thumb" aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`chip ai-chip is-${aiStatus}`}
            onClick={() => setAiPanelOpen(true)}
            title="连接你自己的模型接口，让 AI 现场搭建场景"
            data-ai-status={aiStatus}
          >
            <AiIcon />
            {AI_CHIP_LABEL[aiStatus]}
          </button>
        </div>
      </header>

      <main className="entry-main">
        <p className="entry-eyebrow">悖论与可能性实验室 · Paradox &amp; Possibility Lab</p>
        <h1 className="entry-title">你想检验什么问题？</h1>

        <form className="entry-form" onSubmit={handleSubmit}>
          <label className="entry-question-label" htmlFor={questionId}>
            问题
          </label>
          <textarea
            id={questionId}
            className="entry-question"
            value={question}
            onChange={(event) => {
              setQuestion(event.target.value)
              if (error) setError('')
            }}
            onKeyDown={handleKeyDown}
            maxLength={120}
            rows={2}
            placeholder="写下你想检验的问题"
            spellCheck={false}
            autoFocus
            disabled={busy}
          />

          {detailOpen && (
            <textarea
              id={detailId}
              className="entry-detail"
              value={detail}
              onChange={(event) => setDetail(event.target.value)}
              maxLength={600}
              rows={3}
              placeholder="补充情境（可选）：实验里有哪些对象、谁在观察或检验、争的是什么"
              spellCheck={false}
              disabled={busy}
            />
          )}

          <div className="entry-actions">
            <button type="submit" className="btn btn-primary entry-submit" disabled={busy}>
              {busy ? 'AI 正在搭建场景…' : '让 AI 搭这个场景'}
              <ArrowRightIcon />
            </button>
            <button
              type="button"
              className="entry-text-btn"
              onClick={() => setDetailOpen((open) => !open)}
              disabled={busy}
              aria-expanded={detailOpen}
              aria-controls={detailOpen ? detailId : undefined}
            >
              {detailOpen ? '收起情境' : '补充情境（可选）'}
            </button>
            {aiKey ? (
              <span className="entry-hint">使用 {aiModel.trim() || '未命名模型'} · 费用由你的服务商收取</span>
            ) : (
              <button
                type="button"
                className="entry-text-btn"
                onClick={() => setAiPanelOpen(true)}
                disabled={busy}
              >
                先连接 AI
              </button>
            )}
          </div>

          {error && (
            <p className="form-error entry-error" role="alert">
              {error}
            </p>
          )}
        </form>
      </main>

      <footer className="entry-foot">
        <span className="entry-foot-label">或者从一个示例开始</span>
        <div className="entry-examples">
          {EXPERIMENT_TEMPLATES.map((template) => (
            <button
              key={template.family}
              type="button"
              className="entry-example"
              onClick={() => void handleExample(template.family, template.name)}
              disabled={busy}
            >
              {template.name}
            </button>
          ))}
        </div>
        {hasExperiment && (
          <button type="button" className="entry-text-btn entry-back" onClick={onDismiss}>
            返回当前实验
          </button>
        )}
      </footer>
    </div>
  )
}
