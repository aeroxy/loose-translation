import type {ErrorRsp} from '../shared/api.ts'
import {
  enName,
  hasCJK,
  type Line,
  listener,
  type ThreadInput,
  targetLine,
  zhName,
} from '../shared/thread.ts'
import {botHTML} from './bot.ts'

/** One-tap suggestions. Every field is free text; these only save typing. */
export const whereSuggestions: readonly string[] = [
  '🏠 家里 At home',
  '💼 公司 At work',
  "📋 家长会 Parents' evening",
  '🏥 看医生 The GP',
  '🍲 饭桌上 Family dinner',
  '💍 见家长 Meeting the parents',
  '📱 家族群 Family group chat',
  '🏡 看房 Viewing a flat',
  '🏦 银行 Bank',
  '🛂 海关 Customs',
]
export const peopleSuggestions: readonly string[] = [
  '妈妈 Mum',
  '爸爸 Dad',
  '老婆 Wife',
  '老公 Husband',
  '老板 Boss',
  '同事 Colleague',
  '丈母娘 Mother-in-law',
  '医生 Doctor',
  '老师 Teacher',
  '房东 Landlord',
]
export const tagSuggestions: readonly string[] = [
  '照实说 Faithful',
  '往好了说 Softened',
  '救自己 Save yourself',
  '加戏 Embellished',
  '说人话 Plain talk',
  '阴阳怪气 Passive-aggressive',
]

/** The element for a selector, which the page is known to have. */
export function $<T extends Element = HTMLElement>(
  selector: string,
  root: ParentNode = document,
): T {
  const el = root.querySelector<T>(selector)
  if (!el) throw Error(`no element for ${selector}`)
  return el
}

/** Text made safe to put in HTML. Everything a player typed goes through this. */
export function esc(text: string): string {
  return text.replace(
    /[&<>"']/g,
    c =>
      ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[
        c
      ] ?? c,
  )
}

/** A bilingual label: the Chinese, then the English smaller. Takes trusted HTML. */
export function bi(zh: string, en: string): string {
  return `<span class="bi">${zh} <small lang="en">${en}</small></span>`
}

/** A field's error message, shown by CSS while the field is marked invalid. */
export function errorMsg(id: string, zh: string, en: string): string {
  return `<p class="error-msg" id="${id}"><span role="img" aria-label="错误 Error">⚠️</span> ${zh} <span lang="en">${en}</span></p>`
}

/** A row of suggestion chips that fill in `field`. */
export function suggestRow(list: readonly string[], field: string): string {
  const chips = list
    .map(
      s =>
        `<button type="button" class="chip" data-fill="${field}" data-value="${esc(s)}">${esc(s)}</button>`,
    )
    .join('')
  return `<div class="suggest">${chips}</div>`
}

const faces: readonly [RegExp, string][] = [
  [/老婆|妻|媳妇|女朋友|wife|girlfriend/i, '👩'],
  [/老公|丈夫|男朋友|husband|boyfriend/i, '👨'],
  [/奶|姥|外婆|婆婆|丈母娘|grandma|nana|mother-in-law/i, '👵'],
  [/爷|外公|公公|岳父|grandpa/i, '👴'],
  [/爸|父|dad|father/i, '👨'],
  [/妈|母|mum|mom|mother/i, '👩'],
  [/医|护|doctor|nurse|\bdr\b|\bgp\b/i, '🧑‍⚕️'],
  [/老师|班主任|teacher/i, '🧑‍🏫'],
  [/警|police|officer/i, '👮'],
  [/老板|领导|经理|boss|manager/i, '🧑‍💼'],
  [/同事|员工|colleague|staff|employee/i, '🧑‍💻'],
]

/** A face for the names we recognise, else the name's first character. */
export function face(name: string): string {
  const known = faces.find(([re]) => re.test(name))
  if (known) return known[1]
  return ([...name.trim()][0] ?? '?').toUpperCase()
}

export function whereEmoji(where: string): string {
  const first = where.split(' ')[0]
  const hit = first && whereSuggestions.find(s => s.includes(first))
  return hit ? (hit.split(' ')[0] ?? '💬') : '💬'
}

/** Who the translation is for, as the translate box puts it. */
export function direction(thread: ThreadInput): {
  zh: string
  en: string
  placeholder: string
} {
  const to = listener(thread)
  return {
    zh: `翻给${zhName(to)}听`,
    en: `For ${enName(to)}`,
    placeholder: hasCJK(to)
      ? `你会怎么跟${zhName(to)}说？`
      : `What do you tell ${to}?`,
  }
}

/** A chat bubble. Person A on the left, B on the right, the line to translate ringed. */
export function bubble(thread: ThreadInput, line: Line, index: number): string {
  const name = line.by === 'a' ? thread.a : thread.b
  const isTarget = index === thread.target
  return `<div class="bubble-row ${line.by} ${isTarget ? 'target' : ''}">
    <div class="avatar" aria-hidden="true">${esc(face(name))}</div>
    <div class="bubble-wrap">
      ${isTarget ? '<div class="target-label">👆 翻这句 <span lang="en">Translate this</span></div>' : ''}
      <div class="who">${esc(name)}</div>
      <div class="bubble">${esc(line.text)}</div>
    </div>
  </div>`
}

/** Options for the post as it shows in the feed. */
export type InlineCardOptions = {
  /** Disables the buttons and keeps the bot still: the submit form's preview. */
  preview?: boolean
  /** The player joined the subreddit through the game, so it stops asking. */
  joined?: boolean
  /** The subreddit's name, escaped, for the join button. */
  subreddit?: string
}

/** The join button at the top of the post, or what replaces it once the player has joined. */
export function joinPill({
  preview,
  joined,
  subreddit = 'chn',
}: InlineCardOptions): string {
  if (joined)
    return `<span class="join-pill joined" id="joinedPill" tabindex="-1"><span aria-hidden="true">✓</span> 已加入 r/${subreddit} <span class="visually-hidden">Joined</span></span>`
  return `<button type="button" class="join-pill" data-join ${preview ? 'disabled' : ''}>＋ 加入 r/${subreddit} <span class="visually-hidden">Join</span></button>`
}

/**
 * The post as it shows in the feed: where, the line to translate, the bot asking for your take,
 * and the two ways in.
 */
export function inlineCard(
  thread: ThreadInput,
  count: number,
  options: InlineCardOptions = {},
): string {
  const before = thread.target
  const disabled = options.preview ? 'disabled' : ''
  return `<div class="inline-view">
    <div class="inline-band">
      <div class="wordmark"><b>小翻译</b><span lang="en">Loose Translation</span></div>
      ${joinPill(options)}
    </div>
    <div class="inline-body">
      <div class="where-chip">${whereEmoji(thread.where)} ${esc(thread.where)}</div>
      <div class="inline-chat">
        ${before > 0 ? `<div class="context-note">+${before} 句上文 <span lang="en">line${before > 1 ? 's' : ''} of context</span></div>` : ''}
        ${bubble(thread, targetLine(thread), thread.target)}
      </div>
      <div class="bot-row">
        ${botHTML('inlineBot', 56, options.preview)}
        <p class="bot-say">该你了：你会怎么翻？<br><span lang="en">Your turn: how would you put it?</span></p>
      </div>
      <div class="inline-actions">
        <button type="button" class="btn primary" data-open="game" ${disabled}>${bi('翻译', 'Translate')}</button>
        <button type="button" class="btn" data-open="submit" ${disabled}>${bi('投稿', 'Submit yours')}</button>
      </div>
      <div class="inline-foot">${count} 条翻译 <span lang="en">translations</span> · 看看大家怎么翻</div>
    </div>
  </div>`
}

/** A failed API call, with the server's reason. */
export class ApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

/** Calls the app's server: GET without a body, POST with one. */
export async function api<T>(path: string, body?: unknown): Promise<T> {
  const rsp = await fetch(
    path,
    body === undefined
      ? undefined
      : {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(body),
        },
  )
  const json = (await rsp.json()) as T | ErrorRsp
  if (!rsp.ok) {
    const error = (json as Partial<ErrorRsp>).error ?? rsp.statusText
    throw new ApiError(error, rsp.status)
  }
  return json as T
}

/** What to tell the player when a call fails. */
export function failure(err: unknown): string {
  if (err instanceof ApiError && err.status === 429)
    return `慢一点 <span lang="en">Slow down: ${esc(err.message)}.</span>`
  if (err instanceof ApiError && err.status === 401)
    return '先登录 <span lang="en">Log in first.</span>'
  const why = err instanceof Error ? `: ${esc(err.message)}` : ''
  return `没发出去，再试一次 <span lang="en">That didn't go through${why}. Try again.</span>`
}

/**
 * Marks which ends of each suggestion row have more, where scroll-driven animations can't. The
 * CSS fades those ends.
 */
export function hintScrollers(root: ParentNode): void {
  if (CSS.supports('animation-timeline', 'scroll()')) return
  for (const row of root.querySelectorAll<HTMLElement>('.suggest')) {
    const first = row.firstElementChild
    const last = row.lastElementChild
    if (!first || !last) continue
    const io = new IntersectionObserver(
      entries => {
        for (const {target, intersectionRatio} of entries)
          row.classList.toggle(
            target === first ? 'more-start' : 'more-end',
            intersectionRatio < 1,
          )
      },
      {root: row, threshold: 1, rootMargin: '1px'},
    )
    io.observe(first)
    io.observe(last)
  }
}
