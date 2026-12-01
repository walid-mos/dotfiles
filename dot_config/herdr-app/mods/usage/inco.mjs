#!/usr/bin/env node
// inco.mjs: what the Inco console (platform.inco.ai) shows of the account, read without a browser.
//
//   node inco.mjs read     prints one JSON reading on stdout
//   node inco.mjs login    signs in again in the agent's browser and asks for the emailed code
//   node inco.mjs share    puts this Mac's session in Infisical, for the user's other machines
//
// Inco publishes no usage or balance API, so the console's own pages are read with the session a sign-in left.
// The console is a Clerk-protected app: a request with only the long-lived client cookie is answered by a redirect
// chain (Clerk's handshake) that hands out a fresh short session, so the chain is followed with the cookies each hop
// gives back.
//
// One sign-in serves every machine of the user. The session lives in their Infisical (core vault, VAULT_PATH), and
// each Mac holds a copy in its login Keychain (item SERVICE), which is what a reading uses: Infisical is asked only
// when this Mac has no copy or the console refuses it, and written when a sign-in or the console changes the session.
// Both need the Infisical CLI logged in as the user, and the Keychain needs a GUI login session (it is locked over
// plain SSH).
//
// A reading is in one of three states:
//   { state: "ready", ... }       the console answered as the signed-in account
//   { state: "signed-out" }       neither this Mac nor Infisical holds a session the console accepts
//   exit 1, the cause on stderr   anything else: network, a page that no longer has what is read here
//
// Every figure is kept as the console prints it ("$35.14", "3.0B"): the page gives no finer number.
import { execFile, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'

const ORIGIN = 'https://platform.inco.ai'
const SERVICE = 'herdr-usage-inco'
const ACCOUNT = 'cookies'
// The cookies that last: the client and its refresh token. The rest (the minute-long session, load balancer, bot
// check, one-hop handshake) is given again by each walk.
const KEPT = /^__(client|refresh)/
// Where the session lives in the user's Infisical (see the `infisical` skill); core.env names the instance and vault.
const CORE_ENV = join(homedir(), '.config/infisical/core.env')
const VAULT_ENV = 'main'
const VAULT_PATH = '/tools/inco-console'
const SECRET = 'INCO_CONSOLE_SESSION'
const MAX_HOPS = 6
const AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
// The pinned browser tooling and e2e's project root (see the `web` skill): the sign-in runs there.
const TOOLING = join(homedir(), '.config/pi/pi-vendor/packages/web-tools/node_modules')
const E2E_ROOT = join(homedir(), '.local/state/e2e')
const HERE = dirname(fileURLToPath(import.meta.url))

function security(args, input) {
	return new Promise((resolve, reject) => {
		const child = execFile('security', args, { encoding: 'utf8' }, (error, stdout, stderr) =>
			error ? reject(Object.assign(new Error(stderr.trim() || error.message), { code: error.code })) : resolve(stdout),
		)
		if (input !== undefined) child.stdin.end(input)
	})
}

/** The kept jar, or null when no sign-in ever kept one. */
async function keptJar() {
	let raw
	try {
		raw = await security(['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'])
	} catch (error) {
		if (error.code === 44) return null // security's "item not found"
		throw new Error(`the Keychain item ${SERVICE} could not be read: ${error.message}`)
	}
	return JSON.parse(Buffer.from(raw.trim(), 'base64').toString())
}

/** A jar as it is stored: its lasting cookies in a fixed order, so two jars holding the same session compare equal. */
const stored = (jar) =>
	Buffer.from(JSON.stringify(jar.filter((c) => KEPT.test(c.name)).map(({ name, value, domain }) => ({ name, value, domain })).sort((a, b) => `${a.name} ${a.domain}`.localeCompare(`${b.name} ${b.domain}`)))).toString('base64')

/** Base64 has no character `security -i` would read as syntax; the value goes through stdin, never an argument. */
async function keep(jar) {
	await security(['-i'], `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -l "Herdr usage: Inco session" -w "${stored(jar)}"\n`)
}

function infisical(args) {
	const core = Object.fromEntries([...readFileSync(CORE_ENV, 'utf8').matchAll(/^(\w+)=(.*)$/gm)].map((m) => [m[1], m[2]]))
	if (!core.INFISICAL_DOMAIN || !core.INFISICAL_CORE_ID) throw new Error(`${CORE_ENV} does not name the Infisical instance and its core vault`)
	const where = ['--domain', core.INFISICAL_DOMAIN, '--projectId', core.INFISICAL_CORE_ID, '--env', VAULT_ENV, '--path', VAULT_PATH, '--silent']
	return new Promise((resolve, reject) => {
		execFile('infisical', [...args, ...where], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, INFISICAL_DISABLE_UPDATE_CHECK: 'true' } }, (error, stdout, stderr) =>
			error ? reject(new Error(`Infisical could not be reached for the Inco session (is \`infisical login\` done on this Mac?): ${(stderr.trim() || error.message).slice(0, 300)}`)) : resolve(stdout),
		)
	})
}

/** The session every machine shares, or null when no sign-in ever put one in Infisical. */
async function sharedJar() {
	const raw = (await infisical(['secrets', 'get', SECRET, '--plain'])).trim()
	if (!raw) return null
	if (!/^[A-Za-z0-9+/=]+$/.test(raw)) throw new Error(`${SECRET} in Infisical is not a kept session`)
	return JSON.parse(Buffer.from(raw, 'base64').toString())
}

/** Infisical reads a value from a file, never from an argument; the file is private and gone when this returns. */
async function share(jar) {
	const private_ = mkdtempSync(join(tmpdir(), 'inco-session-'))
	try {
		const file = join(private_, 'value')
		writeFileSync(file, stored(jar), { mode: 0o600 })
		await infisical(['secrets', 'set', `${SECRET}=@${file}`])
	} finally {
		rmSync(private_, { recursive: true, force: true })
	}
}

const bare = (domain) => domain.replace(/^\./, '')
const sentTo = (cookie, host) => host === bare(cookie.domain) || host.endsWith(`.${bare(cookie.domain)}`)

function withResponseCookies(jar, host, setCookies) {
	let next = jar
	for (const line of setCookies) {
		const [pair, ...attributes] = line.split(';')
		const at = pair.indexOf('=')
		if (at < 1) continue
		const name = pair.slice(0, at).trim()
		const domain = attributes.map((a) => a.trim()).find((a) => /^domain=/i.test(a))?.slice(7) ?? host
		next = next.filter((c) => !(c.name === name && bare(c.domain) === bare(domain)))
		next.push({ name, value: pair.slice(at + 1), domain })
	}
	return next
}

/** One console page as the signed-in account: its HTML and the jar after the walk, or null when signed out. */
async function page(path, jar) {
	let url = `${ORIGIN}${path}`
	for (let hop = 0; hop < MAX_HOPS; hop++) {
		const { hostname, pathname } = new URL(url)
		if (pathname.startsWith('/sign-in')) return null
		const cookie = jar.filter((c) => sentTo(c, hostname)).map((c) => `${c.name}=${c.value}`).join('; ')
		// Clerk answers a handshake only to a document request.
		const response = await fetch(url, { redirect: 'manual', headers: { accept: 'text/html', cookie, 'user-agent': AGENT }, signal: AbortSignal.timeout(20_000) })
		jar = withResponseCookies(jar, hostname, response.headers.getSetCookie())
		if (response.status === 200) return { html: await response.text(), jar }
		const location = response.headers.get('location')
		if (!location) throw new Error(`${url} answered ${response.status} without a redirect`)
		url = new URL(location, url).toString()
	}
	throw new Error(`${path} still redirects after ${MAX_HOPS} hops`)
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&#39;': "'", '&#160;': ' ', '&nbsp;': ' ' }

/** The page's visible text, one node per line. */
function lines(html) {
	return html
		.replace(/<(script|style)[\s\S]*?<\/\1>/g, '')
		.replace(/<[^>]+>/g, '\n')
		.replace(/&(amp|lt|gt|quot|nbsp|#x27|#39|#160);/g, (entity) => ENTITIES[entity])
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
}

const MONEY = /^\$[\d,]+(\.\d+)?$/
const COUNT = /^[\d,.]+[KMB]?$/
const DELTA = /^[+-][\d.]+%$/
const number = (text) => Number(text.replace(/[$,]/g, '').replace(/[KMB]$/, '')) * ({ K: 1e3, M: 1e6, B: 1e9 }[text.at(-1)] ?? 1)

/** A stat tile: its label, an optional change against the previous range, then its value. */
function tile(text, label, value) {
	for (let i = text.indexOf(label); i >= 0; i = text.indexOf(label, i + 1)) {
		const delta = DELTA.test(text[i + 1] ?? '') ? text[i + 1] : null
		const shown = text[i + (delta ? 2 : 1)]
		if (shown && value.test(shown)) return { value: shown, delta }
	}
	return null
}
const after = (text, label, value) => {
	const shown = text[text.indexOf(label) + 1]
	return text.includes(label) && shown && value.test(shown) ? shown : null
}

function usage(text) {
	const spend = tile(text, 'Spend', MONEY)
	if (!spend) throw new Error('the Usage page no longer shows a Spend tile where it is read')
	const range = text[text.indexOf('Range') + 1]
	const previous = text.find((line) => /^Previous .*: \$/.test(line))?.split(': ')[1] ?? null
	const models = []
	for (let i = text.indexOf('By model'); i >= 0 && i < text.length - 3; i++) {
		if (MONEY.test(text[i + 1]) && text[i + 2] === '·' && /%$/.test(text[i + 3])) models.push({ name: text[i], spend: text[i + 1], share: text[i + 3] })
	}
	return {
		range: text.includes('Range') ? range : null,
		spend: { ...spend, previous },
		requests: tile(text, 'Requests', COUNT),
		input: tile(text, 'Input tokens', COUNT),
		output: tile(text, 'Output tokens', COUNT),
		cacheHit: after(text, 'Cache hit rate', /^\d+%$/),
		models,
	}
}

function limits(text) {
	const at = text.indexOf('Monthly spend limit')
	if (at < 0) throw new Error('the Limits page no longer shows the monthly spend limit where it is read')
	const window = text.slice(at, at + 12)
	const spent = window.find((line) => MONEY.test(line)) ?? null
	// "spent · no limit", or the limit's own amount.
	const limit = window.find((line) => /^spent · /.test(line))?.slice('spent · '.length) ?? null
	const resets = window.find((line) => /^Resets /.test(line)) ?? null
	// The per-minute limits: "<busiest> / <limit>" under a metric's name, within a model and a tier.
	const METRICS = ['Requests', 'Input tokens', 'Output tokens']
	let busiest = null
	let model = null
	const start = text.indexOf('Rate limits')
	for (let i = start; i >= 0 && i < text.length - 3; i++) {
		if (/^[a-z0-9][a-z0-9.-]*$/.test(text[i]) && text[i].includes('-')) model = text[i - 1]
		if (!METRICS.includes(text[i]) || text[i + 2] !== '/' || !COUNT.test(text[i + 1]) || !COUNT.test(text[i + 3])) continue
		const share = number(text[i + 3]) > 0 ? (number(text[i + 1]) / number(text[i + 3])) * 100 : 0
		if (model && (!busiest || share > busiest.share)) busiest = { model, metric: text[i], used: text[i + 1], limit: text[i + 3], share }
	}
	return { month: { spent, limit, resets }, busiest }
}

function billing(text) {
	const balance = after(text, 'Credit balance', MONEY)
	if (!balance) throw new Error('the Billing page no longer shows the credit balance where it is read')
	const recharge = text[text.indexOf('Auto-recharge') + 1]
	const history = text.indexOf('Invoice history')
	let purchase = null
	for (let i = history; i >= 0 && i < text.length - 3 && !purchase; i++) {
		if (/^\d{4}-\d{2}-\d{2}$/.test(text[i]) && /^[+-]\$/.test(text[i + 3])) purchase = { date: text[i], type: text[i + 1], amount: text[i + 3] }
	}
	return { balance, autoRecharge: text.includes('Auto-recharge') ? recharge.split('.')[0] : null, purchase }
}

/** The console's pages read with a jar, and the jar after the walks; null when the console refuses the jar. */
async function pagesWith(jar) {
	const pages = {}
	for (const path of ['/usage', '/limits', '/billing']) {
		const got = await page(path, jar)
		if (!got) return null
		jar = got.jar
		pages[path] = lines(got.html)
	}
	return { pages, jar }
}

async function read() {
	const local = await keptJar()
	let got = local && (await pagesWith(local))
	if (got) {
		// The console replaced a lasting cookie: every machine gets the new one.
		if (stored(got.jar) !== stored(local)) {
			await keep(got.jar)
			await share(got.jar)
		}
	} else {
		// This Mac has no session, or a dead one: another machine may have signed in since.
		const shared = await sharedJar()
		if (!shared || (local && stored(shared) === stored(local))) return { state: 'signed-out' }
		got = await pagesWith(shared)
		if (!got) return { state: 'signed-out' }
		await keep(got.jar)
		if (stored(got.jar) !== stored(shared)) await share(got.jar)
		console.error('inco: this Mac took the session kept in Infisical')
	}
	const { pages } = got
	return { state: 'ready', ...billing(pages['/billing']), ...limits(pages['/limits']), usage: usage(pages['/usage']) }
}

/** Puts this Mac's session in Infisical, where the user's other machines take it. */
async function publish() {
	const jar = await keptJar()
	if (!jar) throw new Error('this Mac keeps no Inco session to share: sign in first')
	await keep(jar)
	await share(jar)
}

/** Signs in through e2e in the shared Chromium with the agent's Bitwarden login; the run keeps the jar in the
 *  Keychain itself, and it is shared from there. */
async function login() {
	const tests = join(E2E_ROOT, 'tests/inco')
	mkdirSync(tests, { recursive: true })
	// e2e only runs tests inside its project root, and does not collect a test that is a symbolic link: the test is
	// copied there at each sign-in. It resolves `e2e` from its own directory, hence the link to the tooling.
	const test = join(tests, 'login.e2e.ts')
	rmSync(test, { force: true })
	copyFileSync(join(HERE, 'inco-login.e2e.ts'), test)
	if (!existsSync(join(tests, 'node_modules'))) symlinkSync(TOOLING, join(tests, 'node_modules'))
	const private_ = mkdtempSync(join(tmpdir(), 'inco-login-'))
	const codeFile = join(private_, 'code')
	const prompt = createInterface({ input: process.stdin, output: process.stdout })
	try {
		const run = spawn(join(TOOLING, '.bin/e2e'), ['run', 'tests/inco/login.e2e.ts', '--target', 'chromium', '--output', 'inco-login-out'], {
			cwd: E2E_ROOT,
			env: { ...process.env, INCO_CODE_FILE: codeFile, INCO_KEYCHAIN_SERVICE: SERVICE, INCO_KEYCHAIN_ACCOUNT: ACCOUNT, E2E_TELEMETRY_DISABLED: '1' },
			stdio: ['ignore', 'inherit', 'inherit'],
		})
		const ended = new Promise((resolve) => run.on('exit', resolve))
		console.log('Signing in to platform.inco.ai. If Inco emails a code, type it here and press Enter (it is not needed when the sign-in finishes by itself).')
		const typed = prompt.question('Code: ').then((code) => writeFileSync(codeFile, `${code.trim()}\n`, { mode: 0o600 }), () => undefined)
		const code = await ended
		prompt.close()
		await typed
		if (code !== 0) throw new Error(`the sign-in run failed with exit ${code}; its trace is under ${E2E_ROOT}/inco-login-out`)
		await publish()
		console.log('Signed in: the session is kept on this Mac and in Infisical for the others.')
	} finally {
		prompt.close()
		rmSync(private_, { recursive: true, force: true })
	}
}

const command = process.argv[2]
try {
	if (command === 'read') console.log(JSON.stringify(await read()))
	else if (command === 'login') await login()
	else if (command === 'share') await publish()
	else {
		console.error('usage: node inco.mjs read|login|share')
		process.exit(2)
	}
} catch (error) {
	console.error(`inco: ${error.message}`)
	process.exit(1)
}
