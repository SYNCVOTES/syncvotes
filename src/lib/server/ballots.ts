/**
 * Who voted how, for someone who is not in the DAO: the rule, apart from the ledger so it can be
 * checked on its own.
 */

/**
 * Before this, voters in a public DAO were told that readers see the totals only. It is later
 * than the hour the change went out on every network, so no proposal made under the old words
 * is opened up.
 */
export const BALLOTS_PUBLIC_SINCE = Date.parse('2026-12-30T21:30:00Z');

/**
 * Whether a reader of a DAO (anyone who is neither a member nor the proposer, signed in or not)
 * sees who voted how on a proposal. Only on an open ballot of a public DAO, and only on a
 * proposal made since the DAO last became public: nobody's vote is revealed that was cast when
 * only members could see it. `wentPublic` are the times its visibility proposals made it public;
 * a DAO public from its founding has none.
 */
export const openToReaders = (
	proposal: { secret: boolean; createdAt: number },
	dao: { public: boolean; wentPublic: number[] },
	since = BALLOTS_PUBLIC_SINCE
): boolean =>
	!proposal.secret && dao.public && proposal.createdAt >= Math.max(since, ...dao.wentPublic);
