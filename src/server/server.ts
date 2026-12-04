import type {IncomingMessage, ServerResponse} from 'node:http'
import {context, type Post, reddit, redis} from '@devvit/web/server'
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
const hourMs = 60 * 60_000
const dayMs = 24 * hourMs

/** Redis keys. */
export const Key = {
  /** A post's thread, as JSON. */
  thread: (postId: string) => `thread:${postId}`,
  /** A post's translations: comment ID to JSON {by, tag, text}. */
  translations: (postId: string) => `tr:${postId}`,
  /** A post's top translations, cached as JSON. */
  top: (postId: string) => `top:${postId}`,
  /** Index of the next seed thread to post. */
  seedNext: 'seed:next',
  /** When a player last posted a thread, in ms since the epoch. */
  lastPlayerPost: 'last-player-post',
  installPost: 'install-post',
  rateTranslate: (userId: string) => `rate:tr:${userId}`,
  rateSubmit: (userId: string) => `rate:post:${userId}`,
} as const

type StoredTranslation = Pick<Translation, 'by' | 'tag' | 'text'>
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
  const {postId} = context
  if (!postId) return {error: 'no post', status: 400}
  const thread = await getThread(postId)
  return {thread, translations: thread ? await topTranslations(postId) : []}
}

async function routeTranslate(
  reqMsg: IncomingMessage,
): Promise<PostTranslateRsp | ErrorRsp> {
  const {postId, userId, username} = context
  if (!userId || !username) return {error: 'log in to translate', status: 401}
  if (!postId || !(await getThread(postId)))
    return {error: 'this post has no thread', status: 404}
  const body = await readBody(reqMsg, maxBodyBytes)
  if (body === undefined) return {error: 'request too large', status: 413}
  const check = checkTranslation(parseJson(body))
  if (!check.ok) return {error: check.error, status: 400}

  const rateKey = Key.rateTranslate(userId)
  const count = await redis.incrBy(rateKey, 1)
  if (count === 1) await redis.expire(rateKey, 60)
  if (count > translationsPerMinute)
    return {error: 'too many translations, wait a minute', status: 429}

  const {text, tag} = check.value
  const comment = await reddit.submitComment({
    id: postId,
    text: commentText(check.value),
    runAs: 'USER',
  })
  const stored: StoredTranslation = {by: username, tag, text}
  await redis.hSet(Key.translations(postId), {
    [comment.id]: JSON.stringify(stored),
  })
  await redis.del(Key.top(postId))
  return {
    translation: {
      ...stored,
      id: comment.id,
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
  let post: Post
  try {
    post = await reddit.submitCustomPost({
      title: titleOf(thread),
      runAs: 'USER',
      userGeneratedContent: {text: playerText(thread)},
      textFallback: {text: fallbackText(thread)},
    })
  } catch (err) {
    await redis.del(rateKey)
    throw err
  }
  await saveThread(post.id, {...thread, author: username})
  await redis.set(Key.lastPlayerPost, `${Date.now()}`)
  return {url: post.url}
}

async function routeSubscribe(): Promise<PostSubscribeRsp | ErrorRsp> {
  if (!context.userId) return {error: 'log in to join', status: 401}
  await reddit.subscribeToCurrentSubreddit()
  return {subscribed: true}
}

async function routeMenuNewSeed(): Promise<UiResponse> {
  // The menu item only shows to moderators, but don't rely on that here.
  const user = await reddit.getCurrentUser()
  const perms = await user?.getModPermissionsForSubreddit(context.subredditName)
  if (!perms?.length)
    return {showToast: 'Only moderators can post seed threads.'}
  const post = await postNextSeed()
  if (!post) return {showToast: 'All the seed threads are posted.'}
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
    expiration: new Date(Date.now() + 10 * 60_000),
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

/** Posts the next seed thread as the app, or nothing once the library is used up. */
async function postNextSeed(): Promise<Post | undefined> {
  const index = (await redis.incrBy(Key.seedNext, 1)) - 1
  const seed = seeds[index]
  if (!seed) return
  let post: Post
  try {
    post = await reddit.submitCustomPost({
      title: titleOf(seed),
      textFallback: {text: fallbackText(seed)},
    })
  } catch (err) {
    // Give the seed back, so the next run posts it instead of skipping it.
    await redis.incrBy(Key.seedNext, -1)
    throw err
  }
  await saveThread(post.id, {...seed, author: context.appSlug})
  return post
}

async function getThread(postId: string): Promise<Thread | null> {
  const json = await redis.get(Key.thread(postId))
  return json ? (parseJson(json) as Thread) : null
}

async function saveThread(postId: string, thread: Thread): Promise<void> {
  await redis.set(Key.thread(postId), JSON.stringify(thread))
}

/**
 * The game's comments on a post that still stand, best first. Scores come from Reddit, and a
 * comment that was removed, marked as spam or deleted drops off.
 */
async function topTranslations(postId: Post['id']): Promise<Translation[]> {
  const cached = await redis.get(Key.top(postId))
  if (cached) return parseJson(cached) as Translation[]

  const stored = await redis.hGetAll(Key.translations(postId))
  let list: Translation[] = []
  if (Object.keys(stored).length) {
    const comments = await reddit
      .getComments({postId, depth: 1, limit: 1000, pageSize: 100, sort: 'top'})
      .all()
    for (const comment of comments) {
      const json = stored[comment.id]
      if (!json || comment.removed || comment.spam) continue
      if (comment.body === '[deleted]' || comment.authorName === '[deleted]')
        continue
      const {by, tag, text} = parseJson(json) as StoredTranslation
      list.push({
        id: comment.id,
        by,
        tag,
        text,
        score: comment.score,
        permalink: comment.permalink,
      })
    }
    list.sort((x, y) => y.score - x.score)
    list = list.slice(0, maxListed)
  }
  await redis.set(Key.top(postId), JSON.stringify(list), {
    expiration: new Date(Date.now() + topCacheSeconds * 1000),
  })
  return list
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
