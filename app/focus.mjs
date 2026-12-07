import { goalProgress, today, money } from './model.mjs'

export function goalTimeline(goal, progress) {
  if (progress.remaining===0) return '当前已达标'
  if (!progress.eta) return goal.due?`期望 ${goal.due}`:goal.kind==='tasks'?'按清单推进':'可填写每月预计推进额'
  const month=progress.eta.slice(0,7).replace('-',' 年 ').replace(/ 0(?=\d$)/,' ')
  return `预计 ${month} 月 · 按每月推进额`
}

export function nextGoalStep(goal, progress) {
  if (progress.remaining===0) return {label:'查看成就',action:'goals',text:'已达到设定门槛。'}
  if (goal.kind==='tasks') {
    return {label:'打开任务清单',action:'open-goal',text:goal.tasks.find(task=>!task.done)?.name??'查看剩余任务'}
  }
  if (goal.kind==='manual') return {label:'更新进度',action:'goal',text:`还差 ${money(progress.remaining)}。完成一笔后更新进度。`}
  if (goal.kind==='account') return {label:'更新余额',action:'balance-one',id:goal.accountId,text:'核对目标所绑定的账户余额。'}
  if (goal.kind==='emergency') return {label:'分配下一笔收入',action:'income',text:'有新收入时，先核对应急储备和近期用款。'}
  if (goal.kind==='debt') return {label:'更新余额',action:'balances',text:'核对待偿本金和下一笔到期还款。'}
  return {label:'更新余额',action:'balances',text:goal.monthly?'更新账户余额，查看目标推进情况。':'更新账户余额后，可填写每月推进额来估算日期。'}
}

export function upcomingGoals(state, now = new Date()) {
  const nowDay=Date.parse(today(now))
  return state.goals.map(goal=>{
    const progress=goalProgress(goal,state,now)
    const days=goal.due?(Date.parse(goal.due)-nowDay)/86400000:Infinity
    const near=goal.kind==='tasks'?progress.remaining===1:Boolean(goal.monthly && progress.remaining<=goal.monthly)
    const rank=(near?4:0)+(days>=0&&days<=30?2:0)+(goal.priority?1:0)
    return {goal,progress,days,near,rank}
  }).filter(x=>x.progress.remaining>0).sort((a,b)=>
    Number(Boolean(a.goal.achievement))-Number(Boolean(b.goal.achievement)) ||
    b.rank-a.rank || b.progress.percent-a.progress.percent ||
    a.days-b.days || a.goal.name.localeCompare(b.goal.name,'zh-CN'))
}

export function netChange(state, days, now = new Date()) {
  const history=state.snapshots
  const last=history.at(-1)
  if (!last || history.length<2) return null
  const threshold=new Date(now.getFullYear(),now.getMonth(),now.getDate()-days).getTime()
  // A period change is measured from the last observation at or before its start.
  const baseline=history.slice(0,-1).findLast(point=>Date.parse(point.at)<=threshold)
  if (!baseline || Date.parse(last.at)<=threshold) return null
  return { delta:last.totals.net-baseline.totals.net, from:baseline.at }
}
