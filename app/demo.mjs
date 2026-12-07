import {empty,snapshot,awardGoals} from './model.mjs'

export function demo() {
  const state=empty()
  const relative=days=>new Date(Date.now()-days*86400000).toISOString()
  const starting=[['daily','日常银行卡',5200],['emergency','应急储备',8000],['short','短期开支储蓄',4200],['invest','证券账户',21500],['invest','指数基金账户',10700],['debt','示例分期',2400]]
  state.accounts=starting.map(([kind,name,balance],i)=>({id:`demo-${i}`,kind,name,balance:balance*100,apr:kind==='debt'?4.5:null,minimum:kind==='debt'?30000:null,balanceAt:relative(56)}))
  snapshot(state,[],{},relative(56))
  const updates=[[6600,8200,4200,22700,11200,2100],[6700,9300,4100,21700,11000,1800],[8100,10300,4200,23700,12200,1500],[8400,11200,4500,24200,11600,1200],[9800,12800,4800,26400,12100,900]]
  updates.forEach((values,index)=>{
    const before=structuredClone(state.accounts), at=relative((4-index)*11)
    values.forEach((value,i)=>{state.accounts[i].balance=value*100;state.accounts[i].balanceAt=at})
    snapshot(state,before,{'demo-3':index===2?{type:'flow',flow:160000}:{type:'market'},'demo-4':{type:'market'}},at)
  })
  state.goals=[
    {id:'demo-goal-1',name:'净资产达到 10 万元',kind:'net',term:'medium',target:10000000,current:0,monthly:240000,due:null,priority:true,accountId:null,tasks:[],achievement:null},
    {id:'demo-goal-2',name:'建立应急储备',kind:'emergency',term:'short',target:1200000,current:0,monthly:80000,due:null,priority:false,accountId:null,tasks:[],achievement:null},
    {id:'demo-goal-3',name:'建立个人投资计划',kind:'tasks',term:'medium',target:1,current:0,monthly:null,due:null,priority:false,accountId:null,tasks:[{id:'demo-task',name:'梳理持仓类别',done:true},{id:'demo-task-2',name:'写下定期复盘规则',done:false}],achievement:null}
  ]
  state.holdings=[{id:'demo-hold-1',accountId:'demo-3',name:'示例红利资产',category:'红利权益',value:1450000,at:relative(0)},{id:'demo-hold-2',accountId:'demo-3',name:'示例公用事业资产',category:'境内权益',value:890000,at:relative(0)},{id:'demo-hold-3',accountId:'demo-4',name:'示例宽基基金',category:'海外权益',value:1120000,at:relative(0)}]
  state.settings={...state.settings,monthly:340000,due:510000,risk:'cautious',targetInvest:38,strategy:'保留生活和应急缓冲，分批记录长期持仓。'}
  awardGoals(state,relative(0))
  return state
}
