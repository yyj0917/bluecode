'use client';

import { useEffect, useMemo, useState } from 'react';
import ReactFlow, {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  Position,
  type Edge,
  type Node,
  type NodeMouseHandler,
  type NodeTypes,
} from 'reactflow';
import { AgentNode, type AgentNodeData } from '@/components/workflow/AgentNode';
import type {
  AgentStatus,
  ExecutionSnapshot,
  ExecutionTaskSnapshot,
  WorkflowConfig,
  WorkflowNode,
} from '@/lib/execution-state';
import 'reactflow/dist/style.css';

const nodeTypes: NodeTypes = {
  agent: AgentNode,
};

const MODEL_NAMES: Record<string, string> = {
  'diff-analyzer': 'claude-haiku-4-5-20251001',
  'rag-retriever': 'fuse.js',
  'code-reviewer': 'claude-sonnet-4-6',
  'pr-writer': 'claude-sonnet-4-6',
};

const AGENT_LABELS: Record<string, string> = {
  'diff-analyzer': 'Diff Analyzer',
  'rag-retriever': 'RAG Retriever',
  'code-reviewer': 'Code Reviewer',
  'pr-writer': 'PR Writer',
};

interface WorkflowCanvasProps {
  snapshot: ExecutionSnapshot;
}

interface SelectedNodeDetails {
  workflowNode: WorkflowNode;
  task?: ExecutionTaskSnapshot;
}

function getLayers(workflow: WorkflowConfig): string[][] {
  const levels = new Map<string, number>();
  const nodeById = new Map(workflow.nodes.map((node) => [node.id, node]));

  function computeLevel(nodeId: string): number {
    const cached = levels.get(nodeId);

    if (cached !== undefined) {
      return cached;
    }

    const node = nodeById.get(nodeId);

    if (!node || node.dependsOn.length === 0) {
      levels.set(nodeId, 0);
      return 0;
    }

    const level = Math.max(...node.dependsOn.map(computeLevel)) + 1;
    levels.set(nodeId, level);
    return level;
  }

  for (const node of workflow.nodes) {
    computeLevel(node.id);
  }

  const grouped = new Map<number, string[]>();

  for (const node of workflow.nodes) {
    const level = levels.get(node.id) ?? 0;
    const bucket = grouped.get(level) ?? [];
    bucket.push(node.id);
    grouped.set(level, bucket);
  }

  return [...grouped.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, ids]) => ids);
}

function getTaskForNode(snapshot: ExecutionSnapshot, node: WorkflowNode) {
  const taskId = snapshot.nodeTaskMap?.[node.id];
  if (taskId) {
    return snapshot.tasks.find((task) => task.id === taskId);
  }
  return snapshot.tasks.find((task) => task.agentId === node.agent);
}

function getNodeStatus(snapshot: ExecutionSnapshot, node: WorkflowNode): AgentStatus {
  return (getTaskForNode(snapshot, node)?.status as AgentStatus | undefined) ?? 'pending';
}

function createNodes(snapshot: ExecutionSnapshot): Node<AgentNodeData>[] {
  const layers = getLayers(snapshot.workflow);
  const positions = new Map<string, { x: number; y: number }>();

  layers.forEach((layer, layerIndex) => {
    layer.forEach((nodeId, rowIndex) => {
      positions.set(nodeId, {
        x: layerIndex * 300,
        y: rowIndex * 170,
      });
    });
  });

  return snapshot.workflow.nodes.map((workflowNode) => {
    const task = getTaskForNode(snapshot, workflowNode);
    const usage = snapshot.tokenUsage.byAgent[workflowNode.agent];

    return {
      id: workflowNode.id,
      type: 'agent',
      position: positions.get(workflowNode.id) ?? { x: 0, y: 0 },
      draggable: false,
      data: {
        agentId: workflowNode.agent,
        label: AGENT_LABELS[workflowNode.agent] ?? workflowNode.agent,
        status: getNodeStatus(snapshot, workflowNode),
        inputTokens: usage?.input_tokens ?? 0,
        outputTokens: usage?.output_tokens ?? 0,
        modelName: MODEL_NAMES[workflowNode.agent] ?? 'Unknown model',
      },
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
      selected: task?.status === 'running',
    };
  });
}

function createEdges(snapshot: ExecutionSnapshot): Edge[] {
  return snapshot.workflow.edges.map((edge) => {
    const sourceNode = snapshot.workflow.nodes.find((node) => node.id === edge.source);
    const sourceTask = sourceNode ? getTaskForNode(snapshot, sourceNode) : undefined;
    const sourceStatus = sourceTask?.status ?? 'pending';
    const completed = sourceStatus === 'completed';
    const conditional = Boolean(edge.condition);

    return {
      id: `${edge.source}-${edge.target}`,
      source: edge.source,
      target: edge.target,
      type: 'smoothstep',
      animated: completed,
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: completed ? '#34d399' : conditional ? '#94a3b8' : '#60a5fa',
      },
      style: {
        stroke: completed ? '#34d399' : conditional ? '#94a3b8' : '#60a5fa',
        strokeWidth: 2,
        strokeDasharray: conditional ? '6 4' : undefined,
      },
    };
  });
}

function formatJson(value: unknown): string {
  if (value === undefined) {
    return 'No data';
  }

  if (typeof value === 'string') {
    return value;
  }

  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function WorkflowCanvas({ snapshot }: WorkflowCanvasProps) {
  const nodes = useMemo(() => createNodes(snapshot), [snapshot]);
  const edges = useMemo(() => createEdges(snapshot), [snapshot]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    snapshot.workflow.nodes[0]?.id ?? null,
  );

  useEffect(() => {
    setSelectedNodeId(snapshot.workflow.nodes[0]?.id ?? null);
  }, [snapshot]);

  const selectedNode = useMemo<SelectedNodeDetails | null>(() => {
    if (!selectedNodeId) {
      return null;
    }

    const workflowNode = snapshot.workflow.nodes.find((node) => node.id === selectedNodeId);

    if (!workflowNode) {
      return null;
    }

    return {
      workflowNode,
      task: getTaskForNode(snapshot, workflowNode),
    };
  }, [selectedNodeId, snapshot]);

  const handleNodeClick = useMemo<NodeMouseHandler>(
    () => (_event, node) => {
      setSelectedNodeId(node.id);
    },
    [],
  );

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
      <div className="h-[720px] overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border)] bg-slate-950/70 shadow-[var(--shadow-card)]">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          onNodeClick={handleNodeClick}
          proOptions={{ hideAttribution: true }}
          defaultEdgeOptions={{ type: 'smoothstep' }}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable
        >
          <Background color="#334155" gap={20} size={1} />
          <MiniMap
            pannable
            zoomable
            style={{ background: '#020617' }}
            nodeColor={(node) => {
              const status = (node.data as AgentNodeData | undefined)?.status;
              if (status === 'completed') return '#10b981';
              if (status === 'running') return '#3b82f6';
              if (status === 'failed' || status === 'killed') return '#ef4444';
              return '#94a3b8';
            }}
          />
          <Controls className="!border !border-white/10 !bg-slate-900/90 !text-slate-200" />
        </ReactFlow>
      </div>

      <aside className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-slate-950/75 p-5 shadow-[var(--shadow-card)]">
        <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Selected Node</p>
        {selectedNode ? (
          <div className="mt-4 space-y-5">
            <div>
              <h2 className="text-xl font-semibold text-white">
                {AGENT_LABELS[selectedNode.workflowNode.agent] ?? selectedNode.workflowNode.agent}
              </h2>
              <p className="mt-1 text-sm text-slate-400">{selectedNode.workflowNode.description}</p>
            </div>

            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-xl border border-white/10 bg-white/5 p-3">
                <dt className="text-slate-400">Status</dt>
                <dd className="mt-1 font-medium text-white">{selectedNode.task?.status ?? 'pending'}</dd>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-3">
                <dt className="text-slate-400">Model</dt>
                <dd className="mt-1 font-medium text-white">
                  {MODEL_NAMES[selectedNode.workflowNode.agent] ?? 'Unknown model'}
                </dd>
              </div>
            </dl>

            <div className="rounded-xl border border-white/10 bg-white/5 p-4">
              <h3 className="text-sm font-medium text-white">Input</h3>
              <pre className="mt-3 overflow-x-auto whitespace-pre-wrap text-xs leading-6 text-slate-300">
                {formatJson(selectedNode.workflowNode.input)}
              </pre>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/5 p-4">
              <h3 className="text-sm font-medium text-white">Output</h3>
              <pre className="mt-3 max-h-[260px] overflow-auto whitespace-pre-wrap text-xs leading-6 text-slate-300">
                {formatJson(selectedNode.task?.output ?? selectedNode.task?.error)}
              </pre>
            </div>
          </div>
        ) : (
          <p className="mt-4 text-sm text-slate-400">Select an agent node to inspect details.</p>
        )}
      </aside>
    </div>
  );
}
