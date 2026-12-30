# CoT Pregnancy Overhaul / CoT 真实化怀孕机制大修

[![CI](https://github.com/XLWZ/CoT-PregnancyOverhaul/actions/workflows/ci.yml/badge.svg)](https://github.com/XLWZ/CoT-PregnancyOverhaul/actions/workflows/ci.yml)

**语言 / Language:** [中文](#中文) | [English](#english)

---

<a id="中文"></a>
## 中文

面向 **Course of Temptation**（SugarCube 2 + ModLoader）的怀孕机制大修 Mod。

原版游戏在每次阴道内射时立即掷骰决定是否怀孕；本 Mod 将其重做为**「排卵周期 + 精子池 + 睡眠换日结算」**的真实化生理模型，同时将关键节点的期望受孕率校准至与原版相近的平衡水平。

- **零侵入实现**：仅通过 `scriptFileList` 与 `styleFileList` 运行，不覆盖任何原版 `.twee` 段落，不修改原版商店或游戏文件。
- **完整双语支持**：检测到 **ModI18N** 加载时自动显示中文，否则自动显示英文。
- **无剧透设计**：生理状态调试卡片仅在开启作弊模式时显示，正常游玩下不会泄露隐藏状态。

---

### 核心机制

#### 1. 内射写入精子池，不再即时受孕

- 无论是主角的遭遇还是后台模拟的 NPC 性行为，阴道内射时不再当场判定怀孕，而是把本次有效精子量注入受体的**精子池**。
- 单次无保护初次射精的基准有效量为 **100（百万有效量）**，受供体生育率、避孕套阻隔与同次遭遇多次射精衰减影响。
- 精子在体内最多存活 **5 天**，每次换日按 **55%** 存活率自然衰减；超过 5 天龄或有效量低于 `0.05` 时自动清除。

#### 2. 排卵周期、卵子存活窗口与睡眠换日结算

- 现实中卵子排出后约存活 **12–24 小时**且受精活性快速衰减。本 Mod 将其建模为**两日卵子存活窗口**：
  - **排卵日当天（`O`）**：卵子活性为 **`1.0`**；
  - **排卵次日（`O + 1`）**：仍保有 **`0.20`** 的残余活性；
  - **排卵后第 2 天（`O + 2`）起**：卵子完全失活，不再具备受精能力。
- 这一窗口带来两层实际效果：
  1. **排卵次日新鲜内射仍有受孕可能**：即使在排卵次日（`O + 1`）才发生首次无保护内射，默认生育率下单次受孕率仍约 **10.4%**（当自然排卵落在第 17 天时，周期第 18 天也因此保留微小的非零受孕期望）；
  2. **排卵前存活精子的第二次机会**：排卵前进入精子池、在 `O` 日未成功受孕的精子，经换日衰减后会在 `O + 1` 日凭借残余卵子活性再获得一次（相应衰减的）受精机会。
- 每次睡眠换日时，先执行原版每日推进，再对活跃受体结算刚结束的一天：
  1. 检查当天是否为本周期的计划排卵日（且未被避孕措施抑制），或是否处于上一天排卵后的次日残余活性窗口（`O + 1`）；
  2. 若存在有效卵子（`O` 日或 `O + 1` 日）且精子池内存在存活精子，则按总有效精子量与当前卵子活性计算受孕概率并掷骰；
  3. 若受孕，清空精子池并触发原版怀孕流程；若未受孕，则执行当日精子衰减。
- 排卵次日（`O + 1`）不会重新触发排卵抑制判定（卵子已排出），但口服避孕药黏液、皮下埋植、宫内节育器（IUD）与紧急避孕的不利环境系数依然照常生效。
- 每个 28 天周期按钟形分布随机确定自然排卵日：

| 周期天数 | 第 11 天 | 第 12 天 | 第 13 天 | 第 14 天 | 第 15 天 | 第 16 天 | 第 17 天 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 自然排卵概率 | 3% | 12% | 26% | 33% | 18% | 6% | 2% |

- 卵子有效窗口内的受孕概率采用指数饱和模型（引入 `O + 1` 残余窗口后基准系数已重新校准为 `0.0055`）：

  ```text
  P = 1 - exp(-k_eff × S_total)
  k_eff = 0.0055 × 卵子活性 × 受体年龄生育率 × 游戏生育倍率 × 避孕受精系数
  ```

- 手机 **MoonPhase** 应用调用的每日受孕率已同步更新为本模型的解析期望值，可继续作为排卵期参考。

#### 3. 多供体精子竞争

- 同一排卵窗口内若存在多名供体的存活精子，所有存活精子合并计算总受孕概率。
- 一旦受孕，系统按各供体当前存活的有效精子量加权随机决定生父，并调用原版怀孕初始化流程。

#### 4. 避孕与射精衰减

| 机制 | 作用阶段 | 效果说明 |
| :--- | :--- | :--- |
| **输精管结扎** | 精子注入 | 注入有效精子量为 `0`。 |
| **普通 / 自定义避孕套** | 精子注入 | 动态读取物品的 `fertilityMultiplier`（兼容原版 4 种及第三方自定义避孕套，缺失时兜底 `×0.05`）；完整时按阻隔系数削减，破裂时普通套全量进入。 |
| **杀精避孕套** | 注入 + 衰减 | 除物理阻隔外，初始有效精子量额外 `×0.5`（**破套后依然生效**），且该批次精子每日存活率额外 `×0.5`。 |
| **多次射精衰减** | 精子注入 | 同一次遭遇内：第 1 次 `100%`、第 2 次 `75%`、第 3 次及以上 `55%`。 |
| **口服避孕药** | 排卵 + 受精 | 按时服药（漏服 0 天）：95% 抑制排卵 + 受精系数 `×0.40`（综合约 98% 防护）；<br>漏服 1 天：40% 抑制排卵 + 受精系数 `×0.667`（综合约 60% 防护）；<br>漏服 ≥ 2 天：失效。 |
| **皮下埋植（PC）** | 排卵 + 受精 | 有效期内 99.5% 抑制排卵 + 受精系数 `×0.10`；过期后自动恢复自然排卵。 |
| **宫内节育器（IUD）** | 衰减 + 受精 | **PC**：不抑制排卵，但精子每日存活率降至 `25%`，受精/着床系数 `×0.002`；<br>**NPC**：按长效综合避孕处理（99.5% 抑制排卵 + 受精系数 `×0.10`）。 |
| **紧急避孕药**<br>*(Morning Mulligan)* | 排卵 + 环境 + 着床前 | 若本周期尚未排卵：将计划排卵日推迟 **4–5 天**（若推迟至第 28 天之后则本周期无排卵），并建立 **4 天** 排卵抑制窗口；<br>同时附加 **3 天** 不利环境（受精系数与精子存活率均 `×0.20`）；<br>若受孕不足 3 天，仍保留原版着床前阻断机制。 |

#### 5. 概率校准（本模型 vs 原版）

本模型经过解析期望与蒙特卡洛仿真校准，在引入两日卵子存活窗口（`O / O + 1`）与精子寿命的同时，维持与原版接近的受孕频率：

| 场景（无避孕、默认生育率） | 本模型 | 原版 |
| :--- | :---: | :---: |
| 随机日期单次内射 | ≈ 4.3%（4.26%） | 4.2% |
| 周期第 12 天单次内射 | ≈ 20.9% | 20.0% |
| 周期第 13 天单次内射（峰值） | ≈ 26.3% | 30.0% |
| 周期第 14 天单次内射 | ≈ 24.1% | 25.0% |
| 排卵次日（`O + 1`）新鲜内射（条件概率） | ≈ 10.4% | — |
| 每 3 天一次，单周期累计 | ≈ 37.0% | 35.3% |
| 每天一次，单周期累计 | ≈ 76.0% | 73.2% |

> 注：原版游戏按固定周期日期掷骰，不区分排卵后的跨日卵子存活；本模型在已知前一日已排卵的条件下，`O + 1` 新鲜内射单次受孕率约为 `10.4%`。

#### 6. 生理状态面板（仅作弊模式）

当开启作弊模式且作弊调试开关启用时，会在 **Character** 人物面板与 **View Person** NPC 面板底部追加双语「生理状态」卡片，展示：

- 当前周期进度与模型期望单次受孕率；
- 本周期排卵状态（计划排卵日 / 已排卵 / 排卵次日卵子残余活性 / 排卵受抑制 / 本周期无排卵）；
- 活跃精子池分供体明细（有效量、天龄、是否含杀精剂）；
- 当前生效的避孕方式拆解（含紧急避孕抑制与不利环境剩余天数）；
- 上一次换日结算摘要（是否排卵或处于卵子残余活性窗口、受精概率、结算结果与精子池变化）。

---

### 安装与使用

#### 安装

1. 打开游戏（本 Mod 基于 `CourseOfTemptation-ModLoader-v0.8.5e-2.101.1` 开发与测试）。
2. 打开 **Mod 管理器**（左下角按钮，或快捷键 `Alt+M` / `Cmd+M`）。
3. 选择 `dist/CoT-PregnancyOverhaul-v1.0.0.zip`，点击 **添加旁加载Mod** 并确认成功。
4. 点击 **重新载入** 刷新页面，使 Mod 生效。

> **卸载**：在 Mod 管理器中移除本 Mod 后重新载入即可。存档中的 `V.cotPregOverhaul` 数据可安全保留，未加载本 Mod 时不会产生任何影响。

#### 使用

- **核心机制**：无需额外设置，只要在 Options → Content 中启用了怀孕内容即自动生效。
- **查看生理状态面板**：
  1. 开启作弊：Options → Difficulty → Cheat Mode → **Enable Cheats**；
  2. 打开左侧 **Character** 面板，或点击 NPC 名字打开 **View Person** 面板，即可在底部看到卡片。
- **隐藏面板但保留作弊**：前往 Options → **Cheat**，取消勾选 **「怀孕机制调试 / Pregnancy Overhaul Debug」**（默认开启，对应存档变量 `$optpregoverhauldebug`）。

---

### 兼容性与性能说明

- **存档安全**：所有持久化状态均为纯 JSON 数据，保存在 `V.cotPregOverhaul` 下；旧存档在首次换日或发生内射时自动懒初始化，缺失字段自动规范化。
- **极低性能开销**：换日结算只遍历当前有活跃状态的角色，绝不扫描全量 `V.people`。刚排卵的 NPC 会保留状态至次日残余卵子窗口结束，之后在精子过期且无活跃紧急避孕窗口时自动清理记录；支持多日跳过逐日补算（跳过超过 14 天则直接清空过期精子与排卵窗口状态）。
- **Mod 兼容性**：
  - **ModI18N**：自动识别并切换中文界面，作弊选项锚点同时兼容 `Cheat Toggles` 与 `作弊开关`。
  - **WhoIsHere**：脚本头部带有防御性分号（`;`），可避免与缺少结尾分号的 Mod 脚本拼接时产生 ASI 解析报错。
  - **第三方避孕套 Mod**：通过 `setup.miscitems` 动态读取 `fertilityMultiplier` 及杀精标记，开箱兼容。
  - **其他怀孕机制类 Mod**：本 Mod 会接管 `setup.Pregnancy.inseminated` 与 `simulate_npc_sex`，并使 `will_become_pregnant` 固定返回 `false`，因此不建议与同样重写核心怀孕判定逻辑的 Mod 同时启用。

---

### 文件结构

```text
.github/workflows/ci.yml     # CI：在 Node 22/24 上运行测试并构建 Mod 压缩包
.github/workflows/release.yml # CD：校验标签版本、测试、打包并发布 GitHub Release
boot.json                    # ModLoader 清单与元数据
package.json                 # 开发期测试依赖与 npm 脚本（不打包进 Mod）
package-lock.json            # 锁定的开发依赖树（供 CI `npm ci` 使用，不打包进 Mod）
README.md                    # 说明文档（随 Mod 分发）
LICENSE                      # MITNC-1.1 许可证（随 Mod 分发）
scripts/package.py           # 按 boot.json 生成 dist/CoT-PregnancyOverhaul-v<版本>.zip
src/pregnancy-overhaul.js    # Mod 核心逻辑与作弊调试面板
style/pregnancy-overhaul.css # 作用域样式（全部选择器使用 .cot-pregov-* 前缀）
test/                        # 单元测试、蒙特卡洛校准与冒烟测试文档（不打包进 Mod）
```

---

### 开发、测试与 CI/CD

#### 本地测试与打包

```bash
npm ci                       # 安装开发期依赖（jsdom / jquery）
npm test                     # 运行单元测试与数学期望 / 蒙特卡洛校准
npm run package              # 等价于 python3 scripts/package.py，生成 dist/ 压缩包
```

静态元数据校验及真实游戏无头浏览器（Chromium CDP）冒烟测试命令见 [test/README.md](test/README.md)。

#### GitHub Actions 工作流

- **CI**（`.github/workflows/ci.yml`）：推送到 `master` / `dev`、提交 Pull Request 或手动触发时，在 Node 22 / 24 上运行全部单元测试，并按 `boot.json` 构建 Mod 压缩包作为构建产物上传。
- **Release**（`.github/workflows/release.yml`）：推送形如 `v1.0.0` 的标签（或手动触发并指定标签）时，先运行测试并校验标签与 `boot.json` 中的 `version` 一致，再打包并自动创建附带 `CoT-PregnancyOverhaul-v<版本>.zip` 的 GitHub Release。

#### 开发者接口

加载后可在浏览器控制台通过 `window.CoTPregnancyOverhaul` 调试（持久化状态根位于 `V.cotPregOverhaul`，防重入标志为 `window.__cotPregnancyOverhaulLoaded`）：

```js
window.CoTPregnancyOverhaul.version             // '1.0.0'
window.CoTPregnancyOverhaul.constants           // 模型全部常量参数
window.CoTPregnancyOverhaul.getState('PC')      // 查看指定角色的模拟状态
window.CoTPregnancyOverhaul.getContraception('PC') // 拆解当前生效的避孕方式与系数
window.CoTPregnancyOverhaul.modelAnalysis()     // 计算单次与单周期受孕率解析期望
window.CoTPregnancyOverhaul.buildPanelHtml()    // 生成 PC 生理状态卡片 HTML
window.CoTPregnancyOverhaul.buildNpcPanelHtml(npc) // 生成 NPC 生理状态卡片 HTML
window.CoTPregnancyOverhaul.scan()              // 手动触发界面面板/开关扫描注入
```

---

### 许可证

本项目（Mod 代码、样式、文档与发行压缩包）采用 **MIT + No Capture License (`MITNC-1.1`)**（`LicenseRef-MITNC-1.1`，源码可用许可证），详见 [LICENSE](LICENSE)。

> 注意：本 Mod 不包含也不授权《Course of Temptation》游戏本体及其素材，游戏本体版权归其原作者所有。

---

<a id="english"></a>
## English

A pregnancy mechanics overhaul mod for **Course of Temptation** (SugarCube 2 + ModLoader).

The base game rolls for pregnancy immediately upon every vaginal insemination. This mod replaces that instant check with a realistic **ovulation cycle + sperm pool + overnight day-change settlement** model, while calibrating overall conception rates to stay closely balanced with vanilla.

- **Zero-intrusion**: Pure `scriptFileList` + `styleFileList` — no vanilla `.twee` overrides, no store or base-file modifications.
- **Automatic bilingual UI**: Displays Chinese when **ModI18N** is loaded, and English otherwise.
- **Spoiler-free by default**: Physiology debug cards appear only while Cheat Mode is enabled.

---

### Core Mechanics

#### 1. Insemination Fills a Sperm Pool (No Instant Conception)

- Both player encounters and background simulated NPC sex no longer trigger pregnancy on the spot. Instead, vaginal insemination adds an effective sperm load to the receiver's **sperm pool**.
- A single unprotected first ejaculation injects a baseline of **100 (million effective)**, scaled by donor fertility, condom barrier multiplier, and multi-ejaculation decay.
- Sperm survive up to **5 days**, decaying at a **55%** daily survival rate on each day change. Batches older than 5 days or below `0.05` effective units are cleared.

#### 2. Ovulation Cycle, Egg Viability Window & Overnight Settlement

- In reality, an ovulated egg remains viable for roughly **12–24 hours** with rapidly declining fertility. This mod models this as a **two-day egg viability window**:
  - **Ovulation day (`O`)**: egg viability is **`1.0`**;
  - **Day after ovulation (`O + 1`)**: residual egg viability is **`0.20`**;
  - **Day `O + 2` onward**: the egg is no longer viable.
- This produces two realistic effects:
  1. **Fresh `O + 1` insemination can still conceive**: even a first unprotected insemination on the day after ovulation carries a ~**10.4%** chance at default fertility (so cycle day 18 also retains a small nonzero expectation when ovulation falls on day 17);
  2. **Second chance for pre-ovulation sperm**: surviving sperm already in the pool that did not fertilize on day `O` decay overnight and receive a second, viability-scaled chance on day `O + 1`.
- On each day change (after sleep), the vanilla daily tick runs first, followed by settlement of the day that just ended for every active receiver:
  1. Check whether that day is the cycle's planned ovulation day (and whether ovulation is suppressed), or falls in the post-ovulation residual egg window (`O + 1`);
  2. If a viable egg is present (`O` or `O + 1`) and live sperm remain in the pool, compute conception probability from the total live sperm and current egg viability, then roll;
  3. On conception, clear the sperm pool and trigger vanilla pregnancy initiation; otherwise apply daily sperm decay.
- Ovulation suppression is **not** re-rolled on `O + 1` (the egg has already been released), but cervical-mucus and hostile-environment factors from oral contraceptives, subdermal implants, IUDs, and emergency contraception still apply.
- Each 28-day cycle samples a natural ovulation day from a bell-shaped distribution:

| Cycle Day | Day 11 | Day 12 | Day 13 | Day 14 | Day 15 | Day 16 | Day 17 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Ovulation Chance | 3% | 12% | 26% | 33% | 18% | 6% | 2% |

- Conception probability during the egg viability window follows an exponential saturation model (with the base coefficient recalibrated to `0.0055` for the two-day window):

  ```text
  P = 1 - exp(-k_eff × S_total)
  k_eff = 0.0055 × egg_viability × receiver_age_fertility × game_fertility_multiplier × contraception_factor
  ```

- The daily fertility query used by the **MoonPhase** phone app is updated to return this model's analytic expectation, so in-game fertility tracking remains accurate.

#### 3. Multi-Donor Competition

- When surviving sperm from multiple donors coexist during an ovulation window, all live sperm combine to determine the overall conception chance.
- If conception occurs, the father is chosen randomly weighted by each donor's surviving effective sperm count, and vanilla pregnancy initiation is invoked.

#### 4. Contraception & Ejaculation Decay

| Method | Stage Affected | Behavior |
| :--- | :--- | :--- |
| **Vasectomy** | Injection | Injects `0` effective sperm. |
| **Standard / Custom Condoms** | Injection | Dynamically reads `fertilityMultiplier` from `setup.miscitems` (supports all 4 vanilla condoms plus custom third-party condoms; falls back to `×0.05` if unspecified). Intact condoms apply the barrier multiplier; broken ordinary condoms pass the full load. |
| **Spermicide Condoms** | Injection + Decay | Applies an extra `×0.5` initial kill (**even when broken**) in addition to the physical barrier, plus an extra `×0.5` daily survival multiplier for that batch. |
| **Multiple Ejaculations** | Injection | Within the same encounter: 1st `100%`, 2nd `75%`, 3rd+ `55%`. |
| **Oral Contraceptives** | Ovulation + Fertilization | On schedule (0 missed): 95% ovulation suppression + `×0.40` mucus factor (~98% net protection);<br>1 day missed: 40% suppression + `×0.667` factor (~60% net);<br>2+ days missed: no effect. |
| **Subdermal Implant (PC)** | Ovulation + Fertilization | While valid: 99.5% ovulation suppression + `×0.10` factor. Normal ovulation resumes automatically once expired. |
| **IUD** | Decay + Fertilization | **PC**: does **not** suppress ovulation, but lowers daily sperm survival to `25%` and applies a `×0.002` fertilization/implantation factor;<br>**NPC**: modeled as combined LARC (99.5% ovulation suppression + `×0.10` factor). |
| **Emergency Contraception**<br>*(Morning Mulligan)* | Ovulation + Environment + Pre-implantation | If ovulation has not yet occurred this cycle: delays the planned ovulation day by **4–5 days** (if pushed past day 28, the cycle becomes anovulatory) and establishes a **4-day** ovulation-suppression window;<br>Also applies a **3-day** hostile environment (`×0.20` fertilization and sperm survival);<br>If taken within 3 days of conception, vanilla pre-implantation removal still applies. |

#### 5. Calibration (This Model vs. Vanilla)

Verified against both analytic expectations and Monte Carlo simulation to keep long-term conception rates aligned with vanilla while modeling the two-day egg viability window (`O / O + 1`) and sperm lifespan:

| Scenario (Unprotected, Default Fertility) | This Model | Vanilla |
| :--- | :---: | :---: |
| Random-day single insemination | ≈ 4.3% (4.26%) | 4.2% |
| Cycle day 12 single insemination | ≈ 20.9% | 20.0% |
| Cycle day 13 single insemination (peak) | ≈ 26.3% | 30.0% |
| Cycle day 14 single insemination | ≈ 24.1% | 25.0% |
| Day after ovulation (`O + 1`) fresh insemination (conditional) | ≈ 10.4% | — |
| Every 3 days, single cycle | ≈ 37.0% | 35.3% |
| Daily, single cycle | ≈ 76.0% | 73.2% |

> Note: Vanilla rolls against fixed cycle-day odds and does not model cross-day post-ovulation egg survival. Given ovulation on the previous day, a fresh unprotected `O + 1` insemination has a ~`10.4%` conditional conception chance in this model.

#### 6. Physiology Panel (Cheat Mode Only)

When cheats and the debug toggle are enabled, a bilingual **Physiology** card is appended to the **Character** panel and the **View Person** NPC dialog, displaying:

- Current cycle day and model-expected chance per unprotected insemination;
- Ovulation status for the current cycle (planned day / ovulated / post-ovulation residual egg viability / suppressed / anovulatory);
- Active sperm pool broken down by donor (effective count, age in days, spermicide flag);
- Active contraception breakdown (including remaining emergency-contraception windows);
- Last day-change settlement summary (ovulation or residual egg viability status, conception roll chance, outcome, and pool change).

---

### Installation & Usage

#### Installation

1. Open Course of Temptation (developed and tested on `CourseOfTemptation-ModLoader-v0.8.5e-2.101.1`).
2. Open the **Mod Manager** (bottom-left button, or `Alt+M` / `Cmd+M`).
3. Select `dist/CoT-PregnancyOverhaul-v1.0.0.zip`, click **Add Sideloaded Mod**, and confirm success.
4. Click **Reload** to activate the mod.

> **Uninstall**: Remove the mod in the Mod Manager and reload. Any `V.cotPregOverhaul` save data is harmlessly ignored when the mod is not loaded.

#### Usage

- **Core simulation**: Works automatically whenever pregnancy content is enabled under Options → Content.
- **View the Physiology panel**:
  1. Enable cheats under Options → Difficulty → Cheat Mode → **Enable Cheats**;
  2. Open the **Character** panel or any NPC's **View Person** dialog to view the card at the bottom.
- **Hide the panel while keeping cheats on**: Go to Options → **Cheat** and uncheck **Pregnancy Overhaul Debug** (enabled by default; stored in `$optpregoverhauldebug`).

---

### Compatibility & Performance

- **Save safety**: All persistent state is plain JSON stored under `V.cotPregOverhaul`. Existing saves are lazily initialized and normalized on the first settlement or insemination.
- **Minimal overhead**: Daily settlement iterates only active entries in `V.cotPregOverhaul.states` and never scans all of `V.people`. A newly ovulated NPC is retained through the following day's residual egg window, and idle NPC states are pruned once sperm expire and no emergency-contraception window remains. Multi-day jumps settle day by day up to 14 days; longer jumps clear expired sperm and egg-window state directly.
- **Mod compatibility**:
  - **ModI18N**: Automatically detected for Chinese UI; the cheat-toggle anchor matches both `Cheat Toggles` and `作弊开关`.
  - **WhoIsHere**: Begins with a defensive leading semicolon (`;`) to prevent ASI concatenation errors after semicolon-less mod scripts.
  - **Third-party condom mods**: Reads `fertilityMultiplier` and spermicide flags dynamically from `setup.miscitems`.
  - **Other pregnancy-overhaul mods**: Because this mod takes over `setup.Pregnancy.inseminated` and `simulate_npc_sex` and makes `will_become_pregnant` return `false`, avoid combining it with other mods that rewrite core conception logic.

---

### File Structure

```text
.github/workflows/ci.yml      # CI: runs unit tests on Node 22/24 and builds the mod archive
.github/workflows/release.yml # CD: verifies tag version, tests, packages, and publishes GitHub Release
boot.json                     # ModLoader manifest and metadata
package.json                  # Dev test dependencies and npm scripts (not packaged)
package-lock.json             # Locked dev dependency tree for `npm ci` (not packaged)
README.md                     # Documentation (included in mod zip)
LICENSE                       # MITNC-1.1 license (included in mod zip)
scripts/package.py            # Builds dist/CoT-PregnancyOverhaul-v<version>.zip from boot.json
src/pregnancy-overhaul.js     # Core simulation logic and cheat debug UI
style/pregnancy-overhaul.css  # Scoped styles (all selectors prefixed with .cot-pregov-*)
test/                         # Unit tests, Monte Carlo calibration, and smoke-test guide (not packaged)
```

---

### Development, Testing & CI/CD

#### Local Tests & Packaging

```bash
npm ci                       # Install dev dependencies (jsdom / jquery)
npm test                     # Run unit tests + analytic / Monte Carlo calibration
npm run package              # Equivalent to python3 scripts/package.py; outputs dist/ zip
```

See [test/README.md](test/README.md) for static manifest validation and headless Chromium (CDP) real-game smoke tests.

#### GitHub Actions Workflows

- **CI** (`.github/workflows/ci.yml`): on pushes to `master` / `dev`, pull requests, or manual dispatch, runs the full unit test suite on Node 22 and 24 and builds the mod archive from `boot.json`, uploading it as a workflow artifact.
- **Release** (`.github/workflows/release.yml`): when a tag such as `v1.0.0` is pushed (or specified via manual dispatch), runs tests, verifies the tag matches `version` in `boot.json`, builds the archive, and publishes a GitHub Release with `CoT-PregnancyOverhaul-v<version>.zip` attached.

#### Developer API

Once loaded, `window.CoTPregnancyOverhaul` is exposed for browser-console inspection (persistent state root: `V.cotPregOverhaul`; double-load guard: `window.__cotPregnancyOverhaulLoaded`):

```js
window.CoTPregnancyOverhaul.version                // '1.0.0'
window.CoTPregnancyOverhaul.constants              // All model constants
window.CoTPregnancyOverhaul.getState('PC')         // Inspect simulated state for a character
window.CoTPregnancyOverhaul.getContraception('PC') // Active contraception breakdown & factors
window.CoTPregnancyOverhaul.modelAnalysis()        // Analytic single-shot and per-cycle expectations
window.CoTPregnancyOverhaul.buildPanelHtml()       // Build PC physiology card HTML
window.CoTPregnancyOverhaul.buildNpcPanelHtml(npc) // Build NPC physiology card HTML
window.CoTPregnancyOverhaul.scan()                 // Manually trigger panel/toggle DOM injection
```

---

### License

This project (code, styles, documentation, and release archive) is licensed under the **MIT + No Capture License (`MITNC-1.1`)** (`LicenseRef-MITNC-1.1`, source-available). See [LICENSE](LICENSE) for full terms.

> Note: This mod does not include or license *Course of Temptation* or its assets; copyright in the base game belongs to its original author.
