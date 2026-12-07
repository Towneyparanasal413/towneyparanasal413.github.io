importScripts('./shell-release.js')

const release=self.JILIU_RELEASE
const scope=new URL(self.registration.scope)
const index=new URL('index.html',scope).href
const marker=new URL('__jiliu-shell-complete',scope).href
const prefix=`jiliu-release:${encodeURIComponent(scope.href)}:`
const cacheName=`${prefix}${release.version}:${release.fingerprint}`
const shell=new Map(Object.entries(release.files).map(([name,hash])=>[new URL(name,scope).href,hash]))
let preparation=null

async function prepareShell() {
  // Validate every response before modifying the cache. A partial release can never activate.
  const validated=await Promise.all([...shell].map(async ([url,expected])=>{
    const response=await fetch(url,{cache:'no-store',mode:'same-origin',redirect:'error'})
    if (!response.ok) throw Error(`App asset unavailable: ${new URL(url).pathname}`)
    const bytes=await response.clone().arrayBuffer()
    const digest=await crypto.subtle.digest('SHA-256',bytes)
    const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('')
    if(hash!==expected)throw Error(`App asset differs from release: ${new URL(url).pathname}`)
    return [url,response]
  }))
  const cache=await caches.open(cacheName)
  try {
    for(const [url,response] of validated)await cache.put(url,response)
    await cache.put(marker,new Response(release.fingerprint))
  } catch(error) {
    await caches.delete(cacheName)
    throw error
  }
  return cache
}

function stage() {
  if (!preparation) preparation=prepareShell().finally(()=>{preparation=null})
  return preparation
}

self.addEventListener('install',event=>event.waitUntil(stage()))

self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    const obsolete=(await caches.keys()).filter(name=>name!==cacheName&&name.startsWith(prefix))
    if(scope.pathname==='/')obsolete.push('jiliu-shell-0.1.0')
    await Promise.all(obsolete.map(name=>caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET')return
  const url=new URL(event.request.url)
  url.hash=''
  url.search=''
  const rootNavigation=event.request.mode==='navigate'&&(url.href===scope.href||url.href===index)
  const key=rootNavigation?index:url.href
  if(!shell.has(key))return
  event.respondWith((async()=>{
    const cache=await caches.open(cacheName)
    const cached=await cache.match(key)
    if(cached)return cached
    return (await stage()).match(key)
  })())
})

async function shellIsReady() {
  const cache=await caches.open(cacheName)
  const checked=await cache.match(marker)
  if(!checked||await checked.text()!==release.fingerprint)return false
  const present=await Promise.all([...shell.keys()].map(url=>cache.match(url)))
  return present.every(Boolean)
}

function isAppPage(client) {
  const url=new URL(client.url)
  return url.origin===scope.origin && (url.pathname===scope.pathname||url.pathname===new URL(index).pathname)
}

self.addEventListener('message',event=>{
  const type=event.data?.type, reply=event.ports[0]
  if(!reply||!['JILIU_OFFLINE_STATUS','JILIU_ACTIVATE_IDLE_UPDATE'].includes(type))return
  event.waitUntil((async()=>{
    const ready=await shellIsReady()
    if(type==='JILIU_OFFLINE_STATUS') {
      reply.postMessage({ready,version:release.version})
      return
    }
    if(!ready) {reply.postMessage({outcome:'not-ready'});return}
    const windows=(await self.clients.matchAll({type:'window',includeUncontrolled:true})).filter(isAppPage)
    if(windows.length!==1||windows[0].id!==event.source?.id) {
      reply.postMessage({outcome:'multiple'});return
    }
    await self.skipWaiting()
    reply.postMessage({outcome:'accepted'})
  })())
})
