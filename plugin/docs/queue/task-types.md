# Make your own task type

A task type says who builds a task, who reviews it and which checks run. Four are built in: `K`, `U`, `D` and `D+`. Your own
builds on one of them, and you set only what is to be different. Without a type of your own nothing changes.

## On the board

1. Open Settings and find **Task types** under Run & Cost. The four built-in types are first, with what they use now.
2. Choose **Make a task type**, or **Copy** on one that is close to what you want.
3. Give it a name and a base. That is enough to save it.
4. Set what differs. A field you leave empty is as the base has it.
   - **Who builds:** client, model and effort. The form names the company that gets the code.
   - **Instruction for the builder:** added to the mission of each task of the type.
   - **Reviews:** without a step, the reviewers of the base. With steps, those and no others of the base; the form says which ones
     they replace. A step has a reviewer, and can have its own client, model and effort. Turn off "Can stop a merge" for one that
     only advises. To run one reviewer twice, for example on two clients, give the second step a name.
   - **Name to show, checks, and when it is chosen:** the commands to run, and the labels and files that give a new task this type.
   - **Make a task by itself:** after a merge or on a schedule, [see below](#make-a-task-by-itself).
5. Save. A value that cannot be used is named at its field, and nothing is saved until it is right.

Then choose the type in **Add task**, or in **Edit** on a task that has not started. In Edit the class follows the type's base; you can
set another one after that, and the class you see is the one that is saved. The card shows the type, and the Filter menu can pick the
tasks that have it.

- **Turn off** keeps the type, and its tasks run as their class until you turn it on. This is saved in queue.json; the rest is in
  queue.config.json.
- **Delete** says how many open tasks use the type. They stay in the queue and run as their class.
- If someone else changed the type after you opened it, your save is refused and says so. What you typed stays in the form
  until you choose **Discard changes**, which shows the type as it is now.
- A type that a plugin brings is in the list with the name of the plugin. You can turn it off, or copy it and change the copy.

## Make a task by itself

A type can make a task of its own after a merge or on a schedule. It makes none until you add a trigger.

1. Open the form of the type, find **Make a task by itself** and choose **Add a trigger**.
2. Choose **After a merge**, and name files if only some changes count. Or choose **On a schedule** and how often, such as `12h` or `7d`.
3. Give the task a title, and say what it is to do.
4. Save. The task is a proposal that waits for your yes. Turn on **Start it by itself** if you want it approved at once.

- A schedule is looked at in the pulse, so the task is made at the next pulse after it is due and only while Ravenseat runs. After a long
  pause you get one task, not one for each time that was missed. A new schedule counts from the first pulse that sees it.
- After a merge means one that Ravenseat made. Merges from before the trigger was added do not count.
- Each trigger has at most one open task. Merges that come meanwhile are named together in the next one.
- All triggers together make at most 3 tasks a day. The rest is made the next day.
- A task that a trigger made, and what comes from it, sets off no trigger. What comes from it is a proposal, a fix, a rest, a pack, a
  review rest, a gate, a fix of a red check on its merge, or a task of a plan it reported.
- **Start it by itself** counts only when you save the type here. Written in the file by hand or by an agent, or when anything in the type
  is changed there later, the task is a proposal until you choose **Change** and **Save**. A type from a plugin only makes proposals.
- A task that started by itself is in `ravenseat proposals log`. `ravenseat proposals undo <id>` makes it a proposal again if no agent has
  started it.
- The type shows when each trigger made a task last, which one, and if it is still open.
- A type that is turned off makes no task. Turned on again, it counts from then.
- What is remembered is in `type-triggers.json` in the data folder. If that file is damaged, no task is made and the pulse says so.

## A reviewer of your own

**Make a new reviewer**, under the types, takes a name and a text about what to look for. It becomes an agent file in
`.claude/agents`, and it is off. Ask in the chat to have it reviewed and approved. Until then a step that names it is left out, and
the form says so. The approval is for the file as it is: when the file changes, it must be approved again.

## Example 1: only another model

Small text changes on a cheaper model, with everything else as `K`. In the form: the name `texts`, the base `K`, and a model.

```json
"taskTypes": { "texts": { "base": "K", "build": { "model": "haiku" } } }
```

## Example 2: payments, read by two companies

The strictest class, an instruction, and two reviewers on two clients. The second only advises. A new task that touches `src/pay/`
gets the type by itself, unless its own class is of another kind.

```json
"taskTypes": { "payments": {
  "label": "Payments",
  "base": "D+",
  "mission": "Check currency rounding. Never log card data.",
  "reviews": [
    { "role": "reviewer", "client": "codex", "effort": "high" },
    { "role": "reviewer-tests", "client": "opencode", "blocks": false }
  ],
  "match": { "paths": ["src/pay/**"] }
} }
```

A client you name gets the code, so choose only companies that may have it. A change to a security path still gets
`reviewer-security`, and that one can always stop the merge.

All the rules, and what happens when something in a type is wrong: [your own task types](configuration.md#your-own-task-types).
