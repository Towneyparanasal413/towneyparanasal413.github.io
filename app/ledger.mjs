export const flowKinds = {
  income: '已确认收入', expense: '已确认支出', transfer: '账户间转账', principal: '投资账户净本金流动'
}

export function attributeFlow(change, attribution) {
  const { flowKind:oldKind, transferId:oldTransfer, ...base } = change
  const { type='unknown', flow:amount=null, flowKind=null, transferId=null } = attribution??{}
  const flow = type==='flow' ? amount : type==='market' ? 0 : null
  return {
    ...base, type, flow, gain:change.kind==='invest' && flow!=null ? change.delta-flow : null,
    ...(type==='flow' && flowKind ? {flowKind} : {}),
    ...(type==='flow' && flowKind==='transfer' && transferId ? {transferId} : {})
  }
}

export function cashFlowSummary(snapshots) {
  const summary={income:0,expense:0,principalIn:0,principalOut:0,transferAmount:0,transferCount:0,unclassifiedNet:0,unclassifiedCount:0,legacyCount:0}
  const unknown=(amount)=>{
    summary.unclassifiedNet+=amount
    summary.unclassifiedCount++
  }
  for (const snapshot of snapshots) {
    const transfers=new Set()
    for (const change of snapshot.changes) {
      if (change.type==='opening') continue
      switch (change.flowKind) {
      case 'income':
        summary.income+=change.flow
        if (change.delta!==change.flow) unknown(change.delta-change.flow)
        break
      case 'expense':
        summary.expense-=change.flow
        if (change.delta!==change.flow) unknown(change.delta-change.flow)
        break
      case 'principal':
        if (change.flow>0) summary.principalIn+=change.flow
        else summary.principalOut-=change.flow
        break
      case 'transfer':
        if (!transfers.has(change.transferId)) {
          transfers.add(change.transferId)
          summary.transferAmount+=Math.abs(change.flow)
          summary.transferCount++
        }
        break
      default:
        if (change.type==='flow') summary.legacyCount++
        if (change.type==='unknown') unknown(change.kind==='debt' ? -change.delta : change.delta)
      }
    }
  }
  return summary
}
