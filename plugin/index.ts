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
import { permissionsFor } from "./roles"
import { injectedSkillBodies, parseFrontmatter, registerSkills } from "./skills"
import { registerTools } from "./tools"

const HERE = import.meta.dir

async function registerAgents(ctx: any, cfg: any) {
  const agentsDir = join(HERE, "agents")
  if (!existsSync(agentsDir)) return
  // The AUTOINVOKE skill bodies are injected into the research prompt (OpenCode only
  // *lists* skills — it never loads the body).
  const injected = injectedSkillBodies()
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
        agent.system = id === "research" && injected ? `${body}\n\n---\n\n# Auto-loaded skills\n\n${injected}` : body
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
