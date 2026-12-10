import { createServer } from 'vite'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const out = new URL('./.screenshots/', import.meta.url)
await mkdir(out, { recursive: true })
const server = await createServer({
  server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/.screenshots/**'] } },
  base: '/',
})
let edge
let ws
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

try {
  await server.listen()
  const port = server.httpServer.address().port
  edge = spawn(
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--enable-unsafe-swiftshader',
      '--use-angle=swiftshader',
      '--remote-debugging-port=19355',
      `--user-data-dir=${new URL('./.screenshots/edge-profile-dialogue', import.meta.url).pathname.replace(/^\//, '')}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
  let tabs
  for (let n = 0; n < 100; n += 1) {
    try {
      tabs = await (await fetch('http://127.0.0.1:19355/json')).json()
      break
    } catch {
      await delay(100)
    }
  }
  assert(tabs, 'Edge debugging endpoint did not start')
  ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  let id = 0
  const waiting = new Map()
  const pageErrors = []
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.method === 'Runtime.exceptionThrown') {
      pageErrors.push(message.params.exceptionDetails?.text ?? 'exception')
    }
    if (message.id) {
      const task = waiting.get(message.id)
      waiting.delete(message.id)
      if (message.error) task.reject(message.error)
      else task.resolve(message.result)
    }
  }
  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const requestId = ++id
      waiting.set(requestId, { resolve, reject })
      ws.send(JSON.stringify({ id: requestId, method, params }))
    })
  const evaluate = async (expression) => {
    const result = await cdp('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
    return result.result.value
  }

  await cdp('Page.enable')
  await cdp('Runtime.enable')
  await cdp('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await cdp('Page.addScriptToEvaluateOnNewDocument', {
    source: `localStorage.setItem('pplab.beta.unlocked','1'); localStorage.setItem('pp-lab-theme','dark')`,
  })
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/` })
  for (let n = 0; n < 100; n += 1) {
    if (await evaluate(`!!document.querySelector('.entry')`)) break
    await delay(150)
  }

  const report = await evaluate(`(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const check = (ok, label) => { if (!ok) throw new Error(label); return label }
    const results = []

    const { useLabStore: store } = await import('/src/lib/store.ts')
    const { probeTurns } = await import('/src/lib/probe.ts')
    const { ProbeSchema } = await import('/src/lib/schema.ts')

    // 旧探针（没有 turns）仍可解析与展示
    const legacy = {
      id: 'legacy-probe',
      createdAt: 1,
      stanceId: null,
      conditionStates: { interpretable: true },
      targetPremise: '旧前提',
      objection: '旧异议',
      question: '旧追问',
      status: 'open',
      origin: 'local',
    }
    results.push(check(ProbeSchema.safeParse(legacy).success, '旧探针仍能通过校验'))
    const legacyTurns = probeTurns(legacy)
    results.push(check(legacyTurns.length === 2 && legacyTurns[0].text === '旧异议', '旧探针的第一轮由 objection / question 还原'))

    await store.getState().createExperiment('black-box-room', '对话测试')
    store.getState().updateClaim('黑箱里的系统有理解能力。')
    store.getState().toggleCondition('interpretable')
    store.getState().toggleCondition('verifiable')
    store.getState().setStance('stance-functionalism')
    const config = { preset: 'custom', baseUrl: 'https://api.example.com/v1', model: 'test-model' }
    store.getState().saveAiSettings(config, 'sk-test', true)

    const requests = []
    const replies = []
    const originalFetch = window.fetch
    window.fetch = async (url, init) => {
      requests.push(init?.body ? String(init.body) : '')
      const next = replies.shift() ?? '{"question":"默认追问"}'
      return new Response(
        JSON.stringify({ choices: [{ message: { content: next } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    const waitProbe = async () => {
      for (let n = 0; n < 200; n += 1) {
        const state = store.getState()
        if (state.probeRunningExperimentId === null && state.experiment?.probe) return state.experiment.probe
        await sleep(50)
      }
      throw new Error('探针等待超时')
    }

    try {
      replies.push('{"objection":"异议一","question":"追问一"}')
      store.getState().runProbe()
      let probe = await waitProbe()
      results.push(check(probe.turns.length === 2 && probe.question === '追问一', '第一轮：AI 异议与追问写入轮次'))

      const revisionCount = store.getState().revisions.length
      replies.push(JSON.stringify({
        objection: '异议二',
        question: '追问二',
        suggestion: {
          text: '把可检验那条前提关掉再看结论。',
          claimRewrite: '黑箱里的系统可能有理解能力，但目前无法证明。',
          conditionChanges: [
            { conditionId: 'verifiable', value: false, why: '关掉它，结论是否还成立。' },
            { conditionId: 'has-reasons', value: true, why: '试图打开用户已排除的前提。' },
          ],
        },
      }))
      results.push(check(await store.getState().replyToProbe('我的回应一'), '回应已发送'))
      probe = await waitProbe()
      results.push(check(probe.status === 'open', '回应后探针不终结'))
      results.push(check(probe.turns.length === 6, '回应追加用户轮 + AI 异议/追问/建议'))
      results.push(check(probe.objection === '异议二' && probe.question === '追问二', 'objection / question 指向最新一轮'))
      results.push(check(store.getState().revisions.length === revisionCount, '回应不写版本'))
      results.push(check(requests.at(-1).includes('我的回应一') && requests.at(-1).includes('追问一'), '追问请求带上完整对话记录'))
      results.push(check(requests.at(-1).includes('条件 A') && requests.at(-1).includes('条件 B'), '追问请求带上已开启的前提'))
      results.push(check(!requests.at(-1).includes('条件 C'), '追问请求同样不泄漏被关闭的前提'))

      const suggestion = probe.suggestion
      results.push(check(suggestion?.text.includes('可检验'), '建议写入探针'))
      results.push(check(suggestion.conditionChanges.length === 1 && suggestion.conditionChanges[0].conditionId === 'verifiable', '建议只保留关闭已开启前提的改动'))

      // 采纳必须由用户触发，并记入版本
      results.push(check(await store.getState().applyProbeSuggestion(), '采纳建议成功'))
      const afterApply = store.getState()
      const verifiable = afterApply.experiment.sceneSpec.conditions.find((c) => c.id === 'verifiable')
      results.push(check(verifiable.value === false, '采纳后条件真的改变'))
      results.push(check(afterApply.experiment.claim.includes('无法证明'), '采纳后主张按建议改写'))
      results.push(check(afterApply.revisions.length === revisionCount + 1, '采纳记入一个新版本'))
      results.push(check(afterApply.revisions.at(-1).label === '采纳探针建议', '版本标签为采纳探针建议'))
      results.push(check(afterApply.experiment.probe.suggestion === undefined, '采纳后建议不再显示'))
      results.push(check(afterApply.experiment.probe.status === 'open', '采纳后探针仍可继续对话'))

      // 第三、第四轮
      replies.push('{"question":"追问三"}')
      results.push(check(await store.getState().replyToProbe('我的回应二'), '第三轮回应'))
      probe = await waitProbe()
      replies.push('{"question":"追问四"}')
      results.push(check(await store.getState().replyToProbe('我的回应三'), '第四轮回应'))
      probe = await waitProbe()
      results.push(check(probe.turns.filter((t) => t.role === 'user').length === 3, '同一条探针至少往返三轮'))
      results.push(check(probe.status === 'open', '多轮后探针仍然开启'))

      // 不采纳：建议消失且不改数据
      replies.push(JSON.stringify({ question: '追问五', suggestion: { text: '再建议一次。' } }))
      await store.getState().replyToProbe('我的回应四')
      probe = await waitProbe()
      const claimBefore = store.getState().experiment.claim
      store.getState().dismissProbeSuggestion()
      results.push(check(store.getState().experiment.probe.suggestion === undefined, '不采纳后建议被清掉'))
      results.push(check(store.getState().experiment.claim === claimBefore, '不采纳不改动任何数据'))
    } finally {
      window.fetch = originalFetch
    }

    // 无 key：不再有本地降级，探针与追问都必须明确拒绝
    store.getState().disconnectAi()
    const probeBefore = store.getState().experiment.probe
    store.getState().runProbe()
    for (let n = 0; n < 100; n += 1) {
      if (store.getState().probeRunningExperimentId === null) break
      await sleep(30)
    }
    results.push(check(store.getState().experiment.probe === probeBefore, '无 key 时运行探针不会产生结果'))
    results.push(check(await store.getState().replyToProbe('没有 key 的回应') === false, '无 key 时回应被拒绝'))
    results.push(check(store.getState().experiment.probe.turns.length === probeBefore.turns.length, '无 key 时不写入任何轮次'))
    const theories = await store.getState().suggestTheories()
    results.push(check(!theories.ok, '无 key 时理论推荐被拒绝'))

    return results
  })()`)

  console.log(JSON.stringify(report, null, 2))

  // 界面：对话记录与建议卡片
  await evaluate(`document.querySelector('.probe-suggestion')?.scrollIntoView({ block: 'center' })`)
  await delay(400)
  const ui = await evaluate(`({
    thread: document.querySelectorAll('.probe-turn').length,
    suggestion: !!document.querySelector('.probe-suggestion'),
    actions: [...document.querySelectorAll('.probe-actions .btn')].map(el => el.textContent.trim()),
  })`)
  console.log('ui:', JSON.stringify(ui))
  console.log('page errors:', JSON.stringify(pageErrors))
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' })
  await writeFile(new URL('probe-dialogue.png', out), Buffer.from(data, 'base64'))
  await writeFile(new URL('probe-dialogue.json', out), JSON.stringify({ report, ui, pageErrors }, null, 2))
} finally {
  ws?.close()
  edge?.kill()
  await server.close()
}
