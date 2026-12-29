// 幽灵会话测试 —— 删会话之后还残留在 agent 注册表里的 agent，不能再被当成「活着的会话」。
//
// 复现的事故（2026-12-17）：用户删掉旧会话只留当前一间，但设置页「目标会话」清单里还多出
// 几个「（还没起名）· idle」。原因：永久删除会话只把 Session 从会话服务里摘掉，agent 还留在
// ctx.agents 里（idle）。旧代码把这种幽灵当活着：
//   ① 会话清单的 ③ 把 agents.list() 全收进来 → 多出删不掉的行；
//   ② 跟随最近活跃从 agents.list() 里挑，时间读不到全是 0 → 退化成注册顺序 → 幽灵排最前被挑中
//      → followup 进已删会话，白烧 token、用户那边看不见。
//
// 修法：只认「ctx.sessions.get(id) 还查得到」的会话/agent。服务本身不在时不拦（按老样子）。
//
// 跑法：node tests/幽灵会话.mjs

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const 家 = mkdtempSync(join(tmpdir(), 'speakup-幽灵-'))
process.env.DSH_HOME = 家

const 插件 = await import(new URL('../lib/host.js', import.meta.url).href)

const 幽灵id = 'session-11111111-1111-4111-8111-111111111111'
const 真id = 'session-22222222-2222-4222-8222-222222222222'
const 短id = (id) => id.slice(-8)

const 造agent = (id) => ({
  id,
  status: 'idle',
  session: { id },
  收到的: [],
  followup(m) { this.收到的.push(m) },
})
// 注册顺序：幽灵在前、真会话在后（和事故现场一致）
const 幽灵 = 造agent(幽灵id)
const 真 = 造agent(真id)
const 会话表 = new Map([[真id, 真.session]]) // 幽灵的 session 已经被删掉 → 不在会话服务里

const 路由 = new Map()
const 事件 = new Map()
const 日志 = []
const 停表们 = []
const cleanups = []
// ⭐ 0.3.6：宿主改用 Node 自带的 setInterval（不再注入 timer 服务）；把全局换成能手动滴答的假表。
globalThis.setInterval = (cb, ms) => {
  const 表 = { cb, ms, 停了: false, unref() { return this } }
  停表们.push(表)
  return 表
}
globalThis.clearInterval = (表) => {
  if (表) 表.停了 = true
}
const 假ctx = {
  agents: { get: (id) => [幽灵, 真].find((a) => a.id === String(id)), list: () => [幽灵, 真] },
  sessions: { flush: async () => true },
  webServer: { register: (r) => { 路由.set(r.path, r.handler); return () => 路由.delete(r.path) } },
  logger: { info: (s) => 日志.push(s), warn: (s) => 日志.push(s) },
  effect: (fn) => { const c = fn(); if (typeof c === 'function') cleanups.push(c) },
  on: (n, cb) => { if (!事件.has(n)) 事件.set(n, []); 事件.get(n).push(cb); return () => {} },
  get: (n) => {
    if (n === 'sessions') return { list: () => [...会话表.values()], get: (id) => 会话表.get(String(id)) }
    if (n === 'sessionController') return { inspect: async () => ({ events: [] }) }
    return undefined
  },
}
插件.apply(假ctx)

let 挂 = 0
const 报 = (标签, 过, 详情) => { if (!过) 挂++; console.log(`${过 ? 'PASS' : 'FAIL'}  ${标签}${详情 ? '  :: ' + 详情 : ''}`) }
const 调 = async (路径, body) => {
  let 原文 = ''
  const res = { writeHead() {}, end(s) { 原文 = String(s == null ? '' : s) } }
  const req = {
    method: 'POST',
    headers: {},
    [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body || {})) },
  }
  await 路由.get(路径)(req, res)
  try { return JSON.parse(原文) } catch (e) { return null }
}
const 滴答 = async () => { await 停表们.at(-1).cb(); await new Promise((s) => setTimeout(s, 60)) }

// ---------- 1. 会话清单里不该出现幽灵 ----------
let st = await 调('/dsh-speak-up/state', {})
const 清单id = (st.活着的会话 || []).map((s) => s.id)
报('清单里有真会话', 清单id.includes(真id), JSON.stringify(清单id))
报('清单里没有幽灵 agent（会话服务里查不到它）', !清单id.includes(幽灵id), JSON.stringify(清单id))

// ---------- 2. 跟随最近活跃不该挑中幽灵（即使幽灵注册在前） ----------
await 调('/dsh-speak-up/save', {
  总开关: true, 试运行: false, 跟随模式: true, 目标会话: [],
  间隔分钟: 60, 峰时命中线: 100, 谷时命中线: 100, 没中加成: 0, 加成上限: 0,
  搭话冷却分钟: 0, 安静起: 0, 安静止: 0, 近因子: 1, 远因子: 1,
  触发文案: '醒过来了，看看 notes。',
})
await 滴答()
报('跟随挑中的是真会话，不是注册在前面的幽灵', 真.收到的.length === 1 && 幽灵.收到的.length === 0,
  `真 ${真.收到的.length} / 幽灵 ${幽灵.收到的.length} / ${日志.at(-1) || ''}`)
报('跟随的记录里写的也是真会话', 日志.some((s) => s.includes('跟随最近活跃') && s.includes('这次选 ' + 短id(真id))) ,
  (日志.filter((s) => s.includes('跟随最近活跃')).at(-1) || '').slice(0, 120))

// ---------- 3. 手动勾了幽灵 id 也不会把话发进已删会话 ----------
await 调('/dsh-speak-up/save', { 跟随模式: false, 目标会话: [幽灵id] })
const r = await 调('/dsh-speak-up/roll', { 模式: '真发' })
报('勾了幽灵：按「没活着」跳过，不发', 幽灵.收到的.length === 0 && (r.日志.at(-1).文本 || '').includes('没活着'),
  (r.日志.at(-1).文本 || '').slice(0, 120))
st = await 调('/dsh-speak-up/state', {})
报('勾了幽灵时 目标活着 = false', st.目标活着 === false, JSON.stringify(st.目标情况))

// ---------- 4. 真会话照常能手动勾选、真发 ----------
await 调('/dsh-speak-up/save', { 目标会话: [真id] })
st = await 调('/dsh-speak-up/state', {})
报('勾真会话时 目标活着 = true', st.目标活着 === true, JSON.stringify(st.目标情况))
const 前 = 真.收到的.length
const r2 = await 调('/dsh-speak-up/roll', { 模式: '真发' })
报('真会话照常能收到', 真.收到的.length === 前 + 1 && (r2.日志.at(-1).文本 || '').includes('已送出一句'),
  (r2.日志.at(-1).文本 || '').slice(0, 120))

try { rmSync(家, { recursive: true, force: true }) } catch (e) {}
console.log(挂 === 0 ? '\n全部通过 ✅' : `\n有 ${挂} 条没过 ❌`)
process.exit(挂 === 0 ? 0 : 1)
