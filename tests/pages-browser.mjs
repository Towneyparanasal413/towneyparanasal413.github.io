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

    // Use a fixed public symbol and synthetic prices. The approved origin may
    // receive only that symbol and non-private filters, never portfolio values.
    const historyPath='/api/public/stock_cn_a_history'
    let quoted=1.2
    const now=Date.now()+8*60*60*1000
    const navDate=new Date(now-86400000).toISOString().slice(0,10)
    let publicRequests=0
    function checkMarketRequest({url,method,body,cookie,referer}){
      const endpoint=new URL(url)
      assert.equal(endpoint.pathname,historyPath)
      assert.equal(method,'GET')
      assert.equal(body,null)
      assert.equal(cookie,undefined)
      assert.equal(referer,undefined)
      assert.deepEqual([...endpoint.searchParams.keys()].sort(),['adjustment','end_date','frequency','start_date','symbol','timeout'])
      assert.equal(endpoint.searchParams.get('symbol'),'600900.SH')
      assert.equal(endpoint.searchParams.get('adjustment'),'none')
      publicRequests++
    }
    if(name==='chromium'){
      await context.route('https://quantsource.cc/api/public/**',async route=>{
        const request=route.request()
        checkMarketRequest({url:request.url(),method:request.method(),body:request.postData(),
          cookie:request.headers().cookie,referer:request.headers().referer})
        await route.fulfill({json:{data:[{symbol:'600900.SH',name:'虚构验收证券',trade_date:navDate,close:quoted}],
          meta:{interface:'stock_cn_a_history',api_version:'2',data_status:'complete',row_count:1,
            units:{close:'CNY'},timezone:'Asia/Shanghai'}},headers:{'access-control-allow-origin':'*'}})
      })
    } else {
      // WebKit network routing does not see unmatched cross-origin requests
      // from an installed worker client. Mock only the approved GET boundary.
      await page.evaluate(({historyPath,navDate})=>{
        const original=window.fetch
        const fixture=window.jiliuTestQuote={price:1.2,calls:[]}
        window.fetch=function(input,init){
          const url=new URL(input,location.href)
          if(url.origin!=='https://quantsource.cc'||url.pathname!==historyPath)return original.apply(this,arguments)
          fixture.calls.push({url:url.href,method:init?.method,body:init?.body??null,
            credentials:init?.credentials,referrerPolicy:init?.referrerPolicy,headerNames:Object.keys(init?.headers??{})})
          return Promise.resolve(new Response(JSON.stringify({
            data:[{symbol:'600900.SH',name:'虚构验收证券',trade_date:navDate,close:fixture.price}],
            meta:{interface:'stock_cn_a_history',api_version:'2',data_status:'complete',row_count:1,units:{close:'CNY'},timezone:'Asia/Shanghai'}
          }),{headers:{'content-type':'application/json'}}))
        }
      },{historyPath,navDate})
    }
    await page.locator('nav a[href="#accounts"]').click()
    await page.getByRole('button',{name:'添加账户',exact:true}).click()
    await dialog.locator('[name=name]').fill('虚构验收投资账户')
    await dialog.locator('[name=kind]').selectOption('invest')
    await dialog.locator('[name=balance]').fill('120')
    await dialog.locator('[type=submit]').click()
    await dialog.waitFor({state:'hidden'})
    await page.getByRole('button',{name:'添加证券或基金'}).click()
    await dialog.getByRole('button',{name:'直接输入代码'}).click()
    await dialog.locator('[name=code]').fill('600900')
    await dialog.locator('[name=name]').fill('虚构验收证券')
    await dialog.getByRole('button',{name:'继续',exact:true}).click()
    try { await page.getByText(/最近未复权收盘价/).waitFor({timeout:18000}) }
    catch (error) {
      const detail=await dialog.locator('#quote-preview').textContent()
      throw Error('Market preview missing in '+name+', requests='+publicRequests+', preview='+detail,{cause:error})
    }
    await dialog.locator('[name=quantity]').fill('100')
    await dialog.locator('[name=cost]').fill('80')
    await dialog.locator('[name=track]').check()
    await dialog.locator('[name=cash]').fill('0')
    await dialog.locator('[type=submit]').click()
    await dialog.waitFor({state:'hidden'})
    await visible(page,'虚构验收证券')
    await page.getByText(/持仓盈亏.*40/).waitFor()
    await page.locator('nav a[href="#home"]').click()
    await visible(page,'¥12,465')

    quoted=1.5
    if(name==='webkit')await page.evaluate(value=>{window.jiliuTestQuote.price=value},quoted)
    await page.getByRole('button',{name:'刷新行情',exact:true}).click()
    await visible(page,'¥12,495')
    const stored=await page.evaluate(async()=>{
      const storage=await import('./store.mjs')
      const db=await storage.openStore()
      try {return await storage.readStore(db)}finally{db.close()}
    })
    assert.equal(stored.accounts.find(a=>a.name==='虚构验收投资账户').balance,15000)
    assert.equal(stored.snapshots.length,3)
    assert.equal(stored.snapshots.at(-1).changes[0].type,'market')
    assert.equal(stored.snapshots.at(-1).changes[0].gain,3000)
    const blocked=await page.evaluate(async()=>{
      try{await fetch('https://quantsource.cc/api/public/not-approved');return false}
      catch{return true}
    })
    assert.ok(blocked)
    if(name==='webkit'){
      for(const call of await page.evaluate(()=>window.jiliuTestQuote.calls)){
        assert.equal(call.credentials,'omit')
        assert.equal(call.referrerPolicy,'no-referrer')
        assert.deepEqual(call.headerNames,['Accept'])
        checkMarketRequest(call)
      }
    }
    assert.equal(publicRequests,2)

    // Turning the file server off proves a real offline launch rather than reload
    // from HTTP cache. A new page exercises the same manifest entry point.
    await disableServer(server)
    await page.close()
    const offline = await context.newPage()
    offline.on('pageerror', error => errors.push(error.message))
    await offline.goto(`${url}index.html#home`)
    await visible(offline, '¥12,495')
    await offline.locator('main [data-action=balances]').click()
    const update = offline.locator('dialog[open]')
    await update.locator('[name=balance_0]').fill('12346')
    await update.locator('[type=submit]').click()
    await update.waitFor({ state: 'hidden' })
    await offline.reload()
    await visible(offline, '¥12,496')

    assert.deepEqual(errors, [])
    assert.ok(requests.every(item => {
      const requested=new URL(item.url)
      return item.method==='GET'&&(requested.origin===origin||
        requested.origin==='https://quantsource.cc'&&requested.pathname===historyPath)
    }), 'Only same-origin static assets and approved market GETs should be requested.')
    await context.close()
    console.log(`PASS ${name} under ${scope}: verified PWA scope, narrow layout, public quote GET privacy, automatic valuation, offline persisted edits.`)
  } finally {
    if (server.listening) await disableServer(server)
    await browser.close()
  }
}
