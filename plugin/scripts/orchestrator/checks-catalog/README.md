# The suggestions on the Checks tab

Every suggestion on the Checks tab and in `ravenseat checks` is a file here. No suggestion is written in code.

- `categories.json`: the categories, in the order they show (`key`, `title`, `text`).
- `suggestions/<key>.md`: one suggestion. The file name is its key.
- `recipes.json`: per failure class and stack, what would guard a class the finding log keeps seeing. The card
  `ledger-recipes` shows the first recipe whose `when` holds. `when` uses the card conditions, `cards` names cards that
  already do the work, and `examples` (`hit`, `miss`: facts it must and must not hold for) are checked when it is read.
  See [Recipes](../../../docs/checks.md#recipes).

To change them for one project, without touching the plugin, use the same layout in `docs/queue/checks/`:

| You want to | Do this |
| --- | --- |
| Add a suggestion | Add `docs/queue/checks/suggestions/<key>.md` |
| Change one | Add a file with the same name; it replaces the plugin's |
| Remove one | Add a file with the same name holding only a header with `off: true` |
| Add or change a category | List it in `docs/queue/checks/categories.json` with the same or a new `key` |
| Remove a category and its suggestions | List its key with `"off": true` |
| Add, change or remove a recipe | List it in `docs/queue/checks/recipes.json`: a new id comes first, the same id replaces, `"off": true` removes |

## A template

```markdown
---
title: What the owner reads on the card
category: ci
priority: high
when: has-ci, not-in-ci:test
content_min: 30
why: One or two sentences, in plain words, on why this is worth doing.
---

## Investigate

What the agent finds out before anyone decides.

## Plan and build

What the plan covers, and what the build steps should and should not do.
```

`priority` is high, medium or low. `content_min` is the investigation's size in minutes. `also_task` names a task that does the
same work, so the card shows it as under way. Three kinds need no agent: `action: gates` sets the checks found as gates,
`action: packs` turns on the stack packs for the review signals (`ravenseat checks packs --apply`), and `action: ask` shows the text in its one section, `## Ask Claude`, for the owner to give Claude in their own session.
Use `ask` for a step a queue agent cannot take, such as the first commit (an agent's worktree is made from a commit).
`action: setting` with `setting: <key>` turns an opt-in check on (`ravenseat checks turn-on <suggestion>`, the card's "Turn on";
only the keys in `lib/optInChecks.js`). `important_when` raises the card to high while its conditions hold, which lights the
red marker until the gap is fixed or the card is set aside.

`when` says when the suggestion applies. Comma means all must hold, and `|` means at least one of those kinds.
`medium_when` raises a low card to medium while it holds, without the red marker. Every condition, with what it reads,
and every kind of check (`missing:`, `found:`, `not-in-ci:`, `none-in-ci:`) are listed in
[plugin/docs/checks.md](../../../docs/checks.md#conditions), generated from the code with `npm run docs:checks`. The
same page has a table of every card here: run `npm run docs:checks` after adding or changing one
(`npm run docs:checks -- --check` says whether the page is out of date).

A file with a mistake is left out, and `ravenseat checks` and the tab say what is wrong with it.
