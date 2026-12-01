// The Inco console sign-in, run by `inco.mjs login` through e2e in the shared Chromium (never by `e2e run` alone).
// It signs in with the agent's Bitwarden login and keeps the session cookies in the login Keychain, where
// `inco.mjs read` finds them. Inco emails a code to a browser it has not seen: the run then waits for that code in
// INCO_CODE_FILE, which `inco.mjs login` writes from what the person types.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, watch } from 'node:fs'
import { dirname } from 'node:path'
import { credentials, test } from 'e2e'

const LOGIN = 'platform-inco-ai' // the login's name in the index `agent-bw sync` writes
const codeFile = process.env.INCO_CODE_FILE!
const service = process.env.INCO_KEYCHAIN_SERVICE!
const account = process.env.INCO_KEYCHAIN_ACCOUNT!
const CODE_WAIT_MS = 12 * 60_000

function codeTyped(): Promise<string> {
	return new Promise((resolve, reject) => {
		const watcher = watch(dirname(codeFile))
		const timer = setTimeout(() => {
			watcher.close()
			reject(new Error('Inco asked for the emailed code and none was typed in time'))
		}, CODE_WAIT_MS)
		const check = () => {
			if (!existsSync(codeFile)) return
			const code = readFileSync(codeFile, 'utf8').trim()
			clearTimeout(timer)
			watcher.close()
			if (/^\d{4,8}$/.test(code)) resolve(code)
			else reject(new Error('what was typed is not a code of 4 to 8 digits'))
		}
		watcher.on('change', check)
		check()
	})
}

// Base64 has no character `security -i` reads as syntax; the value goes through stdin, never an argument.
function keep(value: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = execFile('security', ['-i'], (error, _stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve()))
		child.stdin!.end(`add-generic-password -U -s ${service} -a ${account} -l "Herdr usage: Inco session" -w "${value}"\n`)
	})
}

test('sign in to the Inco console and keep the session', { timeout: CODE_WAIT_MS + 3 * 60_000 }, async ({ app, screen, browser }) => {
	const me = credentials.user(LOGIN)
	await app.open('https://platform.inco.ai/billing')
	await screen.getByLabel('Email address').fill(me.username)
	await screen.getByLabel('Password', { exact: true }).fill(me.password)
	await screen.getByRole('button', 'Continue', { exact: true }).tap()
	await screen.getByText('Sign in to Inco Platform').waitFor({ state: 'hidden', timeout: 30_000 })
	if (await screen.getByText('Check your email').isVisible()) {
		// Clerk's code field only takes real key presses, and submits by itself on the last digit.
		await screen.getByRole('textbox', 'Enter verification code').pressSequentially(await codeTyped(), { delay: 60 })
	}
	// The console's own page proves the sign-in before anything is kept.
	// The label is on the page twice once signed in; either one proves it.
	await screen.getByText('Credit balance').nth(0).waitFor({ timeout: 45_000 })
	const cookies = await browser.cookies()
	const jar = cookies
		.filter((cookie) => /(^|\.)inco\.ai$/.test(cookie.domain) && /^__(client|session|refresh)/.test(cookie.name))
		.map((cookie) => ({ name: cookie.name, value: cookie.value, domain: cookie.domain }))
	if (!jar.some((cookie) => cookie.name === '__client')) throw new Error('the signed-in browser holds no __client cookie to keep')
	await keep(Buffer.from(JSON.stringify(jar)).toString('base64'))
})
