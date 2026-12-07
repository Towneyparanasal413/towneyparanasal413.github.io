import test from 'node:test'
import assert from 'node:assert/strict'
import {VERSION,empty,cents,totals,snapshot,performance,goalProgress,awardGoals,makeBrief,exposure} from '../app/model.mjs'
import {decode,encode,validate} from '../app/store.mjs'
import {demo} from '../app/demo.mjs'

const at='2026-12-03T00:00:00.000Z'
const account=(kind,balance,id=kind,extra={})=>({kind,balance,id,name:`虚构${id}`,apr:null,minimum:null,balanceAt:at,...extra})
const base=()=>{const s=empty();s.accounts=[account('daily',450000),account('emergency',600000),account('short',200000),account('invest',1000000)];Object.assign(s.settings,{monthly:300000,due:300000,emergencyMonths:3,risk:'balanced',targetInvest:40});return s}
const goal=(kind='net',extra={})=>({id:'goal-1',name:'测试目标',kind,term:'medium',target:1000000,current:0,monthly:null,due:null,priority:false,accountId:null,tasks:[],achievement:null,...extra})

test('整数分与负债计算涵盖零、小数、净资产负数与无效输入',()=>{
  assert.equal(cents('0.29'),29);assert.equal(cents('-.19',{signed:true}),-19);assert.equal(cents('',{optional:true}),null)
  for(const input of ['-5','10.999','1e4','Infinity','10000000000']) assert.throws(()=>cents(input))
  assert.deepEqual(totals([account('daily',1),account('invest',2),account('debt',5)]),{daily:1,emergency:0,short:0,invest:2,debt:5,cash:1,assets:3,net:-2})
})

test('期初、纯市值、净转入、净转出、零变动本金与未知项分别归因',()=>{
  const state=empty();state.accounts=[account('invest',10000)]
  snapshot(state,[],{},at)
  const update=(balance,reasons)=>{const prior=structuredClone(state.accounts);state.accounts[0].balance=balance;snapshot(state,prior,reasons,at)}
  assert.equal(performance(state.snapshots).gain,null)
  update(12000,{invest:{type:'flow',flow:2000}})
  update(11000,{invest:{type:'flow',flow:-2500}})
  update(11000,{invest:{type:'flow',flow:500}})
  update(10900,{invest:{type:'market'}})
  update(11100,{})
  assert.deepEqual(performance(state.snapshots),{gain:900,flows:0,unknown:1,complete:false,observations:5})
  update(11100,{})
  assert.equal(state.snapshots.length,6)
  assert.equal(state.snapshots[0].balances[0].balance,10000)
  validate(state)
})

test('账户间转账与偿还本金不制造净资产或投资收益',()=>{
  const s=base();s.accounts.push(account('debt',20000))
  let prior=structuredClone(s.accounts), net=totals(prior).net
  s.accounts[0].balance-=20000;s.accounts[3].balance+=20000
  snapshot(s,prior,{daily:{type:'flow',flow:-20000},invest:{type:'flow',flow:20000}},at)
  assert.equal(totals(s.accounts).net,net);assert.equal(performance(s.snapshots).gain,0)
  prior=structuredClone(s.accounts)
  s.accounts[0].balance-=20000;s.accounts[4].balance-=20000
  snapshot(s,prior,{daily:{type:'flow',flow:-20000},debt:{type:'flow',flow:-20000}},at)
  assert.equal(totals(s.accounts).net,net)
})

test('达成目标后回撤、改名或再次达到时仍保留首次成就',()=>{
  const s=base();s.goals.push(goal())
  assert.deepEqual(awardGoals(s,at),['测试目标'])
  s.accounts[3].balance=0;s.accounts[1].balance=100
  s.goals[0].name='已重命名'
  assert.ok(goalProgress(s.goals[0],s).remaining>0)
  assert.equal(s.goals[0].achievement.name,'测试目标')
  s.accounts[3].balance=2000000
  assert.deepEqual(awardGoals(s,'2026-12-04T00:00:00.000Z'),[])
  assert.equal(s.goals[0].achievement.at,at)
})

test('应急、指定账户、还债、手工目标和任务进度，以及月末 ETA',()=>{
  const s=base();s.accounts.push(account('debt',300000))
  assert.equal(goalProgress(goal('emergency'),s).remaining,400000)
  assert.equal(goalProgress(goal('account',{accountId:'short'}),s).current,200000)
  assert.equal(goalProgress(goal('debt'),s).remaining,300000)
  assert.equal(goalProgress(goal('manual',{current:900000,monthly:100000}),s,new Date(2026,0,31)).eta,'2026-02-28')
  assert.equal(goalProgress(goal('manual',{monthly:1}),s).eta,null)
  assert.equal(goalProgress(goal('tasks',{tasks:[{done:true},{done:false}]}),s).percent,50)
})

test('完整数据往返、旧版迁移、未来版本和损坏数据拦截',()=>{
  const s=demo()
  assert.deepEqual(decode(encode(s,at)),s)
  const old=structuredClone(s);old.version=1;delete old.lastBackup;delete old.settings.theme;old.accounts.forEach(a=>delete a.balanceAt)
  const migrated=decode(encode(old,at));assert.equal(migrated.version,VERSION);assert.equal(migrated.settings.theme,'auto');assert.equal(migrated.accounts[0].balanceAt,null)
  assert.throws(()=>decode(encode({...s,version:999},at)),/版本/)
  assert.throws(()=>decode('{bad'),/JSON/)
  s.accounts[0].balance=-3;assert.throws(()=>decode(encode(s,at)),/账户/)
})

test('风险敞口只统计有效估值并能按持仓归并，分析材料隐藏名称',()=>{
  const s=demo(), before=exposure(s)
  assert.equal(before.covered,3460000)
  s.accounts[3].balanceAt='9999-01-01T00:00:00.000Z'
  const after=exposure(s);assert.equal(after.covered,1120000);assert.equal(after.stale.length,1)
  const brief=makeBrief(s,'下一笔工资怎么分？')
  assert.match(brief,/下一笔工资怎么分/);assert.match(brief,/净资产/);assert.match(brief,/近期用款/);assert.match(brief,/净入金/)
  assert.doesNotMatch(brief,/日常银行卡|示例红利资产|净资产达到 10 万元/)
  assert.match(makeBrief(s,'',false),/日常银行卡/)
})
