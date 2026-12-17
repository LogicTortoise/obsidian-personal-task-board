# Personal Task Board for Obsidian

**Collect work by project, drag a few cards into today's queue, and edit the same Markdown notes by hand or with an AI assistant.** Built on [Obsidian Bases](https://help.obsidian.md/bases), this plugin addresses a limitation of single-board workflows. A project needs a dependency order. Your day needs a working order across several projects. Here you can change either one independently.

[简体中文](README.md) · [Download](https://github.com/LogicTortoise/obsidian-personal-task-board/releases/latest) · [Fictional examples](examples/TaskBoard)

![Today view with three execution lanes and progress on individual cards](docs/today-en.png)

For example, a museum rehearsal depends on labels, lights and a display case. Today you might proofread a label and then choose paper for a lantern workshop. Dragging the label into today's queue keeps it in the museum project. Open the note to add a proofreading comment, or ask your AI assistant to update progress to 45%. Both edits belong to the same card.

## Install and open your first board

1. Enable **Bases** under **Settings → Core plugins**. The plugin follows the Obsidian interface language. Chinese locales use Simplified Chinese. All other locales use English.
2. Download `personal-task-board.zip` from [Releases](https://github.com/LogicTortoise/obsidian-personal-task-board/releases/latest). Extract it into your vault's `.obsidian/plugins/` directory. Check that `.obsidian/plugins/personal-task-board/manifest.json` sits alongside `main.js` and `styles.css`.
3. Reload Obsidian and enable **Personal Task Board** in **Community plugins**.
4. Run **Open or create task board** in the command palette. On first use it creates `TaskBoard/Board.base` and an empty `TaskBoard/Cards/` folder. Running it again opens your existing board.
5. Type a task at the top and press Enter to capture it in the inbox. Use the top-right **＋** and select **＋ New project** at the bottom of the project list to create a project with its first step.

To explore the sample board, use a **fresh test vault**. Copy the entire [TaskBoard folder](examples/TaskBoard) to its root, or extract the release's `examples.zip` there. Open `TaskBoard/Board.base`. The examples use the same paths as a live board, so take care to avoid overwriting existing notes.

After changing the language in Obsidian, reload when prompted. The board, commands, dialogs and menus follow the new language. Existing view names, task titles, note bodies and custom outcomes stay as written. Both interfaces use the same Chinese YAML keys and status values so scripts and AI tools can keep using one format.

## Today and priority

**In progress** is your current focus. Aim for one task. Drag tasks in **Queued** into the order you plan to tackle them. Start with three. **Waiting** holds work that needs a reply or an external condition. These counts are suggestions. You choose what to start when you finish a task.

**Priority is an optional color marker for importance.** Click the priority badge in Projects to change it. Today shows only the color. You can still right-click a card to change its priority. Lighting may be a high priority, but the venue is closed. Leave the card in Waiting and proofread a label now. Changing priority never reorders the queue, and dragging never changes priority.

## What dragging changes

| Action | Result |
| --- | --- |
| Drag a card from Projects to In progress, Queued or Waiting | Schedule the task while keeping its place in its project |
| Drag up, down or across in Today | Reorder the queue or change lanes. Drop on the Projects tab to unschedule |
| Reorder a linear chain inside a project | Update prerequisites. Reordering parallel cards changes display order only |
| Drop A on B's Prerequisites button | B waits for A. Repeat to add more prerequisites, or click the button to remove one |
| Hover over the lower edge of a card and drag the slider | Set progress. Zero hides the bar and 100% starts the completion flow |
| Double-click the title or right-click a card | Rename inline, or edit priority, recurrence, project and due date |

![Projects view with progress and parallel next steps on collapsed projects](docs/projects-en.png)

Projects start collapsed. Use the chevron to expand one or the **…** menu to snooze it or set up a template. Pink, apricot, mint and lavender indicate high, medium, low and unset priority. When a task unlocks more steps, you can add them to Queued or leave them in the pool. **History** shows completion history.

## Four scenarios to try

| Scenario | Action | Expected result |
| --- | --- | --- |
| [Lunar museum](examples/TaskBoard/Cards/rehearsal.md) | The case is ready. Finish the label and lighting tasks in either order | The rehearsal unlocks once all three are done |
| [Cloud post office](examples/TaskBoard/Cards/flight.md) | Finish the test flight and choose 顺利降落 (landed safely) | Stamp the letter, skip the ballast adjustment and archive the flight log |
| [Lantern workshop](examples/TaskBoard/Cards/lantern.md) | From **…**, select **Start from template** and name a run | Draw a pattern and choose paper in parallel. Assembly waits for both. The final step is optional |
| [Robot badge](examples/TaskBoard/Cards/badge.md) | Drag the standalone inbox task directly to In progress | Work can start without creating a project |

The sample task titles and outcomes are written in Chinese and stay in Chinese in both interfaces. The previews use the plugin's view code with fictional data in a local renderer. Icons, spacing and fonts may differ in your theme.

## Switch between the board, text and AI

Right-click a card and select **Open task note**. Edit its body or properties, then return to `Board.base`. The **All tasks** (全部任务 in the sample board) table also exposes the underlying properties. Here is the [museum label card](examples/TaskBoard/Cards/labels.md).

```yaml
---
类型: 任务
编号: labels
标题: 校对月海展签
领域: 展览
所属: lunar-museum
项目: 月球博物馆 · 夜场首展
状态: 先做
池序: 100
执行序: 100
优先级: 高
进度: 45
---
```

- Keep the unique string ID (`编号`) stable when editing a title (`标题`). Project types are `项目` and `持续`. The owner field (`所属`) points to a project ID. Standalone cards use `solo:` followed by their area name.
- Status (`状态`) accepts `任务池` (pool), `先做` (In progress), `接下来` (Queued), `等待中` (waiting) or `已完成` (done). Project order (`池序`) and execution order (`执行序`) are independent ascending numbers.
- `前置: [labels, lights, meteor]` requires all three prerequisites. Conditional paths also check the result of a decision. Use the board for completion, undo and dependency edits so the related fields stay consistent.

Try this prompt with an assistant you have authorized to edit local files.

> Inside TaskBoard/Cards/ only, find the remaining prerequisites of task rehearsal and list the steps that can run in parallel. Then change only the 进度 field of task labels to 60. Preserve IDs, project membership, ranks, dependencies and note bodies. Show the diff.

## Architecture and limitations

- **Obsidian Bases** supplies the query and custom view. JavaScript, the Obsidian API and CSS handle interaction. No other community plugin is required at runtime.
- **Markdown and YAML** hold the tasks and projects in `TaskBoard/Cards/`. Direct edits bypass some UI checks. Avoid concurrent edits to the same note.
- **Local operation**. The plugin makes no model calls, uploads no notes and starts no external service. Bring your own AI assistant. Recurrence checks run while the vault is open and skip new instances if an earlier one is unfinished.
- **One board per vault**. Other builds using the same `personal-task-board` ID share the plugin directory. Back up the old plugin and its data before upgrading. There is no automatic migration from other boards.

The source files run directly. For development, use Node.js 20 or newer and run `npm ci` followed by `npm test`. Tests use a mock vault in memory.
