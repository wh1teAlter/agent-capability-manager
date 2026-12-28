import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'

export function temp() {
  const root = mkdtempSync(join(tmpdir(), 'acm-'))
  const home = join(root, 'isolated home')
  mkdirSync(home)
  return { root, home, clean: () => rmSync(root, { recursive: true, force: true }) }
}

export function put(home: string, file: string, value: unknown) {
  const path = join(home, file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value))
}

export function link(home: string, from: string, to: string) {
  const target = join(home, from)
  mkdirSync(dirname(target), { recursive: true })
  symlinkSync(relative(dirname(target), join(home, to)) || '.', target)
}

export const markdown = (name: string, body = 'Sample instructions') =>
  `---\nname: ${name}\ndescription: Local sample\n---\n${body}\n`
export const library = '.config/magpie/library/skills'
export const marker = 'ACM_PRIVATE_FIXTURE_CANARY'

export function populate(home: string) {
  const local = { args: [marker], command: marker, env: { PRIVATE: marker } }
  const remote = { headers: { Cookie: marker }, url: 'https://invalid.example/?q=' + marker }
  put(home, '.config/magpie/library.json', {
    skillRouter: true, mcpHub: true,
    skills: [
      { name: 'outline', agents: ['claude', 'codex'], source: { dir: marker } },
      { name: 'checklist', agents: ['codex', 'claude'], router: 'direct' },
      { name: 'calendar', agents: ['agy', 'antigravity'], router: 'direct' },
    ],
    mcp: [{ name: 'catalog', agents: ['claude', 'codex'], transport: 'stdio', ...local }],
  })
  for (const name of ['outline', 'checklist']) put(home, `${library}/${name}/SKILL.md`, markdown(name, marker))
  put(home, '.agents/skills/calendar/SKILL.md', markdown('calendar'))
  link(home, library + '/calendar', '.agents/skills/calendar')
  for (const client of ['claude', 'codex']) {
    const skills = `.${client}/skills`
    const route = '.config/magpie/skill-router/' + client
    const ref = `~/${skills}/magpie-skills/.skills/outline/SKILL.md`
    put(home, route + '/SKILL.md', markdown('magpie-skills', ref))
    link(home, route + '/.skills/outline', library + '/outline')
    link(home, skills + '/magpie-skills', route)
    link(home, skills + '/checklist', library + '/checklist')
    const stub = `---\ndisable-model-invocation: true\n---\nRead ${ref}\n`
    if (client === 'claude') put(home, '.claude/commands/outline.md', stub)
    else {
      put(home, route + '-slash/outline/SKILL.md', stub)
      link(home, skills + '/outline', route + '-slash/outline')
    }
  }
  put(home, '.claude/commands/work/brief.md', marker)
  put(home, '.codex/skills/.system/guide/SKILL.md', markdown('guide'))
  put(home, '.gemini/config/skills.json', {
    entries: [{ path: '~/.claude/skills', include_only: ['magpie-skills'] }],
  })
  put(home, '.claude.json', {
    history: [marker], projects: { [marker]: { mcpServers: { ignored: local } } },
    mcpServers: { magpie: { type: 'http', ...remote } },
  })
  put(home, '.codex/config.toml', `[mcp_servers.magpie]
command = "${marker}"
args = ["${marker}"]
[mcp_servers.magpie.env]
PRIVATE = "${marker}"
[mcp_servers."local.tools"]
command = "${marker}"
enabled = false
`)
  put(home, '.gemini/config/mcp_config.json', {
    mcpServers: { reference: { type: 'stdio', ...local } },
  })
}
