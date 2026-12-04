"use client";

import { useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/apiClient";
import ProjectDialog from "@/features/projects/ProjectDialog";
import { operationError } from "./operationApi";
import type { NodeMeta } from "./graphModel";

interface Version {
  version_no: number;
  content: string;
  created_at: string;
}

interface Metrics {
  subtree_size: number;
  density_score: number;
}

const button = "rounded border px-3 py-1 text-sm disabled:opacity-50";
const pageSize = 25;

export default function NodeDetails({
  projectId,
  node,
  readOnly,
  onClose,
  refresh,
}: {
  projectId: number;
  node: NodeMeta;
  readOnly: boolean;
  onClose: () => void;
  refresh: () => Promise<unknown>;
}) {
  const path = `/projects/${projectId}/nodes/${node.id}`;
  const versions = useInfiniteQuery({
    queryKey: ["node-versions", projectId, node.id],
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam, signal }) =>
      (
        await apiClient.get<Version[]>(`${path}/versions`, {
          params: { before_version: pageParam, limit: pageSize },
          signal,
        })
      ).data,
    getNextPageParam: (page) =>
      page.length === pageSize ? page.at(-1)?.version_no : undefined,
  });
  const metrics = useQuery({
    queryKey: ["node-metrics", projectId, node.id],
    queryFn: async ({ signal }) =>
      (await apiClient.get<Metrics>(`${path}/metrics`, { signal })).data,
  });
  const [selected, setSelected] = useState<Version>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const restore = async () => {
    if (!selected || busy || readOnly) return;
    setBusy(true);
    setError("");
    try {
      await apiClient.post(`${path}/versions/${selected.version_no}/restore`, {
        expected_version: node.version,
      });
      setSelected(undefined);
      await Promise.all([versions.refetch(), refresh()]);
    } catch (e) {
      setError(operationError(e));
      await refresh().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };
  return (
    <ProjectDialog
      title={`노드 #${node.id} 이력과 지표`}
      busy={busy}
      onClose={onClose}
    >
      <div className="space-y-4 text-sm">
        {metrics.isLoading && <p role="status">가지 지표를 불러오는 중…</p>}
        {metrics.data && (
          <p>
            이 노드와 하위 노드 {metrics.data.subtree_size}개 · 활성 비율{" "}
            {Math.round(metrics.data.density_score * 100)}%
          </p>
        )}
        {metrics.isError && (
          <button className={button} onClick={() => void metrics.refetch()}>
            가지 지표 다시 불러오기
          </button>
        )}
        <h3 className="font-semibold">내용 버전</h3>
        {versions.isLoading && <p role="status">내용 이력을 불러오는 중…</p>}
        {versions.isError && (
          <button className={button} onClick={() => void versions.refetch()}>
            내용 이력 다시 불러오기
          </button>
        )}
        {!!versions.data && !versions.data.pages[0]?.length && (
          <p>저장된 내용 버전이 없습니다.</p>
        )}
        <ul className="max-h-40 space-y-1 overflow-auto">
          {versions.data?.pages.flat().map((version) => (
            <li key={version.version_no}>
              <button
                className={button}
                disabled={busy}
                aria-pressed={selected?.version_no === version.version_no}
                onClick={() => {
                  setSelected(version);
                  setError("");
                }}
              >
                버전 {version.version_no} ·{" "}
                {new Date(version.created_at).toLocaleString("ko-KR")}
              </button>
            </li>
          ))}
        </ul>
        {versions.hasNextPage && (
          <button
            className={button}
            disabled={versions.isFetchingNextPage}
            onClick={() => void versions.fetchNextPage()}
          >
            이전 버전 더 보기
          </button>
        )}
        {selected && (
          <section className="space-y-2" aria-label="버전 비교">
            <h3 className="font-medium">현재 내용 · 버전 {node.version}</h3>
            <p className="whitespace-pre-wrap break-words rounded bg-slate-50 p-2">
              {node.label}
            </p>
            <h3 className="font-medium">선택한 버전 {selected.version_no}</h3>
            <p className="whitespace-pre-wrap break-words rounded bg-indigo-50 p-2">
              {selected.content}
            </p>
            {!readOnly && selected.version_no !== node.version && (
              <button
                className={button}
                disabled={busy}
                onClick={() => void restore()}
              >
                이 내용을 새 버전으로 복원
              </button>
            )}
          </section>
        )}
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
      </div>
    </ProjectDialog>
  );
}
