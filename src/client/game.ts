// The game, opened from the post: the scene, your translation, everyone else's, the reveal, and
// the form for a new thread.
import {
  canRunAsUser,
  context,
  exitExpandedMode,
  navigateTo,
  showLoginPrompt,
} from '@devvit/web/client'
import {
  Endpoint,
  type GetThreadRsp,
  type PostSubmitRsp,
  type PostTranslateRsp,
  type Translation,
} from '../shared/api.ts'
import {
  checkThread,
  defaultNames,
  hasCJK,
  type Line,
  limits,
  type Side,
  type Thread,
  type ThreadInput,
  titleOf,
  zhName,
} from '../shared/thread.ts'
import {botHTML, loadBot, withBot} from './bot.ts'
import {joinSubreddit, subredditName} from './join.ts'
import {
  $,
  api,
  bi,
  bubble,
  direction,
  errorMsg,
  esc,
  failure,
  hintScrollers,
  inlineCard,
  peopleSuggestions,
  suggestRow,
  tagSuggestions,
  whereEmoji,
  whereSuggestions,
} from './ui.ts'

type View = 'game' | 'submit'
type Form = Omit<ThreadInput, 'lines'> & {lines: Line[]}

const consentNeeded =
  '要你同意，才能用你的账号发 <span lang="en">Posting as you needs your OK first.</span>'

let thread: Thread | null = null
let translations: Translation[] = []
// submit.html opens straight on the form; game.html on the game.
let view: View =
  document.documentElement.dataset.view === 'submit' ? 'submit' : 'game'
let joined = false
let revealed = false
const draft = {text: '', tag: ''}
let form: Form = blankForm()

/** The player's username, or undefined when logged out. Outside Reddit there's no context. */
function me(): string | undefined {
  return context?.username
}

async function load(): Promise<void> {
  try {
    const rsp = await api<GetThreadRsp>(Endpoint.Thread)
    thread = rsp.thread
    translations = rsp.translations
    joined = rsp.joined
  } catch {
    $('#app').innerHTML = `<div class="page-note">
        <p>没加载出来 <span lang="en">This didn't load.</span></p>
        <button type="button" class="btn" data-retry>${bi('再试一次', 'Try again')}</button>
      </div>`
    return
  }
  render()
  loadBot()
}

/** Shows the current view, then focuses `focus` if given. */
function render(focus?: string): void {
  if (view === 'game' && thread) renderGame(thread)
  else renderSubmit()
  window.scrollTo({top: 0})
  if (focus) document.querySelector<HTMLElement>(focus)?.focus()
}

/* ---------- the game ---------- */

function renderGame(t: Thread): void {
  const dir = direction(t)
  const list = [...translations].sort((x, y) => y.score - x.score)
  const mine = me()
  $('#app').innerHTML = `
    <header class="topbar">
      <button type="button" class="back" data-action="close" aria-label="关闭 Close">←</button>
      <div class="t"><h1 tabindex="-1">${esc(titleOf(t))}</h1><small>${whereEmoji(t.where)} ${esc(t.where)} · u/${esc(t.author)}</small></div>
    </header>

    <section class="section" aria-label="对话 The scene">${t.lines.map((line, i) => bubble(t, line, i)).join('')}</section>

    <section class="section">
      <form class="translate-box" id="trForm" novalidate>
        <div class="dir-row">
          <label class="dir" for="trText">✍️ ${esc(dir.zh)} · <span lang="en">${esc(dir.en)}</span></label>
          ${botHTML('trBot', 44)}
        </div>
        <textarea class="field-text" id="trText" required maxlength="${limits.translation}" data-error="err-tr" aria-invalid="false" placeholder="${esc(dir.placeholder)}">${esc(draft.text)}</textarea>
        ${errorMsg('err-tr', '先写下你的翻译', 'Write your translation first.')}
        <label class="mini" for="trTag">标签 <span lang="en">Tag</span> <span class="hint">· 可选，随便写 <span lang="en">optional, anything you like</span></span></label>
        <input class="text-in" id="trTag" maxlength="${limits.tag}" enterkeyhint="done" autocomplete="off" value="${esc(draft.tag)}" placeholder="比如：救自己 e.g. Save yourself">
        ${suggestRow(tagSuggestions, 'tag')}
        <div class="translate-foot">
          <span class="count hint"><span id="trCount">${draft.text.length}</span>/${limits.translation} · 以你的账号发出 <span lang="en">posts as you</span></span>
          <button type="submit" class="btn primary">${bi('发出', 'Post my translation')}</button>
        </div>
        <p class="form-error" id="trError" role="alert"></p>
      </form>
    </section>

    <section class="section">
      <div class="section-head"><h2>${bi('大家怎么翻', 'Top translations')}</h2><span class="hint">按票数，点 ▲ 去投票 <span lang="en">by votes; tap ▲ to vote</span></span></div>
      ${
        list.length
          ? `<ol class="tr-list">${list.map(tr => translationItem(tr, tr.by === mine)).join('')}</ol>`
          : '<p class="empty-list">还没有人翻，来当第一个 <span lang="en">No translations yet. Be the first.</span></p>'
      }
    </section>

    <section class="section">
      <div class="section-head"><h2>${bi('原版', 'What really got said')}</h2></div>
      <details class="reveal" id="reveal" ${revealed ? 'open' : ''}>
        <summary class="btn ghost">${bi('👀 揭晓', 'Reveal')}</summary>
        <div class="reveal-card">
          <div class="hint">u/${esc(t.author)} 说，当时其实是 <span lang="en">says it really was</span></div>
          <p class="said">“${esc(t.actual || '（没留答案 no answer left）')}”</p>
          ${t.note ? `<p class="note">${esc(t.note)}</p>` : ''}
        </div>
      </details>
      <p class="hint">不用先翻也能看 <span lang="en">No need to translate first.</span></p>
    </section>

    <section class="section">
      <div class="turn-card">
        <div class="emoji" aria-hidden="true">🗣️</div>
        <div><p><b>轮到你了</b>：你听过哪句话最需要翻译？<br><span class="hint" lang="en">Your turn: what's a line that needed translating?</span></p>
          <button type="button" class="btn brand" data-view="submit">${bi('投稿', 'Submit yours')}</button></div>
      </div>
    </section>

    <div class="subscribe-row">${joinRow()}</div>`
  const reveal = $<HTMLDetailsElement>('#reveal')
  reveal.addEventListener('toggle', () => {
    revealed = reveal.open
    if (reveal.open) withBot('trBot', bot => bot.play('wink'))
  })
  hintScrollers($('#app'))
}

function translationItem(tr: Translation, mine: boolean): string {
  return `<li class="tr ${mine ? 'mine' : ''}" id="tr-${esc(tr.id)}" tabindex="-1">
    <div class="vote"><button type="button" data-permalink="${esc(tr.permalink)}" aria-label="去 Reddit 投票 Vote on Reddit">▲</button><span>${tr.score}</span></div>
    <div><p class="tr-text">${esc(tr.text)}</p>
      <div class="tr-meta">${tr.tag ? `<span class="tag">#${esc(tr.tag)}</span>` : ''}<span>u/${esc(tr.by)}</span>
        ${mine ? '<span class="mine-note"><span aria-hidden="true">✓</span> 你的 <span lang="en">yours</span></span>' : ''}</div></div>
  </li>`
}

function joinRow(error = ''): string {
  if (joined)
    return '<p class="status-note" id="joinedNote" tabindex="-1"><span aria-hidden="true">✓</span> 已加入 <span lang="en">Joined</span></p>'
  return `<button type="button" class="btn ghost" id="subBtn">${bi(`＋ 加入 r/${subredditName()}`, 'Join')}</button>
    <p class="form-error" role="alert">${error}</p>`
}

async function postTranslation(
  event: SubmitEvent,
  formEl: HTMLFormElement,
): Promise<void> {
  const error = $('#trError')
  error.textContent = ''
  if (!validate(formEl)) {
    withBot('trBot', bot => bot.play('shake'))
    return
  }
  if (!me()) return showLoginPrompt()
  if (!(await canRunAsUser(event))) {
    error.innerHTML = consentNeeded
    return
  }
  const button = $<HTMLButtonElement>('[type="submit"]', formEl)
  button.disabled = true // one press, one post
  try {
    const sent = {text: draft.text, tag: draft.tag}
    const {translation} = await api<PostTranslateRsp>(Endpoint.Translate, sent)
    translations = [...translations, translation]
    // Keep anything the player typed while it was posting.
    if (draft.text === sent.text) draft.text = ''
    if (draft.tag === sent.tag) draft.tag = ''
    if (view === 'game') render(`#tr-${CSS.escape(translation.id)}`)
    withBot('trBot', bot => bot.play('love'))
  } catch (err) {
    button.disabled = false
    error.innerHTML = failure(err)
    withBot('trBot', bot => bot.play('failure'))
  }
}

let typingTimer: ReturnType<typeof setTimeout> | undefined

/** Text cursors for the bot's eyes while the player types, back to idle once they stop. */
function botTyping(): void {
  withBot('trBot', bot => bot.input(true))
  clearTimeout(typingTimer)
  typingTimer = setTimeout(
    () => withBot('trBot', bot => bot.input(false)),
    1500,
  )
}

async function join(event: MouseEvent): Promise<void> {
  const row = $('.subscribe-row')
  try {
    const result = await joinSubreddit(event)
    if (result === 'declined') row.innerHTML = joinRow(consentNeeded)
    if (result !== 'joined') return
    joined = true
    row.innerHTML = joinRow()
    $('#joinedNote').focus()
    withBot('trBot', bot => bot.play('love'))
  } catch (err) {
    row.innerHTML = joinRow(failure(err))
  }
}

/* ---------- the form for a new thread ---------- */

function blankForm(): Form {
  return {
    kind: 'scene',
    where: '',
    a: '',
    b: '',
    lines: [
      {by: 'a', text: ''},
      {by: 'b', text: ''},
    ],
    target: 0,
    actual: '',
    note: '',
  }
}

const fields: Readonly<
  Record<string, 'where' | 'a' | 'b' | 'actual' | 'note'>
> = {
  fWhere: 'where',
  fA: 'a',
  fB: 'b',
  fActual: 'actual',
  fNote: 'note',
}
const fills: Readonly<Record<string, string>> = {
  where: 'fWhere',
  a: 'fA',
  b: 'fB',
  tag: 'trTag',
}

function visibleLines(): Line[] {
  return form.kind === 'sentence' ? form.lines.slice(0, 1) : form.lines
}

function targetIndex(): number {
  return form.kind === 'sentence' ? 0 : form.target
}

function speakerName(by: Side): string {
  return form[by].trim() || defaultNames[by]
}

function placeholderFor(by: Side): string {
  const name = form[by].trim()
  if (!name)
    return by === 'a'
      ? '甲说了什么？ What did A say?'
      : '乙说了什么？ What did B say?'
  return hasCJK(name) ? `${zhName(name)}说了什么？` : `What did ${name} say?`
}

/** The thread as the player has it so far, to send. The server fills in blank names. */
function formInput(): ThreadInput {
  return {...form, lines: visibleLines(), target: targetIndex()}
}

/** The thread as it would look, with stand-ins for what's still blank. */
function previewThread(): ThreadInput {
  return {
    ...formInput(),
    where: form.where.trim() || '……',
    a: speakerName('a'),
    b: speakerName('b'),
    lines: visibleLines().map(line => ({...line, text: line.text || '……'})),
  }
}

function lineRow(line: Line, i: number, scene: boolean, count: number): string {
  const speakers = (['a', 'b'] as const)
    .map(
      by =>
        `<label class="opt"><input type="radio" class="visually-hidden" name="by-${i}" value="${by}" ${line.by === by ? 'checked' : ''}><span data-speaker="${by}">${esc(speakerName(by))}</span></label>`,
    )
    .join('')
  return `<div class="line-row">
    <div class="controls">
      <fieldset>
        <legend class="visually-hidden">第 ${i + 1} 句是谁说的 Who said line ${i + 1}</legend>
        <div class="seg">${speakers}</div>
      </fieldset>
      ${scene ? `<label class="opt pick"><input type="radio" class="visually-hidden" name="target" value="${i}" ${i === form.target ? 'checked' : ''}><span>👆 翻这句 <span lang="en">Translate this</span><span class="visually-hidden">，第 ${i + 1} 句 line ${i + 1}</span></span></label>` : ''}
      ${scene && count > limits.sceneLines.min ? `<button type="button" class="remove" data-remove="${i}" aria-label="删掉第 ${i + 1} 句 Remove line ${i + 1}">✕</button>` : ''}
    </div>
    <label class="visually-hidden" for="line-${i}">第 ${i + 1} 句 Line ${i + 1}</label>
    <textarea class="field-text short" id="line-${i}" data-line="${i}" required maxlength="${limits.line}" data-error="err-line-${i}" aria-invalid="false" placeholder="${esc(placeholderFor(line.by))}">${esc(line.text)}</textarea>
    ${errorMsg(`err-line-${i}`, '这句不能空', "This line can't be empty.")}
  </div>`
}

function renderSubmit(): void {
  const lines = visibleLines()
  const scene = form.kind === 'scene'
  $('#app').innerHTML = `
    <header class="topbar">
      <button type="button" class="back" data-action="back" aria-label="返回 Back">←</button>
      <div class="t"><h1 tabindex="-1">投稿 <span lang="en">Submit a line</span></h1><small>一句需要翻译的话 · <span lang="en">a line that needed translating</span></small></div>
    </header>
    <form class="form" id="threadForm" novalidate>
      <fieldset>
        <legend>类型 <span lang="en">What kind</span></legend>
        <div class="seg">
          <label class="opt"><input type="radio" class="visually-hidden" name="kind" value="sentence" ${scene ? '' : 'checked'}><span>一句话 <span lang="en">One line</span></span></label>
          <label class="opt"><input type="radio" class="visually-hidden" name="kind" value="scene" ${scene ? 'checked' : ''}><span>一段对话 <span lang="en">A scene</span></span></label>
        </div>
      </fieldset>

      <div>
        <label class="field-label" for="fWhere">在哪 <span lang="en">Where</span></label>
        <input class="text-in" id="fWhere" required maxlength="${limits.where}" enterkeyhint="next" autocomplete="off" data-error="err-where" aria-invalid="false" value="${esc(form.where)}" placeholder="比如：家里、公司、家长会 e.g. at work">
        ${errorMsg('err-where', '写一下在哪', 'Say where it happened.')}
        ${suggestRow(
          whereSuggestions.map(s => s.replace(/^\S+\s/, '')),
          'where',
        )}
      </div>

      <fieldset>
        <legend>谁和谁 <span lang="en">Who's talking</span> <span class="hint">· 谁都行 <span lang="en">anyone at all</span></span></legend>
        <div class="two">
          <div>
            <label class="field-label" for="fA">甲 <span lang="en">Person A</span></label>
            <input class="text-in" id="fA" maxlength="${limits.name}" enterkeyhint="next" autocomplete="off" value="${esc(form.a)}" placeholder="比如：老公 e.g. Husband">
            ${suggestRow(peopleSuggestions, 'a')}
          </div>
          <div>
            <label class="field-label" for="fB">乙 <span lang="en">Person B</span></label>
            <input class="text-in" id="fB" maxlength="${limits.name}" enterkeyhint="next" autocomplete="off" value="${esc(form.b)}" placeholder="比如：老婆 e.g. Wife">
            ${suggestRow(peopleSuggestions, 'b')}
          </div>
        </div>
      </fieldset>

      <fieldset>
        <legend>${scene ? '对话 <span lang="en">The lines</span> <span class="hint">· 选一句让大家翻 <span lang="en">pick the one to translate</span></span>' : '那句话 <span lang="en">The line</span>'}</legend>
        ${lines.map((line, i) => lineRow(line, i, scene, lines.length)).join('')}
        ${scene && lines.length < limits.sceneLines.max ? `<button type="button" class="btn ghost" id="addLine">${bi('＋ 加一句', 'Add a line')}</button>` : ''}
      </fieldset>

      <div>
        <label class="field-label" for="fActual">当时其实是 <span lang="en">What really got said</span> <span class="hint">· 可选，揭晓前看不到 <span lang="en">optional, hidden until revealed</span></span></label>
        <textarea class="field-text short" id="fActual" maxlength="${limits.actual}">${esc(form.actual)}</textarea>
      </div>
      <div>
        <label class="field-label" for="fNote">后来呢 <span lang="en">What happened next</span> <span class="hint">· 可选 <span lang="en">optional</span></span></label>
        <textarea class="field-text short" id="fNote" maxlength="${limits.note}">${esc(form.note)}</textarea>
      </div>

      <div>
        <h2 class="field-label">预览 <span lang="en">Preview</span></h2>
        <div class="preview-wrap" id="preview"></div>
      </div>
      <div class="form-foot">
        <button type="submit" class="btn primary">${bi('发出', 'Post it as you')}</button>
        <p class="hint">会以你的账号发一个新帖 <span lang="en">This makes a new post under your name.</span></p>
        <p class="form-error" id="postError" role="alert"></p>
      </div>
    </form>`
  markTarget()
  renderPreview()
  hintScrollers($('#app'))
}

function renderPreview(): void {
  const t = previewThread()
  $('#preview').innerHTML =
    `<div class="post-meta"><span class="sub">r/${subredditName()}</span><span aria-hidden="true">·</span><span>u/${esc(me() ?? 'you')}</span></div>
    <p class="post-title">${esc(titleOf(t))}</p>${inlineCard(t, 0, {preview: true, joined, subreddit: subredditName()})}`
}

/** Rings the line to translate. */
function markTarget(): void {
  const target = targetIndex()
  document.querySelectorAll('.line-row').forEach((row, i) => {
    row.classList.toggle('is-target', i === target)
  })
}

function updateSpeakerLabels(): void {
  for (const span of document.querySelectorAll<HTMLElement>('[data-speaker]'))
    span.textContent = speakerName(span.dataset.speaker as Side)
  for (const ta of document.querySelectorAll<HTMLTextAreaElement>(
    '[data-line]',
  )) {
    const line = form.lines[Number(ta.dataset.line)]
    if (line) ta.placeholder = placeholderFor(line.by)
  }
}

async function postThread(
  event: SubmitEvent,
  formEl: HTMLFormElement,
): Promise<void> {
  const error = $('#postError')
  error.textContent = ''
  if (!validate(formEl)) return
  const check = checkThread(formInput())
  if (!check.ok) {
    error.textContent = check.error
    return
  }
  if (!me()) return showLoginPrompt()
  if (!(await canRunAsUser(event))) {
    error.innerHTML = consentNeeded
    return
  }
  const button = $<HTMLButtonElement>('[type="submit"]', formEl)
  button.disabled = true // one press, one post
  let url: string
  try {
    url = (await api<PostSubmitRsp>(Endpoint.Submit, {thread: check.value})).url
  } catch (err) {
    button.disabled = false
    error.innerHTML = failure(err)
    return
  }
  // The post is up even if the player left the form while it went: open it either way.
  form = blankForm()
  navigateTo(url)
  const foot = document.querySelector('.form-foot')
  if (foot) {
    foot.innerHTML =
      '<p class="status-note" tabindex="-1" id="postedNote"><span aria-hidden="true">✓</span> 发出了，正在打开 <span lang="en">Posted. Opening it…</span></p>'
    document.querySelector<HTMLElement>('#postedNote')?.focus()
  }
}

/* ---------- validation: only once the player has typed in a field, or tried to post ---------- */

function isValid(el: HTMLInputElement | HTMLTextAreaElement): boolean {
  return el.validity.valid && !(el.required && !el.value.trim())
}

function markField(
  el: HTMLInputElement | HTMLTextAreaElement,
  show: boolean,
): void {
  el.setAttribute('aria-invalid', String(show))
  const id = el.dataset.error ?? ''
  const ids = (el.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(x => x && x !== id)
  if (show) ids.push(id)
  if (ids.length) el.setAttribute('aria-describedby', ids.join(' '))
  else el.removeAttribute('aria-describedby')
}

/** Marks every field in the form, focuses the first bad one, and says whether all are good. */
function validate(formEl: HTMLFormElement): boolean {
  const checked = [
    ...formEl.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      '[data-error]',
    ),
  ]
  for (const el of checked) markField(el, !isValid(el))
  const bad = checked.find(el => !isValid(el))
  bad?.focus()
  return !bad
}

/* ---------- wiring ---------- */

function back(event: MouseEvent): void {
  if (thread) {
    view = 'game'
    render('h1')
  } else close(event)
}

function close(event: MouseEvent): void {
  try {
    exitExpandedMode(event)
  } catch {
    // Already inline: nothing to close.
  }
}

document.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLButtonElement>('button')
  if (!button || button.disabled) return
  const data = button.dataset
  if (data.action === 'close') close(event)
  else if (data.action === 'back') back(event)
  else if (data.view === 'submit') {
    view = 'submit'
    render('h1')
  } else if (data.permalink)
    navigateTo(`https://www.reddit.com${data.permalink}`)
  else if (data.fill) {
    const input = $<HTMLInputElement>(`#${fills[data.fill]}`)
    input.value = data.value ?? ''
    input.dispatchEvent(new Event('input', {bubbles: true}))
  } else if (data.remove !== undefined) {
    const removed = Number(data.remove)
    form.lines.splice(removed, 1)
    // Keep the same line marked: removing an earlier line moves it up one. If the marked line
    // itself goes, the next one (or the new last one) takes its place.
    if (removed < form.target) form.target--
    form.target = Math.min(form.target, form.lines.length - 1)
    render('#addLine')
  } else if (button.id === 'addLine') {
    // The conversation takes turns.
    const last = form.lines.at(-1)
    form.lines.push({by: last?.by === 'a' ? 'b' : 'a', text: ''})
    render(`#line-${form.lines.length - 1}`)
  } else if (button.id === 'subBtn') void join(event)
  else if (data.retry !== undefined) void load()
})

document.addEventListener('change', event => {
  const el = event.target as HTMLInputElement
  if (el.type !== 'radio') return
  if (el.name === 'kind') {
    form.kind = el.value === 'sentence' ? 'sentence' : 'scene'
    if (form.kind === 'sentence') form.target = 0
    render('input[name="kind"]:checked')
  } else if (el.name === 'target') {
    form.target = Number(el.value)
    markTarget()
    renderPreview()
  } else if (el.name.startsWith('by-')) {
    const line = form.lines[Number(el.name.slice(3))]
    if (line) line.by = el.value === 'b' ? 'b' : 'a'
    updateSpeakerLabels()
    renderPreview()
  }
})

document.addEventListener('input', event => {
  const el = event.target as HTMLInputElement | HTMLTextAreaElement
  if (el.dataset.error) {
    el.dataset.dirty = '1'
    // Clear an error as soon as it's fixed.
    if (el.getAttribute('aria-invalid') === 'true' && isValid(el))
      markField(el, false)
  }
  if (el.id === 'trText') {
    draft.text = el.value
    $('#trCount').textContent = `${el.value.length}`
    botTyping()
    return
  }
  if (el.id === 'trTag') {
    draft.tag = el.value
    return
  }
  if (el.dataset.line !== undefined) {
    const line = form.lines[Number(el.dataset.line)]
    if (line) line.text = el.value
    renderPreview()
    return
  }
  const key = fields[el.id]
  if (!key) return
  form[key] = el.value
  if (key === 'a' || key === 'b') updateSpeakerLabels()
  renderPreview()
})

// Leaving a field the player typed in is when its error may show.
document.addEventListener('focusout', event => {
  const el = event.target as HTMLInputElement | HTMLTextAreaElement
  if (el.dataset?.error && el.dataset.dirty) markField(el, !isValid(el))
})

// Enter never posts: only the button does. In a one-line field it moves to the next field.
document.addEventListener('keydown', event => {
  const el = event.target as HTMLInputElement
  if (event.key !== 'Enter' || el.tagName !== 'INPUT' || !el.form) return
  // While an IME is composing, Enter confirms the characters, so leave it be. Browsers don't
  // submit a form on an Enter the IME takes. Safari reports that Enter as keyCode 229.
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (el.type === 'radio') return
  const inputs = [
    ...el.form.querySelectorAll<HTMLElement>('.text-in, .field-text'),
  ]
  inputs[inputs.indexOf(el) + 1]?.focus()
})

document.addEventListener('submit', event => {
  event.preventDefault()
  const formEl = event.target as HTMLFormElement
  if (formEl.id === 'trForm') void postTranslation(event, formEl)
  else if (formEl.id === 'threadForm') void postThread(event, formEl)
})

void load()
