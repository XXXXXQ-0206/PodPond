'use strict';

window.PODPOND_WIKI_PAGES = window.PODPOND_WIKI_PAGES || [];

(function () {
  const SVG_CHAOS_FLOW = `
    <div class="diagram-card">
      <div class="diagram-head"><span>图 6.2 · 故障注入、Watchdog 异常检测与熔断隔离流</span><span>Flowchart SVG</span></div>
      <div class="diagram-body">
        <svg viewBox="0 0 820 190" width="820" height="190" role="img" aria-label="混沌测试与 Watchdog 熔断控制流">
          <defs>
            <marker id="arrow-ch" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-line)" />
            </marker>
          </defs>
          <rect x="16" y="64" width="166" height="58" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="99" y="88" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--svg-text)">chaos_bench.py /</text>
          <text x="99" y="106" text-anchor="middle" font-size="11" fill="var(--svg-subtext)">Invoke-RealFault 注入</text>

          <rect x="216" y="64" width="176" height="58" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="304" y="88" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--svg-text)">租约超期 / 观测循环触发</text>
          <text x="304" y="106" text-anchor="middle" font-size="11" fill="var(--svg-subtext)">Watchdog 10s 心跳巡检</text>

          <polygon points="484,48 564,93 484,138 404,93" fill="var(--svg-group-fill)" stroke="var(--svg-node-stroke)" />
          <text x="484" y="90" text-anchor="middle" font-size="11" font-weight="600" fill="var(--svg-text)">尝试次数 &gt;= 8</text>
          <text x="484" y="105" text-anchor="middle" font-size="10" fill="var(--svg-subtext)">或检测循环?</text>

          <rect x="614" y="22" width="188" height="56" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="708" y="45" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--svg-text)">CIRCUIT_BROKEN</text>
          <text x="708" y="62" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">中止重排并写入复盘待人工核查</text>

          <rect x="614" y="108" width="188" height="56" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="708" y="131" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--svg-text)">RECOVERED / 提案执行</text>
          <text x="708" y="148" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">继续完成 Diff 审批与健康核验</text>

          <line x1="182" y1="93" x2="214" y2="93" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-ch)" />
          <line x1="392" y1="93" x2="402" y2="93" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-ch)" />
          <line x1="538" y1="74" x2="612" y2="52" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-ch)" />
          <line x1="538" y1="112" x2="612" y2="134" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-ch)" />
        </svg>
      </div>
    </div>
  `;

  const SVG_POLICY_CLASS = `
    <div class="diagram-card">
      <div class="diagram-head"><span>类模型 · ClusterPolicy 与 WorkloadRule 策略结构 (backend/app/policy.py)</span><span>Class Diagram SVG</span></div>
      <div class="diagram-body">
        <svg viewBox="0 0 820 205" width="820" height="205" role="img" aria-label="ClusterPolicy 与 WorkloadRule 类关系图">
          <defs>
            <marker id="arrow-cls" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-line)" />
            </marker>
          </defs>
          <rect x="44" y="24" width="320" height="156" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="204" y="48" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--svg-text)">ClusterPolicy</text>
          <line x1="44" y1="58" x2="364" y2="58" stroke="var(--svg-group-stroke)" />
          <text x="60" y="78" font-size="11.2" font-family="var(--font-mono)" fill="var(--svg-subtext)">+ namespaces: tuple[str, ...]</text>
          <text x="60" y="96" font-size="11.2" font-family="var(--font-mono)" fill="var(--svg-subtext)">+ workloads: tuple[WorkloadRule, ...]</text>
          <line x1="44" y1="110" x2="364" y2="110" stroke="var(--svg-group-stroke)" />
          <text x="60" y="130" font-size="11.2" font-family="var(--font-mono)" fill="var(--svg-text)">+ rule_for(target, namespace) -&gt; WorkloadRule</text>
          <text x="60" y="148" font-size="11.2" font-family="var(--font-mono)" fill="var(--svg-text)">+ is_allowed_namespace(ns) -&gt; bool</text>
          <text x="60" y="166" font-size="11.2" font-family="var(--font-mono)" fill="var(--svg-text)">+ validate_proposal(action, params)</text>

          <rect x="448" y="16" width="328" height="172" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="612" y="40" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--svg-text)">WorkloadRule</text>
          <line x1="448" y1="50" x2="776" y2="50" stroke="var(--svg-group-stroke)" />
          <text x="464" y="70" font-size="11.2" font-family="var(--font-mono)" fill="var(--svg-subtext)">+ name: str  ("order-api" | "redis-store")</text>
          <text x="464" y="88" font-size="11.2" font-family="var(--font-mono)" fill="var(--svg-subtext)">+ aliases: tuple[str, ...]</text>
          <text x="464" y="106" font-size="11.2" font-family="var(--font-mono)" fill="var(--svg-subtext)">+ actions: frozenset[str]</text>
          <text x="464" y="124" font-size="11.2" font-family="var(--font-mono)" fill="var(--svg-subtext)">+ min_replicas / max_replicas: int (1..20)</text>
          <text x="464" y="142" font-size="11.2" font-family="var(--font-mono)" fill="var(--svg-subtext)">+ min_memory_mib / max_memory_mib: int</text>
          <line x1="448" y1="154" x2="776" y2="154" stroke="var(--svg-group-stroke)" />
          <text x="464" y="174" font-size="11.2" font-family="var(--font-mono)" fill="var(--svg-text)">+ allows_action(kind, replicas, mem) -&gt; bool</text>

          <line x1="364" y1="102" x2="444" y2="102" stroke="var(--svg-line)" stroke-width="1.4" marker-end="url(#arrow-cls)" />
          <text x="404" y="94" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">1 .. N</text>
        </svg>
      </div>
    </div>
  `;

  window.PODPOND_WIKI_PAGES.push(
    {
      id: '4-desktop-and-frontend-client',
      section: '4. 桌面与前端客户端',
      title: '桌面与前端客户端 (Desktop & Frontend Client)',
      level: 1,
      sources: ['src/App.tsx', 'electron/main.ts', 'src-tauri/src/lib.rs', 'electron-builder.yml'],
      bodyHtml: `
        <h2 id="sec-client-layers">客户端三端协作结构</h2>
        <p>PodPond 的终端交付层由浏览器/渲染界面（React 18 + Vite 6 + Tailwind CSS v4）、安全主进程（Electron 45）与系统托盘侧车（Tauri 2 Rust 二进制）共同构成。桌面侧不仅渲染控制面投影状态，同时充当面向个人工作站的本地大模型凭证与只读 MCP 中继宿主。</p>
        <div class="child-grid">
          <button type="button" class="child-link-card" data-jump-page="4.1-react-console-application"><span class="child-link-title">4.1 React 控制台应用</span><span class="child-link-desc">7 大视图导航、RBAC 分层策略及全场景运行截图</span></button>
          <button type="button" class="child-link-card" data-jump-page="4.1.1-incident-and-agent-ui-components"><span class="child-link-title">4.1.1 事件流与智能体 UI 组件</span><span class="child-link-desc">AgentStream、ApprovalDiffPanel、WorktreeGraph 与预算控制</span></button>
          <button type="button" class="child-link-card" data-jump-page="4.1.2-state-management-and-api-services"><span class="child-link-title">4.1.2 状态管理与 API 服务层</span><span class="child-link-desc">ConsoleContext、Reducer、REST/SSE 与离线 Mock 切换</span></button>
          <button type="button" class="child-link-card" data-jump-page="4.2-electron-main-process-and-relay-bridge"><span class="child-link-title">4.2 Electron 主进程与中继桥接</span><span class="child-link-desc">DPAPI 密钥池、OIDC PKCE、podpond-relay-v1 与 MCP 过滤</span></button>
          <button type="button" class="child-link-card" data-jump-page="4.3-tauri-desktop-shell"><span class="child-link-title">4.3 Tauri 桌面托盘侧车</span><span class="child-link-desc">tray-sidecar.exe 行协议托管与 Windows 发行构建</span></button>
        </div>
      `,
    },
    {
      id: '4.1-react-console-application',
      section: '4. 桌面与前端客户端',
      title: '4.1 React 控制台应用 (React Console Application)',
      level: 2,
      sources: ['src/App.tsx', 'src/pages/ToolsPage.tsx', 'src/pages/WorkloadsPage.tsx', 'src/pages/EventsPage.tsx', 'src/pages/AuditWatchdogPage.tsx'],
      bodyHtml: `
        <h2 id="sec-page-catalog">1. 控制台 7 大主视图目录</h2>
        <div class="table-wrap">
          <table class="wiki-table">
            <thead><tr><th>页面标识</th><th>对应组件文件</th><th>核心视图能力</th></tr></thead>
            <tbody>
              <tr><td><code>agent</code></td><td>Agent 工作台</td><td>四栏协同视图：入口 Fast Path 漏斗、Router 对话与 Diff 审批、Worktree 树、K3s 检视器</td></tr>
              <tr><td><code>events</code></td><td><code>EventsPage.tsx</code></td><td>按事务过滤 SSE 事件流与 <code>trace.delta</code> 步骤回溯，联动 Spill 原始日志与 Markdown 复盘档案</td></tr>
              <tr><td><code>workloads</code></td><td><code>WorkloadsPage.tsx</code></td><td>展示 K3s Pod 就绪态势、容器日志检索、<code>--previous</code> 退出日志切换与自适应 CPU/内存指标曲线</td></tr>
              <tr><td><code>tools</code></td><td><code>ToolsPage.tsx</code></td><td>呈现 24 项受控能力目录（含读写/编辑/检索权限分级边界）及桌面端只读 MCP 扩展调试弹窗</td></tr>
              <tr><td><code>audit</code></td><td><code>AuditWatchdogPage.tsx</code></td><td>展示 L0–L3 RBAC 权限矩阵、全链路操作审计决策流水与 Watchdog 熔断演练触发</td></tr>
              <tr><td><code>benchmark</code></td><td><code>BenchmarkPage.tsx</code></td><td>呈现隔离基线实验结果图表及 <code>/api/v1/benchmark/live</code> 实时聚合指标</td></tr>
              <tr><td><code>settings</code></td><td><code>SettingsPage.tsx</code></td><td>管理模型 API Pool（经 Electron IPC 加密存储）、授权审批档位及本地 MCP 挂载点</td></tr>
            </tbody>
          </table>
        </div>
        <h2 id="sec-rbac-levels">2. RBAC 控制等级模型 (L0–L3)</h2>
        <div class="table-wrap">
          <table class="wiki-table">
            <thead><tr><th>权限等级</th><th>涵盖能力与受控对象</th><th>执行边界与拦截机制</th></tr></thead>
            <tbody>
              <tr><td><strong>L0 · 只读观测</strong></td><td>Pod 就绪、K8s 事件、截断日志、发布历史、EndpointSlice、Prometheus 指标、Dry-Run 预览、只读 MCP</td><td>经 <code>podpond-observer</code> SA 代理只读放行，限定命名空间与响应上限</td></tr>
              <tr><td><strong>L1 · 策略受限变更</strong></td><td><code>k8s_scale_deployment</code>（限 1–3 副本）、结构化复盘写入、受控目录草稿操作</td><td>经 <code>policy.py</code> <code>WorkloadRule</code> 数值边界检验；集群修改仍走审批与乐观锁</td></tr>
              <tr><td><strong>L2 · 高风险写变更 (HITL)</strong></td><td>版本回滚、内存调整（128–2048 MiB）、有状态恢复（<code>recover_redis</code> 0→1）、沙箱命令</td><td>隔离 <code>podpond-action-executor</code> 先产出 Dry-Run YAML Diff 后审批，自动模式下断线回退人工</td></tr>
              <tr><td><strong>L3 · 禁止越权动作</strong></td><td>容器 <code>exec</code>/Shell、跨命名空间删除（如 <code>kube-system</code>）、Secret 读取、MCP 写原语</td><td>K8s RBAC <code>resourceNames</code>、<code>ClusterPolicy</code>、<code>MCP_MUTATION_RE</code> 与 Go Schema 四重拒绝</td></tr>
            </tbody>
          </table>
        </div>
        <h2 id="sec-ui-screens">3. 控制台视图实机截屏</h2>
        <div class="figure-grid-2">
          <figure class="figure-card">
            <div class="figure-media js-lightbox-trigger" data-caption="图 4.1 · 工具目录页：24 项能力分级筛选与受控工作负载只读检查抽屉">
              <img src="./assets/tools-catalog.webp" alt="PodPond 工具目录界面" />
              <span class="figure-zoom-hint">放大查看</span>
            </div>
            <figcaption class="figure-caption"><strong>工具目录与 MCP 视图</strong>（<code>ToolsPage.tsx</code>）</figcaption>
          </figure>
          <figure class="figure-card">
            <div class="figure-media js-lightbox-trigger" data-caption="图 4.2 · 集群负载检视：日志关键词检索、--previous 崩溃前日志与 Redis 非 HTTP 指标曲线">
              <img src="./assets/workloads-k3s.webp" alt="PodPond K3s 集群页面" />
              <span class="figure-zoom-hint">放大查看</span>
            </div>
            <figcaption class="figure-caption"><strong>集群与负载视图</strong>（<code>WorkloadsPage.tsx</code>）</figcaption>
          </figure>
          <figure class="figure-card">
            <div class="figure-media js-lightbox-trigger" data-caption="图 4.3 · 故障事件页：trace.delta 步骤记录、Spill 引用与 Markdown 复盘档案">
              <img src="./assets/events-postmortem.webp" alt="PodPond 故障事件页面" />
              <span class="figure-zoom-hint">放大查看</span>
            </div>
            <figcaption class="figure-caption"><strong>事件归档与复盘视图</strong>（<code>EventsPage.tsx</code>）</figcaption>
          </figure>
          <figure class="figure-card">
            <div class="figure-media js-lightbox-trigger" data-caption="图 4.4 · 安全审计页：L0–L3 最小权限矩阵、审批审计流水与 Watchdog 熔断演练">
              <img src="./assets/audit-watchdog.webp" alt="PodPond 安全审计页面" />
              <span class="figure-zoom-hint">放大查看</span>
            </div>
            <figcaption class="figure-caption"><strong>安全审计与 Watchdog 视图</strong>（<code>AuditWatchdogPage.tsx</code>）</figcaption>
          </figure>
        </div>
      `,
    },
    {
      id: '4.1.1-incident-and-agent-ui-components',
      section: '4. 桌面与前端客户端',
      title: '4.1.1 事件流与智能体 UI 组件',
      level: 3,
      sources: ['src/components/incidents/', 'src/components/brand/thinkingLevels.ts', 'THIRD_PARTY_NOTICES.md'],
      bodyHtml: `
        <h2 id="sec-incident-components">1. 核心交互组件族</h2>
        <p><code>src/components/incidents/</code> 封装了面向异步 SSE 流、思考预算控制、子智能体拓扑与变更审核的专用界面组件：</p>
        <ul>
          <li><code>FastPathFunnel</code>：直观呈现告警入站总条数、SHA-256 去重及规则截留比例。</li>
          <li><code>AgentStream</code> 与 <code>TraceStepCard</code>：实时渲染主智能体观测序（<code>trace.delta</code>）与结果状态。</li>
          <li><code>SpillLogDrawer</code>：响应步骤卡片中的 <code>SpillRef</code> 引用，发起分页拉取完整原始脱敏日志。</li>
          <li><code>ApprovalDiffPanel</code>：对照展示 Server-Side Dry-Run 前后 YAML Diff、提案有效期，并支持附带人工修正指令的驳回重规划流程。</li>
          <li><code>WorktreeGraph</code>：展现 Root 与 <code>diagnostician</code> / <code>recovery_reviewer</code> 节点间的树/图结构关联；画布缩放及贝塞尔连线组件遵循 MIT 许可改编自 <strong>DSH Better Sidebar</strong> 的 <code>TasksGraph.tsx</code>（<code>THIRD_PARTY_NOTICES.md</code>）。</li>
        </ul>
        <h2 id="sec-thinking-profiles">2. 分级推理预算选择器 (NONE 至 ULTRA)</h2>
        <p>输入区提供 6 档推理预算配置（对应 <code>thinkingLevels.ts</code> 与后端 <code>worker/runtime.go</code> 约束），按故障复杂度限定允许的观测次数与模型轮次：</p>
        <div class="thinking-grid" id="thinkingGrid" role="tablist" aria-label="选择推理预算档位"></div>
        <div class="thinking-detail" id="thinkingDetailBox" aria-live="polite"></div>
        <h2 id="sec-interaction-traces">3. 核心工作流运行过程录制</h2>
        <div class="figure-grid-2">
          <figure class="figure-card">
            <div class="figure-media js-lightbox-trigger" data-caption="图 4.5 · 推理预算等级切换与流式指令规范化改写">
              <img src="./assets/demo-thinking-effort.gif" alt="思考深度调整与 Prompt 优化动画" />
              <span class="figure-zoom-hint">放大查看</span>
            </div>
            <figcaption class="figure-caption"><strong>指令增强与预算分级</strong>（经本地中继执行）</figcaption>
          </figure>
          <figure class="figure-card">
            <div class="figure-media js-lightbox-trigger" data-caption="图 4.6 · Worktree 多智能体协同树切换与子角色结论核查">
              <img src="./assets/demo-agent-tree.gif" alt="Worktree 协同树演示" />
              <span class="figure-zoom-hint">放大查看</span>
            </div>
            <figcaption class="figure-caption"><strong>Worktree 协同树与节点细节展开</strong></figcaption>
          </figure>
        </div>
        <figure class="figure-card">
          <div class="figure-media js-lightbox-trigger" data-caption="图 4.7 · Server-Side Dry-Run YAML Diff 预览、补充指令驳回与批准执行闭环">
            <img src="./assets/demo-hitl-diff.gif" alt="HITL 审批与 YAML Diff 执行动画" />
            <span class="figure-zoom-hint">放大查看</span>
          </div>
          <figcaption class="figure-caption"><strong>Dry-Run Diff 审查、驳回重规划与后置健康核验闭环</strong></figcaption>
        </figure>
      `,
    },
    {
      id: '4.1.2-state-management-and-api-services',
      section: '4. 桌面与前端客户端',
      title: '4.1.2 状态管理与 API 服务层',
      level: 3,
      sources: ['src/state/ConsoleContext.ts', 'src/state/ConsoleProvider.tsx', 'src/state/consoleReducer.ts', 'src/services/apiClient.ts', 'src/services/mockApi.ts', 'src/services/mockSseEngine.ts'],
      bodyHtml: `
        <h2 id="sec-state-provider">1. ConsoleContext 与状态归约器</h2>
        <p>前端状态集中在 <code>src/state/</code> 管理：<code>ConsoleContext.ts</code> 暴露统一的状态访问契约（当前页面 <code>page</code> 覆盖 7 大视图、<code>connection</code> 状态为 <code>connecting | connected | disconnected</code>，以及 <code>approve</code>、<code>rejectAndReplan</code>、<code>holdApproval</code> 与 <code>runWatchdogDrill</code> 动作）。所有从初始 <code>/api/v1/console/snapshot</code> 或 SSE 事件帧抵达的增量均经由纯函数 <code>consoleReducer.ts</code> 合并投射，确保时间序稳定与断线重连幂等。</p>
        <h2 id="sec-api-adapters">2. 实机客户端与离线 Mock 双模式切换</h2>
        <p><code>src/services/</code> 隔离了接口传输层实现：在 Electron 桌面宿主体内运行时通过 <code>electronApiClient.ts</code> 经 IPC / OIDC 令牌对接真实 FastAPI 控制面；而在纯粹静态浏览器开发模式（<code>npm run dev</code>）下自动回退至 <code>mockApi.ts</code> 与 <code>mockSseEngine.ts</code>，基于 <code>mockData.ts</code>、<code>mockProposals.ts</code> 与 <code>mockSpill.ts</code> 完整模拟异步推理推演、Diff 审批流及 Watchdog 熔断恢复演练。</p>
      `,
    },
    {
      id: '4.2-electron-main-process-and-relay-bridge',
      section: '4. 桌面与前端客户端',
      title: '4.2 Electron 主进程与中继桥接',
      level: 2,
      sources: ['electron/main.ts', 'electron/preload.ts', 'electron/deepseek.ts', 'electron/model-pool.ts', 'electron/model-relay.ts', 'electron/mcp.ts', 'electron/mcp-protocol.ts'],
      bodyHtml: `
        <h2 id="sec-dpapi-keys">1. 本地凭证主权与加密密钥池</h2>
        <p>桌面端禁止将外部大模型 API Key 上传或持久保存至远端 Kubernetes Secret。<code>electron/deepseek.ts</code> 通过 Electron <code>safeStorage</code>（Windows 下由操作系统 DPAPI 提供保护）将多份凭据密文保存于用户本机数据目录 <code>model-api/profiles.json</code>，并由 <code>model-pool.ts</code> 自动维护余额检测与多 Key 故障转移冷却。</p>
        <h2 id="sec-wss-bridge">2. podpond-relay-v1 双向中继协议</h2>
        <ol>
          <li>用户经系统浏览器完成 OIDC S256 PKCE 登录后，主进程注册本机设备（<code>POST /api/v1/relay/devices</code>）并换取 20 秒一次性短期连接票据（<code>/api/v1/relay/session-ticket</code>）。</li>
          <li>建立基于系统融合 CA 证书验证的双向 WebSocket 连接（子协议 <code>podpond-relay-v1</code>）。</li>
          <li>控制面按 <code>assigned-observation-v1..v4</code> 作用域限制向桌面端派发脱敏后的 JSON 推理任务（<code>bounded_evidence</code> 严格限制嵌套深度 6、数组长度 30），由本机代理请求大模型并流式回传响应。</li>
        </ol>
        <h2 id="sec-mcp-filter">3. 本地与外部只读 MCP 安全拦截</h2>
        <p>操作员在设置页配置的 MCP 工具同时受到双端安全限制：<code>electron/mcp.ts</code> 拒绝包含管道与重定向等 Shell 元字符的 <code>stdio</code> 启动指令，HTTP 端点仅限 <code>https://</code> 或回环地址；<code>mcp-protocol.ts</code> 联合控制面 <code>relay.py</code> 读取工具注解与正则表达式 <code>MCP_MUTATION_RE</code> 剔除一切存在写入/删除/执行倾向的工具描述，仅允许通过只读工具并记入审计流水。</p>
      `,
    },
    {
      id: '4.3-tauri-desktop-shell',
      section: '4. 桌面与前端客户端',
      title: '4.3 Tauri 桌面托盘侧车 (Tauri Desktop Shell)',
      level: 2,
      sources: ['src-tauri/src/lib.rs', 'src-tauri/Cargo.toml', 'electron-builder.yml'],
      bodyHtml: `
        <h2 id="sec-tray-protocol">1. Rust 托盘侧车协同机制</h2>
        <p>针对部分桌面环境在主窗口隐藏或系统关闭行为中原生 Electron 托盘稳定性差异，项目使用 Tauri 2 构建了独立极轻量的 Rust 二进制侧车（<code>podpond-tray.exe</code>，打包后置入 <code>resources/tray-sidecar.exe</code>）。Electron 主进程通过子进程标准输入输出（stdin/stdout）行级 JSON 协议与侧车交互（如 <code>tray.ready</code>、<code>tray.toggle</code> 与 <code>host.shutdown</code>）：关闭主界面窗口时仅隐匿渲染窗体，维持进程在系统托盘后台常驻，保障模型中继与事件提醒持续在线。</p>
        <h2 id="sec-packaging-notes">2. 打包配置与交付形式</h2>
        <p>依据 <code>electron-builder.yml</code>，Windows x64 目标产物构建为 <code>release/podpond/PodPond-0.1.0-Setup.exe</code>（当前版本 <code>0.1.0</code> 为未签名 NSIS 安装程序，<code>appId: dev.super-aiops.console</code>）及便携免安装目录 <code>release/podpond/win-unpacked/PodPond.exe</code>。托盘协议解析与状态机由 Windows CI 任务 <code>rust-tray-check</code>（<code>cargo test --manifest-path src-tauri/Cargo.toml</code>）持续检验。</p>
      `,
    },
    {
      id: '5-deployment-and-operations',
      section: '5. 部署与运维',
      title: '部署与运维概览 (Deployment & Operations)',
      level: 1,
      sources: ['backend/deploy/README.md', 'backend/deploy/namespace.yaml'],
      bodyHtml: `
        <h2 id="sec-ops-scope">集群运行架构概览</h2>
        <p>生产及本地复现均在专用控制命名空间 <code>podpond-system</code> 中划分多角色独立 Deployment 部署，并通过标签 <code>podpond.io/install-phase</code> 分阶段调度就绪顺序：<code>api</code>（控制面）→ <code>executor</code>（内网变更执行器）→ <code>watchdog</code>（心跳监护与清理）→ <code>worker</code>（零 K8s 凭证 Go Norma 进程）。业务观测与受控自愈目标默认限定在独立命名空间 <code>demo-app</code>。</p>
        <div class="child-grid">
          <button type="button" class="child-link-card" data-jump-page="5.1-container-build-and-compose"><span class="child-link-title">5.1 容器构建与 Compose 编排</span><span class="child-link-desc">python:3.12-slim 多阶段镜像与非 root 运行基线</span></button>
          <button type="button" class="child-link-card" data-jump-page="5.2-kubernetes-manifests-and-kustomize"><span class="child-link-title">5.2 K8s 清单与 Kustomize 隔离</span><span class="child-link-desc">只读/写 SA、数据库网络策略与 Traefik 路由分层</span></button>
          <button type="button" class="child-link-card" data-jump-page="5.3-local-cluster-bootstrap"><span class="child-link-title">5.3 本地 K3s 集群引导</span><span class="child-link-desc">Start-LocalPodPond.ps1 与 WSL podman 实例启动流程</span></button>
          <button type="button" class="child-link-card" data-jump-page="5.3.1-monitoring-stack-and-alert-pipeline"><span class="child-link-title">5.3.1 监控栈与告警管道</span><span class="child-link-desc">Prometheus 采集规则与 Alertmanager 签名推送</span></button>
          <button type="button" class="child-link-card" data-jump-page="5.3.2-oidc-(keycloak)-and-demo-workloads"><span class="child-link-title">5.3.2 OIDC (Keycloak) 与演示负载</span><span class="child-link-desc">Keycloak S256 PKCE 认证部署与 order-api/redis-store</span></button>
          <button type="button" class="child-link-card" data-jump-page="5.4-preflight-checks"><span class="child-link-title">5.4 预检校验脚本 (Preflight)</span><span class="child-link-desc">静态权限反演与非侵入式集群安全核验步骤</span></button>
        </div>
      `,
    },
    {
      id: '5.1-container-build-and-compose',
      section: '5. 部署与运维',
      title: '5.1 容器构建与 Compose 编排',
      level: 2,
      sources: ['backend/Dockerfile', 'backend/compose.yaml'],
      bodyHtml: `
        <h2 id="sec-dockerfile">1. 多阶段精简镜像构建 (backend/Dockerfile)</h2>
        <p>后端控制面镜像以 <code>ghcr.io/astral-sh/uv:0.12.2</code> 与 <code>python:3.12-slim</code> 执行多阶段构建：</p>
        <ul>
          <li>通过 <code>uv sync --frozen --no-dev --no-install-project</code> 在隔离虚拟环境（<code>/opt/venv</code>）中精确锁定依赖并预编译字节码。</li>
          <li>运行身份切换至非特权系统 UID/GID <code>10001:10001</code>，开放 8000 端口，启动入口在应用启动前自动运行 <code>alembic upgrade head</code>，并显式设置 Uvicorn 防滥用参数：<code>--no-proxy-headers --ws-max-size 65536 --ws-max-queue 4 --ws-per-message-deflate false</code>。</li>
        </ul>
        <h2 id="sec-compose-sec">2. 本地容器安全强化策略</h2>
        <p>本地调试用的 <code>backend/compose.yaml</code> 对 <code>api</code> 服务施加了与集群环境一致的容器加固配置（<code>read_only: true</code>、仅挂 16 MB <code>tmpfs /tmp</code>、禁止提权与删除全部 Capabilities），保障开发行为与线上约束一致。</p>
      `,
    },
    {
      id: '5.2-kubernetes-manifests-and-kustomize',
      section: '5. 部署与运维',
      title: '5.2 Kubernetes 清单与 Kustomize (K8s Manifests)',
      level: 2,
      sources: ['backend/deploy/kustomization.yaml', 'backend/deploy/readonly.yaml', 'backend/deploy/executor.yaml', 'backend/deploy/storage-policy.yaml', 'backend/deploy/traefik-private.example.yaml'],
      bodyHtml: `
        <h2 id="sec-rbac-manifests">1. 最小权限 ServiceAccount 与 RBAC 划分</h2>
        <ul>
          <li><code>readonly.yaml</code>（<code>podpond-observer</code>）：授予对 <code>demo-app</code> 命名空间内 Pod、Logs、ReplicaSet、Event、EndpointSlice 与 Deployment 的严格 <code>get / list</code> 只读权限，不开放 Secret 读取与写动词。</li>
          <li><code>executor.yaml</code>（<code>podpond-action-executor</code>）：仅暴露集群内网 ClusterIP；RBAC Role 的 <code>resourceNames</code> 严密收敛于 <code>order-api</code> 与 <code>redis-store</code>，阻断对其它负载或集群级资源的越权更改。</li>
        </ul>
        <h2 id="sec-network-policies">2. 存储网络策略与 Traefik 接入隔离</h2>
        <p><code>storage-policy.yaml</code>（<code>podpond-storage</code> NetworkPolicy）限制 PostgreSQL（5432）与 Redis（6379）仅允许来自 <code>podpond-api</code>、<code>podpond-action-executor</code> 与 <code>podpond-watchdog</code> 标签实体的入站通信，直接隔离外部 Pod 与 Worker 进程对核心存储层的网络访问。公网或局域网入口按身份用途切分为三类独立 Traefik IngressRoute（操作员 API、Alertmanager Webhook 入口及内部 Worker 接入点）。</p>
      `,
    },
    {
      id: '5.3-local-cluster-bootstrap',
      section: '5. 部署与运维',
      title: '5.3 本地 K3s 集群引导 (Local Cluster Bootstrap)',
      level: 2,
      sources: ['backend/deploy/local/README.md', 'backend/deploy/local/Start-LocalPodPond.ps1', 'backend/deploy/local/bootstrap.py', 'backend/deploy/local/verify.py'],
      bodyHtml: `
        <h2 id="sec-local-bootstrap">1. podpond-local 运行环境引导</h2>
        <p>针对 Windows 单机开发验证环境，项目通过 WSL 内置容器运行时驱动专用的 K3s 节点（<code>podpond-local</code>）。操作员运行 <code>backend/deploy/local/Start-LocalPodPond.ps1</code> 时，脚本执行以下步骤：</p>
        <ol>
          <li>检验本地隔离数据目录 <code>%LOCALAPPDATA%/PodPond/runtime/kubeconfig.yaml</code> 与节点就绪状况，必要时自动唤起 WSL 容器 <code>podman start podman-podpond-validation / podpond-local</code>。</li>
          <li>等待节点 <code>Ready</code> 及网关组件 <code>deployment/podpond-private-traefik</code> 进入健康状态，同时调用 <code>gateway/Start-GatewayForward.ps1</code> 建立本地回环 HTTPS 端口映射（如 28443）。</li>
          <li>当指定 <code>-OpenDesktop</code> 参数时，直接加载内置配置好的桌面客户端与 <code>verify.py</code> 进行真集群验收。</li>
        </ol>
      `,
    },
    {
      id: '5.3.1-monitoring-stack-and-alert-pipeline',
      section: '5. 部署与运维',
      title: '5.3.1 监控栈与告警管道 (Monitoring & Alerts)',
      level: 3,
      sources: ['backend/deploy/local/monitoring/prometheus.yaml', 'backend/deploy/local/monitoring/alertmanager.yaml', 'backend/deploy/local/monitoring/rules.yaml'],
      bodyHtml: `
        <h2 id="sec-prom-rules">1. 指标抓取与预设告警规则</h2>
        <p>在独立命名空间 <code>monitoring</code> 中部署了 Prometheus、Alertmanager 与 kube-state-metrics。依据 <code>rules.yaml</code>，系统实时监测三类代表性生产异常特征：</p>
        <ul>
          <li><code>DemoOrderRedisUnavailable</code>：判定依据 <code>min(podpond_order_redis_available{namespace="demo-app"}) == 0</code> 持续 10s，指示 <code>order-api</code> 到下游依赖 <code>redis-store</code> 的连通性丧失。</li>
          <li><code>DemoOrderApiHighTraffic</code>：监测健康探测接口请求速率超阈值持续 5s。</li>
          <li><code>DemoPodOOMKilled</code>：直接检索容器最后退出状态或终止原因为 <code>OOMKilled</code>，捕捉内存 limit 溢出重启事件。</li>
        </ul>
        <h2 id="sec-alertmanager-push">2. Webhook 分组聚合同步推送</h2>
        <p>依据 <code>alertmanager.yaml</code>，告警推送配置遵循低延时与防重发节奏：<code>group_by: [namespace, alertname, workload]</code>、<code>group_wait: 3s</code>、<code>group_interval: 15s</code>、<code>repeat_interval: 2m</code>，启用 <code>send_resolved: true</code> 以便控制面自动清除恢复项。Webhook 单次投递上限为 256 条（<code>max_alerts: 256</code>），强制使用独立 Bearer 令牌及集群 CA 证书安全投递至 <code>/api/v1/webhooks/alertmanager</code>。</p>
      `,
    },
    {
      id: '5.3.2-oidc-(keycloak)-and-demo-workloads',
      section: '5. 部署与运维',
      title: '5.3.2 OIDC (Keycloak) 与演示负载',
      level: 3,
      sources: ['backend/deploy/local/oidc/README.md', 'backend/deploy/local/oidc/prepare.py', 'backend/deploy/local/oidc/keycloak.yaml', 'backend/deploy/local/demo/workloads.yaml'],
      bodyHtml: `
        <h2 id="sec-keycloak-setup">1. Keycloak OIDC 身份提供程序配置</h2>
        <p>本地集群内置独立数据库 Schema 运行 Keycloak（部署于 <code>podpond-system</code>），Issuer 地址为 <code>https://login.podpond.127.0.0.1.sslip.io:28443/realms/podpond</code>。桌面端使用公开客户端 <code>podpond-desktop</code>，在本地回环随机端口监听登录回调（<code>/callback</code>），严格强制 Authorization Code + S256 PKCE 模式并禁用隐式及密码流；API 控制面则依据 <code>podpond-api</code> Audience 与顶层 <code>roles</code> 声明执行 RS256 校验。</p>
        <h2 id="sec-demo-workloads">2. demo-app 基准工作负载规范</h2>
        <p><code>backend/deploy/local/demo/workloads.yaml</code> 定义了受控测试服务 <code>order-api</code> 与依赖组件 <code>redis-store</code>。二者均运行于 <code>automountServiceAccountToken: false</code>、非 root UID <code>10001</code>、<code>readOnlyRootFilesystem: true</code>、<code>RuntimeDefault</code> seccomp 沙箱及全删 Linux Capabilities（仅允许应用配置卷只读挂载）。其中 <code>order-api</code> 默认配置 CPU 限制 1 核、内存 limit 128 MiB，以方便可控复现高并发与内存溢出现象。</p>
      `,
    },
    {
      id: '5.4-preflight-checks',
      section: '5. 部署与运维',
      title: '5.4 预检校验脚本 (Preflight Checks)',
      level: 2,
      sources: ['backend/deploy/preflight.py', 'backend/deploy/PREFLIGHT.md'],
      bodyHtml: `
        <h2 id="sec-preflight-scope">部署前只读环境验收机制</h2>
        <p><code>backend/deploy/preflight.py</code> 提供了独立于业务应用代码的集群交付只读审计器（涵盖 67 项检查断言）：</p>
        <ul>
          <li><strong>代理隔离运行</strong>：通过 <code>without_proxies()</code> 清除环境里的 <code>HTTP_PROXY</code> / <code>HTTPS_PROXY</code> / <code>ALL_PROXY</code> 干扰，确保仅针对目标 K3s kubeconfig 上下文安全验证。</li>
          <li><strong>RBAC 正反向核验</strong>：调用 <code>kubectl auth can-i --as system:serviceaccount:podpond-system:&lt;sa&gt;</code>，不但核验只读账号对授权对象的读能力与 <code>executor</code> 对限域资源的修改权限，更反向断言 <code>podpond-observer</code> 不可读取 Secret、<code>podpond-norma-worker</code> 没有任何 K8s API 访问权限。</li>
          <li><strong>就绪探针与 API 验证</strong>：携带隔离操作员令牌对控制面关键配置、策略绑定与组件健康端口执行端到端只读探活。</li>
        </ul>
      `,
    },
    {
      id: '6-testing-ci-and-benchmarks',
      section: '6. 测试、CI 与基准评测',
      title: '测试、CI 与基准评测 (Testing, CI & Benchmarks)',
      level: 1,
      sources: ['.github/workflows/ci.yml', 'backend/tests/', 'chaos-bench/README.md'],
      bodyHtml: `
        <h2 id="sec-testing-pyramid">四端协同质量保证体系</h2>
        <p>仓库围绕多语言技术栈建立了覆盖单元测试、真二进制集成测试、混沌故障复现与持续集成门禁的验证体系：</p>
        <div class="child-grid">
          <button type="button" class="child-link-card" data-jump-page="6.1-backend-test-suite"><span class="child-link-title">6.1 后端测试套件 (Pytest)</span><span class="child-link-desc">19 个后端测试模块覆盖鉴权、观测、执行、中继与熔断</span></button>
          <button type="button" class="child-link-card" data-jump-page="6.2-benchmarks-and-chaos-testing"><span class="child-link-title">6.2 基准评测与混沌测试</span><span class="child-link-desc">20 轮 1,280 条实测对比、有效性威胁与 chaos-bench 注入</span></button>
          <button type="button" class="child-link-card" data-jump-page="6.3-cicd-pipelines-and-docs-site"><span class="child-link-title">6.3 CI/CD 流水线与文档发布</span><span class="child-link-desc">GitHub Actions 4 路检查及 Pages 静态工作流</span></button>
        </div>
      `,
    },
    {
      id: '6.1-backend-test-suite',
      section: '6. 测试、CI 与基准评测',
      title: '6.1 后端测试套件 (Backend Test Suite)',
      level: 2,
      sources: ['backend/tests/test_console_api.py', 'backend/tests/test_norma_integration.py', 'backend/tests/test_actions.py', 'backend/tests/test_watchdog.py'],
      bodyHtml: `
        <h2 id="sec-test-matrix">核心测试文件职责索引</h2>
        <div class="table-wrap">
          <table class="wiki-table">
            <thead><tr><th>测试模块 (<code>backend/tests/</code>)</th><th>检验核心边界与行为</th></tr></thead>
            <tbody>
              <tr><td><code>test_auth.py</code> · <code>test_cluster.py</code></td><td>OIDC RS256 验签、JWKS 缓存/冷却时间、高危 kubeconfig 静态拒绝与 Prometheus 上限截断</td></tr>
              <tr><td><code>test_console_api.py</code> · <code>test_router_context.py</code></td><td>Fast Path 去重窗口、SSE 游标增量补发、上下文长度及附件约束</td></tr>
              <tr><td><code>test_actions.py</code> · <code>test_remediation.py</code> · <code>test_auto_approval.py</code></td><td>Server-Side Dry-Run 摘要一致性、乐观锁防并发覆盖、45s 模型复核超时与手动接管回退</td></tr>
              <tr><td><code>test_watchdog.py</code> · <code>test_spill_retention.py</code></td><td>45s 超时标注、连续 8 次失败熔断及 Spill 保留期按批淘汰逻辑</td></tr>
              <tr><td><code>test_relay.py</code> · <code>test_relay_v3.py</code></td><td>WSS 20s 一次票据验证、非有限数值拒绝及 <code>assigned-observation-v1..v4</code> 权限校验</td></tr>
              <tr><td><code>test_norma_integration.py</code> · <code>test_worker_team.py</code></td><td>利用真实编译的 Go 二进制（<code>PODPOND_TEST_NORMA_BINARY</code>）端到端测试双角色无工具协同循环</td></tr>
              <tr><td><code>test_preflight.py</code> · <code>test_deployment.py</code></td><td>预检权限校验逻辑与 YAML Manifest 安全上下文约束核验</td></tr>
            </tbody>
          </table>
        </div>
      `,
    },
    {
      id: '6.2-benchmarks-and-chaos-testing',
      section: '6. 测试、CI 与基准评测',
      title: '6.2 基准评测与混沌测试 (Benchmarks & Chaos Testing)',
      level: 2,
      sources: ['backend/tests/benchmark_diagnostic_lifecycle.py', 'src/data/diagnostic-benchmark.json', 'chaos-bench/chaos_bench.py', 'backend/tests/test_notifications_and_benchmark.py'],
      bodyHtml: `
        <h2 id="sec-bench-design">1. 诊断生命周期与单 ReAct 基线对比测试</h2>
        <p><code>backend/tests/benchmark_diagnostic_lifecycle.py</code> 使用本地隔离数据库与回环适配桩构建评测对照：每轮向入站通道投入 64 条混合 Alertmanager 告警（含 1 条目标故障、24 条指纹重复告警、24 条越界命名空间记录与 15 条存活性心跳），共执行 20 轮独立采样（总计 1,280 条入站输入），并在相同故障特征下对比无 Fast Path 与无 Spill 机制的单 ReAct 基线代理。</p>
        <div class="table-wrap">
          <table class="wiki-table">
            <thead><tr><th>度量维度</th><th>PodPond（四层隔离实测）</th><th>单 ReAct 基线（内存桩）</th><th>结果描述与统计口径注解</th></tr></thead>
            <tbody>
              <tr><td><strong>单批次平均 Token 消耗</strong></td><td class="num-mono"><strong>3,089.0 tok</strong></td><td class="num-mono">74,082.0 tok</td><td>下降 95.83%（约 24.0 倍缩减），双方均按同一报文长度估算公式（<code>len // 4</code>）统计真实入参和输出负荷</td></tr>
              <tr><td><strong>入站噪声过滤率</strong></td><td class="num-mono"><strong>98.44% (1,260 / 1,280)</strong></td><td class="num-mono">0.00% (128 次观测/批)</td><td>每批 64 条输入仅放行 1 条进入推理；基线需对每条告警循环拉取状态与全量日志</td></tr>
              <tr><td><strong>级联依赖定位准确度</strong></td><td><strong>1/1 命中（识别 <code>redis-store</code>）</strong></td><td>0/1（局限单服务排查）</td><td>面对 <code>order-api</code> 因上游 <code>redis-store</code> 零副本引发异常的场景准确识别依赖根因</td></tr>
              <tr><td><strong>端到端处置延迟</strong></td><td class="num-mono">均值 2,133.03 ms · P50 2,012.23 ms · P95 2,520.95 ms</td><td class="num-mono">均值 1,314.21 ms · P95 1,723.10 ms</td><td>PodPond 耗时统计囊括了 Go 独立子进程冷启动、DB 事务落盘、Diff 生成审批与健康复查全周期；基线为同进程内存调用</td></tr>
            </tbody>
          </table>
        </div>
        <div class="figure-grid-2">
          <figure class="figure-card">
            <div class="figure-media js-lightbox-trigger" data-caption="图 6.1 · Token 消耗规模与告警过滤比对照柱状图 (src/data/diagnostic-benchmark.json)">
              <img src="./assets/bench-efficiency.webp" alt="Token 消耗与噪音过滤效率对比" />
              <span class="figure-zoom-hint">放大查看</span>
            </div>
            <figcaption class="figure-caption"><strong>单批次 Token 消耗与噪声截留比</strong>（3,089 tok vs 74,082 tok）</figcaption>
          </figure>
          <figure class="figure-card">
            <div class="figure-media js-lightbox-trigger" data-caption="图 6.2 · 20 轮实验端到端延迟分位与阶段时间占比">
              <img src="./assets/bench-latency.webp" alt="20 轮延迟分布柱状图" />
              <span class="figure-zoom-hint">放大查看</span>
            </div>
            <figcaption class="figure-caption"><strong>端到端分阶段延迟</strong>（入站分流均值 95.41 ms；提案生成均值 2,019.67 ms）</figcaption>
          </figure>
        </div>
        <div class="bench-samples-card">
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 10px;">
            <div><strong>20 轮独立样本分布 (Alert → Post-Check Verification)</strong><div style="font-size: 12px; color: var(--text-muted);">数据源：<code>src/data/diagnostic-benchmark.json</code>（悬停柱条查看具体毫秒值）</div></div>
            <span class="badge badge-green">20 / 20 轮维持 63/64 过滤与 3,089 tok</span>
          </div>
          <div class="samples-bars" id="benchSamplesBars" aria-label="20 轮端到端耗时柱状图"></div>
        </div>
        <details class="fold-panel">
          <summary>展开查阅 20 轮实验原始采样表（含对照组各轮数值）</summary>
          <div class="table-wrap" style="border: 0; margin: 0;">
            <table class="wiki-table">
              <thead><tr><th>轮次</th><th>入站分流</th><th>告警至提案</th><th>批准至复查</th><th>端到端总耗时</th><th>PodPond Token</th><th>基线耗时</th><th>基线 Token</th></tr></thead>
              <tbody id="benchRawTableBody"></tbody>
            </table>
          </div>
        </details>
        <div class="callout is-warn">
          <strong>实验有效性讨论（Threats to Validity &amp; Caveats）：</strong>
          <ul>
            <li><strong>对照组进程边界差异：</strong>基准对比中，单 ReAct 基线直接运行在同一进程内的内存 HTTP 模拟桩上，因而延迟更低（1.31s vs 2.13s）；PodPond 测量时间包含物理级进程启动、数据库落盘与 Dry-Run 全流程代价。</li>
            <li><strong>输入负载特征依赖：</strong>Token 下降 95.83% 的幅度假定入口流量中含有大量重复及非白名单范围告警；如果输入场景变更为全量独立未见过的高熵并发异常，Fast Path 滤除收益将相应收窄，资源节约转由 Spill 外置分页主导。</li>
            <li><strong>单机合成测试范围：</strong>20 轮评测运行于本机 Windows AMD64 回环适配环境，尚未涵盖大规模生产多集群高网络抖动或千节点规模调度压力。</li>
          </ul>
        </div>
        <div class="code-block-wrap">
          <div class="code-block-header"><span>PowerShell · 复现 20 轮基准测量</span><button type="button" class="copy-btn">复制</button></div>
          <pre><code>$benchmarkWorker = Join-Path ([System.IO.Path]::GetTempPath()) 'podpond-benchmark-worker.exe'
Push-Location backend/worker-go; go build -o $benchmarkWorker ./cmd/worker; Pop-Location
Push-Location backend; $env:PYTHONPATH = (Get-Location).Path
uv run --locked python tests/benchmark_diagnostic_lifecycle.py --worker $benchmarkWorker --runs 20 --output ../src/data/diagnostic-benchmark.json
Pop-Location</code></pre>
        </div>
        <h2 id="sec-chaos">2. 混沌测试与异常熔断验证 (chaos-bench &amp; Invoke-RealFault)</h2>
        <p>独立命令行工具 <code>chaos-bench/chaos_bench.py</code> 在显式校验目标 Kubernetes 上下文及危险操作确认参数后，可向 <code>demo-app</code> 注入可控故障（<code>oom-leak</code>、<code>redis-outage</code>、<code>burst-load</code>、<code>noise-storm</code>）。同时，测试装置覆盖 Worker 租约超时与循环异常检测试验（<code>Invoke-RealFault</code>）：</p>
        ${SVG_CHAOS_FLOW}
      `,
    },
    {
      id: '6.3-cicd-pipelines-and-docs-site',
      section: '6. 测试、CI 与基准评测',
      title: '6.3 CI/CD 流水线与文档站发布',
      level: 2,
      sources: ['.github/workflows/ci.yml', '.github/workflows/pages.yml'],
      bodyHtml: `
        <h2 id="sec-ci-jobs">1. 全栈自动化检查流水线 (.github/workflows/ci.yml)</h2>
        <ul>
          <li><code>frontend-and-electron</code>（Ubuntu · Node 22）：执行 TS 静态类型检查（<code>typecheck</code>）、ESLint 检查、Vitest（<code>npm test -- --run</code>）、生产构建及 Electron 主进程编译。</li>
          <li><code>go-worker</code>（Ubuntu · 锁定 <code>go.mod</code> 版本 Go 1.26.3）：执行无缓存单元测试 <code>go test -count=1 ./...</code> 并编译产线二进制。</li>
          <li><code>backend</code>（Ubuntu · Python 3.12 <code>uv</code> + Go）：预编 Worker 二进制并通过环境变量 <code>PODPOND_TEST_NORMA_BINARY</code> 联动执行完整后端测试集。</li>
          <li><code>rust-tray-check</code>（Windows Latest）：在原生桌面构建环境中通过 <code>cargo test</code> 检验 Rust 系统托盘侧车交互契约。</li>
        </ul>
        <h2 id="sec-pages-deploy">2. GitHub Pages 静态发布流 (.github/workflows/pages.yml)</h2>
        <p>当向 <code>main</code> 分支推送涉及 <code>docs/**</code> 的修改时触发工作流（含 <code>docs/.nojekyll</code> 绕过 Jekyll 编译），授予最小权限 <code>contents: read</code>、<code>pages: write</code> 与 <code>id-token: write</code>，打包上传静态维基站点并托管至 <code>github.io</code>。</p>
      `,
    },
    {
      id: '7-glossary',
      section: '7. 核心术语表',
      title: '核心术语表 (Glossary)',
      level: 1,
      sources: ['backend/app/policy.py', 'backend/app/relay.py', 'backend/app/watchdog.py', 'backend/app/cluster.py'],
      bodyHtml: `
        <h2 id="sec-glossary-arch">1. 核心架构与协议术语</h2>
        <ul>
          <li><strong>Fast Path 降噪过滤 (Fast Path Denoising)</strong>：在告警入库和进入大语言模型推理流之前，于控制面进行的确定性静态滤除操作，依据指纹窗口去重、Pod→Deployment 归并、Watchdog 存活性忽略及命名空间白名单剔除无效事件。</li>
          <li><strong>中继子协议 (Relay Subprotocol <code>podpond-relay-v1</code>)</strong>：桌面客户端通过 20 秒一次性连接票据建立的双向安全 WebSocket 信道，承载脱敏模型推理负载、只读 MCP 查询及指令流式优化。</li>
          <li><strong>Norma Worker</strong>：运行在独立受限容器内、无集群写与集群凭证的 Go 诊断进程，遵循先只读观测、后有界双角色并发协同的状态机。</li>
          <li><strong>MCP 与受限工具集</strong>：由桌面端挂载的外部 Model Context Protocol 工具（<code>stdio</code> 或受限 HTTP），需同时经由元数据注解与 <code>MCP_MUTATION_RE</code> 正则阻断修改意图原语后方可在推理期调用。</li>
        </ul>
        <h2 id="sec-glossary-ctrl">2. 控制面、执行器与策略术语</h2>
        <ul>
          <li><strong>服务端预演差异 (Server-Side Dry-Run Diff)</strong>：将变更负荷提交至独立内网服务 <code>podpond-action-executor</code>，利用 Kubernetes API 的 Dry-Run 机制返回精确前后 YAML 对比，并在批准实施前绑上 SHA-256 哈希防止中间修改。</li>
          <li><strong>Watchdog 与熔断状态 (<code>CIRCUIT_BROKEN</code>)</strong>：每 10 秒检视一次心跳并监测任务推进情况；当诊断任务连续 8 次未完成观测或陷入重复推理循环时，主动停机并标定 <code>CIRCUIT_BROKEN</code>。</li>
          <li><strong>RBAC 访问分级 (L0–L3)</strong>：自 L0（无感只读查询）、L1（按策略范围验证调整）、L2（高风险写入强依赖审批）直至 L3（系统硬隔离拒绝执行域外操作）的逐级权限界定。</li>
          <li><strong>集群策略与工作负载规则 (<code>ClusterPolicy</code> &amp; <code>WorkloadRule</code>)</strong>：由代码或外部配置强约束的白名单边界结构：</li>
        </ul>
        ${SVG_POLICY_CLASS}
        <h2 id="sec-glossary-ui">3. 可观测与交互界面术语</h2>
        <ul>
          <li><strong>溢出日志与保留期限 (Spill Log &amp; Retention)</strong>：超过上下文单次摘要上限的脱敏全量日志均沉入数据库 <code>console_spill</code> 表并生成 <code>SpillRef</code> 索引（50 行/页查看），默认保留 30 天由 Watchdog 按批清理。</li>
          <li><strong>分级思考预算 (Thinking Levels)</strong>：面向任务复杂度的 6 档推理配额控制器（<code>NONE</code>、<code>LOW</code>、<code>MID</code>、<code>HIGH</code>、<code>MAX</code>、<code>ULTRA</code>），分别限制观测次数、推理轮次及输出 Token 预算上限。</li>
          <li><strong>协同图谱与踪迹流 (Worktree Graph &amp; Incident Tracing)</strong>：展现根诊断线程及子角色分析进程分支的交互式可视化视图，同步联动展示 <code>trace.delta</code> 逐步推理过程。</li>
        </ul>
      `,
    },
    {
      id: '8-review-qa',
      section: '8. 设计评审与技术 Q&A',
      title: '架构评审、已知局限与技术 Q&A',
      level: 1,
      sources: ['backend/app/policy.py', 'backend/app/tools.py', 'backend/tests/benchmark_diagnostic_lifecycle.py', '.github/workflows/ci.yml'],
      bodyHtml: `
        <h2 id="sec-known-limitations">1. v0.1.0 当前边界与已知局限</h2>
        <div class="table-wrap">
          <table class="wiki-table">
            <thead><tr><th>边界领域</th><th>当前版本的工程收口与现实局限说明</th></tr></thead>
            <tbody>
              <tr><td><strong>受控工作负载及变更集</strong></td><td>默认策略仅针对 <code>demo-app</code> 中的 <code>order-api</code> 与 <code>redis-store</code>；尚未内置自动化发掘跨多业务命名空间调用链拓扑与任意自定义 CRD 操作。</td></tr>
              <tr><td><strong>目录声明与线上开放差异</strong></td><td>控制面 24 项能力表中虽声明了本地文件编辑与沙箱命令，但线上运行的 Go Norma Worker 予以显式禁用；经验记忆工具 <code>read_incident_memory</code> 目前保持契约接口占位。</td></tr>
              <tr><td><strong>存储并发与交付包签名</strong></td><td>权威状态 projection 依赖单 PostgreSQL 事务咨询锁保证写一致性，高并发跨多节点压测与非 Windows 桌面托盘构建/商用代码签名有待后续扩展。</td></tr>
              <tr><td><strong>自动审批前提假设</strong></td><td>即便开启无人值守自动化复核，模型仍不拥有绕过策略范围的绝对决策权，中继离线或超时（45s）将强行回退为阻塞人类操作员裁决。</td></tr>
            </tbody>
          </table>
        </div>
        <hr class="wiki-divider" />
        <h2 id="sec-qa-archive">2. 架构设计评审 15 项技术问答录</h2>
        <p>围绕架构分层、算法权衡、安全性假设与实验对比公平性整理的技术评审答复，每项问题均严格按<strong>「设计结论 / 机制与源码依据 / 权衡与适用边界」</strong>组织：</p>
        <div class="filter-bar">
          <input type="search" id="qaSearchInput" class="filter-input" placeholder="检索问答关键字（如：Electron、Token、Prompt Injection、Redis、K3s）…" aria-label="检索 Q&A" />
          <div class="chip-group" id="qaCategoryFilter" role="group" aria-label="按类别过滤 Q&A">
            <button type="button" class="chip-btn is-active" data-category="all">全部 (15)</button>
            <button type="button" class="chip-btn" data-category="架构设计">架构设计</button>
            <button type="button" class="chip-btn" data-category="安全可控">安全可控</button>
            <button type="button" class="chip-btn" data-category="模型与算法">模型与算法</button>
            <button type="button" class="chip-btn" data-category="工程质量">工程质量</button>
          </div>
          <button type="button" class="header-btn" id="qaExpandAllBtn">全部展开</button>
          <button type="button" class="header-btn" id="qaCollapseAllBtn">全部收起</button>
        </div>
        <div class="qa-list" id="qaList"></div>
      `,
    }
  );
})();
