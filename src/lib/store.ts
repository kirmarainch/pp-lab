import { create } from 'zustand'
import { db } from './db'
import { createSeedExperiment, initialConditionsNote } from './seed'
import { createExperimentFromTemplate, FAMILY_LABEL } from './templates'
import { newId } from './id'
import { runPremiseProbe, runLocalProbeReply, createTurn, withTurns } from './probe'
import { theoryStanceId } from './content'
import {
  generateAiProbe,
  generateAiProbeReply,
  generateAiExperiment,
  suggestTheories,
  loadAiConfig,
  loadApiKey,
  saveAiConfig,
  saveApiKey,
  validateBaseUrl,
  type AiConfig,
} from './ai'
import { assembleScene, createExperimentFromDraft, type SceneDraft } from './sceneDraft'
import { setConditionValue } from './resolveScene'
import { createRevision, nextRevisionNumber } from './revision'
import type { Experiment, ExperimentBrief, ExperimentFamily, Probe, ProbeStatus, Revision, SceneSpec, Theory } from './schema'

type SaveState = 'idle' | 'saving' | 'saved' | 'error'
export type ProbeAction = 'revise' | 'retain'
export type AiStatus = 'off' | 'untested' | 'connected' | 'error'

export interface ExperimentSummary {
  id: string
  title: string
  subtitle: string
  family: ExperimentFamily
  updatedAt: number
  revisionCount: number
}

const ACTIVE_EXPERIMENT_KEY = 'pp-lab.activeExperiment'

function loadActiveExperimentId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_EXPERIMENT_KEY)
  } catch {
    return null
  }
}

function saveActiveExperimentId(id: string) {
  try {
    localStorage.setItem(ACTIVE_EXPERIMENT_KEY, id)
  } catch {
    // 隐私模式下 localStorage 不可用时，仅本次会话记住选择。
  }
}

interface Toast {
  id: number
  text: string
}

interface LabStore {
  experiment: Experiment | null
  revisions: Revision[]
  experiments: ExperimentSummary[]
  selectedRevisionId: string | null
  hydrated: boolean
  saveState: SaveState
  revisionPending: boolean
  toast: Toast | null
  aiConfig: AiConfig
  aiKey: string
  aiStatus: AiStatus
  aiPanelOpen: boolean
  experimentsPanelOpen: boolean
  sceneEditorOpen: boolean
  probeRunningExperimentId: string | null
  hydrate: () => Promise<void>
  toggleCondition: (conditionId: string) => void
  updateClaim: (claim: string) => void
  setQuestion: (question: string) => void
  setStance: (stanceId: string) => void
  suggestTheories: () => Promise<{ ok: boolean; message?: string }>
  addTheory: (input: { name: string; summary: string }) => boolean
  removeTheory: (theoryId: string) => void
  runProbe: () => void
  replyToProbe: (reply: string) => Promise<boolean>
  applyProbeSuggestion: () => Promise<boolean>
  dismissProbeSuggestion: () => void
  resolveProbe: (action: ProbeAction, response?: string, revisedClaim?: string) => Promise<boolean>
  saveVersion: (label: string, reason: string) => Promise<boolean>
  restoreRevision: (revisionId: string) => Promise<boolean>
  selectRevision: (revisionId: string | null) => void
  setAiPanelOpen: (open: boolean) => void
  setExperimentsPanelOpen: (open: boolean) => void
  setSceneEditorOpen: (open: boolean) => void
  applySceneDraft: (draft: SceneDraft, brief?: ExperimentBrief) => Promise<boolean>
  createExperimentFromAi: (input: {
    question: string
    description?: string
    title?: string
    claim?: string
  }) => Promise<{ ok: boolean; message?: string }>
  switchExperiment: (id: string) => Promise<boolean>
  createExperiment: (family: ExperimentFamily, title: string) => Promise<boolean>
  renameExperiment: (id: string, title: string, subtitle: string) => Promise<boolean>
  duplicateExperiment: (id: string) => Promise<boolean>
  deleteExperiment: (id: string) => Promise<boolean>
  saveAiSettings: (config: AiConfig, key: string, testedOk?: boolean) => boolean
  disconnectAi: () => void
  notify: (text: string) => void
}

const ACTION_LABEL: Record<ProbeAction, string> = {
  revise: '修订前提',
  retain: '保留异议',
}

const ACTION_STATUS: Record<ProbeAction, ProbeStatus> = {
  revise: 'revised',
  retain: 'retained',
}

const ACTION_DEFAULT_REASON: Record<ProbeAction, string> = {
  revise: '（待填写：修订理由）',
  retain: '（待填写：保留理由）',
}

let saveTimer: ReturnType<typeof setTimeout> | undefined
let toastTimer: ReturnType<typeof setTimeout> | undefined
let hydrating = false
let writeQueue: Promise<void> = Promise.resolve()

// Keep failed writes from poisoning the queue for later saves.
function enqueueWrite<T>(write: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(write)
  writeQueue = result.then(() => undefined, () => undefined)
  return result
}

function padVersion(version: number): string {
  return String(version).padStart(2, '0')
}

function cloneProbe(probe: Probe | null): Probe | null {
  return probe ? { ...probe, conditionStates: { ...probe.conditionStates } } : null
}

export const useLabStore = create<LabStore>()((set, get) => {
  const notify = (text: string) => {
    set({ toast: { id: Date.now(), text } })
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => set({ toast: null }), 3400)
  }

  const cancelSaveTimer = () => {
    if (saveTimer !== undefined) clearTimeout(saveTimer)
    saveTimer = undefined
  }

  const persistNow = async (experiment: Experiment) => {
    const isCurrentDraft = () =>
      get().experiment === experiment && !get().revisionPending
    if (isCurrentDraft()) set({ saveState: 'saving' })
    try {
      await enqueueWrite(async () => {
        await db.experiments.put(experiment)
      })
      if (isCurrentDraft()) set({ saveState: 'saved' })
    } catch {
      if (isCurrentDraft()) set({ saveState: 'error' })
    }
  }

  const scheduleSave = (experiment: Experiment) => {
    cancelSaveTimer()
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      if (get().revisionPending || get().experiment !== experiment) return
      void persistNow(experiment)
    }, 280)
  }

  const loadExperiment = async (id: string) => {
    const experiment = await db.experiments.get(id)
    if (!experiment) return null
    let revisions = await db.revisions.where('experimentId').equals(id).sortBy('version')
    if (revisions.length === 0) {
      const initial = createRevision(experiment, 1, '初始状态', initialConditionsNote(experiment))
      await enqueueWrite(async () => {
        await db.revisions.put(initial)
      })
      revisions = [initial]
    }
    return { experiment, revisions }
  }

  const buildSummaries = async (experiments: Experiment[]): Promise<ExperimentSummary[]> => {
    const summaries = await Promise.all(
      experiments.map(async (experiment) => ({
        id: experiment.id,
        title: experiment.title,
        subtitle: experiment.subtitle,
        family: experiment.family,
        updatedAt: experiment.updatedAt,
        revisionCount: await db.revisions.where('experimentId').equals(experiment.id).count(),
      })),
    )
    return summaries.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  const refreshSummaries = async () => {
    try {
      const all = await db.experiments.toArray()
      set({ experiments: await buildSummaries(all) })
    } catch {
      // 列表刷新失败不影响当前实验；下次打开面板时再试。
    }
  }

  const flushCurrentDraft = async () => {
    cancelSaveTimer()
    await writeQueue
    const current = get().experiment
    if (current && get().saveState !== 'saved') await persistNow(current)
  }

  const activate = (loaded: { experiment: Experiment; revisions: Revision[] }) => {
    saveActiveExperimentId(loaded.experiment.id)
    set({
      experiment: loaded.experiment,
      revisions: loaded.revisions,
      selectedRevisionId: loaded.revisions.at(-1)?.id ?? null,
      saveState: 'saved',
    })
  }

  const commit = (experiment: Experiment, immediate = false) => {
    if (get().revisionPending) return
    set({ experiment, saveState: 'saving' })
    cancelSaveTimer()
    if (immediate) void persistNow(experiment)
    else scheduleSave(experiment)
  }

  type RevisionChange = {
    experiment: Experiment
    revision: Revision
    notification: string
  }

  const commitRevision = async (
    build: (experiment: Experiment, revisions: Revision[]) => RevisionChange | null,
    failureNotification: string,
  ): Promise<boolean> => {
    if (get().revisionPending || !get().experiment) return false
    // Acquire before the first await: all editing and version actions share this lock.
    set({ revisionPending: true })
    cancelSaveTimer()
    let succeeded = false
    try {
      await writeQueue
      // Read only after older writes finish; guards keep this draft stable until release.
      const { experiment, revisions } = get()
      if (!experiment) return false
      const change = build(experiment, revisions)
      if (!change) return false
      set({ saveState: 'saving' })
      await enqueueWrite(async () => {
        await db.transaction('rw', db.experiments, db.revisions, async () => {
          await db.experiments.put(change.experiment)
          await db.revisions.put(change.revision)
        })
      })
      set({
        experiment: change.experiment,
        revisions: [...revisions, change.revision],
        experiments: get().experiments.map((summary) =>
          summary.id === change.experiment.id
            ? {
                ...summary,
                updatedAt: change.experiment.updatedAt,
                revisionCount: revisions.length + 1,
              }
            : summary,
        ),
        selectedRevisionId: change.revision.id,
        saveState: 'saved',
      })
      succeeded = true
      notify(change.notification)
      return true
    } catch {
      set({ saveState: 'error' })
      notify(failureNotification)
      return false
    } finally {
      set({ revisionPending: false })
      // The canceled debounce must not lose the current draft if the transaction fails.
      const { experiment, saveState, revisionPending } = get()
      if (!succeeded && !revisionPending && experiment && saveState !== 'saved') {
        scheduleSave(experiment)
      }
    }
  }

  return {
    experiment: null,
    revisions: [],
    experiments: [],
    selectedRevisionId: null,
    hydrated: false,
    saveState: 'idle',
    revisionPending: false,
    toast: null,
    aiConfig: loadAiConfig(),
    aiKey: loadApiKey(),
    aiStatus: loadApiKey() ? 'untested' : 'off',
    aiPanelOpen: false,
    experimentsPanelOpen: false,
    sceneEditorOpen: false,
    probeRunningExperimentId: null,

    hydrate: async () => {
      if (get().hydrated || hydrating) return
      hydrating = true
      try {
        const all = await db.experiments.orderBy('updatedAt').reverse().toArray()
        const activeId = loadActiveExperimentId()
        const active = all.find((item) => item.id === activeId) ?? all[0]
        if (!active) {
          // 首次进入：停在起点，由用户从问题或示例开始，不预设任何实验。
          saveActiveExperimentId('')
          set({
            experiment: null,
            revisions: [],
            experiments: [],
            selectedRevisionId: null,
            hydrated: true,
            saveState: 'saved',
          })
          return
        }
        const loaded = await loadExperiment(active.id)
        if (!loaded) throw new Error('实验读取失败。')
        saveActiveExperimentId(active.id)
        set({
          experiment: loaded.experiment,
          revisions: loaded.revisions,
          experiments: await buildSummaries(all),
          selectedRevisionId: loaded.revisions.at(-1)?.id ?? null,
          hydrated: true,
          saveState: 'saved',
        })
      } catch {
        const experiment = createSeedExperiment()
        const initial = createRevision(
          experiment,
          1,
          '初始状态',
          initialConditionsNote(experiment),
        )
        set({
          experiment,
          revisions: [initial],
          experiments: [
            {
              id: experiment.id,
              title: experiment.title,
              subtitle: experiment.subtitle,
              family: experiment.family,
              updatedAt: experiment.updatedAt,
              revisionCount: 1,
            },
          ],
          selectedRevisionId: initial.id,
          hydrated: true,
          saveState: 'error',
        })
        notify('IndexedDB 不可用：本次修改只保存在当前页面。')
      } finally {
        hydrating = false
      }
    },

    toggleCondition: (conditionId) => {
      const experiment = get().experiment
      if (!experiment || get().revisionPending) return
      const condition = experiment.sceneSpec.conditions.find(
        (item) => item.id === conditionId,
      )
      if (!condition) return
      const sceneSpec = setConditionValue(
        experiment.sceneSpec,
        conditionId,
        !condition.value,
      )
      commit({ ...experiment, sceneSpec, updatedAt: Date.now() })
    },

    updateClaim: (claim) => {
      const experiment = get().experiment
      if (!experiment || get().revisionPending || experiment.claim === claim) return
      commit({ ...experiment, claim, updatedAt: Date.now() })
    },

    setQuestion: (question) => {
      const experiment = get().experiment
      if (!experiment || get().revisionPending || experiment.question === question) return
      commit({ ...experiment, question, updatedAt: Date.now() })
    },

    setStance: (stanceId) => {
      const experiment = get().experiment
      if (!experiment || get().revisionPending || experiment.stanceId === stanceId) return
      commit({ ...experiment, stanceId, updatedAt: Date.now() })
    },

    suggestTheories: async () => {
      const { experiment, aiKey, aiConfig } = get()
      if (!experiment) return { ok: false, message: '还没有打开实验。' }
      if (!aiKey) return { ok: false, message: '请先在顶栏「连接 AI」里填写密钥。' }
      const question = (experiment.question ?? '').trim()
      if (!question && !experiment.claim.trim()) {
        return { ok: false, message: '先写下你想检验的问题，或一句主张。' }
      }
      if (get().revisionPending) return { ok: false, message: '正在写入版本，请稍候再试。' }
      let generated
      try {
        generated = await suggestTheories(aiConfig, aiKey, {
          question,
          claim: experiment.claim,
          sceneSpec: experiment.sceneSpec,
        })
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : 'AI 推荐失败。' }
      }
      const current = get().experiment
      if (!current || current.id !== experiment.id) return { ok: false, message: '实验已切换。' }
      // AI 推荐整体替换，手写的理论保留。
      const kept = (current.theories ?? []).filter((theory) => theory.origin === 'user')
      const suggested: Theory[] = generated.map((theory) => ({
        id: newId('theory'),
        name: theory.name,
        origin: 'ai',
        summary: theory.summary,
        ...(theory.verdict ? { verdict: theory.verdict } : {}),
        ...(theory.targetConditionId ? { targetConditionId: theory.targetConditionId } : {}),
        ...(theory.citations.length ? { citations: theory.citations } : {}),
        ...(theory.conflictsWith.length ? { conflictsWith: theory.conflictsWith } : {}),
      }))
      const theories = [...kept, ...suggested].slice(0, 8)
      commit({ ...current, theories, updatedAt: Date.now() }, true)
      notify(`AI 推荐了 ${suggested.length} 个理论，请自行核实出处。`)
      return { ok: true }
    },

    addTheory: ({ name, summary }) => {
      const experiment = get().experiment
      if (!experiment || get().revisionPending) return false
      const cleanName = name.trim().slice(0, 40)
      const cleanSummary = summary.trim().slice(0, 240)
      if (!cleanName) {
        notify('请先写理论的名字。')
        return false
      }
      const existing = experiment.theories ?? []
      if (existing.length >= 8) {
        notify('最多保留 8 个理论。')
        return false
      }
      const theory: Theory = {
        id: newId('theory'),
        name: cleanName,
        origin: 'user',
        summary: cleanSummary,
      }
      commit({ ...experiment, theories: [...existing, theory], updatedAt: Date.now() })
      notify(`已加入「${cleanName}」。`)
      return true
    },

    removeTheory: (theoryId) => {
      const experiment = get().experiment
      if (!experiment?.theories || get().revisionPending) return
      const theories = experiment.theories.filter((theory) => theory.id !== theoryId)
      const stanceId =
        experiment.stanceId === theoryStanceId(theoryId) ? null : experiment.stanceId
      commit({ ...experiment, theories, stanceId, updatedAt: Date.now() })
    },

    runProbe: () => {
      const experiment = get().experiment
      if (!experiment || get().revisionPending || get().probeRunningExperimentId !== null) return
      const localProbe = runPremiseProbe({
        claim: experiment.claim,
        sceneSpec: experiment.sceneSpec,
        stanceId: experiment.stanceId,
        lens: experiment.lens,
        theories: experiment.theories,
      })
      const { aiKey, aiConfig } = get()
      if (!aiKey) {
        commit({ ...experiment, probe: localProbe, updatedAt: Date.now() }, true)
        notify('探针已生成。')
        return
      }
      const experimentId = experiment.id
      set({ probeRunningExperimentId: experimentId })
      void (async () => {
        try {
          const generated = await generateAiProbe(aiConfig, aiKey, {
            title: experiment.title,
            claim: experiment.claim,
            sceneSpec: experiment.sceneSpec,
            stanceId: experiment.stanceId,
            targetConditionId: localProbe.targetConditionId,
            targetPremise: localProbe.targetPremise,
            lens: experiment.lens,
            theories: experiment.theories,
          })
          const current = get().experiment
          // 生成期间用户可能切换了实验；结果只写回发起时的那个实验。
          if (!current || current.id !== experimentId) return
          const probe: Probe = {
            ...localProbe,
            objection: generated.objection,
            question: generated.question,
            origin: 'ai',
            model: aiConfig.model.trim(),
            turns: [
              createTurn('ai', 'objection', generated.objection),
              createTurn('ai', 'question', generated.question),
            ],
          }
          commit({ ...current, probe, updatedAt: Date.now() }, true)
          notify('AI 探针已生成。')
        } catch (error) {
          const message = error instanceof Error ? error.message : 'AI 探针生成失败。'
          const current = get().experiment
          if (!current || current.id !== experimentId) return
          commit({ ...current, probe: localProbe, updatedAt: Date.now() }, true)
          notify(`${message} 已改用本地探针。`)
        } finally {
          if (get().probeRunningExperimentId === experimentId) {
            set({ probeRunningExperimentId: null })
          }
        }
      })()
    },

    replyToProbe: async (reply) => {
      const { experiment, revisionPending, probeRunningExperimentId } = get()
      if (!experiment?.probe || experiment.probe.status !== 'open') return false
      if (revisionPending || probeRunningExperimentId !== null) return false
      const text = reply.trim()
      if (!text) {
        notify('请先写下你的回应。')
        return false
      }

      // 回应只是对话的一轮：不终结探针，也不写版本。
      const withReply: Experiment = {
        ...experiment,
        probe: withTurns(experiment.probe, [createTurn('user', 'reply', text)]),
        updatedAt: Date.now(),
      }
      commit(withReply, true)

      const appendLocal = (current: Experiment, message: string) => {
        const local = runLocalProbeReply({
          probe: current.probe!,
          stanceId: current.stanceId,
          sceneSpec: current.sceneSpec,
          lens: current.lens,
          theories: current.theories,
        })
        const turns = [createTurn('ai', 'question', local.question)]
        if (local.suggestion) turns.push(createTurn('ai', 'suggestion', local.suggestion.text))
        const probe = withTurns(current.probe!, turns)
        commit(
          {
            ...current,
            probe: local.suggestion ? { ...probe, suggestion: local.suggestion } : probe,
            updatedAt: Date.now(),
          },
          true,
        )
        notify(message)
      }

      const { aiKey, aiConfig } = get()
      if (!aiKey) {
        appendLocal(withReply, '已追加一轮（本地规则）。')
        return true
      }

      const experimentId = experiment.id
      set({ probeRunningExperimentId: experimentId })
      void (async () => {
        try {
          const generated = await generateAiProbeReply(aiConfig, aiKey, {
            title: experiment.title,
            claim: experiment.claim,
            sceneSpec: experiment.sceneSpec,
            stanceId: experiment.stanceId,
            targetConditionId: experiment.probe?.targetConditionId,
            turns: withReply.probe!.turns!.map((turn) => ({ role: turn.role, text: turn.text })),
            lens: experiment.lens,
            theories: experiment.theories,
          })
          const current = get().experiment
          if (!current?.probe || current.id !== experimentId) return
          const turns = []
          if (generated.objection) turns.push(createTurn('ai', 'objection', generated.objection))
          turns.push(createTurn('ai', 'question', generated.question))
          if (generated.suggestion) {
            turns.push(createTurn('ai', 'suggestion', generated.suggestion.text))
          }
          const probe = withTurns(current.probe, turns)
          commit(
            {
              ...current,
              probe: generated.suggestion ? { ...probe, suggestion: generated.suggestion } : probe,
              updatedAt: Date.now(),
            },
            true,
          )
          notify('AI 已回应。')
        } catch (error) {
          const message = error instanceof Error ? error.message : 'AI 追问失败。'
          const current = get().experiment
          if (!current?.probe || current.id !== experimentId) return
          appendLocal(current, `${message} 已改用本地追问。`)
        } finally {
          if (get().probeRunningExperimentId === experimentId) {
            set({ probeRunningExperimentId: null })
          }
        }
      })()
      return true
    },

    applyProbeSuggestion: async () => {
      const { experiment, revisionPending } = get()
      if (revisionPending || !experiment?.probe?.suggestion) return false
      return commitRevision((current, revisions) => {
        const suggestion = current.probe?.suggestion
        if (!suggestion) return null
        let sceneSpec = current.sceneSpec
        const applied: string[] = []
        for (const change of suggestion.conditionChanges ?? []) {
          const condition = sceneSpec.conditions.find((item) => item.id === change.conditionId)
          // 只允许关闭已开启的前提：替用户打开被排除的前提不在建议范围内。
          if (!condition || condition.value === change.value || change.value) continue
          sceneSpec = setConditionValue(sceneSpec, change.conditionId, change.value)
          applied.push(`关闭「${condition.label}」`)
        }
        const rewrite = suggestion.claimRewrite?.trim()
        const claim = rewrite && rewrite !== current.claim ? rewrite : current.claim
        if (applied.length === 0 && claim === current.claim) return null
        const next: Experiment = {
          ...current,
          claim,
          sceneSpec,
          probe: { ...current.probe!, suggestion: undefined },
          updatedAt: Date.now(),
        }
        const version = nextRevisionNumber(revisions)
        const reason = [
          applied.length ? applied.join('、') : null,
          claim !== current.claim ? '改写主张' : null,
        ]
          .filter(Boolean)
          .join('；')
        return {
          experiment: next,
          revision: createRevision(next, version, '采纳探针建议', `按探针建议${reason}。`),
          notification: `已采纳建议，记入 v${padVersion(version)}。`,
        }
      }, '无法写入本地存储，本次采纳未保存。')
    },

    dismissProbeSuggestion: () => {
      const experiment = get().experiment
      if (!experiment?.probe?.suggestion || get().revisionPending) return
      commit({
        ...experiment,
        probe: { ...experiment.probe, suggestion: undefined },
        updatedAt: Date.now(),
      })
    },

    resolveProbe: async (action, response, revisedClaim) => {
      const { experiment, revisionPending } = get()
      if (revisionPending || !experiment?.probe) return false
      const text = response?.trim()
      const claim = revisedClaim?.trim()
      if (action === 'revise' && (!claim || claim === experiment.claim.trim())) {
        return false
      }

      return commitRevision((current, revisions) => {
        if (!current.probe) return null
        const updatedProbe: Probe = {
          ...current.probe,
          status: ACTION_STATUS[action],
          response: text || ACTION_DEFAULT_REASON[action],
        }
        const next: Experiment = {
          ...current,
          claim: action === 'revise' ? claim! : current.claim,
          probe: updatedProbe,
          updatedAt: Date.now(),
        }
        const version = nextRevisionNumber(revisions)
        return {
          experiment: next,
          revision: createRevision(
            next,
            version,
            ACTION_LABEL[action],
            text || ACTION_DEFAULT_REASON[action],
          ),
          notification: `${ACTION_LABEL[action]}已记入 v${padVersion(version)}。`,
        }
      }, '无法写入本地存储，本次操作未保存。')
    },

    saveVersion: async (label, reason) => {
      if (!get().experiment || get().revisionPending) return false
      const cleanReason = reason.trim()
      if (!cleanReason) {
        notify('请写一句修改理由，版本才会被记录。')
        return false
      }
      return commitRevision((experiment, revisions) => {
        const version = nextRevisionNumber(revisions)
        const cleanLabel = label.trim() || `实验版本 v${padVersion(version)}`
        const next = { ...experiment, updatedAt: Date.now() }
        return {
          experiment: next,
          revision: createRevision(next, version, cleanLabel, cleanReason),
          notification: `已记录 v${padVersion(version)} · ${cleanLabel}`,
        }
      }, '无法写入本地存储，本次版本未保存。')
    },

    restoreRevision: async (revisionId) => {
      if (!get().experiment || get().revisionPending) return false
      if (!get().revisions.some((revision) => revision.id === revisionId)) return false
      return commitRevision((experiment, revisions) => {
        const revision = revisions.find((item) => item.id === revisionId)
        if (!revision) return null
        const conditions = revision.snapshot.conditions
        const sceneSpec = revision.snapshot.sceneSpec
          ? structuredClone(revision.snapshot.sceneSpec)
          : {
              ...experiment.sceneSpec,
              conditions: experiment.sceneSpec.conditions.map((condition) => ({
                ...condition,
                value: conditions[condition.id] ?? condition.value,
              })),
            }
        const restored: Experiment = {
          ...experiment,
          ...(revision.snapshot.sceneSpec
            ? {
                title: revision.snapshot.sceneSpec.title,
                subtitle: revision.snapshot.sceneSpec.subtitle,
                family: revision.snapshot.sceneSpec.family,
              }
            : {}),
          claim: revision.snapshot.claim,
          stanceId: revision.snapshot.stanceId,
          sceneSpec,
          probe: cloneProbe(revision.snapshot.probe),
          ...(revision.snapshot.question !== undefined
            ? { question: revision.snapshot.question }
            : {}),
          ...(revision.snapshot.theories
            ? { theories: structuredClone(revision.snapshot.theories) }
            : {}),
          ...(revision.snapshot.brief ? { brief: structuredClone(revision.snapshot.brief) } : {}),
          ...(revision.snapshot.lens ? { lens: structuredClone(revision.snapshot.lens) } : {}),
          updatedAt: Date.now(),
        }
        const version = nextRevisionNumber(revisions)
        return {
          experiment: restored,
          revision: createRevision(
            restored,
            version,
            `回溯至 v${padVersion(revision.version)}`,
            `恢复「${revision.label}」的快照，并保留完整的回溯记录。`,
          ),
          notification: `已回溯至 v${padVersion(revision.version)}，并记录为 v${padVersion(version)}。`,
        }
      }, '无法写入本地存储，本次回溯未保存。')
    },

    selectRevision: (revisionId) => {
      if (get().revisionPending) return
      set({ selectedRevisionId: revisionId })
    },

    setAiPanelOpen: (open) => {
      set({ aiPanelOpen: open })
    },

    setExperimentsPanelOpen: (open) => {
      set({ experimentsPanelOpen: open })
      if (open) void refreshSummaries()
    },

    setSceneEditorOpen: (open) => {
      set({ sceneEditorOpen: open })
    },

    applySceneDraft: async (draft, brief) => {
      if (!get().experiment || get().revisionPending) return false
      let sceneSpec: SceneSpec
      try {
        sceneSpec = assembleScene(draft)
      } catch {
        notify('场景结构不合法，请检查组件与条件。')
        return false
      }
      return commitRevision((experiment, revisions) => {
        const next: Experiment = {
          ...experiment,
          title: draft.title,
          subtitle: draft.subtitle,
          family: draft.family,
          sceneSpec,
          ...(brief ? { brief } : {}),
          updatedAt: Date.now(),
        }
        const version = nextRevisionNumber(revisions)
        return {
          experiment: next,
          revision: createRevision(
            next,
            version,
            '自定义场景',
            `调整场景结构：${draft.entities.length} 个组件、${draft.conditions.length} 个条件。`,
          ),
          notification: `场景已更新，记入 v${padVersion(version)}。`,
        }
      }, '无法写入本地存储，场景修改未保存。')
    },

    createExperimentFromAi: async ({ question, description = '', title = '', claim = '' }) => {
      const { aiKey, aiConfig } = get()
      if (!aiKey) return { ok: false, message: '请先在顶栏「连接 AI」里填写密钥。' }
      const cleanQuestion = question.trim().slice(0, 120)
      if (cleanQuestion.length < 4) {
        return { ok: false, message: '问题太短了：至少写 4 个字，说清楚你想检验什么。' }
      }
      if (get().revisionPending) return { ok: false, message: '正在写入版本，请稍候再试。' }
      let generated: Awaited<ReturnType<typeof generateAiExperiment>>
      try {
        generated = await generateAiExperiment(aiConfig, aiKey, {
          question: cleanQuestion,
          description: description.trim().slice(0, 600),
          initialClaim: claim.trim().slice(0, 280),
        })
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : 'AI 生成失败，请重试。',
        }
      }
      let draft = generated.scene
      const cleanOverride = title.trim().slice(0, 40)
      if (cleanOverride) draft = { ...draft, title: cleanOverride }
      let experiment: Experiment
      try {
        experiment = {
          ...createExperimentFromDraft(draft),
          question: cleanQuestion,
          claim: generated.claimDraft,
          brief: generated.brief,
          ...(generated.lens ? { lens: generated.lens, stanceId: generated.lens.id } : {}),
        }
      } catch {
        return { ok: false, message: '生成的场景结构不合法，请重试或改用示例创建。' }
      }
      try {
        await flushCurrentDraft()
        const initial = createRevision(
          experiment,
          1,
          '初始状态',
          `由 AI（${aiConfig.model.trim()}）围绕问题「${cleanQuestion}」生成。`,
        )
        await enqueueWrite(async () => {
          await db.transaction('rw', db.experiments, db.revisions, async () => {
            await db.experiments.put(experiment)
            await db.revisions.put(initial)
          })
        })
        activate({ experiment, revisions: [initial] })
        await refreshSummaries()
        notify(`已生成「${experiment.title}」。`)
        return { ok: true }
      } catch {
        return { ok: false, message: '无法写入本地存储，创建失败。' }
      }
    },

    switchExperiment: async (id) => {
      if (get().revisionPending) return false
      if (get().experiment?.id === id) return true
      try {
        await flushCurrentDraft()
        const loaded = await loadExperiment(id)
        if (!loaded) {
          notify('没有找到这个实验。')
          return false
        }
        activate(loaded)
        return true
      } catch {
        notify('无法读取本地存储，切换失败。')
        return false
      }
    },

    createExperiment: async (family, title) => {
      const cleanTitle = title.trim().slice(0, 40)
      if (!cleanTitle) {
        notify('请先填写实验名称。')
        return false
      }
      if (get().revisionPending) return false
      try {
        await flushCurrentDraft()
        const experiment = createExperimentFromTemplate(family, cleanTitle)
        const initial = createRevision(
          experiment,
          1,
          '初始状态',
          `从示例「${FAMILY_LABEL[family].zh}」创建。`,
        )
        await enqueueWrite(async () => {
          await db.transaction('rw', db.experiments, db.revisions, async () => {
            await db.experiments.put(experiment)
            await db.revisions.put(initial)
          })
        })
        activate({ experiment, revisions: [initial] })
        await refreshSummaries()
        notify(`已创建「${experiment.title}」。`)
        return true
      } catch {
        notify('无法写入本地存储，创建失败。')
        return false
      }
    },

    renameExperiment: async (id, title, subtitle) => {
      const cleanTitle = title.trim().slice(0, 40)
      if (!cleanTitle) {
        notify('请先填写实验名称。')
        return false
      }
      if (get().revisionPending) return false
      try {
        await flushCurrentDraft()
        const current = get().experiment
        const source = current?.id === id ? current : await db.experiments.get(id)
        if (!source) {
          notify('没有找到这个实验。')
          return false
        }
        const cleanSubtitle = subtitle.trim().slice(0, 60) || source.subtitle
        const next: Experiment = {
          ...source,
          title: cleanTitle,
          subtitle: cleanSubtitle,
          sceneSpec: { ...source.sceneSpec, title: cleanTitle, subtitle: cleanSubtitle },
          updatedAt: Date.now(),
        }
        await enqueueWrite(async () => {
          await db.experiments.put(next)
        })
        if (current?.id === id) set({ experiment: next, saveState: 'saved' })
        await refreshSummaries()
        notify(`已重命名为「${cleanTitle}」。`)
        return true
      } catch {
        notify('无法写入本地存储，重命名失败。')
        return false
      }
    },

    duplicateExperiment: async (id) => {
      if (get().revisionPending) return false
      try {
        await flushCurrentDraft()
        const current = get().experiment
        const source = current?.id === id ? current : await db.experiments.get(id)
        if (!source) {
          notify('没有找到这个实验。')
          return false
        }
        const now = Date.now()
        const copyTitle = `${source.title} 副本`.slice(0, 40)
        const copy: Experiment = {
          ...structuredClone(source),
          id: newId('exp'),
          title: copyTitle,
          createdAt: now,
          updatedAt: now,
        }
        copy.sceneSpec = { ...copy.sceneSpec, title: copyTitle }
        const initial = createRevision(copy, 1, '初始状态', `从「${source.title}」复制当前状态。`)
        await enqueueWrite(async () => {
          await db.transaction('rw', db.experiments, db.revisions, async () => {
            await db.experiments.put(copy)
            await db.revisions.put(initial)
          })
        })
        activate({ experiment: copy, revisions: [initial] })
        await refreshSummaries()
        notify(`已复制为「${copy.title}」。`)
        return true
      } catch {
        notify('无法写入本地存储，复制失败。')
        return false
      }
    },

    deleteExperiment: async (id) => {
      if (get().revisionPending) return false
      try {
        await flushCurrentDraft()
        const all = await db.experiments.orderBy('updatedAt').reverse().toArray()
        const target = all.find((item) => item.id === id)
        if (!target) {
          notify('没有找到这个实验。')
          return false
        }
        if (all.length <= 1) {
          notify('至少保留一个实验。')
          return false
        }
        await enqueueWrite(async () => {
          await db.transaction('rw', db.experiments, db.revisions, async () => {
            await db.experiments.delete(id)
            await db.revisions.where('experimentId').equals(id).delete()
          })
        })
        if (get().experiment?.id === id) {
          const next = all.find((item) => item.id !== id)
          const loaded = next ? await loadExperiment(next.id) : null
          if (loaded) activate(loaded)
        }
        await refreshSummaries()
        notify(`已删除「${target.title}」及其版本记录。`)
        return true
      } catch {
        notify('无法写入本地存储，删除失败。')
        return false
      }
    },

    saveAiSettings: (config, key, testedOk = false) => {
      const urlError = validateBaseUrl(config.baseUrl)
      if (urlError) {
        notify(urlError)
        return false
      }
      if (!config.model.trim()) {
        notify('请填写模型名。')
        return false
      }
      if (!key.trim()) {
        notify('请填写 API 密钥。')
        return false
      }
      saveAiConfig(config)
      saveApiKey(key.trim())
      set({
        aiConfig: config,
        aiKey: key.trim(),
        aiStatus: testedOk ? 'connected' : 'untested',
      })
      notify(testedOk ? 'AI 已连接。' : 'AI 设置已保存，建议先测试连接。')
      return true
    },

    disconnectAi: () => {
      saveApiKey('')
      set({ aiKey: '', aiStatus: 'off' })
      notify('已断开 AI，探针恢复为本地规则。')
    },

    notify,
  }
})
