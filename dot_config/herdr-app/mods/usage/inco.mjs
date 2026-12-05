#!/usr/bin/env node
// inco.mjs: what the Inco console (platform.inco.ai) shows of the account, read without a browser.
//
//   node inco.mjs read     prints one JSON reading on stdout
//   node inco.mjs login    signs in again in the agent's browser and asks for the emailed code
//   node inco.mjs share    puts this Mac's session in Infisical, for the user's other machines
//
// Inco publishes no usage or balance API, so the console's own billing page and its usage export (the CSV behind
// "Export CSV") are read with the session a sign-in left.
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
// A reading is in one of these states:
//   { state: "ready", ... }       the console answered as the signed-in account
//   { state: "signed-out" }       neither this Mac nor Infisical holds a session the console accepts
//   { state: "no-vault-session", login }
//                                 the session has to be taken from Infisical or put there, and the Infisical CLI
//                                 holds no session on this Mac: `login` is the command (argv) that logs it in
//   exit 1, the cause on stderr   anything else: network, a page that no longer has what is read here
//
// The reading holds the credit balance and one entry per UTC day, oldest first, today last: the export counts by
// UTC day, and a day without a row in it had no request.
import { execFile, spawn } from 'node:child_process'
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, watch, writeFileSync } from 'node:fs'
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

const CLI_ENV = { ...process.env, INFISICAL_DISABLE_UPDATE_CHECK: 'true' }

/** A vault command is needed and the Infisical CLI holds no session on this Mac. */
class NoVaultSession extends Error {
	constructor(login) {
		super(`the Infisical CLI holds no session on this Mac: run \`${login.join(' ')}\``)
		this.login = login
	}
}

/** The command that logs the CLI in: back into the profile vault commands use here, which every other program
 *  using that profile is then signed in with too, or a first login when this Mac has no profile yet
 *  (`profile current` then exits 1). */
async function loginCommand(domain) {
	const profile = await new Promise((resolve) =>
		execFile('infisical', ['profile', 'current', '--plain'], { encoding: 'utf8', timeout: 30_000, env: CLI_ENV }, (error, stdout) => resolve(error ? '' : stdout.trim())),
	)
	return ['infisical', 'login', ...(profile ? ['--profile', profile] : []), '--domain', domain]
}

/** Whether the Infisical CLI holds a session. `login status` only reports, where a vault command run without a
 *  session opens the browser to log in and waits there: so this is asked before each of them. */
async function signedIn(domain) {
	const { error, stdout } = await new Promise((resolve) =>
		execFile('infisical', ['login', 'status', '--json', '--domain', domain], { encoding: 'utf8', timeout: 30_000, env: CLI_ENV }, (error, stdout) => resolve({ error, stdout })),
	)
	if (error) {
		// An exit code is the CLI's own answer that it can read no session; without one it did not run to its end.
		if (typeof error.code === 'number') return false
		throw new Error(`\`infisical login status\` could not be run: ${error.message}`)
	}
	const { sessions } = JSON.parse(stdout)
	if (!Array.isArray(sessions)) throw new Error('`infisical login status --json` no longer lists sessions')
	return sessions.some((session) => session.status === 'authenticated')
}

async function infisical(args) {
	const core = Object.fromEntries([...readFileSync(CORE_ENV, 'utf8').matchAll(/^(\w+)=(.*)$/gm)].map((m) => [m[1], m[2]]))
	if (!core.INFISICAL_DOMAIN || !core.INFISICAL_CORE_ID) throw new Error(`${CORE_ENV} does not name the Infisical instance and its core vault`)
	if (!(await signedIn(core.INFISICAL_DOMAIN))) throw new NoVaultSession(await loginCommand(core.INFISICAL_DOMAIN))
	const where = ['--domain', core.INFISICAL_DOMAIN, '--projectId', core.INFISICAL_CORE_ID, '--env', VAULT_ENV, '--path', VAULT_PATH, '--silent']
	return new Promise((resolve, reject) => {
		execFile('infisical', [...args, ...where], { encoding: 'utf8', timeout: 30_000, env: CLI_ENV }, (error, stdout, stderr) =>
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

/** One console page or file as the signed-in account: its body (`html`) and the jar after the walk, or null when signed out. */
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
const DAYS = 7
const EXPORT = `/api/usage/export?days=${DAYS}`
const COLUMNS = 'date,model,api_key_id,api_key_name,requests,prompt_tokens,cached_tokens,completion_tokens,cost_usd'

/** One CSV row's fields; a quoted field may hold commas and doubled quotes. */
function fields(row) {
	const out = []
	for (const match of row.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)) {
		out.push(match[1].startsWith('"') ? match[1].slice(1, -1).replaceAll('""', '"') : match[1])
		if (match[2] === '') break
	}
	return out
}

/** The export as one entry per UTC day, the last DAYS days ending today, each with its models by spend. */
function daily(csv) {
	const [header, ...rows] = csv.trim().split(/\r?\n/)
	if (header !== COLUMNS) throw new Error(`the usage export no longer has the columns read here: ${header.slice(0, 120)}`)
	const days = new Map()
	const today = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`)
	for (let back = DAYS - 1; back >= 0; back--) {
		const date = new Date(today - back * 86_400_000).toISOString().slice(0, 10)
		days.set(date, { date, spend: 0, requests: 0, input: 0, cached: 0, output: 0, models: [] })
	}
	for (const row of rows) {
		const [date, model, , , requests, input, cached, output, cost] = fields(row)
		const figures = [requests, input, cached, output, cost].map(Number)
		if (figures.some(Number.isNaN)) throw new Error(`the usage export has a row that is not figures: ${date} ${model}`)
		const day = days.get(date)
		if (!day) continue
		day.requests += figures[0]
		day.input += figures[1]
		day.cached += figures[2]
		day.output += figures[3]
		day.spend += figures[4]
		const known = day.models.find((entry) => entry.name === model)
		if (known) {
			known.requests += figures[0]
			known.spend += figures[4]
		} else day.models.push({ name: model, requests: figures[0], spend: figures[4] })
	}
	for (const day of days.values()) day.models.sort((a, b) => b.spend - a.spend)
	return [...days.values()]
}

function billing(text) {
	const shown = text[text.indexOf('Credit balance') + 1]
	if (!text.includes('Credit balance') || !shown || !MONEY.test(shown)) throw new Error('the Billing page no longer shows the credit balance where it is read')
	return { balance: Number(shown.replace(/[$,]/g, '')) }
}

/** The console's pages read with a jar, and the jar after the walks; null when the console refuses the jar. */
async function pagesWith(jar) {
	const pages = {}
	for (const path of ['/billing', EXPORT]) {
		const got = await page(path, jar)
		if (!got) return null
		jar = got.jar
		pages[path] = got.html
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
	return { state: 'ready', ...billing(lines(pages['/billing'])), days: daily(pages[EXPORT]) }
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
	// e2e opens each run in a browser without cookies, which Clerk takes for a new device and answers with an emailed
	// code. The last session's cookies, even a signed-out one's, name a device Clerk has seen: the run starts with them.
	const jarFile = join(private_, 'jar')
	const last = (await keptJar()) ?? (await sharedJar())
	writeFileSync(jarFile, JSON.stringify(last ?? []), { mode: 0o600 })
	// The run writes each step it reaches to the status file, one line each, and `code` when Inco emailed a code.
	const statusFile = join(private_, 'status')
	writeFileSync(statusFile, '', { mode: 0o600 })
	const prompt = createInterface({ input: process.stdin, output: process.stdout })
	// e2e's live display redraws the whole terminal and buries the code prompt: its output goes to a log instead.
	const log = join(E2E_ROOT, 'inco-login-out.log')
	const logFd = openSync(log, 'w')
	const asking = new AbortController()
	let shown = 0
	let asked
	const follow = () => {
		const steps = readFileSync(statusFile, 'utf8').split('\n').slice(0, -1)
		for (const step of steps.slice(shown)) {
			if (step !== 'code') console.log(step)
			else asked ??= prompt.question('Inco emailed a code. Type it and press Enter: ', { signal: asking.signal }).then(
				(code) => writeFileSync(codeFile, `${code.trim()}\n`, { mode: 0o600 }),
				(error) => { if (error.name !== 'AbortError') throw error },
			)
		}
		shown = steps.length
	}
	const watcher = watch(statusFile, follow)
	try {
		console.log(`Signing in to platform.inco.ai (the run's full output goes to ${log}).`)
		const run = spawn(join(TOOLING, '.bin/e2e'), ['run', 'tests/inco/login.e2e.ts', '--target', 'chromium', '--output', 'inco-login-out'], {
			cwd: E2E_ROOT,
			env: { ...process.env, INCO_CODE_FILE: codeFile, INCO_JAR_FILE: jarFile, INCO_STATUS_FILE: statusFile, INCO_KEYCHAIN_SERVICE: SERVICE, INCO_KEYCHAIN_ACCOUNT: ACCOUNT, E2E_TELEMETRY_DISABLED: '1' },
			stdio: ['ignore', logFd, logFd],
		})
		const code = await new Promise((resolve) => run.on('exit', resolve))
		follow()
		// A question still open when the run ends is not answered any more.
		asking.abort()
		await asked
		if (code !== 0) {
			// e2e marks the failure's cause with an arrow; the rest of the log is there for the details.
			const causes = [...new Set(readFileSync(log, 'utf8').split('\n').filter((line) => line.trim().startsWith('→')).map((line) => line.trim()))]
			throw new Error(`the sign-in failed: ${causes.join(' ') || `e2e exited with ${code}`}\nFull output: ${log}, trace under ${E2E_ROOT}/inco-login-out`)
		}
		await publish()
		console.log('Signed in: the session is kept on this Mac and in Infisical for the others.')
	} finally {
		watcher.close()
		prompt.close()
		closeSync(logFd)
		rmSync(private_, { recursive: true, force: true })
	}
}

/** A reading says how to log in to the vault it could not use; the other commands fail on it. */
function withoutVault(error) {
	if (error instanceof NoVaultSession) return { state: 'no-vault-session', login: error.login }
	throw error
}

const command = process.argv[2]
try {
	if (command === 'read') console.log(JSON.stringify(await read().catch(withoutVault)))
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
