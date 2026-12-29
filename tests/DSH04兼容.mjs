// ⭐ 0.3.6（DSH 0.4 兼容）：
//   ① 插件不能再把旧的 `timer` 服务写进 inject —— DSH 0.4 的定时器服务键是 `std:timer`，
//      旧键永远等不到提供方，整个插件停在 PENDING（设置页 / 定时器全不出现）。
//      现在到点用 Node 自带 setInterval，两边都不依赖 timer 服务。
//   ② DSH 0.4 的 sessionController 没有 inspect() 了；「距它上次说话」改从活 Session 的
//      snapshotEvents()/readEvents() 里找。这里没有 sessionController，只有 snapshotEvents，
//      能算出正确的时机因子（10 分钟前说过话 → ×0.15 → 命中线 15.0），就说明真的走了新路。
//
// 跑法：node tests/DSH04兼容.mjs
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const 家 = mkdtempSync(join(tmpdir(), 'speakup-dsh04-'))
process.env.DSH_HOME = 家

const 插件 = await import(new URL('../lib/host.js', import.meta.url).href)

let 挂 = 0
const 报 = (标签, 过, 详情) => {
  if (!过) 挂++
  console.log(`${过 ? 'PASS' : 'FAIL'}  ${标签}${详情 ? '  :: ' + 详情 : ''}`)
}

报('inject 不再依赖 timer / std:timer 任何一个服务键',
  !插件.inject.includes('timer') && !插件.inject.includes('std:timer'), JSON.stringify(插件.inject))

const 停表们 = []
globalThis.setInterval = (cb, ms) => {
  const 表 = { cb, ms, 停了: false, unref() { return this } }
  停表们.push(表)
  return 表
}
globalThis.clearInterval = (表) => { if (表) 表.停了 = true }

const ID = 'session-44444444-4444-4444-8444-444444444444'
const 现在 = Date.now()
let 读了几次 = 0
const 会话 = {
  id: ID,
  // DSH 0.4 的活 Session 有 snapshotEvents()（同步）/ readEvents()（异步）
  snapshotEvents() {
    读了几次++
    return [
      { type: 'user/message', time: 现在 - 10 * 60 * 1000, data: { source: { kind: 'user' } } },
      // 这条是插件自己注入的「念头」，不算她说过话
      { type: 'user/message', time: 现在 - 1 * 60 * 1000, data: { source: { kind: 'speak-up' } } },
    ]
  },
}
const agent = { id: ID, status: 'idle', session: 会话, followup() {} }
const 路由 = new Map()
const 日志 = []
const cleanups = []
const 会话服务 = {
  get: (id) => (String(id) === ID ? 会话 : undefined),
  list: () => [会话],
  flush: async () => true,
}
const 假ctx = {
  agents: { get: (id) => (String(id) === ID ? agent : undefined), list: () => [agent] },
  sessions: 会话服务,
  workspaceRegistry: { archivedSessionIds: [] },
  webServer: { register: (r) => { 路由.set(r.path, r.handler); return () => 路由.delete(r.path) } },
  logger: { info: (s) => 日志.push(s), warn: (s) => 日志.push(s) },
  effect: (fn) => { const c = fn(); if (typeof c === 'function') cleanups.push(c) },
  on: () => () => {},
  get: (n) => {
    if (n === 'sessions') return 会话服务
    // DSH 0.4：sessionController 没有 inspect() —— 故意不提供
    return undefined
  },
}

插件.apply(假ctx)
报('apply 没有碰 ctx.interval（没注入 timer 服务也能跑起来）', 停表们.length === 1 && 停表们[0].ms === 30 * 60 * 1000,
  JSON.stringify(停表们.map((x) => x.ms)))

const 调 = async (路径, body) => {
  let 原文 = ''
  const res = { writeHead() {}, end(s) { 原文 = String(s == null ? '' : s) } }
  const req = {
    method: 'POST',
    headers: {},
    [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body || {})) },
  }
  await 路由.get(路径)(req, res)
  return JSON.parse(原文)
}

await 调('/dsh-speak-up/save', {
  总开关: true, 试运行: true, 跟随模式: false, 目标会话: [ID],
  间隔分钟: 30, 峰时命中线: 100, 谷时命中线: 100,
  没中加成: 0, 加成上限: 0, 搭话冷却分钟: 0, 安静起: 0, 安静止: 0,
  近阈值分钟: 20, 近因子: 0.15, 远阈值分钟: 360, 远因子: 1.5,
})
await 停表们.at(-1).cb()
await new Promise((r) => setTimeout(r, 80))

const 末 = 日志.at(-1) || ''
报('DSH 0.4 没有 sessionController.inspect 也能从活 Session 读到历史', 读了几次 > 0, '读了几次 ' + 读了几次)
报('找到的是 10 分钟前她说的话（插件自己的念头不算）→ 时机因子 0.15 → 命中线 15.0',
  末.includes('命中线 15.0') && 末.includes('时机因子 0.15'), 末.slice(0, 220))

for (const c of cleanups) { try { c() } catch {} }
try { rmSync(家, { recursive: true, force: true }) } catch {}
console.log(挂 === 0 ? '\n全部通过 ✅' : `\n有 ${挂} 条没过 ❌`)
process.exit(挂 === 0 ? 0 : 1)
