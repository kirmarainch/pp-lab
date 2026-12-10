import { useState } from 'react'
import { CUSTOM_LENS_ID, resolveStance, stancesFor } from '../../lib/content'
import { useLabStore } from '../../lib/store'

const STANCE_BADGE = {
  'theory-user': '你的理论',
  'theory-ai': 'AI 建议 · 请核实',
  lens: '本实验视角',
  classic: '经典示例',
} as const

export function JudgmentSection() {
  const experiment = useLabStore((state) => state.experiment)
  const revisionPending = useLabStore((state) => state.revisionPending)
  const aiKey = useLabStore((state) => state.aiKey)
  const updateClaim = useLabStore((state) => state.updateClaim)
  const setQuestion = useLabStore((state) => state.setQuestion)
  const setStance = useLabStore((state) => state.setStance)
  const suggestTheories = useLabStore((state) => state.suggestTheories)
  const addTheory = useLabStore((state) => state.addTheory)
  const removeTheory = useLabStore((state) => state.removeTheory)

  const [suggesting, setSuggesting] = useState(false)
  const [theoryError, setTheoryError] = useState('')
  const [adding, setAdding] = useState(false)
  const [theoryName, setTheoryName] = useState('')
  const [theorySummary, setTheorySummary] = useState('')

  if (!experiment) return null

  const selectedStance = resolveStance(experiment, experiment.stanceId)
  const stances = stancesFor(experiment)
  const theories = experiment.theories ?? []

  const handleSuggest = async () => {
    if (suggesting) return
    setSuggesting(true)
    setTheoryError('')
    try {
      const result = await suggestTheories()
      if (!result.ok) setTheoryError(result.message ?? 'AI 推荐失败。')
    } finally {
      setSuggesting(false)
    }
  }

  const handleAdd = () => {
    if (addTheory({ name: theoryName, summary: theorySummary })) {
      setTheoryName('')
      setTheorySummary('')
      setAdding(false)
    }
  }

  return (
    <section className="section" aria-labelledby="claim-heading">
      <div className="section-head">
        <span className="section-title" id="claim-heading">
          判断 / Claim
        </span>
      </div>

      <div>
        <div className="field-label">
          <span>问题</span>
          <span>{(experiment.question ?? '').length}/120</span>
        </div>
        <textarea
          className="claim-input question-input"
          value={experiment.question ?? ''}
          maxLength={120}
          rows={2}
          disabled={revisionPending}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="（待填写）"
          aria-label="你想检验的问题"
          spellCheck={false}
        />
      </div>

      <div className="section-head">
        <span className="section-title">理论 / Theories</span>
      </div>

      <div className="theory-block">
        {theories.length === 0 && (
          <p className="theory-empty">
            先写下问题，再让 AI 推荐相关理论，或者把你知道的理论写进来。
          </p>
        )}

        {theories.map((theory) => (
          <article key={theory.id} className="theory-card">
            <div className="theory-head">
              <span className="theory-name">{theory.name}</span>
              <span className={`theory-badge is-${theory.origin}`}>
                {theory.origin === 'ai' ? 'AI 建议 · 请核实' : '你的理论'}
              </span>
              <button
                type="button"
                className="theory-remove"
                onClick={() => removeTheory(theory.id)}
                disabled={revisionPending}
                aria-label={`删除 ${theory.name}`}
                title="删除这个理论"
              >
                ×
              </button>
            </div>
            <p className="theory-summary">{theory.summary}</p>
            {theory.verdict && <p className="theory-verdict">它会怎么看：{theory.verdict}</p>}
            {(theory.citations ?? []).map((cite) => (
              <a
                key={cite.url}
                className="theory-cite"
                href={cite.url}
                target="_blank"
                rel="noreferrer"
              >
                {cite.citation} ↗
              </a>
            ))}
          </article>
        ))}

        {theoryError && (
          <div className="form-error" role="alert">
            {theoryError}
          </div>
        )}

        <div className="theory-actions">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => void handleSuggest()}
            disabled={suggesting || revisionPending}
          >
            {suggesting ? 'AI 正在检索…' : aiKey ? '让 AI 推荐相关理论' : '连接 AI 后可推荐'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setAdding((open) => !open)}
            disabled={revisionPending}
          >
            {adding ? '取消' : '自己写一个'}
          </button>
        </div>

        {adding && (
          <div className="theory-form">
            <input
              className="field-input"
              value={theoryName}
              onChange={(event) => setTheoryName(event.target.value)}
              maxLength={40}
              placeholder="理论或立场的名字"
              aria-label="理论名称"
              disabled={revisionPending}
              autoFocus
            />
            <textarea
              className="field-input theory-summary-input"
              value={theorySummary}
              onChange={(event) => setTheorySummary(event.target.value)}
              maxLength={240}
              rows={2}
              placeholder="它主张什么（可留空）"
              aria-label="理论概括"
              disabled={revisionPending}
            />
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={handleAdd}
              disabled={revisionPending || !theoryName.trim()}
            >
              加入
            </button>
          </div>
        )}
      </div>

      <div>
        <div className="field-label">
          <span>主张</span>
          <span>{experiment.claim.length}/280</span>
        </div>
        <textarea
          className="claim-input"
          value={experiment.claim}
          maxLength={280}
          disabled={revisionPending}
          onChange={(event) => updateClaim(event.target.value)}
          placeholder="（待填写）"
          aria-label="你的判断"
          spellCheck={false}
        />
      </div>

      <div className="section-head">
        <span className="section-title">立场 / Stance</span>
      </div>

      <div className="stance-list" role="radiogroup" aria-label="立场">
        {stances.map((stance) => {
          const selected = experiment.stanceId === stance.id
          const badge = stance.origin ? STANCE_BADGE[stance.origin] : null
          return (
            <button
              key={stance.id}
              type="button"
              role="radio"
              disabled={revisionPending}
              aria-checked={selected}
              className="stance-card"
              onClick={() => setStance(stance.id)}
            >
              <span className="stance-radio" aria-hidden="true" />
              <span>
                <span className="stance-head">
                  <span className="stance-name">{stance.name}</span>
                  <span className="stance-en">{stance.en}</span>
                  {badge && stance.id !== CUSTOM_LENS_ID && (
                    <span className="stance-badge">{badge}</span>
                  )}
                  {stance.id === CUSTOM_LENS_ID && (
                    <span className="stance-badge">本实验视角</span>
                  )}
                </span>
                <span className="stance-summary">{stance.summary}</span>
                {selected && <span className="stance-lens">{stance.lens}</span>}
              </span>
            </button>
          )
        })}
      </div>

      {selectedStance && (
        <div className="stance-detail">
          {selectedStance.commitments.length > 0 && (
            <div className="stance-detail-block">
              <div className="stance-detail-label">核心承诺</div>
              <ul>
                {selectedStance.commitments.map((commitment) => (
                  <li key={commitment}>{commitment}</li>
                ))}
              </ul>
            </div>
          )}

          {selectedStance.objections.length > 0 && (
            <div className="stance-detail-block">
              <div className="stance-detail-label">常见反驳</div>
              <ul>
                {selectedStance.objections.map((objection) => (
                  <li key={objection}>{objection}</li>
                ))}
              </ul>
            </div>
          )}

          <p className="stance-limitation">{selectedStance.limitation}</p>

          {selectedStance.sources.length > 0 && (
            <div className="stance-sources">
              {selectedStance.sources.map((source) => (
                <a
                  key={source.url}
                  className="stance-source"
                  href={source.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {source.citation} ↗
                </a>
              ))}
            </div>
          )}

          <p className="stance-disclaimer">基于其思想的模拟视角，不代表本人发言。</p>
        </div>
      )}
    </section>
  )
}
