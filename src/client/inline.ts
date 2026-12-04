// The post in the feed: the line to translate, the bot asking for your take, and buttons that
// open the game.
import {requestExpandedMode} from '@devvit/web/client'
import {Endpoint, type GetThreadRsp} from '../shared/api.ts'
import {greetWhenSeen, loadBot, withBot} from './bot.ts'
import {joinSubreddit, subredditName} from './join.ts'
import {$, api, bi, failure, inlineCard, joinPill} from './ui.ts'

async function show(): Promise<void> {
  const app = $('#app')
  try {
    const {thread, translations, joined} = await api<GetThreadRsp>(
      Endpoint.Thread,
    )
    app.innerHTML = thread
      ? inlineCard(thread, translations.length, {
          joined,
          subreddit: subredditName(),
        })
      : `<div class="page-note">
          <p>这帖还没有要翻的句子 <span lang="en">Nothing to translate here yet.</span></p>
          <button type="button" class="btn primary" data-open="submit">${bi('投稿', 'Submit a line')}</button>
        </div>`
  } catch {
    app.innerHTML = `<div class="page-note">
        <p>没加载出来 <span lang="en">This didn't load.</span></p>
        <button type="button" class="btn" data-retry>${bi('再试一次', 'Try again')}</button>
      </div>`
    return
  }
  loadBot()
  greetWhenSeen('inlineBot')
  document
    .querySelector('[data-open="game"]')
    ?.addEventListener('pointerenter', () =>
      withBot('inlineBot', bot => bot.play('bounce')),
    )
}

async function join(
  event: MouseEvent,
  button: HTMLButtonElement,
): Promise<void> {
  button.disabled = true
  try {
    const result = await joinSubreddit(event)
    if (result === 'joined') {
      button.outerHTML = joinPill({joined: true, subreddit: subredditName()})
      // Focus the note, so a screen reader says the join worked.
      $('#joinedPill').focus({preventScroll: true})
      withBot('inlineBot', bot => bot.play('love'))
      return
    }
  } catch (err) {
    // No room for a message on the post: the button says to retry, its title says why.
    button.innerHTML = '＋ 再试 <span lang="en">Retry</span>'
    button.title = failure(err).replace(/<[^>]+>/g, '')
    withBot('inlineBot', bot => bot.play('failure'))
  }
  button.disabled = false
}

document.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLButtonElement>('button')
  if (!button || button.disabled) return
  const entry = button.dataset.open
  if (entry) requestExpandedMode(event, entry)
  else if (button.dataset.join !== undefined) void join(event, button)
  else if (button.dataset.retry !== undefined) void show()
})

void show()
