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
