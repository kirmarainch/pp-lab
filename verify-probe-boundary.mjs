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
      '--remote-debugging-port=19353',
      `--user-data-dir=${new URL('./.screenshots/edge-profile-probe', import.meta.url).pathname.replace(/^\//, '')}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
  let tabs
  for (let n = 0; n < 100; n += 1) {
    try {
      tabs = await (await fetch('http://127.0.0.1:19353/json')).json()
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
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data)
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

    const { runPremiseProbe } = await import('/src/lib/probe.ts')
    const { generateAiProbe } = await import('/src/lib/ai.ts')
    const { seedScene } = await import('/src/lib/seed.ts')

    const makeSpec = (states) => {
      const spec = structuredClone(seedScene)
      spec.conditions = [
        { id: 'interpretable', label: '可解释', hint: '内部机制能否被逐步说清楚', axis: 'epistemic', value: states.interpretable },
        { id: 'verifiable', label: '可检验', hint: '外部输出能否被独立复核', axis: 'social', value: states.verifiable },
        { id: 'has-reasons', label: '有理由', hint: '系统是否真的给出理由', axis: 'internal', value: states['has-reasons'] },
      ]
      return spec
    }

    // 1. 本地探针：目标前提必须是开启的条件
    const preferred = runPremiseProbe({
      sceneSpec: makeSpec({ interpretable: true, verifiable: false, 'has-reasons': false }),
      stanceId: 'stance-functionalism',
      claim: '黑箱里的系统有理解能力。',
    })
    results.push(check(preferred.targetConditionId === 'interpretable', '立场偏好的前提开启时被选中'))

    const fallback = runPremiseProbe({
      sceneSpec: makeSpec({ interpretable: false, verifiable: false, 'has-reasons': true }),
      stanceId: 'stance-functionalism',
      claim: '黑箱里的系统有理解能力。',
    })
    results.push(check(fallback.targetConditionId === 'has-reasons', '偏好的前提被关闭时改选已开启的前提'))

    const none = runPremiseProbe({
      sceneSpec: makeSpec({ interpretable: false, verifiable: false, 'has-reasons': false }),
      stanceId: 'stance-functionalism',
      claim: '黑箱里的系统有理解能力。',
    })
    results.push(check(none.targetConditionId === undefined, '全部关闭时不再指定目标前提'))
    results.push(check(none.targetPremise.includes('未开启任何前提'), '全部关闭时目标改为针对主张本身'))

    // 2. prompt 只包含开启的前提
    const captured = []
    const originalFetch = window.fetch
    window.fetch = async (url, init) => {
      captured.push({ url: String(url), body: init?.body ? String(init.body) : '' })
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"objection":"异议测试","question":"追问测试"}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    const config = { preset: 'custom', baseUrl: 'https://api.example.com/v1', model: 'test-model' }
    try {
      await generateAiProbe(config, 'sk-test', {
        title: '边界测试',
        claim: '黑箱里的系统有理解能力。',
        sceneSpec: makeSpec({ interpretable: true, verifiable: false, 'has-reasons': false }),
        stanceId: 'stance-functionalism',
        targetConditionId: preferred.targetConditionId,
        targetPremise: preferred.targetPremise,
      })
      const body = captured.at(-1).body
      results.push(check(body.includes('内部机制能否被逐步说清楚'), '开启前提的说明进入 prompt'))
      results.push(check(!body.includes('外部输出能否被独立复核'), '被关闭前提的说明不进入 prompt'))
      results.push(check(!body.includes('系统是否真的给出理由'), '另一条被关闭前提的说明不进入 prompt'))
      results.push(check(!body.includes('可检验') && !body.includes('有理由'), '被关闭前提的名称也不出现'))
      results.push(check(body.includes('不要追问用户为什么关闭'), '系统约束写明不得追问为什么关闭'))

      captured.length = 0
      await generateAiProbe(config, 'sk-test', {
        title: '边界测试',
        claim: '黑箱里的系统有理解能力。',
        sceneSpec: makeSpec({ interpretable: false, verifiable: false, 'has-reasons': false }),
        stanceId: 'stance-functionalism',
        targetConditionId: none.targetConditionId,
        targetPremise: none.targetPremise,
      })
      const emptyBody = captured.at(-1).body
      results.push(check(emptyBody.includes('用户没有开启任何前提'), '全部关闭时 prompt 说明没有开启的前提'))
      results.push(check(!emptyBody.includes('内部机制能否被逐步说清楚'), '全部关闭时不泄漏任何前提说明'))
    } finally {
      window.fetch = originalFetch
    }

    // 3. store 链路：关掉的条件不会出现在真实请求里
    const { useLabStore: store } = await import('/src/lib/store.ts')
    await store.getState().createExperiment('black-box-room', '边界测试实验')
    store.getState().updateClaim('黑箱里的系统有理解能力。')
    store.getState().toggleCondition('interpretable')
    store.getState().setStance('stance-searle')
    store.getState().saveAiSettings(config, 'sk-test', true)
    const storeCaptured = []
    const storeFetch = window.fetch
    window.fetch = async (url, init) => {
      storeCaptured.push(init?.body ? String(init.body) : '')
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"objection":"异议测试","question":"追问测试"}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    try {
      store.getState().runProbe()
      for (let n = 0; n < 100; n += 1) {
        if (store.getState().probeRunningExperimentId === null && store.getState().experiment?.probe) break
        await sleep(50)
      }
    } finally {
      window.fetch = storeFetch
    }
    const probe = store.getState().experiment.probe
    const requestBody = storeCaptured.at(-1) ?? ''
    results.push(check(probe.origin === 'ai', 'AI 探针写回实验'))
    results.push(check(probe.targetConditionId === 'interpretable', 'store 链路的目标前提是已开启的那条'))
    results.push(check(requestBody.includes('条件 A'), '开启的条件进入请求'))
    results.push(check(!requestBody.includes('条件 B') && !requestBody.includes('条件 C'), '关闭的条件不进入请求'))

    return results
  })()`)

  console.log(JSON.stringify(report, null, 2))
  await writeFile(new URL('probe-boundary.json', out), JSON.stringify(report, null, 2))
} finally {
  ws?.close()
  edge?.kill()
  await server.close()
}
