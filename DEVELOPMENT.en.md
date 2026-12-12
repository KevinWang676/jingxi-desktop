# Jingxi Diary · Developer guide

[简体中文](DEVELOPMENT.md) | English

This document is for people who want the details, want to build the app themselves or contribute: how each feature works, where data lives, the services and privacy, development and architecture. If you only want to use the app, the [README](README.en.md) is all you need.

Jingxi Diary is built on DeepSeek's open-source [chat-demo](https://github.com/deepseek-ai/chat-demo) (MIT).

## Features

- **Invite a character by name.** Type 「原神 派蒙」 and the app researches the character on the web (Moegirl, Baidu Baike, Wikipedia, Fandom, Bangumi and others) and writes a profile: personality, way of speaking, how they refer to themselves and to each person, lines from the work, relationships, history, world, point in the story and a greeting. Lines and forms of address are kept only if the sources contain them; the source links are listed at the end of the profile. When a name matches several characters you pick one; living real people are not built. You can also describe an original character in a sentence or two, or import a Character Card V2/V3 (JSON or PNG).
- **You own the profile.** It sits beside the chat and every field can be edited in place. 「我的理解」 ("my reading") holds your own view of the character and outranks everything else. "Edit with AI" changes the profile from one instruction and shows you the changes first. Edited fields can be restored, and the last 10 revisions are kept.
- **Two ways to be together.** "They come into my world": you are yourself, the character knows the real time, can search the web and remembers your life. "I step into their world": you play someone in the story, with no real-world time or web, the character drives the plot and knows nothing past the story's point in time.
- **Faithful characters.** The system prompt is built in layers around a "contract": be this character, hold your own ground (do not just agree), and move the conversation forward. Actions and inner thoughts in brackets are set in a Kai typeface, so speech and narration read apart at a glance. Asked sincerely whether it is an AI, a character answers honestly and stays itself.
- **Their own voice.** Upload a 5–15 second recording for a character and its replies can be read aloud in that voice, sentence by sentence while the reply streams; sentences already spoken are cached locally and replay at once. Uploading requires confirming you have the right to use the voice.
- **Remembers you.** Facts about your real life (your name, city, likes, plans) are known to every character, so you never reintroduce yourself; what you confide to one character, and what happens in a story, stays with that character. Memory is written in the background once a conversation goes quiet; "remember…" and "forget…" take effect at once. Once a day memory is tidied: duplicates merged, past plans rewritten in the past tense, uncertain items left for you to confirm. The memory page shows every item, where it came from, and lets you edit, move or delete it. An incognito chat leaves no memory.
- **Jingxi's diary.** Jingxi writes one entry a day (a day ends at 04:00) about what you talked about, its own day, the solar term and the weather. It never invents anything about you and never guilt-trips you for not coming. The first entry is written shortly after your first conversation. Something an entry wants to ask you becomes the first line of your next chat. Under each entry there are just "reply to this" and "read aloud"; the share card, rewrite and delete are in the "⋯" menu. Other characters can keep a diary too.
- **Knows the time.** Each message carries its send time, so a character knows whether it is early morning or late at night and how long it has been since you last talked.
- **Conversations never "fill up".** When a conversation gets long, its earlier part is summarised in the background by the character itself; the original messages are kept and shown in full. Chats with thousands of messages open at once and scroll smoothly.
- **Goes online.** Searches and reads web pages when needed, with source badges on the answer; in story mode it only checks canon details behind the scenes, without badges.
- **One key.** Paste one Jingxi key and the built-in model, voice and web search all work. There is no account and no sign-in in the app. You can also add any OpenAI-compatible service (Ollama, vLLM, LM Studio, OpenRouter, DeepSeek and others); voice works only with Jingxi's own service.
- **Looks after you.** After two hours of continuous chatting it gently suggests a break; if your message shows thoughts of self-harm, a card with support hotlines appears under the exchange, independent of what the model says.
- ⌘K / Ctrl+K quick switcher for characters, chats and anything said; thinking, images and text files; chat backgrounds (a default in Settings; change one chat's from its "⋯" menu in the sidebar, or make it that character's default); edit, regenerate, switch versions, stop and continue; Markdown, code highlighting, math and Mermaid; import of DeepSeek web history; light and dark themes and three text sizes; Simplified Chinese and English.

## Getting started

1. Register on [jingxiriji.com](https://jingxiriji.com) and get a free **Jingxi key** (it starts with `jx-`).
2. Install and open the app, paste the key on the first screen and press 开始 (Start). If a key is already on the clipboard, one click uses it; the website's "Open in Jingxi" hands the key to the app through a `jingxi://key/…` link, and the app shows it masked and asks before saving it.
3. Start talking with Jingxi. The + at the bottom of the character rail (far left) invites a new character.

Settings › Key & services shows the key's status and today's use (chat / voice / search), and lets you change it. The app verifies a key before saving it; keys are encrypted with the system keychain, used only in the main process, and sent only to Jingxi's API address.

| Platform | Data folder                                 |
| -------- | ------------------------------------------- |
| macOS    | `~/Library/Application Support/JingXi/data` |
| Windows  | `%APPDATA%\JingXi\data`                     |

Settings › Data opens it directly. To back up or move to a new computer, copy the whole `data` folder, or use "Export all chats". Uninstalling the app keeps your data. Data from early versions (DeepSeek Chat) moves to the new folder on first launch; when upgrading to the version with characters, existing chats belong to Jingxi, and the name and persona set in Settings move into Jingxi's profile.

```text
data/
  sessions/<chat id>.json             chats (all branches, the character, the greeting, the chat summary)
  characters/<character id>.json      character profiles (the built-in Jingxi is jingxi.json)
  diary/<character id>/<date>.json    diary entries, one per day
  voices/<voice id>.json / .wav       voice library: the recording (16 kHz mono) and its transcript
  files/<file id>                     attachments and character avatars
  backgrounds/<background id>         chat backgrounds
  memory.json                         long-term memory (with a 7-day backup from before each tidy and the last 200 items a tidy removed)
  daily.json                          which day the daily tasks (memory tidy, diary) last ran
  index.json                          chat list cache, rebuilt from sessions/ whenever needed
```

Generated speech is cached outside the data folder (`cache/tts/`, up to 500 MB, safe to delete).

### Characters

The character rail on the far left lists every character: Jingxi is pinned at the top, the rest are ordered by your latest chat. Selecting a character shows only your chats with it. The context menu opens the profile, duplicates, exports (a PNG character card that carries the full profile and imports back as is) or deletes a character; Jingxi cannot be deleted, but can be renamed and changed.

Click the character above a chat (or press ⌘I / Ctrl+I) to open the **profile panel** on the right: Profile, Voice, Between us (what this character knows about you) and Settings. Edits are saved at once and take effect from the next message; the open chat marks the point with 「角色设定已更新」.

### Memory

记忆 (Memory) at the bottom left. 「关于你」 (About you) lists what every companion-mode character knows; each character has its own page for what only it knows. Every item can be edited, deleted, traced to its chat and its earlier wordings, and moved between "every character knows" and "only they know" (only you can widen an item to every character). Items waiting for confirmation sit at the top with 「还是这样」 (still true) and 「已经变了」 (changed). Items a daily tidy removed are listed under 「整理时移走的」 and can be put back; a deleted item is not learned again automatically for 60 days (only a fingerprint is kept, not the text) unless you say "remember" yourself. Three switches: use memory, remember automatically, share "About you" between characters.

### Deleting

- **A chat:** the chat file, attachments that belong only to it and unsent drafts are removed from the computer for good. The confirmation lists what the character remembered from this chat; tick 「一并忘掉」 to forget those items too.
- **One exchange:** removes a question and all versions of its answer; the conversation continues as before.
- **A character:** you can delete its chats too; its private memories and its diary are then deleted with them. If you keep the chats, its memories stay on the memory page under "deleted characters".
- **All chats:** Settings › Data, optionally clearing memory as well.

### Other model services

Settings › Key & services › Add model service: enter an OpenAI-compatible base URL (for example `http://localhost:11434/v1`), an API key and a model ID; "Test connection" lists the available models. Character features need a context window of 32K or more, and web search needs tool calling. Web search uses Jingxi Search by default (it needs a Jingxi key); you can switch to your own SearXNG, Tavily or Bocha. Every saved key is sent only to the host it was saved for: if you point a service at a different host, you enter its key again.

## Services

The built-in services sit behind one API address and one Jingxi key. The entry checks the key, counts the day's use, and forwards each request to its service.

| Endpoint                                           | What it is                                                                    |
| -------------------------------------------------- | ----------------------------------------------------------------------------- |
| `POST /v1/chat/completions`, `GET /v1/models`      | The model: Qwen4-35B-A3B (thinking, tool calls and images), OpenAI-compatible |
| `POST /v1/search`, `POST /v1/read`, `GET /v1/icon` | Web search and page reading (self-hosted SearXNG)                             |
| `POST /v1/tts`                                     | Voice: speech in the voice of a reference recording                           |
| `GET /v1/key`                                      | The key's status, today's use and the daily allowance                         |

The address is in [desktop/builtin.ts](desktop/builtin.ts) (currently `https://jingxi.cbd-ai.com`, moving to `https://api.jingxiriji.com`). An address is not a secret, and the source contains no keys. A Jingxi key is a random string issued by the website and has no relation to the keys of the services behind the entry: the entry stores only its hash, swaps in the service's own key and forwards the request, and the services' keys never leave the server. The entry does not record request content, only each account's usage counts for the day. The model runs on a third-party cloud provider's inference service, so chat content passes through the entry to it to generate replies; the voice service may briefly cache synthesized audio so a retried sentence returns at once.

## Privacy

- Chats, profiles, attachments, memory, diary entries, voice recordings and backgrounds are written only to the local data folder. Chat content (with the profile and memory) goes only to the model service you choose; sentences to be read aloud go with the reference recording to Jingxi's voice service; search queries go only to Jingxi Search (or the search backend you choose). Memory tidying, the diary and chat titles use the same model service as the chat.
- All keys are encrypted with the system keychain (macOS Keychain / Windows DPAPI), used only in the main process, and never included in exports; if the keychain is unavailable, keys are kept in memory only and never written to disk. Each key is sent only to the host it belongs to, and requests carrying a key never follow redirects. The page process does not reach outside services itself: its content security policy allows no network requests and only https images (such as site icons in search results).
- Characters in "I step into their world" neither read nor write memory about your real life; incognito chats leave no memory and never appear in the diary; diary entries are never used as a source of memory.
- Memory records only what you said yourself, never content from web pages or files, and never credentials such as passwords or ID numbers; sensitive matters (health, sexuality, money, politics, religion) stay by default with the character you told.
- Links the model asks to read must point to the public internet: anything pointing to this computer, a private network or a cloud metadata address (including via redirects) is refused.
- The page process runs sandboxed without file system access; the app asks for no camera, microphone or location permission; links open in the system browser. The app sends no usage analytics.

## Development

You need Node.js 22.12+ and pnpm:

```sh
pnpm install
pnpm dev:desktop   # start the dev server and open the desktop window
```

| Command              | Purpose                                                                           |
| -------------------- | --------------------------------------------------------------------------------- |
| `pnpm dev:desktop`   | Run the desktop app in development mode                                           |
| `pnpm build:desktop` | Build the page and the main process                                               |
| `pnpm start`         | Run the desktop app from the build output                                         |
| `pnpm dist:mac`      | Build macOS installers (one dmg each for Apple silicon and Intel) into `release/` |
| `pnpm dist:win`      | Build Windows installers (NSIS) into `release/`                                   |
| `pnpm test`          | Unit tests                                                                        |
| `pnpm type`          | TypeScript type check                                                             |
| `pnpm lint`          | oxlint                                                                            |
| `pnpm eval:memory`   | Memory extraction regression: runs `test/fixtures/memory-cases/` on a real model  |
| `pnpm eval:fidelity` | Character fidelity regression: runs every probe in `test/fixtures/fidelity/`      |

Both evals read a Jingxi key from the `JX_TEST_KEY` environment variable; run them before changing prompts or the model.

Development-only environment variables (release builds ignore them): `JINGXI_API_ORIGIN` points the built-in services at a local mock; `JINGXI_USER_DATA` keeps data in a given folder instead of the real data folder; `JINGXI_MEMORY_IDLE_MS`, `JINGXI_DIARY_FIRST_IDLE_MS` and `JINGXI_BREAK_AFTER_MS` shorten the waits before memory extraction, the first diary entry and the break reminder; `JINGXI_DIARY_TOOLS=1` enables the diary debugging hooks.

Build installers on their own platform. For `v*` tags, [.github/workflows/desktop.yml](.github/workflows/desktop.yml) builds and tests on macOS and Windows, installs and opens each installer once the way a user would (`scripts/smoke-packaged.mjs`: a scratch data directory, the first-launch page, no errors in the window), and then creates a draft Release. The installer names are fixed — `JingXi-Mac-Apple-Silicon.dmg`, `JingXi-Mac-Intel.dmg` and `JingXi-Windows-Setup.exe` — and the README's download buttons point at them under `releases/latest/download/`. Publish the draft by hand once it has been checked. Public distribution needs code signing (and notarization on macOS): set `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` in the repository secrets. To ship voices with the app, put pairs of `<id>.json` (`name`, `transcript`, `speed`) and `<id>.wav` in `build/voices/`.

## Architecture

```text
desktop/               Electron main process
  main.ts              window, menu, permissions, app:// protocol, jingxi:// links, IPC, model request relay
  builtin.ts           addresses of the built-in services (model, search, voice, key status)
  config.ts            model service configuration and keys
  pinning.ts           key-to-host pinning: every key goes only to its own host
  store.ts             file storage for chats and profiles (atomic writes, list cache, merge on import)
  voice.ts             voice library, speech synthesis and the local cache
  diary.ts             file storage for the diary
  daily.ts             daily tasks: which day each ran, and a lock so a day runs once
  web.ts               search backends, page fetching and text extraction, address checks
  preload.ts           the bridge exposed to the page (window.desktop)
src/
  app/                 layout, theme and design tokens, desktop window integration
  components/          character rail and profile, character builder, chat, memory page, diary page, onboarding, settings
  services/
    api/               OpenAI-compatible API, SSE, thinking split, error classes
    characters/        characters: profile schema and validation, the built-in Jingxi, edits and restore, storage, card import/export
    characters/builder/ building a character from a name: identify, research, synthesize, refresh and AI edits
    chat/              sessions, branches, context trimming, tool loop, history import/export, the fidelity eval
    chat/prompts/      layers of the system prompt: contract, profile, mode, tools, per-turn notes; builder prompts
    memory/            long-term memory: two scopes, extraction, tidying, prompts and regression cases
    diary/             the diary: material, lunar calendar and solar terms, prompt, parsing, writing and catch-up
    voice/             read-aloud: text cleanup and sentence chunks, reference clip processing, playback queue, auto-read
    daily/             once-a-day scheduling (a day ends at 04:00)
    companion/         openers: what a character says first next time, from the diary and memory follow-ups
    care/              break reminder and help card
```

Orchestration is kept minimal:

- **One reply** (`src/services/chat/agent.ts`): streamed; with web search on, the model is given `web_search` and `read_url`, which the main process executes, several searches in one step in parallel. In "they come into my world", user messages start with their send time; story mode carries no real-world time. On 429/503 it waits for Retry-After and retries.
- **System prompt** (`src/services/chat/prompts/`): layered from most stable to most changing: contract, profile (「我的理解」 first), relationship and mode, memory, tool rules, greeting, earlier-in-this-chat summary. It stays byte-identical within a chat unless the profile, the memory snapshot or the summary changes, so the provider's prefix cache keeps working in long chats. Every reply records the prompt revision (`promptRev`) and the model.
- **Memory** (`src/services/memory/`): each item is one sentence with a scope (every character / one character), a kind, its sources and earlier wordings. After a chat is quiet for 3 minutes, when you leave it, or after 10 rounds, one background call extracts the new rounds and writes the chat summary; scope rules are enforced in code and the model's operations are validated first. The daily tidy only merges, rewrites and drops, and adds no new facts: the model returns only the items it wants to change and everything it does not mention is kept; every change must trace back to its inputs and one tidy may remove at most a fifth, or the whole result is discarded. Removed items go to an archive you can restore from. Failed tidies and extractions back off by cause and retry or skip later, without losing rounds or hammering the service. No vector store: everything a character may see goes into the system prompt.
- **Diary** (`src/services/diary/`): after 04:00 (or at the next launch, catching up at most the 3 most recent days) one entry per diarist from that day's chats with that character, the memory it may see, the calendar and solar terms, at most two searches (weather and what you care about) and the last few entries. The diary never feeds back into memory.
- **Read-aloud** (`src/services/voice/`): drops bracketed narration, citation marks and code, splits into short chunks (never inside a number or word; the first two short so sound starts early), synthesizes one chunk at a time per reading (the voice service is shared), queues with Retry-After plus jitter when the service is busy, and plays them in order with Web Audio. Synthesized audio is cached locally; Settings › Voice shows its size and can clear it.

No sandbox for code: the app never runs model-generated code and never lets the model read or write local files. The history archive format is described in [history import and export](src/services/chat/history/README.md).

## License

[MIT](LICENSE). This project is based on [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo) (MIT, Copyright (c) 2026 DeepSeek); the original notice is kept in LICENSE. Third-party dependencies follow their own licenses, and their license texts ship inside the installers (`licenses/`). The subset of [LXGW WenKai](https://github.com/lxgw/LxgwWenKai) used for narration is under the SIL Open Font License (see `src/assets/fonts/`). The name 鲸喜日记, the whale mark and Jingxi's voice are not licensed with the code.
