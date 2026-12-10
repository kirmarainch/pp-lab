import { createServer } from 'vite'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'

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
      '--remote-debugging-port=19359',
      `--user-data-dir=${new URL('./.screenshots/edge-profile-family', import.meta.url).pathname.replace(/^\//, '')}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
  let tabs
  for (let n = 0; n < 100; n += 1) {
    try {
      tabs = await (await fetch('http://127.0.0.1:19359/json')).json()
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
    const check = (ok, label) => { if (!ok) throw new Error(label); return label }
    const results = []

    const { ExperimentFamilySchema, SceneSpecSchema } = await import('/src/lib/schema.ts')
    const { assembleScene } = await import('/src/lib/sceneDraft.ts')
    const { generateAiExperiment } = await import('/src/lib/ai.ts')

    // 1. 旧数据仍可读，custom 可用，未知值被拒
    for (const family of ['black-box-room', 'chinese-room', 'experience-machine']) {
      results.push(check(ExperimentFamilySchema.safeParse(family).success, '旧 family 仍可解析：' + family))
    }
    results.push(check(ExperimentFamilySchema.safeParse('custom').success, 'custom 可解析'))
    results.push(check(!ExperimentFamilySchema.safeParse('time-machine').success, '未知 family 被拒'))

    // 2. prompt 不再强制三选一
    const requests = []
    const originalFetch = window.fetch
    const reply = (family) => JSON.stringify({
      family,
      title: '时光机',
      subtitle: 'Time Machine',
      entities: [
        { kind: 'monolith', label: '时光机', caption: 'TIME MACHINE' },
        { kind: 'observer', label: '旅行者', caption: 'TRAVELLER' },
        { kind: 'environment', label: '实验室', caption: 'LAB' },
      ],
      conditions: [
        { id: 'interpretable', label: '因果可改', hint: '回到过去能否改变已经发生的事。', axis: 'epistemic', targets: ['monolith'] },
      ],
      situation: '旅行者回到过去。',
      notes: [],
      claimDraft: '',
    })
    window.fetch = async (url, init) => {
      requests.push(init?.body ? String(init.body) : '')
      return new Response(
        JSON.stringify({ choices: [{ message: { content: reply(window.__family ?? 'custom') } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    const config = { preset: 'custom', baseUrl: 'https://api.example.com/v1', model: 'test-model' }
    try {
      window.__family = 'time-machine'
      const unknown = await generateAiExperiment(config, 'sk-test', { question: '回到过去能改变已经发生的事吗？' })
      results.push(check(unknown.scene.family === 'custom', '模型乱填 family 时记为 custom'))

      window.__family = 'custom'
      const custom = await generateAiExperiment(config, 'sk-test', { question: '回到过去能改变已经发生的事吗？' })
      results.push(check(custom.scene.family === 'custom', '模型填 custom 时保留'))
      results.push(check(assembleScene(custom.scene).family === 'custom', 'custom 场景能装配成完整 SceneSpec'))

      const prompt = requests.at(-1)
      results.push(check(!prompt.includes('family 三选一'), 'prompt 不再要求三选一'))
      results.push(check(prompt.includes('不要把别的实验硬归进去'), 'prompt 明确禁止硬归类'))
    } finally {
      window.fetch = originalFetch
    }

    // 3. 走完整链路：AI 生成的时光机实验不会被归成黑箱室
    const { useLabStore: store } = await import('/src/lib/store.ts')
    store.getState().saveAiSettings(config, 'sk-test', true)
    window.fetch = async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: reply('custom') } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    try {
      const created = await store.getState().createExperimentFromAi({
        question: '回到过去能改变已经发生的事吗？',
      })
      results.push(check(created.ok, 'AI 实验创建成功'))
      const experiment = store.getState().experiment
      results.push(check(experiment.family === 'custom' && experiment.sceneSpec.family === 'custom', '实验与场景都是 custom'))
      results.push(check(SceneSpecSchema.safeParse(experiment.sceneSpec).success, '场景通过校验'))
    } finally {
      window.fetch = originalFetch
    }

    return results
  })()`)

  console.log(JSON.stringify(report, null, 2))

  const ui = await evaluate(`({
    familyLabel: document.querySelector('.experiment-family')?.textContent?.trim() ?? null,
    title: document.querySelector('.experiment-card h2')?.textContent ?? null,
  })`)
  console.log('ui:', JSON.stringify(ui))

  // 新建面板文案
  await evaluate(`document.querySelector('.experiment-switcher').click()`)
  for (let n = 0; n < 60; n += 1) {
    if (await evaluate(`!!document.querySelector('.exp-new-btn')`)) break
    await delay(100)
  }
  await evaluate(`document.querySelector('.exp-new-btn').click()`)
  await delay(300)
  const panel = await evaluate(`({
    modes: [...document.querySelectorAll('.exp-create-mode button')].map(el => el.textContent.trim()),
    legend: document.querySelector('.exp-template-fieldset legend')?.textContent ?? null,
    note: document.querySelector('.exp-template-fieldset .exp-note')?.textContent?.trim() ?? null,
  })`)
  console.log('panel:', JSON.stringify(panel, null, 2))
} finally {
  ws?.close()
  edge?.kill()
  await server.close()
}
