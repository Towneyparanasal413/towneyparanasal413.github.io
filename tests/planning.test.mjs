import test from 'node:test'
import assert from 'node:assert/strict'
import { empty, keys, sum, today } from '../app/model.mjs'
import { allocationOptions, duplicateReceipt, receipt, validateAllocation } from '../app/planning.mjs'

const now = new Date('2026-12-03T02:00:00.000Z')
const stamp = '2026-12-02T05:00:00.000Z'
const old = '2026-09-01T07:00:00.000Z'
const account = (kind, balance, extra = {}) => ({
  id: kind, kind, name: kind, balance, apr: null, minimum: null, balanceAt: stamp, ...extra
})
const budget = ({ daily = 0, emergency = 900000, short = 0, invest = 1000000, due = 0, targetInvest = 50 } = {}) => {
  const state = empty()
  state.accounts = [account('daily', daily), account('emergency', emergency), account('short', short), account('invest', invest)]
  Object.assign(state.settings, { monthly: 300000, due, emergencyMonths: 3, highApr: 8, targetInvest, risk: 'balanced' })
  return state
}
const income = (amount, overrides = {}) => ({
  amount, kind: 'salary', included: false, reference: '', date: '2026-12-03', ...overrides
})
const priorityGoal = (kind, target, monthly, more = {}) => ({
  id: 'goal-test', name: '虚构目标', kind, term: 'medium', target, current: 0,
  monthly, due: null, priority: true, accountId: null, tasks: [], achievement: null, ...more
})
const options = (state, input) => allocationOptions(state, input, { now })
const totalsByItem = proposal => keys.map(key => proposal.items[key].amount)

test('合并工资、补发与奖金须严格对账，记录部分已计入现金', () => {
  const data = income(1210099, { kind: 'bonus', included: true, includedAmount: 530066,
    components: { salary: 530066, backpay: 420033, bonus: 260000 } })
  assert.deepEqual(receipt(data), {
    amount: 1210099, includedAmount: 530066, outside: 680033, irregular: 680033,
    components: { salary: 530066, backpay: 420033, bonus: 260000, other: 0 }
  })
  assert.equal(receipt(income(400000, { included: true })).outside, 0)
  assert.equal(receipt(income(400000, { kind: 'bonus' })).irregular, 400000)
  assert.throws(() => receipt({ ...data, includedAmount: data.amount + 1 }), /已经计入/)
  assert.throws(() => receipt({ ...data, components: { salary: 200 } }), /合计/)
  assert.throws(() => receipt({ ...data, components: { refund: data.amount } }), /核对/)
})

test('相同现金场景下，全部计入、部分计入和尚未计入得出同一份分配', () => {
  const params = { due: 180000, short: 80000, emergency: 700000 }
  const full = options(budget({ ...params, daily: 1200000 }), income(600000, { included: true }))
  const partial = options(budget({ ...params, daily: 830000 }), income(600000, { included: true, includedAmount: 230000 }))
  const future = options(budget({ ...params, daily: 600000 }), income(600000))
  assert.deepEqual(full.map(totalsByItem), partial.map(totalsByItem))
  assert.deepEqual(full.map(totalsByItem), future.map(totalsByItem))
  assert.equal(full[0].existing.living, 300000)
  assert.equal(full[0].existing.near, 100000)
  assert.equal(full[0].existing.reserve, 200000)
  assert.equal(full[0].shortUsed, 80000)
  assert.equal(partial[0].outside, 370000)
})

test('账户内资金不足时预留不可分配部分，拒绝把它调整到其他用途', () => {
  const state = budget({ daily: 40000, due: 180000, short: 80000 })
  const [proposal] = options(state, income(600000, { included: true, includedAmount: 300000 }))
  assert.equal(proposal.unavailable, 260000)
  assert.equal(proposal.items.hold.amount, 260000)
  assert.equal(proposal.items.invest.amount, 0)
  assert.equal(proposal.items.near.amount, 40000)
  assert.match(proposal.warnings.join(' '), /仍差 .*600/)
  const edit = structuredClone(proposal.items)
  edit.hold.amount -= 1
  edit.invest.amount += 1
  assert.throws(() => validateAllocation(edit, 600000, proposal.unavailable), /至少保留/)
  edit.invest.amount += 1
  assert.throws(() => validateAllocation(edit, 600000, proposal.unavailable), /合计/)
})

test('年终资金紧张时，现金优先与稳健推进对储备及高成本债务作不同排序', () => {
  const state = budget({ due: 200000, short: 100000, emergency: 100000 })
  state.accounts.push(account('debt', 1000000, { name: '示例借款', apr: 18, minimum: 50000 }))
  const [balanced, cash] = options(state, income(1400000, { kind: 'bonus' }))
  assert.deepEqual([balanced.id, cash.id], ['balanced', 'liquidity'])
  assert.equal(balanced.items.reserve.amount, 200000)
  assert.equal(balanced.items.debt.amount, 750000)
  assert.match(balanced.items.debt.why, /示例借款/)
  assert.equal(cash.items.reserve.amount, 800000)
  assert.equal(cash.items.debt.amount, 0)
  assert.equal(cash.items.living.amount, 450000)
  assert.equal(balanced.items.invest.amount, 0)
  assert.equal(cash.items.invest.amount, 0)
})

test('工资与一次性收入的现金缓冲不同，混合收入由一次性部分控制增量', () => {
  const state = budget({ targetInvest: 0 })
  const [salary] = options(state, income(2000000))
  const [bonus] = options(state, income(2000000, { kind: 'bonus' }))
  const [mixed] = options(state, income(2000000, {
    kind: 'bonus', components: { salary: 1850000, backpay: 50000, bonus: 100000 }
  }))
  assert.equal(salary.items.living.amount, 300000)
  assert.equal(bonus.items.living.amount, 600000)
  assert.equal(mixed.items.living.amount, 450000)
  assert.equal(salary.items.hold.amount, 1700000)
  assert.equal(bonus.items.hold.amount, 1400000)
})

test('给已设的优先目标一条可见路径，并提供真钱不同的三种方案', () => {
  const state = budget()
  state.goals = [priorityGoal('manual', 500000, 100000)]
  const [recommended, liquidity, goal] = options(state, income(1500000, { kind: 'bonus' }))
  assert.deepEqual([recommended.id, liquidity.id, goal.id], ['balanced', 'liquidity', 'goal'])
  assert.equal(recommended.items.goal.amount, 100000)
  assert.ok(recommended.items.invest.amount > 0)
  assert.equal(liquidity.items.goal.amount, 0)
  assert.equal(liquidity.items.invest.amount, 0)
  assert.equal(goal.items.goal.amount, 500000)
  assert.equal(goal.items.invest.amount, 0)
})

test('应急目标只安排高于已计划储备的差额，净资产目标先给出推进额依据', () => {
  const state = budget({ emergency: 400000, targetInvest: 0 })
  state.goals = [priorityGoal('emergency', 1200000, null)]
  const [emergency] = options(state, income(1400000))
  assert.equal(emergency.items.reserve.amount, 500000)
  assert.equal(emergency.items.goal.amount, 300000)
  state.goals = [priorityGoal('net', 10000000, null)]
  const [net] = options(state, income(1400000))
  assert.equal(net.items.goal.amount, 0)
  assert.ok(net.warnings.some(warning => warning.includes('每月计划推进额')))
})

test('不完整或过时的关键资料阻止给出精确可投资金额', () => {
  const [missing] = options(empty(), income(1200000))
  assert.equal(missing.items.hold.amount, 1200000)
  assert.match(missing.warnings.join(' '), /日常现金账户/)

  const state = budget({ daily: 400000 })
  state.accounts[0].balanceAt = old
  const [stale] = options(state, income(1200000))
  assert.equal(stale.items.hold.amount, 1200000)
  assert.match(stale.warnings.join(' '), /45 天/)

  state.accounts[0].reviewedAt = stamp
  state.accounts[3].balanceAt = old
  const [oldMarket] = options(state, income(1200000))
  assert.equal(oldMarket.items.invest.amount, 0)
  assert.match(oldMarket.warnings.join(' '), /投资余额超过/)

  state.accounts[3].balanceAt = stamp
  state.accounts.push(account('debt', 210000, { apr: 24, minimum: null }))
  const [missingMinimum] = options(state, income(1200000))
  assert.equal(missingMinimum.items.debt.amount, 0)
  assert.equal(missingMinimum.items.invest.amount, 0)
  assert.match(missingMinimum.warnings.join(' '), /最低还款/)

  state.accounts.at(-1).balanceAt = old
  state.accounts.at(-1).balance = 0
  const [cleared] = options(state, income(1200000))
  assert.ok(cleared.items.invest.amount > 0)
})

test('最高年化成本的借款先覆盖，低成本贷款的还款目标只用清偿余量', () => {
  const state = budget({ targetInvest: 0 })
  state.accounts.push(
    account('debt', 300000, { id: 'low', name: '示例低成本', apr: 4.5, minimum: 20000 }),
    account('debt', 200000, { id: 'high', name: '示例高成本', apr: 15, minimum: 10000 }),
    account('debt', 200000, { id: 'higher', name: '示例更高成本', apr: 20, minimum: 10000 })
  )
  state.goals = [priorityGoal('debt', 900000, null)]
  const [full] = options(state, income(1500000))
  assert.equal(full.items.near.amount, 40000)
  assert.equal(full.items.debt.amount, 380000)
  assert.equal(full.items.goal.amount, 280000)
  const [limited] = options(state, income(530000))
  assert.equal(limited.items.debt.amount, 190000)
  assert.match(limited.items.debt.why, /示例更高成本/)
  assert.doesNotMatch(limited.items.debt.why, /示例高成本/)
  assert.equal(limited.items.goal.amount, 0)
})

test('同一标识或同日同金额的模糊项会拦截，不同标识可保留同额收入', () => {
  const prior = income(540123, { reference: ' 工资-Ａ ' })
  assert.equal(duplicateReceipt([prior], income(125000, { reference: '工资-a' })), true)
  assert.equal(duplicateReceipt([prior], income(540123, { kind: 'bonus' })), true)
  assert.equal(duplicateReceipt([prior], income(540123, { kind: 'bonus', reference: '奖金-b' })), false)
  assert.equal(duplicateReceipt([prior], income(540123, { date: '2026-12-04' })), false)
  assert.equal(duplicateReceipt([income(540123)], prior), true)
})

test('已确认的同日同额现金收入提示重新核实入账口径，内部转账不触发', () => {
  const state = budget({ daily: 1600000 })
  state.snapshots = [{ at: now.toISOString(), changes: [{ kind: 'daily', flowKind: 'income', flow: 1200000 }] }]
  const [verify] = options(state, income(1200000, { date: today(now) }))
  assert.equal(verify.items.hold.amount, 1200000)
  assert.match(verify.warnings.join(' '), /同日同额的实际收入/)
  const [confirmed] = options(state, income(1200000, { date: today(now), included: true }))
  assert.ok(confirmed.items.invest.amount > 0)
  state.snapshots[0].changes[0].flowKind = 'transfer'
  const [transfer] = options(state, income(1200000, { date: today(now) }))
  assert.doesNotMatch(transfer.warnings.join(' '), /同日同额的实际收入/)
})

test('900 组账本的所有变体都守恒，既有现金与待确认金额各守口径', () => {
  let random = 41
  function choose(limit) {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0
    return random % limit
  }
  for (let i = 0; i < 900; i++) {
    const amount = 1 + choose(6500000)
    const includedAmount = choose(amount + 1)
    const state = budget({ daily: choose(730000), emergency: choose(1200000), short: choose(200000),
      due: choose(300000), targetInvest: choose(10001) / 100 })
    state.settings.monthly = choose(450000)
    if (i % 4 === 0) state.accounts.push(account('debt', choose(2000000), { apr: choose(30), minimum: choose(90000) }))
    if (i % 5 === 0) state.goals = [priorityGoal('manual', choose(1200000) + 1, choose(100000))]
    const input = income(amount, { kind: i % 2 === 0 ? 'salary' : 'bonus', includedAmount, included: includedAmount > 0 })
    const proposed = options(state, input)
    assert.ok(proposed.length >= 1 && proposed.length <= 3)
    assert.equal(new Set(proposed.map(plan => totalsByItem(plan).join(','))).size, proposed.length)
    for (const plan of proposed) {
      assert.doesNotThrow(() => validateAllocation(plan.items, amount, plan.unavailable))
      assert.equal(sum(Object.values(plan.existing)), Math.max(0, state.accounts[0].balance - includedAmount))
      assert.equal(plan.unavailable, Math.max(0, includedAmount - state.accounts[0].balance))
    }
  }
})
