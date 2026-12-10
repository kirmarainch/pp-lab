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
      '--remote-debugging-port=19361',
      `--user-data-dir=${new URL('./.screenshots/edge-profile-theories', import.meta.url).pathname.replace(/^\//, '')}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
  let tabs
  for (let n = 0; n < 100; n += 1) {
    try {
      tabs = await (await fetch('http://127.0.0.1:19361/json')).json()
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
    await store.getState().createExperiment('black-box-room', '理论测试')
    store.getState().setQuestion('机器有可能真正理解语言吗？')
    store.getState().updateClaim('黑箱里的系统有理解能力。')
    store.getState().toggleCondition('interpretable')

    const config = { preset: 'custom', baseUrl: 'https://api.example.com/v1', model: 'test-model' }

    // 无 key：不能推荐，但手写理论可用
    const noKey = await store.getState().suggestTheories()
    results.push(check(!noKey.ok && noKey.message.includes('密钥'), '无 key 时不推荐并给出提示'))
    results.push(check(store.getState().addTheory({ name: '我的理论', summary: '我认为理解需要语义。' }), '无 key 时可手写理论'))
    results.push(check(store.getState().experiment.theories.length === 1, '手写理论写入实验'))

    // 有 key：AI 推荐
    store.getState().saveAiSettings(config, 'sk-test', true)
    const requests = []
    const originalFetch = window.fetch
    window.fetch = async (url, init) => {
      requests.push(init?.body ? String(init.body) : '')
      return new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                theories: [
                  {
                    name: '功能主义',
                    summary: '心智由功能角色决定。',
                    verdict: '只要输入输出行为一致，就应承认它有理解。',
                    targetConditionId: 'interpretable',
                    citations: [{ citation: 'SEP: Functionalism', url: 'https://plato.stanford.edu/entries/functionalism/' }],
                  },
                  {
                    name: '生物自然主义',
                    summary: '理解需要生物因果能力。',
                    verdict: '语法产生不了语义。',
                    targetConditionId: 'has-reasons',
                    citations: [{ citation: '编造的条目', url: 'http://example.com/not-https' }],
                  },
                ],
              }),
            },
          }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    try {
      const suggested = await store.getState().suggestTheories()
      results.push(check(suggested.ok, 'AI 推荐成功'))
      const theories = store.getState().experiment.theories
      results.push(check(theories.length === 3, 'AI 推荐与手写理论共存'))
      results.push(check(theories[0].origin === 'user', '手写理论排在前且保留'))
      const ai = theories.filter((t) => t.origin === 'ai')
      results.push(check(ai.length === 2 && ai[0].verdict.includes('输入输出'), 'AI 理论带 verdict'))
      results.push(check(ai[0].targetConditionId === 'interpretable', '只保留已开启前提作为质疑目标'))
      results.push(check(ai[1].targetConditionId === undefined, '指向已关闭前提的目标被丢弃'))
      results.push(check(ai[0].citations.length === 1 && (ai[1].citations ?? []).length === 0, '非 https 出处被丢弃'))
      results.push(check(requests.at(-1).includes('机器有可能真正理解语言吗？'), '推荐请求带上问题'))
      results.push(check(!requests.at(-1).includes('条件 B') && !requests.at(-1).includes('条件 C'), '推荐请求不泄漏已关闭前提'))

      // 以理论为立场运行探针
      const target = ai[0]
      store.getState().setStance('theory:' + target.id)
      requests.length = 0
      window.fetch = async (url, init) => {
        requests.push(init?.body ? String(init.body) : '')
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"objection":"异议","question":"追问"}' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      store.getState().runProbe()
      for (let n = 0; n < 100; n += 1) {
        if (store.getState().probeRunningExperimentId === null && store.getState().experiment?.probe) break
        await sleep(50)
      }
      const probe = store.getState().experiment.probe
      results.push(check(probe.origin === 'ai', '理论立场可以运行探针'))
      results.push(check(probe.targetConditionId === 'interpretable', '探针目标取理论指定的已开启前提'))
      const body = requests.at(-1)
      results.push(check(body.includes('功能主义') && body.includes('输入输出行为一致'), '探针 prompt 引用该理论及其判断'))

      // 删除理论：选中它的立场一并清空
      store.getState().removeTheory(target.id)
      const after = store.getState().experiment
      results.push(check(after.theories.length === 2, '删除理论生效'))
      results.push(check(after.stanceId === null, '删除后不再保留指向它的立场'))
    } finally {
      window.fetch = originalFetch
    }

    return results
  })()`)

  console.log(JSON.stringify(report, null, 2))
  const ui = await evaluate(`({
    cards: document.querySelectorAll('.theory-card').length,
    badges: [...document.querySelectorAll('.theory-badge')].map(el => el.textContent),
    stances: [...document.querySelectorAll('.stance-name')].map(el => el.textContent),
  })`)
  console.log('ui:', JSON.stringify(ui, null, 2))
  console.log('page errors:', JSON.stringify(pageErrors))
  await evaluate(`document.querySelector('.theory-card')?.scrollIntoView({ block: 'center' })`)
  await delay(400)
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' })
  await writeFile(new URL('theories.png', out), Buffer.from(data, 'base64'))
} finally {
  ws?.close()
  edge?.kill()
  await server.close()
}
