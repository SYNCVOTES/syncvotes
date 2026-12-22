import type { RemoteForm, RemoteFormInput } from '$app/server';
import * as v from 'valibot';
import * as actions from './actions';
import { store, flow, describe, working } from './wallet-store.svelte';

/**
 * Every text form works the same way: the browser checks the fields against the schema, the
 * server checks them again and prepares a transaction, the browser verifies that it says what
 * the fields say, signs it and executes it, then `then` runs. `intent` names the transaction
 * the fields ask for — from the fields as the schema normalises them (trimmed), never from the
 * server's reply, which is only trusted for what it alone knows, like a fresh id.
 */
export function signedForm<
	Input extends RemoteFormInput,
	Fields,
	Output extends { prepared: actions.Prepared }
>(
	f: RemoteForm<Input, Output>,
	schema: v.GenericSchema<Input, Fields>,
	intent: (fields: Fields, result: Output) => actions.Intent,
	then: (result: Output) => Promise<unknown> | unknown
) {
	return f.preflight(schema).enhance(async ({ submit, element }) => {
		working('Preparing the transaction');
		try {
			await submit();
		} catch (e) {
			working(null);
			store.problem = describe(e);
			return;
		}
		const result = f.result;
		if (!result) return;
		const fields = v.parse(schema, submitted(element));
		const ok = await flow.act((s, w) =>
			actions.sign(s, w, intent(fields, result), result.prepared)
		);
		if (ok) await then(result);
	});
}

/**
 * The name SvelteKit gives field `key` of `f` (`n:` for a number, then the key, then `/` and the
 * form's id), for a control that takes a plain `name`: a component, or the hidden inputs a rule
 * editor writes. SvelteKit 3 refuses a field whose name does not carry the form's id.
 */
export const fieldNames =
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any form, any of its keys
	(f: RemoteForm<any, any>) =>
		(key: string): string => {
			const number = key.startsWith('n:');
			const field = (f.fields as Record<string, { as(type: string): { name: string } }>)[
				number ? key.slice(2) : key
			];
			return field.as(number ? 'number' : 'text').name;
		};

/**
 * Every field's value as the server received it, by key: the browser names each input
 * `n:` (for a number), the key, then `/` and the form's id.
 */
const submitted = (element: HTMLFormElement) =>
	Object.fromEntries(
		[...new FormData(element)].map(([full, value]) => {
			const cut = full.indexOf('/');
			const name = cut < 0 ? full : full.slice(0, cut);
			return name.startsWith('n:') ? [name.slice(2), Number(value)] : [name, value];
		})
	);
