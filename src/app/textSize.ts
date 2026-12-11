import { useSettings, type TextSize } from '../services/settings.js'

/**
 * 文字大小落到页面上的方式：body 上的 data-text-size 属性（small / large），标准大小不带这个属性。
 * theme.css 据此把整组字号变量（--jx-fs-*）和对话正文（14 / 15 / 17px）一起换一档。
 */
export const textSizeAttribute = (value: TextSize): 'small' | 'large' | undefined =>
  value === 'standard' ? undefined : value

const applyTextSize = (value: TextSize) => {
  const attribute = textSizeAttribute(value)
  if (attribute) {
    document.body.dataset.textSize = attribute
  } else {
    delete document.body.dataset.textSize
  }
}

/** 首屏渲染前应用一次，之后随设置变化更新 */
export const setupTextSize = () => {
  applyTextSize(useSettings.getState().textSize)
  useSettings.subscribe((state, previous) => {
    if (state.textSize !== previous.textSize) {
      applyTextSize(state.textSize)
    }
  })
}
