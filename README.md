<div align="center">

<img src="docs/assets/logo.png" width="96" alt="PodPond Logo" />

# PodPond

**基于多智能体的云原生智能运维与故障自愈系统（面向 K3s / Kubernetes 环境）**

[![Version](https://img.shields.io/badge/release-v0.1.0-22C55E?style=flat-square&logo=github)](https://github.com/XXXXXQ-0206/PodPond/releases/tag/v0.1.0)
[![Docs](https://img.shields.io/badge/docs-GitHub%20Pages-0EA5E9?style=flat-square&logo=readthedocs&logoColor=white)](https://xxxxxQ-0206.github.io/PodPond/)
[![Desktop](https://img.shields.io/badge/Desktop-Electron%2045%20%2B%20Tauri%202-47848F?style=flat-square&logo=electron&logoColor=white)](#-%E5%9B%9B%E5%B1%82%E5%AE%89%E5%85%A8%E4%B8%8E%E5%8D%8F%E5%90%8C%E7%B3%BB%E7%BB%9F%E6%9E%B6%E6%9E%84)
[![Frontend](https://img.shields.io/badge/Frontend-React%2018%20%2B%20TypeScript-61DAFB?style=flat-square&logo=react&logoColor=black)](#-%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B%E4%B8%8E%E5%BC%80%E5%8F%91%E5%B7%A5%E4%BD%9C%E6%B5%81)
[![Control Plane](https://img.shields.io/badge/Control%20Plane-FastAPI%20%2B%20Python%203.12-009688?style=flat-square&logo=fastapi&logoColor=white)](#-%E6%8E%A7%E5%88%B6%E9%9D%A2-api-%E5%8F%82%E8%80%83)
[![Worker](https://img.shields.io/badge/Worker-Go%20%2B%20Norma%20v0.4.4-00ADD8?style=flat-square&logo=go&logoColor=white)](#-%E5%9B%9B%E5%B1%82%E5%AE%89%E5%85%A8%E4%B8%8E%E5%8D%8F%E5%90%8C%E7%B3%BB%E7%BB%9F%E6%9E%B6%E6%9E%84)

<p>
  <a href="https://xxxxxQ-0206.github.io/PodPond/">在线文档站</a> ·
  <a href="https://github.com/XXXXXQ-0206/PodPond/releases/tag/v0.1.0">下载 v0.1.0 (PodPond-0.1.0-Setup.exe &amp; 演示文稿)</a> ·
  <a href="#-%E4%BA%A4%E4%BA%92%E6%BC%94%E7%A4%BA%E4%B8%8E%E6%A0%B8%E5%BF%83%E7%95%8C%E9%9D%A2">交互演示</a> ·
  <a href="#-%E5%9B%9B%E5%B1%82%E5%AE%89%E5%85%A8%E4%B8%8E%E5%8D%8F%E5%90%8C%E7%B3%BB%E7%BB%9F%E6%9E%B6%E6%9E%84">系统架构</a> ·
  <a href="#-%E9%9A%94%E7%A6%BB%E5%9F%BA%E5%87%86%E6%B5%8B%E8%AF%95%E5%AF%B9%E6%AF%94n20">实测基准</a> ·
  <a href="#-%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B%E4%B8%8E%E5%BC%80%E5%8F%91%E5%B7%A5%E4%BD%9C%E6%B5%81">快速开始</a>
</p>

</div>

---

**PodPond** 是一套将 **Fast Path 告警降噪、无凭证 Go/Norma 隔离诊断、本机加密模型中继、服务端 Dry-Run Diff 审批与自愈验证** 融为一体的 K3s/Kubernetes AIOps 桌面控制台。它面向需要严格审计边界与可控变更风险的运维团队，在桌面端即可完成从 Alertmanager 接入、跨服务级联溯源到 Markdown 复盘归档的闭环排查。

![PodPond 三栏协同控制台](docs/assets/hero-console.webp)

> **发行与演示资产**
> - **Windows 安装包**：前往 [Releases v0.1.0](https://github.com/XXXXXQ-0206/PodPond/releases/tag/v0.1.0) 获取 `PodPond-0.1.0-Setup.exe`（本地通过 `npm run package:win` 可构建至 `release/podpond/`）。
> - **产品介绍与能力演示**：在 [v0.1.0 发布页](https://github.com/XXXXXQ-0206/PodPond/releases/tag/v0.1.0) 同步提供完整 18 页 16:9 演示文稿 `PodPond-产品介绍与能力演示.pptx` 与 6 支 2K 60fps 原片视频，亦可直接访问 [在线文档与答辩站](https://xxxxxQ-0206.github.io/PodPond/)。

---

## ✨ 核心特性

- **Fast Path 零 Token 降噪漏斗**：Alertmanager Webhook 入口基于命名空间白名单、监控噪音规则（`Watchdog` / `InfoInhibitor`）、告警解除状态、迟到事件与指纹时间窗（300 s / 24 h）自动合并去重，在真实 20 轮混合基准测试中实现 **98.44% 噪音拦截率**。
- **零集群凭证的 Go/Norma 隔离诊断**：Stateless Worker 基于 Norma `v0.4.4` 构建，显式剥离默认 Bash/Write/Edit 能力，仅绑定单次租约范围内的只读 `observe_demo_app` 观测工具，通过认证路由向控制面汇报结构化摘要与 Spill 引用。
- **本机加密模型中继与多路协同**：API 密钥与 OIDC 会话由 Electron 主进程通过系统保护存储加密保管，控制面零明文 API Key；桌面端在线时经由设备鉴权 WSS 子协议 `podpond-relay-v1` 为 Worker 提供多路模型推理与只读 MCP 桥接，托盘后台运行即可响应。
- **Server-Side Dry-Run 审批与健康复查**：任何扩缩容、内存上限调整、镜像回滚或有状态依赖恢复操作均由独立 ServiceAccount 的 `Action Executor` 生成精确 YAML Diff 与不可变 SHA-256 摘要，支持 `manual` / `timeout_auto` / `full_auto` 三级授权策略与变更后自动就绪复查。
- **断点续传事件流与多维排障视图**：SSE 事件流（`/api/v1/events/stream`）结合 PostgreSQL 快照游标与 `Last-Event-ID` 断点续传，配合 Redis 唤醒通知；Redis 不可用时自动平滑回落数据库轮询。

---

## 🎬 交互演示与核心界面

### 核心工作流动画演示

| 6 档思考深度调节 | 多智能体排查与树状图 | 变更预览与人工审批 |
| :---: | :---: | :---: |
| ![自适应思考强度](docs/assets/demo-thinking-effort.gif) | ![多 Agent DAG 协同](docs/assets/demo-agent-tree.gif) | ![Dry-Run YAML Diff 审批](docs/assets/demo-hitl-diff.gif) |
| 动态调节 `NONE` 到 `ULTRA` 推理深度，按需约束只读探测步数与多维交叉分析范围 | Router 主控自动分派 `norma-worker`、`diagnostician` 与 `recovery_reviewer` 并行协同 | 预览 Server-Side Dry-Run 精确差异，批准后校验资源版本并触发健康复查 |

### 控制台核心页面

| 24 项受控工具目录（含只读 MCP 扩展） | K3s 工作负载与 Pod 实时检视 |
| :---: | :---: |
| ![24 项工具目录](docs/assets/tools-catalog.webp) | ![K3s 工作负载视图](docs/assets/workloads-k3s.webp) |
| 统一展示工作区 R/W/Edit/Search、沙箱终端、K8s/PromQL 观测与审批变更 Schema 及调用频次 | 实时汇总命名空间工作负载、副本就绪数、容器重启次数、镜像版本、关联事件与指标趋势 |

| 三栏事件轨迹与 Markdown 复盘导出 | RBAC 权限矩阵、操作审计与 Watchdog 熔断 |
| :---: | :---: |
| ![事件轨迹与复盘导出](docs/assets/events-postmortem.webp) | ![安全审计与 Watchdog](docs/assets/audit-watchdog.webp) |
| 左侧可搜索事务历史，中间支持 `trace.delta` 多步钻取，右侧自动沉淀证据链与一键 Markdown 导出 | 直观呈现 `L0`–`L2`/`L3` 工具权限边界、`podpond-observer` 与执行器隔离、API 审计与 Watchdog 心跳 |

---

## 🏗️ 四层安全与协同系统架构

PodPond 将**交互渲染与凭据保管**、**控制面状态编排**、**无凭证隔离推理**与**最小权限集群访问**严格分层解耦：

```mermaid
flowchart TB
    subgraph L1["1. 桌面交互与中继终端 (Electron 45 + Tauri 2 + React 18)"]
        ReactUI["React 18 三栏控制台 (Router / 事务树 / 检视器)"]
        ElectronMain["Electron 45 主进程 (系统保护存储加密密钥与 OIDC 会话)"]
        TauriTray["Tauri 2 系统托盘侧车 (Rust 1.97.1 驻留后台响应中继)"]
        MCPBridge["只读 MCP 桥接 (stdio / HTTPS / 本机回环 HTTP)"]
    end

    subgraph L2["2. 控制面与事件总线 (FastAPI + PostgreSQL + Redis)"]
        FastAPI["FastAPI 控制面 (/api/v1 · OIDC PKCE · Fast Path 降噪)"]
        PG[("PostgreSQL (生产) / SQLite (本地调试) 状态·提案·审计·Spill")]
        Redis[("Redis 任务队列与事件唤醒 (故障时降级 DB 轮询)")]
        SSE["SSE 游标流 (/events/stream · Last-Event-ID 续传)"]
        WSSRelay["WSS 模型中继网关 (子协议 podpond-relay-v1)"]
    end

    subgraph L3["3. 无凭证隔离推理与监护层 (Go + Watchdog + Executor)"]
        NormaWorker["Go Norma Worker (Norma v0.4.4 · 零 K8s 凭证 · 仅 bind observe_demo_app)"]
        Watchdog["独立 Watchdog (10s 心跳与租约超时熔断 · 30d Spill 清理)"]
        Executor["独立 Action Executor (Server-Side Dry-Run Diff · 变更后健康复查)"]
    end

    subgraph L4["4. 集群基础设施与观测源 (K3s + Prometheus + Alertmanager)"]
        K3sObserver["K3s 只读观测 (podpond-observer ServiceAccount)"]
        K3sWriter["K3s 受限变更 (podpond-action-executor ServiceAccount)"]
        PromAM["Prometheus 指标与 Alertmanager Webhook"]
        ExtMCP["外部只读 MCP 工具提供方"]
    end

    ReactUI <--> ElectronMain
    ElectronMain --- TauriTray
    ElectronMain <--> MCPBridge
    MCPBridge <--> ExtMCP

    ElectronMain <-->|"HTTPS API + SSE 游标"| FastAPI
    FastAPI --- SSE
    ElectronMain <-->|"WSS podpond-relay-v1 (设备票据)"| WSSRelay
    WSSRelay --- FastAPI

    FastAPI <--> PG
    FastAPI <--> Redis
    NormaWorker <-->|"HTTPS 租约领取 & 只读观测"| FastAPI
    NormaWorker <-->|"OpenAI 兼容中继 /relay/v1"| WSSRelay
    Watchdog <--> PG
    Executor <--> PG
    FastAPI -->|"Dry-Run Preview API"| Executor

    PromAM -->|"Bearer Webhook"| FastAPI
    FastAPI -->|"只读列表/日志/指标"| K3sObserver
    FastAPI -->|"PromQL 范围查询"| PromAM
    Executor -->|"已批复 Deployment/Scale 写入"| K3sWriter
```

---

## 🐸 自适应思考强度（6 级奶蛙进化徽章）

Router 支持在对话时为不同故障复杂度指定 6 档推理思考等级（定义于 [`src/components/brand/thinkingLevels.ts`](src/components/brand/thinkingLevels.ts)），在响应速度与深层证据交叉验证间取得平衡：

| 徽章 | 等级 ID | 标识 | 显示名称 | 奶蛙形态 | 适用排查范围 | 主题色 |
| :---: | :---: | :---: | :---: | :---: | --- | :---: |
| <img src="docs/assets/thinking/none.png" width="36" alt="NONE 奶蛋" /> | `none` | `NONE` | 关闭 | 奶蛋 | 仅执行单维状态核查 | `#94A3B8` |
| <img src="docs/assets/thinking/low.png" width="36" alt="LOW 奶豆" /> | `low` | `LOW` | 低 | 奶豆 | 最多 2 步只读观测 | `#60A5FA` |
| <img src="docs/assets/thinking/mid.png" width="36" alt="MID 小奶蛙" /> | `mid` | `MID` | 标准 | 小奶蛙 | 多维排查与复核（默认） | `#22C55E` |
| <img src="docs/assets/thinking/high.png" width="36" alt="HIGH 奶蛙" /> | `high` | `HIGH` | 高 | 奶蛙 | 日志与事件交叉分析 | `#F59E0B` |
| <img src="docs/assets/thinking/max.png" width="36" alt="MAX 奶格玛" /> | `max` | `MAX` | 深度 | 奶格玛 | 并发信号与依赖溯源 | `#F97316` |
| <img src="docs/assets/thinking/ultra.png" width="36" alt="ULTRA 奶神" /> | `ultra` | `ULTRA` | 最高 | 奶神 | 全量上下文与附件核查 | `#EAB308` |

---

## 🛡️ 24 项 Agent 工具目录与安全护栏

控制面 [`backend/app/tools.py`](backend/app/tools.py) 统一注册并暴露 **24 项内置工具**（连接桌面端只读 MCP 服务后还可动态挂载 `mcp:{serverId}:{toolName}` 扩展工具）：

### 24 项内置工具清单

| 分类 | 数量 | 工具 ID | 权限级别 | 核心能力说明 |
| :--- | :---: | :--- | :---: | --- |
| **受控工作区与终端** | 6 | `read_file`、`list_directory`、`search_files` | `read` | 分页读取受控工作区 YAML/脚本/Runbook，目录浏览与正则检索（屏蔽敏感目录） |
| | | `write_file`、`edit_file` | `guarded` | 按目录白名单写入草稿/报告，按精确锚点块局部替换并输出前后 Diff 预览 |
| | | `run_sandbox_command` | `approval` | 在隔离只读 Worktree 沙箱内执行限时排查命令，禁止修改线上集群凭证 |
| **K3s & Prometheus 观测** | 6 | `list_pod_readiness`、`list_k8s_events`、`tail_pod_logs`、`inspect_deployment_rollout`、`inspect_service_endpoints`、`query_workload_metrics` | `read` | 实时采集容器就绪与重启、K8s 事件、脱敏日志、发布历史、EndpointSlice 及 10 分钟 CPU/内存/HTTP 错误率 |
| **Agent 扩展上下文** | 4 | `read_k8s_manifest`、`preview_dry_run_diff`、`read_incident_memory` | `read` | 读取脱敏 YAML、触发 Server-Side Dry-Run 差异预览、检索历史告警指纹经验 |
| | | `write_postmortem_note` | `guarded` | 将本轮工具观测证据链、审批决策流水与根因总结结构化持久化为复盘档案 |
| **协同调度与 Spill 日志** | 3 | `dispatch_worker_thread`、`delegate_sre_team` | `dispatch` | 派发独立事务至 Worker；或并行调度现象诊断与恢复复核两个无写权限子智能体 |
| | | `query_spill_log` | `read` | 按事务中的日志引用（`refId` + 50 行游标）分页拉取完整脱敏原始容器日志 |
| **受审批变更与验收** | 5 | `k8s_scale_deployment`、`k8s_rollout_deployment`、`k8s_patch_resources`、`recover_redis` | `approval` | 预览并执行受边界策略约束的扩容、镜像回滚、内存上限调整或零副本依赖恢复 |
| | | `verify_cluster_health` | `read` | 获准变更写入集群后自动核对目标工作负载副本就绪与恢复状态 |

### 分级权限与 Watchdog 熔断防线

1. **RBAC 与权限分级矩阵（真实集群 `L0`–`L2` / 演示模式 `L0`–`L3`）**：
   - **L0 只读观测**：Pod、事件、日志、发布、服务端点、指标与 Spill 原始日志读取直接放行，写入操作审计。
   - **L1 工作负载变更**：严格收敛在策略配置声明的目标与边界内（默认策略 [`backend/app/policy.py`](backend/app/policy.py) 限定 `demo-app` 命名空间：`order-api` 扩缩 1–3 副本、内存 Limit 128–2048 MiB、镜像回滚，以及 `redis-store` 零副本恢复），且每笔提案绑定目标 UID、`resourceVersion`、15 分钟 TTL 与不可变 SHA-256 摘要，执行时支持 `manual`（人工审批）、`timeout_auto`（超时自动复核，15–3600 s）与 `full_auto` 三级授权策略。
   - **L2 / L3 硬权限边界**：非白名单命名空间、Secret 读取、容器 `exec`、任意 bash/任意资源写入在适配器与 ServiceAccount 层面直接拒绝。
2. **Watchdog 心跳监护与循环熔断**：
   - 独立进程 [`backend/app/watchdog.py`](backend/app/watchdog.py) 每 `10 s` 扫描一次诊断租约与 Worker 心跳；当检测到 Worker 心跳失联（`STALE`）、死循环或超限重试时自动标记状态并阻断异常任务（`CIRCUIT_BROKEN` / `LOOP_DETECTED`），并每小时按保留期（默认 `30` 天，可配 `1–3650` 天）批量清理过期 Spill 记录。

---

## 📊 隔离基准测试对比（N=20）

仓库附带自动化基准测试脚本 [`backend/tests/benchmark_diagnostic_lifecycle.py`](backend/tests/benchmark_diagnostic_lifecycle.py) 与实测原始采样数据 [`src/data/diagnostic-benchmark.json`](src/data/diagnostic-benchmark.json)（2026-11-30 于 Windows AMD64 / Python 3.12.10 按统一报文估算口径生成）。

- **测试方法**：连续运行 **20 轮** 独立顺序回环测试，每轮向回环 API 注入 **64 条混合告警**（1 条有效故障告警 + 24 条重复告警 + 24 条跨命名空间 `monitoring` 告警 + 15 条 `Watchdog` 监控信号，总计 **1,280 条**），在相同模拟集群适配器、同一报文字符估算公式（`len // 4`，完整计入各轮 `messages`、`tools` schema 与响应载荷）下，对比 **PodPond（含真实 Go Worker 隔离启动与变更后健康验收）** 与 **无 Fast Path 抑噪、无 Spill 日志压缩的单 ReAct 内存循环对照组**。

| 评估指标 | PodPond 智能运维系统 | 单 ReAct 对照组 | 实测差距 / 收益 |
| :--- | :---: | :---: | :--- |
| **单批次平均 Token 消耗** | **`3,089` tokens** | `74,082` tokens | **-95.83%**（约 24.0× 降耗，统一 `len // 4` 同口径估算） |
| **噪音告警拦截率** | **`98.44%`**（`1,260 / 1,280`） | `0.00%`（`0 / 1,280`） | 每批 63/64 条零 Token 过滤 |
| **单批次平均诊断次数** | **`1.0` 次/批** | `128.0` 次/批 | **-99.2%**（减少重复全量遍历） |
| **并发级联根因命中** | **`1/1` 命中（识别 `redis-store` 级联）** | `0/1`（仅排查单目标） | 具备跨服务拓扑级联提示 |
| **端到端链路耗时（Mean / P95）** | **`2.13 s`（`2133.03 ms`） / `2.52 s`（`2520.95 ms`）** | `1.31 s`（`1314.21 ms`） / `1.72 s`（`1723.10 ms`） | PodPond 计入 Go Worker 进程冷启动、Dry-Run 与健康验收 |

<div align="center">

| Token 消耗与降噪精准度对比 | 20 轮独立回环端到端耗时分布 |
| :---: | :---: |
| ![效率与降噪对比](docs/assets/bench-efficiency.webp) | ![20 轮时延分布](docs/assets/bench-latency.webp) |

</div>

### 复现实验数据

在仓库根目录执行以下命令（需提前安装 Go 工具链与 `backend` `uv` 环境，且本机诊断健康端口空闲）：

```powershell
$benchmarkWorker = Join-Path ([System.IO.Path]::GetTempPath()) 'podpond-benchmark-worker.exe'
Push-Location backend/worker-go
go build -o $benchmarkWorker ./cmd/worker
Pop-Location

Push-Location backend
$env:PYTHONPATH = (Get-Location).Path
uv run --locked python tests/benchmark_diagnostic_lifecycle.py --worker $benchmarkWorker --runs 20 --output ../src/data/diagnostic-benchmark.json
Pop-Location
```

---

## 🚀 快速开始与开发工作流

### 1. 环境准备

- **前端与桌面端**：Node.js `22`、npm、Rust MSVC `1.97.1`（见 [`rust-toolchain.toml`](rust-toolchain.toml)）、Visual Studio C++ Build Tools 与 Windows SDK（用于 Electron `45.4.1` 与 Tauri `2` 系统托盘编译）。
- **控制面与 Worker**：Python `3.12` + `uv`、Go `1.26.3`（[`backend/worker-go/go.mod`](backend/worker-go/go.mod) 与 [`.github/workflows/ci.yml`](.github/workflows/ci.yml) 已统一自动对齐）。

### 2. 前端与桌面客户端启动

```powershell
# 安装锁定依赖
npm ci

# 方式 A：启动纯浏览器演示控制台 (http://127.0.0.1:5173)
npm run dev

# 方式 B：编译 Electron 主进程与 Tauri 2 托盘侧车并启动桌面客户端
npm run desktop:dev

# 方式 C：一键拉起本地 WSL K3s + 控制面 + Worker 真实联调环境 (详见 backend/deploy/local/README.md)
npm run dev:real
# 停止联调进程
npm run dev:real:stop

# 构建 Windows x64 NSIS 安装包 (输出至 release/podpond/PodPond-0.1.0-Setup.exe)
npm run package:win
```

> 桌面端内置 **Focus 风格组件检查器**：在「设置 → 快捷键与开发工具」或按 `Ctrl+Shift+X` 切换检查状态，单击锁定组件属性，`Esc` 退出；「设置 → 模型与 API」支持配置兼容 Chat Completions 的服务（如 DeepSeek 官方基址 `https://api.deepseek.com`，模型标识支持 `deepseek-flash` 等），密钥由 Electron 主进程加密保存。

### 3. 本地控制面 SQLite 快速验证

在 `backend/` 目录下运行最小化 SQLite + 回环调试实例（令牌仅用于本机开发测试，切勿用于生产）：

```powershell
$env:PODPOND_DATABASE_URL = 'sqlite+aiosqlite:///./podpond-local.db'
$env:PODPOND_DEV_OPERATOR_TOKEN = 'replace-with-local-operator-token'
$env:PODPOND_ALERTMANAGER_TOKEN = 'replace-with-dedicated-local-webhook-token'
uv sync --locked --python 3.12
uv run --locked uvicorn app.main:app --host 127.0.0.1 --port 8000 --no-proxy-headers
```

如需连接真实只读 kubeconfig，额外设置 `PODPOND_CLUSTER_MODE=kubeconfig`、`PODPOND_KUBECONFIG_PATH` 与 `PODPOND_KUBECONFIG_CONTEXT`；生产部署需配置 PostgreSQL (`postgresql+asyncpg://`)、Redis、OIDC PKCE 与独立 `podpond-action-executor`（详见 [`backend/deploy/README.md`](backend/deploy/README.md) 与 [`backend/deploy/local/README.md`](backend/deploy/local/README.md)）。

### 4. 全栈检查与测试矩阵

以下命令与 CI 工作流 [`.github/workflows/ci.yml`](.github/workflows/ci.yml) 保持同步：

```powershell
# 1. 前端类型检查、ESLint、Vitest 单测、生产构建与 Electron 编译
npm run typecheck
npm run lint
npm test -- --run
npm run build
npm run desktop:compile

# 2. Python FastAPI 控制面测试 (在 backend/ 下运行)
uv run --locked python -m pytest -q
# 可选环境变量：
#   $env:PODPOND_TEST_POSTGRES_URL  -> 启用真实 PostgreSQL 并发与事件回放测试
#   $env:PODPOND_TEST_NORMA_BINARY  -> 启用 FastAPI 与真实 Go Norma Worker 联调测试

# 3. Go Norma Worker 单测与竞态检查 (在 backend/worker-go/ 下运行)
go test -count=1 ./...
go test -race ./...

# 4. Windows Tauri 2 系统托盘侧车检查
cargo test --manifest-path src-tauri/Cargo.toml
```

---

## 📡 控制面 API 参考

控制面业务路由均挂载于 `/api/v1` 前缀下，探针与指标接口位于根路径；事件载荷格式为 `{ id, timestamp, type, payload }`，对应领域模型与客户端契约位于 `src/types/` 与 [`src/services/apiClient.ts`](src/services/apiClient.ts)。

<details>
<summary>点击展开完整 API 路由表（Console / Router / Approvals / Model Relay / Worker / Observability）</summary>

| 分类 | 方法 | 路径 | 说明 |
| :--- | :--- | :--- | --- |
| **控制台与会话** | `GET` | `/api/v1/auth/session` | 返回当前 OIDC/开发操作员身份与角色集合 |
| | `GET` | `/api/v1/console/snapshot` | 拉取控制台全量状态快照、能力开关与最新 SSE 事件游标 |
| | `GET` | `/api/v1/console/availability` | 检查集群连接、模型中继在线状态与活跃模型列表 |
| | `GET` | `/api/v1/events/stream?after=…` | SSE 实时事件流，支持 `thread_id` 过滤与 `Last-Event-ID` 断点续传 |
| | `GET` | `/api/v1/benchmark/live` | 获取当前控制台实时指标与基准统计 |
| **Router 与事务** | `POST` | `/api/v1/router/tasks` | 提交自然语言排障指令（限 2,000 字、最多 4 个附件、支持 `thinkingLevel` 与行动预览）或 `{ objectives, threadId? }` 批量任务，返回 `{ threadIds }` |
| | `GET` | `/api/v1/threads/{thread_id}` | 读取指定诊断事务详情、执行步骤与当前待审提案 |
| | `POST` | `/api/v1/threads/{thread_id}/children` | 派生指定目标与只读观测类型的子诊断任务 |
| | `POST` | `/api/v1/threads/{thread_id}/cancel` | 取消仍在 `queued` 等待中的诊断事务并写入审计 |
| | `GET` | `/api/v1/sessions/{session_id}` | 读取会话历史归档 |
| **工具与集群只读** | `GET` | `/api/v1/tools` | 列出 24 项内置工具及桌面端已挂载只读 MCP 工具目录 |
| | `POST` | `/api/v1/tools/{tool_id}/run` | 直接执行受控只读观测工具（`list_pod_readiness`、`list_k8s_events`、`tail_pod_logs`、`inspect_deployment_rollout`、`inspect_service_endpoints`、`query_workload_metrics`） |
| | `GET` | `/api/v1/spill/{ref_id}?cursor=…` | 按每页 50 行游标分页拉取脱敏原始日志 |
| | `GET` | `/api/v1/pods/{name}/logs?previous=true\|false` | 读取当前容器或上一次崩溃退出容器的限量日志 |
| **审批、策略与通知** | `POST` | `/api/v1/threads/{thread_id}/scale-proposals` | 为允许扩容的目标生成副本变更 Dry-Run 提案 |
| | `POST` | `/api/v1/threads/{thread_id}/remediation-proposals` | 生成内存限额调整、镜像回滚或 Redis 恢复 Dry-Run 提案 |
| | `POST` | `/api/v1/threads/{thread_id}/approve` | 按 `{ proposalId }` 批复变更并交由独立执行器写入与健康复查 |
| | `POST` | `/api/v1/threads/{thread_id}/reject` | 驳回 `{ proposalId }` 并附带人工约束 `instruction` 触发重规划 |
| | `POST` | `/api/v1/threads/{thread_id}/hold-approval` | 暂缓自动审批队列中的待审提案，锁定为人工复核 |
| | `GET` / `POST` | `/api/v1/policy/authorization` | 读取或切换 `manual` / `timeout_auto` / `full_auto` 三级授权策略 |
| | `GET` / `POST` | `/api/v1/notifications/webhook` | 查询或更新出站通知 Webhook 配置（支持 `/notifications/webhook/test` 测试） |
| **模型中继与 MCP** | `GET` / `POST` | `/api/v1/relay/devices` | 查询当前操作员已登记设备或注册本机桌面中继 |
| | `POST` | `/api/v1/relay/devices/{device_id}/revoke` | 吊销设备并终止未完成的模型租约 |
| | `POST` | `/api/v1/relay/session-ticket` | 签发单次 WebSocket 中继连接票据 |
| | `WebSocket` | `/api/v1/relay/session` | 使用子协议 `podpond-relay-v1` 建立并发多路模型与 MCP 推理中继 |
| | `POST` | `/api/v1/relay/active-model` | 切换中继当前使用的活跃模型 |
| | `POST` | `/api/v1/relay/optimize-prompt` | 通过中继调用提示词优化能力（支持流式 SSE） |
| | `POST` | `/api/v1/relay/mcp/call` | 代理执行桌面端登记的只读 MCP 工具并记入审计 |
| | `POST` | `/api/v1/relay/claim`、`/api/v1/relay/{job_id}/complete`、`/api/v1/relay/v1/chat/completions` | 桌面中继任务领取、完成回传及 OpenAI 兼容推理入口 |
| **Worker 内部契约** | `POST` | `/api/v1/internal/worker/claim` | 无集群凭证 Worker 领取单笔带租约只读诊断任务（空闲返回 204） |
| | `POST` | `/api/v1/internal/worker/observe` | 在当前活跃租约范围内执行单次受限只读集群观测 |
| | `POST` | `/api/v1/internal/worker/heartbeat`、`/api/v1/internal/worker/progress`、`/api/v1/internal/worker/complete`、`/api/v1/internal/worker/retry` | 上报 Worker 心跳、中间进度、最终摘要或瞬时故障重试释放 |
| | `POST` | `/api/v1/internal/worker/mcp/call` | Worker 在租约作用域内通过中继发起只读 MCP 查询 |
| **告警与可观测性** | `POST` | `/api/v1/webhooks/alertmanager` | 使用独立 Bearer 凭证接收 Alertmanager Webhook 并经过 Fast Path 降噪 |
| | `GET` | `/metrics` | 暴露控制面 OpenMetrics / Prometheus 运行指标（HTTP、SSE、告警、审批与中继） |
| | `GET` | `/health/live` · `/health/ready` | 控制面存活探针与依赖就绪探针（Database / Redis / Cluster） |

</details>

---

## 📄 第三方声明与致谢

- Worktree 拓扑视图与直角圆弧连线参考并改编自 MIT 协议开源项目 [DSH Better Sidebar `TasksGraph`](https://github.com/omdsh-dev/DSH-better-sidebar/blob/ecf8ebae73813c3bfabbd2a5837ba987e10697a4/src/client/TasksGraph.tsx)，完整版权与许可文本见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
- 隔离诊断引擎基于 Apache-2.0 协议开源项目 [Norma (`v0.4.4`)](https://github.com/Autumn-27/norma/blob/v0.4.4/LICENSE) 构建，详见 [`backend/worker-go/README.md`](backend/worker-go/README.md)。
- 本仓库当前在 `package.json` 中标记为 `"private": true`，完整发布说明与运行环境约定请参阅 [PodPond GitHub 仓库](https://github.com/XXXXXQ-0206/PodPond) 与 [在线文档站](https://xxxxxQ-0206.github.io/PodPond/)。
