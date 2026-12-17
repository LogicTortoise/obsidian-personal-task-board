const { Plugin, BasesView, Modal, Menu, Notice, parseYaml, stringifyYaml, setIcon } = require('obsidian')
const TYPE = 'personal-task-board'
const DIR = 'TaskBoard/Cards/'
const BASE_PATH = 'TaskBoard/Board.base'
const BASE_SOURCE = `filters:
  and:
    - file.inFolder("TaskBoard/Cards")
    - file.ext == "md"
views:
  - type: personal-task-board
    name: 任务看板
  - type: table
    name: 全部任务
    filters:
      and:
        - note.类型 == "任务"
    order:
      - file.name
      - 标题
      - 优先级
      - 进度
      - 领域
      - 项目
      - 状态
      - 前置
      - 截止
      - 完成日
      - 编号
    sort:
      - property: 执行序
        direction: ASC
`
const CARD_FOOTER =
  /^(?:\[\[TaskBoard\/Cards\/[^\n]+?\]\] · )?\[\[TaskBoard\/Board\.base\|返回任务看板\]\]$/m

async function openBoard(app) {
  const { vault, workspace } = app
  for (const folder of ['TaskBoard', DIR.slice(0, -1)]) {
    const current = vault.getAbstractFileByPath(folder)
    if (!current) await vault.createFolder(folder)
    else if (!current.children) throw Error(folder + ' 已被同名文件占用')
  }
  if (!vault.getAbstractFileByPath(BASE_PATH)) await vault.create(BASE_PATH, BASE_SOURCE)
  await workspace.openLinkText(BASE_PATH, '')
}
const POOL = '任务池',
  DONE = '已完成',
  lanes = ['先做', '接下来', '等待中']
const levels = ['高', '中', '低', '未设']
const INBOX = '收集箱',
  FOLDS = 'personal-task-board.folds'
const areas = ['工作', '学习', '生活']
const colors = ['#77a79c', '#cb9572', '#c68eaa', '#89a4c5', '#a293bc']
const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v])
const dateKey = (d) =>
  [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((v) => String(v).padStart(2, '0')).join('-')
const by = (key) => (a, b) =>
  (a[key] ?? Infinity) - (b[key] ?? Infinity) || String(a.编号).localeCompare(String(b.编号))
const poolOrder = by('池序'),
  queueOrder = by('执行序')
function insertRank(items, task, target, after, key) {
  const rest = items.filter((t) => t !== task)
  const index = target ? rest.indexOf(target) + Number(after) : rest.length
  if (index < 0) throw Error('顺序有变化，请重新拖动')
  const left = rest[index - 1]?.[key],
    right = rest[index]?.[key]
  if (left == null) return right == null ? 100 : right - 100
  if (right == null) return left + 100
  const rank = (left + right) / 2
  if (!(left < rank && rank < right)) throw Error('相邻顺序值重复，请在卡片里调整顺序数字')
  return rank
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const edges = (t) => [...new Set([...list(t.前置), ...list(t.条件)])]

// Only one-to-one links form a reorderable sequence. Never rotate a decision
// into a different slot or splice unrelated branches together.
function sequence(tasks, from, state) {
  const eligible = (t) =>
    t.所属 === from.所属 &&
    t.阶段 === from.阶段 &&
    t.条件 === from.条件 &&
    same(t.取值, from.取值) &&
    t.状态 !== DONE &&
    !state(t).skip &&
    !t.选项 &&
    !tasks.some((x) => x.条件 === t.编号)
  const nodes = new Map(tasks.filter(eligible).map((t) => [t.编号, t]))
  const before = new Map(),
    after = new Map()
  for (const t of nodes.values()) {
    const prev = list(t.前置).filter((id) => id !== t.条件)
    if (prev.length !== 1 || !nodes.has(prev[0])) continue
    const a = nodes.get(prev[0])
    if (tasks.filter((x) => list(x.前置).includes(a.编号)).length !== 1) continue
    before.set(t, a)
    after.set(a, t)
  }
  const chain = [from],
    seen = new Set(chain)
  while (before.has(chain[0])) {
    const t = before.get(chain[0])
    if (seen.has(t)) throw Error('存在循环依赖，请先编辑前置任务')
    seen.add(t)
    chain.unshift(t)
  }
  while (after.has(chain.at(-1))) chain.push(after.get(chain.at(-1)))
  return chain
}

// Walk the proposed graph (including result gates) before writing any files.
// Explicit link edits bring prerequisites above the dependent card.
function ordered(items, changes) {
  const map = new Map(items.map((t) => [t.编号, t]))
  const result = [],
    done = new Set(),
    visiting = new Set()
  function visit(t) {
    if (done.has(t)) return
    if (visiting.has(t)) throw Error('两张卡会互相等待，未修改依赖')
    visiting.add(t)
    for (const id of edges({ ...t, ...changes.get(t) })) if (map.has(id)) visit(map.get(id))
    visiting.delete(t)
    done.add(t)
    result.push(t)
  }
  items.forEach(visit)
  return result
}
function dependencyChanges(tasks, items, from, target, after, state) {
  const next = items.filter((t) => t !== from)
  next.splice(next.indexOf(target) + Number(after), 0, from)
  const changes = new Map()
  if (next.every((t, i) => t === items[i])) return changes
  const chain = sequence(tasks, from, state)
  const moved = next.filter((t) => chain.includes(t))
  const slots = new Map(chain.map((t, i) => [t.编号, moved[i].编号]))
  const bySlot = new Map(chain.map((t, i) => [moved[i], t]))
  // The first step inherits the old entry requirements. Joins after the
  // sequence must now wait on its new tail, retaining their other parents.
  for (const t of tasks) {
    const original = bySlot.get(t) || t
    const ids = list(original.前置).map((id) => slots.get(id) || id)
    if (same(ids, list(t.前置))) continue
    if (t.状态 === DONE || state(t).skip || t.所属 !== from.所属)
      throw Error('此次换序会影响已结束或其他项目的步骤，请单独编辑前置')
    changes.set(t, { 前置: ids.length ? ids : null })
  }
  if (ordered(next, changes).some((t, i) => t !== next[i]))
    throw Error('不能跨过分支或多项前置。点「前置」可单独调整')
  changes.set(from, { ...changes.get(from), 池序: insertRank(items, from, target, after, '池序') })
  // Save each newly unlocked predecessor before tasks that refer to it.
  return new Map(next.filter((t) => changes.has(t)).map((t) => [t, changes.get(t)]))
}

// A branch that does not apply satisfies its dependents without becoming a completed task.
function resolve(tasks) {
  const map = new Map(tasks.map((t) => [t.编号, t])),
    cache = new Map()
  function visit(t, stack = new Set()) {
    if (cache.has(t)) return cache.get(t)
    if (!t || stack.has(t)) return { why: t ? '依赖循环' : '前置卡缺失' }
    const path = new Set(stack).add(t)
    let result = {}
    if (t.条件) {
      const gate = map.get(t.条件)
      if (!gate || !visit(gate, path).done || !gate.结果)
        result.why = '待确认 · ' + list(t.取值).join(' / ')
      else if (!list(t.取值).includes(gate.结果)) result.skip = true
    }
    if (!result.skip && !result.why) {
      for (const id of list(t.前置)) {
        const parent = map.get(id),
          state = visit(parent, path)
        if (!state.done && !state.skip) {
          result.why = parent ? '先完成 · ' + parent.标题 : '缺少前置卡 · ' + id
          break
        }
      }
    }
    result.done = !result.why && !result.skip && t.状态 === DONE
    cache.set(t, result)
    return result
  }
  tasks.forEach((t) => visit(t))
  return (t) => cache.get(t)
}
function el(parent, tag, cls = '', text = '') {
  const e = parent.ownerDocument.createElement(tag)
  e.className = cls
  if (text) e.textContent = text
  parent.append(e)
  return e
}
function run(fn) {
  return async (e) => {
    try {
      await fn(e)
    } catch (err) {
      console.error(err)
      new Notice(err.message)
    }
  }
}
function btn(p, label, action, icon = '', cls = '') {
  const b = el(p, 'button', cls)
  b.type = 'button'
  b.title = label
  b.setAttribute('aria-label', label)
  if (icon) setIcon(b, icon)
  else b.textContent = label
  b.onclick = run(action)
  return b
}
function field(p, label, choices, value) {
  const row = el(p, 'label', 'tb-field')
  el(row, 'span', '', label)
  const input = el(row, choices ? 'select' : 'input')
  if (choices) for (const [id, name] of choices) el(input, 'option', '', name).value = id
  input.value = value || ''
  return input
}
function dialog(app, title, build) {
  const m = new Modal(app)
  m.titleEl.textContent = title
  m.contentEl.classList.add('tb-dialog')
  build(m.contentEl, () => m.close())
  m.open()
}
function submit(p, text, fn) {
  const b = btn(
    p,
    text,
    async () => {
      b.disabled = true
      try {
        await fn()
      } finally {
        b.disabled = false
      }
    },
    '',
    'mod-cta',
  )
  return b
}
const FOREVER = '长期'
const paused = (g, day = dateKey(new Date())) => g?.暂缓至 === FOREVER || (g?.暂缓至 || '') > day
function dateAhead(start, months, days) {
  const d = new Date(start)
  if (months) {
    const n = d.getDate()
    d.setDate(1)
    d.setMonth(d.getMonth() + months)
    d.setDate(Math.min(n, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()))
  }
  d.setDate(d.getDate() + days)
  return dateKey(d)
}
function periodOf(date, cycle) {
  return cycle === '每周'
    ? dateAhead(date, 0, -((date.getDay() + 6) % 7))
    : dateKey(date).slice(0, 7) + '-01'
}
function progress(t) {
  if (t.状态 === DONE) return 100
  return Math.min(99, Math.max(0, Math.round(Number(t.进度) || 0)))
}
function serialise(data, parent, body) {
  const link = parent ? '[[' + parent.file.path.slice(0, -3) + '|' + parent.标题 + ']] · ' : ''
  return (
    '---\n' +
    stringifyYaml(data).trimEnd() +
    '\n---\n\n' +
    body +
    '\n\n' +
    link +
    '[[TaskBoard/Board.base|返回任务看板]]\n'
  )
}
function noteName(title) {
  const name = title
    .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
    .trim()
    .slice(0, 80)
  if (!name || name.startsWith('.')) throw Error('请换一个文件名')
  return name
}
// Only inspect card notes. A fixed series+period key makes concurrent views idempotent.
async function checkCycles(app, now = new Date()) {
  const vault = app.vault
  const dir = vault.getAbstractFileByPath(DIR.slice(0, -1))
  if (!dir?.children) return
  const files = dir.children.filter((f) => f.extension === 'md')
  const notes = files.map((file) => ({ ...app.metadataCache.getFileCache(file)?.frontmatter, file }))
  if (notes.some((n) => !n.编号 && app.metadataCache.getFileCache(n.file) == null)) return
  for (const root of notes.filter((t) => t.类型 === '任务' && ['每周', '每月'].includes(t.重复))) {
    const cycle = root.重复
    const period = periodOf(now, cycle)
    const series = notes.filter((t) => t === root || t.系列 === root.编号)
    if (!root.期次 || series.some((t) => t.状态 !== DONE || t.期次 >= period)) continue
    const previous = series.sort((a, b) => String(b.期次).localeCompare(String(a.期次)))[0]
    const group = notes.find((t) => t.编号 === previous.所属)
    if (paused(group, dateKey(now)) || (!group && !previous.所属?.startsWith('solo:'))) continue
    const stamp = cycle === '每周' ? period + ' 起' : period.slice(0, 7)
    const title = (root.周期名称 || root.标题) + ' · ' + stamp
    const id = root.编号 + '-' + period
    const path = DIR + noteName(title).slice(0, 55) + ' · ' + noteName(id).slice(-48) + '.md'
    if (vault.getAbstractFileByPath(path) || notes.some((t) => t.编号 === id)) continue
    const siblings = notes.filter((t) => t.所属 === previous.所属)
    const data = {
      类型: '任务',
      编号: id,
      系列: root.编号,
      期次: period,
      标题: title,
      领域: previous.领域,
      所属: previous.所属,
      优先级: previous.优先级 || '未设',
      状态: POOL,
      池序: Math.max(0, ...siblings.map((t) => Number(t.池序) || 0)) + 100,
    }
    if (group) data.项目 = group.标题
    if (root.选项) data.选项 = root.选项
    await vault.create(path, serialise(data, group, root.周期正文 || ''))
    notes.push(data)
  }
}
function textField(p, label, text) {
  const row = el(p, 'label', 'tb-field')
  el(row, 'span', '', label)
  const area = el(row, 'textarea')
  area.rows = 5
  area.value = text || ''
  return area
}
function parseSteps(value, optional) {
  const rows = value
    .split(/\r?\n/)
    .map((s) =>
      s
        .split('|')
        .map((x) => x.trim())
        .filter(Boolean),
    )
    .filter((r) => r.length)
  if (!rows.length) throw Error('先写一个步骤')
  if (optional && (rows.length < 2 || rows.at(-2).length !== 1))
    throw Error('可选末步之前需要一项独立的判断步骤')
  return rows
}

class TaskBoard extends BasesView {
  type = TYPE
  tab = 0
  folded = new Set()
  showPast = new Set()
  constructor(controller, parent) {
    super(controller)
    this.root = el(parent, 'div', 'tb-root')
    this.root.addEventListener('dragover', (ev) => this.watchEdge(ev))
    this.root.addEventListener('dragend', () => this.endDrag())
    this.root.addEventListener('dragleave', (ev) => {
      if (!this.root.contains(ev.relatedTarget))
        this.root.ownerDocument.defaultView.clearInterval(this.scrollTimer)
    })
    this.register?.(() => this.endDrag())
    this.day = dateKey(new Date())
    this.registerInterval?.(
      this.root.ownerDocument.defaultView.setInterval(() => {
        const day = dateKey(new Date())
        if (this.day !== day && this.tasks) {
          this.day = day
          this.render()
        }
      }, 60000),
    )
  }
  onDataUpdated() {
    const files = this.data.data
      .map((e) => e.file)
      .filter((f) => f.path.startsWith(DIR) && f.extension === 'md')
    this.rows = files
      .map((file) => ({ ...this.app.metadataCache.getFileCache(file)?.frontmatter, file }))
      .filter((t) => t.编号 && t.标题 && t.类型)
    this.tasks = this.rows.filter((t) => t.类型 === '任务').sort(poolOrder)
    this.projects = this.rows.filter((t) => t.类型 !== '任务').sort(poolOrder)
    this.domains = [...new Set([INBOX, ...areas, ...this.rows.map((t) => t.领域).filter(Boolean)])]
    this.groups = [...this.projects, ...this.domains.map((a) => this.solo(a))]
    const folds = this.app.loadLocalStorage?.(FOLDS) || {}
    this.folded = new Set(this.projects.filter((g) => folds[g.编号] !== false).map((g) => g.编号))
    this.state = resolve(this.tasks)
    if (!this.saving) this.render()
  }
  projectMeter(box, items) {
    if (!items.length) return
    const value = Math.round(items.reduce((sum, t) => sum + progress(t), 0) / items.length)
    const meter = el(box, 'progress', 'tb-meter')
    meter.max = 100
    meter.value = value
    meter.title = '项目进度 ' + value + '% · 各步骤等权，跳过项不计入'
    meter.setAttribute('aria-label', meter.title)
  }
  taskMeter(e, t, editable = true) {
    const start = progress(t)
    if (!editable && !start) return
    const track = el(e, 'div', 'tb-track')
    const label = el(track, 'output')
    const paint = (value) => {
      track.style.setProperty('--pct', value + '%')
      track.classList.toggle('tb-partial', value > 0)
      label.textContent = value + '%'
    }
    paint(start)
    if (!editable) {
      track.classList.add('tb-static')
      return
    }
    const slider = el(track, 'input', 'tb-slider')
    slider.type = 'range'
    slider.min = '0'
    slider.max = '100'
    slider.step = '1'
    slider.value = start
    slider.setAttribute('aria-label', '调整进度 · ' + t.标题)
    slider.title = '拖动记录进度，拖回 0 隐藏'
    slider.onpointerdown = (ev) => {
      ev.stopPropagation()
      this.adjusting = slider
      const win = e.ownerDocument.defaultView
      const release = () => {
        this.adjusting = null
        win.removeEventListener('pointerup', release, true)
        win.removeEventListener('pointercancel', release, true)
      }
      win.addEventListener('pointerup', release, true)
      win.addEventListener('pointercancel', release, true)
    }
    slider.onkeydown = (ev) => ev.stopPropagation()
    slider.oninput = () => paint(Number(slider.value))
    slider.onchange = run(async () => {
      const value = Number(slider.value)
      slider.value = start
      paint(start)
      if (value === 100) return this.finish(t)
      if (value === start) return
      await this.patch(t, { 进度: value || null })
      if (slider.isConnected) {
        slider.value = value
        paint(value)
      }
    })
    track.onclick = (ev) => ev.stopPropagation()
    track.ondblclick = (ev) => ev.stopPropagation()
  }
  progressDialog(t) {
    dialog(this.app, '记录进度 · ' + t.标题, (p, close) => {
      const slider = field(p, '当前进度', null, String(progress(t)))
      slider.type = 'range'
      slider.min = 0
      slider.max = 100
      slider.step = 1
      const label = el(p, 'p')
      slider.oninput = () => {
        label.textContent = slider.value + '%' + (slider.value === '100' ? ' · 完成任务' : '')
      }
      slider.oninput()
      submit(p, '保存', async () => {
        const n = Number(slider.value)
        if (n === 100) {
          close()
          return this.finish(t)
        }
        await this.patch(t, { 进度: n || null })
        close()
      })
      btn(p, '清除进度', async () => {
        await this.patch(t, { 进度: null })
        close()
      })
    })
  }
  async pauseProject(g, until) {
    if (until === null) {
      await this.patch(g, { 暂缓至: null })
      new Notice('已恢复到任务池')
      return
    }
    if (until !== FOREVER && (!until || until <= dateKey(new Date())))
      throw Error('请选择今天之后的日期')
    const changes = new Map()
    for (const t of this.childrenOf(g))
      if (lanes.includes(t.状态)) changes.set(t, { 状态: POOL, 执行序: null })
    changes.set(g, { 暂缓至: until })
    await this.saveLinks(changes, false, '已暂缓，任务保留在原项目')
    this.fold(g, true)
    this.render()
  }
  pauseDialog(g) {
    dialog(this.app, '暂缓 · ' + g.标题, (p, close) => {
      el(p, 'p', '', '项目会收起，今日执行中的卡片退回任务池。到期后重新显示，等你安排。')
      const now = new Date()
      const apply = async (date) => {
        await this.pauseProject(g, date)
        close()
      }
      btn(p, '一周', () => apply(dateAhead(now, 0, 7)))
      btn(p, '一个月', () => apply(dateAhead(now, 1, 0)))
      btn(p, '无限期', () => apply(FOREVER))
      const date = field(p, '或选择恢复日期')
      date.type = 'date'
      date.min = dateAhead(now, 0, 1)
      submit(p, '按日期暂缓', () => apply(date.value))
    })
  }
  projectMenu(g, ev) {
    ev.stopPropagation()
    ev.preventDefault()
    const menu = new Menu()
    const action = (name, icon, fn) =>
      menu.addItem((item) => item.setTitle(name).setIcon(icon).onClick(run(fn)))
    if (paused(g)) action('恢复到任务池', 'play', () => this.pauseProject(g, null))
    else {
      action('添加单个任务', 'plus', () => this.add(g))
      if (g.步骤模板) action('按模板新建一次', 'copy-plus', () => this.startRun(g))
      action(g.步骤模板 ? '编辑步骤模板' : '设置步骤模板', 'list-tree', () => this.templateDialog(g))
      action('暂缓项目', 'pause', () => this.pauseDialog(g))
    }
    action('打开项目笔记', 'file-text', () => this.openNote(g))
    menu.showAtMouseEvent(ev)
  }
  repeatDialog(t) {
    const root = t.系列 ? this.tasks.find((x) => x.编号 === t.系列) : t
    if (!root) throw Error('重复任务的起始卡缺失')
    dialog(this.app, '周期设置 · ' + root.标题, (p, close) => {
      const cycle = field(
        p,
        '重复',
        ['不重复', '每周', '每月'].map((x) => [x, x]),
        root.重复 || '不重复',
      )
      const title = field(p, '新一期名称', null, root.周期名称 || root.标题)
      const body = textField(p, '新一期的空白模板', root.周期正文)
      el(p, 'p', '', '每周一或每月 1 日检查。上一期未完成时不重复创建，不补历史欠账。')
      submit(p, '保存', async () => {
        const freq = cycle.value === '不重复' ? null : cycle.value
        const period = freq ? (root.重复 === freq && root.期次) || periodOf(new Date(), freq) : root.期次
        await this.patch(root, {
          重复: freq,
          期次: period,
          周期名称: title.value.trim() || root.标题,
          周期正文: body.value || null,
        })
        close()
      })
    })
  }
  templateDialog(g) {
    dialog(this.app, '步骤模板 · ' + g.标题, (p, close) => {
      const input = textField(p, '每行一步，同一行用 | 隔开可并行的任务', list(g.步骤模板).join('\n'))
      const row = el(p, 'label', 'tb-dep-row')
      const optional = el(row, 'input')
      optional.type = 'checkbox'
      optional.checked = !!g.可选末步
      el(row, 'span', '', '完成倒数第二步时，决定是否执行最后一步')
      submit(p, '保存模板', async () => {
        const rows = parseSteps(input.value, optional.checked)
        await this.patch(g, {
          步骤模板: rows.map((r) => r.join(' | ')),
          可选末步: optional.checked || null,
        })
        close()
      })
      if (g.步骤模板)
        btn(p, '取消模板，保留已有任务', async () => {
          await this.patch(g, { 步骤模板: null, 可选末步: null })
          close()
        })
    })
  }
  startRun(g) {
    dialog(this.app, '新一次 · ' + g.标题, (p, close) => {
      const title = field(p, '本次名称')
      const input = textField(p, '本次步骤 · 可临时修改，同行用 | 表示并行', list(g.步骤模板).join('\n'))
      const row = el(p, 'label', 'tb-dep-row')
      const optional = el(row, 'input')
      optional.type = 'checkbox'
      optional.checked = !!g.可选末步
      el(row, 'span', '', '最后一步按结果决定')
      const priority = field(
        p,
        '优先级',
        levels.map((x) => [x, x]),
        '未设',
      )
      submit(p, '创建这一次', async () => {
        await this.createRun(g, title.value.trim(), input.value, optional.checked, priority.value)
        close()
      })
      btn(p, '只加一张卡', () => {
        close()
        this.add(g)
      })
    })
  }
  async createRun(g, title, source, optional, priority) {
    if (!title) throw Error('先填写本次名称')
    if (paused(g)) throw Error('项目已暂缓')
    const steps = parseSteps(source, optional)
    const batch = crypto.randomUUID()
    let rank = insertRank(this.childrenOf(g), null, null, false, '池序'),
      previous = []
    const made = []
    try {
      for (const [i, row] of steps.entries()) {
        const ids = []
        for (const step of row) {
          const data = {
            类型: '任务',
            标题: title + ' · ' + step,
            阶段: title,
            批次: batch,
            状态: POOL,
            领域: g.领域,
            项目: g.标题,
            所属: g.编号,
            池序: rank,
            优先级: priority,
          }
          if (i) data.前置 = previous
          if (optional && i === steps.length - 2) data.选项 = ['继续下一步', '到此结束']
          if (optional && i === steps.length - 1) {
            data.条件 = previous[0]
            data.取值 = '继续下一步'
          }
          const card = await this.create(data, g)
          ids.push(card.编号)
          made.push(card)
          rank += 100
        }
        previous = ids
      }
    } catch (error) {
      for (const card of made.reverse()) {
        const file = this.app.vault.getAbstractFileByPath(card.file.path)
        if (file) await this.app.fileManager.trashFile(file)
      }
      throw error
    }
    this.fold(g, false)
    this.render()
    new Notice('已创建 ' + made.length + ' 个步骤')
  }
  owner(id) {
    return this.groups.find((g) => g.编号 === id)
  }
  solo(area) {
    return { 编号: 'solo:' + area, 标题: '独立任务', 领域: area, solo: true }
  }
  ready(t) {
    const s = this.state(t)
    return s && !s.skip && !s.done && !s.why && !paused(this.owner(t.所属))
  }
  priority(t) {
    return levels.includes(t.优先级) ? t.优先级 : '未设'
  }
  fold(g, flag) {
    if (g.solo) return
    if (flag) this.folded.add(g.编号)
    else this.folded.delete(g.编号)
    this.app.saveLocalStorage?.(
      FOLDS,
      Object.fromEntries(this.projects.map((x) => [x.编号, this.folded.has(x.编号)])),
    )
  }
  capture(bar) {
    const form = el(bar, 'form', 'tb-capture')
    const input = el(form, 'input')
    input.type = 'text'
    input.placeholder = '随手记一件事，回车放入收集箱'
    input.setAttribute('aria-label', '快速收集')
    input.value = this.draft || ''
    input.oninput = () => {
      this.draft = input.value
    }
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        form.requestSubmit()
      }
    }
    const send = btn(form, '放入收集箱', () => form.requestSubmit(), 'corner-down-left')
    const inbox = this.tasks.filter((t) => t.领域 === INBOX && t.状态 === POOL)
    btn(
      form,
      '收集箱 ' + inbox.length,
      () => {
        this.tab = 1
        this.render(true)
      },
      '',
      'tb-inbox',
    )
    form.onsubmit = run(async (e) => {
      e.preventDefault()
      const title = input.value.trim()
      if (!title || this.capturing) return
      this.capturing = true
      send.disabled = input.disabled = true
      const g = this.solo(INBOX)
      try {
        await this.create({
          标题: title,
          类型: '任务',
          状态: POOL,
          领域: INBOX,
          所属: g.编号,
          优先级: '未设',
          池序: insertRank(this.childrenOf(g), null, null, false, '池序'),
        })
        this.draft = ''
        new Notice('已放入收集箱', 1600)
      } finally {
        this.capturing = false
        send.disabled = input.disabled = false
        const current = this.root.querySelector('.tb-capture input')
        if (current) {
          current.value = this.draft || ''
          current.focus()
        }
      }
    })
  }
  choosePriority(t, ev) {
    const menu = new Menu()
    for (const name of levels)
      menu.addItem((item) =>
        item
          .setTitle(name === '未设' ? name : name + '优先级')
          .setChecked(name === this.priority(t))
          .onClick(run(() => this.patch(t, { 优先级: name }))),
      )
    menu.showAtMouseEvent(ev)
  }
  inlineTitle(row, t) {
    let timer
    const title = btn(
      row,
      t.标题,
      (ev) => {
        if (!ev.detail) return this.edit(t)
        clearTimeout(timer)
        timer = setTimeout(() => {
          if (title.isConnected) this.edit(t)
        }, 320)
      },
      '',
      'tb-title',
    )
    title.ondblclick = (ev) => {
      ev.stopPropagation()
      clearTimeout(timer)
      const input = el(row, 'input', 'tb-rename')
      input.value = t.标题
      title.replaceWith(input)
      input.setAttribute('aria-label', '修改任务标题')
      let ended = false
      const end = run(async (save) => {
        if (ended) return
        ended = true
        const value = input.value.trim()
        input.replaceWith(title)
        if (save && value && value !== t.标题) await this.patch(t, { 标题: value })
      })
      input.onkeydown = (e) => {
        e.stopPropagation()
        if (e.isComposing) return
        if (['Enter', 'Escape'].includes(e.key)) {
          e.preventDefault()
          end(e.key === 'Enter')
        }
      }
      input.onblur = () => end(true)
      input.focus()
      input.select()
    }
  }
  relocateDialog(t) {
    dialog(this.app, '移动到项目或领域', (p, close) => {
      const choice = field(
        p,
        '目标',
        this.groups.map((g) => [g.编号, g.领域 + ' / ' + g.标题]),
        t.所属,
      )
      el(p, 'p', '', '保留优先级、前置关系和今日安排。移出原项目后清除原阶段。')
      submit(p, '移动', async () => {
        await this.relocate(t, this.owner(choice.value))
        close()
      })
    })
  }
  async relocate(t, g) {
    if (!g || g.编号 === t.所属) return
    if (paused(g)) throw Error('先恢复项目再移入任务')
    const others = this.childrenOf(g)
    const children = others.filter((x) => edges(x).includes(t.编号))
    const rank = insertRank(others, t, children[0], false, '池序')
    await this.app.vault.process(t.file, (src) => {
      const match = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
      if (!match) throw Error('缺少任务属性，已停止移动')
      const fm = parseYaml(match[1])
      if (fm.编号 !== t.编号 || fm.所属 !== t.所属) throw Error('任务已经移动过，请刷新')
      Object.assign(fm, { 领域: g.领域, 所属: g.编号, 池序: rank })
      delete fm.阶段
      if (g.solo) delete fm.项目
      else fm.项目 = g.标题
      const footer =
        (g.solo ? '' : '[[' + g.file.path.slice(0, -3) + '|' + g.标题 + ']] · ') +
        '[[TaskBoard/Board.base|返回任务看板]]'
      const body = src.slice(match[0].length).replace(CARD_FOOTER, () => footer)
      return '---\n' + stringifyYaml(fm).trimEnd() + '\n---\n' + body
    })
    this.fold(g, false)
    this.undoLinks = null
    this.render()
    new Notice('已移到 ' + g.领域 + ' / ' + g.标题, 2200)
  }
  async copyTask(t) {
    const g = this.owner(t.所属)
    const body = (await this.app.vault.read(t.file))
      .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
      .replace(CARD_FOOTER, '')
      .trim()
    const data = {
      类型: '任务',
      状态: POOL,
      标题: t.标题 + '（副本）',
      领域: t.领域,
      所属: t.所属,
      优先级: this.priority(t),
      池序: insertRank(this.childrenOf(g), null, null, false, '池序'),
    }
    for (const key of ['项目', '阶段', '选项', '前置', '条件', '取值', '截止'])
      if (t[key] != null) data[key] = t[key]
    await this.create(data, g.solo ? null : g, body)
    this.fold(g, false)
    new Notice('已复制到任务池')
  }
  removeTask(t) {
    if (t.重复 || this.tasks.some((x) => x.系列 === t.编号))
      throw Error('这张卡保存着周期记录，请在周期设置中停用重复并保留原卡')
    const dependents = this.tasks.filter((x) => edges(x).includes(t.编号))
    if (dependents.length) throw Error('请先解除依赖 · ' + dependents.map((x) => x.标题).join('、'))
    dialog(this.app, '删除任务', (p, close) => {
      el(p, 'p', '', '将「' + t.标题 + '」的笔记移到回收站？')
      btn(p, '取消', close)
      submit(p, '移到回收站', async () => {
        if (this.tasks.some((x) => edges(x).includes(t.编号))) throw Error('有其他任务依赖它')
        if ((await this.app.fileManager.trashFile(t.file)) === false) throw Error('未能移到回收站')
        this.undoLinks = null
        close()
      })
    })
  }
  context(t, ev) {
    if (ev.target.closest('input')) return
    ev.preventDefault()
    ev.stopPropagation()
    const menu = new Menu()
    const option = (label, icon, fn) =>
      menu.addItem((item) => item.setTitle(label).setIcon(icon).onClick(run(fn)))
    option('编辑任务与截止日期', 'calendar-days', () => this.edit(t))
    if (this.ready(t)) option('调整进度', 'sliders-horizontal', () => this.progressDialog(t))
    option('周期设置', 'repeat', () => this.repeatDialog(t))
    option('打开任务笔记', 'file-text', () => this.openNote(t))
    if (t.状态 !== DONE) option('修改前置任务', 'git-branch', () => this.editParents(t))
    menu.addSeparator()
    for (const name of levels)
      menu.addItem((item) =>
        item
          .setTitle(name === '未设' ? '清除优先级' : name + '优先级')
          .setChecked(name === this.priority(t))
          .onClick(run(() => this.patch(t, { 优先级: name }))),
      )
    menu.addSeparator()
    option('复制到任务池', 'copy', () => this.copyTask(t))
    option('移动到项目或领域', 'folder-input', () => this.relocateDialog(t))
    option('删除任务', 'trash-2', () => this.removeTask(t))
    menu.showAtMouseEvent(ev)
  }
  watchEdge(ev) {
    if (!this.dragging) return
    const columns = this.root.querySelector('.tb-areas')
    const delta = (v, min, max) => (v < min + 40 ? -12 : v > max - 40 ? 12 : 0)
    const bounds = this.root.getBoundingClientRect()
    const bar = this.root.querySelector('.tb-bar').getBoundingClientRect()
    const dx = columns ? delta(ev.clientX, bounds.left, bounds.right) : 0
    const dy = ev.clientY < bar.bottom ? 0 : delta(ev.clientY, bar.bottom, bounds.bottom)
    const win = this.root.ownerDocument.defaultView
    win.clearInterval(this.scrollTimer)
    if (dx || dy)
      this.scrollTimer = win.setInterval(() => {
        if (columns) columns.scrollLeft += dx
        this.root.scrollTop += dy
      }, 32)
  }
  preview(box, g, items, num) {
    const ready = items.filter((t) => this.ready(t))
    const ongoing = g.类型 !== '项目'
    if (!ready.length) {
      el(
        box,
        'div',
        'tb-summary',
        num < items.length ? '等待前置条件' : ongoing ? '可新增下一次' : '已完成',
      )
      return
    }
    el(box, 'div', 'tb-summary', ready.length > 1 ? '可并行 · ' + ready.length + ' 项' : '下一步')
    for (const t of ready.slice(0, 2)) {
      const b = btn(
        box,
        t.标题,
        () => {
          this.fold(g, false)
          this.render()
        },
        '',
        'tb-preview',
      )
      b.dataset.priority = this.priority(t)
      if (progress(t)) this.taskMeter(b, t, false)
      b.title = this.priority(t) + ' · ' + t.标题 + ' · 点击展开'
      b.oncontextmenu = (ev) => this.context(t, ev)
      this.drag(b, t, 'child-' + t.所属)
    }
    if (ready.length > 2)
      btn(
        box,
        '另有 ' + (ready.length - 2) + ' 项可做',
        () => {
          this.fold(g, false)
          this.render()
        },
        '',
        'tb-more',
      )
  }
  nextSteps(bar) {
    if (!this.follow) return
    const choices = this.tasks.filter(
      (t) => this.follow.ids.includes(t.编号) && this.ready(t) && t.状态 === POOL,
    )
    if (!choices.length) return
    const box = el(bar, 'div', 'tb-follow')
    const head = el(box, 'div', 'tb-follow-header')
    el(head, 'strong', '', choices.length > 1 ? '已解锁，可并行' : '已解锁下一步')
    btn(head, '暂时不做', () => {
      this.follow = null
      box.remove()
    })
    for (const t of choices) {
      const row = el(box, 'div', 'tb-follow-row')
      el(row, 'span', '', t.标题)
      btn(
        row,
        '加入接下来',
        async () => {
          await this.schedule(t, '接下来')
        },
        '',
        'tb-next',
      )
    }
  }
  openNote(t) {
    return this.app.workspace.openLinkText(t.file.path, '', true)
  }
  async patch(t, changes, guardLinks = false) {
    await this.app.fileManager.processFrontMatter(t.file, (f) => {
      const keys = guardLinks
        ? ['前置', '所属', '阶段', '池序', '条件', '取值', '状态', '选项', ...Object.keys(changes)]
        : Object.keys(changes)
      if (f.编号 !== t.编号 || keys.some((k) => !same(f[k], t[k])))
        throw Error('这张卡刚被修改，请按最新内容再试一次')
      for (const [k, v] of Object.entries(changes)) {
        if (v == null) delete f[k]
        else f[k] = v
      }
    })
  }
  async create(data, parent, body = '') {
    const title = data.标题.trim()
    if (!title) throw Error('请填写名称')
    const name = noteName(title)
    let path = DIR + name + '.md',
      n = 1
    while (this.app.vault.getAbstractFileByPath(path)) path = DIR + name + ' (' + ++n + ').md'
    const 编号 = crypto.randomUUID()
    await this.app.vault.create(path, serialise({ ...data, 标题: title, 编号 }, parent, body))
    return { 编号, file: { path } }
  }
  add(parent, area = INBOX) {
    dialog(this.app, parent ? '新增 · ' + parent.标题 : '新增任务', (p, close) => {
      const name = field(p, '任务名称')
      const project = field(
        p,
        '项目或独立任务',
        [...this.groups.map((o) => [o.编号, o.领域 + ' / ' + o.标题]), ['new', '＋ 新建项目']],
        parent?.编号 || this.solo(area).编号,
      )
      const more = el(p, 'div')
      const group = field(more, '项目名称')
      const domain = field(more, '领域', null, area === INBOX ? '工作' : area)
      const kind = field(
        more,
        '项目类型',
        ['项目', '持续'].map((x) => [x, x]),
        '项目',
      )
      const priority = field(
        p,
        '优先级',
        levels.map((x) => [x, x]),
        '未设',
      )
      const repeat = field(
        p,
        '周期',
        ['不重复', '每周', '每月'].map((x) => [x, x]),
        '不重复',
      )
      const dep = el(p, 'div', 'tb-deps')
      const sync = () => {
        more.hidden = project.value !== 'new'
        dep.replaceChildren()
        const choices = this.tasks.filter(
          (t) => t.所属 === project.value && !this.state(t).skip && !this.state(t).done,
        )
        if (choices.length) el(dep, 'div', 'tb-category', '前置任务 · 可多选，留空可并行')
        for (const t of choices) {
          const row = el(dep, 'label', 'tb-dep-row')
          const input = el(row, 'input')
          input.type = 'checkbox'
          input.value = t.编号
          el(row, 'span', '', t.标题)
        }
      }
      project.onchange = sync
      sync()
      const date = field(p, '截止日期（可留空）')
      date.type = 'date'
      submit(p, '加入任务池', async () => {
        if (!name.value.trim()) throw Error('请填写任务名称')
        let owner = this.owner(project.value)
        if (!owner) {
          if (!domain.value.trim() || !group.value.trim()) throw Error('请填写领域和项目名称')
          owner = {
            类型: kind.value,
            标题: group.value.trim(),
            领域: domain.value.trim(),
            池序: insertRank(this.projects, null, null, false, '池序'),
          }
          Object.assign(owner, await this.create(owner))
        }
        if (paused(owner)) throw Error('请先恢复这个项目')
        const data = {
          类型: '任务',
          标题: name.value,
          优先级: priority.value,
          所属: owner.编号,
          领域: owner.领域,
          状态: POOL,
          池序: insertRank(this.childrenOf(owner), null, null, false, '池序'),
        }
        if (!owner.solo) data.项目 = owner.标题
        const parents = [...dep.querySelectorAll('input:checked')].map((b) => b.value)
        if (parents.length) data.前置 = parents
        if (date.value) data.截止 = date.value
        if (repeat.value !== '不重复') {
          data.重复 = repeat.value
          data.期次 = periodOf(new Date(), repeat.value)
        }
        await this.create(data, owner.solo ? null : owner)
        this.fold(owner, false)
        this.render()
        close()
        new Notice('已加入「' + owner.标题 + '」')
      })
    })
  }
  childrenOf(parent) {
    return this.tasks.filter((t) => t.所属 === parent.编号)
  }
  eligible(t) {
    const state = this.state(t)
    if (paused(this.owner(t.所属))) throw Error('项目暂缓中')
    if (state.skip || state.why) throw Error(state.why || '当前分支无需办理')
  }
  queue(name) {
    return this.tasks
      .filter((t) => t.状态 === name && !this.state(t).skip && !paused(this.owner(t.所属)))
      .sort(queueOrder)
  }
  move(t, to, target, after = false) {
    if (t === target) return
    if (to !== POOL) this.eligible(t)
    if (
      t.状态 === DONE &&
      this.tasks.some((x) => x.状态 === DONE && (list(x.前置).includes(t.编号) || x.条件 === t.编号))
    )
      throw Error('请先撤回已完成的后续步骤')
    const rank = to === POOL ? null : insertRank(this.queue(to), t, target, after, '执行序')
    const delta = { 状态: to, 执行序: rank, 完成日: null, 结果: null }
    if (t.状态 === DONE) {
      delta.进度 = t.完成前进度 || null
      delta.完成前进度 = null
    }
    return this.patch(t, delta)
  }
  async schedule(task, to) {
    const t = this.tasks.find((row) => row.编号 === task.编号)
    if (!t || t.状态 !== task.状态 || t.状态 === DONE) throw Error('任务已更新，请重新选择')
    if (t.状态 === to) return
    await this.move(t, to)
    if (this.follow) this.follow.ids = this.follow.ids.filter((id) => id !== t.编号)
    new Notice(to === POOL ? '已移回领域任务池' : '已加入今日执行 · ' + to, 2200)
  }
  pick(to) {
    dialog(this.app, '从任务池加入「' + to + '」', (p, close) => {
      const search = el(p, 'input', 'tb-search')
      search.type = 'search'
      search.placeholder = '搜索任务、项目或领域'
      search.setAttribute('aria-label', search.placeholder)
      const results = el(p, 'div', 'tb-options')
      const update = () => {
        results.replaceChildren()
        const term = search.value.trim().toLocaleLowerCase()
        for (const project of this.groups) {
          if (paused(project)) continue
          const choices = this.childrenOf(project).filter((t) => {
            const { why, skip } = this.state(t)
            return (
              t.状态 === POOL &&
              !why &&
              !skip &&
              [t.领域, t.项目, t.标题].some((v) => v?.toLocaleLowerCase().includes(term))
            )
          })
          if (!choices.length) continue
          el(results, 'div', 'tb-category', project.领域 + ' / ' + project.标题)
          for (const t of choices) {
            const b = btn(
              results,
              t.标题,
              async () => {
                b.disabled = true
                try {
                  await this.schedule(t, to)
                  close()
                } finally {
                  b.disabled = false
                }
              },
              '',
              'tb-choice',
            )
            setIcon(el(b, 'span'), 'plus')
          }
        }
        if (!results.childElementCount)
          el(results, 'p', '', term ? '没有匹配的可用任务' : '暂时没有可以加入的任务')
      }
      search.oninput = update
      update()
      el(p, 'div', 'tb-category', '仅显示尚未排入今日执行、且前置条件已满足的任务。')
    })
  }
  targets(bar) {
    const tray = el(bar, 'div', 'tb-targets')
    el(tray, 'span', 'tb-invite', '拖到这里加入今日执行')
    for (const name of lanes) {
      const b = btn(tray, name, () => this.pick(name), '', 'tb-target')
      b.title = '拖入任务，或点击从任务池挑选'
      el(b, 'span', 'tb-count', String(this.queue(name).length))
      this.drop(
        b,
        (d) => this.canSchedule(d) && d.t.状态 !== name,
        (t) => this.schedule(t, name),
      )
    }
  }
  canSchedule({ kind, t }) {
    if (!kind.startsWith('child-') || t.状态 === DONE) return false
    const state = this.state(t)
    return state && !state.why && !state.skip
  }
  finish(t) {
    this.eligible(t)
    const save = async (结果) => {
      const waiting = this.tasks.filter((x) => x.状态 === POOL && this.state(x).why).map((x) => x.编号)
      await this.patch(t, {
        状态: DONE,
        结果,
        执行序: null,
        完成日: dateKey(new Date()),
        完成前进度: progress(t) || null,
        进度: 100,
      })
      const projected = this.tasks.map((x) => (x.编号 === t.编号 ? { ...x, 状态: DONE, 结果 } : x))
      const next = resolve(projected)
      const opened = projected.filter((x) => waiting.includes(x.编号) && !next(x).why && !next(x).skip)
      this.follow = opened.length ? { ids: opened.map((x) => x.编号) } : null
      this.render()
    }
    if (!t.选项) return save()
    dialog(this.app, t.标题, (p, close) => {
      el(p, 'p', '', '选择实际结果后，再解锁对应步骤。')
      for (const choice of t.选项)
        submit(p, choice, async () => {
          await save(choice)
          close()
        })
      btn(p, '还没有结论，放入等待中', async () => {
        await this.move(t, '等待中')
        close()
      })
    })
  }
  edit(t) {
    dialog(this.app, t.项目 || t.领域, (p, close) => {
      const name = field(p, '任务名称', null, t.标题)
      const priority = field(
        p,
        '优先级',
        levels.map((x) => [x, x]),
        this.priority(t),
      )
      const date = field(p, '截止日期（可留空）', null, t.截止)
      date.type = 'date'
      if (this.ready(t)) {
        const slider = field(p, '进度', null, String(progress(t)))
        slider.type = 'range'
        slider.min = 0
        slider.max = 100
        slider.step = 1
        slider.oninput = () => {
          slider.previousElementSibling.textContent = '进度 · ' + slider.value + '%'
        }
        slider.oninput()
      }
      submit(p, '保存', async () => {
        if (!name.value.trim()) throw Error('请填写任务名称')
        const slider = p.querySelector('input[type=range]')
        const value = Number(slider?.value)
        const delta = { 标题: name.value.trim(), 优先级: priority.value, 截止: date.value || null }
        if (slider && value < 100) delta.进度 = value || null
        await this.patch(t, delta)
        close()
        if (value === 100) await this.finish(this.tasks.find((x) => x.编号 === t.编号) || t)
      })
      btn(p, '打开原笔记与参考资料', () => {
        close()
        return this.openNote(t)
      })
    })
  }
  async saveLinks(changes, undo = false, message = null) {
    if (!changes.size) return
    if (this.saving) throw Error('正在保存上一次改动')
    const inverse = new Map()
    this.saving = true
    this.root.setAttribute('aria-busy', 'true')
    try {
      for (const [t, delta] of changes) {
        await this.patch(t, delta, true)
        const saved = { ...t }
        for (const [k, v] of Object.entries(delta)) {
          if (v == null) delete saved[k]
          else saved[k] = v
        }
        inverse.set(saved, Object.fromEntries(Object.keys(delta).map((k) => [k, t[k]])))
      }
      this.undoLinks = undo || message ? null : new Map([...inverse].reverse())
      const linked = [...changes.values()].some((x) => '前置' in x)
      new Notice(message || (undo ? '已撤销' : linked ? '已更新前置关系' : '已调整显示顺序'), 2000)
    } catch (err) {
      let failed = false
      for (const [t, delta] of [...inverse].reverse()) {
        try {
          await this.patch(t, delta, true)
        } catch {
          failed = true
        }
      }
      if (failed)
        throw Error('部分笔记同时被修改，请检查「' + changes.keys().next().value.项目 + '」的前置关系')
      throw err
    } finally {
      this.saving = false
      this.root.removeAttribute('aria-busy')
      this.render()
    }
  }
  setParents(t, ids) {
    if (t.状态 === DONE || this.state(t)?.skip) throw Error('已结束的步骤不能修改依赖')
    if (!this.tasks.includes(t)) throw Error('内容已更新，请重新打开前置任务')
    if (same(list(t.前置), ids)) return
    const items = this.tasks.filter((x) => x.所属 === t.所属)
    const changes = new Map([[t, { 前置: ids.length ? ids : null }]])
    ordered(this.tasks, changes)
    const next = ordered(items, changes)
    next.forEach((x, i) => {
      if (items[i] !== x) changes.set(x, { ...changes.get(x), 池序: items[i].池序 })
    })
    return this.saveLinks(changes)
  }
  editParents(t) {
    dialog(this.app, '前置任务 · ' + t.标题, (p, close) => {
      el(p, 'p', '', '选中的任务都完成后才能开始。取消勾选可解除依赖。')
      const inputs = new Map()
      const current = list(t.前置)
      for (const x of this.tasks.filter(
        (x) => x !== t && (x.所属 === t.所属 || edges(t).includes(x.编号)),
      )) {
        const row = el(p, 'label', 'tb-dep-row')
        const box = el(row, 'input')
        box.type = 'checkbox'
        box.checked = current.includes(x.编号) || x.编号 === t.条件
        box.disabled = x.编号 === t.条件
        el(row, 'span', '', x.标题 + (box.disabled ? '（结果条件）' : ''))
        inputs.set(x.编号, box)
      }
      submit(p, '保存前置', async () => {
        const ids = current.filter((id) => !inputs.has(id) || inputs.get(id).checked)
        for (const [id, box] of inputs)
          if (box.checked && !box.disabled && !ids.includes(id)) ids.push(id)
        await this.setParents(t, ids)
        close()
      })
    })
  }
  dependencyButton(foot, t) {
    const count = edges(t).length
    const link = btn(foot, count ? '前置 ' + count : '＋ 前置', () => this.editParents(t), '', 'tb-dep')
    link.title = '拖另一张卡到这里，让本任务等它完成。点击可编辑前置'
    this.drop(
      link,
      (d) => d.kind.startsWith('child-') && d.t !== t,
      (from) => {
        if (edges(t).includes(from.编号)) return new Notice('已经是前置任务')
        return this.setParents(t, [...list(t.前置), from.编号])
      },
    )
  }
  drag(e, t, kind) {
    e.draggable = true
    e.ondragstart = (ev) => {
      ev.stopPropagation()
      if (this.saving || this.adjusting || ev.target.closest('input')) {
        ev.preventDefault()
        return
      }
      this.dragging = { t, kind }
      if (kind.startsWith('child-')) e.closest('.tb-group')?.classList.add('tb-edit-links')
      if (this.canSchedule(this.dragging)) this.root.dataset.drag = 'task'
      if (kind === 'queue') this.root.dataset.drag = 'queue'
      ev.dataTransfer.setData('text/plain', t.标题)
      ev.dataTransfer.effectAllowed = 'move'
      e.classList.add('tb-lift')
    }
  }
  endDrag() {
    this.root.ownerDocument.defaultView.clearInterval(this.scrollTimer)
    this.dragging = null
    this.root.querySelector('.tb-edit-links')?.classList.remove('tb-edit-links')
    delete this.root.dataset.drag
    this.root.querySelector('.tb-lift')?.classList.remove('tb-lift')
    this.clearDrop()
  }
  clearDrop() {
    this.root.querySelectorAll('[data-drop]').forEach((n) => delete n.dataset.drop)
  }
  drop(e, accept, move) {
    const accepts = (d, ev) =>
      accept(d) ||
      !!(
        e.tbOwner &&
        d.kind.startsWith('child-') &&
        d.t.所属 !== e.tbOwner.编号 &&
        !(e.tbOwner.solo && ev.target.closest('.tb-group'))
      )
    e.ondragover = (ev) => {
      if (!this.dragging || !accepts(this.dragging, ev)) return
      ev.stopPropagation()
      ev.preventDefault()
      this.clearDrop()
      const r = e.getBoundingClientRect()
      e.dataset.drop =
        !accept(this.dragging) || e.matches('.tb-lane,.tb-target,.tb-return,.tb-today,.tb-dep')
          ? 'lane'
          : ev.clientY > r.top + r.height / 2
            ? 'after'
            : 'before'
    }
    e.ondragleave = (ev) => {
      if (!e.contains(ev.relatedTarget)) delete e.dataset.drop
    }
    e.ondrop = run(async (ev) => {
      if (!this.dragging || !accepts(this.dragging, ev)) return
      ev.stopPropagation()
      ev.preventDefault()
      const { t } = this.dragging,
        after = e.dataset.drop === 'after'
      const transfer = !accept(this.dragging)
      this.endDrag()
      if (transfer) return this.relocate(t, e.tbOwner)
      await move(t, after)
    })
  }
  sortable(e, t, items, kind) {
    this.drag(e, t, kind)
    this.drop(
      e,
      (d) => d.kind === kind,
      (from, after) => {
        if (from === t) return
        if (kind.startsWith('child-')) {
          const changes = dependencyChanges(this.tasks, items, from, t, after, this.state)
          return this.saveLinks(changes)
        }
        return this.patch(from, { 池序: insertRank(items, from, t, after, '池序') })
      },
    )
  }
  card(p, t, mode) {
    const { done, why, skip } = this.state(t),
      pool = mode === 'pool',
      history = mode === 'history'
    const e = el(p, 'div', 'tb-card' + (done ? ' tb-finished' : '') + (skip || why ? ' tb-locked' : ''))
    e.dataset.priority = this.priority(t)
    e.oncontextmenu = (ev) => this.context(t, ev)
    if (pool) {
      if (!done && !skip) {
        const items = this.tasks.filter((x) => x.所属 === t.所属)
        this.sortable(e, t, items, 'child-' + t.所属)
      } else {
        e.draggable = true
        e.ondragstart = (ev) => {
          ev.stopPropagation()
          ev.preventDefault()
        }
      }
    } else if (!history) {
      this.drag(e, t, 'queue')
      this.drop(
        e,
        (d) => d.kind === 'queue',
        (from, after) => this.move(from, t.状态, t, after),
      )
    }
    if (!pool) el(e, 'div', 'tb-context', t.领域 + (t.项目 ? '  /  ' + t.项目 : ''))
    const row = el(e, 'div', 'tb-row')
    if (!done && !why && !skip) btn(row, '完成', () => this.finish(t), 'circle', 'tb-check')
    else setIcon(el(row, 'span', 'tb-symbol'), done ? 'check-circle-2' : skip ? 'minus-circle' : 'lock')
    this.inlineTitle(row, t)
    if (!history && !done && !skip) {
      const priority = btn(row, this.priority(t), (ev) => this.choosePriority(t, ev), '', 'tb-priority')
      priority.title = '调整优先级'
    }
    if (!history && !done && !skip && (pool || !why)) {
      const handle = el(row, 'span', 'tb-grip')
      handle.title = pool
        ? '上下拖动可重排同一条依赖链，拖到另一张卡的「前置」可加依赖'
        : '拖动调整顺序，拖到「领域任务池」可退回'
      setIcon(handle, 'grip-vertical')
    }
    const foot = el(e, 'div', 'tb-foot')
    if (why || skip) {
      const parents = edges(t).map((id) => this.tasks.find((x) => x.编号 === id))
      const missing = parents.filter((x) => !x || (!this.state(x).done && !this.state(x).skip))
      const text =
        parents.length > 1 && missing.length
          ? '还差 ' + missing.length + ' / ' + parents.length + ' 项前置'
          : why
      const info = el(foot, 'span', 'tb-why', skip ? '此分支无需办理' : text)
      info.title = missing.map((x) => x?.标题 || '缺少前置卡').join('、')
    }
    if (done && t.结果) el(foot, 'span', '', t.结果)
    if (!done && t.截止)
      el(foot, 'span', t.截止 < dateKey(new Date()) ? 'tb-late' : '', '截止 ' + t.截止)
    if (history) btn(foot, '撤回到任务池', () => this.move(t, POOL), 'undo-2')
    else if (pool) {
      if (!done && !skip && (edges(t).length || this.tasks.some((x) => x !== t && x.所属 === t.所属)))
        this.dependencyButton(foot, t)
      if (!why && !skip && !done && t.状态 === POOL) {
        btn(foot, '＋ 先做', () => this.schedule(t, '先做'), '', 'tb-now')
        btn(foot, '＋ 接下来', () => this.schedule(t, '接下来'), '', 'tb-next')
      } else if (lanes.includes(t.状态)) {
        el(foot, 'span', 'tb-state', '今日 · ' + t.状态)
        if (!why && !skip && t.状态 !== '先做')
          btn(foot, '转为先做', () => this.schedule(t, '先做'), '', 'tb-next')
        btn(foot, '移回任务池', () => this.schedule(t, POOL), 'undo-2')
      } else if (done) el(foot, 'span', 'tb-state', DONE)
    }
    if (!foot.childElementCount) foot.remove()
    if (!history && !done && !skip) this.taskMeter(e, t, !why)
  }
  execution(p) {
    const columns = el(p, 'div', 'tb-columns')
    lanes.forEach((name, i) => {
      const q = this.queue(name)
      const lane = el(columns, 'section', 'tb-lane')
      const head = el(lane, 'div', 'tb-head')
      el(head, 'strong', '', name)
      el(head, 'span', 'tb-count', String(q.length) + (i < 2 ? ' / ' + [1, 3][i] : ''))
      this.drop(
        lane,
        (d) => d.kind === 'queue',
        (t) => this.move(t, name),
      )
      q.forEach((t) => this.card(lane, t, 'queue'))
      if (!q.length) el(lane, 'div', 'tb-empty', i === 2 ? '等待回复的任务拖到这里' : '把任务拖到这里')
      btn(lane, '＋ 从任务池添加', () => this.pick(name), '', 'tb-pick')
    })
  }
  pool(p) {
    const hint = el(p.querySelector('.tb-bar'), 'div', 'tb-order-tip')
    el(hint, 'span', '', '同一条依赖链可上下换序。把 A 拖到 B 的「前置」，B 就要等 A 完成。')
    if (this.undoLinks)
      btn(hint, '撤销上次调整', () => this.saveLinks(this.undoLinks, true), '', 'tb-undo')
    const columns = el(p, 'div', 'tb-columns tb-areas')
    for (const area of this.domains) {
      const groups = this.projects
        .filter((t) => t.领域 === area)
        .sort((a, b) => Number(paused(a)) - Number(paused(b)))
      const solo = this.solo(area)
      const loose = this.childrenOf(solo).filter((t) => !this.state(t).done && !this.state(t).skip)
      if (!groups.length && !loose.length) continue
      const lane = el(columns, 'section', 'tb-lane')
      lane.style.setProperty('--area', colors[Math.max(0, areas.indexOf(area))])
      const heading = el(lane, 'div', 'tb-head')
      el(heading, 'strong', '', area)
      btn(heading, '新增独立任务或项目', () => this.add(null, area), 'plus')
      lane.tbOwner = solo
      this.drop(
        lane,
        () => false,
        () => {},
      )
      for (const t of loose) this.card(lane, t, 'pool')
      for (const group of groups) {
        const items = this.childrenOf(group)
        const valid = items.filter((t) => !this.state(t).skip)
        const num = valid.filter((t) => this.state(t).done).length
        const box = el(lane, 'div', 'tb-group')
        if (!paused(group)) {
          box.tbOwner = group
          this.sortable(
            box,
            group,
            groups.filter((g) => !paused(g)),
            'group-' + area,
          )
        }
        const head = el(box, 'div', 'tb-project')
        head.oncontextmenu = (ev) => this.projectMenu(group, ev)
        if (paused(group)) {
          box.classList.add('tb-paused')
          el(head, 'strong', '', group.标题)
          btn(head, '恢复', () => this.pauseProject(group, null))
          el(
            box,
            'div',
            'tb-summary',
            group.暂缓至 === FOREVER ? '无限期暂缓' : '暂缓至 ' + group.暂缓至,
          )
          continue
        }
        const collapsed = this.folded.has(group.编号)
        btn(
          head,
          collapsed ? '展开' : '收起',
          () => {
            this.fold(group, !collapsed)
            this.render()
          },
          collapsed ? 'chevron-right' : 'chevron-down',
        )
        btn(head, group.标题, () => this.openNote(group), '', 'tb-title')
        el(head, 'span', 'tb-count', group.类型 === '项目' ? num + '/' + valid.length : group.类型)
        btn(head, '项目设置', (ev) => this.projectMenu(group, ev), 'ellipsis', 'tb-gear')
        if (group.类型 === '项目') this.projectMeter(box, valid)
        if (collapsed) {
          this.preview(box, group, valid, num)
          continue
        }
        const past = items.filter((t) => this.state(t).done || this.state(t).skip)
        const show = this.showPast.has(group.编号)
        let phase
        for (const child of items) {
          if (!show && past.includes(child)) continue
          const key = child.批次 || child.阶段
          if (child.阶段 && phase !== key) {
            el(box, 'div', 'tb-phase', child.阶段)
            if (child.批次)
              this.projectMeter(
                box,
                valid.filter((x) => x.批次 === child.批次),
              )
          }
          phase = key
          this.card(box, child, 'pool')
        }
        if (past.length)
          btn(
            box,
            show
              ? '收起已结束步骤'
              : '已完成 ' +
                  num +
                  (past.length > num ? ' · 无需办理 ' + (past.length - num) : '') +
                  '  ›',
            () => {
              if (show) this.showPast.delete(group.编号)
              else this.showPast.add(group.编号)
              this.render()
            },
            '',
            'tb-past',
          )
        if (group.步骤模板) btn(box, '＋ 按模板新建一次', () => this.startRun(group), '', 'tb-more')
        btn(
          box,
          group.类型 === '持续' && !group.步骤模板 ? '＋ 新一次' : '＋ 子任务',
          () => this.add(group),
          '',
          'tb-more',
        )
      }
    }
  }
  history(p) {
    const completed = this.tasks.filter((t) => this.state(t).done)
    completed.sort((a, b) => String(b.完成日 || '').localeCompare(String(a.完成日 || '')))
    if (!completed.length) el(p, 'div', 'tb-empty', '完成的任务会留在这里')
    const wrap = el(p, 'div', 'tb-history')
    let last
    for (const t of completed) {
      const date = t.完成日 || '完成日期未记录'
      if (date !== last) el(wrap, 'strong', 'tb-phase', date)
      last = date
      this.card(wrap, t, 'history')
    }
  }
  render(reset = false) {
    const prev = this.root.querySelector('.tb-columns')
    const x = reset ? 0 : prev?.scrollLeft || 0,
      y = reset ? 0 : this.root.scrollTop
    const hadFocus =
      this.root.ownerDocument.activeElement === this.root.querySelector('.tb-capture input')
    this.root.replaceChildren()
    this.endDrag()
    const bar = el(this.root, 'div', 'tb-bar')
    const nav = el(bar, 'div', 'tb-nav')
    ;['今日执行', '领域任务池', '完成记录'].forEach((label, i) => {
      const b = btn(nav, label, () => {
        this.tab = i
        this.render(true)
      })
      b.setAttribute('aria-pressed', String(this.tab === i))
      if (i === 0 && this.tab === 1) {
        b.classList.add('tb-today')
        b.title = '点击查看今日执行，拖入卡片加入「先做」'
        this.drop(
          b,
          (d) => this.canSchedule(d) && d.t.状态 !== '先做',
          (t) => this.schedule(t, '先做'),
        )
      }
      if (i === 1 && this.tab === 0) {
        b.classList.add('tb-return')
        this.drop(
          b,
          (d) => d.kind === 'queue',
          (t) => this.schedule(t, POOL),
        )
      }
    })
    btn(nav, '新增任务', () => this.add(), 'plus', 'tb-add')
    if (this.tab !== 2) this.capture(bar)
    this.nextSteps(bar)
    if (this.tab === 0) this.execution(this.root)
    else if (this.tab === 1) {
      this.targets(bar)
      this.pool(this.root)
    } else this.history(this.root)
    const next = this.root.querySelector('.tb-columns')
    if (next) next.scrollLeft = x
    this.root.scrollTop = y
    if (hadFocus) this.root.querySelector('.tb-capture input')?.focus({ preventScroll: true })
  }
}
module.exports = class extends Plugin {
  onload() {
    let busy = false
    const refresh = async () => {
      if (busy) return
      busy = true
      try {
        await checkCycles(this.app)
      } catch (e) {
        console.error('检查周期任务失败', e)
        new Notice('检查周期任务失败，请查看任务卡设置')
      } finally {
        busy = false
      }
    }
    this.app.workspace.onLayoutReady(refresh)
    this.registerInterval(window.setInterval(refresh, 5 * 60 * 1000))
    this.addCommand({
      id: 'open-task-board',
      name: 'Open or create task board / 打开或创建任务看板',
      callback: run(() => openBoard(this.app)),
    })
    this.registerBasesView(TYPE, {
      name: '个人任务看板',
      icon: 'lucide-columns-3',
      factory: (controller, el) => new TaskBoard(controller, el),
    })
  }
}
