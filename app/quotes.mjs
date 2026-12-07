import { fetchPublicMarketQuote, marketCnyStockCode, searchPublicMarket } from './market.mjs'
import { fetchPublicFundNav, searchPublicFunds } from './nav.mjs'
import { formatUnits, portfolioKinds, securityKey, validSecurity } from './portfolio.mjs'

export const securityKinds=portfolioKinds
export const securityMarkets={sh:'上海',sz:'深圳',bj:'北京',fund:'场外'}
export const securityId=security=>securityKey(security)+":"+security.kind

export function derivedSecurity(code,kind,market) {
  const value={code:String(code??'').normalize('NFKC').trim(),kind,market:['fund','qdii'].includes(kind)?'fund':market,currency:'CNY'}
  const listed=marketCnyStockCode(value.code)
  if(listed?.kind==='etf'&&(value.market!==listed.market||kind!=='etf'))return null
  return validSecurity(value)?value:null
}

export async function lookupSecurities(query, {onProgress}={}) {
  if(globalThis.navigator?.onLine===false)return {items:[],note:'离线时可按代码添加，并手工录入价格。'}
  const key=String(query??'').normalize('NFKC').trim()
  if(key.length<2)return {items:[],note:'请输入完整代码或至少两个字。'}
  const providers=/^(?:[A-Za-z]{2}\d{6}|\d{6}\.[A-Za-z]{2})$/.test(key)?[searchPublicMarket]:[searchPublicMarket,searchPublicFunds]
  const items=new Map()
  let failed=0
  await Promise.all(providers.map(async search=>{
    try {
      for(const item of await search(key)){
        if(validSecurity(item?.security)&&typeof item.name==='string'&&item.name.trim())items.set(securityId(item.security),item)
      }
    } catch {failed++}
    if(items.size)onProgress?.({items:[...items.values()].slice(0,16),note:'其他公开目录可能仍在加载。'})
  }))
  return {items:[...items.values()].slice(0,16),note:failed?'部分目录未返回，可按六位代码添加。':''}
}

export function loadSecurityQuote(security) {
  if(!validSecurity(security))return Promise.resolve(null)
  return security.market==='fund'?fetchPublicFundNav(security):fetchPublicMarketQuote(security)
}

const chinaDay=(date=new Date())=>new Date(date.getTime()+8*60*60*1000).toISOString().slice(0,10)
export function quoteIsOld(quote, security, now=new Date()) {
  if(!quote||!['price','nav'].includes(quote.kind))return false
  const age=(Date.parse(chinaDay(now))-Date.parse(quote.date))/86400000
  return age>(security.kind==='qdii'?8:5)
}

export function quoteDescription(quote) {
  if(!quote)return '待补价格，暂无有效行情'
  const type={price:'最近未复权收盘价',nav:'披露单位净值',manual:'手工估值',adjusted:'保留估算值'}[quote.kind]
  const amount=quote.price==null?'':' ¥'+formatUnits(quote.price)
  const timing=quote.at?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(quote.at))+' 北京时间':''
  return [type+amount,quote.date,timing,quote.source].filter(Boolean).join(' · ')
}
