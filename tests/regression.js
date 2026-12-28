"use strict";
const h = require("./reg/harness");

const SUITES = {
  core_render: require("./reg/core_render"),
  sync_storage: require("./reg/sync_storage"),
  gen_queue: require("./reg/gen_queue"),
  arch_guards: require("./reg/arch_guards"),
};

(async () => {
  const suiteArg = process.argv.find((a) => a.startsWith("--suite="));
  const selected = suiteArg ? suiteArg.slice("--suite=".length).split(",").map((s) => s.trim()).filter(Boolean) : Object.keys(SUITES);
  for (const name of selected) {
    if (!SUITES[name]) {
      console.error("未知測試套件:", name, "可用:", Object.keys(SUITES).join(", "));
      process.exit(1);
    }
  }

  console.log("=== X-Study 永久回歸測試 (tests/regression.js" + (suiteArg ? " --suite=" + selected.join(",") : "") + ") ===");
  for (const name of selected) {
    await SUITES[name](h);
  }

  const { passed, failed } = h.getStats();
  console.log(`\n=== 回歸驗收結果：${passed}/${passed + failed} 通過 ===`);
  if (failed > 0) process.exit(1);
})();
