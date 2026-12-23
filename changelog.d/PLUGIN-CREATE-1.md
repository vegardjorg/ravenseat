Added: `ravenseat plugins new <name> --event <event>` makes a plugin that works as it is, with a text to give Claude, and `ravenseat plugins test <name>` runs one plugin with a sample.
Added: a plugin finds its own folder in `RAVENSEAT_PLUGIN_DIR`, and the plugin list names the powers it has.
Fixed: `plugins update` names every power any entry of the plugin keeps, and `disable` also takes entries written with the full path or in another case.
