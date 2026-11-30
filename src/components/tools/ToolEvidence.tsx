import { Fragment } from 'react';
import { podStatusLabel } from '../../types/pod';
import { displayTimestamp, hideSessionIds, podDisplayName, userFacingText } from '../../types/presentation';
import type { ToolObservation, ToolRun } from '../../types/tools';

type Row = Record<string, unknown>;
type Column = readonly [key: string, label: string];
const columns = {
  pods: [['name', '运行实例'], ['ready', '就绪'], ['status', '状态'], ['restarts', '重启次数']],
  events: [['time', '时间'], ['type', '类型'], ['reason', '原因'], ['object', '对象'], ['message', '消息']],
  endpoints: [['podName', '后端实例'], ['addresses', '地址'], ['ready', '就绪'], ['terminating', '终止中']],
  replicaSets: [['revision', '发布版本'], ['desiredReplicas', '期望副本'], ['readyReplicas', '就绪副本']],
  conditions: [['type', '条件'], ['status', '状态'], ['reason', '原因']],
  containers: [['name', '容器'], ['image', '镜像']],
  ports: [['name', '端口名称'], ['protocol', '协议'], ['port', '服务端口'], ['targetPort', '后端端口']],
  lines: [['timestamp', '时间'], ['level', '级别'], ['text', '日志']],
} as const satisfies Record<string, readonly Column[]>;

function record(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Row : {};
}

function rows(value: unknown) {
  return Array.isArray(value) ? value.map(record) : [];
}

function valueLabel(value: unknown): string {
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'string' || typeof value === 'number') return hideSessionIds(String(value));
  if (Array.isArray(value)) return value.map(valueLabel).join('、');
  return '—';
}

function EvidenceTable({ data, fields, empty }: { data: Row[]; fields: readonly Column[]; empty: string }) {
  if (!data.length) return <p className="tool-note">{empty}</p>;
  return <div className="tool-evidence-scroll"><table className="tool-evidence-table">
    <thead><tr>{fields.map(([key, label]) => <th key={key} scope="col">{label}</th>)}</tr></thead>
    <tbody>{data.map((row, index) => <tr key={index}>{fields.map(([key]) =>
      <td key={key}>{valueLabel(row[key])}</td>)}</tr>)}</tbody>
  </table></div>;
}

function Facts({ data, fields }: { data: Row; fields: readonly Column[] }) {
  return <dl className="tool-facts">
    {fields.map(([key, label]) => <Fragment key={key}><dt>{label}</dt><dd>{valueLabel(data[key])}</dd></Fragment>)}
  </dl>;
}

function MetricReadings({ data }: { data: Row }) {
  const cpuUnit = data.cpuUnit === 'percent of one core' ? '%（单核）' : '%';
  const series = [
    { key: 'cpuPercent', name: 'CPU', unit: cpuUnit },
    { key: 'memoryMi', name: '内存工作集', unit: 'MiB' },
    { key: 'errorPercent', name: 'HTTP 5xx', unit: '%' },
  ];
  return <dl className="tool-metric-readings">
    {series.map(({ key, name, unit }) => {
      const samples = rows(data[key]).map(item => item.value)
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
      const latest = samples.at(-1);
      return <div key={key}><dt>{name}</dt>
        <dd>{latest === undefined ? '暂无样本' : <>{new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(latest)}{unit && <small> {unit}</small>}</>}</dd>
        <span>{samples.length ? `${samples.length} 个样本 · 最近值` : '—'}</span>
      </div>;
    })}
  </dl>;
}

function namedInstances(data: Row[], key: 'name' | 'podName', target?: string) {
  const pods = data.flatMap(row => typeof row[key] === 'string' ? [{ name: row[key], deployment: target }] : []);
  return data.map(row => typeof row[key] === 'string'
    ? { ...row, [key]: podDisplayName({ name: row[key], deployment: target }, pods) }
    : row);
}

function ObservationDetails({ data, observation, target }: { data: Row; observation?: ToolObservation; target: string }) {
  if (data.unavailable) return <p className="tool-note">{userFacingText(valueLabel(data.unavailable), '当前无法取得检查数据。')}</p>;
  switch (observation) {
    case 'readiness':
      return <EvidenceTable data={namedInstances(rows(data.pods), 'name', target).map(row => ({
        ...row, status: typeof row.status === 'string' ? podStatusLabel(row.status) : row.status,
      }))} fields={columns.pods} empty="当前工作负载没有运行实例。" />;
    case 'events':
      return <EvidenceTable data={rows(data.events).map(row => ({
        ...row,
        object: userFacingText(valueLabel(row.object)),
        message: userFacingText(valueLabel(row.message), '可在原始数据中查看事件详情。'),
        type: row.type === 'Warning' ? '告警' : '普通',
      }))} fields={columns.events} empty="本次查询未返回集群事件。" />;
    case 'logs':
      return <>
        <Facts data={{ ...data, podName: typeof data.podName === 'string' ? podDisplayName({ name: data.podName, deployment: target }) : undefined }}
          fields={ [['podName', '运行实例'], ['container', '容器'], ['lineCount', '采样行数']] } />
        <EvidenceTable data={rows(data.lines)} fields={columns.lines} empty="本次查询未返回容器日志。" />
      </>;
    case 'endpoints':
      return <>
        <Facts data={{ ...record(data.service), ...data }} fields={ [['name', 'Service'], ['type', '类型'], ['endpointCount', '端点总数'], ['readyCount', '已就绪']] } />
        <EvidenceTable data={rows(record(data.service).ports)} fields={columns.ports} empty="当前 Service 无端口。" />
        <EvidenceTable data={namedInstances(rows(data.endpoints), 'podName')} fields={columns.endpoints} empty="当前服务暂无后端端点。" />
        {data.endpointsTruncated === true && <p className="tool-note">端点数量超过单次返回上限。</p>}
      </>;
    case 'rollout': {
      const deployment = record(data.deployment);
      const conditions = rows(deployment.conditions);
      return <>
        <Facts data={deployment} fields={ [['name', '工作负载'], ['desiredReplicas', '期望副本'], ['updatedReplicas', '已更新'], ['readyReplicas', '已就绪'], ['availableReplicas', '可用副本']] } />
        <EvidenceTable data={rows(deployment.containers)} fields={columns.containers} empty="本次查询未返回容器镜像。" />
        <EvidenceTable data={rows(data.replicaSets)} fields={columns.replicaSets} empty="本次查询未返回发布历史。" />
        {data.replicaSetsTruncated === true && <p className="tool-note">只显示最近的部分发布修订。</p>}
        {conditions.length > 0 && <EvidenceTable data={conditions} fields={columns.conditions} empty="" />}
      </>;
    }
    case 'metrics':
      return <MetricReadings data={data} />;
    default:
      return null;
  }
}

export function ToolEvidence({ run, observation }: { run: ToolRun; observation?: ToolObservation }) {
  return <section className="tool-evidence" aria-label="检查结果" aria-live="polite">
    <header><strong>检查结果</strong><span>{displayTimestamp(run.observedAt)} · {run.durationMs} ms</span></header>
    <p>{userFacingText(run.summary, '已完成检查。')}</p>
    <ObservationDetails data={record(run.result)} observation={observation} target={run.target} />
    <details className="tool-json">
      <summary>原始 JSON</summary>
      <pre className="json-view">{hideSessionIds(JSON.stringify(run.result, null, 2) ?? '')}</pre>
    </details>
  </section>;
}
