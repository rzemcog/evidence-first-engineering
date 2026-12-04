import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

type Language = 'ru' | 'en'
type Theme = 'system' | 'light' | 'dark'
type Preferences = {
  language: Language
  theme: Theme
  setLanguage: (language: Language) => void
  setTheme: (theme: Theme) => void
  t: (ru: string, en: string) => string
}
const Context = createContext<Preferences | null>(null)

function readPreference(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Keep preferences usable for the current session when storage is unavailable.
  }
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>(() => readPreference('efer.language') === 'en' ? 'en' : 'ru')
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = readPreference('efer.theme')
    return saved === 'light' || saved === 'dark' ? saved : 'system'
  })
  useEffect(() => {
    writePreference('efer.language', language)
    document.documentElement.lang = language
  }, [language])
  useEffect(() => {
    writePreference('efer.theme', theme)
    const media = matchMedia('(prefers-color-scheme: dark)')
    const update = () => document.documentElement.classList.toggle('dark', theme === 'dark' || (theme === 'system' && media.matches))
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [theme])
  return <Context.Provider value={{ language, theme, setLanguage, setTheme, t: (ru, en) => language === 'ru' ? ru : en }}>{children}</Context.Provider>
}

export function usePreferences() {
  const value = useContext(Context)
  if (!value) throw new Error('PreferencesProvider is missing')
  return value
}
