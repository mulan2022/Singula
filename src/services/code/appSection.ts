import { create } from 'zustand'

export type AppSection = 'chat' | 'code'

export const useAppSection = create<{ active: AppSection }>(() => ({ active: 'chat' }))

export const setAppSection = (active: AppSection) => useAppSection.setState({ active })
