# Kart Scope for Smash Karts

## Install in Chrome

1. Open `chrome://extensions` on desktop Chrome 116 or newer.
2. Enable **Developer mode** and choose **Load unpacked**.
3. Select the folder containing this file and `manifest.json`. Unzip the download first if needed. Keep the folder in place.
4. Open the extensions menu and pin **Kart Scope**.

## Record a launch

1. Open [Smash Karts](https://smashkarts.io/) directly. Join a match and find a clear, level stretch of road.
2. Release all keys, then click the green Kart Scope icon. Wait for the red **REC** badge. Make sure the game has focus.
3. Stay still for one second, hold **W** for two seconds without turning, then release and coast. Repeat a few times with the same view and window size.
4. Click the icon again. The replay opens automatically. The shortcut is **Option + Shift + K** on Mac or **Alt + Shift + K** elsewhere. Check `chrome://extensions/shortcuts` if another app uses it.

## Read the replay

Select a W press for a view from 0.4 seconds before it to 3 seconds after it. Click the chart to seek. Play at 0.25× or use the 50 ms buttons. The green trace shows how quickly scenery moves in the captured image. The blue trace shows how that rate changes. Shading marks time holding W. **Full run** restores the entire timeline.

**Save frame** exports the current game frame as a PNG for map study. **Save video** exports the tab video as WebM. The key display and plots are part of the review page. **Export CSV** saves key transitions and motion samples separately from the video.

- `time_ms` counts milliseconds from the start of capture. Key events use the browser clock. Video capture and encoding can introduce a small offset.
- `event` identifies a key press, release or motion sample. `key` gives the physical key code. `w_elapsed_ms` measures time since the active W press.
- `screen_px_s` estimates the median displacement of textured patches in the scenery per second, in recorded pixels. `screen_px_s2` estimates the change in that speed per second. Both use a smoothing window of up to 165 ms on each side. Avoid using the first nonzero reading as an exact input latency.
- `matched_blocks` counts usable patches. Fewer than three matches leave a gap. Sharp turns, zoom, impacts, moving objects, low frame rate, very fast movement and plain surfaces affect the result.

These readings describe the screen. The tool cannot determine internal game speed, acceleration in metres per second squared, or exact world dimensions. It does not read game memory or intercept network traffic.

## Privacy and storage

Recording starts only on a user action on the HTTPS smashkarts.io site or its subdomains. It captures visible tab content, including any on-screen chat or names. No audio, microphone, desktop or other tabs are recorded. The extension listens for WASD, arrows, Shift and Space during the run. It ignores standard text inputs and clears held keys on focus loss. A keyboard shortcut or key held before capture begins may be missed.

The recording ends on a second click, page navigation, closing the captured tab, or after three minutes. The last successful recording stays in the extension's IndexedDB in your Chrome profile until replaced, deleted, or the extension is removed. The extension makes no uploads. Open **Options** from the extension menu to review the latest run again. Save your files before starting another run.
