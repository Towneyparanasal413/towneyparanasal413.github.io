import test from 'node:test'
import assert from 'node:assert/strict'
import {fetchPublicMarketQuote,marketCnyStockCode,searchPublicMarket,supportsPublicMarketQuote} from '../app/market.mjs'

const now='2026-12-08T08:20:00Z'
const stock=marketCnyStockCode('600519.SH')
const etf=marketCnyStockCode('159919.SZ')
const marketHistory='stock_cn_a_history'
const listed=(symbol,trade_date,close,name='测试证券')=>
  ({symbol,trade_date,close,name,source:'quantsource_eastmoney.com'})
function payload(data, {endpoint=marketHistory,meta={}}={}) {
  return {data,meta:{interface:endpoint,api_version:'2',row_count:data.length,
    data_status:data.length?'complete':'empty',timezone:'Asia/Shanghai',units:{close:'CNY'},...meta}}
}
const response=value=>new Response(JSON.stringify(value),{status:200})

test('识别带前后缀和前导零的 A 股及 ETF，拒绝市场冲突或指数混入估值',()=>{
  assert.deepEqual(marketCnyStockCode(' ＳＺ０００００１ '),{market:'sz',code:'000001',kind:'stock',currency:'CNY'})
  assert.deepEqual(marketCnyStockCode('510300'),{market:'sh',code:'510300',kind:'etf',currency:'CNY'})
  assert.deepEqual(marketCnyStockCode('920002'),{market:'bj',code:'920002',kind:'stock',currency:'CNY'})
  assert.equal(marketCnyStockCode('000001.SH'),null)
  assert.equal(marketCnyStockCode('600519.SZ'),null)
  assert.equal(marketCnyStockCode('399001.SZ'),null)
  assert.equal(marketCnyStockCode('600519.SH&cost=100'),null)
  assert.equal(supportsPublicMarketQuote({...stock,kind:'etf'}),false)
  assert.equal(supportsPublicMarketQuote({market:'sh',code:'bad',currency:'CNY'}),false)
})

test('场内 ETF 使用实际交易日未复权市价，网络仅发送公开代码和有界查询日期', async()=>{
  const supplied={...etf,quantity:1234,cost:5678,accountId:'private',notes:'private'}
  const result=await fetchPublicMarketQuote(supplied,{
    now,
    fetcher:async(url,options)=>{
      assert.equal(url.origin,'https://quantsource.cc')
      assert.equal(url.pathname,'/api/public/stock_cn_a_history')
      assert.deepEqual(Object.fromEntries(url.searchParams),{symbol:'159919.SZ',frequency:'1d',
        start_date:'2026-11-28',end_date:'2026-12-08',adjustment:'none',timeout:'8'})
      assert.equal(options.method,'GET')
      assert.equal(options.body,undefined)
      assert.equal(options.credentials,'omit')
      assert.equal(options.referrerPolicy,'no-referrer')
      assert.equal(options.redirect,'error')
      assert.deepEqual(options.headers,{Accept:'application/json'})
      return response(payload([
        listed('159919.SZ','2026-12-04',4.26),listed('159919.SZ','2026-12-07',4.243),
        listed('159919.SZ','2026-12-08',null),listed('159919.SZ','2026-12-03',4.313)
      ]))
    }
  })
  assert.deepEqual(result,{security:etf,name:'测试证券',quote:{kind:'price',price:4_243_000,
    date:'2026-12-07',at:null,source:'QuantSource（东方财富）'}})
})

test('缺失值、离线、限流和不支持标的保持可区分，不传出账户字段',async()=>{
  assert.equal(await fetchPublicMarketQuote(stock,{now,fetcher:async()=>response(payload([]))}),null)
  assert.equal(await fetchPublicMarketQuote(stock,{now,fetcher:async()=>response(payload([
    listed('600519.SH','2026-12-07',0)
  ]))}),null)
  assert.equal(await fetchPublicMarketQuote({market:'fund',code:'000001',kind:'fund',currency:'CNY'},
    {now,fetcher:()=>assert.fail('场外基金必须由净值适配器处理')}),null)
  await assert.rejects(fetchPublicMarketQuote(stock,{now,fetcher:async()=>new Response('',{status:429})}),/限流/)
  await assert.rejects(fetchPublicMarketQuote(stock,{now,fetcher:async()=>{throw Error('私有模拟字段')}}),
    error=>error.message==='行情连接失败或返回格式无效。')
})

test('收盘后缓冲期结束前，不请求或使用当天尚未结束的日线',async()=>{
  await fetchPublicMarketQuote(stock,{
    now:'2026-12-08T07:10:00Z',
    fetcher:async(url)=>{
      assert.equal(url.searchParams.get('end_date'),'2026-12-07')
      return response(payload([]))
    }
  })
})

test('行情拒绝错标的、非 CNY、未来日期、说明文档样本与冲突行',async()=>{
  const latest=listed('600519.SH','2026-12-07',12.34)
  const fixtures=[
    payload([{...latest,symbol:'600518.SH'}]),payload([{...latest,trade_date:'2026-12-09'}]),
    payload([{...latest,trade_date:'2026-02-30'}]),payload([latest],{meta:{units:{close:'USD'}}}),
    payload([latest],{meta:{sample_source:'historical example'}}),
    payload([latest,{...latest,close:12.35}])
  ]
  for(const fixture of fixtures) {
    await assert.rejects(fetchPublicMarketQuote(stock,{now,fetcher:async()=>response(fixture)}))
  }
})

test('名称在固定沪深目录上本地匹配，搜索词不会进入请求',async()=>{
  const seen=[]
  const result=await searchPublicMarket('测试公司',{
    fetcher:async(url,options)=>{
      assert.equal(url.origin,'https://quantsource.cc')
      assert.equal(options.credentials,'omit')
      assert.ok(!decodeURIComponent(url.href).includes('测试公司'))
      seen.push(url.pathname+url.search)
      const endpoint=url.pathname.split('/').at(-1)
      if(url.searchParams.get('board')==='star_market')return new Response('',{status:503})
      const data=endpoint.endsWith('_sz_name_code')?
        [{a_share_code:'000001',a_share_abbreviation:'测试公司'}]:
        [{symbol:'600519.SH',name:'测试公司乙',company_name:'测试公司乙全称'}]
      return response(payload(data,{endpoint}))
    }
  })
  assert.deepEqual(seen.sort(),[
    '/api/public/stock_cn_info_sh_name_code?board=main_board_a_shares',
    '/api/public/stock_cn_info_sh_name_code?board=star_market',
    '/api/public/stock_cn_info_sz_name_code?share_class=a_shares'
  ])
  assert.deepEqual(result.map(item=>item.name),['测试公司','测试公司乙'])
  assert.deepEqual(result.map(item=>item.security.code),['000001','600519'])
})

test('精确股票或 ETF 代码用真实报价接口解析名字，保留可选初始估值',async()=>{
  const result=await searchPublicMarket('600519',{
    now,
    fetcher:async(url)=>response(payload([listed(url.searchParams.get('symbol'),'2026-12-07',12.3,'测试发行人')]))
  })
  assert.equal(result[0].name,'测试发行人')
  assert.deepEqual(result[0].security,stock)
  assert.equal(result[0].quote.price,12_300_000)
})

test('少量可核对的场内 ETF 名称离线可搜，身份结果不带估值',async()=>{
  const offline={fetcher:()=>assert.fail('ETF 本地名称搜索不能发请求')}
  const found=await searchPublicMarket('沪深300ETF',offline)
  assert.deepEqual(found.map(item=>item.security.code),['159919','510300'])
  assert.ok(found.every(item=>item.security.kind==='etf'&&!Object.hasOwn(item,'quote')))
  assert.equal((await searchPublicMarket('纳斯达克 100',offline))[0].security.code,'513100')
  assert.equal((await searchPublicMarket('510880.SH',offline))[0].name,'红利ETF华泰柏瑞')
})
