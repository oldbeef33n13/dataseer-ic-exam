# dataseer-ic-exam

可复现的 IC 数据分析测评：题目、考官方法、考官工具和配套数据场景。运行工具需要 Node.js 22.13 及以上，无第三方依赖；命令入口使用 just。

## 内容

| 路径 | 内容 |
| --- | --- |
| `questions/` | 按考卷 ID 分目录维护的题目 |
| `考官须知.md` | 工作方法、澄清口径、纪律与记录方法 |
| `开场白.md` | 定稿开场白 |
| `data/ic/` | IC 数据生成、场景画像和逐题数据覆盖检查 |
| `tests/` | 工具、数据生成与场景校验回归 |

题面可以保留歧义或单位瑕疵。允许请求澄清，或采用模型支持的合理解释并在结果中明确说明；不能静默替换单位或臆造字段。派发时只发送任务与指定追问，考核要点留给考官。

## 考官工具

考官在 DSH 中使用 `@local/dsh-plugin-exam` 连接考生环境、发题和处理待办。用法见《考官须知》。

I1–I7 是交互能力卷，共 35 题 37 问，包含 14 个反向案例。题中的「交互复核」仅供考官使用。收卷后按[人工复核与评分](docs/interaction-score.md)记录五个维度的观察证据。原有 `exam_report` 保持独立。

## 配套数据

领域模型负责发布 `generation-contract.json` 和 `source_catalog.json`；本仓只消费这两个 JSON 输入，不读取模型源码，不需要 Telora、WASM 或相邻仓库检出。输入目录哈希不匹配时拒绝生成。

```sh
just generate /path/to/output /path/to/generation-contract.json /path/to/source_catalog.json \
  --anchor-utc 2026-11-25T02:44:00Z --time-zone Asia/Shanghai
just check-data /path/to/output/icloud.sqlite 2026-11-25T02:44:00Z --time-zone Asia/Shanghai
```

完整场景使用 150 个基准资源（最低支持 120）、30 个租户、31 天小时采样。固定日期题需选择覆盖相应日期的生成窗口。数据库内容仅由 `seed`、锚点、契约、源目录与生成规则决定，不随 `--time-zone` 改变；`--time-zone` 接收 IANA 时区（默认 `UTC`），仅用于将 D 系列的自然语言日期、日界和日内时刻换算为 UTC 区间做覆盖与反例校验，同一份生成的数据库可在任意客户端时区下直接校验与测评。生成器在发布前逐题检查启用考卷的数据见证与跨表一致性约束，并写入 manifest。瑕疵题检查解释口径的支撑数据；能力边界题不捏造指标。详见 [数据生成说明](data/ic/README.md)。

反复生成单卷时，可在同一条生成命令上追加 `--volumes D6 --base-snapshot .deploy/ic-base`。首次调用生成并校验 Tier 0+1 快照；后续调用在独立副本上应用所选卷，复用输入相同的 KPI 序列和索引。固定锚点和生成参数即可跨卷复用。manifest 的 `baseSnapshot` 记录键、命中状态和基座 SHA-256。含全局自定义指标函数的卷会重新计算全部 KPI 序列。

重放同一批场景到另一个截止时间时，传入已有生成目录和新的 UTC 锚点。命令按两个锚点的毫秒差平移 KPI、告警和相对时间字段，沿用采样值、事件间隔以及题面指定的绝对创建时刻。工作日负载形态随原样本一起移动。跨日界、月界或夏令时切换时，日历题可能观察到不同的样本；目标时间的完整性、业务校验和所选卷覆盖通过后才发布新目录。

```sh
just shift-time .deploy/d6-original .deploy/d6-next 2026-11-26T02:44:00Z
```

输出目录包含 `icloud.sqlite`、`model.json` 和 `manifest.json`。数据库、模型二进制、轨迹、测评记录、认证状态与临时拆题均作为运行产物，不进入版本控制。

## 验收

```sh
just test
just test-data /path/to/generation-contract.json /path/to/source_catalog.json
just test-matrix /path/to/generation-contract.json /path/to/source_catalog.json
```

| 入口 | 检查内容 | 数据使用方式 |
| --- | --- | --- |
| `just test` | 注册表、所有权、租户和告警画像、KPI 波形、UTC 编码与 IANA 客户端日历 | 使用内存样本，可独立运行 |
| `just test-data` | 输入契约、物理表与字段、指标和关联、校验器、失败发布 | 普通用例共享两天的基准库，逐例回滚。存储缺口样本兼测毫秒锚点，月度样本检查分布 |
| `just test-matrix` | 全卷覆盖、跨表守卫、逐题反例、UTC 与客户端当地日界、按卷重放和跨卷零扰动 | 同一全卷基准库承载反例，只重跑引用了被改表的见证，其余沿用同一库上已通过的全量检查。全卷零点参数样本兼作跨卷零扰动的对照库，其余样本用后即释放 |

UTC 零点时，C8-037 从当天零点到锚点的窗口为空。矩阵用 00:00 和 00:30 UTC 的库验证 UTC 题的凌晨边界，用 06:30 UTC 的库验证跨日告警和当日新增设备的反例，并用非 UTC 客户端时区验证 D 系列的当地日界。已有考卷数据库可直接在副本上运行反例验收，完整反例需要锚点能覆盖相应场景。传入的锚点须与生成时一致，客户端时区可按需指定目标 IANA 时区，子集库可追加 `--volumes C6,C8` 等实际卷清单。

```sh
node tests/icloud-exam.test.mjs /path/to/copy.sqlite questions 2026-11-25T02:44:00Z --time-zone Asia/Shanghai
```

这些检查证明数据场景存在，不替代实际 Agent 测评。

## 作为 submodule 使用

消费方将本仓挂载为 `exam` 并固定提交。首次检出执行 `git submodule update --init exam`；升级时同时审阅题目、生成规则和模型输入契约，验收后更新 gitlink。模型契约由消费方选定的模型版本提供，考卷仓库不反向依赖产品源码。
