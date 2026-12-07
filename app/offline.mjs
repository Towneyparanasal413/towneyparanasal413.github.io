const idleLabel='新版已准备好，当前操作结束后会自动更新。'
const multipleLabel='新版已准备好。只保留一个积流页面时会自动更新。'
const checkingLabel='正在检查更新…'
const stagingLabel='正在下载并验证新版…'
const failedLabel='本次更新未完成，已缓存版本可继续使用。'
let status={ready:false,secure:false,waiting:false,version:'',label:'正在准备离线缓存',updateLabel:''}
let service, registration, listener, acquireReload, watching, checkTask, activation
let idleTimer, readToken=0, lastCheck=0, blockedByWindows=false

function publish(values) {
  status={...status,...values}
  listener?.({...status})
}

function ask(worker,type,timeout=2500) {
  return new Promise(resolve=>{
    const channel=new MessageChannel()
    const finish=value=>{
      clearTimeout(timer)
      channel.port1.close()
      resolve(value)
    }
    const timer=setTimeout(()=>finish(null),timeout)
    channel.port1.onmessage=event=>finish(event.data)
    try {worker.postMessage({type},[channel.port2])}
    catch {finish(null)}
  })
}

const waitingMessage=()=>blockedByWindows?multipleLabel:idleLabel

async function refresh() {
  if(!registration)return
  const token=++readToken, waiting=Boolean(registration.waiting), active=service.controller
  if(!waiting) blockedByWindows=false
  const updateLabel=waiting?waitingMessage():registration.installing?stagingLabel:''
  publish({waiting,updateLabel})
  if(waiting) reconsiderUpdate()
  if(!active)return
  const info=await ask(active,'JILIU_OFFLINE_STATUS')
  if(token!==readToken)return
  const ready=info?.ready===true
  publish({ready,version:info?.version??'',label:ready?'已准备离线使用':'离线缓存尚未完整，请联网后重开'})
}

function watch(sw) {
  if(!sw||watching===sw)return
  watching=sw
  sw.addEventListener('statechange',()=>{
    void refresh()
    if(sw.state==='redundant'&&!registration.installing&&watching===sw){
      if(!service.controller)publish({label:'离线缓存未准备好，请联网后重开'})
      publish({updateLabel:failedLabel})
    }
  })
}

const visible=()=>document.visibilityState==='visible'

function controllerChanged() {
  if(activation&&service.controller&&service.controller!==activation.previous) {
    if(activation.reloading)return
    activation.reloading=true
    publish({updateLabel:'正在启用新版…'})
    location.reload()
    return
  }
  void refresh()
}

async function applyWhenIdle() {
  const waiting=registration?.waiting, previous=service?.controller
  if(!waiting||!previous||activation||!visible())return
  const unlock=acquireReload?.()
  if(!unlock)return
  const attempt={previous,unlock}
  activation=attempt
  const complete=()=>{
    if(activation!==attempt)return
    activation=null
    unlock()
    void refresh()
  }
  const reply=await ask(waiting,'JILIU_ACTIVATE_IDLE_UPDATE',4500)
  if(activation!==attempt)return
  if(reply?.outcome==='accepted') {
    if(service.controller!==previous){controllerChanged();return}
    // If navigation has not happened, unlock the page and retry on the next event.
    setTimeout(complete,10000)
    return
  }
  activation=null
  unlock()
  blockedByWindows=reply?.outcome==='multiple'
  if(registration.waiting) {
    publish({updateLabel:waitingMessage()})
    if(blockedByWindows)reconsiderUpdate(6000)
  }
}

export function reconsiderUpdate(delay=0) {
  if(!registration?.waiting||activation||!visible())return
  clearTimeout(idleTimer)
  idleTimer=setTimeout(()=>{void applyWhenIdle()},delay)
}

function foregroundCheck(force=false) {
  reconsiderUpdate()
  if(!registration||!visible()||navigator.onLine===false)return
  if(force||performance.now()-lastCheck>15000)void findUpdate(false)
}

export async function startOffline(onChange,lockForReload) {
  listener=onChange
  acquireReload=lockForReload
  if(!globalThis.isSecureContext||!('serviceWorker' in navigator)){
    publish({label:'请通过可信 HTTPS 或 Windows 本机入口启用离线'})
    return
  }
  service=navigator.serviceWorker
  publish({secure:true})
  try {
    service.addEventListener('controllerchange',controllerChanged)
    try {registration=await service.register('./sw.js',{updateViaCache:'none'})}
    catch(error) {
      registration=await service.getRegistration('./')
      if(!registration)throw error
    }
    registration.addEventListener('updatefound',()=>{
      watch(registration.installing)
      void refresh()
    })
    document.addEventListener('visibilitychange',()=>foregroundCheck())
    window.addEventListener('focus',()=>foregroundCheck())
    window.addEventListener('pageshow',()=>foregroundCheck())
    window.addEventListener('online',()=>foregroundCheck(true))
    watch(registration.installing)
    await refresh()
    foregroundCheck(true)
  } catch {
    publish({label:'离线缓存未准备好，请联网后重开'})
  }
}

function waitForInstall(sw) {
  return new Promise(resolve=>{
    const change=()=>{
      if(['installed','activated','redundant'].includes(sw.state))finish(sw.state)
    }
    const finish=value=>{
      clearTimeout(timer)
      sw.removeEventListener('statechange',change)
      resolve(value)
    }
    const timer=setTimeout(()=>finish('pending'),10000)
    sw.addEventListener('statechange',change)
    change()
  })
}

export const checkForUpdate=()=>findUpdate(true)

async function findUpdate(announce) {
  if(!registration)return '请通过应用入口打开积流后检查更新。'
  if(navigator.onLine===false)return '联网后会自动检查更新。'
  if(registration.waiting){reconsiderUpdate();return waitingMessage()}
  if(checkTask)return checkTask
  lastCheck=performance.now()
  if(announce)publish({updateLabel:checkingLabel})
  checkTask=(async()=>{
    let message
    try {
      await registration.update()
      const installing=registration.installing
      const state=installing?await waitForInstall(installing):null
      message=registration.waiting?waitingMessage():
        state==='redundant'?failedLabel:
        state==='pending'?stagingLabel:'当前没有待安装的更新。'
    } catch {
      message='当前连不上更新入口，已缓存版本可继续使用。'
    }
    await refresh()
    if(announce)publish({updateLabel:message})
    return message
  })()
  try {return await checkTask} finally {checkTask=null}
}
