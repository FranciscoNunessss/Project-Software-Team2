/** The learning views of the backend (WS4), in the words the web app uses (frontend/src/MyLearning.tsx). */
export type Level = number | null

export const LEVEL_NAMES = ['', 'Starting', 'Developing', 'Proficient', 'Expert']

export const levelName = (level: Level | undefined): string | undefined => (level ? LEVEL_NAMES[level] || undefined : undefined)
