import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { BUILTIN, setActiveProvider, useProviders } from '../../services/providers.js'
import { IconCheckOutline16, IconChevronDownOutline14, IconModelOutline14 } from '../base/icons.js'
import { Menu } from '../base/Menu.js'
import styles from './ChatInput.module.css'

/**
 * 模型服务切换：只在添加了自定义模型服务后出现，没有添加时输入框里只有鲸喜自己的服务，不多一个按钮。
 * 选择对之后的新回答生效，已有回答不受影响。
 */
export const ModelPicker = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  if (providers.length === 0) {
    return null
  }
  const options = [BUILTIN, ...providers]
  const current = options.find((item) => item.id === activeId) ?? options[0]
  return (
    <Menu
      options={options.map((item) => ({
        key: item.id,
        label: item.name,
        icon: item.id === current.id ? <IconCheckOutline16 /> : <span className={styles.menuGap} />,
        onSelect: () => setActiveProvider(item.id),
      }))}
    >
      {({ open, toggle }) => (
        <button
          type="button"
          className={clsx(styles.toggle, styles.modelPicker, open && styles.modelPickerOpen)}
          aria-label={t('modelPickerLabel', { name: current.name })}
          aria-haspopup="menu"
          aria-expanded={open}
          // 不抢走输入框的焦点
          onMouseDown={(event) => event.preventDefault()}
          onClick={toggle}
        >
          <IconModelOutline14 />
          <span className={clsx(styles.toggleLabel, styles.modelName)}>{current.name}</span>
          <IconChevronDownOutline14 />
        </button>
      )}
    </Menu>
  )
}
