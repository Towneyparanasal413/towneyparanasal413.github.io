import { MAX, goalProgress, incomeKinds, keys, money, sum, today, totals } from './model.mjs'

export const strategies = {
  balanced: {
    name: '稳健推进',
    description: '先覆盖必要用款和应急起点，再处理高成本负债。余量按已设目标和配置安排。'
  },
  liquidity: {
    name: '现金优先',
    description: '先补足应急缓冲，再考虑额外还债。结余保留为现金，便于应对后续收入与支出变动。'
  },
  goal: {
    name: '目标优先',
    description: '必要用款、储备和高成本负债已安排时，用更多结余缩小优先目标的差距。'
  }
}

export const componentLabels = {
  salary: '常规工资',
  backpay: '工资补发',
  bonus: '奖金',
  other: '其他收入'
}

const amountInRange = (value, limit = MAX) =>
  Number.isSafeInteger(value) && value >= 0 && value <= limit
const normalizeReference = value => (value ?? '').trim().normalize('NFKC').toLowerCase()

export function duplicateReceipt(plans, input) {
  const reference = normalizeReference(input.reference)
  return plans.some(plan => {
    const known = normalizeReference(plan.reference)
    if (reference && known) return reference === known
    return plan.date === input.date && plan.amount === input.amount
  })
}

export function receipt(input) {
  if (!amountInRange(input?.amount) || input.amount === 0 || !Object.hasOwn(incomeKinds, input.kind)) {
    throw new Error('请核对收入类型和金额。')
  }

  const includedAmount = input.includedAmount ?? (input.included ? input.amount : 0)
  if (!amountInRange(includedAmount, input.amount)) {
    throw new Error('已经计入余额的金额应在零和本次收入总额之间。')
  }

  let components = null
  if (input.components != null) {
    const supplied = input.components
    if (typeof supplied !== 'object' || Array.isArray(supplied) ||
        !Object.keys(supplied).every(key => Object.hasOwn(componentLabels, key) && amountInRange(supplied[key]))) {
      throw new Error('请核对收入构成，各项金额应为非负数。')
    }
    components = Object.fromEntries(Object.keys(componentLabels).map(key => [key, supplied[key] ?? 0]))
    if (sum(Object.values(components)) !== input.amount) {
      throw new Error('工资、补发、奖金及其他收入合计须等于本次收入。')
    }
  }

  const irregular = components ? components.backpay + components.bonus : input.kind === 'bonus' ? input.amount : 0
  return { amount: input.amount, includedAmount, outside: input.amount - includedAmount, components, irregular }
}

export function validateAllocation(items, amount, unavailable = 0) {
  if (!amountInRange(amount) || amount === 0 || !amountInRange(unavailable, amount)) {
    throw new Error('收入或待确认金额无效。')
  }
  const balances = keys.map(key => items?.[key]?.amount)
  if (!balances.every(value => amountInRange(value, amount)) || sum(balances) !== amount) {
    throw new Error('各项金额合计必须等于本次收入。')
  }
  if (items.hold.amount < unavailable) {
    throw new Error('待确认现金至少保留 ' + money(unavailable) + '。')
  }
  return items
}

function preferredGoal(state, t, requiredReserve, debts) {
  const goal = state.goals.find(g => g.priority && goalProgress(g, state).remaining > 0)
  if (!goal || goal.kind === 'tasks') return null

  let gap = goalProgress(goal, state).remaining
  if (goal.kind === 'account' && !state.accounts.some(a => a.id === goal.accountId && a.kind === 'short')) return null
  if (goal.kind === 'emergency') gap = Math.max(0, goal.target - Math.max(t.emergency, requiredReserve))
  if (goal.kind === 'debt') {
    gap = Math.min(gap, sum(debts.filter(d => d.apr != null && d.apr < state.settings.highApr)
      .map(d => Math.max(0, d.balance - (d.minimum ?? 0)))))
  }
  if (goal.kind === 'net' && !goal.monthly) return { goal, gap: 0, needsMonthly: true }
  return gap > 0 ? { goal, gap, needsMonthly: false } : null
}

function makeProposal(state, input, id, at, matchingCashEntry) {
  const s = state.settings
  const t = totals(state.accounts)
  const items = Object.fromEntries(keys.map(key => [key, { amount: 0, why: '' }]))
  const existing = Object.fromEntries(keys.map(key => [key, 0]))
  const warnings = []
  const counted = Math.min(input.includedAmount, t.daily)
  const unavailable = input.includedAmount - counted
  let available = input.outside + counted
  let unassignedDaily = t.daily - counted
  const fund = (key, gap, why, useExisting = true) => {
    const prior = useExisting ? Math.min(unassignedDaily, Math.max(0, gap)) : 0
    const fresh = Math.min(available, Math.max(0, gap - prior))
    unassignedDaily -= prior
    available -= fresh
    existing[key] += prior
    items[key].amount += fresh
    if (why) items[key].why = why
    return prior + fresh
  }
  const finish = (why, shortUsed = 0) => {
    items.hold = { amount: available + unavailable, why }
    existing.hold = unassignedDaily
    validateAllocation(items, input.amount, unavailable)
    return {
      id, ...strategies[id], items, warnings, unavailable, at, existing,
      includedAmount: input.includedAmount, outside: input.outside, shortUsed
    }
  }

  if (unavailable > 0) {
    warnings.push('已计入余额的收入有 ' + money(unavailable) + ' 超出目前日常现金。该部分留在待确认。')
  }
  if (matchingCashEntry) {
    warnings.push('余额历史已有同日同额的实际收入。请先核对这笔钱已经计入日常现金的金额，以免重复计算。')
    return {...finish('本次收入先留在现金，等待入账口径核对。'),requiresReceiptReview:true}
  }
  if (input.outside > 0) {
    warnings.push('有 ' + money(input.outside) + ' 尚未计入日常现金。实际安排前请核对到账金额和日期。')
  }
  const hasDaily = state.accounts.some(a => a.kind === 'daily')
  if (s.monthly == null || s.due == null || !hasDaily) {
    const missing = [
      ...(!hasDaily ? ['日常现金账户'] : []),
      ...(s.monthly == null ? ['每月必要生活费'] : []),
      ...(s.due == null ? ['未来 90 天额外用款'] : [])
    ]
    warnings.push('请补充' + missing.join('、') + '。明确为零的金额可填写 0。')
    return finish('保留本次收入，补齐资料后重新分配。')
  }
  const cutoff = Date.parse(at) - 45 * 86400000
  const stale = account => {
    const checked = account.reviewedAt ?? account.balanceAt
    return account.balance > 0 && (!checked || Date.parse(checked) < cutoff)
  }
  if (state.accounts.some(a => a.kind !== 'invest' && stale(a))) {
    warnings.push('部分现金或负债余额缺少核对日期，或超过 45 天未核对。请先更新余额，再重新分配。')
    return finish('本次收入先留在现金，等待余额核对。')
  }

  const debts = state.accounts.filter(a => a.kind === 'debt' && a.balance > 0)
  const shortUsed = Math.min(t.short, s.due)
  const minimum = sum(debts.map(a => Math.min(a.minimum ?? 0, a.balance)))
  const livingFunded = fund('living', s.monthly, '先覆盖一个月必要生活费，扣除已可用的日常现金。')
  const nearNeed = s.due - shortUsed + minimum
  const nearFunded = fund('near', nearNeed, '按未来 90 天额外用款扣除短期储蓄，再加本期已知最低还款。')
  const shortage = s.monthly - livingFunded + nearNeed - nearFunded
  if (shortage > 0) {
    warnings.push('已录入资金和这笔收入仍差 ' + money(shortage) + ' 才能覆盖已知的必要用款。请核对到期日。')
  }

  const missingMinimum = debts.some(a => a.minimum == null)
  const missingApr = debts.some(a => a.apr == null)
  if (missingMinimum || missingApr) {
    warnings.push('部分待偿债务缺少年化成本或最低还款。补齐后再考虑额外还款和长期投资。')
  }

  const reserveTarget = s.monthly * s.emergencyMonths
  const reserveNeed = Math.max(0, reserveTarget - t.emergency)
  let reserveFunded = fund('reserve', Math.min(reserveNeed, Math.max(0, s.monthly - t.emergency)),
    '优先补齐一个月必要生活费所需的应急起点。')
  if (missingMinimum) return finish('保留其余资金，先核对实际最低还款。', shortUsed)

  const bridgeNeed = Math.min(s.monthly, Math.max(0, input.irregular - unavailable))
  const addBridge = () => {
    if (bridgeNeed > 0 && fund('living', bridgeNeed, '') > 0) {
      items.living.why = '先覆盖一个月必要生活费，再参考本次一次性款项补充生活缓冲，最多多留一个月。'
    }
  }
  const topUpReserve = () => {
    if (reserveFunded < reserveNeed) {
      reserveFunded += fund('reserve', reserveNeed - reserveFunded,
        '从起步储备补向所设 ' + s.emergencyMonths + ' 个月的目标。已有应急余额已抵扣。')
    }
  }
  if (id === 'liquidity') {
    topUpReserve()
    addBridge()
  }

  const highCost = debts.filter(a => a.apr != null && a.apr >= s.highApr)
    .sort((a, b) => b.apr - a.apr)
  const highCostNeed = sum(highCost.map(a => Math.max(0, a.balance - a.minimum)))
  let highCostFunded = 0
  if (!missingApr && highCostNeed > 0) {
    const debtPayments = []
    for (const debt of highCost) {
      const used = fund('debt', Math.max(0, debt.balance - debt.minimum), '')
      highCostFunded += used
      if (used) debtPayments.push(debt.name.slice(0, 60) + ' ' + money(used))
    }
    const firstPayments = debtPayments.slice(0, 3).join('、')
    const paymentDetail = debtPayments.length > 3 ? '等 ' + debtPayments.length + ' 笔' : ''
    items.debt.why = firstPayments
      ? '按年化成本从高到低安排 ' + firstPayments + paymentDetail + '（含已可用的日常现金）。请核对提前还款成本。'
      : '达到设定成本阈值。请先核对提前还款费用和实际可偿本金。'
    warnings.push('额外还款前请核对提前还款费用和实际可偿本金。')
  }

  if (id !== 'liquidity') {
    topUpReserve()
    addBridge()
  }

  const covered = shortage === 0 && !missingApr && reserveFunded === reserveNeed && highCostFunded === highCostNeed
  const target = preferredGoal(state, t, reserveTarget, debts)
  if (target?.needsMonthly && available > 0 && id !== 'liquidity') {
    warnings.push('为优先目标「' + target.goal.name + '」填写每月计划推进额后，可以估算本次预留金额。')
  }
  if (target?.gap && covered && id !== 'liquidity') {
    const { goal, gap } = target
    const cap = goal.kind === 'net' || id === 'balanced' ? Math.min(gap, goal.monthly || gap) : gap
    fund('goal', cap, '按当前差距' + (cap < gap ? '和每月计划额' : '') + '为「' + goal.name + '」预留。实际进度跟随账本更新。', false)
    if (items.goal.amount && s.due > 0 && ['account', 'manual'].includes(goal.kind)) {
      warnings.push('核对优先目标是否已列在近期用款中。同一笔支出只预留一次。')
    }
    if (items.goal.amount && goal.kind === 'debt') {
      warnings.push('优先目标包含非高成本负债。请按合同核对提前还款费用和节省的利息。')
    }
  }

  if (id === 'balanced' && covered && available > 0) {
    if (s.targetInvest == null || s.risk === 'unknown') {
      warnings.push('补充风险偏好和目标投资占比后，才能估算可分配到长期投资的金额。')
    } else if (state.accounts.some(a => a.kind === 'invest' && stale(a))) {
      warnings.push('部分投资余额超过 45 天未核对，或缺少核对日期。更新后再估算长期投资金额。')
    } else if (s.targetInvest > 0) {
      const plannedUse = sum(['living', 'near', 'debt'].map(key => items[key].amount + existing[key])) + shortUsed
      const afterUse = Math.max(0, t.assets + input.outside - plannedUse)
      const targetBps = Math.floor(s.targetInvest * 100 + 1e-9)
      const cap = Number(BigInt(afterUse) * BigInt(targetBps) / 10000n)
      fund('invest', cap - t.invest, '按扣除已安排支出后的资产估算 ' + s.targetInvest + '% 配置余量。仅使用长期可留存的资金。', false)
      if (items.invest.amount && s.risk === 'cautious') {
        warnings.push('你选了稳健风险偏好。投资前先核对持仓集中度、赎回条件和可承受回撤。')
      }
    }
  }
  if (!covered && available > 0) {
    warnings.push('必要用款、储备或借款信息仍需确认。可将剩余资金先保留为现金。')
  }
  if (sum(keys.filter(key => key !== 'hold').map(key => existing[key])) > 0) {
    warnings.push('方案依据包含部分已有日常现金。执行前请核对这部分余额是否已用于其他事项。')
  }
  const holdReason = unavailable > 0
    ? '包含需核对的已入账收入，其余结余留在现金。'
    : '留作现金缓冲，便于根据实际到账、支出和投资计划调整。'
  return finish(holdReason, shortUsed)
}

export function allocationOptions(state, income, { now = new Date() } = {}) {
  const input = receipt(income)
  const at = now.toISOString()
  const matchingCashEntry = input.outside > 0 && state.snapshots.some(shot =>
    today(new Date(shot.at)) === income.date &&
      shot.changes.some(change => change.kind === 'daily' && change.flowKind === 'income' && change.flow === input.amount))
  const seen = new Set()
  const options = []
  for (const id of Object.keys(strategies)) {
    const proposal = makeProposal(state, input, id, at, matchingCashEntry)
    const amounts = keys.map(key => proposal.items[key].amount).join(',')
    if (!seen.has(amounts)) options.push(proposal)
    seen.add(amounts)
  }
  return options
}
