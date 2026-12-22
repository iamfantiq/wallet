/** Card colours, shared by Apple, Google and the web card. The accent on Pro is the lime of proballer.lv. */
export const THEMES = {
  silver: { background: '#d9dbdf', foreground: '#15161a', label: '#4b4e57' },
  platinum: { background: '#3b3e46', foreground: '#ffffff', label: '#c9ccd4' },
  black: { background: '#0d0d0f', foreground: '#ffffff', label: '#c8f902' },
  orange: { background: '#f26a1b', foreground: '#15161a', label: '#3a1a05' },
  night: { background: '#17233f', foreground: '#ffffff', label: '#b9c6e6' },
  court: { background: '#8a4b23', foreground: '#ffffff', label: '#f6dcc6' },
} as const;
export type Theme = keyof typeof THEMES;
