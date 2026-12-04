import {randomUUID} from 'node:crypto'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {
  context,
  type Post,
  reddit,
  redis,
  type TxClientLike,
} from '@devvit/web/server'
import type {
  PartialJsonValue,
  TriggerResponse,
  UiResponse,
} from '@devvit/web/shared'
import {
  Endpoint,
  type ErrorRsp,
  type GetThreadRsp,
  type PostSubmitReq,
  type PostSubmitRsp,
  type PostSubscribeRsp,
  type PostTranslateRsp,
  type Translation,
} from '../shared/api.ts'
import {
  checkThread,
  checkTranslation,
  commentText,
  fallbackText,
  playerText,
  readComment,
  type Thread,
  titleOf,
} from '../shared/thread.ts'
import {seeds} from './seeds.ts'

/** Largest request accepted, in bytes. The biggest thread is about 1,300 characters. */
export const maxBodyBytes: number = 16 * 1024
/** Translations a player may post in a minute. */
export const translationsPerMinute: number = 5
/** Most translations listed under a thread. */
export const maxListed: number = 50
/** Seconds the top translations stay cached, so busy threads don't list comments on every view. */
const topCacheSeconds = 30
const minuteMs = 60_000
const hourMs = 60 * minuteMs
const dayMs = 24 * hourMs

/** Redis keys. */
export const Key = {
  /** A player's thread, as JSON, under the ID its post's `postData` holds. */
  thread: (threadId: string) => `thread:${threadId}`,
  /** A post's top translations, cached as JSON. */
  top: (postId: string) => `top:${postId}`,
  /** Index of the next seed thread to post. */
  seedNext: 'seed:next',
  /** Held while a seed thread goes up, so two callers never post the same one. */
  seedLock: 'seed:lock',
  /** When a player last posted a thread, in ms since the epoch. */
  lastPlayerPost: 'last-player-post',
  installPost: 'install-post',
  /** A player's translations in one minute, numbered from the epoch. */
  rateTranslate: (userId: string, minute: number) =>
    `rate:tr:${userId}:${minute}`,
  rateSubmit: (userId: string) => `rate:post:${userId}`,
  /** Set once a player joins the subreddit through the game, so it stops asking. */
  joined: (userId: string) => `joined:${userId}`,
} as const

/**
 * What a game post carries in its `postData`: the index of the seed it shows, or the ID its
 * player's thread is stored under. The thread is stored before the post exists, so a post never
 * stands without one.
 */
export type GamePostData = {seed: number} | {thread: string}

type AnyRsp =
  | GetThreadRsp
  | PostTranslateRsp
  | PostSubmitRsp
  | PostSubscribeRsp
  | UiResponse
  | TriggerResponse
  | ErrorRsp

export async function onReq(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    await route(reqMsg, rspMsg)
  } catch (err) {
    console.error(`server error; ${err instanceof Error ? err.stack : err}`)
    writeJson<ErrorRsp>(500, {error: 'server error', status: 500}, rspMsg)
  }
}

async function route(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  let rsp: AnyRsp
  switch (`${reqMsg.method} ${reqMsg.url}`) {
    case `GET ${Endpoint.Thread}`:
      rsp = await routeGetThread()
      break
    case `POST ${Endpoint.Translate}`:
      rsp = await routeTranslate(reqMsg)
      break
    case `POST ${Endpoint.Submit}`:
      rsp = await routeSubmit(reqMsg)
      break
    case `POST ${Endpoint.Subscribe}`:
      rsp = await routeSubscribe()
      break
    case `POST ${Endpoint.OnMenuNewSeed}`:
      rsp = await routeMenuNewSeed()
      break
    case `POST ${Endpoint.OnSchedulerSeed}`:
      rsp = await routeSchedulerSeed()
      break
    case `POST ${Endpoint.OnAppInstall}`:
      rsp = await routeAppInstall()
      break
    default:
      rsp = {error: 'not found', status: 404}
      break
  }

  writeJson<PartialJsonValue>('status' in rsp ? rsp.status : 200, rsp, rspMsg)
}

async function routeGetThread(): Promise<GetThreadRsp | ErrorRsp> {
  const {postId, userId} = context
  if (!postId) return {error: 'no post', status: 400}
  const thread = await currentThread()
  return {
    thread,
    translations: thread ? await topTranslations(postId) : [],
    joined: userId ? await hasJoined(userId) : false,
  }
}

async function routeTranslate(
  reqMsg: IncomingMessage,
): Promise<PostTranslateRsp | ErrorRsp> {
  const {postId, userId, username} = context
  if (!userId || !username) return {error: 'log in to translate', status: 401}
  if (!postId || !(await currentThread()))
    return {error: 'this post has no thread', status: 404}
  const body = await readBody(reqMsg, maxBodyBytes)
  if (body === undefined) return {error: 'request too large', status: 413}
  const check = checkTranslation(parseJson(body))
  if (!check.ok) return {error: check.error, status: 400}
  if (!(await allowTranslation(userId)))
    return {error: 'too many translations, wait a minute', status: 429}

  // Drop the cached list first: once Reddit has the comment, nothing here can fail. The game
  // reads translations back from the comments, so there's nothing else to store.
  await redis.del(Key.top(postId))
  const comment = await reddit.submitComment({
    id: postId,
    text: commentText(check.value),
    runAs: 'USER',
  })
  return {
    translation: {
      ...check.value,
      id: comment.id,
      by: username,
      score: comment.score,
      permalink: comment.permalink,
    },
  }
}

async function routeSubmit(
  reqMsg: IncomingMessage,
): Promise<PostSubmitRsp | ErrorRsp> {
  const {userId, username} = context
  if (!userId || !username) return {error: 'log in to post', status: 401}
  const body = await readBody(reqMsg, maxBodyBytes)
  if (body === undefined) return {error: 'request too large', status: 413}
  const req = parseJson(body) as Partial<PostSubmitReq> | undefined
  const check = checkThread(req?.thread)
  if (!check.ok) return {error: check.error, status: 400}
  const thread = check.value

  // One thread an hour per player. The lock is released if Reddit refuses the post.
  const rateKey = Key.rateSubmit(userId)
  const locked = await redis.set(rateKey, '1', {
    nx: true,
    expiration: new Date(Date.now() + hourMs),
  })
  if (!locked) return {error: 'one new thread an hour', status: 429}
  // The thread is stored before Reddit makes the post, so the post never stands without it.
  const postData: GamePostData = {thread: randomUUID()}
  let post: Post
  try {
    await redis.set(
      Key.thread(postData.thread),
      JSON.stringify({...thread, author: username} satisfies Thread),
    )
    post = await reddit.submitCustomPost({
      title: titleOf(thread),
      runAs: 'USER',
      userGeneratedContent: {text: playerText(thread)},
      textFallback: {text: fallbackText(thread)},
      postData,
    })
  } catch (err) {
    await redis.del(rateKey)
    throw err
  }
  // Only a hint for the daily seed, so failing to note it mustn't fail a post Reddit already made.
  await redis
    .set(Key.lastPlayerPost, `${Date.now()}`)
    .catch(err => console.error(`last player post not noted; ${err}`))
  return {url: post.url}
}

async function routeSubscribe(): Promise<PostSubscribeRsp | ErrorRsp> {
  const {userId} = context
  if (!userId) return {error: 'log in to join', status: 401}
  await reddit.subscribeToCurrentSubreddit()
  // Only so the join button stops asking: failing to note it mustn't fail a join that worked.
  await redis
    .set(Key.joined(userId), '1')
    .catch(err => console.error(`join not noted; ${err}`))
  return {subscribed: true}
}

async function routeMenuNewSeed(): Promise<UiResponse> {
  // The menu item only shows to moderators, but don't rely on that here.
  const user = await reddit.getCurrentUser()
  const perms = await user?.getModPermissionsForSubreddit(context.subredditName)
  if (!perms?.length)
    return {showToast: 'Only moderators can post seed threads.'}
  const post = await postNextSeed()
  if (post === 'busy')
    return {
      showToast: 'A seed thread is already going up. Try again in a minute.',
    }
  if (post === 'used up') return {showToast: 'All the seed threads are posted.'}
  return {
    showToast: {text: 'Seed thread posted.', appearance: 'success'},
    navigateTo: post.url,
  }
}

/** The daily seed. It only fills quiet days: a player's thread in the last day skips it. */
async function routeSchedulerSeed(): Promise<TriggerResponse> {
  const last = Number(await redis.get(Key.lastPlayerPost))
  if (Date.now() - last < dayMs) return {}
  await postNextSeed()
  return {}
}

async function routeAppInstall(): Promise<TriggerResponse> {
  // One SET NX with an expiry, so the lock can't outlive it: a redelivered install trigger finds
  // the lock and posts nothing, and a later reinstall posts again. Redis answers '' when NX skips.
  const locked = await redis.set(Key.installPost, '1', {
    nx: true,
    expiration: new Date(Date.now() + 10 * minuteMs),
  })
  if (!locked) return {}
  try {
    await postNextSeed()
  } catch (err) {
    await redis.del(Key.installPost)
    throw err
  }
  return {}
}

/**
 * Posts the next seed thread as the app. One lock covers every caller (the install trigger, the
 * daily task and the menu), so a seed is never posted twice. A caller that finds the lock held
 * gets 'busy'.
 */
async function postNextSeed(): Promise<Post | 'busy' | 'used up'> {
  // The lock holds a token only this call knows, so it never frees or undoes another call's work.
  const token = randomUUID()
  const locked = await redis.set(Key.seedLock, token, {
    nx: true,
    expiration: new Date(Date.now() + minuteMs),
  })
  if (!locked) return 'busy'
  try {
    const index = Number((await redis.get(Key.seedNext)) ?? 0)
    const seed = seeds[index]
    if (!seed) return 'used up'
    // Take the seed first, and only while this call still holds the lock: if the lock ran out
    // since the read above, another call may be taking the same seed, so post nothing.
    const taken = await whileHoldingSeedLock(token, tx =>
      tx.set(Key.seedNext, `${index + 1}`),
    )
    if (!taken) return 'busy'
    // Give the seed back if Reddit refuses the post. If the post took so long that the lock ran
    // out, another call may have moved on: then the seed is skipped instead, which is better
    // than posting one twice.
    const postData: GamePostData = {seed: index}
    try {
      return await reddit.submitCustomPost({
        title: titleOf(seed),
        textFallback: {text: fallbackText(seed)},
        postData,
      })
    } catch (err) {
      await whileHoldingSeedLock(token, tx => tx.set(Key.seedNext, `${index}`))
      throw err
    }
  } finally {
    // If this fails, the lock still runs out on its own within the minute.
    await whileHoldingSeedLock(token, tx => tx.del(Key.seedLock)).catch(err =>
      console.error(`seed lock not freed; ${err}`),
    )
  }
}

/**
 * Makes `change` in one transaction, but only while `token` still holds the seed lock, and says
 * whether it was made. Redis drops the whole transaction, and answers nothing, if the lock changed
 * after the check.
 */
async function whileHoldingSeedLock(
  token: string,
  change: (tx: TxClientLike) => Promise<unknown>,
): Promise<boolean> {
  const tx = await redis.watch(Key.seedLock)
  if ((await redis.get(Key.seedLock)) !== token) {
    await tx.unwatch()
    return false
  }
  await tx.multi()
  await change(tx)
  return (await tx.exec()).length > 0
}

/** Whether the player joined through the game. Only the join button's label hangs on it, so a
 * failed read counts as no. */
async function hasJoined(userId: string): Promise<boolean> {
  try {
    return Boolean(await redis.get(Key.joined(userId)))
  } catch (err) {
    console.error(`joined not read; ${err}`)
    return false
  }
}

/** The current post's thread, found through its `postData`. */
async function currentThread(): Promise<Thread | null> {
  const data = context.postData
  if (typeof data?.seed === 'number') {
    const seed = seeds[data.seed]
    return seed ? {...seed, author: context.appSlug} : null
  }
  if (typeof data?.thread === 'string') {
    const json = await redis.get(Key.thread(data.thread))
    return json ? (parseJson(json) as Thread) : null
  }
  return null
}

/**
 * Counts a player's translation and says whether it's within the minute's allowance. Each minute
 * has its own counter, so a counter left without its expiry can't block anyone past its minute.
 */
async function allowTranslation(userId: string): Promise<boolean> {
  const key = Key.rateTranslate(userId, Math.floor(Date.now() / minuteMs))
  const count = await redis.incrBy(key, 1)
  if (count === 1) await redis.expire(key, 2 * 60)
  return count <= translationsPerMinute
}

/**
 * The post's translations, best first: its top-level comments that read as one (see
 * `readComment`), as they read now, with their Reddit scores. Removed and spam comments drop off.
 */
async function topTranslations(postId: Post['id']): Promise<Translation[]> {
  const cached = await redis.get(Key.top(postId))
  if (cached) return parseJson(cached) as Translation[]

  const comments = await reddit
    .getComments({postId, depth: 1, limit: 1000, pageSize: 100, sort: 'top'})
    .all()
  const list: Translation[] = []
  for (const comment of comments) {
    if (comment.removed || comment.spam || comment.authorName === '[deleted]')
      continue
    const translation = readComment(comment.body)
    if (!translation) continue
    list.push({
      ...translation,
      id: comment.id,
      by: comment.authorName,
      score: comment.score,
      permalink: comment.permalink,
    })
  }
  list.sort((x, y) => y.score - x.score)
  const top = list.slice(0, maxListed)
  await redis.set(Key.top(postId), JSON.stringify(top), {
    expiration: new Date(Date.now() + topCacheSeconds * 1000),
  })
  return top
}

function parseJson(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return
  }
}

/**
 * Reads the request body, or resolves undefined as soon as it is over `limit` bytes, so the
 * response doesn't wait for the rest of an oversized upload. The rest is discarded.
 */
function readBody(
  reqMsg: IncomingMessage,
  limit: number,
): Promise<string | undefined> {
  if (Number(reqMsg.headers['content-length']) > limit) {
    reqMsg.resume()
    return Promise.resolve(undefined)
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    reqMsg.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) resolve(undefined)
      else chunks.push(chunk)
    })
    reqMsg.on('end', () => resolve(`${Buffer.concat(chunks)}`))
    reqMsg.on('error', reject)
  })
}

function writeJson<T extends PartialJsonValue>(
  status: number,
  json: Readonly<T>,
  rsp: ServerResponse,
): void {
  const body = JSON.stringify(json)
  const len = Buffer.byteLength(body)
  rsp.writeHead(status, {
    'Content-Length': len,
    'Content-Type': 'application/json',
  })
  rsp.end(body)
}
