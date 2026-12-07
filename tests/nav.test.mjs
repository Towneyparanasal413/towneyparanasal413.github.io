import assert from 'node:assert/strict'
import test from 'node:test'
import {fetchPublicFundNav, NAV_ORIGIN, NAV_SOURCE, searchPublicFunds} from '../app/nav.mjs'

const fund = {market: 'fund', code: '010001', kind: 'fund', currency: 'CNY'}
const qdii = {market: 'fund', code: '010002', kind: 'qdii', currency: 'CNY'}
const now = '2026-01-05T14:00:00Z'

const navRow = (date, value) => ({net_worth_date: date, net_asset_value: value})
const response = (name, data) => Response.json({data, meta: {
  interface: name, visibility: 'public', data_status: 'complete'
}})

test('基金请求只发送所需公开代码，选取最近有效披露单位净值', async () => {
  const options = {now, fetcher: async (address, request) => {
    const url = new URL(address)
    assert.equal(url.origin, NAV_ORIGIN)
    assert.equal(url.pathname, '/api/public/fund_open_fund_info')
    assert.deepEqual(Object.fromEntries(url.searchParams), {symbol: fund.code, indicator_id: 'unit_nav', lookback_period: '1mo'})
    assert.equal(request.method, 'GET')
    assert.equal(request.credentials, 'omit')
    assert.equal(request.redirect, 'error')
    assert.equal(request.referrerPolicy, 'no-referrer')
    assert.equal(request.body, undefined)
    return response('fund_open_fund_info', [
      navRow('2026-01-02', 0.4123),
      navRow('2026-01-05', 1.234567),
      navRow('2026-01-03', 4.1),
      navRow('2026-01-06', 7.4),
      {net_worth_date: '2026-01-05', accumulated_net_asset_value: 10.33, estimated: 7.5},
    ])
  }}
  assert.deepEqual(await fetchPublicFundNav({...fund, quantity: 987654321, cost: 123000}, options), {
    security: fund, quote: {kind: 'nav', date: '2026-01-05', at: null, price: 1234567, source: NAV_SOURCE}
  })
})

test('QDII 保留净值披露日，拒绝相互冲突或缺少披露的同日数值', async () => {
  const latest = await fetchPublicFundNav(qdii, {now, fetcher: async () => response('fund_open_fund_info', [
    navRow('2026-01-03', 1.01), navRow('2026-01-04', 12.34), navRow('2026-01-04', 12.35),
    navRow('2026-01-04', 12.35), navRow('2026-01-05', 0), navRow('2026-01-05', null),
    navRow('2025-02-31', 123), navRow('2026-01-05', 1.00000001)
  ])})
  assert.equal(latest.security.kind, 'qdii')
  assert.equal(latest.quote.date, '2026-01-03')
  assert.equal(latest.quote.price, 1010000)
})

test('缺失数据返回空值，拒绝错位源、非人民币份额和错误市场', async () => {
  const fetcher = async () => response('fund_open_fund_info', [navRow('2026-01-01', null)])
  assert.equal(await fetchPublicFundNav(fund, {now, fetcher}), null)
  await assert.rejects(fetchPublicFundNav({...fund, currency: 'USD'}, {fetcher}), /人民币/)
  await assert.rejects(fetchPublicFundNav({...fund, market: 'sh', kind: 'etf'}, {fetcher}), /场外/)
  await assert.rejects(fetchPublicFundNav(fund, {now, fetcher: async () => response('stock_cn_a_history', [])}), /格式/)
  await assert.rejects(fetchPublicFundNav(fund, {now, fetcher: async () => new Response('<html>不可用</html>', {status: 500})}), /不可用/)
})

test('基金目录仅请求一次公开全集，在本地按代码或名称查找', async () => {
  let attempts = 0
  const options = {fetcher: async address => {
    attempts++
    assert.equal(address, NAV_ORIGIN + '/api/public/fund_rating_all')
    return response('fund_rating_all', [
      {symbol: '010001', name: '虚构成长混合', type:'混合型-灵活'},
      {symbol: '010002', name: '虚构全球指数(QDII)A', type: '指数型-海外股票'},
      {symbol: '010003', name: '虚构全球ETF联接(QDII)C(人民币)', type: '指数型-海外股票'},
      {symbol: '010004', name: '虚构全球ETF联接(QDII)C(美元)', type: '指数型-海外股票'},
      {symbol: '010005', name: '虚构全球ETF', type: '指数型-海外股票'},
      {symbol: '010006', name: '虚构货币A', type: '货币型'},
      {symbol: '010007', name: '虚构冲突基金甲', type: '混合型-灵活'},
      {symbol: '010007', name: '虚构冲突基金乙', type: '混合型-灵活'},
    ])
  }}
  assert.deepEqual(await searchPublicFunds('010', options), [])
  assert.equal(attempts, 0)
  assert.deepEqual(await searchPublicFunds('０１０００１', options), [{name: '虚构成长混合', security: fund, requiresCurrencyConfirmation: false}])
  const matches = await searchPublicFunds('虚构全球', options)
  assert.deepEqual(matches.map(x => [x.security.code, x.security.kind, x.requiresCurrencyConfirmation]), [['010002', 'qdii', true], ['010003', 'qdii', false]])
  assert.deepEqual(await searchPublicFunds('010006', options), [])
  assert.deepEqual(await searchPublicFunds('010007', options), [])
  assert.equal(attempts, 1)
})

