import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconPanelLeftOutline16,
  IconPersonaOutline16,
  IconSettingsOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { setSiderCollapsed } from '../../services/settings.js'
import { resolveCharacterId } from '../../services/characters/core.js'
import { useBuilder } from '../../services/characters/builder/session.js'
import { useCharacter, useCharacters } from '../../services/characters/store.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import {
  newChat,
  previewSessionMemory,
  removeSession,
  useChatStore,
} from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { CharacterRail } from '../characters/CharacterRail.js'
import { DiaryNavButton } from '../diary/DiaryNavButton.js'
import { useDiaryPage } from '../diary/diaryPageState.js'
import { ForgetMemoryOption } from '../memory/ForgetMemoryOption.js'
import { openMemoryPage, useMemoryPage } from '../memory/memoryPageState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

/**
 * 对话列表：当前选中角色的名字与收起按钮、开启新对话、按时间分组的对话、底部的入口（日记、记忆、设置）。
 * 只列出选中角色的对话——换角色在最左侧的角色栏。移动端放在抽屉里，收起按钮关闭抽屉。
 * 收起时整个组件仍然在：列表隐藏，底部的入口缩成一列图标留在角色栏底部（样式见 .siderCollapsed）。
 */
export const Sider = ({
  mobile = false,
  collapsed = false,
}: {
  mobile?: boolean
  /** 收起：只留底部的入口，缩成图标叠在角色栏底部 */
  collapsed?: boolean
}) => {
  const t = useTranslate()
  const character = useCharacter()
  const characters = useCharacters((state) => state.characters)
  const allSessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const [now, setNow] = useState(Date.now)
  // 没有记录角色的旧对话、角色已被删除的对话都归鲸喜
  const sessions = useMemo(() => {
    const known = new Set(characters.map((item) => item.id))
    return allSessions.filter(
      (session) => resolveCharacterId(session.characterId, known) === character.id
    )
  }, [allSessions, characters, character.id])
  const groups = useMemo(() => groupSessions(sessions, now, t), [sessions, now, t])
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  // 记忆页开着时，底部的「记忆」和选中的对话一样标出来
  const memoryOpen = useMemoryPage((state) => state.open)
  // 日记、记忆、新角色占据了对话区时，选中的是那一页：对话列表里不再同时标着上次的对话
  const diaryOpen = useDiaryPage((state) => state.open)
  const building = useBuilder((state) => state.view !== 'closed')
  const elsewhere = diaryOpen || memoryOpen || building

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  return (
    <div
      className={clsx(styles.sider, mobile && styles.mobile, collapsed && styles.siderCollapsed)}
      data-sider-collapsed={collapsed ? '' : undefined}
    >
      <div className={styles.top}>
        <div className={styles.brand}>
          <span className={styles.appName}>{character.name}</span>
        </div>
        <IconButton
          size="m"
          icon={<IconPanelLeftOutline16 />}
          tooltip={t('collapseSiderbarButton')}
          tooltipPlacement="bottom"
          onClick={() => (mobile ? closeMobileSider() : setSiderCollapsed(true))}
        />
      </div>
      <button
        type="button"
        className={styles.newChat}
        onClick={() => {
          newChat()
          closeMobileSider()
        }}
      >
        <span className={styles.newChatIcon}>
          <NewChatIcon />
        </span>
        {t('newChat')}
      </button>
      <div className={styles.listWrap}>
        <div className={styles.list}>
          {groups.length === 0 ? (
            <div className={styles.empty}>{t('sessionListEmpty', { name: character.name })}</div>
          ) : null}
          {groups.map((group) => (
            <div key={group.key} className={styles.section}>
              <div className={styles.sectionHeader}>{group.label}</div>
              {group.sessions.map((session) => (
                <SessionItem
                  key={session.id}
                  session={session}
                  active={!elsewhere && session.id === activeId}
                  onDelete={() => setDeleting(session)}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      {/* 底部的入口：日记、记忆、设置 */}
      <nav className={styles.bottom}>
        <DiaryNavButton
          className={styles.settings}
          iconClassName={styles.settingsIcon}
          labelClassName={styles.settingsLabel}
          onOpen={closeMobileSider}
        />
        <button
          type="button"
          className={styles.settings}
          aria-current={memoryOpen ? 'page' : undefined}
          onClick={() => {
            openMemoryPage()
            closeMobileSider()
          }}
        >
          <span className={styles.settingsIcon}>
            <IconPersonaOutline16 />
          </span>
          <span className={styles.settingsLabel}>{t('memoryTitle')}</span>
        </button>
        <button type="button" className={styles.settings} onClick={() => openSettings('general')}>
          <span className={styles.settingsIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={styles.settingsLabel}>{t('settings')}</span>
        </button>
      </nav>
      {deleting ? (
        <DeleteSessionDialog session={deleting} onClose={() => setDeleting(null)} />
      ) : null}
    </div>
  )
}

/**
 * 删除对话的确认：对话与附件从本机永久删除。AI 从这个对话里记住了内容时，
 * 列出来并提供「一并忘掉」（默认不勾选：删记录不等于让 AI 忘记你）。
 */
const DeleteSessionDialog = ({
  session,
  onClose,
}: {
  session: SessionSummary
  onClose: () => void
}) => {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const [memories, setMemories] = useState<string[]>([])
  const [forget, setForget] = useState(false)

  useEffect(() => {
    let active = true
    void previewSessionMemory(session.id).then((texts) => {
      if (active) {
        setMemories(texts)
      }
    })
    return () => {
      active = false
    }
  }, [session.id])

  return (
    <Modal
      title={t('deleteSessionModalContentTitle')}
      onClose={() => {
        if (!pending) {
          onClose()
        }
      }}
      footer={
        <>
          <Button variant="outlined" disabled={pending} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={async () => {
              setPending(true)
              try {
                if (await removeSession(session.id, { forgetMemory: forget })) {
                  onClose()
                } else {
                  showToast({ key: 'sessionDeleteFailed', type: 'error' })
                }
              } finally {
                setPending(false)
              }
            }}
          >
            {t('delete')}
          </Button>
        </>
      }
    >
      {session.title ? <div className={styles.deleteTitle}>{session.title}</div> : null}
      {t('deleteSessionWithFilesDescription')}
      <ForgetMemoryOption
        memories={memories}
        checked={forget}
        disabled={pending}
        onChange={setForget}
      />
    </Modal>
  )
}

/** 移动端抽屉：角色栏与对话列表并排，浮在页面上方，点空白区域关闭。 */
export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  if (!open) {
    return null
  }
  return (
    <>
      <div className={styles.drawerMask} onClick={closeMobileSider} />
      <div className={styles.drawer}>
        <CharacterRail />
        <Sider mobile />
      </div>
    </>
  )
}
