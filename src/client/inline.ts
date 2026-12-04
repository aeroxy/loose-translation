// The post in the feed: the line to translate, and buttons that open the game.
import {requestExpandedMode} from '@devvit/web/client'
import {Endpoint, type GetThreadRsp} from '../shared/api.ts'
import {$, api, bi, inlineCard} from './ui.ts'

async function show(): Promise<void> {
  const app = $('#app')
  try {
    const {thread, translations} = await api<GetThreadRsp>(Endpoint.Thread)
    app.innerHTML = thread
      ? inlineCard(thread, translations.length)
      : `<div class="page-note">
          <p>这帖还没有要翻的句子 <span lang="en">Nothing to translate here yet.</span></p>
          <button type="button" class="btn primary" data-open="submit">${bi('投稿', 'Submit a line')}</button>
        </div>`
  } catch {
    app.innerHTML = `<div class="page-note">
        <p>没加载出来 <span lang="en">This didn't load.</span></p>
        <button type="button" class="btn" data-retry>${bi('再试一次', 'Try again')}</button>
      </div>`
  }
}

document.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLButtonElement>('button')
  if (!button || button.disabled) return
  const entry = button.dataset.open
  if (entry) requestExpandedMode(event, entry)
  else if (button.dataset.retry !== undefined) void show()
})

void show()
