import React, { useState, useMemo } from 'react';
import { AtlasNode, AtlasEdge, AffectedNode, InvestorFilter } from '../../types/atlas';
import { resolveNodeFinancialProfile } from '../../data/investorData';
import { MajorCategory, getMajorRoleLabel } from '../../data/careerData';
import { formatNodeNames } from '../../utils/formatters';

interface AtlasGraphProps {
  nodes: AtlasNode[];
  edges: AtlasEdge[];
  selectedLayers: number[];
  selectedNode: AtlasNode | null;
  onSelectNode: (node: AtlasNode | null) => void;
  shockMap?: Record<string, AffectedNode>;
  isCareerMode?: boolean;
  selectedMajor?: MajorCategory | 'ALL';
  isInvestorMode?: boolean;
  investorFilter?: InvestorFilter;
}

const LAYER_X_MAP: Record<number, number> = {
  1: 120,  // L1 材料
  2: 330,  // L2 設備
  3: 540,  // L3 EDA/IP
  4: 750,  // L4 IC 設計
  5: 960,  // L5 晶圓製造
  6: 1170, // L6 封測
  7: 1380, // L7 零組件/HBM
  8: 1590, // L8 終端/CSP
};

const LAYER_COLORS: Record<number, string> = {
  1: '#3B82F6',
  2: '#06B6D4',
  3: '#10B981',
  4: '#F59E0B',
  5: '#EF4444',
  6: '#8B5CF6',
  7: '#EC4899',
  8: '#6366F1',
};

export const AtlasGraph: React.FC<AtlasGraphProps> = ({
  nodes,
  edges,
  selectedLayers,
  selectedNode,
  onSelectNode,
  shockMap = {},
  isCareerMode = false,
  selectedMajor = 'ALL',
  isInvestorMode = false,
  investorFilter = 'ALL',
}) => {
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 40, y: 50 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });

  // 過濾當前選中層級的節點
  const visibleNodes = useMemo(() => {
    return nodes.filter((n) => selectedLayers.includes(n.layer_id));
  }, [nodes, selectedLayers]);

  const visibleNodeIds = useMemo(
    () => new Set(visibleNodes.map((n) => n.id)),
    [visibleNodes]
  );

  // 過濾可見的邊
  const visibleEdges = useMemo(() => {
    return edges.filter(
      (e) => visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target)
    );
  }, [edges, visibleNodeIds]);

  // 為每個層級的節點分配 Y 軸坐標
  const nodePositions = useMemo(() => {
    const layerGroups: Record<number, AtlasNode[]> = {};
    visibleNodes.forEach((n) => {
      if (!layerGroups[n.layer_id]) layerGroups[n.layer_id] = [];
      layerGroups[n.layer_id].push(n);
    });

    const posMap: Record<string, { x: number; y: number }> = {};
    Object.keys(layerGroups).forEach((layerKey) => {
      const lid = Number(layerKey);
      const list = layerGroups[lid];
      const startY = 90;
      const gapY = 94;
      list.forEach((node, idx) => {
        posMap[node.id] = {
          x: LAYER_X_MAP[lid] || 500,
          y: startY + idx * gapY,
        };
      });
    });
    return posMap;
  }, [visibleNodes]);

  // 計算與當前選中節點有連線的相關節點 ID
  const connectedNodeIds = useMemo(() => {
    if (!selectedNode) return null;
    const ids = new Set<string>([selectedNode.id]);
    edges.forEach((e) => {
      if (e.source === selectedNode.id) ids.add(e.target);
      if (e.target === selectedNode.id) ids.add(e.source);
    });
    return ids;
  }, [selectedNode, edges]);

  // 畫布拖曳處理
  const handleMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).tagName === 'svg' || (e.target as HTMLElement).id === 'graph-bg') {
      setIsDragging(true);
      setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isDragging) {
      setPan({
        x: e.clientX - dragStart.x,
        y: e.clientY - dragStart.y,
      });
    }
  };

  const handleMouseUp = () => setIsDragging(false);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.08 : 0.92;
    setScale((prev) => Math.min(Math.max(prev * zoomFactor, 0.35), 2.5));
  };

  return (
    <div
      className="relative flex-1 h-full bg-slate-950 overflow-hidden cursor-grab active:cursor-grabbing"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onWheel={handleWheel}
    >
      {/* 畫布控制按鈕 */}
      <div className="absolute top-4 left-4 z-10 flex items-center gap-2 bg-slate-900/90 border border-slate-800 rounded-lg p-1.5 backdrop-blur shadow-lg text-xs text-slate-300">
        <button
          onClick={() => setScale((s) => Math.min(s + 0.15, 2.0))}
          className="px-2 py-1 hover:bg-slate-800 rounded font-bold"
        >
          +
        </button>
        <span className="font-mono">{Math.round(scale * 100)}%</span>
        <button
          onClick={() => setScale((s) => Math.max(s - 0.15, 0.4))}
          className="px-2 py-1 hover:bg-slate-800 rounded font-bold"
        >
          -
        </button>
        <button
          onClick={() => {
            setScale(1);
            setPan({ x: 40, y: 50 });
          }}
          className="px-2 py-1 hover:bg-slate-800 rounded text-slate-400 hover:text-slate-200"
        >
          重置
        </button>
      </div>

      {/* 層級標籤提示頂條 */}
      <div className="absolute top-4 right-4 z-10 flex items-center gap-3 bg-slate-900/80 border border-slate-800 px-3 py-1.5 rounded-lg text-xs text-slate-400">
        <span className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
          紅色邊：單一來源獨家供貨 (Single Source)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-0.5 bg-indigo-400" />
          粗細：依賴度係數 (Dependency Weight)
        </span>
      </div>

      {/* SVG 向量拓撲圖 */}
      <svg
        id="graph-bg"
        className="w-full h-full"
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
          transformOrigin: '0 0',
        }}
      >
        <defs>
          <marker
            id="arrow"
            viewBox="0 0 10 10"
            refX="22"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748B" />
          </marker>
          <marker
            id="arrow-single"
            viewBox="0 0 10 10"
            refX="22"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#EF4444" />
          </marker>
          <marker
            id="arrow-active"
            viewBox="0 0 10 10"
            refX="22"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#38BDF8" />
          </marker>
        </defs>

        {/* 層級垂直引導背景線 */}
        {selectedLayers.map((lid) => {
          const x = LAYER_X_MAP[lid];
          return (
            <g key={`col-${lid}`}>
              <line
                x1={x}
                y1={40}
                x2={x}
                y2={1300}
                stroke="#1E293B"
                strokeDasharray="4 4"
              />
              <text
                x={x}
                y={60}
                textAnchor="middle"
                fill="#475569"
                fontSize="12"
                fontWeight="bold"
                className="select-none"
              >
                L{lid}
              </text>
            </g>
          );
        })}

        {/* 依賴關係連線 (Edges) */}
        {visibleEdges.map((edge) => {
          const src = nodePositions[edge.source];
          const tgt = nodePositions[edge.target];
          if (!src || !tgt) return null;

          const isShockEdge = Boolean(shockMap[edge.source] && shockMap[edge.target]);
          const isRelatedToSelected =
            selectedNode &&
            (edge.source === selectedNode.id || edge.target === selectedNode.id);

          const isDimmed = selectedNode && !isRelatedToSelected && !isShockEdge;

          // 貝茲曲線控制點：跨層採用水平 S 曲線，同層邊 (dx=0) 採側向圓弧避免垂直重疊遮蔽節點
          const dx = tgt.x - src.x;
          const dy = tgt.y - src.y;
          let curvePath: string;
          if (Math.abs(dx) < 1) {
            const arcOffset = Math.min(Math.max(Math.abs(dy) * 0.35, 55), 145) * (dy >= 0 ? 1 : -1);
            curvePath = `M ${src.x} ${src.y} C ${src.x + arcOffset} ${src.y + dy * 0.25}, ${tgt.x + arcOffset} ${tgt.y - dy * 0.25}, ${tgt.x} ${tgt.y}`;
          } else {
            curvePath = `M ${src.x} ${src.y} C ${src.x + dx * 0.5} ${src.y}, ${src.x + dx * 0.5} ${tgt.y}, ${tgt.x} ${tgt.y}`;
          }

          const strokeWidth = Math.max(edge.dependency_weight * 3.5, 1.2);
          const strokeColor = isShockEdge
            ? '#F43F5E'
            : edge.is_single_source
            ? '#EF4444'
            : isRelatedToSelected
            ? '#38BDF8'
            : '#475569';

          return (
            <g key={edge.id || `${edge.source}-${edge.target}-${edge.relation_type}`}>
              <path
                d={curvePath}
                fill="none"
                stroke={strokeColor}
                strokeWidth={isShockEdge ? strokeWidth + 2 : isRelatedToSelected ? strokeWidth + 1.5 : strokeWidth}
                strokeDasharray={isShockEdge ? '5 3' : edge.is_single_source ? '4 3' : undefined}
                markerEnd={
                  isShockEdge
                    ? 'url(#arrow-single)'
                    : edge.is_single_source
                    ? 'url(#arrow-single)'
                    : isRelatedToSelected
                    ? 'url(#arrow-active)'
                    : 'url(#arrow)'
                }
                opacity={isDimmed ? 0.1 : isShockEdge ? 1 : isRelatedToSelected ? 1 : edge.is_single_source ? 0.45 : 0.28}
                className="transition-all duration-200"
              />
            </g>
          );
        })}

        {/* 節點 (Nodes) */}
        {visibleNodes.map((node) => {
          const pos = nodePositions[node.id];
          if (!pos) return null;

          const isSelected = selectedNode?.id === node.id;
          const isConnected = connectedNodeIds?.has(node.id);
          const shockInfo = shockMap[node.id];
          const isShocked = Boolean(shockInfo);

          // 投資人維度過濾 (單一真相 API 財務畫像)
          const invProfile = resolveNodeFinancialProfile(node);
          const matchesInvestorFilter =
            !isInvestorMode ||
            investorFilter === 'ALL' ||
            (investorFilter === 'HIGH_MARGIN' && (invProfile?.grossMarginPct ?? -Infinity) >= 50) ||
            (investorFilter === 'CUSTOMER_CONCENTRATION' && Boolean(invProfile?.highConcentrationCustomer)) ||
            (investorFilter === 'GEOPOLITICAL_RISK' && Boolean(invProfile?.geopoliticalStatus && invProfile.geopoliticalStatus !== 'CLEAN'));

          // 求職者維度過濾：判斷該企業是否招募選定科系
          const nodeHiringMajors = node.metadata?.hiring_majors as string[] | undefined;
          const matchesCareerMajor =
            !isCareerMode ||
            selectedMajor === 'ALL' ||
            Boolean(nodeHiringMajors?.includes(selectedMajor));

          const isDimmed =
            (selectedNode && !isConnected && !isShocked) ||
            (isInvestorMode && !matchesInvestorFilter) ||
            (isCareerMode && selectedMajor !== 'ALL' && !matchesCareerMajor);

          const color = isShocked
            ? shockInfo.is_trigger
              ? '#EF4444'
              : '#F97316'
            : isInvestorMode
            ? matchesInvestorFilter
              ? '#F59E0B'
              : '#334155'
            : isCareerMode && selectedMajor !== 'ALL'
            ? matchesCareerMajor
              ? '#10B981'
              : '#334155'
            : LAYER_COLORS[node.layer_id] || '#94A3B8';

          return (
            <g
              key={node.id}
              transform={`translate(${pos.x}, ${pos.y})`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectNode(isSelected ? null : node);
              }}
              className="cursor-pointer"
              opacity={isDimmed ? 0.25 : 1}
            >
              {/* 原生雙語浮動提示 */}
              {(() => {
                const names = formatNodeNames(node);
                return (
                  <title>{`${names.zhName} (${names.enShort})\n${node.name_en}\nL${node.layer_id} · 市佔 ${node.global_market_share_pct}%\n${
                    isCareerMode && nodeHiringMajors ? `招募專長: ${nodeHiringMajors.join(', ')}` : ''
                  }`}</title>
                );
              })()}

              {/* 外圈衝擊/選中光暈 */}
              {isShocked && (
                <circle
                  r={shockInfo.is_trigger ? "36" : "30"}
                  fill="none"
                  stroke={shockInfo.is_trigger ? "#EF4444" : "#F97316"}
                  strokeWidth="2.5"
                  strokeDasharray="4 2"
                  className="animate-spin"
                  style={{ animationDuration: shockInfo.is_trigger ? '4s' : '10s' }}
                />
              )}

              {isSelected && !isShocked && (
                <circle
                  r="32"
                  fill="none"
                  stroke={color}
                  strokeWidth="2"
                  strokeDasharray="4 2"
                  className="animate-spin"
                  style={{ animationDuration: '8s' }}
                />
              )}

              {/* 求職者模式匹配專長節點光環 */}
              {isCareerMode && selectedMajor !== 'ALL' && matchesCareerMajor && !isSelected && !isShocked && (
                <circle
                  r="28"
                  fill="none"
                  stroke="#10B981"
                  strokeWidth="1.5"
                  strokeDasharray="3 2"
                  opacity={0.8}
                />
              )}

              {/* 節點主圓圈 */}
              <circle
                r={isSelected || isShocked ? "24" : "20"}
                fill={isShocked ? (shockInfo.is_trigger ? "#450A0A" : "#2A1208") : "#0F172A"}
                stroke={color}
                strokeWidth={isSelected || isShocked ? "3" : "2"}
                className="transition-all hover:scale-110"
              />

              {/* 衝擊受損百分比小標籤 (上方) */}
              {isShocked && (
                <g transform="translate(0, -30)">
                  <rect
                    x="-24"
                    y="-9"
                    width="48"
                    height="16"
                    rx="4"
                    fill={shockInfo.is_trigger ? "#991B1B" : "#C2410C"}
                  />
                  <text
                    textAnchor="middle"
                    y="3"
                    fill="#FFFFFF"
                    fontSize="9"
                    fontWeight="bold"
                    fontFamily="monospace"
                  >
                    -{shockInfo.severity_pct}%
                  </text>
                </g>
              )}

              {/* 替代彈性小圓標 (0~1) */}
              {!isShocked && (
                <circle
                  cx="14"
                  cy="-14"
                  r="6"
                  fill={node.elasticity_score < 0.2 ? '#EF4444' : '#10B981'}
                />
              )}

              {/* 節點文字標籤：中文 + 英文 + 指標三行呈現 */}
              {(() => {
                const names = formatNodeNames(node);
                
                // 動態求職標籤計算
                let careerTag = '';
                if (isCareerMode) {
                  if (selectedMajor === 'ALL') {
                    const cnt = nodeHiringMajors?.length || 0;
                    careerTag = cnt > 0 ? `招募 ${cnt} 領域` : '專業招募中';
                  } else if (matchesCareerMajor) {
                    careerTag = getMajorRoleLabel(selectedMajor, node.layer_id);
                  } else {
                    careerTag = '無本科職缺';
                  }
                }

                return (
                  <>
                    {/* Line 1: 中文名稱 */}
                    <text
                      y="32"
                      textAnchor="middle"
                      fill={isSelected || isShocked ? '#F8FAFC' : '#CBD5E1'}
                      fontSize="11"
                      fontWeight={isSelected || isShocked ? 'bold' : '600'}
                      className="select-none pointer-events-none"
                    >
                      {names.zhName}
                    </text>

                    {/* Line 2: 英文簡稱/品牌名 */}
                    <text
                      y="44"
                      textAnchor="middle"
                      fill={isSelected || isShocked ? '#93C5FD' : '#7DD3FC'}
                      fontSize="10"
                      fontWeight="500"
                      className="select-none pointer-events-none font-mono"
                    >
                      {names.enShort}
                    </text>

                    {/* Line 3: 狀態/職務/指標標籤 */}
                    <text
                      y="56"
                      textAnchor="middle"
                      fill={
                        isCareerMode
                          ? matchesCareerMajor
                            ? '#34D399'
                            : '#64748B'
                          : isInvestorMode
                          ? matchesInvestorFilter
                            ? '#FBBF24'
                            : '#64748B'
                          : '#64748B'
                      }
                      fontSize="9"
                      fontWeight={isCareerMode || isInvestorMode ? 'bold' : 'normal'}
                      className="select-none pointer-events-none font-mono"
                    >
                      {isCareerMode
                        ? careerTag
                        : isInvestorMode
                        ? invProfile && invProfile.grossMarginPct !== undefined
                          ? `毛利 ${invProfile.grossMarginPct.toFixed(1)}%`
                          : `市佔 ${node.global_market_share_pct}%`
                        : `市佔 ${node.global_market_share_pct}%`}
                    </text>
                  </>
                );
              })()}
            </g>
          );
        })}
      </svg>
    </div>
  );
};
