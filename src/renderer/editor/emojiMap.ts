export const EMOJI_MAP: Record<string, string> = {
  smile: '😄',
  grinning: '😀',
  joy: '😂',
  rofl: '🤣',
  blush: '😊',
  wink: '😉',
  heart_eyes: '😍',
  thinking: '🤔',
  sunglasses: '😎',
  cry: '😢',
  sob: '😭',
  angry: '😠',
  thumbsup: '👍',
  '+1': '👍',
  thumbsdown: '👎',
  '-1': '👎',
  clap: '👏',
  pray: '🙏',
  ok_hand: '👌',
  wave: '👋',
  muscle: '💪',
  fire: '🔥',
  sparkles: '✨',
  star: '⭐',
  zap: '⚡',
  rocket: '🚀',
  tada: '🎉',
  trophy: '🏆',
  heart: '❤️',
  broken_heart: '💔',
  check: '✅',
  white_check_mark: '✅',
  x: '❌',
  warning: '⚠️',
  bulb: '💡',
  memo: '📝',
  book: '📖',
  books: '📚',
  bookmark: '🔖',
  link: '🔗',
  paperclip: '📎',
  pushpin: '📌',
  calendar: '📅',
  clock: '🕒',
  hourglass: '⏳',
  mag: '🔍',
  lock: '🔒',
  unlock: '🔓',
  key: '🔑',
  hammer: '🔨',
  wrench: '🔧',
  gear: '⚙️',
  bug: '🐛',
  computer: '💻',
  keyboard: '⌨️',
  file_folder: '📁',
  page_facing_up: '📄',
  chart_with_upwards_trend: '📈',
  coffee: '☕',
  pizza: '🍕',
  apple: '🍎',
  sun: '☀️',
  moon: '🌙',
  cloud: '☁️',
  umbrella: '☂️',
  rainbow: '🌈',
  earth_asia: '🌏',
  checkered_flag: '🏁',
  eyes: '👀',
  100: '💯',
  info: 'ℹ️',
  question: '❓',
  exclamation: '❗'
}

export function replaceEmojiShortcodes(text: string): string {
  return text.replace(/:([a-z0-9_+-]+):/gi, (match, code: string) => {
    return EMOJI_MAP[code.toLowerCase()] ?? match
  })
}

export function searchEmojis(query: string): Array<{ code: string; emoji: string }> {
  const q = query.toLowerCase().trim()
  return Object.entries(EMOJI_MAP)
    .filter(([code]) => !q || code.includes(q))
    .slice(0, 12)
    .map(([code, emoji]) => ({ code, emoji }))
}
