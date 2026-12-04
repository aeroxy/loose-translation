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
  type Translation,
} from '../shared/api.ts'
import type {Thread, ThreadInput} from '../shared/thread.ts'
import {seeds} from './seeds.ts'
import {
  type GamePostData,
  Key,
  maxBodyBytes,
  onReq,
  translationsPerMinute,
} from './server.ts'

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
let postData: GamePostData | undefined
let modPerms: string[]
let failNextPost: boolean
/** The next Reddit post waits for this, then fails, like a call that times out. */
let slowFailingPost: Promise<void> | undefined
/** A key whose writes fail, as if Redis were down. */
let failingKey: string | undefined
/** Runs on each read, before it answers. */
let onGet: ((key: string) => void) | undefined
let subscribed: number
let listings: number
let listed: ListedComment[]
const posts: SubmitOptions[] = []
const comments: {id: string; text: string; runAs?: string}[] = []
const values = new Map<string, string>()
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
  redis.get = async key => {
    onGet?.(key)
    if (key === failingKey) throw Error('redis is down')
    return values.get(key)
  }
  // Like Devvit's own RedisMock: '' when NX finds the key, 'OK' when set.
  redis.set = async (key, value, options) => {
    if (key === failingKey) throw Error('redis is down')
    if (options?.nx && values.has(key)) return ''
    values.set(key, value)
    if (options?.expiration) expiries.set(key, options.expiration.getTime())
    return 'OK'
  }
  redis.del = async (...keys) => {
    for (const key of keys) values.delete(key)
  }
  redis.incrBy = async (key, by) => {
    const value = Number(values.get(key) ?? 0) + by
    values.set(key, `${value}`)
    return value
  }
  redis.expire = async (key, seconds) => {
    expiries.set(key, Date.now() + seconds * 1000)
  }
  // A transaction that queues its writes until exec.
  redis.watch = async () => {
    const queued: (() => void)[] = []
    const tx = {
      multi: async () => {},
      set: async (key: string, value: string) => {
        queued.push(() => values.set(key, value))
        return tx
      },
      del: async (...keys: string[]) => {
        queued.push(() => {
          for (const key of keys) values.delete(key)
        })
        return tx
      },
      // Like Redis, one answer per queued command.
      exec: async () => {
        for (const write of queued) write()
        return queued.map(() => 'OK')
      },
      unwatch: async () => tx,
    }
    return tx as unknown as Awaited<ReturnType<typeof redis.watch>>
  }

  reddit.getCurrentUser = async () =>
    userId
      ? ({
          getModPermissionsForSubreddit: async () => modPerms,
        } as unknown as User)
      : undefined
  reddit.submitCustomPost = async options => {
    if (slowFailingPost !== undefined) {
      const wait = slowFailingPost
      slowFailingPost = undefined
      await wait
      throw Error('reddit timed out')
    }
    if (failNextPost) {
      failNextPost = false
      throw Error('reddit is down')
    }
    posts.push(options)
    return {
      id: `t3_p${posts.length}`,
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
        postData,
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
  expiries.clear()
  posts.length = 0
  comments.length = 0
  listed = []
  listings = 0
  subscribed = 0
  userId = 't2_123'
  username = 'milktea_mei'
  postData = undefined
  modPerms = []
  failNextPost = false
  slowFailingPost = undefined
  failingKey = undefined
  onGet = undefined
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
const seedAuthor = 'loose-translation'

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

/** Makes the current post a player's, with its thread stored as the submit route stores it. */
function playerPost(): void {
  values.set(Key.thread('t-1'), JSON.stringify({...thread, author: 'boss'}))
  postData = {thread: 't-1'}
}

function storedThread(threadId: string): Thread | undefined {
  const json = values.get(Key.thread(threadId))
  return json ? (JSON.parse(json) as Thread) : undefined
}

function listedComment(
  id: Comment['id'],
  score: number,
  body: string,
  extra: Partial<ListedComment> = {},
): ListedComment {
  return {
    id,
    score,
    body,
    permalink: `/r/test/comments/123/_/${id}/`,
    removed: false,
    spam: false,
    authorName: `author_${id}`,
    ...extra,
  }
}

async function errorOf(rsp: Promise<Response>): Promise<[number, string]> {
  const r = await rsp
  return [r.status, ((await r.json()) as ErrorRsp).error]
}

async function threadOf(): Promise<GetThreadRsp> {
  return (await (await get(Endpoint.Thread)).json()) as GetThreadRsp
}

test('a post without a thread has nothing to show', async () => {
  const rsp = await get(Endpoint.Thread)
  assert.equal(rsp.status, 200)
  assert.equal(rsp.headers.get('Content-Type'), 'application/json')
  assert.deepEqual<GetThreadRsp>(await rsp.json(), {
    thread: null,
    translations: [],
    joined: false,
  })
  assert.equal(listings, 0)
})

test('a seed post shows its seed from the library', async () => {
  postData = {seed: 3}
  assert.deepEqual((await threadOf()).thread, {...seeds[3], author: seedAuthor})
})

test('a player post shows the thread stored for it', async () => {
  playerPost()
  assert.deepEqual((await threadOf()).thread, {...thread, author: 'boss'})
})

test("translations are the post's comments as they read now, best first", async () => {
  playerPost()
  listed = [
    listedComment('t1_low', 2, '🗣️ 我的翻译 #说人话：low'),
    listedComment('t1_plain', 99, 'nice one'),
    listedComment('t1_high', 40, '🗣️ 我的翻译：high, edited'),
    listedComment('t1_hand', 10, '我的翻译：typed by hand'),
    listedComment('t1_removed', 50, '🗣️ 我的翻译：x', {removed: true}),
    listedComment('t1_spam', 50, '🗣️ 我的翻译：x', {spam: true}),
    listedComment('t1_gone', 50, '🗣️ 我的翻译：x', {authorName: '[deleted]'}),
  ]
  const translation = (
    id: string,
    score: number,
    text: string,
    tag = '',
  ): Translation => ({
    text,
    tag,
    id,
    by: `author_${id}`,
    score,
    permalink: `/r/test/comments/123/_/${id}/`,
  })
  assert.deepEqual((await threadOf()).translations, [
    translation('t1_high', 40, 'high, edited'),
    translation('t1_hand', 10, 'typed by hand'),
    translation('t1_low', 2, 'low', '说人话'),
  ])

  // The list is cached for a short while, so views don't list comments every time.
  await get(Endpoint.Thread)
  assert.equal(listings, 1)
  assert.ok((expiries.get(Key.top(postId)) ?? 0) <= Date.now() + 30_000)
})

test('a translation posts as the player, and nothing else is stored', async () => {
  playerPost()
  values.set(Key.top(postId), '[]')
  const before = new Set(values.keys())
  const rsp = await post(Endpoint.Translate, {
    text: ' 周末加班，\n没有加班费。 ',
    tag: '#说人话',
  })
  assert.equal(rsp.status, 200)
  assert.deepEqual<PostTranslateRsp>(await rsp.json(), {
    translation: {
      text: '周末加班， 没有加班费。',
      tag: '说人话',
      id: 't1_c1',
      by: 'milktea_mei',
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
  // The cached list is dropped so the next view includes it. Only the rate counter is new.
  assert.equal(values.has(Key.top(postId)), false)
  const added = [...values.keys()].filter(key => !before.has(key))
  assert.ok(
    added.every(key => key.startsWith('rate:tr:')),
    `${added}`,
  )
})

test('translations need a player, a thread and text', async () => {
  playerPost()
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
  postData = undefined
  assert.deepEqual(await errorOf(post(Endpoint.Translate, {text: 'x'})), [
    404,
    'this post has no thread',
  ])
  assert.equal(comments.length, 0)
})

test('a player can post a few translations a minute', async () => {
  playerPost()
  // A counter from an earlier minute that lost its expiry blocks nothing.
  const minute = Math.floor(Date.now() / 60_000)
  values.set(Key.rateTranslate('t2_123', minute - 1), '99')
  for (let i = 0; i < translationsPerMinute; i++)
    assert.equal((await post(Endpoint.Translate, {text: `${i}`})).status, 200)
  assert.deepEqual(await errorOf(post(Endpoint.Translate, {text: 'more'})), [
    429,
    'too many translations, wait a minute',
  ])
  assert.equal(comments.length, translationsPerMinute)
  const counters = [...expiries.keys()].filter(key =>
    key.startsWith('rate:tr:t2_123:'),
  )
  assert.equal(counters.length, 1)
})

test('a new thread is stored before its post, which points at it', async () => {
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
  const {thread: threadId} = options.postData as {thread: string}
  assert.deepEqual(storedThread(threadId), {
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

test("a refused post doesn't use up the player's hour, or count as today's post", async () => {
  failNextPost = true
  assert.equal((await post(Endpoint.Submit, {thread})).status, 500)
  assert.equal(values.has(Key.lastPlayerPost), false)
  assert.equal((await post(Endpoint.Submit, {thread})).status, 200)
})

test("a post Reddit made isn't failed by noting it for the daily seed", async () => {
  failingKey = Key.lastPlayerPost
  assert.equal((await post(Endpoint.Submit, {thread})).status, 200)
  assert.equal(posts.length, 1)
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

test('joining subscribes the player, and the game stops asking', async () => {
  playerPost()
  assert.equal((await threadOf()).joined, false)
  assert.equal((await post(Endpoint.Subscribe)).status, 200)
  assert.equal(subscribed, 1)
  assert.equal((await threadOf()).joined, true)
  username = undefined
  userId = undefined
  // Logged out, there's nobody to have joined.
  assert.equal((await threadOf()).joined, false)
  assert.deepEqual(await errorOf(post(Endpoint.Subscribe)), [
    401,
    'log in to join',
  ])
  assert.equal(subscribed, 1)
})

test("a failed read of the joined note doesn't fail the page", async () => {
  failingKey = Key.joined('t2_123')
  const rsp = await get(Endpoint.Thread)
  assert.equal(rsp.status, 200)
  assert.deepEqual<GetThreadRsp>(await rsp.json(), {
    thread: null,
    translations: [],
    joined: false,
  })
})

test("a join Reddit made isn't failed by noting it", async () => {
  failingKey = Key.joined('t2_123')
  assert.equal((await post(Endpoint.Subscribe)).status, 200)
  assert.equal(subscribed, 1)
})

test('the daily seed posts the next seed as the app, pointing at it', async () => {
  assert.equal((await post(Endpoint.OnSchedulerSeed)).status, 200)
  assert.equal((await post(Endpoint.OnSchedulerSeed)).status, 200)
  assert.deepEqual(
    posts.map(p => [p.runAs, p.postData]),
    [
      [undefined, {seed: 0}],
      [undefined, {seed: 1}],
    ],
  )
  assert.equal(
    posts[1]?.title,
    '你会怎么翻？公司：我们是一个大家庭，大家要有主人翁意识。',
  )
  assert.equal(values.get(Key.seedNext), '2')
  assert.equal(values.has(Key.seedLock), false)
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
  assert.equal(values.get(Key.seedNext), '0')
  assert.equal(values.has(Key.seedLock), false)
  await post(Endpoint.OnSchedulerSeed)
  assert.deepEqual(posts[0]?.postData, {seed: 0})
})

test('only one seed goes up at a time', async () => {
  values.set(Key.seedLock, '1')
  await post(Endpoint.OnSchedulerSeed)
  modPerms = ['all']
  const rsp = (await (await post(Endpoint.OnMenuNewSeed)).json()) as UiResponse
  assert.equal(
    rsp.showToast,
    'A seed thread is already going up. Try again in a minute.',
  )
  assert.equal(posts.length, 0)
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
  assert.deepEqual(posts[0]?.postData, {seed: 0})
  assert.ok(expiries.has(Key.installPost))
})

test('a failed install post can be retried', async () => {
  failNextPost = true
  assert.equal((await post(Endpoint.OnAppInstall)).status, 500)
  assert.equal((await post(Endpoint.OnAppInstall)).status, 200)
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0]?.postData, {seed: 0})
})

test('unknown routes are not found', async () => {
  assert.deepEqual(await errorOf(get('/api/nope')), [404, 'not found'])
})

test('a seed post that outlives its lock leaves later calls alone', async () => {
  let respond = () => {}
  slowFailingPost = new Promise<void>(resolve => {
    respond = resolve
  })
  // The first call takes seed 0, then waits on Reddit past its lock.
  const first = post(Endpoint.OnSchedulerSeed)
  for (let i = 0; i < 200 && values.get(Key.seedNext) !== '1'; i++)
    await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(values.get(Key.seedNext), '1')
  values.delete(Key.seedLock)

  // Meanwhile the next call posts seed 1, and yet another holds the lock when the first fails.
  assert.equal((await post(Endpoint.OnSchedulerSeed)).status, 200)
  values.set(Key.seedLock, 'another call')
  respond()
  assert.equal((await first).status, 500)

  // The first call neither gave seed 0 back over seed 1 nor freed the other call's lock.
  assert.equal(values.get(Key.seedNext), '2')
  assert.equal(values.get(Key.seedLock), 'another call')
  assert.deepEqual(
    posts.map(p => p.postData),
    [{seed: 1}],
  )
})

test('a seed call whose lock runs out before it takes the seed posts nothing', async () => {
  // Just as this call reads the index, its lock runs out and another call takes it.
  onGet = key => {
    if (key !== Key.seedNext) return
    values.set(Key.seedLock, 'another call')
    onGet = undefined
  }
  assert.equal((await post(Endpoint.OnSchedulerSeed)).status, 200)
  assert.equal(posts.length, 0)
  assert.equal(values.has(Key.seedNext), false)
  assert.equal(values.get(Key.seedLock), 'another call')
})
