---
name: draw-things
description: Generate images locally with the Draw Things app on the user's Mac and fetch the saved results. Use when the user asks to "generate an image", "make pictures with Draw Things", "render these prompts", "batch generate images", "show my Draw Things images", or wants several prompt ideas turned into images.
---

# Draw Things image generation

The `draw-things` connector in this plugin runs on the user's Mac and talks to the Draw Things app's local HTTP API. Every image is saved full size as a PNG in the output folder (default `~/Pictures/DrawThings`). Tool results bring back a JPEG preview of each image, plus the full-size file's path.

## Tools

| Tool | Use it to |
|------|-----------|
| `drawthings_status` | Check that the API is on and see the model, size, steps and LoRAs loaded in the app |
| `drawthings_generate` | Make one image from one prompt |
| `drawthings_generate_batch` | Queue many prompts in one call; they render one after another |
| `drawthings_job_status` | Wait for a running job and collect previews as images finish |
| `drawthings_list_images` | List saved images, newest first |
| `drawthings_get_image` | Show a saved image as a preview in the chat |

## Workflow

1. On the first request in a conversation, call `drawthings_status`. If it says Draw Things is unreachable, tell the user how to turn on the API server (see Troubleshooting) and stop.
2. For two or more images, use `drawthings_generate_batch` rather than repeated single calls. Give each item a short `name` (2–4 words) so the file names are readable.
3. Renders take roughly 30 seconds to 4 minutes each, depending on the model and upscaler. When a result comes back with status `running` or `queued`, keep calling `drawthings_job_status` with the `job_id` until status is `done`. Each call returns previews of the images that finished since the last call. While polling, tell the user progress briefly (e.g. "3 of 5 done"), not after every call.
4. When finished, list what was made with one line per image and say where the full-size files are. The previews in the tool results are what the user sees in the chat; do not claim to have sent full-resolution files.
5. Generation uses the model, size, steps, sampler and upscaler currently set in the Draw Things app. To change any of these, the user changes them in the app; mention this if they ask for a different size or style of model.

## Writing prompts

When the user asks Claude to come up with prompts, write varied, concrete prompts: a subject, a setting, lighting, and a medium or camera style (e.g. "wildlife telephoto photography", "oil painting", "cinematic film still"). Name specific places or architectural styles explicitly. A vague prompt like "old market" drifts toward generic European scenes. Avoid asking for readable text in the image; models usually garble lettering.

## Troubleshooting

- **Cannot reach Draw Things**: In Draw Things, open Settings, turn on **API Server**, set protocol to **HTTP**, port **7860**, and keep the app open.
- **Very slow or huge files** (e.g. 2560×3328, ~10 MB): the app's upscaler is on. Suggest turning it off in Draw Things for faster drafts.
- **No previews, only paths**: previews need macOS `sips`. The files are still saved.
- **Job id not found**: jobs live only while the connector is running. Use `drawthings_list_images` to find saved files.
