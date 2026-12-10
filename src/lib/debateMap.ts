import { CURRENT_EXPERIMENT_NODE_ID, MAP_VIEWBOX, type MapEdge, type MapNode, type MapSource } from './starmap'
import { probeTurns } from './probe'
import { theoryStanceId } from './content'
import type { Experiment } from './schema'

export interface DebateMap {
  nodes: MapNode[]
  edges: MapEdge[]
  sources: MapSource[]
}

const CENTER = { x: MAP_VIEWBOX.width / 2, y: MAP_VIEWBOX.height / 2 }
const THEORY_RING = { x: 300, y: 185 }
const OBJECTION_RING = { x: 470, y: 300 }
const MAX_OBJECTIONS = 8

function polar(index: number, count: number, ring: { x: number; y: number }, offset = 0) {
  const step = (Math.PI * 2) / Math.max(1, count)
  const angle = -Math.PI / 2 + offset + step * index
  return {
    x: Math.round(CENTER.x + ring.x * Math.cos(angle)),
    y: Math.round(CENTER.y + ring.y * Math.sin(angle)),
  }
}

function clip(text: string, max: number): string {
  const chars = Array.from(text.trim())
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('')
}

/**
 * 当前实验的争论地图：中心是实验与问题，周围是理论，每一轮异议各占一个节点。
 * 理论之间若有对立关系、异议出自哪个立场，都直接画出来。
 */
export function buildDebateMap(experiment: Experiment): DebateMap {
  const conditions = experiment.sceneSpec.conditions
  const enabled = conditions.filter((condition) => condition.value)
  const conditionLabel = new Map(conditions.map((condition) => [condition.id, condition.label]))
  const theories = experiment.theories ?? []

  const sources: MapSource[] = []
  const nodes: MapNode[] = [
    {
      id: CURRENT_EXPERIMENT_NODE_ID,
      kind: 'experiment',
      title: experiment.title,
      en: experiment.subtitle,
      summary:
        experiment.question?.trim() ||
        experiment.claim.trim() ||
        '（还没写问题或主张）',
      relevance: '当前实验本身；图谱里的其余节点都相对于它定位。',
      sourceIds: [],
      conditionTags: enabled.map((condition) => condition.id),
      position: CENTER,
    },
  ]
  const edges: MapEdge[] = []

  theories.forEach((theory, index) => {
    const sourceIds = (theory.citations ?? []).map((cite, citeIndex) => {
      const id = `theory-${theory.id}-source-${citeIndex}`
      sources.push({ id, citation: cite.citation, url: cite.url })
      return id
    })
    const target = theory.targetConditionId
      ? conditionLabel.get(theory.targetConditionId)
      : undefined
    nodes.push({
      id: theoryStanceId(theory.id),
      kind: 'theory',
      title: theory.name,
      en: theory.origin === 'ai' ? 'AI SUGGESTED' : 'YOUR THEORY',
      summary: theory.verdict ?? theory.summary,
      relevance: target
        ? `它会质疑的前提：${target}`
        : '它与你的问题相关，但没有指定要质疑的前提。',
      sourceIds,
      conditionTags: theory.targetConditionId ? [theory.targetConditionId] : [],
      position: polar(index, theories.length, THEORY_RING),
    })
    edges.push({
      id: `edge-topic-${theory.id}`,
      from: CURRENT_EXPERIMENT_NODE_ID,
      to: theoryStanceId(theory.id),
      type: 'shared-topic',
      explanation: theory.verdict
        ? `它会怎么看这个实验：${clip(theory.verdict, 60)}`
        : '它与你检验的问题相关。',
      sourceIds,
    })
  })

  // 理论之间的对立：AI 在推荐时给出 conflictsWith（理论名）。
  const byName = new Map(theories.map((theory) => [theory.name.trim(), theory]))
  const seenConflicts = new Set<string>()
  for (const theory of theories) {
    for (const otherName of theory.conflictsWith ?? []) {
      const other = byName.get(otherName.trim())
      if (!other || other.id === theory.id) continue
      const key = [theory.id, other.id].sort().join('|')
      if (seenConflicts.has(key)) continue
      seenConflicts.add(key)
      edges.push({
        id: `edge-conflict-${key}`,
        from: theoryStanceId(theory.id),
        to: theoryStanceId(other.id),
        type: 'conflict',
        explanation: `「${theory.name}」与「${other.name}」在这个实验上给出相反的判断。`,
        sourceIds: [],
        bend: 34,
      })
    }
  }

  const probe = experiment.probe
  if (probe) {
    const stanceId = probe.stanceId
    const stanceTheory = theories.find((theory) => theoryStanceId(theory.id) === stanceId)
    const objections = probeTurns(probe)
      .filter((turn) => turn.kind === 'objection')
      .slice(-MAX_OBJECTIONS)
    objections.forEach((turn, index) => {
      const id = `objection:${turn.id}`
      nodes.push({
        id,
        kind: 'objection',
        title: `第 ${index + 1} 轮异议`,
        en: stanceTheory ? stanceTheory.name.toUpperCase() : 'PROBE',
        summary: clip(turn.text, 80),
        relevance: stanceTheory
          ? `这一轮异议出自「${stanceTheory.name}」的立场。`
          : '这一轮异议没有绑定某个理论立场。',
        sourceIds: [],
        conditionTags: probe.targetConditionId ? [probe.targetConditionId] : [],
        position: polar(index, objections.length, OBJECTION_RING, Math.PI / Math.max(2, objections.length)),
      })
      edges.push({
        id: `edge-objection-${turn.id}`,
        from: id,
        to: CURRENT_EXPERIMENT_NODE_ID,
        type: 'counterexample',
        explanation: clip(turn.text, 60),
        sourceIds: [],
      })
      if (stanceTheory) {
        edges.push({
          id: `edge-stance-${turn.id}`,
          from: theoryStanceId(stanceTheory.id),
          to: id,
          type: 'stance',
          explanation: `这一轮异议是以「${stanceTheory.name}」的立场提出的。`,
          sourceIds: [],
        })
      }
    })
  }

  return { nodes, edges, sources }
}
