---
name: image-playground
description: Generate images with Apple's Image Playground (Apple Intelligence) on the user's Mac and fetch the saved results. Use when the user asks to "make an image with Image Playground", "use Apple Intelligence to draw", "generate an animation/illustration/sketch style image", "batch generate with Image Playground", or "show my Image Playground images".
---

# Image Playground image generation

The `image-playground` connector in this plugin runs on the user's Mac. It generates images with Apple's Image Playground by running a Shortcuts shortcut (default name "Claude Image Playground") that takes text in, runs the Image Playground **Create Image** action, and outputs the image. Images are saved in the output folder (default `~/Pictures/ImagePlayground`). Tool results bring back a JPEG preview of each image.

## Tools

| Tool | Use it to |
|------|-----------|
| `imageplayground_status` | Check the shortcut exists; returns setup steps if not |
| `imageplayground_install_shortcut` | Build, sign and open the shortcut so the user only presses "Add Shortcut" |
| `imageplayground_generate` | Make one image (optional `style`) |
| `imageplayground_generate_batch` | Queue many prompts; they run one after another |
| `imageplayground_job_status` | Wait for a running job and collect previews |
| `imageplayground_list_images` | List saved images, newest first |
| `imageplayground_get_image` | Show a saved image as a preview in the chat |

## Workflow

1. On the first request in a conversation, call `imageplayground_status`. If `ready` is false, offer two options: create it automatically with `imageplayground_install_shortcut`, or build it by hand by following `setup_steps`. After the installer runs, relay its `next_steps` plainly: press Add Shortcut, check that Create Image's description holds the Text token, set Any Style, and run it once. Wait for the user to confirm, then call `imageplayground_status` again.
2. For two or more images, use `imageplayground_generate_batch`. Give each item a short `name` for readable file names.
3. When a result has status `running` or `queued`, keep calling `imageplayground_job_status` with the `job_id` until status is `done`. While polling, give the user brief progress updates (e.g. "2 of 4 done").
4. When finished, list what was made with one line per image and say where the files are saved.

## Styles and prompts

- Presets: **animation** (3D animated-film look), **illustration** (flat 2D), **sketch** (hand-drawn). Pass them in `style`.
- If the shortcut's Create Image action is set to **Any Style**, other styles can be named too (photorealistic, oil painting, watercolor). They go into the prompt text.
- Write concrete prompts: subject, setting, lighting, mood. Keep them family-friendly. Image Playground declines some content, including many requests involving real public figures, and failures show up as a shortcut error.
- Avoid asking for readable text inside the image.

## Troubleshooting

- **"No shortcut named …"**: run `imageplayground_status` and follow the setup steps. The name must match exactly.
- **Timed out / waiting**: the shortcut is probably showing a preview or asking for confirmation. Have the user open the shortcut, turn off any "Show" or preview options on Create Image, and run it once by hand to grant permissions.
- **Shortcut failed**: Apple Intelligence may be off, a usage limit may have been reached, or the prompt may have been declined. Try a simpler prompt.
- **Saved as .heic or .jpg**: the shortcut returned that format. The plugin keeps whatever format Image Playground produced.
