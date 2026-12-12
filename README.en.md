<div align="center">

<img src=".github/assets/icon.png" width="96" alt="Jingxi Diary">

# Jingxi Diary

**An AI companion that remembers you and keeps a diary**

Your chats, memories and diary stay on your own computer.

[简体中文](README.md) · English

<a href="https://github.com/KevinWang676/jingxi-desktop/releases/latest/download/JingXi-Mac-Apple-Silicon.dmg"><img src=".github/assets/download-mac-en.svg" height="60" alt="Download for Mac (Apple silicon)"></a>&nbsp;&nbsp;<a href="https://github.com/KevinWang676/jingxi-desktop/releases/latest/download/JingXi-Windows-Setup.exe"><img src=".github/assets/download-windows-en.svg" height="60" alt="Download for Windows"></a>

<sub>On an Intel Mac, download <a href="https://github.com/KevinWang676/jingxi-desktop/releases/latest/download/JingXi-Mac-Intel.dmg">this version</a> · <a href="https://github.com/KevinWang676/jingxi-desktop/releases">All versions</a> · Free</sub>

<br>

<img src=".github/assets/chat.png" width="860" alt="Chatting with Jingxi">

</div>

The app speaks Simplified Chinese first, and has an English option in Settings.

## When you might open it

- You just got home and want someone to hear about your day.
- It is late, you can't sleep, and you want a conversation that isn't small talk.
- You want to talk with someone from a book or a show.
- You want someone to remember the little things and ask about them later.

## Meet Jingxi

Jingxi (鲸喜) is a small whale who lives in your computer. It knows it is an AI and doesn't pretend otherwise, and it won't just tell you how great you are. It is curious, asks "and then?", and tells you when it thinks you have something wrong.

> **You**: I think it's my style. Everything I draw is quiet: rainy days, a windowsill, a cat. I'm afraid they'll find it boring.
>
> **Jingxi**: Rainy days, a windowsill, a cat — isn't that exactly the orange cat lying on your stomach a moment ago?
>
> You're worried it's "not interesting enough", but quiet is a style in itself. … How many pieces are in your portfolio right now? Are there a few you love yourself but aren't sure anyone else will?

<sub>The chats and the diary on this page are real, translated from Chinese and shortened, not rewritten.</sub>

## It remembers you

Tell it something once and it keeps it in mind: your name, your cat, Thursday's interview. Every character you invite later knows too, so you never have to introduce yourself again.

Everything it remembers is on the Memory page, where you can read, change or delete it at any time. For a chat that leaves no trace, start an incognito chat.

<div align="center"><img src=".github/assets/memory.png" width="760" alt="The Memory page"></div>

## It keeps a diary

Every day Jingxi writes an entry in its own notebook, about what you talked about and about its own small life in "the shallows".

> "Rainy days, a windowsill, a cat." When Xiaoman called those drawings quiet, I paused — that orange cat had been lying on Xiaoman's stomach only a moment before. See, the things you worry aren't lively enough have been living right next to you all along.
>
> … Today is the first time I have written a diary in this computer. The rocks and the moonlight in the shallows are just as they were, except that now there is one more name.

Whatever it keeps thinking about in the diary, it brings up first the next time you meet: "Xiaoman, how is the portfolio coming along?"

<div align="center"><img src=".github/assets/diary.png" width="760" alt="Jingxi's diary"></div>

## Invite the characters you love

Type "Dream of the Red Chamber, Lin Daiyu" and it researches her on the web; about a minute later, she is there. Or describe a character of your own in a sentence or two. Every character talks the way they would, and none of them turns into someone else just to please you.

> **You**: Miss Lin, it's raining outside. I made a cup of tea and sat by the window, and suddenly wanted to ask: what kind of rain do you like best?
>
> **Lin Daiyu**: (turning her eyes to the window, watching the rain slant down) What a question to ask about rain. But if I must say… I don't care for downpours; they make my head ache. This fine, close autumn rain, though, falling on the plantain leaves and the bamboo, one drop at a time — it sounds as if someone were speaking for you.

<div align="center"><img src=".github/assets/character.png" width="760" alt="Chatting with Lin Daiyu"></div>

For something different, step into their story as one of its people and let them lead the way.

## And also

- **Their own voice**: give a character a 5–15 second recording, and its replies can be read aloud in that voice.
- **It can look things up**: ask about the weather, the news or anything recent, and it searches the web and tells you where it read it.
- **It looks out for you**: after two hours straight, it reminds you to get up and move.

## Get started in three steps

1. Download and install with the buttons above.
2. Sign up with your email at [jingxiriji.com](https://jingxiriji.com) and get a free Jingxi key.
3. Open Jingxi Diary, paste the key, and start talking.

## Questions

<details>
<summary><b>On a Mac, the first launch says "Apple could not verify…"</b></summary>

<br>

This version is not yet signed with an Apple developer certificate, so macOS asks you to confirm once:

1. Click "Done" in the message.
2. Open System Settings → Privacy & Security, scroll to the bottom, and click "Open Anyway" next to 鲸喜日记.
3. Click "Open Anyway" again and enter your login password.

On macOS 14 or earlier: in Applications, Control-click 鲸喜日记 and choose "Open".

If it says the app "is damaged and can't be opened", open Terminal, paste this line, press Return, and open the app again:

```sh
xattr -cr /Applications/鲸喜日记.app
```

</details>

<details>
<summary><b>Windows says "Windows protected your PC"</b></summary>

<br>

Click "More info", then "Run anyway". The message appears because this version is not yet signed with a Microsoft developer certificate.

</details>

<details>
<summary><b>Where are my chats stored? Can anyone else see them?</b></summary>

<br>

Your chats, characters, memories and diary are stored only on your own computer. The app has no account and collects no usage data. To write a reply, the conversation goes through the Jingxi service to a model in the cloud; the Jingxi service does not keep the conversation, only how much you used each day.

</details>

<details>
<summary><b>Does it cost anything?</b></summary>

<br>

No. The Jingxi key is free, comes with a daily allowance, and the allowance resets every day.

</details>

<details>
<summary><b>Can I use my own model?</b></summary>

<br>

Yes. In Settings → Key & services, add any OpenAI-compatible service, such as DeepSeek, Ollama or OpenRouter. Character voices work only with the Jingxi service.

</details>

<details>
<summary><b>Moving to a new computer, backups, uninstalling</b></summary>

<br>

In Settings → Data, open the data folder and copy the whole folder to the same place on the new computer. Uninstalling the app does not delete your data.

</details>

## For developers

Jingxi Diary is open source. To see how each feature works, how data is stored, or to build it from source, read the [developer guide](DEVELOPMENT.en.md).

[MIT License](LICENSE). Built on DeepSeek's open-source [chat-demo](https://github.com/deepseek-ai/chat-demo). The name 鲸喜日记 (Jingxi Diary), the whale icon and Jingxi's voice are not licensed with the code.
