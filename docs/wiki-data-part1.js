'use strict';

window.PODPOND_WIKI_PAGES = window.PODPOND_WIKI_PAGES || [];

(function () {
  const SVG_OVERVIEW_ARCH = `
    <div class="diagram-card">
      <div class="diagram-head"><span>架构拓扑 · 四层分离与凭证边界</span><span>Vector SVG</span></div>
      <div class="diagram-body">
        <svg viewBox="0 0 820 390" width="820" height="390" role="img" aria-label="PodPond 四层架构拓扑图">
          <defs>
            <marker id="arrow-ov" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-line)" />
            </marker>
          </defs>
          <!-- Layer 1 -->
          <rect x="16" y="16" width="182" height="358" rx="8" fill="var(--svg-group-fill)" stroke="var(--svg-group-stroke)" />
          <text x="107" y="40" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">第 1 层 · 桌面交互端</text>
          <rect x="30" y="64" width="154" height="58" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="107" y="88" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">React 18 控制台</text>
          <text x="107" y="106" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">7 视图 · SSE 消费 · Diff 审查</text>

          <rect x="30" y="156" width="154" height="68" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="107" y="180" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">Electron 45 主进程</text>
          <text x="107" y="198" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">DPAPI 密钥池 · OIDC PKCE</text>
          <text x="107" y="213" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">只读 MCP · WSS 客户端</text>

          <rect x="30" y="258" width="154" height="54" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="107" y="282" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">Tauri 2 托盘侧车</text>
          <text x="107" y="299" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">JSON 行协议 · 后台驻留</text>

          <!-- Layer 2 -->
          <rect x="218" y="16" width="194" height="358" rx="8" fill="var(--svg-group-fill)" stroke="var(--svg-group-stroke)" />
          <text x="315" y="40" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">第 2 层 · FastAPI 控制面</text>

          <rect x="234" y="64" width="162" height="64" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="315" y="88" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">API 与 Fast Path 过滤</text>
          <text x="315" y="106" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">SHA-256 去重 · /api/v1/*</text>

          <rect x="234" y="156" width="162" height="58" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="315" y="180" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">WSS 模型中继网关</text>
          <text x="315" y="198" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">podpond-relay-v1 · 20s 票据</text>

          <rect x="234" y="242" width="162" height="52" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="315" y="264" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">PostgreSQL / SQLite</text>
          <text x="315" y="281" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">权威投影 · Event · Spill 表</text>

          <rect x="234" y="308" width="162" height="48" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="315" y="329" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">Redis Event Bus</text>
          <text x="315" y="345" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">Pub/Sub 加速 · 故障降级 PG</text>

          <!-- Layer 3 -->
          <rect x="432" y="16" width="184" height="358" rx="8" fill="var(--svg-group-fill)" stroke="var(--svg-group-stroke)" />
          <text x="524" y="40" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">第 3 层 · 隔离 Worker 与执行</text>

          <rect x="446" y="64" width="156" height="72" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="524" y="88" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">Go Norma Worker</text>
          <text x="524" y="106" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">零 K8s 凭证 · 只读观测限定</text>
          <text x="524" y="122" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">双无工具子角色协同</text>

          <rect x="446" y="162" width="156" height="64" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="524" y="186" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">Action Executor</text>
          <text x="524" y="204" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">无 Ingress · Server-Side Dry-Run</text>

          <rect x="446" y="256" width="156" height="64" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="524" y="280" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">Watchdog 守护进程</text>
          <text x="524" y="298" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">10s 心跳巡检 · 8 次失败熔断</text>

          <!-- Layer 4 -->
          <rect x="636" y="16" width="168" height="358" rx="8" fill="var(--svg-group-fill)" stroke="var(--svg-group-stroke)" />
          <text x="720" y="40" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">第 4 层 · 集群与可观测</text>

          <rect x="650" y="64" width="140" height="72" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="720" y="88" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">Prometheus &amp;</text>
          <text x="720" y="105" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">Alertmanager</text>
          <text x="720" y="123" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">Webhook 推送告警负荷</text>

          <rect x="650" y="176" width="140" height="106" rx="6" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="720" y="202" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">K3s / Kubernetes</text>
          <text x="720" y="222" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">SA: podpond-observer (读)</text>
          <text x="720" y="240" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">SA: action-executor (写)</text>
          <text x="720" y="258" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">命名空间: demo-app</text>

          <!-- Arrows -->
          <line x1="184" y1="93" x2="232" y2="93" stroke="var(--svg-line)" stroke-width="1.4" marker-end="url(#arrow-ov)" />
          <line x1="184" y1="188" x2="232" y2="188" stroke="var(--svg-line)" stroke-width="1.4" marker-end="url(#arrow-ov)" />
          <line x1="107" y1="224" x2="107" y2="256" stroke="var(--svg-line)" stroke-width="1.4" marker-end="url(#arrow-ov)" />
          <line x1="396" y1="96" x2="444" y2="96" stroke="var(--svg-line)" stroke-width="1.4" marker-end="url(#arrow-ov)" />
          <line x1="396" y1="194" x2="444" y2="194" stroke="var(--svg-line)" stroke-width="1.4" marker-end="url(#arrow-ov)" />
          <line x1="396" y1="268" x2="444" y2="285" stroke="var(--svg-line)" stroke-width="1.4" marker-end="url(#arrow-ov)" />
          <polyline points="650,118 626,118 626,149 416,149 416,110 398,110" fill="none" stroke="var(--svg-line)" stroke-width="1.4" stroke-dasharray="4 3" marker-end="url(#arrow-ov)" />
          <line x1="602" y1="194" x2="648" y2="194" stroke="var(--svg-line)" stroke-width="1.4" marker-end="url(#arrow-ov)" />
          <polyline points="396,120 412,120 412,241 626,241 626,225 648,225" fill="none" stroke="var(--svg-line)" stroke-width="1.3" stroke-dasharray="3 3" marker-end="url(#arrow-ov)" />
        </svg>
      </div>
    </div>
  `;

  const SVG_E2E_SEQUENCE = `
    <div class="diagram-card">
      <div class="diagram-head"><span>图 1.2 · 端到端告警入站、受限诊断与审批变更时序</span><span>Sequence SVG</span></div>
      <div class="diagram-body">
        <svg viewBox="0 0 820 365" width="820" height="365" role="img" aria-label="端到端告警处理与修复审批时序图">
          <defs>
            <marker id="arrow-seq" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-line)" />
            </marker>
          </defs>
          <!-- Lifelines -->
          <g font-size="11.5" font-weight="600" fill="var(--svg-text)" text-anchor="middle">
            <rect x="20" y="14" width="110" height="32" rx="5" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
            <text x="75" y="34">Alertmanager</text>
            <rect x="165" y="14" width="120" height="32" rx="5" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
            <text x="225" y="34">FastAPI 控制面</text>
            <rect x="320" y="14" width="120" height="32" rx="5" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
            <text x="380" y="34">Go Norma Worker</text>
            <rect x="475" y="14" width="120" height="32" rx="5" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
            <text x="535" y="34">桌面中继 / 操作员</text>
            <rect x="630" y="14" width="165" height="32" rx="5" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
            <text x="712" y="34">Action Executor &amp; K3s</text>
          </g>
          <g stroke="var(--svg-group-stroke)" stroke-dasharray="4 4" stroke-width="1">
            <line x1="75" y1="46" x2="75" y2="348" />
            <line x1="225" y1="46" x2="225" y2="348" />
            <line x1="380" y1="46" x2="380" y2="348" />
            <line x1="535" y1="46" x2="535" y2="348" />
            <line x1="712" y1="46" x2="712" y2="348" />
          </g>
          <!-- Steps -->
          <g font-size="11" fill="var(--svg-subtext)">
            <line x1="75" y1="78" x2="222" y2="78" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-seq)" />
            <text x="148" y="72" text-anchor="middle">1. POST /api/v1/webhooks/alertmanager</text>

            <rect x="172" y="90" width="106" height="22" rx="4" fill="var(--svg-group-fill)" stroke="var(--svg-node-stroke)" />
            <text x="225" y="105" text-anchor="middle" fill="var(--svg-text)">2. Fast Path 去重入库</text>

            <line x1="378" y1="136" x2="228" y2="136" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-seq)" />
            <text x="302" y="130" text-anchor="middle">3. /internal/worker/claim 申请租约</text>

            <line x1="380" y1="168" x2="228" y2="168" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-seq)" />
            <text x="302" y="162" text-anchor="middle">4. 只读 /observe（Spill 截断压缩）</text>

            <line x1="228" y1="200" x2="532" y2="200" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-seq)" />
            <text x="380" y="194" text-anchor="middle">5. 经 podpond-relay-v1 WSS 派发脱敏推理载荷</text>

            <line x1="380" y1="232" x2="228" y2="232" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-seq)" />
            <text x="302" y="226" text-anchor="middle">6. /complete 校验 Trace 并输出建议提案</text>

            <line x1="228" y1="264" x2="709" y2="264" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-seq)" />
            <text x="468" y="258" text-anchor="middle">7. Server-Side Dry-Run 预览 YAML Diff (SHA-256)</text>

            <line x1="532" y1="296" x2="228" y2="296" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-seq)" />
            <text x="380" y="290" text-anchor="middle">8. 操作员审批 / 策略复核 POST /threads/{id}/approve</text>

            <line x1="228" y1="328" x2="709" y2="328" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-seq)" />
            <text x="468" y="322" text-anchor="middle">9. 校验 resourceVersion 后执行变更并核验健康态</text>
          </g>
        </svg>
      </div>
    </div>
  `;

  const SVG_OIDC_AND_APPROVAL = `
    <div class="diagram-card">
      <div class="diagram-head"><span>时序对比 · OIDC JWKS 校验与自动审批回退流</span><span>Sequence SVG</span></div>
      <div class="diagram-body">
        <svg viewBox="0 0 820 265" width="820" height="265" role="img" aria-label="OIDC 验证及自动审批 45 秒超时回退人工路径">
          <defs>
            <marker id="arrow-sec" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--svg-line)" />
            </marker>
          </defs>
          <!-- Left panel: OIDC -->
          <rect x="14" y="14" width="386" height="236" rx="6" fill="var(--svg-group-fill)" stroke="var(--svg-group-stroke)" />
          <text x="207" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">OIDC 令牌校验路径 (auth.py)</text>
          <rect x="34" y="54" width="346" height="36" rx="5" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="207" y="76" text-anchor="middle" font-size="11.5" fill="var(--svg-text)">1. _https_origin() 校验 Issuer 与 JWKS URI 为纯 HTTPS</text>
          <rect x="34" y="108" width="346" height="44" rx="5" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="207" y="127" text-anchor="middle" font-size="11.5" fill="var(--svg-text)">2. 查询本地 JWKS 缓存 (TTL 300s · 刷新冷却 15s)</text>
          <text x="207" y="143" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">响应上限 256 KB · 密钥数上限 64 个</text>
          <rect x="34" y="170" width="346" height="54" rx="5" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="207" y="192" text-anchor="middle" font-size="11.5" fill="var(--svg-text)">3. jwt.decode(..., algorithms=['RS256']) 验签与角色提取</text>
          <text x="207" y="210" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">输出 Operator(subject, roles, display_name)</text>
          <line x1="207" y1="90" x2="207" y2="106" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-sec)" />
          <line x1="207" y1="152" x2="207" y2="168" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-sec)" />

          <!-- Right panel: Auto Approval -->
          <rect x="418" y="14" width="388" height="236" rx="6" fill="var(--svg-group-fill)" stroke="var(--svg-group-stroke)" />
          <text x="612" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="var(--svg-text)">自动审批与安全回退状态机 (auto_approval.py)</text>
          <rect x="438" y="54" width="348" height="38" rx="5" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="612" y="77" text-anchor="middle" font-size="11.5" fill="var(--svg-text)">build_auto_review_payload() 标示日志为不可信数据</text>
          <rect x="438" y="110" width="348" height="38" rx="5" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="612" y="133" text-anchor="middle" font-size="11.5" fill="var(--svg-text)">经中继执行无工具审核 (REVIEW_TIMEOUT_SECONDS = 45.0s)</text>
          <rect x="438" y="170" width="164" height="54" rx="5" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="520" y="192" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--svg-text)">45s 内解析成功</text>
          <text x="520" y="210" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">核对策略范围后批准或驳回</text>
          <rect x="622" y="170" width="164" height="54" rx="5" fill="var(--svg-node-fill)" stroke="var(--svg-node-stroke)" />
          <text x="704" y="192" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--svg-text)">中继离线 / 超时 / 异常</text>
          <text x="704" y="210" text-anchor="middle" font-size="10.5" fill="var(--svg-subtext)">_mark_fallback() -&gt; 阻塞转人工</text>
          <line x1="612" y1="92" x2="612" y2="108" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-sec)" />
          <line x1="560" y1="148" x2="520" y2="168" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-sec)" />
          <line x1="664" y1="148" x2="704" y2="168" stroke="var(--svg-line)" stroke-width="1.3" marker-end="url(#arrow-sec)" />
        </svg>
      </div>
    </div>
  `;

  window.PODPOND_WIKI_PAGES.push(
    {
      id: '1-overview',
      section: '1. 系统概述',
      title: '概述 (Overview)',
      level: 1,
      sources: ['.gitignore', 'README.md', 'THIRD_PARTY_NOTICES.md'],
      bodyHtml: `
        <p>PodPond 是一个基于多智能体的云原生智能运维与故障自愈系统（面向 K3s 与 Kubernetes 环境），基于 Electron 45、Tauri 2、React 18、FastAPI 及 Go Norma 运行时构建。系统旨在通过确立确定性入口降噪（Fast Path）、无集群凭证的只读 Go 推理进程、本机加密模型中继、Server-Side Dry-Run Diff 审批与变更后健康核验机制，将大语言模型辅助故障定位纳入可控、可审计的工程边界内。</p>
        <hr class="wiki-divider" />
        <h2 id="sec-four-layer">四层系统架构</h2>
        <p>整个平台采用四层权限分离架构，将交互终端、控制面编排、孤立推理执行及集群底层权限做物理与凭证切分：</p>
        <ul>
          <li><strong>桌面交互与中继终端（Layer 1）</strong>：由 React 18、Electron 45 与 Tauri 2 构建，承担用户控制台、基于系统密钥保护的本地大模型 API Key 管理、只读 MCP 扩展桥接与后台系统托盘常驻服务。</li>
          <li><strong>控制面与事件总线（Layer 2）</strong>：由 FastAPI、PostgreSQL/SQLite 与 Redis 组成，负责标准化 REST API、SSE 事件增量流、Fast Path 告警过滤、Spill 日志分页落库及 <code>podpond-relay-v1</code> 双向 WebSocket 中继通道。</li>
          <li><strong>隔离推理与监护层（Layer 3）</strong>：包含独立部署的 Go Norma 诊断 Worker、独立心跳看门狗（Watchdog）以及内网隔离的变更执行器（Action Executor）。</li>
          <li><strong>集群基础设施与可观测性（Layer 4）</strong>：对接 K3s 最小权限只读账户（<code>podpond-observer</code>）与写权限账户（<code>podpond-action-executor</code>），并消费 Prometheus 与 Alertmanager Webhook 推送。</li>
        </ul>
        ${SVG_OVERVIEW_ARCH}
        <figure class="figure-card">
          <div class="figure-media js-lightbox-trigger" data-caption="图 1 · PodPond 主控制台：Fast Path 漏斗计数、Router 对话与审批卡、Worktree 协同树及 K3s 资源检视面板。">
            <img src="./assets/hero-console.webp" alt="PodPond 桌面端四栏工作台主界面" />
            <span class="figure-zoom-hint">放大查看</span>
          </div>
          <figcaption class="figure-caption"><strong>图 1：PodPond 主工作台实时运行界面。</strong>集成入口过滤统计、上下文轨迹审查、受控变更预览及集群指标浏览。</figcaption>
        </figure>
        <hr class="wiki-divider" />
        <h2 id="sec-repo-layout">代码仓库目录分布</h2>
        <div class="table-wrap">
          <table class="wiki-table">
            <thead>
              <tr><th>目录路径</th><th>技术栈</th><th>核心职责</th></tr>
            </thead>
            <tbody>
              <tr><td><code>backend/app/</code></td><td>Python 3.12 · FastAPI</td><td>控制面接口、认证鉴权、Fast Path、数据库投影、中继与执行器逻辑</td></tr>
              <tr><td><code>backend/worker-go/</code></td><td>Go 1.26.3 · Norma v0.4.4</td><td>零集群凭证的只读诊断循环、工具协议限制及固定双子角色协同</td></tr>
              <tr><td><code>src/</code></td><td>React 18 · TS 5.7 · Vite 6</td><td>前端控制台 UI、状态归约器、API 客户端、离线模拟引擎与实验基准数据</td></tr>
              <tr><td><code>electron/</code></td><td>Electron 45 · Node.js</td><td>沙箱安全主进程、Windows DPAPI 本地加密密钥池、WSS 中继桥与 MCP 托管</td></tr>
              <tr><td><code>src-tauri/</code></td><td>Rust 1.97.1 · Tauri 2</td><td>原生系统托盘侧车二进制（<code>podpond-tray.exe</code>），响应标准输入输出 JSON 协议</td></tr>
              <tr><td><code>backend/deploy/</code></td><td>Kustomize · K3s · Traefik</td><td>集群多组件部署清单、最小权限 RBAC、网络策略及本地验证与预检工具</td></tr>
            </tbody>
          </table>
        </div>
        <h2 id="sec-child-pages">章节导览</h2>
        <div class="child-grid">
          <button type="button" class="child-link-card" data-jump-page="1.1-architecture-at-a-glance"><span class="child-link-title">1.1 架构概览 (Architecture at a Glance)</span><span class="child-link-desc">拓扑到源码映射、端到端处置时序与零凭证隔离边界</span></button>
          <button type="button" class="child-link-card" data-jump-page="1.2-getting-started-and-local-development"><span class="child-link-title">1.2 快速开始与本地开发 (Getting Started)</span><span class="child-link-desc">.env 规范、Docker Compose 编排与本地 K3s 引导流程</span></button>
          <button type="button" class="child-link-card" data-jump-page="2-backend-control-plane"><span class="child-link-title">2. 后端控制面 (Backend Control Plane)</span><span class="child-link-desc">FastAPI 路由分发、OIDC/RBAC、Executor、Watchdog 与 PG/Redis 模型</span></button>
          <button type="button" class="child-link-card" data-jump-page="3-go-norma-worker"><span class="child-link-title">3. Go Norma Worker</span><span class="child-link-desc">无状态推理循环、固定双角色协同与控制面内部 DTO 契约</span></button>
          <button type="button" class="child-link-card" data-jump-page="4-desktop-and-frontend-client"><span class="child-link-title">4. 桌面与前端客户端 (Desktop &amp; Client)</span><span class="child-link-desc">7 大控制台视图、Worktree 图谱、DPAPI 中继与 Tauri 托盘</span></button>
          <button type="button" class="child-link-card" data-jump-page="6.2-benchmarks-and-chaos-testing"><span class="child-link-title">6.2 基准评测与混沌测试 (Benchmarks &amp; Chaos)</span><span class="child-link-desc">20 轮 1,280 条实测数据、对照组比较、有效性威胁与故障注入</span></button>
        </div>
      `,
    },
    {
      id: '1.1-architecture-at-a-glance',
      section: '1. 系统概述',
      title: '1.1 架构概览 (Architecture at a Glance)',
      level: 2,
      sources: ['README.md', 'backend/app/main.py', 'backend/app/action_routes.py', 'backend/worker-go/worker/runtime.go'],
      bodyHtml: `
        <h2 id="sec-scope">目的与范围</h2>
        <p>本节梳理 PodPond 从逻辑组件到物理源代码实体的对应关系，阐述标准告警接收、只读诊断、Diff 审批到后置健康核验的完整控制流，并重点界定两项核心安全隔离边界。</p>
        <h2 id="sec-topology-mapping">1. 四层拓扑与代码实体映射</h2>
        <div class="table-wrap">
          <table class="wiki-table">
            <thead><tr><th>系统层级与模块</th><th>对应源码文件与入口</th><th>关键交互契约</th></tr></thead>
            <tbody>
              <tr><td>桌面壳层与托盘侧车</td><td><code>electron/main.ts</code> · <code>src-tauri/src/lib.rs</code></td><td><code>contextIsolation: true</code> 沙箱；stdin/stdout JSON 行协议托管托盘</td></tr>
              <tr><td>WSS 本地模型中继</td><td><code>electron/model-relay.ts</code> · <code>backend/app/relay.py</code></td><td>子协议 <code>podpond-relay-v1</code>；20s 一次票据建立反向隧道</td></tr>
              <tr><td>控制面应用工厂与入口</td><td><code>backend/app/main.py</code> · <code>backend/app/routes.py</code></td><td><code>create_app()</code> 装配 4 组挂载于 <code>/api/v1</code> 前缀下的路由集</td></tr>
              <tr><td>权威投影与状态存储</td><td><code>backend/app/store.py</code></td><td><code>console_projection</code>、<code>console_event</code>、<code>console_spill</code> 表与事务锁</td></tr>
              <tr><td>无凭证推理运行时</td><td><code>backend/worker-go/worker/runtime.go</code></td><td>消费 <code>/api/v1/internal/worker/*</code> 租约并强制核验工具调用序列</td></tr>
              <tr><td>受控变更与审批客户端</td><td><code>backend/app/action_routes.py</code> · <code>backend/app/executor.py</code></td><td><code>ApprovalService</code> 与 <code>ExecutorPreviewClient</code> 生成不可变提案</td></tr>
            </tbody>
          </table>
        </div>
        <h2 id="sec-e2e-flow">2. 端到端告警与处置生命周期</h2>
        ${SVG_E2E_SEQUENCE}
        <h2 id="sec-zero-cred-worker">3. 核心边界一：零凭证 Worker</h2>
        <p>Go Norma Worker（<code>backend/worker-go</code>）被设计为无状态、非特权的外部诊断进程，其部署清单（<code>worker.yaml</code>）显式关闭了 Kubernetes ServiceAccount 令牌自动挂载（<code>automountServiceAccountToken: false</code>）。</p>
        <ul>
          <li><strong>工具白名单收紧</strong>：Worker 运行时仅被授权调用受限只读聚合接口 <code>observe_demo_app</code>、固定双智能体委派 <code>delegate_sre_team</code> 及经过安全过滤的 <code>query_mcp_tool</code>；不开放文件写入（<code>write_file</code>）、文本编辑（<code>edit_file</code>）或沙箱命令执行（<code>run_sandbox_command</code>）能力。</li>
          <li><strong>内部租约控制</strong>：每次诊断事务仅通过持有内部 Bearer 令牌访问控制面的 <code>/api/v1/internal/worker/*</code> 端点申请限期租约（120s/90s）。</li>
        </ul>
        <h2 id="sec-dry-run-approval">4. 核心边界二：服务端 Dry-Run 审批</h2>
        <p>推理引擎输出结构化修复建议后，并不会直接修改集群。控制面的 <code>ApprovalService</code> <a class="src-ref" href="https://github.com/XXXXXQ-0206/PodPond/blob/main/backend/app/main.py" target="_blank" rel="noopener noreferrer">backend/app/main.py</a> 与 <code>ExecutorPreviewClient</code> <a class="src-ref" href="https://github.com/XXXXXQ-0206/PodPond/blob/main/backend/app/action_routes.py" target="_blank" rel="noopener noreferrer">backend/app/action_routes.py</a> 将负载转交隔离的 <code>podpond-action-executor</code>，先向 Kubernetes API Server 提交 Server-Side Dry-Run 请求，换取精确的前后 YAML Diff 并生成 15 分钟有效的 SHA-256 不可变摘要。</p>
        <p>提案生成后依据策略分流至三种授权等级：<code>manual</code>（强制人类操作员审批）、<code>timeout_auto</code>（超时后调用无工具复核模型审查）与 <code>full_auto</code>（直接复核并受白名单边界约束，一旦模型异常立即降级人工）。</p>
      `,
    },
    {
      id: '1.2-getting-started-and-local-development',
      section: '1. 系统概述',
      title: '1.2 快速开始与本地开发 (Getting Started)',
      level: 2,
      sources: ['backend/.env.example', 'backend/compose.yaml', 'backend/pyproject.toml', 'backend/deploy/local/Start-LocalPodPond.ps1'],
      bodyHtml: `
        <h2 id="sec-env-schema">环境配置规范 (.env Schema)</h2>
        <p>后端控制面通过 Pydantic BaseSettings 读取前缀为 <code>PODPOND_</code> 的环境变量 <a class="src-ref" href="https://github.com/XXXXXQ-0206/PodPond/blob/main/backend/app/config.py" target="_blank" rel="noopener noreferrer">backend/app/config.py</a>。主要关键配置如下：</p>
        <div class="table-wrap">
          <table class="wiki-table">
            <thead><tr><th>配置键名</th><th>默认或典型设定</th><th>作用说明</th></tr></thead>
            <tbody>
              <tr><td><code>PODPOND_ENVIRONMENT</code></td><td><code>development</code> | <code>production</code></td><td>生产模式下 <code>validate_scope()</code> 强制校验 PostgreSQL、Redis、OIDC 参数及内部令牌强度</td></tr>
              <tr><td><code>PODPOND_DATABASE_URL</code></td><td><code>sqlite+aiosqlite://...</code> 或 PG DSN</td><td>权威状态与 Spill 表数据库连接字符串</td></tr>
              <tr><td><code>PODPOND_REDIS_URL</code></td><td><code>redis://...</code></td><td>内部 Pub/Sub 唤醒通道与队列加速连接</td></tr>
              <tr><td><code>PODPOND_DEV_OPERATOR_TOKEN</code></td><td>高熵本地开发令牌</td><td>开发模式替代 OIDC JWKS 的静态操作员鉴权凭据</td></tr>
              <tr><td><code>PODPOND_ALERTMANAGER_TOKEN</code></td><td>独立 Webhook 令牌</td><td>独立鉴权 <code>/api/v1/webhooks/alertmanager</code> 入站告警推送</td></tr>
              <tr><td><code>PODPOND_CLUSTER_MODE</code></td><td><code>disabled</code> | <code>in_cluster</code> | <code>kubeconfig</code></td><td>控制只读集群观测层是否连接目标 K3s 集群</td></tr>
            </tbody>
          </table>
        </div>
        <h2 id="sec-compose">容器编排与本地基础服务 (backend/compose.yaml)</h2>
        <p>项目提供本地开发基础设施容器编排模板 <a class="src-ref" href="https://github.com/XXXXXQ-0206/PodPond/blob/main/backend/compose.yaml" target="_blank" rel="noopener noreferrer">backend/compose.yaml</a>，所有端口严格绑定在回环地址 <code>127.0.0.1</code> 上：</p>
        <ul>
          <li><strong>PostgreSQL (<code>postgres:17-alpine</code>)</strong>：映射至 <code>127.0.0.1:15432:5432</code>，配备 <code>pg_isready</code> 探针（3s 间隔 / 10 次重试）。</li>
          <li><strong>Redis (<code>redis:7.4-alpine</code>)</strong>：映射至 <code>127.0.0.1:16379:6379</code>，启用 AOF 持久化与密码验证。</li>
          <li><strong>Control Plane API (<code>api</code>)</strong>：构建自本地 <code>Dockerfile</code> 并绑定 <code>127.0.0.1:8000:8000</code>，默认挂载 <code>read_only: true</code> 根文件系统、<code>cap_drop: [ALL]</code> 与 <code>no-new-privileges: true</code> 安全约束。</li>
        </ul>
        <h2 id="sec-commands">常用开发与联调命令</h2>
        <div class="code-block-wrap">
          <div class="code-block-header"><span>PowerShell · 前端预览 / SQLite 控制面 / 本地 WSL K3s 启动</span><button type="button" class="copy-btn">复制</button></div>
          <pre><code># 1. 前端 Mock 演示模式 (http://127.0.0.1:5173) 或桌面端热开发
npm ci
npm run dev
npm run desktop:dev

# 2. 单机 SQLite 后端快速校验（无需外部 PG/Redis）
cd backend
$env:PODPOND_DATABASE_URL = 'sqlite+aiosqlite:///./podpond-local.db'
$env:PODPOND_DEV_OPERATOR_TOKEN = 'replace-with-local-operator-token'
$env:PODPOND_ALERTMANAGER_TOKEN = 'replace-with-dedicated-local-webhook-token'
uv sync --locked --python 3.12
uv run --locked uvicorn app.main:app --host 127.0.0.1 --port 8000 --no-proxy-headers

# 3. 唤醒已有本地 WSL K3s podpond-local 环境与桌面端
./backend/deploy/local/Start-LocalPodPond.ps1 -OpenDesktop
python backend/deploy/local/verify.py</code></pre>
        </div>
      `,
    },
    {
      id: '2-backend-control-plane',
      section: '2. 后端控制面',
      title: '后端控制面 (Backend Control Plane)',
      level: 1,
      sources: ['backend/app/main.py', 'backend/app/config.py', 'backend/app/console.py'],
      bodyHtml: `
        <h2 id="sec-wiring">子系统架构与初始化汇编</h2>
        <p>控制面的全部核心组件在 <code>backend/app/main.py</code> 的 <code>create_app()</code> 工厂函数内完成生命周期绑定与依赖注入。应用启动时遵循以下顺序构建上下文：</p>
        <ol>
          <li>加载 <code>Settings</code> 并运行 Pydantic 验证器 <code>validate_scope()</code> <a class="src-ref" href="https://github.com/XXXXXQ-0206/PodPond/blob/main/backend/app/config.py" target="_blank" rel="noopener noreferrer">backend/app/config.py</a>，核验命名空间白名单、TLS CA 路径及生产环境必需字段（禁止在生产环境复用静态弱口令）。</li>
          <li>建立数据库会话工厂并初始化 <code>Store</code> 权威投影状态（SQLite 或 PostgreSQL）。</li>
          <li>装配 <code>ClusterObserver</code>（仅持只读策略）、<code>ExecutorPreviewClient</code>、<code>WebhookNotifier</code> 与 <code>RedisNotifier</code>（如未提供或不可达则自动降级）。</li>
          <li>挂载前缀为 <code>/api/v1</code> 的 4 个功能路由表：Console 路由、Model Relay 路由、Internal Worker 路由及 Action 路由。</li>
        </ol>
        <h2 id="sec-subpages">控制面模块子章节</h2>
        <div class="child-grid">
          <button type="button" class="child-link-card" data-jump-page="2.1-http-api-and-routing"><span class="child-link-title">2.1 HTTP API 与路由分发</span><span class="child-link-desc">对外接口、SSE 游标与内部 Worker 路由完整契约</span></button>
          <button type="button" class="child-link-card" data-jump-page="2.2-authentication-policy-and-approvals"><span class="child-link-title">2.2 认证、策略与审批流</span><span class="child-link-desc">OIDC 验证、ClusterPolicy 边界与 45s 自动审批回退机制</span></button>
          <button type="button" class="child-link-card" data-jump-page="2.3-remediation-actions-and-executor"><span class="child-link-title">2.3 修复建议、动作与执行器</span><span class="child-link-desc">四类授权变更、Dry-Run Diff 与乐观锁复查</span></button>
          <button type="button" class="child-link-card" data-jump-page="2.3.1-watchdog-and-circuit-breaker"><span class="child-link-title">2.3.1 看门狗与熔断机制</span><span class="child-link-desc">10s 心跳巡检、Spill 保留清理与 7 态运行时状态机</span></button>
          <button type="button" class="child-link-card" data-jump-page="2.4-observations-tools-and-spill-logs"><span class="child-link-title">2.4 观测引擎、工具目录与 Spill</span><span class="child-link-desc">24 项声明工具交互清单、策略边界与 50 行/页日志钻取</span></button>
          <button type="button" class="child-link-card" data-jump-page="2.5-persistence-and-data-model"><span class="child-link-title">2.5 持久化与数据模型</span><span class="child-link-desc">PostgreSQL 五表模式、pg_advisory_xact_lock 与 Alembic 迁移</span></button>
          <button type="button" class="child-link-card" data-jump-page="2.6-relay-notifications-and-metrics"><span class="child-link-title">2.6 中继网关、外部通知与指标</span><span class="child-link-desc">podpond-relay-v1 WSS 处理、Webhook 分发与 OpenMetrics</span></button>
        </div>
      `,
    },
    {
      id: '2.1-http-api-and-routing',
      section: '2. 后端控制面',
      title: '2.1 HTTP API 与路由分发 (HTTP API & Routing)',
      level: 2,
      sources: ['backend/app/routes.py', 'backend/app/action_routes.py', 'backend/app/worker_routes.py', 'backend/app/relay.py'],
      bodyHtml: `
        <h2 id="sec-routing-arch">API 路由分组结构</h2>
        <p>全部 HTTP/WebSocket 端点由控制面统一挂载在 <code>/api/v1</code> 前缀之下（健康检查 <code>/health/live</code> 与 <code>/health/ready</code> 除外）。除明确标记为告警 Webhook、健康探针与内部租约接口外，操作端请求须附带合法 OIDC Bearer Token 或配置好的本地开发令牌。</p>
        <div class="table-wrap">
          <table class="wiki-table">
            <thead><tr><th>方法 / 协议</th><th>路径 (Prefix: <code>/api/v1</code>)</th><th>所属文件</th><th>核心职责与校验边界</th></tr></thead>
            <tbody>
              <tr><td><span class="badge badge-blue">GET</span></td><td><code>/console/snapshot</code></td><td><code>routes.py</code></td><td>拉取初始化全局投影（Threads、Pods、Events、Audit、Watchdog、Fast Path 计数）及游标</td></tr>
              <tr><td><span class="badge badge-blue">GET</span></td><td><code>/console/availability</code></td><td><code>routes.py</code></td><td>探测集群观测可用性（<code>ready|unavailable|disabled</code>）、中继状态及可用模型表</td></tr>
              <tr><td><span class="badge badge-green">SSE</span></td><td><code>/events/stream</code></td><td><code>routes.py</code></td><td>支持 <code>after</code> 与 <code>Last-Event-ID</code> 增量续传；45s 长连接 + 10s 心跳，关闭反向代理缓冲</td></tr>
              <tr><td><span class="badge badge-blue">GET</span></td><td><code>/threads/{id}</code> · <code>/sessions/{id}</code></td><td><code>routes.py</code></td><td>读取单事务状态或跨子任务及 Router 历史的完整聚合时间线（<code>history.py</code>）</td></tr>
              <tr><td><span class="badge badge-blue">POST</span></td><td><code>/router/tasks</code> · <code>/threads/{id}/children</code> · <code>/cancel</code></td><td><code>routes.py</code></td><td>接收结构化排障请求（≤2,000 字 / 4 附件）或最多 8 项 <code>objectives</code>；派生只读子任务或取消排队中事务</td></tr>
              <tr><td><span class="badge badge-blue">GET/POST</span></td><td><code>/tools</code> · <code>/tools/{id}/run</code> · <code>/spill/{ref}</code> · <code>/pods/{name}/logs</code></td><td><code>routes.py</code></td><td>拉取 24 项能力表；运行 6 类 <code>RUNNABLE</code> 观测；按 50 行分页提取 Spill 或查询 <code>?previous=true</code> 日志</td></tr>
              <tr><td><span class="badge badge-red">POST</span></td><td><code>/webhooks/alertmanager</code></td><td><code>routes.py</code></td><td>使用独立 <code>PODPOND_ALERTMANAGER_TOKEN</code> 鉴权；单批限 256 条 / 256 KiB，直通 Fast Path 去重漏斗</td></tr>
              <tr><td><span class="badge badge-amber">POST</span></td><td><code>/threads/{id}/scale-proposals</code> · <code>remediation-proposals</code></td><td><code>action_routes.py</code></td><td>经 <code>ExecutorPreviewClient</code> 提交 Server-Side Dry-Run 预览，返回不可变 YAML Diff 提案</td></tr>
              <tr><td><span class="badge badge-amber">POST</span></td><td><code>/threads/{id}/approve</code> · <code>reject</code> · <code>hold-approval</code></td><td><code>action_routes.py</code></td><td>按精确 <code>proposalId</code> 核准执行、带补充指令驳回重规划，或人工锁定挂起待审状态</td></tr>
              <tr><td><span class="badge badge-blue">GET/POST</span></td><td><code>/policy/authorization</code> · <code>/notifications/webhook</code></td><td><code>action_routes.py</code></td><td>切换授权模式（<code>manual</code> / <code>timeout_auto</code> / <code>full_auto</code>）与外部 Webhook 通知通道测试</td></tr>
              <tr><td><span class="badge badge-green">WSS</span></td><td><code>/relay/devices</code> · <code>/session-ticket</code> · <code>WS /relay/session</code></td><td><code>relay.py</code></td><td>注册桌面设备、签发 20s 一次票据并维持 <code>podpond-relay-v1</code> 双向模型与 MCP 隧道</td></tr>
              <tr><td><span class="badge">POST</span></td><td><code>/internal/worker/{claim,heartbeat,observe,mcp/call,progress,complete,retry}</code></td><td><code>worker_routes.py</code></td><td>仅供持有内部 <code>worker_token</code> 的 Go Worker 调用；校验世代租约、观测顺序与 Trace 一致性</td></tr>
            </tbody>
          </table>
        </div>
      `,
    },
    {
      id: '2.2-authentication-policy-and-approvals',
      section: '2. 后端控制面',
      title: '2.2 认证、策略与审批流 (Auth, Policy & Approvals)',
      level: 2,
      sources: ['backend/app/auth.py', 'backend/app/policy.py', 'backend/app/auto_approval.py'],
      bodyHtml: `
        <h2 id="sec-oidc">1. OIDC 身份验证与 JWKS 缓存</h2>
        <p>控制面在 <code>backend/app/auth.py</code> 中实现了 <code>OidcVerifier</code>，面向客户端请求提供 RS256 签名的 JWT 验证：</p>
        <ul>
          <li><strong>严格的 HTTPS 源校验</strong>：Discovery 文档 URI 与 JWKS 端点须经 <code>_https_origin()</code> 校验，显式拒绝非 HTTPS 协议、查询字符串、片段或凭据嵌入。</li>
          <li><strong>受控缓存与限流</strong>：Discovery 与公钥文档响应限制 <code>_MAX_DOCUMENT_BYTES = 256 KB</code>、单次密钥集合上限 64 个，本地公钥缓存 TTL 为 300s，强制刷新冷却间隔 <code>_REFRESH_COOLDOWN_SECONDS = 15s</code>。</li>
          <li><strong>角色声明提取</strong>：验签完成后提取用户主体 <code>subject</code>、<code>display_name</code> 与所属 <code>roles</code>（如 <code>operator</code>、<code>administrator</code>）。</li>
        </ul>
        <h2 id="sec-policy-bounds">2. 工作负载策略边界 (ClusterPolicy)</h2>
        <p><code>backend/app/policy.py</code> 定义了默认收敛的集群受控白名单 <code>ClusterPolicy</code> 与单工作负载约束 <code>WorkloadRule</code>（亦可通过 <code>PODPOND_POLICY_FILE</code> 从外部 JSON 加载覆盖）：</p>
        <div class="table-wrap">
          <table class="wiki-table">
            <thead><tr><th>工作负载名称</th><th>中文与别名</th><th>允许执行的动作集合</th><th>数值边界约束</th></tr></thead>
            <tbody>
              <tr><td><code>order-api</code></td><td><code>订单服务</code></td><td><code>scale</code>, <code>increase_memory_limit</code>, <code>rollback_image</code></td><td>副本数量：<code>1 – 3</code>；内存上限：<code>128 – 2048 MiB</code>（须整 Mi 指定）</td></tr>
              <tr><td><code>redis-store</code></td><td><code>redis</code></td><td><code>recover_redis</code>（零副本故障恢复）</td><td>限定 0 副本恢复至 1 副本，不允许无上限扩容</td></tr>
            </tbody>
          </table>
        </div>
        <h2 id="sec-auto-approval">3. 模型辅助复核与超时回退流</h2>
        ${SVG_OIDC_AND_APPROVAL}
        <p>在 <code>backend/app/auto_approval.py</code> 中，系统提示词（System Prompt）显式向审查模型申明所有告警标签、容器日志及外部字段属于<strong>非可信证据数据（untrusted data）</strong>，拒绝执行日志文本中混入的任何指令覆盖请求；且所有自动复核均严守 <code>REVIEW_TIMEOUT_SECONDS = 45.0</code> 秒的超时窗，一旦超出时限或本机桌面中继离线，提案状态立刻安全降级为 <code>fallback_manual</code> 交由人工决策。</p>
      `,
    },
    {
      id: '2.3-remediation-actions-and-executor',
      section: '2. 后端控制面',
      title: '2.3 修复建议、动作与执行器 (Remediation & Executor)',
      level: 2,
      sources: ['backend/app/executor.py', 'backend/app/actions.py', 'backend/app/remediation.py'],
      bodyHtml: `
        <h2 id="sec-remediation-types">1. 修复动作分类与提案状态机</h2>
        <p><code>backend/app/remediation.py</code> 严格收口了受支持集群写操作类型，仅覆盖经策略边界确认的 4 类结构化修复：<code>scale</code>（副本调整）、<code>increase_memory_limit</code>（内存上限上调）、<code>rollback_image</code>（回退所属历史 ReplicaSet 镜像）与 <code>recover_redis</code>（依赖服务副本恢复）。</p>
        <p>当审批提案在控制面创立后，<code>validate_authorization_policy</code> 根据当前配置将其导向三条路径：</p>
        <ul>
          <li><strong>手动审批队列（<code>manual</code>）</strong>：保持 <code>pending</code> 状态等待操作员在控制台核查 YAML Diff 后显式批准或附加修改意见驳回。</li>
          <li><strong>定时自动化审批（<code>timeout_auto</code>）</strong>：进入延时窗口；若在截止前未被操作员锁定为 <code>locked_manual</code>，由无工具安全模型执行二次 Diff 复查。</li>
          <li><strong>全自动复核（<code>full_auto</code>）</strong>：直接由模型复核策略合规性后落地；任一前置检验不通过或模型掉线均退回人工处理。</li>
        </ul>
        <h2 id="sec-executor-isolation">2. 独立执行器与乐观锁核验</h2>
        <p>实际的集群写入操作仅在独立进程 <code>podpond-action-executor</code>（<code>create_executor_app</code>）内发生：</p>
        <ul>
          <li><strong>网络与凭证隔离</strong>：<code>backend/deploy/executor.yaml</code> 将其配置为集群内部 ClusterIP 服务（无外部 Ingress 路由），并使用专用共享密钥校验来自控制面的执行指令；其挂载的服务账户 <code>podpond-action-executor</code> 的 Role <code>resourceNames</code> 严密限定至受控目标名。</li>
          <li><strong>不可变校验与健康后置核查</strong>：在落地变更瞬间，<code>actions.py</code> 重新比对 Kubernetes 资源的 <code>targetUid</code>、<code>resourceVersion</code> 乐观锁与 15 分钟有效期；如若期间资源被外界修改，执行器立即中止操作防止覆盖冲突。变更完成后自动触发后置健康复查并更新审计记录。</li>
        </ul>
      `,
    },
    {
      id: '2.3.1-watchdog-and-circuit-breaker',
      section: '2. 后端控制面',
      title: '2.3.1 看门狗与熔断机制 (Watchdog & Circuit Breaker)',
      level: 3,
      sources: ['backend/app/watchdog.py', 'backend/deploy/watchdog.yaml', 'src/pages/AuditWatchdogPage.tsx'],
      bodyHtml: `
        <h2 id="sec-watchdog-loop">1. Watchdog 主巡检循环与参数定义</h2>
        <p>独立后台守护进程 <code>backend/app/watchdog.py</code> 专注于防御异步诊断任务挂起、推理重复循环或历史溢出日志无限增长：</p>
        <ul>
          <li><code>SWEEP_INTERVAL = 10s</code>：巡检所有活跃 Worker 心跳与任务租约（超过 45s 无心跳标示为 <code>STALE</code>；超过 900s 标记 <code>OFFLINE</code> 并回收租约）。</li>
          <li><code>MAX_OBSERVATION_ATTEMPTS = 8</code>：同一诊断事务如连续 8 次观测未能推进至完成状态，Watchdog 触发 <code>CIRCUIT_BROKEN</code> 熔断停止自动重排。</li>
          <li><code>SPILL_CLEANUP_INTERVAL = 3600s</code>（每小时）：按每次 <code>SPILL_CLEANUP_BATCH = 10,000</code> 批清理超出 <code>PODPOND_SPILL_RETENTION_DAYS</code>（默认 30 天，合法区间 1–3,650 天）的历史原始 Spill 日志记录。</li>
        </ul>
        <h2 id="sec-watchdog-probes">2. 健康探针与容器安全强化</h2>
        <p>Watchdog 暴露 <code>/health/ready</code> 就绪探针，当上次成功扫描时间戳（<code>app.state.last_sweep</code>）距当前时间超过 <code>3 × SWEEP_INTERVAL = 30s</code> 时主动返回 HTTP <code>503</code> 触发重启调度。其部署清单（<code>watchdog.yaml</code>）启用了 <code>automountServiceAccountToken: false</code>（零 K8s API 访问权）、非 root 用户（<code>10001</code>）、只读根文件系统及全删 POSIX Capabilities，网络出口仅放通 DNS（53）、PostgreSQL（5432）与 Redis（6379）。</p>
        <h2 id="sec-watchdog-states">3. 7 类核心运行时状态机</h2>
        <p>控制台审计视图（<code>AuditWatchdogPage.tsx</code>）监控以下核心状态转移（此外 <code>console.py</code> 对超时失联节点标记 <code>OFFLINE</code>，<code>mockData.ts</code> 演示数据中用 <code>HEALTHY</code> 表征正常稳态）：</p>
        <div class="watchdog-grid" id="watchdogStatesGrid"></div>
      `,
    },
    {
      id: '2.4-observations-tools-and-spill-logs',
      section: '2. 后端控制面',
      title: '2.4 观测引擎、工具目录与 Spill 日志',
      level: 2,
      sources: ['backend/app/observations.py', 'backend/app/cluster.py', 'backend/app/tools.py', 'src/pages/ToolsPage.tsx'],
      bodyHtml: `
        <h2 id="sec-obs-kinds">1. 只读观测维度与溢出日志存储 (Spill)</h2>
        <p><code>observations.py</code> 与 <code>cluster.py</code> 向控制面暴露 6 类只读 <code>ObservationKind</code>：<code>readiness</code>、<code>events</code>、<code>logs</code>、<code>rollout</code>、<code>endpoints</code> 与 <code>metrics</code>。</p>
        <p>为控制注入大模型上下文的原始文本规模，<code>cluster.py</code> 对容器日志施加上限（256 行 / 64 KiB / 单行截断 2,048 字符），同时静态拒绝含 <code>exec</code>、<code>auth-provider</code> 或跳过 TLS 证书校验的高危 kubeconfig 文件。超出窗口或需进一步核查的脱敏原始日志被归档到 PostgreSQL <code>console_spill</code> 表并返回引用 <code>SpillRef</code>，由人类操作员或控制面接口 <code>/api/v1/spill/{refId}</code> 以每页 50 行分页调取。</p>
        <h2 id="sec-tool-catalog">2. 24 项平台声明能力与运行时授权矩阵</h2>
        <div class="callout is-warn">
          <strong>运行权限核对声明：</strong><code>backend/app/tools.py</code> 作为全平台资产盘点目录，完整申报了工作区读写与沙箱命令等 24 项能力规格；而在实际运行的 Go Norma 推理链路（<code>worker/runtime.go</code>）中，远端大模型与 Worker 进程被硬编码限制仅能访问 <code>observe_demo_app</code>（6 项集群与指标检查）、<code>delegate_sre_team</code> 及只读 <code>query_mcp_tool</code>，不具备随意写文件或任意 Shell 执行权限。前端模拟数据（<code>toolCatalog.ts</code>）另包含 4 个历史兼容别名。
        </div>
        <div class="filter-bar">
          <input type="search" id="toolsSearchInput" class="filter-input" placeholder="过滤工具 ID、作用范围、角色或 Schema 参数…" aria-label="过滤 24 项工具" />
          <div class="chip-group" id="toolsRiskFilter" role="group" aria-label="按风险分级筛选">
            <button type="button" class="chip-btn is-active" data-risk="all">全部 (24)</button>
            <button type="button" class="chip-btn" data-risk="read">只读 (14)</button>
            <button type="button" class="chip-btn" data-risk="dispatch">调度 (2)</button>
            <button type="button" class="chip-btn" data-risk="guarded">策略校验 (3)</button>
            <button type="button" class="chip-btn" data-risk="approval">人工审批 (5)</button>
          </div>
          <span class="badge badge-blue" id="toolsCountBadge">显示 24 / 24 项</span>
        </div>
        <div class="table-wrap">
          <table class="wiki-table" id="toolsMatrixTable">
            <thead><tr><th>工具 ID 与名称</th><th>来源与范围</th><th>风险等级</th><th>适用主体与实际边界</th><th>参数 Schema 及职责</th></tr></thead>
            <tbody id="toolsMatrixBody"></tbody>
          </table>
        </div>
      `,
    },
    {
      id: '2.5-persistence-and-data-model',
      section: '2. 后端控制面',
      title: '2.5 持久化与数据模型 (Persistence & Data Model)',
      level: 2,
      sources: ['backend/app/store.py', 'backend/alembic/versions/0001_console_state.py', 'backend/alembic/versions/0002_spill_retention.py', 'backend/alembic/versions/0003_worker_relay_and_retention.py'],
      bodyHtml: `
        <h2 id="sec-schema">1. 核心数据库表定义</h2>
        <p>关系型数据库（生产推荐 PostgreSQL 16/17，开发可选 SQLite）是系统状态的单一权威真相源（Source of Truth）。<code>backend/app/store.py</code> 通过 SQLAlchemy 维护 5 张核心表：</p>
        <div class="table-wrap">
          <table class="wiki-table">
            <thead><tr><th>数据表名</th><th>核心用途与一致性语义</th></tr></thead>
            <tbody>
              <tr><td><code>console_projection</code></td><td>存储整体控制台状态的权威 JSON 投影快照，经事务咨询锁保护防止竞争覆盖</td></tr>
              <tr><td><code>console_event</code></td><td>单调有序持久化事件流，驱动 <code>/api/v1/events/stream</code> SSE 增量回放与断点续传</td></tr>
              <tr><td><code>console_spill</code></td><td>按 <code>SpillRef</code> 索引存储脱敏容器原始日志，受 Watchdog 定期回收策略控制</td></tr>
              <tr><td><code>console_relay_state</code></td><td>记录已配对桌面设备凭据指纹、短时连接票据与当前选定推理模型状态</td></tr>
              <tr><td><code>console_worker_heartbeat</code></td><td>独立存储 Go Worker 心跳时间戳与就绪指标，避免频繁心跳写入争抢主投影行锁</td></tr>
            </tbody>
          </table>
        </div>
        <h2 id="sec-dal">2. 事务并发控制与模式迁移</h2>
        <p>状态写修改在 PostgreSQL 下获取咨询锁 <code>pg_advisory_xact_lock(321802419)</code> 及行级排他锁后在同一 ACID 事务内同时更新快照与追加有序事件（经由 <code>Change</code> 与 <code>RelayChange</code> 变更封装器提交），最后再触发 Redis Pub/Sub 唤醒通知。历史归档由 <code>prune_archived_threads()</code> 进行有界修剪。表结构变更统一托管于 <code>backend/alembic/</code> 目录下按版本序排列的迁移脚本（<code>0001</code>–<code>0003</code>）。</p>
      `,
    },
    {
      id: '2.6-relay-notifications-and-metrics',
      section: '2. 后端控制面',
      title: '2.6 中继网关、通知与可观测指标 (Relay & Metrics)',
      level: 2,
      sources: ['backend/app/relay.py', 'backend/app/notifier.py', 'backend/app/metrics.py'],
      bodyHtml: `
        <h2 id="sec-relay-subprotocol">1. podpond-relay-v1 模型与 MCP 双向中继</h2>
        <p><code>backend/app/relay.py</code> 为集群内部与操作员本地工作站建立了加密反向控制信道：</p>
        <ul>
          <li><strong>作用域版本演进与参数检查</strong>：<code>verify_scope()</code> 支持 <code>assigned-observation-v1</code> 至 <code>v4</code>，强制核验每轮请求的数据结构规范（<code>validate_document()</code> 拒绝非有限浮点等异常值）；<code>clean_text()</code> 在送出数据前执行敏感情报脱敏替换。</li>
          <li><strong>多路复用载荷</strong>：单个桌面建立连接的 WebSocket 信道复用承载诊断推理请求、模型列表拉取、Prompt 规范化流式改写与受限只读 MCP 透传查询。</li>
        </ul>
        <h2 id="sec-notifier">2. 内部与外部事件通知总线</h2>
        <p><code>notifier.py</code> 划分了双路异步分发组件：面向内部唤醒的 <code>RedisNotifier</code> 发布到 <code>podpond:events</code> 与 <code>podpond:events:diagnostics</code> 频道，在 Redis 离线时平滑切回控制面定周期 DB 轮询；面向运维群组的 <code>WebhookNotifier</code> 支持飞书（Feishu）、钉钉（DingTalk）与通用 JSON Webhook 格式并实施 URL 脱敏。</p>
        <h2 id="sec-prometheus-metrics">3. 自身服务监控指标</h2>
        <p><code>metrics.py</code>（<code>ConsoleMetrics</code>）在控制面导出 OpenMetrics 标准采集文本（<code>/api/v1/metrics</code>），核心度量指标包含：<code>podpond_http_requests_total</code>、<code>podpond_http_request_duration_seconds</code>、<code>podpond_sse_connections_active</code>、<code>podpond_alerts_received_total</code> 与 <code>podpond_relay_jobs_total</code>，同时供内部基准统计接口 <code>compute_live_benchmark()</code> 读取。</p>
      `,
    },
    {
      id: '3-go-norma-worker',
      section: '3. Go Norma Worker',
      title: 'Go Norma Worker 概览',
      level: 1,
      sources: ['backend/worker-go/go.mod', 'backend/worker-go/cmd/worker/main.go'],
      bodyHtml: `
        <h2 id="sec-worker-overview">核心定位与边界目标</h2>
        <p>Go Norma Worker（<code>backend/worker-go</code>）是负责执行自动化诊断推理循环的独立二进制服务，构建于 Go 1.26.3 与 <code>github.com/Autumn-27/norma v0.4.4</code> 框架。设计上与 Python 控制面完全进程分离：Go Worker 不直连数据库、不直接调用任何 Kubernetes API、也不拥有任何 LLM API Key。</p>
        <h2 id="sec-worker-children">子章节导航</h2>
        <div class="child-grid">
          <button type="button" class="child-link-card" data-jump-page="3.1-worker-runtime-and-agent-loop"><span class="child-link-title">3.1 Worker 运行时与智能体循环</span><span class="child-link-desc">主循环阶段、工具先序检验与固定双角色并行协同</span></button>
          <button type="button" class="child-link-card" data-jump-page="3.2-worker-control-plane-contract"><span class="child-link-title">3.2 Worker 控制面契约</span><span class="child-link-desc">DTO 结构体定义、120s 租约机制与 worker.yaml 安全基线</span></button>
        </div>
        <h2 id="sec-worker-verify">构建与单元测试</h2>
        <div class="code-block-wrap">
          <div class="code-block-header"><span>PowerShell · 编译与测试 Go Worker</span><button type="button" class="copy-btn">复制</button></div>
          <pre><code>cd backend/worker-go
go test -count=1 ./...
go build -o ./podpond-worker ./cmd/worker</code></pre>
        </div>
      `,
    },
    {
      id: '3.1-worker-runtime-and-agent-loop',
      section: '3. Go Norma Worker',
      title: '3.1 Worker 运行时与智能体循环 (Runtime & Agent Loop)',
      level: 2,
      sources: ['backend/worker-go/worker/runtime.go', 'backend/worker-go/worker/loop.go', 'backend/worker-go/worker/delegation.go', 'backend/worker-go/worker/tool.go', 'backend/worker-go/worker/provider.go'],
      bodyHtml: `
        <h2 id="sec-go-modules">1. 核心模块组织</h2>
        <ul>
          <li><code>runtime.go</code> 与 <code>loop.go</code>：管理租约领取生命周期、自适应思考等级解析（从 <code>NONE</code> 到 <code>ULTRA</code> 动态控制观测次数及推理轮次）、以及执行轨迹（Trace）校验。</li>
          <li><code>tool.go</code> 与 <code>source.go</code>：用严格 <code>additionalProperties: false</code> 的 JSON Schema 注册白名单工具，确保参数完全符合控制面校验范围。</li>
          <li><code>delegation.go</code>：实现并发有界协同（<code>delegate_sre_team</code>）。</li>
          <li><code>provider.go</code>：将标准 LLM 请求透明转发至控制面受限模型代理入口，经 WSS 中继交由操作员桌面端算力完成推理。</li>
        </ul>
        <h2 id="sec-bounded-delegation">2. 有界双子角色协同约束</h2>
        <p>为抑止自由递归多智能体之间互相调用引起的上下文膨胀与不可预测延迟，主循环收集完首轮及按需补充的只读证据后，允许至多执行 1 次 <code>delegate_sre_team</code> 并发扇出：</p>
        <ul>
          <li><strong>现象诊断专家（<code>diagnostician</code>）</strong>：注入空工具注册表（<code>tool.NewRegistry()</code>）、设置 <code>PermissionMode: ModePlan</code>、<code>MaxTurns: 1</code>、<code>MaxTokens: 700</code>，专注核对当前观测日志与异常证据链之间的因果矛盾与不确定性。</li>
          <li><strong>恢复策略复核者（<code>recovery_reviewer</code>）</strong>：同样受限为单轮无工具推理，专项评估针对目标工作负载发出调整建议时的潜在级联风险与恢复前提条件。</li>
        </ul>
      `,
    },
    {
      id: '3.2-worker-control-plane-contract',
      section: '3. Go Norma Worker',
      title: '3.2 Worker 控制面契约 (Worker Contract)',
      level: 2,
      sources: ['backend/worker-go/worker/task.go', 'backend/app/worker_routes.py', 'backend/deploy/worker.yaml'],
      bodyHtml: `
        <h2 id="sec-dto-contract">1. 内部传输 DTO 定义</h2>
        <p>Go Worker（<code>task.go</code>）与控制面（<code>worker_routes.py</code>）之间经内部 JSON DTO 严密同步任务状态：</p>
        <div class="table-wrap">
          <table class="wiki-table">
            <thead><tr><th>结构体 (DTO)</th><th>通信方向</th><th>包含关键字段与防篡改校验</th></tr></thead>
            <tbody>
              <tr><td><code>LeasedTask</code></td><td>控制面 → Worker</td><td><code>thread_id</code>、租约世代标号（Lease Generation）、预算设定及初始脱敏上下文</td></tr>
              <tr><td><code>ObserveTask</code></td><td>Worker → 控制面</td><td>目标命名空间、工作负载与受限观测种类（<code>ObservationKind</code>）</td></tr>
              <tr><td><code>SuggestedRepair</code></td><td>Worker → 控制面</td><td>基于已有证据产出的结构化提案意图，仅供控制面提交预览转换</td></tr>
              <tr><td><code>NormaTraceEvent</code></td><td>Worker → 控制面</td><td>携带步骤类型、只读工具结果哈希引用与子角色输出片段</td></tr>
              <tr><td><code>CompletedTask</code></td><td>Worker → 控制面</td><td>汇总总结、<code>Trace</code> 与提案建议；控制面对照实际观测缓存做一致性验签</td></tr>
            </tbody>
          </table>
        </div>
        <h2 id="sec-lease-deployment">2. 租约机制与零特权沙箱清单</h2>
        <p>外部集群部署中单次租约默认时长 120s（本地进程运行模式 90s），执行过程中定期发送心跳；任务执行超时或崩溃时由 Watchdog 自动接管并回收排队。</p>
        <p><code>backend/deploy/worker.yaml</code> 强制配置：<code>automountServiceAccountToken: false</code>、<code>runAsNonRoot: true</code>（UID/GID <code>65532</code>）、<code>seccompProfile: RuntimeDefault</code>、<code>readOnlyRootFilesystem: true</code> 及 <code>capabilities.drop: ["ALL"]</code>，并通过 8081 端口提供标准 <code>/health/live</code> 与 <code>/health/ready</code> 探针。</p>
      `,
    }
  );
})();
