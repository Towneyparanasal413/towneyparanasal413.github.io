import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { publicFiles } from '../tools/stage-pages.mjs'

const staged = process.argv[2]
if (!staged) throw new Error('Usage: node tests/pages-browser.mjs <staged-directory>')
const packageDirectory = process.env.JILIU_PLAYWRIGHT_PACKAGE ||
  join(process.env.JILIU_PLAYWRIGHT_ROOT || '.github/playwright', 'node_modules', 'playwright-core')
const playwright = await import(pathToFileURL(join(resolve(packageDirectory), 'index.mjs')))
const engines = process.env.JILIU_TEST_BROWSER ? [process.env.JILIU_TEST_BROWSER] : ['chromium', 'webkit']
const scope = process.env.JILIU_PAGES_PREFIX || '/'
if (!/^(?:\/[a-z\d-]+)*\/$/.test(scope)) throw new Error('Invalid JILIU_PAGES_PREFIX.')
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png' }
const files = new Map(await Promise.all(publicFiles.map(async name => [name, await readFile(join(staged, name))])))

function openStaticSite() {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1')
    const name = pathname === scope ? 'index.html' : pathname.startsWith(scope) ? pathname.slice(scope.length) : ''
    if (request.method !== 'GET' || !files.has(name)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'Content-Type': mime[extname(name)], 'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff', 'Content-Length': files.get(name).length })
    response.end(files.get(name))
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve({
      server, origin: `http://127.0.0.1:${server.address().port}`
    }))
  })
}

const visible = (page, text) => page.getByText(text, { exact: true }).first().waitFor({ state: 'visible' })
const disableServer = server => new Promise(resolve => {
  server.close(resolve)
  server.closeAllConnections()
})

for (const name of engines) {
  if (!['chromium', 'webkit'].includes(name)) throw new Error(`Unsupported test browser ${name}.`)
  const executablePath = name === 'chromium' ? process.env.JILIU_CHROMIUM_EXECUTABLE : undefined
  const browser = await playwright[name].launch({ executablePath })
  const { server, origin } = await openStaticSite()
  const url = `${origin}${scope}`
  try {
    // The browser profile is ephemeral. Only these invented values are ever used.
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: false })
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    const requests = []
    const errors = []
    context.on('request', request => requests.push({ url: request.url(), method: request.method() }))
    page.on('pageerror', error => errors.push(error.message))

    await page.goto(url)
    await page.getByText('已准备离线使用', { exact: false }).first().waitFor({ state: 'visible' })
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
    const manifestUrl = new URL(await page.locator('link[rel=manifest]').getAttribute('href'), url)
    const manifest = JSON.parse(files.get(manifestUrl.pathname.slice(scope.length)).toString('utf8'))
    assert.equal(new URL(manifest.scope, manifestUrl).href, url)
    assert.equal(new URL(manifest.id, manifestUrl).href, url)
    assert.equal(new URL(manifest.start_url, manifestUrl).href, `${url}index.html`)
    assert.equal(manifest.display, 'standalone')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)

    await page.locator('main [data-action=account]').click()
    const dialog = page.locator('dialog[open]')
    await dialog.locator('[name=name]').fill('虚构发布测试账户')
    await dialog.locator('[name=balance]').fill('12345')
    await dialog.locator('[type=submit]').click()
    await dialog.waitFor({ state: 'hidden' })
    await visible(page, '¥12,345')

    await page.locator('header [data-action=settings]').click()
    await dialog.getByRole('button', { name: '导出完整备份' }).click()
    await dialog.getByRole('button', { name: '已保存备份' }).waitFor()
    await dialog.getByText(/最近备份 暂无/).waitFor()
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await visible(page, '给这台设备的账本留一份完整备份。')

    // Turning the file server off proves a real offline launch rather than reload
    // from HTTP cache. A new page exercises the same manifest entry point.
    await disableServer(server)
    await page.close()
    const offline = await context.newPage()
    offline.on('pageerror', error => errors.push(error.message))
    await offline.goto(`${url}index.html#home`)
    await visible(offline, '¥12,345')
    await offline.locator('main [data-action=balances]').click()
    const update = offline.locator('dialog[open]')
    await update.locator('[name=balance_0]').fill('12346')
    await update.locator('[type=submit]').click()
    await update.waitFor({ state: 'hidden' })
    await offline.reload()
    await visible(offline, '¥12,346')

    assert.deepEqual(errors, [])
    assert.ok(requests.every(item => new URL(item.url).origin === origin && item.method === 'GET'),
      'Page requests must stay on the static origin and must never write over the network.')
    await context.close()
    console.log(`PASS ${name} under ${scope}: verified PWA scope, narrow layout, no remote/POST requests, offline persisted edits.`)
  } finally {
    if (server.listening) await disableServer(server)
    await browser.close()
  }
}
