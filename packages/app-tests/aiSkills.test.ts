import { strict as assert } from "node:assert";
import { test } from "vitest";
import type { AiAction } from "../../apps/desktop/src/lib/ai/ai.ts";
import { AI_SKILL_DEFINITIONS, aiSkillForAction } from "../../apps/desktop/src/lib/ai/aiSkills.ts";

const actions: AiAction[] = [
  "general",
  "generate",
  "explain",
  "optimize",
  "fix",
  "convert",
  "sampleData",
  "query",
  "exploreSchema",
  "executeAndExplain",
];

test("defines one internal AI skill per assistant action", () => {
  assert.deepEqual(AI_SKILL_DEFINITIONS.map((skill) => skill.action).sort(), [...actions].sort());

  for (const action of actions) {
    const skill = aiSkillForAction(action);

    assert.equal(skill.action, action);
    assert.match(skill.id, /^[a-z][a-z0-9_]*$/);

    assert.ok(skill.title.en);
    assert.doesNotMatch(JSON.stringify(skill), /\p{Script=Han}/u);
    // general skill has empty contextNeeds, others must have at least one
    if (action !== "general") {
      assert.ok(skill.contextNeeds.length > 0);
    }

    assert.ok(skill.systemRules.en.length > 0);

    assert.ok(skill.userInstruction.en.length > 0);
  }
});

test("captures safety and output contracts for agent-ready skills", () => {
  const generate = aiSkillForAction("generate");
  assert.equal(generate.riskPolicy, "readonly_preferred");
  assert.match(generate.outputContract.en.join("\n"), /first ```sql code block/);
  assert.match(generate.systemRules.en.join("\n"), /foreign key relationships/);

  const optimize = aiSkillForAction("optimize");
  assert.equal(optimize.riskPolicy, "readonly");
  assert.deepEqual(optimize.contextNeeds, ["currentSql", "schema", "indexes", "foreignKeys"]);
  assert.match(optimize.systemRules.en.join("\n"), /index information/);
  assert.match(optimize.outputContract.en.join("\n"), /at most 3 notes/);

  const fix = aiSkillForAction("fix");
  assert.ok(fix.contextNeeds.includes("lastError"));
  assert.match(fix.outputContract.en.join("\n"), /error cause/);
});
