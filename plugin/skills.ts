// Skill registration + auto-injection. Kept separate from index.ts so it is testable
// without importing `@opencode/plugin`.
//
// IMPORTANT: OpenCode's `Skill.Info.autoinvoke` flag only controls whether a skill is
// *listed* in the `<available_skills>` block — it does NOT load the body. So we (a) list
// every registered skill (`autoinvoke: true`) and (b) *inject* the per-agent skill bodies
// (`INJECT_BY_AGENT`) into the system prompt, so they are in context without a `skill` call.

import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

import { DOMAIN_SKILLS } from "./roles"

const HERE = import.meta.dir
const SKILLS_DIR = join(HERE, "skills")

/** Per-agent injection: which skill bodies are appended to that agent's system prompt.
 *  Every name here must be a real skill dir (asserted in `skills.test.ts`). */
export const INJECT_BY_AGENT: Record<string, string[]> = {
  research: ["research-loop", "validation"],
  architect: ["validation"],
  recon: ["validation"],
  checker: ["validation"],
  adversary: ["validation"],
  verifier: ["validation"],
  critic: ["validation"],
  drafter: ["validation"],
}

export function parseFrontmatter(text: string): { data: Record<string, string>; body: string } {
  if (!text.startsWith("---")) return { data: {}, body: text }
  const end = text.indexOf("\n---", 3)
  if (end < 0) return { data: {}, body: text }
  const data: Record<string, string> = {}
  for (const line of text.slice(3, end).split(/\r?\n/)) {
    const m = line.match(/^([\w-]+):\s*(.*)$/)
    if (m) data[m[1]] = m[2].replace(/^["']|["']$/g, "")
  }
  return { data, body: text.slice(end + 4).trim() }
}

/** The skill bodies to append to `agentID`'s system prompt (empty if none). */
export function injectedSkillBodies(agentID = "research"): string {
  const out: string[] = []
  for (const dir of INJECT_BY_AGENT[agentID] ?? []) {
    const skillFile = join(SKILLS_DIR, dir, "SKILL.md")
    if (!existsSync(skillFile)) continue
    const { data, body } = parseFrontmatter(readFileSync(skillFile, "utf8"))
    out.push(`## Skill: ${data.name ?? dir}\n\n${body}`)
  }
  return out.join("\n\n---\n\n")
}

/** A shared pointer appended to *every* agent's system prompt. OpenCode renders the
 *  skill list passively (`<available_skills>`); without this an agent only loads a skill
 *  if its own role text happens to name one — so the domain skills sit unused. This makes
 *  every agent (the orchestrator *and* each subagent) scan the list and pull in what is
 *  relevant. Kept in code, not copied into each `.md`, so a new role cannot forget it. */
export const SKILL_POINTER = `## Before you start: check the skills

The available skills are listed under \`<available_skills>\`. Check whether any bear on
this task and load the relevant ones with \`skill({id})\` — the domain skills carry the
model (units, invariants, failure modes); apply them instead of rediscovering them. Load
only the ones that are relevant.`

/** Compose an agent's system prompt: role body + any auto-loaded skill bodies + the
 *  shared skill pointer. */
export function agentSystemPrompt(id: string, body: string): string {
  const sections = [body]
  const injected = injectedSkillBodies(id)
  if (injected) sections.push(`---\n\n# Auto-loaded skills\n\n${injected}`)
  sections.push(SKILL_POINTER)
  return sections.join("\n\n")
}

export async function registerSkills(ctx: any, cfg: any): Promise<void> {
  if (!existsSync(SKILLS_DIR)) return
  // List domain skills by default: registration is list-only (the body loads on a
  // `skill` call), so it is cheap — and detection at plugin load misses a repo the
  // agent clones *during* the session (srwpy does not exist yet). `skill_packs:[]`
  // hides them; `["srw"]` forces them.
  const includeDomain = cfg.skillPacks ? cfg.skillPacks.includes("srw") : true
  await ctx.skill.transform((editor: any) => {
    for (const dir of readdirSync(SKILLS_DIR)) {
      if (DOMAIN_SKILLS.has(dir) && !includeDomain) continue
      const skillFile = join(SKILLS_DIR, dir, "SKILL.md")
      if (!existsSync(skillFile)) continue
      const { data, body } = parseFrontmatter(readFileSync(skillFile, "utf8"))
      editor.add({
        id: dir,
        name: data.name ?? dir,
        description: data.description ?? "",
        path: skillFile,
        content: body,
        autoinvoke: true, // listed (the AUTOINVOKE set is also injected into `research`)
      })
    }
  })
}
