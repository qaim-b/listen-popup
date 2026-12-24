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
- Each turn shows the time it began and, in brackets, how many minutes into the conversation that was.
- **Names to expect** on the home page is for people, companies and words the app could not know. Type them once, separated by commas, before a call; they're kept for the next one. If a name still comes out wrong, write the wrong spelling after it in brackets, as in `Nguyen (Newen)`, and it's corrected from then on.
- **Copy keys** work anywhere, even with the popup hidden, another app in front, or after you press End:

  | Keys (Windows) | Keys (Mac) | Copies |
  | --- | --- | --- |
  | `Ctrl` `Alt` `1` | `⌘` `⌥` `1` | Their last turn |
  | `Ctrl` `Alt` `2` | `⌘` `⌥` `2` | The last 4 turns, both of you |
  | `Ctrl` `Alt` `3` | `⌘` `⌥` `3` | The whole conversation |

  A key copies at once, with their words still being said marked *(still talking)*. Press it twice while they talk to wait for their last words. A **turn** is everything one person says before the other really replies, so the last 4 turns is usually them, you, them, you.

  The keys are registered again after the computer wakes or is unlocked. If another app already uses one of them, it is shown struck through in red on the home page and in the popup, and its button still copies.
- **Hide** keeps listening with the popup out of the way. **End** stops listening and opens the conversation on the home page.
- **Sessions** on the home page lists every past conversation. Open one to read it as text messages, copy it all, or delete it.

<p align="center"><img src="docs/session.png" width="620" alt="A past session opened on the home page"></p>

## What it cleans up

Copies and bubbles read like written text: fillers ("um", "uh") and words said twice are removed, numbers and money become figures ("twenty percent" → 20%, "four pounds twenty" → £4.20), and sentences start with a capital and end with a full stop. Short replies like "mm" or "yeah" don't break up the other person's turn. If they cut you off, *their last turn* also shows your unfinished sentence.

## Privacy

- Audio never leaves your computer. The speech engine only accepts connections from the same computer (`127.0.0.1`).
- The only network use is the one-time download of the engine and model, from their official GitHub and Hugging Face pages.
- Sessions and your list of names are saved only on your computer. You can delete each session. To remove everything, delete the app's data folder: `%APPDATA%\Listen Popup` on Windows, `~/Library/Application Support/Listen Popup` on a Mac.
- The popup is an ordinary window. It shows up in screen shares like any other app.

## For a call that matters

Tested over a 7-minute stress run with headphones dropping out, the computer's sound cutting out and the speech engine restarting: every line was kept, with the right speaker. Four settings make it steadier still:

1. **Bluetooth headphones: use your laptop's microphone, in the app and in your call app.** When any app opens a Bluetooth headset's microphone, Windows switches the headset to its low-quality *Hands-Free* call mode, a known cause of cutting in and out ([Microsoft](https://learn.microsoft.com/windows-hardware/drivers/bluetooth/bluetooth-classic-audio)). Keep the headphones for sound only. The popup shows a tip if it notices the Hands-Free microphone.
2. **Play the call through the Windows default speaker or headphones.** System sound is captured from the device that was the default when listening began ([Microsoft](https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording)). If you plug or unplug headphones mid-call, the app reopens that side on its own in about a second, and the other side keeps listening.
3. **Turn off exclusive control.** In *Sound settings → More sound settings*, open your speaker or headphones and your microphone, then *Properties → Advanced* and untick *Allow applications to take exclusive control*. An app in exclusive mode silences what the app can capture ([Microsoft](https://learn.microsoft.com/en-us/windows/win32/coreaudio/exclusive-mode-streams)). On the *Communications* tab, choose *Do nothing*.
4. **Laptop power: plugged in, performance mode.** Quiet or battery-saving modes limit the processor and graphics chip, which makes the words appear later.

## Good to know

- **The other side isn't heard?** The app hears whatever your computer plays through its **default** speaker or headphones. Set your call app's output to the system default (see *For a call that matters*).
- **Speakers or headphones:** both work. With speakers your microphone also hears the other person, so a line of yours waits 2.5 seconds and is dropped if the same words came from the computer's sound.
- **A name keeps coming out wrong?** Speech recognition guesses at names it has never seen. Add them under *Names to expect*.
- **Language:** English. The models used are Whisper large-v3-turbo (graphics chip) and base.en (processor). base.en is much smaller, so a computer without a graphics chip gets more words wrong.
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

`npm test` runs the tests, and `npm run dist` builds an installer for your system. `node tests/engine.check.cjs` downloads the real engine and both models (about 0.8 GB) and checks them on your processor; GitHub does the same before every release, and opens the built Windows app once.

## How it works

| Part | File |
| --- | --- |
| Cutting each audio source into phrases at pauses | `lib/audio-segmenter.js` |
| Listening, words as they come, echo handling | `ui/listen.js` |
| Running whisper.cpp on this computer | `lib/local-speech.cjs` |
| First-run download with checksums | `lib/setup.cjs` |
| Turns, cleaning and what each key copies | `lib/listen-copy.cjs` |
| The names you expect | `lib/names.cjs`, `lib/settings.cjs` |
| Sessions saved on this computer | `lib/sessions.cjs` |
| Windows, keys, wiring | `main.cjs`, `preload.cjs` |

## Credits and licence

- Speech recognition: [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT) with OpenAI's [Whisper](https://github.com/openai/whisper) models (MIT).
- Built with [Electron](https://www.electronjs.org).
- Listen Popup is released under the [MIT licence](LICENSE).
