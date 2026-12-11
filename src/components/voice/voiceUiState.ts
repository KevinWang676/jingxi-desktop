import { create } from 'zustand'

/** 朗读引导用的界面状态：keySheet 为没有鲸喜密钥时点了朗读，弹出「声音需要鲸喜密钥」 */
export const useVoiceUi = create(() => ({ keySheet: false }))

export const openVoiceKeySheet = () => useVoiceUi.setState({ keySheet: true })
export const closeVoiceKeySheet = () => useVoiceUi.setState({ keySheet: false })
