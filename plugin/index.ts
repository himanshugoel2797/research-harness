// Research harness plugin — global, no marker file.
//
// Adds a `research` primary agent (select it like `build`/`plan`), a set of
// restricted subagents, skills, and enforcement tools/hooks. Ordinary OpenCode
// use is unaffected: `build`/`plan` and their defaults are untouched.

import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

import { Plugin } from "@opencode/plugin"

import { loadConfig } from "./config"
import { registerHooks } from "./hooks"
import { registerAutoApprover, registerCompletionGate } from "./permissions"
import { permissionsFor, DOMAIN_SKILLS, looksLikeSrw } from "./roles"
import { registerTools } from "./tools"

const HERE = import.meta.dir

// Skills advertised to the model (loaded on demand). The method also lives in
// the `research` agent's system prompt, so it works even without a skill load.
const AUTOINVOKE_SKILLS = new Set(["research-loop", "validation"])

function parseFrontmatter(text: string): { data: Record<string, string>; body: string } {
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

async function registerSkills(ctx: any, cfg: any) {
  const skillsDir = join(HERE, "skills")
  if (!existsSync(skillsDir)) return
  const includeDomain = cfg.skillPacks ? cfg.skillPacks.includes("srw") : looksLikeSrw(cfg.root)
  await ctx.skill.transform((editor: any) => {
    for (const dir of readdirSync(skillsDir)) {
      if (DOMAIN_SKILLS.has(dir) && !includeDomain) continue
      const skillFile = join(skillsDir, dir, "SKILL.md")
      if (!existsSync(skillFile)) continue
      const { data, body } = parseFrontmatter(readFileSync(skillFile, "utf8"))
      editor.add({
        id: dir,
        name: data.name ?? dir,
        description: data.description ?? "",
        path: skillFile,
        content: body,
        autoinvoke: AUTOINVOKE_SKILLS.has(dir),
      })
    }
  })
}

async function registerAgents(ctx: any, cfg: any) {
  const agentsDir = join(HERE, "agents")
  if (!existsSync(agentsDir)) return
  await ctx.agent.transform((editor: any) => {
    for (const file of readdirSync(agentsDir)) {
      if (!file.endsWith(".md")) continue
      const id = file.replace(/\.md$/, "")
      const { data, body } = parseFrontmatter(readFileSync(join(agentsDir, file), "utf8"))
      editor.update(id, (agent: any) => {
        agent.description = data.description ?? id
        agent.name = data.name ?? id
        const primary = data.mode === "primary"
        agent.mode = primary ? "primary" : "subagent"
        agent.system = body
        agent.hidden = false
        // subagentSteps already carries every DEFAULT_STEPS entry; 20 is the floor
        // for an unlisted agent.
        if (!primary) agent.steps = cfg.limits.subagentSteps[id] ?? 20
        const model = cfg.models[id] || cfg.models.main || ""
        if (model.includes("/")) {
          const [providerID, ...rest] = model.split("/")
          agent.model = { providerID, id: rest.join("/") }
        }
        agent.permissions = permissionsFor(id)
      })
    }
  })
}

export default Plugin.define({
  id: "research-harness",
  async setup(ctx: any) {
    const cfg = loadConfig(ctx)
    await registerSkills(ctx, cfg)
    registerTools(ctx, cfg)
    registerHooks(ctx, cfg)
    const stopApprover = registerAutoApprover(ctx, cfg)
    const stopGate = registerCompletionGate(ctx, cfg)
    await registerAgents(ctx, cfg)
    return () => {
      stopApprover?.()
      stopGate?.()
    }
  },
})
