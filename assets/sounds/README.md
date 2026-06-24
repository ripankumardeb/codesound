# Sound assets

**Default sounds are now bundled** — they're procedurally synthesized
(oscillators/noise/filters in Python, not samples), so there are no
licensing concerns. They're intentionally simple placeholders so the
extension works out of the box; swap any of them out for your own
royalty-free or custom audio by overwriting the same filename, or by using
the **"CodeSound: Add Custom Sound File..."** command instead (which keeps
your files separate from this folder).

## Ambient loops (looping background tracks)
| File | Used for |
|---|---|
| `lofi_beats.mp3` | Default — general code files |
| `rain_calm.mp3` | Markdown / plaintext / documentation |
| `synthwave_intense.mp3` | JSON / YAML / TOML / .env / config files |
| `coffee_shop.mp3` | Test files |

## Click sounds (short one-shot sounds)
| File | Used for |
|---|---|
| `click_soft.wav` | Slow typing (≤ 2 keystrokes/sec) |
| `click_normal.wav` | Medium typing (≤ 5 keystrokes/sec) |
| `click_sharp.wav` | Fast typing (> 5 keystrokes/sec) |

## Replacing a default sound
Just overwrite the file with the same name (keep the same extension or
update `BUILTIN_AMBIENT` / `BUILTIN_CLICKS` in `src/audioManager.ts` if you
change format) and recompile/repackage.

## Adding more sounds without touching this folder
Users can add their own sounds at runtime via the
**"CodeSound: Add Custom Sound File..."** command — pick any mp3/wav/ogg
file, give it an id, then reference that id in `codesound.fileTypeMap` or
`codesound.typingSpeedTiers` in settings.

