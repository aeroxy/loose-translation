// Joining the subreddit, from the post in the feed or from the game.
import {canRunAsUser, context, showLoginPrompt} from '@devvit/web/client'
import {Endpoint, type PostSubscribeRsp} from '../shared/api.ts'
import {api, esc} from './ui.ts'

/** The subreddit the post is in, for labels. Outside Reddit there's no context. */
export function subredditName(): string {
  return esc(context?.subredditName ?? 'chn')
}

/**
 * Joins the subreddit as the player: 'joined', or 'login' when they're logged out (Reddit's login
 * prompt is showing), or 'declined' when they didn't let the game act as them. Throws when the
 * server fails.
 */
export async function joinSubreddit(
  event: MouseEvent,
): Promise<'joined' | 'login' | 'declined'> {
  if (!context?.userId) {
    showLoginPrompt()
    return 'login'
  }
  if (!(await canRunAsUser(event))) return 'declined'
  await api<PostSubscribeRsp>(Endpoint.Subscribe, {})
  return 'joined'
}
