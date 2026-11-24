# Listen Popup

Live captions of both sides of a call, shown as text messages, and copied with one key.
What the other person says appears on the left in grey and what you say appears on the right in blue, word by word as it's said.
One key puts the conversation on your clipboard as `Them:` / `Me:` lines, ready to paste anywhere.

Speech is turned into text **on your own computer** by [whisper.cpp](https://github.com/ggml-org/whisper.cpp). No account, no API key, no cloud, and no cost.

<p align="center"><img src="docs/popup.png" width="340" alt="The live popup: their words in grey bubbles on the left, mine in blue bubbles on the right, three copy buttons"></p>

## Get it running (about 5 minutes)

1. **Download** the latest release from the [Releases page](../../releases/latest):
   - **Windows 10/11:** `Listen-Popup-Setup-x.y.z.exe`. Windows may say *"Windows protected your PC"* because the app isn't signed. Click **More info → Run anyway**.
   - **Mac (Apple Silicon, macOS 13 or later):** `Listen-Popup-x.y.z-mac.dmg`. Drag the app to Applications. The first time you open it, macOS may block it because it isn't signed. Go to **System Settings → Privacy & Security** and click **Open Anyway**.
2. **Open Listen Popup.** On first launch it downloads the speech engine and model for your computer by itself. Every file is checked against a fixed checksum.

   | Your computer | Downloads | Speed |
   | --- | --- | --- |
   | Windows with an NVIDIA graphics card | 1.3 GB | Fast: words appear about ¼ second behind speech |
   | Mac with Apple Silicon | 0.6 GB | Fast |
   | Windows without an NVIDIA card | 0.2 GB | About a second behind speech |

3. Press **Listen mode**. That's it.

On a Mac, allow the **Microphone** and **Screen & System Audio Recording** permissions when asked. The second one is how the app hears the other side of a call.

## Using it

- **Listen mode** opens the popup at the top of your screen. It stays on top of other windows, and you can drag it by its top bar or resize it.
- **Copy keys** work anywhere, even with the popup hidden or after you press End:

  | Keys (Windows) | Keys (Mac) | Copies |
  | --- | --- | --- |
  | `Ctrl` `Alt` `1` | `⌘` `⌥` `1` | Their last turn |
  | `Ctrl` `Alt` `2` | `⌘` `⌥` `2` | Both of you, since your last copy |
  | `Ctrl` `Alt` `3` | `⌘` `⌥` `3` | The whole conversation |

  If you press a key while they're still talking, it waits about a second for their last words. Press it twice to copy straight away.
- **Hide** keeps listening with the popup out of the way. **End** stops listening and opens the conversation on the home page.
- **Sessions** on the home page lists every past conversation. Open one to read it as text messages, copy it all, or delete it.

<p align="center"><img src="docs/session.png" width="620" alt="A past session opened on the home page"></p>

## What it cleans up

Copies and bubbles read like written text: fillers ("um", "uh") and words said twice are removed, numbers and money become figures ("twenty percent" → 20%, "four pounds twenty" → £4.20), and sentences start with a capital and end with a full stop. Short replies like "mm" or "yeah" don't break up the other person's turn. If they cut you off, *their last turn* also shows your unfinished sentence.

## Privacy

- Audio never leaves your computer. The speech engine only accepts connections from the same computer (`127.0.0.1`).
- The only network use is the one-time download of the engine and model, from their official GitHub and Hugging Face pages.
- Sessions are saved only on your computer, and you can delete each one. To remove everything, delete the app's data folder: `%APPDATA%\Listen Popup` on Windows, `~/Library/Application Support/Listen Popup` on a Mac.
- The popup is an ordinary window. It shows up in screen shares like any other app.

## Good to know

- **The other side isn't heard?** The app hears whatever your computer plays through its **default** speaker or headphones. Set your call app's output to the system default.
- **Speakers or headphones:** both work. With speakers your microphone also hears the other person, so a line of yours waits 2.5 seconds and is dropped if the same words came from the computer's sound.
- **Language:** English. The models used are Whisper large-v3-turbo (graphics chip) and base.en (processor).
- **Use the processor even with an NVIDIA card:** start the app with the environment variable `LISTEN_POPUP_CPU=1`.

## Run from source (Windows, macOS, Linux)

You need [Node.js](https://nodejs.org) 22 or later.

```bash
git clone https://github.com/<you>/listen-popup.git
cd listen-popup
npm install
npm start
```

On Linux the first launch downloads the processor engine and the base.en model. On a Mac running from source, install the engine first with `brew install whisper-cpp`.

`npm test` runs the tests, and `npm run dist` builds an installer for your system.

## How it works

| Part | File |
| --- | --- |
| Cutting each audio source into phrases at pauses | `lib/audio-segmenter.js` |
| Listening, words as they come, echo handling | `ui/listen.js` |
| Running whisper.cpp on this computer | `lib/local-speech.cjs` |
| First-run download with checksums | `lib/setup.cjs` |
| Turns, cleaning and what each key copies | `lib/listen-copy.cjs` |
| Sessions saved on this computer | `lib/sessions.cjs` |
| Windows, keys, wiring | `main.cjs`, `preload.cjs` |

## Credits and licence

- Speech recognition: [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT) with OpenAI's [Whisper](https://github.com/openai/whisper) models (MIT).
- Built with [Electron](https://www.electronjs.org).
- Listen Popup is released under the [MIT licence](LICENSE).
