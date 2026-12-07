import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {access,mkdir,mkdtemp,readdir,readFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import path from 'node:path'
import {StringDecoder} from 'node:string_decoder'
import {fileURLToPath} from 'node:url'

const project=fileURLToPath(new URL('../',import.meta.url))
const scratch=path.resolve(process.argv[2]??'upgrade-qa')
const legacy=path.resolve(process.argv[3]??path.join(project,'..','积流V1.0','app'))
const edge=process.env.JILIU_EDGE??'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const base=process.env.JILIU_SCOPE??'/jiliu/'
assert.match(base,/^\/(?:[a-z0-9_-]+\/)*$/i)
const textTypes={'.mjs':'text/javascript','.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.webmanifest':'application/manifest+json'}
await mkdir(scratch,{recursive:true})
const profile=await mkdtemp(path.join(scratch,'edge-upgrade-'))

async function assets(directory) {
  return new Map(await Promise.all((await readdir(directory)).map(async name=>[name,await readFile(path.join(directory,name))])))
}

const current=await assets(path.join(project,'app'))
const digest=value=>createHash('sha256').update(value).digest('hex')

function simulateRelease(version,probe) {
  const bundle=new Map(current)
  bundle.set('index.html',Buffer.from(bundle.get('index.html').toString().replace(/<body(?=[\s>])/i,`<body data-upgrade-probe="${probe}"`)))
  assert.notEqual(bundle.get('index.html').toString(),current.get('index.html').toString())
  const contents=bundle.get('shell-release.js').toString()
  const release=JSON.parse(contents.slice(contents.indexOf('self.JILIU_RELEASE=')+'self.JILIU_RELEASE='.length))
  release.version=version
  release.files['index.html']=digest(bundle.get('index.html'))
  release.fingerprint=digest(JSON.stringify({worker:digest(bundle.get('sw.js')),files:release.files})).slice(0,20)
  bundle.set('shell-release.js',Buffer.from(`self.JILIU_RELEASE=${JSON.stringify(release)}\n`))
  return bundle
}

let old
if(process.argv[3]==='--fixture')old=simulateRelease('1.0.0','previous-fixture')
else {
  try {await access(legacy);old=await assets(legacy)}
  catch(error){if(process.argv[3]||error.code!=='ENOENT')throw error;old=simulateRelease('1.0.0','previous-fixture')}
}
const corrupt=new Map(current)
corrupt.set('style.css',Buffer.concat([current.get('style.css'),Buffer.from('\n/* deliberate corruption */')]))
const next=simulateRelease('1.0.2','next')
const withdrawn=new Map(next)
withdrawn.delete('ui.mjs')

let served=old, port=0, server
async function beginServing() {
  server=createServer((request,response)=>{
    const pathname=new URL(request.url,'http://localhost').pathname
    const name=pathname===base?'index.html':pathname.startsWith(base)?pathname.slice(base.length):''
    const data=served.get(name)
    response.writeHead(data?200:404,{'Content-Type':textTypes[path.extname(name)]??'text/plain','X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Connection':'close'})
    response.end(data)
  })
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve)})
  port=server.address().port
}

async function stopServing() {
  if(!server?.listening)return
  await new Promise((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections()})
}

await beginServing()
const origin=`http://127.0.0.1:${port}${base}`
const browser=spawn(edge,[`--user-data-dir=${profile}`,'--remote-debugging-pipe','--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--no-proxy-server','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe','pipe','pipe']})
const pending=new Map(), decoder=new StringDecoder('utf8')
let id=0, buffer='', browserError=''
browser.stderr.on('data',chunk=>{browserError=(browserError+chunk.toString()).slice(-1500)})
browser.stdio[4].on('data',chunk=>{
  buffer+=decoder.write(chunk)
  let end
  while((end=buffer.indexOf('\0'))>=0){
    const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1)
    const handlers=pending.get(message.id)
    if(!handlers)continue
    pending.delete(message.id);clearTimeout(handlers.timer)
    if(message.error)handlers.reject(Error(message.error.message));else handlers.resolve(message.result)
  }
})

function send(method,params={},sessionId) {
  return new Promise((resolve,reject)=>{
    const call=++id
    const timer=setTimeout(()=>{pending.delete(call);reject(Error(`${method} timed out. ${browserError}`))},16000)
    pending.set(call,{resolve,reject,timer})
    browser.stdio[3].write(JSON.stringify({id:call,method,params,sessionId})+'\0')
  })
}

async function tab(extension='') {
  const {targetId}=await send('Target.createTarget',{url:'about:blank'})
  const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true})
  await send('Page.enable',{},sessionId)
  const {errorText}=await send('Page.navigate',{url:origin+extension},sessionId)
  if(errorText)throw Error(errorText)
  return {targetId,sessionId}
}

async function evaluate(tab,expression) {
  const {result,exceptionDetails}=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},tab.sessionId)
  if(exceptionDetails)throw Error(exceptionDetails.exception?.description??exceptionDetails.text)
  return result.value
}

const close=tab=>send('Target.closeTarget',{targetId:tab.targetId})
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function until(fn,description) {
  for(let i=0;i<120;i++){
    try {if(await fn())return} catch(error) {if(!/context|navigator is not defined/i.test(error.message))throw error}
    await sleep(100)
  }
  throw Error(`Timed out waiting for ${description}`)
}

const updateProbe=`(async()=>{
  const reg=await navigator.serviceWorker.getRegistration()
  if(reg.waiting)return 'installed'
  return new Promise((resolve,reject)=>{
    const finish=()=>{
      const worker=reg.installing
      if(!worker && reg.waiting){resolve('installed');return}
      if(!worker)return
      const check=()=>{if(['installed','redundant'].includes(worker.state))resolve(worker.state)}
      worker.addEventListener('statechange',check);check()
    }
    reg.addEventListener('updatefound',finish,{once:true})
    reg.update().then(finish,reject)
    setTimeout(()=>resolve('no worker'),10000)
  })
})()`
const controller="Boolean(navigator.serviceWorker.controller)"
const fromLedger=`(async()=>{
  const store=await import('./store.mjs'), db=await store.openStore()
  try {
    const ledger=await store.readStore(db)
    return {balance:ledger.accounts[0]?.balance, snapshots:ledger.snapshots.map(s=>s.totals.net),
      goal:ledger.goals[0]?.achievement?.name, theme:ledger.settings.theme, strategy:ledger.settings.strategy,
      revision:ledger.rev, schema:ledger.version}
  } finally {db.close()}
})()`
const waiting='(async()=>Boolean((await navigator.serviceWorker.getRegistration())?.waiting))()'
const currentPage=version=>`(async()=>{
  const worker=navigator.serviceWorker.controller
  if(!worker)return false
  return new Promise(resolve=>{
    const channel=new MessageChannel()
    const finish=value=>{clearTimeout(timer);channel.port1.close();resolve(value)}
    const timer=setTimeout(()=>finish(false),1000)
    channel.port1.onmessage=e=>finish(e.data?.ready===true&&e.data.version===${JSON.stringify(version)})
    worker.postMessage({type:'JILIU_OFFLINE_STATUS'},[channel.port2])
  })
})()`
const front=tab=>send('Page.bringToFront',{},tab.sessionId)
const online=`window.dispatchEvent(new Event('online'))`
const cached=`document.querySelector('#offline-status')?.textContent.includes('已准备离线使用')`

try {
  const first=await tab('#home')
  await until(()=>evaluate(first,currentPage('1.0.0')),'previous worker and offline shell')
  await evaluate(first,`(async()=>{
    const model=await import('./model.mjs'), store=await import('./store.mjs')
    const db=await store.openStore(), ledger=model.empty()
    ledger.accounts.push({id:'upgrade-fixture',name:'虚构旧账户',kind:'daily',balance:432100,apr:null,minimum:null,balanceAt:model.time()})
    ledger.goals.push({id:'upgrade-goal',name:'虚构旧目标',kind:'net',term:'short',target:100000,current:0,monthly:null,due:null,
      priority:false,accountId:null,tasks:[],achievement:null})
    ledger.settings.theme='dark';ledger.settings.strategy='原有虚构配置'
    model.snapshot(ledger,[],{},model.time());model.awardGoals(ledger,model.time());ledger.rev++
    await store.writeStore(db,ledger,0);db.close()
  })()`)
  const original=await evaluate(first,fromLedger)
  assert.deepEqual(original,{balance:432100,snapshots:[432100],goal:'虚构旧目标',theme:'dark',strategy:'原有虚构配置',revision:1,schema:3})
  served=corrupt
  assert.equal(await evaluate(first,updateProbe),'redundant')
  const previousCaches=await evaluate(first,'caches.keys()')
  assert.equal(previousCaches.length,1)
  assert.match(previousCaches[0],/:1\.0\.0:/)
  assert.deepEqual(await evaluate(first,fromLedger),original)

  const second=await tab('index.html#accounts')
  await until(()=>evaluate(second,controller),'second open legacy page')
  served=current
  await send('Page.reload',{ignoreCache:false},first.sessionId)
  await until(()=>evaluate(first,waiting),'legacy reload to stage the full V1.0.1 bundle automatically')
  await close(first)
  await stopServing()
  await close(second)
  await sleep(500)
  const upgraded=await tab('index.html#home')
  await until(()=>evaluate(upgraded,currentPage('1.0.1')),'V1.0.1 offline startup after prior windows close')
  await until(()=>evaluate(upgraded,cached),'V1.0.1 offline UI ready')
  const installed=await evaluate(upgraded,'caches.keys()')
  assert.equal(installed.length,1)
  assert.match(installed[0],/:1\.0\.1:/)
  assert.deepEqual(await evaluate(upgraded,fromLedger),original)

  await beginServing()
  served=withdrawn
  assert.equal(await evaluate(upgraded,updateProbe),'redundant','missing assets retain the working release')
  assert.deepEqual(await evaluate(upgraded,'caches.keys()'),installed)
  await front(upgraded)
  await evaluate(upgraded,`document.querySelector('[data-action=balances]').click()`)
  await until(()=>evaluate(upgraded,`Boolean(document.querySelector('dialog[open] [name=balance_0]'))`),'balance editor')
  await evaluate(upgraded,`document.querySelector('[name=balance_0]').value='4567'`)
  served=next
  await evaluate(upgraded,online)
  await until(()=>evaluate(upgraded,waiting),'online event to stage the new release without manual update')
  assert.equal(await evaluate(upgraded,'document.body.dataset.upgradeProbe'),undefined)
  assert.equal(await evaluate(upgraded,`document.querySelector('dialog[open] [name=balance_0]').value`),'4567')
  assert.deepEqual(await evaluate(upgraded,fromLedger),original)

  const parallel=await tab('#goals')
  await until(()=>evaluate(parallel,currentPage('1.0.1')),'second app window ready')
  await front(upgraded)
  await evaluate(upgraded,`document.querySelector('dialog[open] button[type=submit]').click()`)
  const changed={...original,balance:456700,snapshots:[432100,456700],revision:2}
  await until(async()=>JSON.stringify(await evaluate(upgraded,fromLedger))===JSON.stringify(changed),'pending edit commits before update')
  await sleep(700)
  assert.equal(await evaluate(upgraded,'document.body.dataset.upgradeProbe'),undefined)
  assert.ok(await evaluate(upgraded,waiting))
  assert.ok(await evaluate(parallel,currentPage('1.0.1')))
  await close(parallel)
  await front(upgraded)
  await until(()=>evaluate(upgraded,"document.body?.dataset.upgradeProbe==='next'"),'automatic reload in the single remaining idle app window')
  await until(()=>evaluate(upgraded,cached),'new release reports complete cache')
  assert.ok(await evaluate(upgraded,currentPage('1.0.2')))
  assert.deepEqual(await evaluate(upgraded,fromLedger),changed)

  served=current
  await evaluate(upgraded,online)
  await until(async()=>await evaluate(upgraded,`document.body?.dataset.upgradeProbe===undefined`)&&await evaluate(upgraded,currentPage('1.0.1')),'rollback on the same entry')
  await until(()=>evaluate(upgraded,cached),'rolled-back shell ready')
  assert.equal(await evaluate(upgraded,'document.body.dataset.upgradeProbe'),undefined)
  assert.deepEqual(await evaluate(upgraded,fromLedger),changed)
  assert.equal((await evaluate(upgraded,'caches.keys()')).length,1)
  await stopServing()
  await send('Page.reload',{ignoreCache:false},upgraded.sessionId)
  await until(()=>evaluate(upgraded,cached),'offline relaunch after rollback')
  assert.deepEqual(await evaluate(upgraded,fromLedger),changed)
  await close(upgraded)
  console.log(`PASS (${base}): corrupt and incomplete releases rejected, V1.0 ledger retained, offline startup, online auto update, active edit/multiple window guards, same-entry rollback and offline relaunch.`)
} finally {
  browser.kill()
  await stopServing()
}
