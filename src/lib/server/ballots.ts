/**
 * Who voted how, for someone who is not in the DAO: the rule, apart from the ledger so it can be
 * checked on its own.
 */

/**
 * Whether a reader of a DAO (anyone who is neither a member nor the proposer, signed in or not)
 * sees who voted how on a proposal. Only on an open ballot of a public DAO, and only on a
 * proposal made since the DAO last became public: nobody's vote is revealed that was cast when
 * only members could see it. `wentPublic` are the times its visibility proposals made it public;
 * a DAO public from its founding has none, and all its open ballots are readable.
 */
export const openToReaders = (
	proposal: { secret: boolean; createdAt: number },
	dao: { public: boolean; wentPublic: number[] }
): boolean =>
	!proposal.secret && dao.public && dao.wentPublic.every((at) => proposal.createdAt >= at);
