const { test } = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./fixture.cjs')
function setup(t, options) {
  const f = fixture(options)
  t.after(() => f.window.close())
  return f
}
test('first run creates only an empty workspace; opening it again preserves edits', async (t) => {
  const f = setup(t, { blank: true })
  await f.command()
  assert.equal(f.opened, f.base)
  assert.equal(f.files.size, 1)
  assert.equal(f.files.get(f.base), setup(t).files.get(f.base))
  f.files.set(f.base, 'custom base')
  await f.command()
  assert.equal(f.files.get(f.base), 'custom base')
  assert.deepEqual([...f.folders], ['TaskBoard', 'TaskBoard/Cards'])
})
test('mock data has unique IDs, valid parents, and no missing dependencies', (t) => {
  const { board } = setup(t)
  const ids = new Set(board.rows.map((t) => t.编号))
  assert.equal(ids.size, board.rows.length)
  assert.equal(board.tasks.length, 10)
  for (const card of board.tasks) {
    assert.ok(board.owner(card.所属))
    for (const parent of card.前置 || []) assert.ok(ids.has(parent))
  }
})
test('drag and drop writes queue order to the same Markdown note', async (t) => {
  const f = setup(t)
  const { board, window, root, files } = f
  const source = root.querySelectorAll('.tb-lane')[1].querySelectorAll('.tb-card')[1]
  const target = root.querySelector('.tb-lane')
  const dataTransfer = { setData() {} }
  for (const [event, element] of [
    ['dragstart', source],
    ['dragover', target],
    ['drop', target],
    ['dragend', source],
  ]) {
    const e = new window.Event(event, { bubbles: true, cancelable: true })
    Object.assign(e, { dataTransfer, clientY: 0 })
    element.dispatchEvent(e)
  }
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(
    board.queue('先做').map((t) => t.编号),
    ['labels', 'paper'],
  )
  assert.match(files.get('TaskBoard/Cards/paper.md'), /状态: 先做/)
  assert.equal(f.task('paper').所属, 'lantern')
  assert.equal(f.task('paper').进度, 25)
})
test('a fork rejoins only after all three prerequisites; progress survives undo', async (t) => {
  const { board, task } = setup(t)
  assert.equal(board.ready(task('rehearsal')), false)
  await board.finish(task('lights'))
  assert.equal(board.ready(task('rehearsal')), false)
  await board.finish(task('labels'))
  assert.equal(board.ready(task('rehearsal')), true)
  await board.move(task('labels'), '任务池')
  assert.equal(task('labels').进度, 45)
  assert.equal(board.ready(task('rehearsal')), false)
})
for (const [answer, active, skipped] of [
  ['顺利降落', 'stamp', 'balance'],
  ['需要调整', 'balance', 'stamp'],
]) {
  test('conditional result: ' + answer, async (t) => {
    const f = setup(t)
    f.board.finish(f.task('flight'))
    await f.choose(answer)
    assert(f.board.ready(f.task(active)))
    assert(f.board.state(f.task(skipped)).skip)
    assert(!f.board.state(f.task(skipped)).done)
    await f.board.finish(f.task(active))
    assert(f.board.ready(f.task('logbook')))
  })
}
test('a template run creates new parallel steps, then a join and a cycle guard', async (t) => {
  const { task, board } = setup(t)
  const project = board.owner('lantern')
  await board.createRun(project, '萤火河', project.步骤模板.join('\n'), true, '中')
  const batch = board.tasks.filter((t) => t.批次)
  assert.equal(batch.length, 5)
  assert.deepEqual(
    batch[2].前置,
    batch.slice(0, 2).map((t) => t.编号),
  )
  assert.throws(() => board.setParents(batch[0], [batch[2].编号]), /互相等待/)
  assert.equal(task('paper').进度, 25)
})

test('Obsidian language controls the board and commands, leaving all notes untouched', async (t) => {
  const f = setup(t, { language: 'en' })
  const saved = new Map(f.files)
  const lanes = () => [...f.root.querySelectorAll('.tb-head strong')].map((e) => e.textContent)
  assert.equal(f.viewName, 'Personal Task Board')
  assert.equal(f.commandName, 'Open or create task board')
  assert.deepEqual(lanes(), ['In progress', 'Queued', 'Waiting'])
  assert.match(f.root.textContent, /校对月海展签/)
  assert.match(f.root.querySelector('.tb-capture input').placeholder, /Inbox/)
  assert.match(f.root.querySelector('.tb-slider').getAttribute('aria-label'), /Adjust progress/)
  for (const lang of ['zh', 'zh-TW', 'zh_CN']) {
    f.setLanguage(lang)
    assert.deepEqual(lanes(), ['正在做', '待执行', '等待中'])
  }
  f.setLanguage('fr')
  assert.deepEqual(lanes(), ['In progress', 'Queued', 'Waiting'])
  assert.deepEqual(f.files, saved)
  const empty = setup(t, { language: 'en', blank: true })
  await empty.command()
  assert.match(empty.files.get(empty.base), /name: All tasks/)
  assert.match(empty.files.get(empty.base), /note.类型 == "任务"/)
})

test('priority changes color without moving tasks, and scheduling preserves priority', async (t) => {
  const f = setup(t, { language: 'en' })
  const { board, task } = f
  const order = () => board.queue('接下来').map((t) => t.编号)
  const before = order()
  const rank = task('paper').执行序
  board.choosePriority(task('paper'), {})
  assert.deepEqual(
    f.menu.map((x) => x.title),
    ['High priority', 'Medium priority', 'Low priority', 'No priority'],
  )
  await f.menu[0].click()
  assert.equal(task('paper').优先级, '高')
  assert.equal(task('paper').执行序, rank)
  assert.deepEqual(order(), before)
  assert.equal(
    f.root.querySelectorAll('.tb-lane')[1].querySelectorAll('.tb-card')[1].dataset.priority,
    '高',
  )
  await board.schedule(task('paper'), '先做')
  assert.equal(task('paper').优先级, '高')
  assert.equal(task('paper').状态, '先做')
  assert.match(f.notices.at(-1), /Added to Today · In progress/)
  f.setLanguage('zh')
  assert.equal(board.queue('先做').at(-1).编号, 'paper')
  assert.equal(task('paper').进度, 25)
})

test('English task forms show translated choices and write stable property values', async (t) => {
  const f = setup(t, { language: 'en', blank: true })
  await f.command()
  f.board.add()
  assert.equal(f.dialogTitle, 'New task')
  assert.doesNotMatch(f.dialog.textContent, /\p{Script=Han}/u)
  const selects = f.dialog.querySelectorAll('select')
  f.dialog.querySelector('input').value = 'Test a paper glider'
  selects[2].value = '中'
  selects[3].value = '每周'
  assert.equal(selects[3].selectedOptions[0].textContent, 'Weekly')
  await f.choose('Add to pool')
  const card = f.board.tasks[0]
  assert.equal(card.所属, 'solo:收集箱')
  assert.equal(card.重复, '每周')
  assert.equal(card.优先级, '中')
  assert.match(f.files.get(card.file.path), /Back to board/)
  f.board.pick('接下来')
  assert.match(f.dialogTitle, /Queued/)
  const search = f.dialog.querySelector('input')
  search.value = 'Inbox'
  search.oninput()
  const choice = f.dialog.querySelector('.tb-choice')
  assert.equal(choice.getAttribute('aria-label'), card.标题)
  await choice.onclick()
  f.setLanguage('zh')
  assert.equal(f.task(card.编号).状态, '接下来')
  assert.match(f.root.textContent, /Test a paper glider/)
})

test('localized dialogs, menus and validation preserve custom outcomes and finished steps', async (t) => {
  const f = setup(t, { language: 'en' })
  const { board, task } = f
  board.tab = 1
  board.folded.clear()
  board.showPast.add('lunar-museum')
  board.render()
  assert.match(f.root.textContent, /Waiting on 2 of 3 prerequisites/)
  assert.match(f.root.textContent, /Completed/)
  assert.doesNotMatch(f.root.textContent, /已完成|正在做|待执行|等待中|前置|未设/)
  const ev = { target: f.root, preventDefault() {}, stopPropagation() {} }
  board.context(task('paper'), ev)
  assert.ok(f.menu.some((x) => x.title === 'Open task note'))
  board.projectMenu(board.owner('lantern'), ev)
  assert.ok(f.menu.some((x) => x.title === 'Start from template'))
  assert.throws(() => board.setParents(task('lights'), ['rehearsal']), /depend on each other/)
  board.finish(task('flight'))
  assert.match(f.dialog.textContent, /Choose the outcome/)
  await f.choose('顺利降落')
  f.setLanguage('zh')
  assert.equal(task('flight').结果, '顺利降落')
  assert(board.ready(task('stamp')))
  assert(board.state(task('balance')).skip)
})

test('generated template choices translate but their dependency keys stay stable', async (t) => {
  const f = setup(t, { language: 'en' })
  const { board } = f
  await board.createRun(board.owner('lantern'), 'Trial', 'Inspect\nShip', true, '低')
  const [decision, last] = board.tasks.filter((t) => t.批次)
  board.finish(decision)
  await f.choose('Continue')
  f.setLanguage('zh')
  assert.equal(f.task(decision.编号).结果, '继续下一步')
  assert.ok(board.ready(f.task(last.编号)))
})

test('Today keeps priority colors and accessible descriptions, Projects keeps editable badges', async (t) => {
  const f = setup(t)
  const { root, board } = f
  const cards = () => [...root.querySelectorAll('.tb-card')]
  assert.deepEqual(
    cards().map((card) => card.dataset.priority),
    ['高', '中', '低', '中'],
  )
  assert.equal(root.querySelector('.tb-priority'), null)
  assert.equal(root.querySelector('.tb-card .tb-title').getAttribute('aria-description'), '高优先级')
  const first = cards()[0]
  first.dispatchEvent(new f.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  await f.menu.find((item) => item.title === '低优先级').click()
  assert.equal(cards()[0].dataset.priority, '低')
  assert.equal(root.querySelector('.tb-priority'), null)
  board.tab = 1
  board.folded.clear()
  board.render()
  assert.deepEqual(
    [...root.querySelectorAll('.tb-target')].map((b) => b.getAttribute('aria-label')),
    ['正在做', '待执行', '等待中'],
  )
  assert.match(root.querySelector('.tb-today').title, /正在做/)
  assert.equal(root.querySelector('.tb-now').textContent, '＋ 正在做')
  assert.equal(root.querySelector('.tb-next').textContent, '＋ 待执行')
  assert.match(root.textContent, /今日 · 正在做/)
  assert.doesNotMatch(root.textContent, /先做|接下来/)
  const badge = root.querySelector('.tb-card .tb-priority')
  await badge.onclick({})
  await f.menu.find((item) => item.title === '高优先级').click()
  assert.equal(f.task('badge').优先级, '高')
  f.setLanguage('en')
  assert.equal(root.querySelector('.tb-now').textContent, '＋ In progress')
  assert.equal(root.querySelector('.tb-next').textContent, '＋ Queued')
  await root.querySelector('.tb-next').onclick()
  assert.equal(f.task('badge').状态, '接下来')
  assert.match(f.notices.at(-1), /Today · Queued/)
  board.tab = 0
  board.render()
  assert.equal(root.querySelector('.tb-priority'), null)
  assert.equal(board.queue('接下来').at(-1).优先级, '高')
})
