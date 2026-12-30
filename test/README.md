# Tests / 测试说明

## Tier 2 — `npm test`（jsdom 单元测试 + 数学期望 / 蒙特卡洛）

```bash
cd mods/CoT-PregnancyOverhaul
npm install
npm test             # node test/run-tests.mjs
```

`test/run-tests.mjs` 不依赖 30 MB 的游戏 HTML，使用 `jsdom` + `jquery` 构造最小游戏世界（模拟 `setup.Pregnancy`、`setup.people`、`V`、`State`、`setup.miscitems` 与 SugarCube 事件/DOM）。覆盖：

1. **注入不即时怀孕**：`inseminated` / `simulate_npc_sex` 只写精子池，`will_become_pregnant` 恒为 `false`。
2. **睡眠换日结算**：排卵日规划、当天受孕掷点、未中奖后每日 ×0.55 衰减、5 天龄过期清除、`lastSettle` 记录。
3. **多供体竞争**：合并总有效精子量决定概率，按各供体存活量加权选择生父（含确定性断言与 4000 次统计加权）。
4. **全部避孕分支**：
   - 输精管结扎（NPC 与 PC）；
   - 普通/廉价/超薄/自定义避孕套/未知套默认系数/破套；
   - 杀精套（完整/破裂、key 或 `spermicide` 标记、破裂仍杀精 50%、每日额外 ×0.5 衰减）；
   - 多次射精 100% / 75% / 55%；
   - 口服避孕药 0 / 1 / 2+ 漏服（PC 与 NPC 依从性、实际抑制/放行排卵分支）；
   - 皮下埋植有效/过期；
   - PC IUD 不抑排卵但精子 ×0.25 衰减 + 受精 ×0.002；NPC 长效避孕；
   - 紧急避孕药推迟 4/5 天、抑制窗口、3 天不利环境、已排卵不推迟、3 天内着床前阻断、NPC 场景。
5. **数学期望校准**：重校准（`K_BASE = 0.0055` + `O / O+1` 两日卵子窗口）后的解析值（随机日期 ≈4.26%、第 12/13/14 天 ≈20.9%/26.3%/24.1%、`O+1` 新鲜内射 ≈10.4%、第 18 天非零期望、每 3 天 ≈37.0%、每日 ≈76.0%）vs 原版解析值 vs 40000 次独立蒙特卡洛，并执行 2000 个完整周期的真实 `daily_tick` 集成蒙特卡洛（每日内射 ≈76.0%）。
6. **性能与清理**：200 NPC 场景仅跟踪活跃对象；断言结算期间不调用 `Object.keys(V.people)`；空闲 NPC 状态在精子过期后清理；5 天跳转逐日结算；>14 天跳转清空精子池；每 10 天 200 NPC 结算耗时毫秒级。
7. **旧存档 / JSON**：删除根变量后懒初始化；`JSON.stringify/parse` 往返后继续工作；缺失字段的遗留状态规范化；无函数/NaN/Infinity。
8. **ASI 与防重入**：`WhoIsHere` 无分号桩拼接不抛错；双加载幂等。
9. **UI 与安全**：中/英文面板、ModI18N 多种检测方式、作弊开关注入（`Cheat Toggles` / `作弊开关` 锚点）、开关变化实时隐藏/显示、非作弊模式隐藏、NPC 面板注入、恶意名称 HTML 转义且不生成 `<img>`、不执行脚本。
10. **静态元数据**：CSS 全部 `.cot-pregov-*` 前缀、无 `position: fixed`、`boot.json`/`package.json` 版本一致、脚本前导分号与防重入标志、无 `.twee` 覆盖。
11. **验收回归（第 14 节）**：54 岁绝经 `Person` 实例不注入/不受孕；31 岁已结扎 `Person` 实例不注入；`Person.age` 缓存并在换日代理对象中保持（31 岁 ×0.5 生育率、25 岁对照）；计划排卵日当天服事后药 `delay=4` 在第 `d+4` 天正常排卵；推超第 28 天时本周期无排卵且中英文 UI 不出现 `>28` 天数；遗留 `>28` 状态规范化；`fertilityMultiplier: 0` 自定义套注入 0 精子；凌晨 01:30 周期第 28 天/第 1 天边界服事后药在 06:00 换日后推迟不丢失。
12. **排卵后卵子有效存活窗口（第 15 节）**：`O`（活性 `1.0`）/ `O+1`（残余活性 `0.20`）双日窗口受孕、`O+2` 卵子失活、排卵前存活精子在 `O` 日未受孕后于 `O+1` 获得衰减二次机会；`O+1` 不重掷排卵抑制但口服药黏液/IUD/紧急避孕不利环境生效；紧急避孕推迟至第 28 天排卵后跨第 28→1 天周期边界保留残余卵子活性；NPC 在 `O` 日排卵后即使空池也保留状态至 `O+1` 结束再清理；`reset_cycle` 与超长跳过清理残余窗口；中英文面板与结算文案；第 18 天非零期望与独立蒙特卡洛校准。
13. **懒初始化与边界加固回归（第 16 节）**：未预建档 NPC 中途首次内射的懒初始化排卵回填及大样本真实 `daily_tick` 集成蒙特卡洛（第 15 天、第 18 天与随机日期）；未预建档 NPC 周期第 20 天首次服事后药不复活历史排卵日；计划排卵日被抑制且空池 NPC 当日立即清理；凌晨 `01:30` 面板统一对齐 `openDay`（`O` / `O+1` / 第 28 天 / 跨周期 / 紧急避孕最后一晚）；公开 `constants.EGG_VIABILITY` 浅拷贝防篡改；面板只读无副作用、浮点与异常字段归一化及独立残余卵子分支防御。

## Tier 1 — 静态检查与打包

```bash
python3 scripts/package.py
python3 /home/xlwz/Games/CoT/.agents/skills/cot-mod-dev/scripts/cot_pack.py . --check-only --strict
```

## Tier 3 — 真实游戏 Chromium CDP 冒烟测试

```bash
# 单 Mod
node /home/xlwz/Games/CoT/.agents/skills/cot-mod-testing/scripts/cot_smoke_check.mjs \
  --zip /home/xlwz/Games/CoT/mods/CoT-PregnancyOverhaul/dist/CoT-PregnancyOverhaul-v1.0.0.zip \
  --expect-mod "CoT Pregnancy Overhaul" \
  --assert "Boolean(window.CoTPregnancyOverhaul && window.CoTPregnancyOverhaul.version === '1.0.0')" \
  --assert "typeof setup.Pregnancy.inseminated === 'function'"

# 多 Mod 共存（WhoIsHere + ModI18N + 本 Mod）
node /home/xlwz/Games/CoT/.agents/skills/cot-mod-testing/scripts/cot_smoke_check.mjs \
  --zip /home/xlwz/Games/CoT/WhoIsHere-1.0.0.mod.zip \
  --zip /home/xlwz/Games/CoT/ModI18N-0.8.5e-chs-1.0.0.mod.zip \
  --zip /home/xlwz/Games/CoT/mods/CoT-PregnancyOverhaul/dist/CoT-PregnancyOverhaul-v1.0.0.zip \
  --expect-mod "WhoIsHere" \
  --expect-mod "ModI18N" \
  --expect-mod "CoT Pregnancy Overhaul" \
  --assert "Boolean(window.CoTPregnancyOverhaul && window.CoTPregnancyOverhaul.isChinese())" \
  --screenshot /tmp/cot-pregov-multi.png
```

可选环境变量：

- `COT_TEST_DEPS=/path/to/node_modules`：指定 `jsdom`/`jquery` 所在目录。
- `CHROMIUM=/path/to/chromium`：指定无头浏览器可执行文件。
