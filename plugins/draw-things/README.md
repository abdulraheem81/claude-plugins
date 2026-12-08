# Draw Things plugin

Generate images on your Mac with the Draw Things app, straight from Claude, and get the results back.

## What it does

- Sends prompts to Draw Things through its local HTTP API. Nothing leaves your Mac.
- Saves every image full size as PNG in `~/Pictures/DrawThings`.
- Shows a preview of each image in the chat.
- Batches many prompts in one go and tracks progress while they render.
- Lists and shows images you've already generated.

## Setup

1. In **Draw Things**, open **Settings**, turn on **API Server**, set the protocol to **HTTP** and the port to **7860**.
2. Load the model and settings you want in Draw Things. The plugin generates with whatever the app currently has set (model, size, steps, sampler, LoRAs, upscaler).
3. Install this plugin in the Claude desktop app. It needs **Node.js 18+** on your Mac (`node` on your PATH).

## Settings

These are set in `.mcp.json` under `env`:

| Variable | Default | Meaning |
|----------|---------|---------|
| `DRAW_THINGS_URL` | `http://127.0.0.1:7860` | Where the Draw Things API listens |
| `DRAW_THINGS_OUTPUT_DIR` | `~/Pictures/DrawThings` | Where images are saved |
| `DRAW_THINGS_WAIT_SECONDS` | `45` | How long a call waits before returning a job id |
| `DRAW_THINGS_PREVIEW_PX` | `768` | Longest side of in-chat previews |

If the connector doesn't start because `node` isn't found (common with nvm), replace `"command": "node"` in `.mcp.json` with the full path from `which node`.

## Tools

`drawthings_status`, `drawthings_generate`, `drawthings_generate_batch`, `drawthings_job_status`, `drawthings_list_images`, `drawthings_get_image`.

## Install

```
/plugin marketplace add abdulraheem81/claude-plugins
/plugin install draw-things@abdulraheem81-plugins
```
