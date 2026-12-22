#!/usr/bin/env bun
// The OAuth `resource` value of an MCP login, its code exchange and its refresh, against a local server.
// bun scripts/e2e-mcp-oauth-resource.ts [--source <repo>]
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const flag = process.argv.indexOf('--source')
const source = flag < 0 ? resolve(import.meta.dir, '..') : resolve(process.argv[flag + 1]!)
const dir = mkdtempSync(join(tmpdir(), 'noa-mcp-oauth-'))
const config = join(dir, 'config')
for (const path of [config, join(dir, 'bin')]) mkdirSync(path)
// No keychain: credentials go to a file in the scratch config folder.
writeFileSync(join(dir, 'bin', 'security'), '#!/bin/sh\nexit 1\n')
chmodSync(join(dir, 'bin', 'security'), 0o755)
Object.assign(process.env, { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, HOME: dir, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_PRODUCT_DIR: config, NODE_ENV: 'test' })

let advertised: string | undefined
// How the metadata lookup misbehaves, for how many more requests, and how many it got.
let broken: '503' | 'drop' | 'html' | undefined
let brokenFor = 0
let lookups = 0
let seen: Record<string, string | null> = {}
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const url = new URL(req.url!, origin)
  const json = (status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
  if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
    lookups++
    if (brokenFor > 0) {
      brokenFor--
      if (broken === 'drop') return void req.socket.destroy()
      if (broken === '503') return json(503, {})
      res.writeHead(200, { 'content-type': 'text/html' })
      return void res.end('<html></html>')
    }
    return advertised ? json(200, { resource: advertised, authorization_servers: [origin] }) : json(404, {})
  }
  if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
    return json(200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`,
      response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] })
  }
  if (url.pathname === '/register') return json(201, { ...JSON.parse(body), client_id: 'fixture-client' })
  if (url.pathname === '/token') {
    const form = new URLSearchParams(body)
    seen[form.get('grant_type')!] = form.get('resource')
    return json(200, { access_token: ['fixture', 'access'].join('-'), refresh_token: ['fixture', 'refresh'].join('-'), token_type: 'Bearer', expires_in: 1 })
  }
  json(404, {})
})
await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

const { enableConfigs } = await import(join(source, 'src/utils/config.ts'))
enableConfigs()
const { ClaudeAuthProvider, performMCPOAuthFlow } = await import(join(source, 'src/services/mcp/auth.ts'))
const { getSecureStorage } = await import(join(source, 'src/utils/secureStorage/index.ts'))

let failed = false
for (const [name, path, resource] of [
  ['bare origin', '', origin],
  ['bare origin, slash advertised', '', `${origin}/`],
  ['path', '/mcp', `${origin}/mcp`],
  ['origin advertised for a path', '/mcp', origin],
  ['nothing advertised', '', undefined],
] as const) {
  try {
    advertised = resource
    seen = {}
    const server = { type: 'http', url: origin + path }
    await performMCPOAuthFlow(name, server, async (link: string) => {
      const url = new URL(link)
      seen.authorize = url.searchParams.get('resource')
      await fetch(`${url.searchParams.get('redirect_uri')}?code=fixture&state=${url.searchParams.get('state')}`)
    }, undefined, { skipBrowserOpen: true })
    assert.ok(existsSync(join(config, '.credentials.json')), 'credentials did not go to the scratch folder')
    const refresh = async () => {
      delete seen.refresh_token
      assert.ok(await new ClaudeAuthProvider(name, server).refreshAuthorization(['fixture', 'refresh'].join('-')), 'refresh failed')
      return seen.refresh_token
    }
    const expected = resource ?? null
    assert.deepEqual([seen.authorize, seen.authorization_code, await refresh()], [expected, expected, expected])
    // A login saved before the value was recorded.
    const data = getSecureStorage().read()
    for (const entry of Object.values(data.mcpOAuth) as { discoveryState?: { resource?: string } }[]) delete entry.discoveryState?.resource
    getSecureStorage().update(data)
    assert.equal(await refresh(), expected, 'refresh of an older login')
    console.log(`PASS ${name}`)
  } catch (error) {
    failed = true
    console.log(`FAIL ${name}: ${String((error as Error).message).replaceAll('\n', ' ')}`)
  }
}
// Logins saved before the value was recorded, while the metadata cannot be read.
for (const [name, how, times, expected] of [
  ['lookup fails once with 503', '503', 1, origin],
  ['lookup connection drops', 'drop', 2, origin],
  ['lookup always fails', '503', Infinity, null],
  ['lookup returns a web page', 'html', Infinity, null],
] as const) {
  try {
    advertised = origin
    brokenFor = 0
    const server = { type: 'http', url: origin }
    await performMCPOAuthFlow(name, server, async (link: string) => {
      const url = new URL(link)
      await fetch(`${url.searchParams.get('redirect_uri')}?code=fixture&state=${url.searchParams.get('state')}`)
    }, undefined, { skipBrowserOpen: true })
    const data = getSecureStorage().read()
    for (const entry of Object.values(data.mcpOAuth) as { discoveryState?: { resource?: string } }[]) delete entry.discoveryState?.resource
    getSecureStorage().update(data)
    const refresh = async () => {
      seen = {}
      lookups = 0
      assert.ok(await new ClaudeAuthProvider(name, server).refreshAuthorization(['fixture', 'refresh'].join('-')), 'refresh failed')
      return seen.refresh_token
    }
    broken = how
    brokenFor = times
    assert.equal(await refresh(), expected)
    assert.ok(lookups > 0, 'the metadata was never looked up')
    if (expected) {
      assert.equal(await refresh(), expected, 'second refresh')
      assert.equal(lookups, 0, 'the value was not saved')
    }
    console.log(`PASS ${name}`)
  } catch (error) {
    failed = true
    console.log(`FAIL ${name}: ${String((error as Error).message).replaceAll('\n', ' ')}`)
  }
}
server.close()
server.closeAllConnections()
rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
