# 小翻译 Loose Translation

A bilingual Reddit game about lines that need translating. Some are between languages, like the kid at the doctor's passing on to mum what the doctor said. Others are within one language: what a boss means by 我们是一个大家庭, or what 我没生气 means at home.

Each post is one line, or a short scene with one line marked. Players write how they'd translate it, Reddit's upvotes rank the translations, and anyone can reveal what really got said. Then anyone can submit a line of their own, which becomes the next post.

Made for [r/chn](https://www.reddit.com/r/chn/). Every button and label is in Chinese and English, and players write in whichever they like.

## Playing

- **Translate:** open a post, write your version, add a tag if you like (#救自己, #说人话, or your own), and post it. It goes up as your own comment on the post, starting `🗣️ 我的翻译`. Any comment that starts that way counts, even one typed by hand, and the game shows it as it reads now, edits included.
- **Vote:** the top translations are the post's comments, ranked by Reddit score. Tap ▲ next to one to open it on Reddit and vote.
- **Reveal:** what really got said is one tap away, whether or not you've translated.
- **Join:** tap ＋ 加入 at the top of a post, or the join button at the bottom of the game.
- **Submit:** write down where it happened, who was talking (anyone: 妈妈 and the teacher, 老板 and the team, 老公 and 老婆), the line, and optionally what really got said and what happened next. It goes up as your own post. One new thread an hour.

## Posting as you

Translations, new threads and joining the subreddit happen as you, each only when you press its own button. Reddit asks for your permission the first time. Nothing is posted automatically, and nothing in the game waits on you posting.

## For moderators

- Installing the app posts the first thread from a library of 40 seed threads.
- After that, a seed thread goes up at 12:00 UTC on days when no player has posted a thread in the last 24 hours, until the library runs out.
- Moderators can post the next seed thread any time from the subreddit menu with **New Loose Translation seed thread**.
- Translations and threads are ordinary comments and posts under players' names, so Reddit's moderation tools and reports work on them. The game reads translations from the post's comments, so a comment you remove drops off its list for anyone who opens the game half a minute later. A game already open keeps showing it until it's reopened.

## Data and privacy

The app stores, in its storage on Reddit:

- each player's thread, as written, with its author's username, stored just before its post goes up. Seed posts need nothing stored: they point at their place in the library.
- each post's top translations, for half a minute, so busy posts don't read their comments on every view. Translations themselves aren't stored: they're the post's comments.
- short-lived counters that limit how often a player posts: a few translations a minute and one thread an hour
- which players joined the subreddit through the game, so the join button stops asking them. Reddit doesn't tell apps who's subscribed, so members who joined another way still see it, and tapping it changes nothing.
- the seed library's position, and when a player last posted a thread

The game makes no outside requests and has no analytics or tracking.

## Development

Requires Node.js 24 or later.

- `npm install`: install dependencies.
- `npm test`: type check, lint, unit tests, and a build.
- `npm run playtest [r/sub]`: build on every change and install on a test subreddit.
- `npm run publish`: build and submit a new version for review.

The code: `src/shared/thread.ts` defines a thread and checks it, for both the browser and the server. `src/server/` has the endpoints and the seed library. `src/client/` has the post shown in the feed (`inline.ts`), the game it opens (`game.ts`), and the bot (`bot.ts`).

## Credits

The bot is [BoopFace](https://boopface.com) by CX ART Lab, MIT License, bundled from npm, so the game still makes no outside requests.

## Licence

[BSD 3-Clause](https://github.com/aeroxy/loose-translation/blob/main/LICENSE).
