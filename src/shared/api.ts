import type {Thread, ThreadInput, TranslationInput} from './thread.ts'

/** Generic error detail for all responses. */
export type ErrorRsp = {error: string; status: number}

/** A translation: one of the game's comments on a thread. */
export type Translation = {
  /** The comment's ID. */
  id: string
  /** Who wrote it, without `u/`. */
  by: string
  /** The translator's optional tag, without `#`. */
  tag: string
  text: string
  /** The comment's Reddit score. */
  score: number
  /** The comment's path on reddit.com, for voting and replies. */
  permalink: string
}

/**
 * This post's thread, or null for a post without one, with its top translations, and whether the
 * player joined the subreddit through the game (Reddit doesn't tell apps who's subscribed).
 */
export type GetThreadRsp = {
  thread: Thread | null
  translations: Translation[]
  joined: boolean
}

/** Posts a translation as the player's own comment. */
export type PostTranslateReq = TranslationInput
export type PostTranslateRsp = {translation: Translation}

/** Posts a new thread as the player's own post. */
export type PostSubmitReq = {thread: ThreadInput}
export type PostSubmitRsp = {url: string}

/** Subscribes the player to the subreddit. */
export type PostSubscribeRsp = {subscribed: true}

export const Endpoint = {
  Thread: '/api/thread',
  Translate: '/api/translate',
  Submit: '/api/submit',
  Subscribe: '/api/subscribe',
  OnAppInstall: '/internal/on/app/install',
  OnMenuNewSeed: '/internal/on/menu/new-seed',
  OnSchedulerSeed: '/internal/scheduler/seed',
} as const
