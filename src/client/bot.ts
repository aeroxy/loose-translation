// The bot: BoopFace (https://boopface.com, MIT License, by CX ART Lab), in our colours. Its code
// loads after the page first draws, so the post shows at once and the bot joins a moment later.
import type {BoopFace} from 'boopface'

/** The bot's markup: red with white eyes, like the app icon. Decorative, so hidden from screen readers. */
export function botHTML(id: string, size: number, still = false): string {
  return `<boop-face id="${id}" size="${size}" color="#ea0027" eye-color="#ffffff" auto-sleep="0" motion="${still ? 'reduce' : 'auto'}" aria-hidden="true" style="--bot-size: ${size}px"></boop-face>`
}

let loading: Promise<unknown> | undefined

/**
 * Loads the bot's code, once. Until then each bot holds its space empty. If it can't load, the bots
 * give their space back, and a later call tries again.
 */
export function loadBot(): void {
  if (loading !== undefined) return
  loading = import('./boopface.ts').then(
    () => {
      delete document.documentElement.dataset.bot
    },
    err => {
      console.error(`bot didn't load; ${err}`)
      document.documentElement.dataset.bot = 'none'
      loading = undefined
    },
  )
}

/** Has the bot with this id do something, once its code has loaded. */
export function withBot(id: string, act: (bot: BoopFace) => unknown): void {
  void customElements.whenDefined('boop-face').then(() => {
    const bot = document.getElementById(id)
    if (bot instanceof HTMLElement && 'play' in bot) act(bot as BoopFace)
  })
}

/** Plays the waiting dance for a few seconds when the bot first comes into view, then it idles. */
export function greetWhenSeen(id: string): void {
  const el = document.getElementById(id)
  if (!el) return
  const io = new IntersectionObserver(
    entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      io.disconnect()
      withBot(id, bot => {
        void bot.startWaiting({variant: 'wave'})
        setTimeout(() => bot.reset(), 5000)
      })
    },
    {threshold: 0.6},
  )
  io.observe(el)
}
