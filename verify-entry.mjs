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
      '--remote-debugging-port=19347',
      `--user-data-dir=${new URL('./.screenshots/edge-profile-entry', import.meta.url).pathname.replace(/^\//, '')}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
  let tabs
  for (let n = 0; n < 100; n += 1) {
    try {
      tabs = await (await fetch('http://127.0.0.1:19347/json')).json()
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
  const consoleErrors = []
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(message.params.exceptionDetails?.text ?? 'exception')
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      consoleErrors.push(message.params.args.map((a) => a.value ?? a.description).join(' '))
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
  const screenshot = async (name) => {
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' })
    await writeFile(new URL(name, out), Buffer.from(data, 'base64'))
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
    source: `localStorage.setItem('pplab.beta.unlocked', '1'); localStorage.setItem('pp-lab-theme', 'dark')`,
  })
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/` })
  for (let n = 0; n < 100; n += 1) {
    if (await evaluate(`!!document.querySelector('.entry')`)) break
    await delay(150)
  }
  await delay(2500)

  const entryState = await evaluate(`({
    hasEntry: !!document.querySelector('.entry'),
    hasCanvas: !!document.querySelector('canvas.entry-flow'),
    canvasSize: (() => { const c = document.querySelector('canvas.entry-flow'); return c ? [c.width, c.height] : null })(),
    title: document.querySelector('.entry-title')?.textContent ?? null,
    examples: [...document.querySelectorAll('.entry-example')].map(el => el.textContent),
    hasMainGrid: !!document.querySelector('.main-grid'),
    bodyText: document.body.innerText.slice(0, 400),
    overflow: document.documentElement.scrollWidth > innerWidth,
  })`)
  console.log('entry:', JSON.stringify(entryState, null, 2))
  assert.equal(entryState.hasEntry, true)
  assert.equal(entryState.hasMainGrid, false)
  await screenshot('entry-dark.png')

  // 流场是否真的在动：隔一段时间取两次像素
  const sample = () =>
    evaluate(`(() => {
      const canvas = document.querySelector('canvas.entry-flow');
      const probe = document.createElement('canvas');
      probe.width = 160; probe.height = 90;
      const ctx = probe.getContext('2d');
      ctx.drawImage(canvas, 0, 0, 160, 90);
      const data = ctx.getImageData(0, 0, 160, 90).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2];
      return sum;
    })()`)
  const firstSample = await sample()
  await delay(700)
  const secondSample = await sample()
  console.log('canvas samples:', firstSample, secondSample)

  await evaluate(`document.querySelector('.theme-toggle').click()`)
  await delay(1800)
  await screenshot('entry-light.png')

  await evaluate(`document.querySelector('.theme-toggle').click()`)
  await delay(400)

  // 输入问题并提交（无 key 时应提示先连接 AI）
  await evaluate(`(() => {
    const input = document.querySelector('.entry-question');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, '机器有可能真正理解语言吗？');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await delay(200)
  await evaluate(`document.querySelector('.entry-submit').click()`)
  await delay(400)
  const noKeyMessage = await evaluate(`document.querySelector('.entry-error')?.textContent ?? null`)
  console.log('no-key message:', noKeyMessage)
  await screenshot('entry-typed.png')

  // 从示例进入
  await evaluate(`document.querySelector('.entry-example').click()`)
  for (let n = 0; n < 100; n += 1) {
    if (await evaluate(`!!document.querySelector('.main-grid')`)) break
    await delay(150)
  }
  await delay(1500)
  const afterExample = await evaluate(`({
    hasEntry: !!document.querySelector('.entry'),
    hasMainGrid: !!document.querySelector('.main-grid'),
    questionField: document.querySelector('.question-input')?.value ?? null,
    experimentCount: null,
  })`)
  console.log('after example:', JSON.stringify(afterExample, null, 2))
  assert.equal(afterExample.hasMainGrid, true)
  await screenshot('entry-after-example.png')

  // 回到入口：?entry=1
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/?entry=1` })
  for (let n = 0; n < 100; n += 1) {
    if (await evaluate(`!!document.querySelector('.entry')`)) break
    await delay(150)
  }
  await delay(1200)
  const reopen = await evaluate(`({
    hasEntry: !!document.querySelector('.entry'),
    backButton: document.querySelector('.entry-back')?.textContent ?? null,
  })`)
  console.log('reopen:', JSON.stringify(reopen, null, 2))
  await screenshot('entry-reopen.png')

  // 移动端
  await cdp('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  })
  await delay(800)
  const mobile = await evaluate(`({ scrollWidth: document.documentElement.scrollWidth, innerWidth: innerWidth })`)
  console.log('mobile:', JSON.stringify(mobile))
  await screenshot('entry-mobile.png')

  console.log('console errors:', JSON.stringify(consoleErrors, null, 2))
} finally {
  ws?.close()
  edge?.kill()
  await server.close()
}
