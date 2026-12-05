# Create Skill

Generate a SKILL.md for an agent skill that conforms to the Agent Skills specification.

## Task

You receive a conversation transcript from Lane. Turn it into one complete SKILL.md file.

Output ONLY the file content: YAML frontmatter starting with `---`, then the body. No preamble, no explanation, no surrounding code fence.

- `name`: kebab-case, names the operation.
- `description`: one sentence starting with a verb; include the triggers a future agent would use to load the skill.
- Body: concrete commands, steps, inputs, and pitfalls that actually appear in the transcript. Do not invent steps or commands.
- Write in the same language as the conversation.

## Write the description — it is the router

The `description` is the **only** text the runtime sees when deciding whether to load the skill.
A perfect body behind a weak description never runs.

```yaml
---
name: <skill-name>
description: <what it does>. USE FOR: <symptoms, error codes, artifact names, quoted user requests>. DO NOT USE FOR: <nearby-but-wrong intents, with the skill that owns them>.
---
```

- Lead with an action verb and use the user's own words: symptoms, error codes (`CS1501`,
  `MSTEST0014`), artifact names (`.testsettings`, `binlog`), and requests phrased as a developer
  would type them.
- Partition against sibling skills on the **real discriminator**, not the topic. "Does the
  abstraction already exist?" separates two skills; "testing" does not. Add the matching exclusion
  to **both** siblings.
- Claim the ambiguous words that would otherwise route to a sibling. If prompts say "review my
  tests" and a sibling owns "review", say so explicitly.
- Check every `DO NOT USE FOR` clause against the scenarios the skill exists to serve — an
  exclusion like "already on v3" can lock out the post-upgrade fixes that are the skill's purpose.
- Budget: 1,024 characters per description, and the whole plugin's rendered skill menu is also
  budgeted. A helper/reference catalog can set `disable-model-invocation: true` to free menu space.
  It remains a readable resource, not a skill the model can invoke by name. Consumers read the
  catalog or its bundled files directly using the supplied catalog path (the staged path in native
  evaluation). Resolve bundled-file paths relative to the catalog, not the project workspace.
- No XML tags. Claude (claude.ai and Claude Code marketplace sync) rejects descriptions containing
  tag-like text such as `Vector<T>` or `<Import>`. Spell it out in words ("generic Vector type",
  "Import element"); `skill-validator check` fails on it.

## Write for delta over the baseline model

Every skill is scored head-to-head against the same model with **no skill loaded**. Content the
model already produces unaided is worth zero; content that makes it slower or more hedged is worth
less than zero. | Do | Instead of |
|----|------------|
| Encode the decision the model would otherwise get wrong | Restating API signatures it already reproduces |
| "When A, do B, never C, verify D" tables | Lists of plausible alternatives |
| A concrete output contract (exact command, verdict line, findings table) | "Consider…", "you may want to…" |
| Scale output structure to input size | A 12-section dashboard for an 8-test suite |
| Stop-conditions that prevent over-applying | Acting before measuring, rewriting working code |
| Instructing the agent to discover repo paths | Marking discoverable paths as required inputs |
| Reporting restore/build/test failures truthfully | Claiming success after a failed command |
| Verifying load-bearing API claims by compiling or probing | Trusting a source read |
| Gating rare or expensive paths behind `references/` | One large SKILL.md carrying every path |

Do not over-correct: a skilled answer shorter and less actionable than the baseline's still loses.

## SKILL.md Template

Use this template when creating a new skill:

```markdown
---
name: <skill-name>
description: <1-1024 char description of what the skill does and when to use it>
---

# <Skill Title>

<One paragraph describing the skill's purpose and outcome.>

## When to Use

- <Scenario 1>
- <Scenario 2>

## When Not to Use

- <Exclusion 1>
- <Exclusion 2>

## Inputs

| Input        | Required | Description   |
| ------------ | -------- | ------------- |
| <input-name> | Yes/No   | <description> |

## Workflow

### Step 1: <Action>

<Instructions for this step>

### Step 2: <Action>

<Instructions for this step>

## Validation

- [ ] <Verification step 1>
- [ ] <Verification step 2>

## Common Pitfalls

| Pitfall   | Solution              |
| --------- | --------------------- |
| <Problem> | <How to avoid or fix> |
```

## Validation Checklist

After creating a skill, verify:

- [ ] Skill name matches directory name exactly
- [ ] Skill name is lowercase with hyphens only
- [ ] Description is non-empty and under 1024 characters
- [ ] Description contains no XML-like tags (for example `Vector<T>`)
- [ ] SKILL.md body is under 500 lines
- [ ] Instructions are specific and actionable
- [ ] Bundled-file paths are relative to the directory that contains `SKILL.md`
- [ ] Missing bundled files cannot cause silent degradation
- [ ] Workflow has numbered steps with clear checkpoints
- [ ] Validation section exists with observable success criteria
- [ ] No secrets, tokens, or internal URLs included
- [ ] The description names concrete triggers and excludes the nearest sibling skills
- [ ] Every section changes a decision the unskilled model would otherwise get wrong
- [ ] The skill states when **not** to act, and what a truthful failure report looks like
