# Copy to LLM

Copy code with file references for AI context.

## Commands

| Command | Default shortcut | Output |
|---|---|---|
| Copy with Reference | `Cmd+Shift+C` | `` `symbol` (path/file.py:42) `` |
| Rich Copy with Reference | right-click menu | + hover type info, enclosing scope, context lines |

## Settings

| Setting | Default | Description |
|---|---|---|
| `copyToLLM.followDefinition` | `false` | Jump to the definition location instead of the usage site |
| `copyToLLM.useRelativePath` | `true` | Use workspace-relative paths |
| `copyToLLM.contextLines` | `0` | Surrounding lines to include in rich copy |
