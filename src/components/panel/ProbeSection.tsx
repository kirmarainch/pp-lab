import { useEffect, useRef, useState } from 'react'
import { PROBE_STATUS_LABEL, resolveStance } from '../../lib/content'
import { probeTurns } from '../../lib/probe'
import { useLabStore, type ProbeAction } from '../../lib/store'
import { ArrowRightIcon, ProbeIcon } from '../ui/Icons'

export function ProbeSection() {
  const experiment = useLabStore((state) => state.experiment)
  const runProbe = useLabStore((state) => state.runProbe)
  const replyToProbe = useLabStore((state) => state.replyToProbe)
  const applyProbeSuggestion = useLabStore((state) => state.applyProbeSuggestion)
  const dismissProbeSuggestion = useLabStore((state) => state.dismissProbeSuggestion)
  const resolveProbe = useLabStore((state) => state.resolveProbe)
  const setAiPanelOpen = useLabStore((state) => state.setAiPanelOpen)
  const probeRunningExperimentId = useLabStore((state) => state.probeRunningExperimentId)
  const probeRunning = probeRunningExperimentId === experiment?.id
  const probeBusy = probeRunningExperimentId !== null
  const aiKey = useLabStore((state) => state.aiKey)

  const revisionPending = useLabStore((state) => state.revisionPending)
  const sectionRef = useRef<HTMLElement>(null)
  const [mode, setMode] = useState<'idle' | 'reply' | 'revise'>('idle')
  const [revisedClaim, setRevisedClaim] = useState('')
  const [response, setResponse] = useState('')
  const [pending, setPending] = useState(false)

  useEffect(() => {
    setMode('idle')
    setResponse('')
  }, [experiment?.probe?.id])

  if (!experiment) return null

  const probe = experiment.probe
  const conditions = experiment.sceneSpec.conditions
  const currentStates = Object.fromEntries(
    conditions.map((condition) => [condition.id, condition.value]),
  )
  const stale = probe
    ? probe.claimSnapshot === undefined ||
      probe.claimSnapshot !== experiment.claim ||
      probe.stanceId !== experiment.stanceId ||
      Object.entries(probe.conditionStates).some(
        ([conditionId, value]) => currentStates[conditionId] !== value,
      )
    : false
  const probeStance = resolveStance(experiment, probe?.stanceId ?? null)
  const targetCondition = probe?.targetConditionId
    ? conditions.find((condition) => condition.id === probe.targetConditionId)
    : undefined

  // 卡片展示最新一轮异议与追问；更早的轮次放进对话记录。
  const turns = probe ? probeTurns(probe) : []
  const latestObjection = [...turns].reverse().find((turn) => turn.kind === 'objection')
  const latestQuestion = [...turns].reverse().find((turn) => turn.kind === 'question')
  const thread = turns.filter((turn) => turn !== latestObjection && turn !== latestQuestion)
  const suggestion = probe?.suggestion

  const handleAction = async (action: ProbeAction, text?: string) => {
    if (pending || revisionPending) return
    setPending(true)
    try {
      const saved = await resolveProbe(action, text, action === 'revise' ? revisedClaim : undefined)
      if (saved) {
        setMode('idle')
        setResponse('')
      }
    } finally {
      setPending(false)
    }
  }

  const handleReply = async () => {
    if (pending || revisionPending || probeBusy) return
    setPending(true)
    try {
      const sent = await replyToProbe(response)
      if (sent) {
        setMode('idle')
        setResponse('')
      }
    } finally {
      setPending(false)
    }
  }

  const handleApply = async () => {
    if (pending || revisionPending) return
    setPending(true)
    try {
      await applyProbeSuggestion()
    } finally {
      setPending(false)
    }
  }

  const handleRunProbe = () => {
    if (!aiKey) {
      setAiPanelOpen(true)
      return
    }
    setMode('idle')
    setResponse('')
    runProbe()
    requestAnimationFrame(() => {
      sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
  }

  return (
    <section ref={sectionRef} className="section" aria-labelledby="probe-heading">
      <div className="section-head">
        <span className="section-title" id="probe-heading">
          探针 / Probe
        </span>
      </div>

      {!probe ? (
        <>
          <button type="button" className={`probe-launch ${probeRunning ? 'is-running' : ''}`} onClick={handleRunProbe} aria-busy={probeRunning} disabled={pending || revisionPending || probeBusy || mode !== 'idle'}>
            <span className="launch-label">
              <ProbeIcon />
              {probeRunning ? '正在生成异议…' : aiKey ? '让 AI 对当前前提运行探针' : '连接 AI 后才能运行探针'}
            </span>
            {probeRunning ? <span className="probe-spinner" aria-hidden="true" /> : <ArrowRightIcon className="arrow" />}
          </button>
        </>
      ) : (
        <>
          <div className="probe-card">
            <div className="probe-card-head">
              <span className="probe-tag">Latest objection / 最新异议</span>
              <span className={`status-tag is-${probe.status}`}>
                {PROBE_STATUS_LABEL[probe.status]}
              </span>
            </div>

            <div className="probe-target">
              <span className="probe-target-label">Target premise</span>
              {targetCondition && (
                <span className="probe-target-pill">目标前提 · {targetCondition.label}</span>
              )}
              <span className="probe-target-text">{probe.targetPremise}</span>
            </div>

            <p className="probe-objection">{probe.objection}</p>

            <div className="probe-question">
              <span className="q-mark" aria-hidden="true">
                ?
              </span>
              <span>{probe.question}</span>
            </div>

            <div className="probe-conditions" aria-label="探针生成时的条件快照">
              {conditions.map((condition) => (
                <span
                  key={condition.id}
                  className={`cond-chip ${
                    probe.conditionStates[condition.id] ? 'is-on' : ''
                  }`}
                >
                  {condition.label} · {probe.conditionStates[condition.id] ? '开' : '关'}
                </span>
              ))}
            </div>

            <div className="probe-note">
              {probeStance ? probeStance.name : '未选择立场'} ·{' '}
              {probe.origin === 'ai' ? `AI 生成 · ${probe.model ?? '未知模型'}` : '本地规则'}
            </div>
            {probeStance?.sources[0] && (
              <a
                className="probe-source"
                href={probeStance.sources[0].url}
                target="_blank"
                rel="noreferrer"
              >
                {probeStance.sources[0].citation} ↗
              </a>
            )}

            {probe.status === 'open' && mode === 'idle' && (
              <div className="probe-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setMode('reply')}
                  disabled={pending || revisionPending || probeBusy || !aiKey}
                  title={aiKey ? undefined : '需要先连接 AI'}
                >
                  回应
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setRevisedClaim(experiment.claim)
                    setMode('revise')
                  }}
                  disabled={pending || revisionPending || probeBusy}
                >
                  修改前提
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleAction('retain')}
                  disabled={pending || revisionPending || probeBusy}
                >
                  保留异议
                </button>
              </div>
            )}

            {mode !== 'idle' && (
              <div className="response-form">
                {mode === 'revise' && (
                  <textarea
                    className="claim-input"
                    value={revisedClaim}
                    onChange={(event) => setRevisedClaim(event.target.value)}
                    maxLength={280}
                    aria-label="你的判断"
                    disabled={pending}
                    autoFocus
                  />
                )}
                <textarea
                  className="response-input"
                  value={response}
                  onChange={(event) => setResponse(event.target.value)}
                  placeholder={mode === 'reply' ? '写下你的回应，探针会就同一问题继续追问' : '（待填写）'}
                  aria-label={mode === 'reply' ? '你的回应' : '你的理由'}
                  disabled={pending}
                  autoFocus={mode === 'reply'}
                />
                {mode === 'reply' && (
                  <p className="probe-reply-hint">
                    回应只会追加一轮对话，不会终结探针；想收束时选「保留异议」或「修改前提」。
                  </p>
                )}
                {!aiKey && (
                  <p className="probe-reply-hint">
                    探针由你自己的模型生成，没有连接 AI 时无法运行或继续追问。
                  </p>
                )}
                <div className="response-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setMode('idle')}
                    disabled={pending}
                  >
                    取消
                  </button>
                  {mode === 'reply' ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => void handleReply()}
                      disabled={pending || revisionPending || probeBusy || !response.trim()}
                    >
                      {aiKey ? '发送并让 AI 追问' : '发送'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => void handleAction('revise', response)}
                      disabled={pending || revisionPending || !response.trim() ||
                        (!revisedClaim.trim() || revisedClaim.trim() === experiment.claim.trim())}
                    >
                      记入反例轨道
                    </button>
                  )}
                </div>
              </div>
            )}

            {probe.status !== 'open' && (
              <div className="probe-response">
                <strong>{PROBE_STATUS_LABEL[probe.status]}</strong>
                {probe.response ? ` · ${probe.response}` : ''}
              </div>
            )}
          </div>

          {suggestion && (
            <div className="probe-suggestion">
              <div className="probe-suggestion-head">修改建议 · 需要你确认</div>
              <p className="probe-suggestion-text">{suggestion.text}</p>
              {suggestion.claimRewrite && (
                <p className="probe-suggestion-line">
                  <span className="probe-suggestion-label">改写主张</span>
                  {suggestion.claimRewrite}
                </p>
              )}
              {(suggestion.conditionChanges ?? []).map((change) => {
                const condition = conditions.find((item) => item.id === change.conditionId)
                if (!condition) return null
                return (
                  <p key={change.conditionId} className="probe-suggestion-line">
                    <span className="probe-suggestion-label">关闭「{condition.label}」</span>
                    {change.why}
                  </p>
                )
              })}
              <div className="probe-suggestion-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void handleApply()}
                  disabled={pending || revisionPending || probeBusy}
                >
                  采纳并记入版本
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={dismissProbeSuggestion}
                  disabled={pending || revisionPending || probeBusy}
                >
                  不采纳
                </button>
              </div>
            </div>
          )}

          {thread.length > 0 && (
            <ol className="probe-thread" aria-label="对话记录">
              {thread.map((turn) => (
                <li key={turn.id} className={`probe-turn is-${turn.role}`}>
                  <span className="probe-turn-role">{turn.role === 'ai' ? '探针' : '你'}</span>
                  <span className="probe-turn-text">{turn.text}</span>
                </li>
              ))}
            </ol>
          )}

          {stale && <div className="stale-note">快照已过期。</div>}

          <button type="button" className={`probe-launch ${probeRunning ? 'is-running' : ''}`} onClick={handleRunProbe} aria-busy={probeRunning} disabled={pending || revisionPending || probeBusy || mode !== 'idle'}>
            <span className="launch-label">
              <ProbeIcon />
              {probeRunning ? '正在生成异议…' : !aiKey ? '连接 AI 后才能重新探针' : stale ? '对当前前提重新探针' : '再运行一次探针'}
            </span>
            {probeRunning ? <span className="probe-spinner" aria-hidden="true" /> : <ArrowRightIcon className="arrow" />}
          </button>
        </>
      )}
    </section>
  )
}
