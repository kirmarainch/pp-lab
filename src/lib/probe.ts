import { PROBE_PLACEHOLDER, resolveStanceById, type Stance } from './content'
import { newId } from './id'
import type { ExperimentLens, Probe, ProbeSuggestion, ProbeTurn, SceneSpec, Theory } from './schema'

const NO_PREMISE_TARGET = '（未开启任何前提：针对主张本身提问）'

interface ProbeInput {
  sceneSpec: SceneSpec
  stanceId: string | null
  claim: string
  lens?: ExperimentLens | null
  theories?: Theory[]
}

// 探针只针对用户开启的前提：被关闭的条件视为已排除，既不作为目标，也不进入 prompt。
function pickTargetConditionId(sceneSpec: SceneSpec, stance: Stance | undefined): string | undefined {
  const enabled = sceneSpec.conditions.filter((condition) => condition.value)
  const preferred = stance?.probeTargetConditionId
  if (preferred && enabled.some((condition) => condition.id === preferred)) {
    return preferred
  }
  return enabled[0]?.id
}

export function createTurn(
  role: ProbeTurn['role'],
  kind: ProbeTurn['kind'],
  text: string,
  createdAt = Date.now(),
): ProbeTurn {
  return { id: newId('turn'), role, kind, text, createdAt }
}

/** 旧探针没有 turns 字段：把 objection / question 当作第一轮。 */
export function probeTurns(probe: Probe): ProbeTurn[] {
  if (probe.turns?.length) return probe.turns
  const turns: ProbeTurn[] = []
  if (probe.objection) {
    turns.push(createTurn('ai', 'objection', probe.objection, probe.createdAt))
  }
  if (probe.question) {
    turns.push(createTurn('ai', 'question', probe.question, probe.createdAt))
  }
  return turns
}

/** 追加轮次，并让 objection / question 始终指向最新一轮，兼容只读这两个字段的地方。 */
export function withTurns(probe: Probe, turns: ProbeTurn[]): Probe {
  const next = [...(probe.turns ?? []), ...turns]
  const latest = (kind: ProbeTurn['kind']) =>
    [...next].reverse().find((turn) => turn.kind === kind)?.text
  return {
    ...probe,
    turns: next,
    objection: latest('objection') ?? probe.objection,
    question: latest('question') ?? probe.question,
  }
}

/**
 * 探针的结构与目标前提已接通；正文优先来自立场卡（含本实验视角），未选立场时保留占位。
 */
export function runPremiseProbe(input: ProbeInput): Probe {
  const conditions = Object.fromEntries(
    input.sceneSpec.conditions.map((condition) => [condition.id, condition.value]),
  )
  const stance = resolveStanceById(input.lens, input.stanceId, input.theories ?? [])
  const targetConditionId = pickTargetConditionId(input.sceneSpec, stance)
  const targetCondition = input.sceneSpec.conditions.find(
    (condition) => condition.id === targetConditionId,
  )
  const hint = targetCondition?.hint.trim()
  const targetPremise = !targetCondition
    ? NO_PREMISE_TARGET
    : hint && !hint.startsWith('（待填写')
      ? hint
      : PROBE_PLACEHOLDER.targetPremise
  const objection = stance?.probeObjection ?? PROBE_PLACEHOLDER.objection
  const question = stance?.lens ?? PROBE_PLACEHOLDER.question
  const now = Date.now()

  return {
    id: newId('probe'),
    createdAt: now,
    stanceId: input.stanceId,
    conditionStates: conditions,
    claimSnapshot: input.claim,
    targetConditionId,
    targetPremise,
    objection,
    question,
    status: 'open',
    origin: 'local',
    turns: [
      createTurn('ai', 'objection', objection, now),
      createTurn('ai', 'question', question, now),
    ],
  }
}

export interface LocalProbeReply {
  question: string
  suggestion?: ProbeSuggestion
}

/**
 * 没有连接 AI 时的追问：只复述立场卡已有的追问，并给一条不编造内容的保守建议
 * （关掉目标前提，检验主张是否还成立）。
 */
export function runLocalProbeReply(input: {
  probe: Probe
  stanceId: string | null
  sceneSpec: SceneSpec
  lens?: ExperimentLens | null
  theories?: Theory[]
}): LocalProbeReply {
  const stance = resolveStanceById(input.lens, input.stanceId, input.theories ?? [])
  const question = stance
    ? `（本地规则）这个立场还会追问：${stance.lens}`
    : '（本地规则）还没有选择立场，无法继续追问；可以先选一个立场，或连接 AI。'

  const target = input.sceneSpec.conditions.find(
    (condition) => condition.id === input.probe.targetConditionId && condition.value,
  )
  if (!target) return { question }

  return {
    question,
    suggestion: {
      text: '试试关掉目标前提，看你的主张是否还成立。',
      conditionChanges: [
        { conditionId: target.id, value: false, why: '关掉它，检验主张是否依赖这条前提。' },
      ],
    },
  }
}
