# claude-plugins

Claude plugins for generating images locally on a Mac.

| Plugin | What it does |
|--------|--------------|
| [draw-things](plugins/draw-things) | Generates with the [Draw Things](https://drawthings.ai) app through its local HTTP API. Saves full-size PNGs to `~/Pictures/DrawThings`. |
| [image-playground](plugins/image-playground) | Generates with Apple's Image Playground (Apple Intelligence) through a Shortcuts shortcut. Saves images to `~/Pictures/ImagePlayground`. |

Both plugins support single images, batches of prompts with progress tracking, listing saved images, and showing previews in the chat. Each needs Node.js 18+ on the Mac. See each plugin's README for setup.

## Install

In Claude Code:

```
/plugin marketplace add abdulraheem81/claude-plugins
/plugin install draw-things@abdulraheem81-plugins
/plugin install image-playground@abdulraheem81-plugins
```

In the Claude desktop app, you can also install either plugin from its `.plugin` file.
