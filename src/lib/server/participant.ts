import { error } from '@sveltejs/kit';
import { SDK } from '@canton-network/wallet-sdk';
import {
	LEDGER_API_URL,
	PROVIDER_PARTY,
	PAYEE_PARTY,
	DEPOSITS_SINCE,
	LEDGER_AUTH_URL,
	LEDGER_AUTH_CLIENT_ID,
	LEDGER_AUTH_CLIENT_SECRET,
	LEDGER_AUTH_AUDIENCE,
	LEDGER_AUTH_SCOPE,
	SCAN_URL
} from '$app/env/private';

/**
 * The participant, through the Canton wallet SDK and its JSON Ledger API: party allocation, the
 * active contracts, the update stream, and the two halves of a user transaction (prepare here,
 * execute here, sign in the browser in between). User parties are external: hosted on this
 * participant so the app's package is available to them, but signable only by keys the users
 * hold. The app's ledger user has no rights on user parties, so nothing in this file can act
 * for a user on its own; it reads as the provider, which signs every contract of the app.
 */

function required(name: string, value: string | undefined): string {
	if (!value) throw error(500, `Environment variable ${name} is not set`);
	return value;
}

export const providerParty = () => required('PROVIDER_PARTY', PROVIDER_PARTY);
/**
 * Where users pay in: the validator's own party, so that what they pay is what buys the traffic
 * their transactions use; the provider where none is set. The app only reads its history.
 */
export const payeeParty = () => PAYEE_PARTY || providerParty();
/**
 * From when a memo counts, in either history: earlier ones were credited to the accounts of an
 * earlier package or provider, and what was left of them was moved over by hand.
 */
export const depositsSince = () => DEPOSITS_SINCE || '';
/** Whose history holds deposits: the payee's, and the provider's, which was the payee before. */
export const receivingParties = () => [...new Set([payeeParty(), providerParty()])];
export const ledgerUrl = () => required('LEDGER_API_URL', LEDGER_API_URL);
/**
 * The network's public Scans: `SCAN_URL` is one URL or several, comma-separated, of different
 * SVs' Scans serving the same network. One SV's Scan being down (sv-1 sync.global answered 503
 * on MainNet, 2026-11-03) must not stop every vote: reads go to the next one.
 */
export const scanUrls = () =>
	required('SCAN_URL', SCAN_URL)
		.split(',')
		.map((u) => u.trim().replace(/\/$/, ''))
		.filter(Boolean);
/**
 * The first Scan: for the token standard's registry, which takes a single URL. The transfers
 * the app makes (moving rewards to the payee, taking in pay-ins) depend on it alone, so the
 * most reliable Scan goes first in `SCAN_URL`.
 */
export const scanUrl = () => scanUrls()[0];

export const auth = () =>
	({
		method: 'client_credentials',
		configUrl: required('LEDGER_AUTH_URL', LEDGER_AUTH_URL),
		credentials: {
			clientId: required('LEDGER_AUTH_CLIENT_ID', LEDGER_AUTH_CLIENT_ID),
			clientSecret: required('LEDGER_AUTH_CLIENT_SECRET', LEDGER_AUTH_CLIENT_SECRET),
			audience: required('LEDGER_AUTH_AUDIENCE', LEDGER_AUTH_AUDIENCE),
			scope: LEDGER_AUTH_SCOPE
		}
	}) as const;

// The SDK logs whole token responses at info level; only warnings and errors get through.
const logAdapter = {
	log(level: string, ctx: { error?: unknown; err?: unknown }, message?: string) {
		if (level !== 'warn' && level !== 'error') return;
		const cause = ctx.error ?? ctx.err;
		// The SDK drops the error from this one (a string first argument loses the second), and
		// mostly it is a window of history holding more than the participant lists, which the
		// deposit scan splits; what the scan cannot read it reports itself ("Deposits not read").
		if (message === 'Failed to list holding transactions.') return;
		const detail = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
		console[level](`SDK: ${message ?? ''} ${detail}`.trim());
	}
};

async function create() {
	const url = ledgerUrl();
	const base = await SDK.create({ ledgerClientUrl: url, auth: auth(), logAdapter });
	const events = await base.extend({
		events: { websocketURL: url.replace(/^http/, 'ws'), auth: auth() }
	});
	// The token standard, against the network's public Scan: holdings and transfer commands.
	const full = await events.extend({
		token: { auth: auth(), registries: [scanUrl()], registryAuth: 'none' }
	});
	offDeprecated(full);
	return full;
}

/**
 * Requests in the Canton 3.4 forms that Canton 3.6 disables and 3.7 removes, rewritten into
 * the current ones, for the token standard's parts of the SDK that still send them:
 * - the holdings listing (what the deposit scan reads) posts to `/v2/updates/flats`; its body
 *   is already the `updateFormat` that `/v2/updates` takes, and the answer has the same shape;
 * - the holdings lookup behind a transfer sends `filter`/`verbose` at the top of an
 *   active-contracts or updates request, which now go inside an `eventFormat`.
 * Until the SDK moves, its ledger provider is wrapped. Found by shape, not by type: if the SDK
 * changes its insides, nothing is wrapped and the participant's own error says what failed.
 */
type LedgerRequest = {
	method: string;
	params?: { resource?: string; body?: Record<string, unknown> } & Record<string, unknown>;
};

export function current(r: LedgerRequest): LedgerRequest {
	const params = r.params;
	if (!params) return r;
	let resource = params.resource;
	let body = params.body;
	if (resource === '/v2/updates/flats') resource = '/v2/updates';
	// Only a plain JSON body: a DAR upload's bytes are a Buffer, which has a `filter` method of
	// its own and would be taken for the old form and rewritten into garbage.
	if (
		body &&
		Object.getPrototypeOf(body) === Object.prototype &&
		Object.hasOwn(body, 'filter') &&
		!('eventFormat' in body) &&
		!('updateFormat' in body)
	) {
		const { filter, verbose, ...rest } = body;
		const eventFormat = { ...(filter as object), verbose: verbose === true };
		body =
			resource === '/v2/updates'
				? {
						...rest,
						updateFormat: {
							includeTransactions: { eventFormat, transactionShape: 'TRANSACTION_SHAPE_ACS_DELTA' }
						}
					}
				: { ...rest, eventFormat };
	}
	return resource === params.resource && body === params.body
		? r
		: { ...r, params: { ...params, resource, body } };
}

function offDeprecated(full: unknown) {
	const provider = (
		full as {
			token?: {
				tokenContext?: {
					tokenStandardService?: {
						ledgerProvider?: {
							request: (r: LedgerRequest) => Promise<unknown>;
							client?: { logger?: { level?: string } };
						};
					};
				};
			};
		}
	).token?.tokenContext?.tokenStandardService?.ledgerProvider;
	if (!provider || typeof provider.request !== 'function') {
		console.warn('SDK: no token-standard ledger provider found; its requests go out as they are');
		return;
	}
	// Its client warns, without saying why, on every request that fails, retried or not: in the
	// deposit scan that is each archived coin of another party's (CONTRACT_EVENTS_NOT_FOUND,
	// which the SDK then skips) and each window it must split, thousands a minute while history
	// is read (2026-12-12). What fails for real still reaches the log adapter above.
	if (provider.client?.logger) provider.client.logger.level = 'error';
	const request = provider.request.bind(provider);
	provider.request = (r: LedgerRequest) => request(current(r));
}

type Sdk = Awaited<ReturnType<typeof create>>;
let instance: Promise<Sdk> | undefined;

export const sdk = (): Promise<Sdk> => (instance ??= create());

/** The app's ledger user, as the token names it. */
export async function userId(): Promise<string> {
	const jwt = await token();
	return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).sub as string;
}

async function token(): Promise<string> {
	const ledger = await sdk();
	const tokens = (
		ledger.events as unknown as {
			websocketClient: { accessTokenProvider: { getAccessToken(): Promise<string> } };
		}
	).websocketClient.accessTokenProvider;
	return tokens.getAccessToken();
}

/** The JSON Ledger API, for what the SDK does not wrap. Errors carry the participant's text. */
export async function api<T = unknown>(path: string, body?: unknown): Promise<T> {
	const response = await fetch(ledgerUrl() + path, {
		method: body === undefined ? 'GET' : 'POST',
		headers: { 'content-type': 'application/json', authorization: `Bearer ${await token()}` },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`${path} ${response.status}: ${text.slice(0, 600)}`);
	return text ? (JSON.parse(text) as T) : (undefined as T);
}

let synchronizer: Promise<string> | undefined;

/** The synchronizer the provider is on: the one every party here is on. */
export const synchronizerId = (): Promise<string> =>
	(synchronizer ??= api<{ connectedSynchronizers: { synchronizerId: string }[] }>(
		`/v2/state/connected-synchronizers?party=${encodeURIComponent(providerParty())}`
	).then((r) => r.connectedSynchronizers[0].synchronizerId));

export type Created = {
	contractId: string;
	templateId: string;
	createArgument: Record<string, unknown>;
	createdEventBlob?: string;
};

/**
 * A failure the ledger API reports inside a websocket stream: a Canton error (`code`, `cause`)
 * in place of an entry, after which the socket closes normally (1000).
 */
function streamError(entry: {
	error?: unknown;
	code?: unknown;
	cause?: unknown;
}): Error | undefined {
	if (entry.error) return new Error(JSON.stringify(entry.error).slice(0, 300));
	if (typeof entry.code === 'string')
		return new Error(`${entry.code}: ${String(entry.cause)}`.slice(0, 300));
}

/** The filter for these templates as `party` sees them, in the ledger API's `eventFormat`. */
const filtersFor = (party: string, templateIds: string[], includeBlob: boolean) => ({
	[party]: {
		cumulative: templateIds.map((templateId) => ({
			identifierFilter: {
				TemplateFilter: { value: { templateId, includeCreatedEventBlob: includeBlob } }
			}
		}))
	}
});

/**
 * Every active contract of these templates as `party` sees them at `offset`. The JSON API's
 * list endpoint stops at a couple of hundred contracts; its websocket streams them all. The
 * filter goes in `eventFormat`: Canton 3.6 disables, and 3.7 removes, the `filter`/`verbose`
 * request fields.
 */
export async function streamActiveContracts(
	party: string,
	templateIds: string[],
	offset: number,
	onContract: (c: Created) => void,
	includeBlob = false
): Promise<void> {
	const jwt = await token();
	const url = ledgerUrl().replace(/^http/, 'ws') + '/v2/state/active-contracts';
	const filtersByParty = filtersFor(party, templateIds, includeBlob);

	await new Promise<void>((resolve, reject) => {
		const ws = new WebSocket(url, [`jwt.token.${jwt}`, 'daml.ws.auth']);
		let failed: Error | undefined;
		ws.onopen = () =>
			ws.send(
				JSON.stringify({ eventFormat: { filtersByParty, verbose: false }, activeAtOffset: offset })
			);
		ws.onmessage = (m) => {
			const entry = JSON.parse(String(m.data)) as {
				contractEntry?: { JsActiveContract?: { createdEvent?: Created } };
				error?: unknown;
				code?: unknown;
			};
			const created = entry.contractEntry?.JsActiveContract?.createdEvent;
			if (created) onContract(created);
			else failed ??= streamError(entry);
		};
		ws.onerror = () => (failed ??= new Error('The active-contracts stream failed'));
		ws.onclose = (e) =>
			failed
				? reject(failed)
				: e.code === 1000
					? resolve()
					: reject(new Error(`The active-contracts stream closed: ${e.code} ${e.reason}`));
	});
}

/** When a token stops being accepted, in milliseconds since the epoch; null if it does not say. */
function expiresAt(jwt: string): number | null {
	try {
		const exp = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).exp;
		return typeof exp === 'number' ? exp * 1000 : null;
	} catch {
		return null;
	}
}

/**
 * How long after its token expires a stream is reopened. The SDK hands out its cached token
 * until that has expired, so a fresh one is only to be had from then on.
 */
const RENEW_AFTER_MS = 500;

/**
 * How long a stream may stay silent before it is taken for dead and reopened. An idle stream
 * still gets an offset checkpoint every thirty to fifty seconds (measured on DevNet and
 * MainNet), so two minutes of nothing means the connection is gone without having closed.
 */
const SILENT_MS = 120_000;

/**
 * Every transaction touching these templates for `party` after `beginExclusive`, as it
 * happens: the websocket `/v2/updates` with an `updateFormat` (the SDK's `events.updates`
 * reads `/v2/updates/flats`, which Canton 3.6 disables and 3.7 removes).
 *
 * The participant drops a stream some seconds after its access token expires, with
 * ACCESS_TOKEN_EXPIRED. So the moment the token expires, or when that message comes first,
 * the socket is closed and reopened with a fresh token, from the last offset handed to the
 * caller: nothing is skipped or repeated, nothing waits, and nothing is logged. A stream that
 * has received nothing for two minutes is reopened the same way. Ends when the socket closes
 * for any other reason; the caller resumes from the last offset it applied.
 */
export async function* streamUpdates(
	party: string,
	templateIds: string[],
	beginExclusive: number
): AsyncGenerator<unknown> {
	const url = ledgerUrl().replace(/^http/, 'ws') + '/v2/updates';
	let from = beginExclusive;
	let renewedAt = 0;
	for (;;) {
		// Renewals back to back mean the token came back no fresher: wait a moment.
		if (Date.now() - renewedAt < 2_000) await new Promise((r) => setTimeout(r, 1_000));
		const jwt = await token();
		const queue: unknown[] = [];
		let failed: Error | undefined;
		let closed = false;
		let renewing = false;
		let wake: (() => void) | undefined;
		const ws = new WebSocket(url, [`jwt.token.${jwt}`, 'daml.ws.auth']);
		let heardAt = Date.now();
		const reopen = () => {
			renewing = true;
			ws.close(1000, 'reopening');
			// The participant does not answer the close handshake, so the close event may never
			// come: the old socket is left to it, and a new one opens now.
			closed = true;
			wake?.();
		};
		const watchdog = setInterval(() => {
			if (renewing || Date.now() - heardAt < SILENT_MS) return;
			console.warn(`Ledger update stream silent for ${SILENT_MS / 1000} s; reopening`);
			reopen();
		}, 15_000);
		const expiry = expiresAt(jwt);
		const renew =
			expiry === null
				? undefined
				: setTimeout(reopen, Math.max(1_000, expiry - Date.now() + RENEW_AFTER_MS));
		ws.onopen = () =>
			ws.send(
				JSON.stringify({
					beginExclusive: from,
					updateFormat: {
						includeTransactions: {
							eventFormat: {
								filtersByParty: filtersFor(party, templateIds, false),
								verbose: false
							},
							transactionShape: 'TRANSACTION_SHAPE_ACS_DELTA'
						}
					}
				})
			);
		ws.onmessage = (m) => {
			if (renewing) return;
			heardAt = Date.now();
			try {
				const entry = JSON.parse(String(m.data));
				const error = streamError(entry ?? {});
				if (error && /ACCESS_TOKEN_EXPIRED/.test(error.message)) reopen();
				else if (error) failed ??= error;
				else queue.push(entry);
			} catch (e) {
				failed ??= e instanceof Error ? e : new Error(String(e));
				ws.close();
			}
			wake?.();
		};
		ws.onerror = () => {
			if (!renewing) failed ??= new Error('The updates stream failed');
			wake?.();
		};
		ws.onclose = (e) => {
			if (e.code !== 1000 && !renewing)
				failed ??= new Error(`The updates stream closed: ${e.code} ${e.reason}`);
			closed = true;
			wake?.();
		};
		try {
			for (;;) {
				while (queue.length) {
					const entry = queue.shift() as {
						update?: {
							Transaction?: { value?: { offset?: number } };
							OffsetCheckpoint?: { value?: { offset?: number } };
						};
					};
					const offset =
						entry.update?.Transaction?.value?.offset ??
						entry.update?.OffsetCheckpoint?.value?.offset;
					yield entry;
					// The caller asks for the next entry only once it has applied this one.
					if (typeof offset === 'number' && offset > from) from = offset;
				}
				if (failed) throw failed;
				if (closed) break;
				await new Promise<void>((resolve) => {
					wake = resolve;
					if (queue.length || failed || closed) resolve();
				});
				wake = undefined;
			}
		} finally {
			clearTimeout(renew);
			clearInterval(watchdog);
			if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) ws.close();
		}
		if (!renewing) return;
		renewedAt = Date.now();
	}
}

/** What `party` holds of these templates right now. */
export async function activeContracts(
	party: string,
	templateIds: string[],
	includeBlob = false
): Promise<Created[]> {
	const offset = await (await sdk()).ledger.ledgerEnd();
	const found: Created[] = [];
	await streamActiveContracts(party, templateIds, offset, (c) => found.push(c), includeBlob);
	return found;
}

export type DisclosedContract = {
	templateId: string;
	contractId: string;
	createdEventBlob: string;
	synchronizerId: string;
};

export type Commands = Parameters<Sdk['ledger']['internal']['submit']>[0]['commands'];

/** The provider's own writes: Accounts, counting, carrying out passed proposals, meters. */
export async function submitAsProvider(
	commands: Commands,
	commandId: string,
	disclosedContracts: DisclosedContract[] = []
): Promise<string> {
	try {
		const { updateId } = await (
			await sdk()
		).ledger.internal.submit({
			commands,
			actAs: [providerParty()],
			commandId,
			disclosedContracts
		});
		return updateId;
	} catch (e) {
		ledgerError(e);
	}
}

/**
 * The traffic this participant paid for a transaction it submitted, in bytes — asked for as
 * the submitting party, which is the only view that carries the figure. Zero if unknown.
 */
export async function paidTraffic(updateId: string, party: string): Promise<number> {
	try {
		const r = await api<{ update?: { Transaction?: { value?: { paidTrafficCost?: number } } } }>(
			'/v2/updates/update-by-id',
			{
				updateId,
				updateFormat: {
					includeTransactions: {
						eventFormat: {
							filtersByParty: {
								[party]: { cumulative: [{ identifierFilter: { WildcardFilter: { value: {} } } }] }
							},
							verbose: false
						},
						transactionShape: 'TRANSACTION_SHAPE_ACS_DELTA'
					}
				}
			}
		);
		return Number(r.update?.Transaction?.value?.paidTrafficCost ?? 0);
	} catch {
		return 0;
	}
}

// ---- External parties ---------------------------------------------------------------------

export type Topology = {
	partyId: string;
	publicKeyFingerprint: string;
	multiHash: string;
	topologyTransactions: string[];
};

/**
 * The party this key would be under this hint, and the hash the key has to sign for it to
 * exist. Nothing is committed: this is also how a returning key learns which party it is.
 */
export async function partyTopology(hint: string, publicKey: string): Promise<Topology> {
	return (await sdk()).party.external.create(publicKey, { partyHint: hint }).topology();
}

/** The bytes a party's topology puts on the wire: what its allocation costs in traffic. */
export const topologyBytes = (topology: { topologyTransactions: string[] }) =>
	topology.topologyTransactions.reduce((n, t) => n + Buffer.from(t, 'base64').length, 0) + 128;

/**
 * Creates the party. The topology is a pure function of hint and key, so it is generated
 * again and its hash compared with the one the key signed: a signature can only ever commit
 * what the key actually saw.
 */
export async function allocateParty(
	hint: string,
	publicKey: string,
	signedMultiHash: string,
	signature: string
): Promise<Topology> {
	const creation = (await sdk()).party.external.create(publicKey, { partyHint: hint });
	const { multiHash } = await creation.topology();
	if (multiHash !== signedMultiHash) {
		throw error(409, 'The party topology changed since it was signed — sign in again');
	}
	// The app's ledger user gets no rights on the party itself: reading and executing come from
	// the participant-wide rights it was set up with, and a CanActAs it does not hold is one it
	// cannot misuse.
	const made = await creation.execute(signature, { grantUserRights: false });
	hostedNow(made.partyId);
	return made;
}

export type Signature = { fingerprint: string; signature: string };

/**
 * The parties this participant hosts, by the fingerprint in their namespace. The participant
 * lists every party the network knows — 1.35 million on MainNet in September 2026, a page of
 * ten thousand every two seconds, five minutes in all — so the list is read once, in the
 * background from startup, and kept: a party this app makes is added as it is made, and nothing
 * else allocates parties here. The Admin API could answer with the hosted parties alone
 * (ListPartyToParticipant filtered by this participant); the SDK has no client for it.
 */
let hosted: Map<string, string> | null = null;
let hostedRead: Promise<Map<string, string>> | null = null;

export function readHostedParties(): Promise<Map<string, string>> {
	if (hostedRead) return hostedRead;
	hostedRead = (async () => {
		const started = Date.now();
		const map = new Map<string, string>();
		let known = 0;
		let token: string | undefined;
		do {
			const page = await api<{
				partyDetails: { party: string; isLocal: boolean }[];
				nextPageToken?: string;
			}>(`/v2/parties?pageSize=10000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
			for (const p of page.partyDetails) {
				known++;
				// A key may have several parties; the first in the participant's order is the one a
				// returning key gets, as it was when the list was searched on every visit.
				const namespace = p.party.split('::')[1];
				if (p.isLocal && !map.has(namespace)) map.set(namespace, p.party);
			}
			token = page.nextPageToken || undefined;
		} while (token);
		hosted = map;
		console.log(
			`Hosted parties: ${map.size} of the ${known} the participant knows, read in ${Math.round((Date.now() - started) / 1000)} s`
		);
		return map;
	})();
	// A read that failed is tried again by the next lookup.
	hostedRead.catch(() => (hostedRead = null));
	return hostedRead;
}

/** A party this app has just made is hosted from now on. */
function hostedNow(party: string): void {
	const namespace = party.split('::')[1];
	if (hosted && !hosted.has(namespace)) hosted.set(namespace, party);
}

/**
 * How long a lookup waits for the first read after a restart: under the minute and a half the
 * proxy in front allows, so the answer is a plain "try again" rather than a gateway timeout.
 */
const HOSTED_WAIT = 60_000;

/** The index — or, right after a restart, a 503 if the first read is still running. */
async function hostedParties(): Promise<Map<string, string>> {
	if (hosted) return hosted;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const gaveUp = new Promise<null>(
		(resolve) => (timer = setTimeout(() => resolve(null), HOSTED_WAIT))
	);
	const map = await Promise.race([readHostedParties(), gaveUp]).finally(() => clearTimeout(timer));
	if (!map) {
		throw error(
			503,
			'Still reading the participant’s party list after a restart — try again in a few minutes'
		);
	}
	return map;
}

/**
 * A party this participant hosts whose namespace is this fingerprint: the party a key made,
 * found without its Account — for a key that comes back after the app's package changed.
 */
export async function partyByFingerprint(fingerprint: string): Promise<string | null> {
	return (await hostedParties()).get(fingerprint) ?? null;
}

const wire = ({ fingerprint, signature }: Signature) => ({
	format: 'SIGNATURE_FORMAT_CONCAT',
	signature,
	signedBy: fingerprint,
	signingAlgorithmSpec: 'SIGNING_ALGORITHM_SPEC_ED25519'
});

// ---- User transactions --------------------------------------------------------------------

export type Prepared = {
	preparedTransaction: string;
	preparedTransactionHash: string;
	hashingSchemeVersion: string;
	/** The participant's estimate of the traffic the transaction will cost, in bytes. */
	cost: number;
};

/**
 * Hashes this server prepared, for a while. Only these are ever executed, so a caller cannot
 * hand in a transaction of their own making and skip the rules the prepare functions enforce.
 * The DAO named here is the one billed for the traffic.
 */
const prepared = new Map<
	string,
	{
		party: string;
		payer: string | null;
		marked: boolean;
		at: number;
		/** What the participant prepared: executed as is, whatever the caller sends back. */
		preparedTransaction: string;
		hashingSchemeVersion: string;
	}
>();
const PREPARED_TTL = 10 * 60 * 1000;

/**
 * Step one of a user transaction: the participant builds it and hands back the hash to sign.
 * The provider reads alongside the acting party, so a member's transaction can look at the
 * DAO's own contracts, which the member does not observe.
 */
export async function prepare(
	party: string,
	commands: unknown[],
	options: {
		/** The account charged for it once it is executed: `dao:<id>` or `purse:<fingerprint>`. */
		payer?: string | null;
		disclosedContracts?: DisclosedContract[];
		signatures?: number;
		/** It records an activity marker: its charge is less what the marker brings. */
		marked?: boolean;
	} = {}
): Promise<Prepared> {
	try {
		const response = await api<{
			preparedTransaction: string;
			preparedTransactionHash: string;
			hashingSchemeVersion: string;
			costEstimation?: { totalTrafficCostEstimation?: number };
		}>('/v2/interactive-submission/prepare', {
			userId: await userId(),
			commandId: crypto.randomUUID(),
			actAs: [party],
			readAs: [providerParty()],
			commands,
			disclosedContracts: options.disclosedContracts ?? [],
			synchronizerId: await synchronizerId(),
			verboseHashing: false,
			packageIdSelectionPreference: [],
			estimateTrafficCost: {
				disabled: false,
				expectedSignatures: Array.from(
					{ length: options.signatures ?? 1 },
					() => 'SIGNING_ALGORITHM_SPEC_ED25519'
				)
			}
		});
		const now = Date.now();
		for (const [hash, p] of prepared) if (now - p.at > PREPARED_TTL) prepared.delete(hash);
		prepared.set(response.preparedTransactionHash, {
			party,
			payer: options.payer ?? null,
			marked: options.marked ?? false,
			at: now,
			preparedTransaction: response.preparedTransaction,
			hashingSchemeVersion: response.hashingSchemeVersion
		});
		return {
			preparedTransaction: response.preparedTransaction,
			preparedTransactionHash: response.preparedTransactionHash,
			hashingSchemeVersion: response.hashingSchemeVersion,
			cost: Number(response.costEstimation?.totalTrafficCostEstimation ?? 0)
		};
	} catch (e) {
		ledgerError(e);
	}
}

/** Which DAO a prepared transaction belongs to, if it was prepared here. */
export const preparedFor = (hash: string) => prepared.get(hash);

/**
 * Step two: the signed hash comes back — one signature, or as many as the party's threshold
 * asks — and the participant submits. Resolves with the id of the resulting transaction once
 * the ledger has accepted it.
 */
export async function execute(
	party: string,
	tx: Omit<Prepared, 'cost'>,
	signatures: Signature[]
): Promise<string> {
	const known = prepared.get(tx.preparedTransactionHash);
	if (!known || known.party !== party) throw error(400, 'Nothing was prepared for this signature');
	prepared.delete(tx.preparedTransactionHash);
	try {
		const { updateId } = await api<{ updateId: string }>(
			'/v2/interactive-submission/executeAndWait',
			{
				userId: await userId(),
				// The transaction this server prepared under that hash, never the caller's copy: a
				// transaction of the caller's own making, signed with their key, would pass the
				// participant's signature check while skipping every rule applied at prepare.
				preparedTransaction: known.preparedTransaction,
				hashingSchemeVersion: known.hashingSchemeVersion,
				submissionId: crypto.randomUUID(),
				deduplicationPeriod: { Empty: {} },
				partySignatures: { signatures: [{ party, signatures: signatures.map(wire) }] }
			}
		);
		return updateId;
	} catch (e) {
		ledgerError(e);
	}
}

/**
 * The ledger's rejection, as the user should read it: the Daml assertion that failed ("Already
 * voted", "The deadline has passed"), or that the contract changed under them.
 */
export function ledgerError(e: unknown): never {
	if (typeof e === 'object' && e !== null && 'status' in e && 'body' in e) throw e;
	// The participant's own errors are plain objects: a `code` (CONTRACT_NOT_ACTIVE,
	// DUPLICATE_COMMAND…) and a `cause`; the code leads, so a caller can tell them apart.
	const code = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
	const text =
		e instanceof Error
			? e.message
			: typeof e === 'object' && e !== null
				? String(
						(e as { message?: unknown; cause?: unknown }).message ??
							(e as { cause?: unknown }).cause ??
							JSON.stringify(e)
					)
				: String(e);
	const message = typeof code === 'string' && !text.includes(code) ? `${code}: ${text}` : text;
	if (/CONTRACT_NOT_ACTIVE|INACTIVE_CONTRACT|LOCKED_CONTRACT|CONTRACT_NOT_FOUND/.test(message)) {
		error(409, 'This changed since you opened it. Reload and try again.');
	}
	if (/NOT_SEQUENCED_TIMEOUT/.test(message)) {
		error(409, 'Signing took too long. Try again.');
	}
	const reason =
		message.match(/DAML_INTERPRETATION_ERROR[^:]*: [^\n]*?Error: ([^\n"]{1,200})/)?.[1] ??
		message.match(/UNHANDLED_EXCEPTION[^:]*: ([^\n"]{1,200})/)?.[1] ??
		message.match(/\(error category 9\): ([^\n"\\]{1,200})/)?.[1];
	error(400, reason ?? message.slice(0, 300));
}
