// In-memory adapter: tests must never touch a user's vault.
const { readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const { JSDOM } = require('jsdom')
const yaml = require('js-yaml')
const base = 'TaskBoard/Board.base'
const cards = 'TaskBoard/Cards'
const examples = join(__dirname, '../examples')
const pluginSource = readFileSync(join(__dirname, '../main.js'), 'utf8')
function fixture({ blank = false, language = 'zh' } = {}) {
  const { window } = new JSDOM('<main></main>')
  const root = window.document.querySelector('main')
  const files = new Map()
  const folders = new Set()
  const store = new Map()
  let factory, command, board, opened, openDialog
  const notices = []
  let commandName, viewName, menu, dialogTitle
  function refresh() {
    if (!board) return
    board.data = {
      data: [...files.keys()]
        .filter((p) => p.endsWith('.md'))
        .map((path) => ({ file: { path, extension: 'md' } })),
    }
    board.onDataUpdated()
  }
  function fileAt(path) {
    if (folders.has(path))
      return { path, children: [...files.keys()].filter((p) => p.startsWith(path + '/')).map(fileAt) }
    if (files.has(path)) return { path, extension: path.split('.').at(-1) }
  }
  const app = {
    workspace: {
      onLayoutReady() {},
      openLinkText(path) {
        opened = path
      },
    },
    loadLocalStorage: (k) => store.get(k),
    saveLocalStorage: (k, v) => store.set(k, v),
    metadataCache: {
      getFileCache: (f) => ({ frontmatter: yaml.load(files.get(f.path).split('---')[1]) }),
    },
    fileManager: {
      async processFrontMatter(file, change) {
        const source = files.get(file.path).split('---')
        const fields = yaml.load(source[1])
        change(fields)
        source[1] = '\n' + yaml.dump(fields)
        files.set(file.path, source.join('---'))
        refresh()
      },
    },
    vault: {
      getAbstractFileByPath: fileAt,
      async createFolder(p) {
        folders.add(p)
      },
      async create(p, s) {
        if (files.has(p)) throw Error('duplicate: ' + p)
        files.set(p, s)
        refresh()
        return fileAt(p)
      },
      async process(f, fn) {
        files.set(f.path, fn(files.get(f.path)))
        refresh()
      },
      async read(f) {
        return files.get(f.path)
      },
    },
  }
  if (!blank) {
    folders.add('TaskBoard')
    folders.add(cards)
    files.set(base, readFileSync(join(examples, base), 'utf8'))
    for (const name of readdirSync(join(examples, cards)).filter((name) => name.endsWith('.md'))) {
      files.set(cards + '/' + name, readFileSync(join(examples, cards, name), 'utf8'))
    }
  }
  const obsidian = {
    getLanguage: () => language,
    Menu: class {
      items = []
      addSeparator() {}
      addItem(setup) {
        const item = {
          setTitle(text) {
            this.title = text
            return this
          },
          setIcon() {
            return this
          },
          setChecked(flag) {
            this.checked = flag
            return this
          },
          onClick(fn) {
            this.click = fn
            return this
          },
        }
        setup(item)
        this.items.push(item)
      }
      showAtMouseEvent() {
        menu = this.items
      }
    },
    Plugin: class {
      app = app
      registerInterval(id) {
        window.clearInterval(id)
      }
      registerBasesView(type, options) {
        viewName = options.name
        factory = options.factory
      }
      addCommand(options) {
        commandName = options.name
        command = options.callback
      }
    },
    BasesView: class {
      app = app
    },
    Notice: class {
      constructor(message) {
        notices.push(message)
      }
    },
    Modal: class {
      titleEl = window.document.createElement('div')
      contentEl = window.document.createElement('div')
      open() {
        dialogTitle = this.titleEl.textContent
        openDialog = this.contentEl
      }
      close() {
        openDialog = null
      }
    },
    parseYaml: yaml.load,
    stringifyYaml: yaml.dump,
    setIcon(node, name) {
      node.textContent =
        {
          circle: '○',
          'grip-vertical': '⠿',
          plus: '+',
          'corner-down-left': '↵',
          'arrow-up': '↑',
          'arrow-down': '↓',
          ellipsis: '…',
          'chevron-right': '›',
          'chevron-down': '⌄',
          'check-circle-2': '✓',
          lock: '▣',
        }[name] || ''
    },
  }
  const entry = {}
  new Function('module', 'require', 'window', pluginSource)(
    entry,
    (id) => {
      if (id !== 'obsidian') throw Error('Unexpected import: ' + id)
      return obsidian
    },
    window,
  )
  new entry.exports().onload()
  board = factory({}, root)
  refresh()
  return {
    board,
    root,
    files,
    folders,
    command,
    window,
    notices,
    refresh,
    base,
    commandName,
    viewName,
    get menu() {
      return menu
    },
    get dialogTitle() {
      return dialogTitle
    },
    setLanguage(value) {
      language = value
      refresh()
    },
    get opened() {
      return opened
    },
    get dialog() {
      return openDialog
    },
    task: (id) => board.tasks.find((t) => t.编号 === id),
    choose: async (label) => {
      const button = [...openDialog.querySelectorAll('button')].find((b) => b.textContent === label)
      await button.onclick()
    },
  }
}
module.exports = { fixture }
