Added: the plugin `linear` turns a Linear issue with a label into a proposed task that you accept, and moves the issue to in progress, done or cancelled with the task. A proposal you turn down leaves its issue as it is.
Changed: a proposal from a plugin is never accepted automatically, also when your rules for automatic acceptance fit it. The same holds for a task it is packed or folded into, and for imported GitHub issues there.
Changed: `linear-sync` 1.2.0 makes no issue for a task the plugin `linear` imported, and a warning shows when both are on.
