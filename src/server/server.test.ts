import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import type {AddressInfo, Server} from 'node:net'
import {after, before, beforeEach, test} from 'node:test'
import {
  type Comment,
  type Context,
  type Listing,
  type Post,
  reddit,
  redis,
  runWithContext,
  type User,
} from '@devvit/web/server'
import type {UiResponse} from '@devvit/web/shared'
import {
  Endpoint,
  type ErrorRsp,
  type GetThreadRsp,
  type PostSubmitRsp,
  type PostTranslateRsp,
} from '../shared/api.ts'
import type {Thread, ThreadInput} from '../shared/thread.ts'
import {seeds} from './seeds.ts'
import {Key, maxBodyBytes, onReq, translationsPerMinute} from './server.ts'

type SubmitOptions = Parameters<typeof reddit.submitCustomPost>[0]
type ListedComment = Pick<
  Comment,
  'id' | 'score' | 'permalink' | 'removed' | 'spam' | 'body' | 'authorName'
>

const postId = 't3_123'
let server: Server
let serverURL: string
let userId: string | undefined
let username: string | undefined
let modPerms: string[]
let failNextPost: boolean
let subscribed: number
let listings: number
let listed: ListedComment[]
const posts: SubmitOptions[] = []
const comments: {id: string; text: string; runAs?: string}[] = []
const values = new Map<string, string>()
const hashes = new Map<string, Map<string, string>>()
const expiries = new Map<string, number>()
const originals = {...redis}
const originalReddit = {
  getCurrentUser: reddit.getCurrentUser.bind(reddit),
  submitCustomPost: reddit.submitCustomPost.bind(reddit),
  submitComment: reddit.submitComment.bind(reddit),
  getComments: reddit.getComments.bind(reddit),
  subscribeToCurrentSubreddit: reddit.subscribeToCurrentSubreddit.bind(reddit),
}

before(async () => {
  redis.get = async key => values.get(key)
  // Like Devvit's own RedisMock: '' when NX finds the key, 'OK' when set.
  redis.set = async (key, value, options) => {
    if (options?.nx && values.has(key)) return ''
    values.set(key, value)
    if (options?.expiration) expiries.set(key, options.expiration.getTime())
    return 'OK'
  }
  redis.del = async (...keys) => {
    for (const key of keys) {
      values.delete(key)
      hashes.delete(key)
    }
  }
  redis.incrBy = async (key, by) => {
    const value = Number(values.get(key) ?? 0) + by
    values.set(key, `${value}`)
    return value
  }
  redis.expire = async (key, seconds) => {
    expiries.set(key, Date.now() + seconds * 1000)
  }
  redis.hSet = async (key, fieldValues) => {
    const hash = hashes.get(key) ?? new Map<string, string>()
    for (const [field, value] of Object.entries(fieldValues))
      hash.set(field, value)
    hashes.set(key, hash)
    return Object.keys(fieldValues).length
  }
  redis.hGetAll = async key => Object.fromEntries(hashes.get(key) ?? [])

  reddit.getCurrentUser = async () =>
    userId
      ? ({
          getModPermissionsForSubreddit: async () => modPerms,
        } as unknown as User)
      : undefined
  reddit.submitCustomPost = async options => {
    if (failNextPost) {
      failNextPost = false
      throw Error('reddit is down')
    }
    posts.push(options)
    const id = `t3_p${posts.length}`
    return {
      id,
      url: `https://www.reddit.com/r/test/comments/p${posts.length}/`,
    } as unknown as Post
  }
  reddit.submitComment = async options => {
    const id = `t1_c${comments.length + 1}`
    comments.push({
      id: options.id,
      text: 'text' in options ? options.text : '',
      runAs: options.runAs,
    })
    return {
      id,
      score: 1,
      permalink: `/r/test/comments/123/_/${id}/`,
    } as unknown as Comment
  }
  reddit.getComments = () => {
    listings++
    return {all: async () => listed} as unknown as Listing<Comment>
  }
  reddit.subscribeToCurrentSubreddit = async () => {
    subscribed++
  }

  server = createServer(async (req, rsp) => {
    await runWithContext(
      {
        appName: 'loose-translation',
        appSlug: 'loose-translation',
        postId,
        subredditName: 'test',
        userId,
        username,
      } as unknown as Context,
      () => onReq(req, rsp),
    )
  })
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const info = server.address() as AddressInfo
  serverURL = `http://127.0.0.1:${info.port}`
})

after(async () => {
  Object.assign(redis, originals)
  Object.assign(reddit, originalReddit)
  if (!server.listening) return
  await new Promise<void>((resolve, reject) => {
    server.close(err => (err ? reject(err) : resolve()))
  })
})

beforeEach(() => {
  values.clear()
  hashes.clear()
  expiries.clear()
  posts.length = 0
  comments.length = 0
  listed = []
  listings = 0
  subscribed = 0
  userId = 't2_123'
  username = 'milktea_mei'
  modPerms = []
  failNextPost = false
})

const thread: ThreadInput = {
  kind: 'sentence',
  where: '公司 At work',
  a: '老板 Boss',
  b: '我们组 The team',
  lines: [{by: 'a', text: '我们是一个大家庭。'}],
  target: 0,
  actual: '下周开始周六上班。',
  note: '',
}

function get(path: string): Promise<Response> {
  return fetch(`${serverURL}${path}`)
}

function post(path: string, body: unknown = {}): Promise<Response> {
  return fetch(`${serverURL}${path}`, {
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: {'Content-Type': 'application/json'},
    method: 'POST',
  })
}

function saveThread(): void {
  values.set(Key.thread(postId), JSON.stringify({...thread, author: 'boss'}))
}

function storedThread(id: string): Thread | undefined {
  const json = values.get(Key.thread(id))
  return json ? (JSON.parse(json) as Thread) : undefined
}

function listedComment(
  id: Comment['id'],
  score: number,
  extra: Partial<ListedComment> = {},
): ListedComment {
  return {
    id,
    score,
    permalink: `/r/test/comments/123/_/${id}/`,
    removed: false,
    spam: false,
    body: 'body',
    authorName: 'someone',
    ...extra,
  }
}

async function errorOf(rsp: Promise<Response>): Promise<[number, string]> {
  const r = await rsp
  return [r.status, ((await r.json()) as ErrorRsp).error]
}

test('a post without a thread has nothing to show', async () => {
  const rsp = await get(Endpoint.Thread)
  assert.equal(rsp.status, 200)
  assert.equal(rsp.headers.get('Content-Type'), 'application/json')
  assert.deepEqual<GetThreadRsp>(await rsp.json(), {
    thread: null,
    translations: [],
  })
  assert.equal(listings, 0)
})

test("the thread lists the game's standing comments, best first", async () => {
  saveThread()
  const stored = (by: string, text: string) =>
    JSON.stringify({by, tag: '说人话', text})
  hashes.set(
    Key.translations(postId),
    new Map([
      ['t1_low', stored('a', 'low')],
      ['t1_high', stored('b', 'high')],
      ['t1_removed', stored('c', 'removed')],
      ['t1_spam', stored('d', 'spam')],
      ['t1_deleted', stored('e', 'deleted')],
      ['t1_gone', stored('f', 'gone')],
    ]),
  )
  listed = [
    listedComment('t1_low', 2),
    listedComment('t1_other', 99), // a plain comment, not a translation
    listedComment('t1_high', 40),
    listedComment('t1_removed', 50, {removed: true}),
    listedComment('t1_spam', 50, {spam: true}),
    listedComment('t1_deleted', 50, {body: '[deleted]'}),
    listedComment('t1_gone', 50, {authorName: '[deleted]'}),
  ]
  const rsp = (await (await get(Endpoint.Thread)).json()) as GetThreadRsp
  assert.equal(rsp.thread?.where, '公司 At work')
  assert.deepEqual(rsp.translations, [
    {
      id: 't1_high',
      by: 'b',
      tag: '说人话',
      text: 'high',
      score: 40,
      permalink: '/r/test/comments/123/_/t1_high/',
    },
    {
      id: 't1_low',
      by: 'a',
      tag: '说人话',
      text: 'low',
      score: 2,
      permalink: '/r/test/comments/123/_/t1_low/',
    },
  ])

  // The list is cached for a short while, so views don't list comments every time.
  await get(Endpoint.Thread)
  assert.equal(listings, 1)
  assert.ok((expiries.get(Key.top(postId)) ?? 0) <= Date.now() + 30_000)
})

test('a translation posts as the player and joins the list', async () => {
  saveThread()
  values.set(Key.top(postId), '[]')
  const rsp = await post(Endpoint.Translate, {
    text: ' 周末加班，\n没有加班费。 ',
    tag: '#说人话',
  })
  assert.equal(rsp.status, 200)
  assert.deepEqual<PostTranslateRsp>(await rsp.json(), {
    translation: {
      id: 't1_c1',
      by: 'milktea_mei',
      tag: '说人话',
      text: '周末加班， 没有加班费。',
      score: 1,
      permalink: '/r/test/comments/123/_/t1_c1/',
    },
  })
  assert.deepEqual(comments, [
    {
      id: postId,
      text: '🗣️ 我的翻译 #说人话：周末加班， 没有加班费。',
      runAs: 'USER',
    },
  ])
  assert.deepEqual(
    Object.fromEntries(hashes.get(Key.translations(postId)) ?? []),
    {
      t1_c1: JSON.stringify({
        by: 'milktea_mei',
        tag: '说人话',
        text: '周末加班， 没有加班费。',
      }),
    },
  )
  // The cached list is dropped so the next view includes it.
  assert.equal(values.has(Key.top(postId)), false)
})

test('translations need a player, a thread and text', async () => {
  saveThread()
  assert.deepEqual(await errorOf(post(Endpoint.Translate, {text: ' '})), [
    400,
    'the translation is empty',
  ])
  assert.deepEqual(await errorOf(post(Endpoint.Translate, 'not json')), [
    400,
    'not a translation',
  ])
  assert.deepEqual(
    await errorOf(post(Endpoint.Translate, 'x'.repeat(maxBodyBytes + 1))),
    [413, 'request too large'],
  )
  userId = undefined
  username = undefined
  assert.deepEqual(await errorOf(post(Endpoint.Translate, {text: 'x'})), [
    401,
    'log in to translate',
  ])
  userId = 't2_123'
  username = 'milktea_mei'
  values.clear()
  assert.deepEqual(await errorOf(post(Endpoint.Translate, {text: 'x'})), [
    404,
    'this post has no thread',
  ])
  assert.equal(comments.length, 0)
})

test('a player can post a few translations a minute', async () => {
  saveThread()
  for (let i = 0; i < translationsPerMinute; i++)
    assert.equal((await post(Endpoint.Translate, {text: `${i}`})).status, 200)
  assert.deepEqual(await errorOf(post(Endpoint.Translate, {text: 'more'})), [
    429,
    'too many translations, wait a minute',
  ])
  assert.equal(comments.length, translationsPerMinute)
  assert.ok(expiries.has(Key.rateTranslate('t2_123')))
})

test('a new thread posts as the player, once an hour', async () => {
  const rsp = await post(Endpoint.Submit, {thread: {...thread, a: '  '}})
  assert.equal(rsp.status, 200)
  assert.deepEqual<PostSubmitRsp>(await rsp.json(), {
    url: 'https://www.reddit.com/r/test/comments/p1/',
  })
  const [options] = posts
  assert.ok(options)
  assert.equal(options.title, '你会怎么翻？公司：我们是一个大家庭。')
  assert.equal(options.runAs, 'USER')
  assert.match(
    (options.userGeneratedContent as {text: string}).text,
    /我们是一个大家庭。/,
  )
  assert.match(
    (options.textFallback as {text: string}).text,
    /\*\*在哪 Where:\*\* 公司 At work/,
  )
  assert.deepEqual(storedThread('t3_p1'), {
    ...thread,
    a: '甲 Person A',
    author: 'milktea_mei',
  })
  assert.ok(Number(values.get(Key.lastPlayerPost)) > Date.now() - 1000)

  assert.deepEqual(await errorOf(post(Endpoint.Submit, {thread})), [
    429,
    'one new thread an hour',
  ])
  assert.equal(posts.length, 1)
})

test("a refused post doesn't use up the player's hour", async () => {
  failNextPost = true
  assert.equal((await post(Endpoint.Submit, {thread})).status, 500)
  assert.equal((await post(Endpoint.Submit, {thread})).status, 200)
})

test('new threads need a player and a good thread', async () => {
  assert.deepEqual(
    await errorOf(post(Endpoint.Submit, {thread: {...thread, where: ''}})),
    [400, 'where is empty'],
  )
  assert.deepEqual(await errorOf(post(Endpoint.Submit, {})), [
    400,
    'not a thread',
  ])
  userId = undefined
  username = undefined
  assert.deepEqual(await errorOf(post(Endpoint.Submit, {thread})), [
    401,
    'log in to post',
  ])
  assert.equal(posts.length, 0)
})

test('joining subscribes the player', async () => {
  assert.equal((await post(Endpoint.Subscribe)).status, 200)
  assert.equal(subscribed, 1)
  userId = undefined
  assert.deepEqual(await errorOf(post(Endpoint.Subscribe)), [
    401,
    'log in to join',
  ])
  assert.equal(subscribed, 1)
})

test('the daily seed posts the next thread in the library as the app', async () => {
  assert.equal((await post(Endpoint.OnSchedulerSeed)).status, 200)
  assert.equal((await post(Endpoint.OnSchedulerSeed)).status, 200)
  assert.equal(posts.length, 2)
  assert.equal(posts[0]?.runAs, undefined)
  assert.deepEqual(storedThread('t3_p1'), {
    ...seeds[0],
    author: 'loose-translation',
  })
  assert.deepEqual(storedThread('t3_p2'), {
    ...seeds[1],
    author: 'loose-translation',
  })
})

test("the daily seed skips a day a player posted, and stops when they're used up", async () => {
  values.set(Key.lastPlayerPost, `${Date.now() - 60_000}`)
  await post(Endpoint.OnSchedulerSeed)
  assert.equal(posts.length, 0)

  values.set(Key.lastPlayerPost, `${Date.now() - 25 * 60 * 60_000}`)
  values.set(Key.seedNext, `${seeds.length}`)
  assert.equal((await post(Endpoint.OnSchedulerSeed)).status, 200)
  assert.equal(posts.length, 0)
})

test("a seed Reddit refuses isn't skipped", async () => {
  failNextPost = true
  assert.equal((await post(Endpoint.OnSchedulerSeed)).status, 500)
  await post(Endpoint.OnSchedulerSeed)
  assert.deepEqual(storedThread('t3_p1'), {
    ...seeds[0],
    author: 'loose-translation',
  })
})

test('moderators can post a seed thread from the menu', async () => {
  let rsp = (await (await post(Endpoint.OnMenuNewSeed)).json()) as UiResponse
  assert.equal(rsp.showToast, 'Only moderators can post seed threads.')
  assert.equal(posts.length, 0)

  modPerms = ['all']
  rsp = (await (await post(Endpoint.OnMenuNewSeed)).json()) as UiResponse
  assert.deepEqual(rsp, {
    showToast: {text: 'Seed thread posted.', appearance: 'success'},
    navigateTo: 'https://www.reddit.com/r/test/comments/p1/',
  })

  values.set(Key.seedNext, `${seeds.length}`)
  rsp = (await (await post(Endpoint.OnMenuNewSeed)).json()) as UiResponse
  assert.equal(rsp.showToast, 'All the seed threads are posted.')
  assert.equal(posts.length, 1)
})

test('installing posts the first seed once', async () => {
  await post(Endpoint.OnAppInstall)
  await post(Endpoint.OnAppInstall) // a redelivered trigger
  assert.equal(posts.length, 1)
  assert.ok(expiries.has(Key.installPost))
})

test('a failed install post can be retried', async () => {
  failNextPost = true
  assert.equal((await post(Endpoint.OnAppInstall)).status, 500)
  assert.equal((await post(Endpoint.OnAppInstall)).status, 200)
  assert.equal(posts.length, 1)
  assert.deepEqual(storedThread('t3_p1'), {
    ...seeds[0],
    author: 'loose-translation',
  })
})

test('unknown routes are not found', async () => {
  assert.deepEqual(await errorOf(get('/api/nope')), [404, 'not found'])
})
