import assert from 'node:assert/strict'
import test from 'node:test'
import { empty, goalProgress, performance, snapshot, totals, VERSION } from '../app/model.mjs'
import { cashFlowSummary } from '../app/ledger.mjs'
import { decode, encode, migrate, validate } from '../app/store.mjs'
import {
  applyMarketQuotes, formatUnits, parseUnits, portfolioCashLimit, positionProfit, putPosition,
  recalculatePortfolio, recordPositionTrade, setManualQuote, setPortfolioCash, unitValue
} from '../app/portfolio.mjs'

const stamp = '2026-12-07T07:00:00.000Z'
const stock = {code:'609991',market:'sh',kind:'stock',currency:'CNY'}
const fund = {code:'999991',market:'fund',kind:'qdii',currency:'CNY'}
const q = (text,kind='manual',date='2026-12-07',at=null) =>
  ({price:parseUnits(text),kind,date,at,source:'虚构验收来源'})
const account = (balance,name='虚构投资户') =>
  ({id:'invest',kind:'invest',name,balance,apr:null,minimum:null,balanceAt:stamp})

function fixture(balance=0) {
  const state=empty()
  state.accounts.push(account(balance))
  snapshot(state,[],{},stamp)
  return state
}

function position(state, overrides={}) {
  return putPosition(state,{id:'stock',accountId:'invest',name:'虚构公募证券',category:'权益',
    security:stock,quantity:parseUnits('10'),cost:80000,quote:q('100'),...overrides},stamp)
}

function mutation(state, apply, reasons={}, at=stamp) {
  const before=structuredClone(state.accounts)
  const result=apply()
  snapshot(state,before,reasons,at)
  return result
}

function track(state, cash=100000) {
  mutation(state,()=>setPortfolioCash(state,'invest',cash,stamp))
}

test('固定精度计算保留六位份额和净值，加总时按分取整',()=>{
  assert.equal(parseUnits('12.123456'),12123456)
  assert.equal(formatUnits(12123456),'12.123456')
  assert.equal(formatUnits(10000000),'10')
  assert.equal(unitValue(parseUnits('3.333333'),parseUnits('1.567891')),523)
  assert.equal(unitValue(parseUnits('0.005'),parseUnits('1')),1)
  assert.equal(unitValue(parseUnits('1000000.125'),parseUnits('1.234567')),123456715)
  assert.throws(()=>parseUnits('1e-6'))
  assert.throws(()=>parseUnits('2.1234567'))
  assert.throws(()=>parseUnits('9900000000'))
  assert.throws(()=>unitValue(parseUnits('10000000'),parseUnits('10000000')))
})

test('V3 原样保留账户和历史，手工市值账本必须明确切换后才计入持仓',()=>{
  const state=fixture(150000)
  state.holdings.push({id:'old',accountId:'invest',name:'虚构手工持仓',category:'其他',value:50000,at:stamp})
  const legacy={...state,version:3}
  const revived=migrate(legacy)
  assert.equal(revived.version,VERSION)
  assert.deepEqual({...revived,version:3},legacy)
  position(revived,{quantity:parseUnits('1'),cost:10000})
  assert.equal(revived.accounts[0].balance,150000)
  assert.equal(portfolioCashLimit(revived.accounts[0]),150000)
  track(revived,90000)
  assert.equal(revived.accounts[0].balance,150000)
  assert.equal(portfolioCashLimit(revived.accounts[0]),90000)
  assert.deepEqual(decode(encode(revived,stamp)),revived)
  const invalid=structuredClone(revived)
  invalid.accounts[0].portfolioCash++
  assert.throws(()=>validate(invalid),/余额/)
})

test('首次报价依然缺失时保留待估值并阻止切换后把缺失当成零',()=>{
  const state=fixture(12345)
  const holding=position(state,{quote:null})
  assert.equal(holding.value,null)
  assert.equal(state.accounts[0].balance,12345)
  assert.throws(()=>track(state,0),/待估值/)
  assert.equal(state.accounts[0].portfolioCash,undefined)
  setManualQuote(state,'stock',q('12.345'),stamp)
  track(state,0)
  assert.equal(state.accounts[0].balance,12345)
  assert.throws(()=>position(state,{id:'second'}),/已有/)
  assert.throws(()=>position(state,{id:'missing',security:fund,quote:null}),/待估值/)
  assert.doesNotThrow(()=>validate(state))
})

test('市值刷新只接受匹配的有效价格或净值，旧价、失败和重复刷新不制造历史或收入',()=>{
  const state=fixture(150000)
  position(state)
  track(state,50000)
  const market={invest:{type:'market'}}
  const apply = (security,quote) => mutation(state,()=>applyMarketQuotes(state,[{security,quote}],stamp),market)
  assert.deepEqual(apply(stock,q('100','price')),{accepted:1,changed:[]})
  assert.deepEqual(apply(stock,q('100','price')),{accepted:0,changed:[]})
  assert.equal(state.snapshots.length,1)
  assert.deepEqual(apply(stock,q('110','price','2026-12-07','2026-12-07T06:59:00.000Z')),{accepted:1,changed:['invest']})
  assert.equal(state.snapshots.length,2)
  assert.equal(totals(state.accounts).net,160000)
  assert.equal(goalProgress({kind:'net',target:200000,tasks:[]},state).current,160000)
  assert.equal(performance(state.snapshots).gain,10000)
  assert.equal(cashFlowSummary(state.snapshots).income,0)
  for (const rejected of [
    q('90','price','2026-12-06'),
    q('90','price','2026-12-07','2026-12-07T06:58:00.000Z'),
    q('90','price','2026-12-07','2026-12-07T07:01:00.000Z'),
    q('90','nav'),q('90','estimate'),{...q('90','price'),price:0},null
  ]) assert.equal(apply(stock,rejected).accepted,0)
  assert.equal(apply({...stock,currency:'USD'},q('90','price')).accepted,0)
  assert.equal(state.accounts[0].balance,160000)
  assert.equal(state.snapshots.length,2)
  assert.doesNotThrow(()=>validate(state))
})

test('买入定投、卖出成本、分红和份额变动保留同一本地现金账',()=>{
  const state=fixture(200000)
  position(state)
  track(state)
  const asOf='2026-12-09T07:00:00.000Z'
  const trade=(id,kind,units,amount,date='2026-12-08')=>
    mutation(state,()=>recordPositionTrade(state,{id,holdingId:'stock',kind,date,
      quantity:units===null?null:parseUnits(units),amount,note:''},asOf),{invest:{type:'market'}},asOf)
  trade('buy-one','buy','1',10000)
  trade('buy-sip','sip','1',10000)
  assert.equal(state.accounts[0].balance,200000)
  assert.equal(state.accounts[0].portfolioCash,80000)
  assert.equal(state.snapshots.length,1)
  const sale=trade('sale','sell','3',33000)
  assert.deepEqual(sale.trade,{holdingId:'stock',quantity:3000000,basisChange:-25000,realized:8000})
  assert.equal(state.holdings[0].position.cost,75000)
  trade('payout','dividend',null,5000)
  assert.equal(state.accounts[0].portfolioCash,118000)
  assert.equal(state.accounts[0].balance,208000)
  assert.equal(cashFlowSummary(state.snapshots).income,0)
  trade('fold','split','18',null)
  assert.equal(state.holdings[0].value,90000)
  assert.equal(state.holdings[0].position.cost,75000)
  assert.equal(state.holdings[0].position.quote.kind,'adjusted')
  assert.equal(state.snapshots.length,3)
  const apply = quote => mutation(state,()=>applyMarketQuotes(state,[{security:stock,quote}],asOf),{invest:{type:'market'}},asOf)
  assert.equal(apply(q('100','price','2026-12-08')).accepted,0)
  assert.equal(apply(q('51','price','2026-12-09')).accepted,1)
  assert.equal(state.accounts[0].balance,209800)
  assert.equal(positionProfit(state.holdings[0]),29800)
  assert.equal(performance(state.snapshots).gain,9800)
  assert.deepEqual(decode(encode(state,asOf)),state)
  const prior=structuredClone(state)
  assert.throws(()=>trade('oversell','sell','20',102000),/超过/)
  assert.throws(()=>trade('unfunded','buy','99',500000),/现金不足/)
  assert.throws(()=>trade('duplicate-date','sell','1',2000,'2026-12-07'),/顺序/)
  assert.deepEqual(state,prior)
})

test('场外 QDII 净值仅用于对应人民币份额，清仓成本归零',()=>{
  const state=fixture(10025)
  position(state,{security:fund,quantity:parseUnits('100.25'),cost:8000,quote:q('1')})
  track(state,0)
  assert.equal(applyMarketQuotes(state,[{security:fund,quote:q('2','price')}],stamp).accepted,0)
  assert.equal(applyMarketQuotes(state,[{security:fund,quote:q('1.5','nav')}],stamp).accepted,1)
  assert.equal(state.holdings[0].value,15038)
  assert.equal(state.accounts[0].balance,15038)
  const date='2026-12-07'
  const sale=recordPositionTrade(state,{id:'closed',holdingId:'stock',kind:'sell',date,quantity:parseUnits('100.25'),amount:14990,note:''},stamp)
  assert.equal(sale.trade.realized,6990)
  assert.equal(state.holdings[0].position.cost,0)
  assert.equal(state.holdings[0].value,0)
  assert.equal(state.accounts[0].portfolioCash,14990)
  assert.equal(recalculatePortfolio(state,'invest',stamp),14990)
})
