import test from 'node:test'
import assert from 'node:assert/strict'
import { empty } from '../app/model.mjs'
import { goalTimeline, nextGoalStep, upcomingGoals, netChange } from '../app/focus.mjs'

const now=new Date(2026,11,3)
const goal=(id,extra={})=>({id,name:id,kind:'manual',term:'short',target:10000,current:0,monthly:null,due:null,priority:false,accountId:null,tasks:[],achievement:null,...extra})

test('近期可完成的任务优先于遥远的置顶金额目标，完成历史仍可回撤',()=>{
  const state=empty()
  state.goals=[
    goal('priority',{priority:true}), goal('urgent',{current:4000,due:'2026-12-05'}),
    goal('task',{kind:'tasks',tasks:[{done:true,name:'先前步骤'},{done:false,name:'核对清单'}]}),
    goal('returned',{current:9900,monthly:500,achievement:{at:'2026-11-01T00:00:00.000Z'}}),
    goal('done',{current:10000})
  ]
  const ranked=upcomingGoals(state,now)
  assert.deepEqual(ranked.map(x=>x.goal.id),['task','urgent','priority','returned'])
  assert.equal(nextGoalStep(ranked[0].goal,ranked[0].progress).text,'核对清单')
})

test('估算显示到月并注明推进额；只有足够的快照才给出近期变动',()=>{
  assert.match(goalTimeline(goal('next'),{remaining:1,eta:'2027-01-31'}),/2027 年 1 月.*推进额/)
  assert.equal(goalTimeline(goal('due',{due:'2026-12-10'}),{remaining:1,eta:null}),'期望 2026-12-10')
  const state=empty()
  for(const [at,net] of [['2026-11-01T00:00:00.000Z',1000],['2026-11-28T00:00:00.000Z',1511],['2026-12-02T00:00:00.000Z',2000]])state.snapshots.push({at,totals:{net}})
  assert.equal(netChange(state,7,now).delta,1000)
  assert.equal(netChange(state,90,now),null)
})
