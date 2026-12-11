import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inheritedBackgroundId, resolveBackgroundId } from '../src/services/backgroundResolve.js'
import {
  applyPatch,
  duplicateOf,
  fromCharacterFile,
  setChatBackground,
  toCharacterFile,
} from '../src/services/characters/core.js'
import { createCharacter, normalizeCharacter } from '../src/services/characters/types.js'
import { lastUserMessageId, shouldEditLast } from '../src/services/chat/editLast.js'
import { escapeAction, type EscapeContext } from '../src/utils/escape.js'
import {
  ariaShortcutFor,
  detectShortcutPlatform,
  formatShortcutFor,
} from '../src/utils/shortcut.js'

// ---------- 快捷键的写法 ----------

test('shortcuts use symbols on macOS and key names joined by + elsewhere', () => {
  assert.equal(formatShortcutFor('mod+K', 'mac'), '⌘K')
  assert.equal(formatShortcutFor('mod+K', 'other'), 'Ctrl+K')
  assert.equal(formatShortcutFor('mod+,', 'mac'), '⌘,')
  assert.equal(formatShortcutFor('mod+,', 'other'), 'Ctrl+,')
  assert.equal(formatShortcutFor('mod+n', 'other'), 'Ctrl+N')
  assert.equal(formatShortcutFor('shift+enter', 'mac'), '⇧↵')
  assert.equal(formatShortcutFor('shift+enter', 'other'), 'Shift+Enter')
  assert.equal(formatShortcutFor('enter', 'mac'), '↵')
  assert.equal(formatShortcutFor('enter', 'other'), 'Enter')
  assert.equal(formatShortcutFor('esc', 'mac'), 'Esc')
  assert.equal(formatShortcutFor('up', 'other'), '↑')
})

test('modifiers are written in the platform order whatever order they were given in', () => {
  assert.equal(formatShortcutFor('mod+shift+N', 'mac'), '⇧⌘N')
  assert.equal(formatShortcutFor('shift+mod+N', 'mac'), '⇧⌘N')
  assert.equal(formatShortcutFor('shift+mod+N', 'other'), 'Ctrl+Shift+N')
  assert.equal(formatShortcutFor('alt+mod+I', 'mac'), '⌥⌘I')
  assert.equal(formatShortcutFor('mod+esc', 'mac'), '⌘ Esc')
})

test('Windows never shows ⌘', () => {
  for (const combo of ['mod+K', 'mod+N', 'mod+I', 'mod+,', 'mod+shift+enter']) {
    assert.ok(!/[⌘⌥⇧⌃]/.test(formatShortcutFor(combo, 'other')), combo)
  }
})

test('the platform comes from the desktop bridge first, then the browser', () => {
  assert.equal(detectShortcutPlatform('darwin', undefined), 'mac')
  assert.equal(detectShortcutPlatform('win32', 'MacIntel'), 'other')
  assert.equal(detectShortcutPlatform('linux', undefined), 'other')
  assert.equal(detectShortcutPlatform(undefined, 'MacIntel'), 'mac')
  assert.equal(detectShortcutPlatform(undefined, 'Win32'), 'other')
  assert.equal(detectShortcutPlatform(undefined, undefined), 'other')
})

test('aria-keyshortcuts uses Meta on macOS and Control elsewhere', () => {
  assert.equal(ariaShortcutFor('mod+K', 'mac'), 'Meta+K')
  assert.equal(ariaShortcutFor('mod+k', 'other'), 'Control+K')
  assert.equal(ariaShortcutFor('shift+enter', 'other'), 'Shift+Enter')
})

// ---------- Esc 的先后顺序 ----------

const idle: EscapeContext = {
  defaultPrevented: false,
  composing: false,
  overlayOpen: false,
  inEditor: false,
  speaking: false,
  streaming: false,
}

test('Esc does one thing at a time: overlays first, then sound, then generation', () => {
  assert.equal(escapeAction(idle), 'none')
  assert.equal(escapeAction({ ...idle, streaming: true }), 'stop-reply')
  assert.equal(escapeAction({ ...idle, speaking: true }), 'stop-speech')
  // 既在朗读又在生成：先停声音，回答继续
  assert.equal(escapeAction({ ...idle, speaking: true, streaming: true }), 'stop-speech')
  // 有菜单、弹窗或快速切换开着：这一下只关它，声音和回答都不动
  assert.equal(
    escapeAction({ ...idle, overlayOpen: true, speaking: true, streaming: true }),
    'none'
  )
  // 正在改标题、编辑消息：Esc 是退出编辑
  assert.equal(escapeAction({ ...idle, inEditor: true, speaking: true, streaming: true }), 'none')
  // 输入法选字、已被别处用掉
  assert.equal(escapeAction({ ...idle, composing: true, streaming: true }), 'none')
  assert.equal(escapeAction({ ...idle, defaultPrevented: true, speaking: true }), 'none')
})

// ---------- ↑ 编辑上一条 ----------

test('↑ edits the last message only from an empty, idle input', () => {
  const empty = {
    key: 'ArrowUp',
    modified: false,
    composing: false,
    text: '',
    attachments: 0,
    streaming: false,
  }
  assert.equal(shouldEditLast(empty), true)
  assert.equal(shouldEditLast({ ...empty, text: '写了一半' }), false)
  // 只有空白也算有内容：光标可能不在开头
  assert.equal(shouldEditLast({ ...empty, text: ' ' }), false)
  assert.equal(shouldEditLast({ ...empty, attachments: 1 }), false)
  assert.equal(shouldEditLast({ ...empty, streaming: true }), false)
  assert.equal(shouldEditLast({ ...empty, modified: true }), false)
  assert.equal(shouldEditLast({ ...empty, composing: true }), false)
  assert.equal(shouldEditLast({ ...empty, key: 'ArrowDown' }), false)
})

test('the message to edit is the last one the user said on the visible branch', () => {
  assert.equal(
    lastUserMessageId([
      { id: 'u1', role: 'user' },
      { id: 'a1', role: 'assistant' },
      { id: 'u2', role: 'user' },
      { id: 'a2', role: 'assistant' },
    ]),
    'u2'
  )
  assert.equal(lastUserMessageId([{ id: 'a', role: 'assistant' }]), null)
  assert.equal(lastUserMessageId([]), null)
})

// ---------- 新对话的草稿按角色分开 ----------

// 草稿模块连带引入读取本机文件的代码，那里在加载时访问 window：先垫一个空的再引入
;(globalThis as { window?: unknown }).window ??= {}
const {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  draftKeyOf,
  getDraft,
  newChatDraftKey,
  removeDraftAttachment,
  setDraftText,
  useDrafts,
} = await import('../src/services/chat/drafts.js')

test('each character keeps its own new-chat draft; chats keep theirs', () => {
  clearAllDrafts()
  const jingxi = draftKeyOf(null, 'jingxi')
  const gojo = draftKeyOf(null, 'c0000000-0000-4000-8000-000000000001')
  const session = draftKeyOf('5dc91d87-0000-4000-8000-000000000000', 'jingxi')
  assert.notEqual(jingxi, gojo)
  assert.equal(jingxi, newChatDraftKey('jingxi'))
  assert.equal(session, '5dc91d87-0000-4000-8000-000000000000')

  setDraftText(jingxi, '写给鲸喜的话')
  assert.equal(getDraft(gojo).text, '', '切到别的角色，新对话的输入框是空的')
  setDraftText(gojo, '写给五条悟的话')
  setDraftText(session, '已有对话里的草稿')
  assert.equal(getDraft(jingxi).text, '写给鲸喜的话')
  assert.equal(getDraft(gojo).text, '写给五条悟的话')
  assert.equal(getDraft(session).text, '已有对话里的草稿')

  // 发出去只清掉这个角色的那一份
  clearSentDraft(jingxi)
  assert.equal(getDraft(jingxi).text, '')
  assert.equal(getDraft(gojo).text, '写给五条悟的话')
  // 角色被删除时释放它的新对话草稿
  clearDraft(gojo)
  assert.equal(useDrafts.getState().drafts.size, 1)
  clearAllDrafts()
  assert.equal(useDrafts.getState().drafts.size, 0)
})

test('attachments stay with the character they were added for', () => {
  clearAllDrafts()
  const file = { name: 'a.txt', size: 1 } as File
  const key = newChatDraftKey('jingxi')
  useDrafts.setState({
    drafts: new Map([[key, { text: '', attachments: [{ id: 'f1', file, isImage: false }] }]]),
  })
  assert.equal(getDraft(key).attachments.length, 1)
  assert.equal(getDraft(newChatDraftKey('other')).attachments.length, 0)
  removeDraftAttachment(key, 'f1')
  // 文字和附件都空了，草稿整个释放
  assert.equal(useDrafts.getState().drafts.has(key), false)
})

test('a new-chat draft key can never collide with a chat id', () => {
  assert.ok(newChatDraftKey('jingxi').startsWith('new:'))
  assert.ok(!/^[0-9a-f-]{36}$/.test(newChatDraftKey('00b73d11-7389-4d1d-9e3a-fcb44a343f2c')))
})

// ---------- 角色的默认聊天背景 ----------

const ids = ['bg-own', 'bg-character', 'bg-global']

test('background order: the chat’s own, then the character’s default, then the global default', () => {
  const base = { characterDefault: 'bg-character', globalDefault: 'bg-global', ids }
  assert.equal(resolveBackgroundId({ ...base, own: 'bg-own' }), 'bg-own')
  assert.equal(resolveBackgroundId({ ...base, own: undefined }), 'bg-character')
  assert.equal(
    resolveBackgroundId({ ...base, own: undefined, characterDefault: undefined }),
    'bg-global'
  )
  assert.equal(
    resolveBackgroundId({ own: undefined, characterDefault: null, globalDefault: null, ids }),
    null
  )
  // 对话明确选了「不使用背景」：不再往下找
  assert.equal(resolveBackgroundId({ ...base, own: null }), null)
})

test('a deleted image is skipped and the next default applies', () => {
  const base = { characterDefault: 'bg-character', globalDefault: 'bg-global' }
  assert.equal(resolveBackgroundId({ ...base, own: 'gone', ids }), 'bg-character')
  assert.equal(resolveBackgroundId({ ...base, own: undefined, ids: ['bg-global'] }), 'bg-global')
  assert.equal(resolveBackgroundId({ ...base, own: undefined, ids: [] }), null)
})

test('a new chat (no chat yet) starts with the character’s default background', () => {
  // 新对话页与刚建好的对话都没有自己的设置（own 为 undefined）：跟随角色的默认
  assert.equal(inheritedBackgroundId('bg-character', 'bg-global', ids), 'bg-character')
  assert.equal(inheritedBackgroundId(undefined, 'bg-global', ids), 'bg-global')
  assert.equal(inheritedBackgroundId(undefined, null, ids), null)
})

const card = () =>
  createCharacter(
    {
      id: 'c1',
      name: '五条悟',
      personality: '轻佻',
      source: { type: 'canon', title: '', medium: '' },
    },
    1000
  )

test('setting a default background is not a card edit: no revision, no origin mark', () => {
  const before = card()
  const withBackground = setChatBackground(before, 'bg-character', 2000)
  assert.equal(withBackground.chatBackground, 'bg-character')
  assert.deepEqual(withBackground.revisions, before.revisions)
  assert.deepEqual(withBackground.origin, before.origin)
  assert.ok(withBackground.updatedAt > before.updatedAt)
  // 没有变化时返回原对象
  assert.equal(setChatBackground(withBackground, 'bg-character', 3000), withBackground)
  const cleared = setChatBackground(withBackground, null, 3000)
  assert.equal('chatBackground' in cleared, false)
  assert.equal(setChatBackground(before, null, 3000), before)
})

test('the default background survives edits and reloads but is not a patchable field', () => {
  const stored = setChatBackground(card(), 'bg-character', 2000)
  const { character, changed } = applyPatch(stored, { personality: '更轻佻' }, 'user', 3000)
  assert.deepEqual(changed, ['personality'])
  assert.equal(character.chatBackground, 'bg-character')
  assert.equal(
    character.revisions.some((item) => 'chatBackground' in item.fields),
    false
  )
  // 读盘时校验：不是合法的 ID 就丢掉
  const reloaded = normalizeCharacter(JSON.parse(JSON.stringify(character)))
  assert.equal(reloaded?.chatBackground, 'bg-character')
  assert.equal(
    'chatBackground' in (normalizeCharacter({ ...character, chatBackground: '../etc' }) ?? {}),
    false
  )
})

test('a local background id never leaves the machine in exported cards', () => {
  const stored = setChatBackground(card(), 'bg-character', 2000)
  const file = toCharacterFile(stored)
  assert.ok(!file.includes('bg-character'))
  assert.ok(!file.includes('chatBackground'))
  // 别人的文件里即使带着，也不采用
  const forged = JSON.stringify({
    format: 'jingxi.character',
    version: 1,
    character: { ...stored, chatBackground: 'bg-foreign' },
  })
  assert.equal('chatBackground' in (fromCharacterFile(forged, 'c2') ?? {}), false)
  // 在本机复制角色：背景图库是同一个，默认背景跟着走
  assert.equal(duplicateOf(stored, 'c3', '五条悟 副本')?.chatBackground, 'bg-character')
})
