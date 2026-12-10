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
      '--remote-debugging-port=19363',
      `--user-data-dir=${new URL('./.screenshots/edge-profile-map', import.meta.url).pathname.replace(/^\//, '')}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
  let tabs
  for (let n = 0; n < 100; n += 1) {
    try {
      tabs = await (await fetch('http://127.0.0.1:19363/json')).json()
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
    await store.getState().createExperiment('black-box-room', '星图测试')
    store.getState().setQuestion('机器有可能真正理解语言吗？')
    store.getState().updateClaim('黑箱里的系统有理解能力。')
    store.getState().toggleCondition('interpretable')
    const config = { preset: 'custom', baseUrl: 'https://api.example.com/v1', model: 'test-model' }
    store.getState().saveAiSettings(config, 'sk-test', true)

    const originalFetch = window.fetch
    window.fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                theories: [
                  { name: '功能主义', summary: '心智由功能角色决定。', verdict: '输入输出一致就应承认它有理解。', targetConditionId: 'interpretable', conflictsWith: ['生物自然主义'], citations: [{ citation: 'SEP: Functionalism', url: 'https://plato.stanford.edu/entries/functionalism/' }] },
                  { name: '生物自然主义', summary: '理解需要生物因果能力。', verdict: '语法产生不了语义。', conflictsWith: ['功能主义'], citations: [] },
                ],
              }),
            },
          }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    try {
      results.push(check((await store.getState().suggestTheories()).ok, '理论推荐成功'))
      const theories = store.getState().experiment.theories
      results.push(check(theories.length === 2 && theories[0].conflictsWith.includes('生物自然主义'), '理论带对立关系'))
      store.getState().setStance('theory:' + theories[0].id)
    } finally {
      window.fetch = originalFetch
    }

    window.fetch = async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: '{"objection":"功能主义会追问：你还缺哪一项？","question":"功能角色都齐了，你到底还缺什么？"}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    try {
      store.getState().runProbe()
      for (let n = 0; n < 100; n += 1) {
        if (store.getState().probeRunningExperimentId === null && store.getState().experiment?.probe) break
        await sleep(50)
      }
      results.push(check(store.getState().experiment.probe.origin === 'ai', '探针以理论立场跑通'))
    } finally {
      window.fetch = originalFetch
    }

    return results
  })()`)
  console.log(JSON.stringify(report, null, 2))

  // 切到星图
  await evaluate(`[...document.querySelectorAll('.stage-view-switch button')].find(el => el.textContent.includes('星图')).click()`)
  await delay(800)

  const map = await evaluate(`({
    center: !!document.querySelector('.map-center'),
    centerTitle: document.querySelector('.map-center-title')?.textContent ?? null,
    nodes: [...document.querySelectorAll('.map-node')].map(el => el.getAttribute('data-node-id')),
    edges: [...document.querySelectorAll('.map-edge')].map(el => el.className),
    hint: document.querySelector('.map-empty-hint')?.textContent ?? null,
  })`)
  console.log('map:', JSON.stringify(map, null, 2))

  const { data } = await cdp('Page.captureScreenshot', { format: 'png' })
  await writeFile(new URL('debate-map.png', out), Buffer.from(data, 'base64'))

  // 点理论节点 → 以此立场运行探针
  await evaluate(`document.querySelector('[data-node-id^="theory:"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`)
  await delay(400)
  const inspector = await evaluate(`({
    title: document.querySelector('.map-inspector h3')?.textContent ?? null,
    action: document.querySelector('.map-inspector-actions button')?.textContent ?? null,
    relations: [...document.querySelectorAll('.map-relation-type')].map(el => el.textContent),
  })`)
  console.log('inspector:', JSON.stringify(inspector, null, 2))
  await evaluate(`document.querySelector('.map-inspector-actions button').click()`)
  await delay(1500)
  const afterRun = await evaluate(`({
    probeOrigin: document.querySelector('.probe-note')?.textContent ?? null,
    probeObjection: document.querySelector('.probe-objection')?.textContent ?? null,
  })`)
  console.log('after run:', JSON.stringify(afterRun, null, 2))
  const shot2 = await cdp('Page.captureScreenshot', { format: 'png' })
  await writeFile(new URL('debate-map-inspector.png', out), Buffer.from(shot2.data, 'base64'))
  console.log('page errors:', JSON.stringify(pageErrors))
} finally {
  ws?.close()
  edge?.kill()
  await server.close()
}
