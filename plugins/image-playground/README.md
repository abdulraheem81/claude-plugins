# Image Playground plugin

Generate images with Apple's Image Playground (Apple Intelligence) from Claude, and get them back.

## What it does

- Sends your prompts to Image Playground through a Shortcuts shortcut on your Mac.
- Saves every image to `~/Pictures/ImagePlayground`.
- Shows a preview of each image in the chat.
- Batches many prompts in one go, with progress updates.
- Lists and shows images you've already made.
- Supports the Animation, Illustration and Sketch styles. With "Any Style" you can also name others, like photorealistic or watercolor.

## Requirements

- A Mac with Apple Intelligence turned on, running macOS 26 or later. That's when Shortcuts gained the Image Playground **Create Image** action.
- **Node.js 18+** (`node` on your PATH).

## One-time setup: the shortcut

Apple doesn't let other apps call Image Playground directly anymore, so this plugin goes through Shortcuts. Create the shortcut once:

1. Open **Shortcuts**, click **+**, and name the shortcut exactly **Claude Image Playground**.
2. Open the shortcut details (the ⓘ button). Under **Receive**, choose **Text** and **Files**. Under **If there is no input**, choose **Stop**.
3. Add **Get Text from Input**, using Shortcut Input.
4. Add **Create Image** (Image Playground). Set the description to the **Text** from step 3 and the style to **Any Style**. Turn off any preview or "Show" option.
5. Add **Stop and Output**, with the **Image** from Create Image.
6. Run it once from Shortcuts with some test text to approve any permission prompts.

Then ask Claude: "Is Image Playground ready?"

**Or let Claude do it:** ask Claude to "install the Image Playground shortcut". The plugin builds the shortcut, signs it with macOS (this needs internet and iCloud), and opens it. You press **Add Shortcut**, then check that the Create Image description shows the blue **Text** token. Apple doesn't document that action's settings, so in some cases you may need to click the description and pick **Text** yourself.

## Settings

Set these in `.mcp.json` under `env`:

| Variable | Default | Meaning |
|----------|---------|---------|
| `IMAGE_PLAYGROUND_SHORTCUT` | `Claude Image Playground` | Name of the shortcut to run |
| `IMAGE_PLAYGROUND_OUTPUT_DIR` | `~/Pictures/ImagePlayground` | Where images are saved |
| `IMAGE_PLAYGROUND_TIMEOUT_SECONDS` | `300` | Give up on one image after this long |
| `IMAGE_PLAYGROUND_WAIT_SECONDS` | `45` | How long a call waits before returning a job id |
| `IMAGE_PLAYGROUND_PREVIEW_PX` | `768` | Longest side of in-chat previews |

If the connector doesn't start because `node` isn't found (common with nvm), replace `"command": "node"` with the full path from `which node`.

## How it works

For each image, the connector writes your prompt to a temporary text file and runs:

```
shortcuts run "Claude Image Playground" -i prompt.txt -o image.png
```

Then it moves the result into your output folder.

## Install

```
/plugin marketplace add abdulraheem81/claude-plugins
/plugin install image-playground@abdulraheem81-plugins
```
