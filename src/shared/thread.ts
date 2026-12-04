/** Which of the two people in a thread said a line. */
export type Side = 'a' | 'b'

export type Line = {by: Side; text: string}

/** A thread as a player submits it, or as the seed library holds it. */
export type ThreadInput = {
  kind: 'sentence' | 'scene'
  /** Where it happened, in the player's own words, e.g. "家长会 Parents' evening". */
  where: string
  /** Person A, in the player's own words, e.g. "妈妈 Mum" or "老板". */
  a: string
  /** Person B. */
  b: string
  /** One line for a sentence, two to four for a scene. */
  lines: Line[]
  /** Index of the line players translate. */
  target: number
  /** The real answer, hidden until a reader reveals it: what was actually said, or what it meant. */
  actual: string
  /** What happened next, shown with the answer. */
  note: string
}

/** A thread as stored for its post. */
export type Thread = ThreadInput & {
  /** Who posted it, without `u/`. */
  author: string
}

/** A translation as a player submits it. */
export type TranslationInput = {text: string; tag: string}

/** Longest allowed text, in characters (code points). */
export const limits = {
  where: 40,
  name: 30,
  line: 200,
  actual: 200,
  note: 200,
  sceneLines: {min: 2, max: 4},
  translation: 200,
  tag: 16,
} as const

/** Names used when a player leaves a person blank. */
export const defaultNames: Readonly<Record<Side, string>> = {
  a: '甲 Person A',
  b: '乙 Person B',
}

export type Checked<T> = {ok: true; value: T} | {ok: false; error: string}

/** Text on one line: trimmed, with every run of whitespace, newlines too, made one space. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Length as a text field's `maxlength` counts it, in UTF-16 code units, so the field's own limit
 * and this check always agree. A Chinese character counts as one, most emoji as two.
 */
export function charCount(text: string): number {
  return text.length
}

/**
 * Checks and tidies a thread. The browser runs it before posting so it can point at the problem,
 * and the server runs it again, since only the server's check counts.
 */
export function checkThread(input: unknown): Checked<ThreadInput> {
  return checked(() => parseThread(input))
}

/** Checks and tidies a translation and its optional tag. */
export function checkTranslation(input: unknown): Checked<TranslationInput> {
  return checked(() => {
    if (!isRecord(input)) throw new Invalid('not a translation')
    const text = field(input.text, 'translation', limits.translation)
    if (!text) throw new Invalid('the translation is empty')
    // No colons in a tag: the comment's first colon is where the translation starts.
    const tag = oneLine(
      field(input.tag ?? '', 'tag', limits.tag).replace(/^#+|[:：]/g, ''),
    )
    return {text, tag}
  })
}

/** The line players translate. */
export function targetLine(thread: ThreadInput): Line {
  const line = thread.lines[thread.target]
  if (!line) throw Error(`thread has no line ${thread.target}`)
  return line
}

/** Who the line to translate is for: whoever didn't say it. */
export function listener(thread: ThreadInput): string {
  return targetLine(thread).by === 'a' ? thread.b : thread.a
}

const cjk = /[㐀-鿿]/

export function hasCJK(text: string): boolean {
  return cjk.test(text)
}

/** The Chinese part of a name typed in both languages: "妈妈 Mum" is 妈妈. Names with none stay whole. */
export function zhName(name: string): string {
  return (
    name
      .split(' ')
      .filter(word => cjk.test(word))
      .join('') || name
  )
}

/** The English part of a name typed in both languages: "Mr Davies 房东" is Mr Davies. */
export function enName(name: string): string {
  return (
    name
      .split(' ')
      .filter(word => word && !cjk.test(word))
      .join(' ') || name
  )
}

/** The post title: `你会怎么翻？家长会：And he hasn't handed i…`. */
export function titleOf(thread: ThreadInput): string {
  const chars = [...targetLine(thread).text]
  const line =
    chars.length > 22 ? `${chars.slice(0, 22).join('')}…` : chars.join('')
  return `你会怎么翻？${zhName(thread.where)}：${line}`
}

/** A translation as its comment reads on Reddit: `🗣️ 我的翻译 #救自己：……`. */
export function commentText({text, tag}: TranslationInput): string {
  return `🗣️ 我的翻译${tag ? ` #${tag}` : ''}：${text}`
}

const commentPattern =
  /^(?:🗣️?\s*)?我的翻译\s*(?:#([^:：\n]*?)\s*)?[:：]\s*(.+)$/su

/**
 * Reads a translation back from its comment as the comment reads now, so a player's edits show.
 * Any comment that starts the way {@link commentText} writes them counts, even one typed by hand.
 */
export function readComment(body: string): TranslationInput | undefined {
  // Reddit escapes &, < and > in comment bodies.
  const unescaped = body.replace(
    /&(amp|lt|gt);/g,
    (_, name: string) => ({amp: '&', lt: '<', gt: '>'})[name] ?? '',
  )
  const match = commentPattern.exec(unescaped.trim())
  const text = oneLine(match?.[2] ?? '')
  if (!text) return
  return {text, tag: oneLine(match?.[1] ?? '')}
}

/** The thread as Markdown, for old Reddit, which can't show the game. */
export function fallbackText(thread: ThreadInput): string {
  const lines = thread.lines.map((line, i) => {
    const said = `**${line.by === 'a' ? thread.a : thread.b}:** ${line.text}`
    return i === thread.target ? `${said} 👈 翻这句 Translate this` : said
  })
  return [
    `**在哪 Where:** ${thread.where}`,
    lines.join('\n\n'),
    '在新版 Reddit 或 Reddit app 里打开来玩。Open this post in the Reddit app or on new Reddit to play.',
  ].join('\n\n')
}

/** Everything the player wrote, for Reddit's review of posts made on a player's behalf. */
export function playerText(thread: ThreadInput): string {
  return [
    thread.where,
    thread.a,
    thread.b,
    ...thread.lines.map(line => line.text),
    thread.actual,
    thread.note,
  ]
    .filter(Boolean)
    .join('\n')
}

class Invalid extends Error {}

function checked<T>(parse: () => T): Checked<T> {
  try {
    return {ok: true, value: parse()}
  } catch (err) {
    if (err instanceof Invalid) return {ok: false, error: err.message}
    throw err
  }
}

function parseThread(input: unknown): ThreadInput {
  if (!isRecord(input)) throw new Invalid('not a thread')
  const {kind} = input
  if (kind !== 'sentence' && kind !== 'scene')
    throw new Invalid('kind must be sentence or scene')
  const where = field(input.where, 'where', limits.where)
  if (!where) throw new Invalid('where is empty')
  const a = field(input.a ?? '', 'person A', limits.name) || defaultNames.a
  const b = field(input.b ?? '', 'person B', limits.name) || defaultNames.b

  if (!Array.isArray(input.lines)) throw new Invalid('lines must be a list')
  const count = input.lines.length
  if (kind === 'sentence' && count !== 1)
    throw new Invalid('a sentence has one line')
  const {min, max} = limits.sceneLines
  if (kind === 'scene' && (count < min || count > max))
    throw new Invalid(`a scene has ${min} to ${max} lines`)
  const lines = input.lines.map(parseLine)

  const {target} = input
  if (typeof target !== 'number' || !lines[target])
    throw new Invalid('target must be one of the lines')

  return {
    kind,
    where,
    a,
    b,
    lines,
    target,
    actual: field(input.actual ?? '', 'actual', limits.actual),
    note: field(input.note ?? '', 'note', limits.note),
  }
}

function parseLine(line: unknown, i: number): Line {
  const name = `line ${i + 1}`
  if (!isRecord(line) || (line.by !== 'a' && line.by !== 'b'))
    throw new Invalid(`${name} must be said by a or b`)
  const text = field(line.text, name, limits.line)
  if (!text) throw new Invalid(`${name} is empty`)
  return {by: line.by, text}
}

/** A text field on one line, within its limit. */
function field(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string') throw new Invalid(`${name} must be text`)
  const text = oneLine(value)
  if (charCount(text) > max)
    throw new Invalid(`${name} is over ${max} characters`)
  return text
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
