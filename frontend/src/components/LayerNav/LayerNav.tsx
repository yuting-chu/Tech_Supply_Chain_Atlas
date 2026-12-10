import React, { useState, useMemo } from 'react';
import { Layer, Subsector } from '../../types/atlas';
import { getHHIBadgeStyle } from '../../utils/formatters';
import {
  Layers,
  ShieldAlert,
  Check,
  ChevronDown,
  ChevronRight,
  AlertTriangle,
  Filter,
  X,
  ChevronsUpDown,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';

export { getHHIBadgeStyle };

interface LayerNavProps {
  layers: Layer[];
  selectedLayers: number[];
  selectedSubsectorId: number | null;
  onToggleLayer: (layerId: number) => void;
  onSelectAll: () => void;
  onSelectSubsector: (subsector: Subsector | null) => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
}

const LAYER_COLORS: Record<string, string> = {
  L1: '#3B82F6',
  L2: '#06B6D4',
  L3: '#10B981',
  L4: '#F59E0B',
  L5: '#EF4444',
  L6: '#8B5CF6',
  L7: '#EC4899',
  L8: '#6366F1',
};

export const LayerNav: React.FC<LayerNavProps> = ({
  layers,
  selectedLayers,
  selectedSubsectorId,
  onToggleLayer,
  onSelectAll,
  onSelectSubsector,
  isCollapsed: controlledCollapsed,
  onToggleCollapse,
}) => {
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const [expandedLayers, setExpandedLayers] = useState<number[]>([2, 5]);

  const isCollapsed = controlledCollapsed ?? internalCollapsed;
  const handleToggleCollapse = () => {
    if (onToggleCollapse) {
      onToggleCollapse();
    } else {
      setInternalCollapsed((prev) => !prev);
    }
  };

  const totalSubsectors = useMemo(
    () => layers.reduce((acc, l) => acc + (l.subsectors?.length || 0), 0),
    [layers]
  );

  const activeSubsector = useMemo(() => {
    if (selectedSubsectorId == null) return null;
    for (const l of layers) {
      const found = l.subsectors?.find((s) => s.subsector_id === selectedSubsectorId);
      if (found) return { subsector: found, layer: l };
    }
    return null;
  }, [layers, selectedSubsectorId]);

  const allExpanded = layers.length > 0 && expandedLayers.length === layers.length;

  const toggleExpandLayer = (layerId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedLayers((prev) =>
      prev.includes(layerId) ? prev.filter((id) => id !== layerId) : [...prev, layerId]
    );
  };

  const toggleExpandAll = () => {
    if (allExpanded) {
      setExpandedLayers([]);
    } else {
      setExpandedLayers(layers.map((l) => l.layer_id));
    }
  };

  // 收合態：極簡垂直快速導覽條，釋放約 272px~320px 畫布寬度
  if (isCollapsed) {
    return (
      <aside
        data-testid="layer-nav"
        data-collapsed="true"
        className="w-12 bg-slate-900 border-r border-slate-800 flex flex-col items-center py-2.5 gap-2 h-full select-none shrink-0 z-20 transition-all"
      >
        <button
          type="button"
          data-testid="layer-nav-toggle"
          onClick={handleToggleCollapse}
          title="展開 8 大層級與 MECE 次產業側邊欄"
          aria-label="展開層級側邊欄"
          className="p-2 rounded-lg bg-slate-800 hover:bg-indigo-600 text-slate-300 hover:text-white border border-slate-700 transition-colors"
        >
          <PanelLeftOpen className="w-4 h-4" />
        </button>

        <div className="w-6 h-px bg-slate-800 my-0.5" />

        <div className="flex-1 flex flex-col items-center gap-1.5 overflow-y-auto py-1">
          {layers.map((layer) => {
            const isSelected = selectedLayers.includes(layer.layer_id);
            const color = LAYER_COLORS[layer.code] || '#94A3B8';
            return (
              <button
                key={layer.layer_id}
                type="button"
                onClick={() => onToggleLayer(layer.layer_id)}
                title={`${layer.code} ${layer.name_zh} (${layer.node_count ?? 0}家) — 點擊切換顯示`}
                className={`w-8 h-8 rounded-lg font-mono text-[10px] font-bold border flex flex-col items-center justify-center transition-all ${
                  isSelected
                    ? 'bg-slate-800 text-slate-100 shadow-sm'
                    : 'bg-slate-950/60 text-slate-500 border-slate-800 opacity-50 hover:opacity-85'
                }`}
                style={{
                  borderColor: isSelected ? `${color}99` : undefined,
                }}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full mb-0.5"
                  style={{ backgroundColor: color }}
                />
                <span>{layer.code}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onSelectAll}
          title={selectedLayers.length === layers.length ? '清空所有層級' : '全選 8 大層級'}
          className="text-[9px] font-mono px-1.5 py-1 rounded bg-indigo-950/70 text-indigo-300 border border-indigo-800/70 hover:bg-indigo-900/70"
        >
          {selectedLayers.length === layers.length ? '清' : '全'}
        </button>
      </aside>
    );
  }

  return (
    <aside
      data-testid="layer-nav"
      data-collapsed="false"
      className="w-80 bg-slate-900 border-r border-slate-800 flex flex-col h-full select-none shrink-0 z-20 transition-all"
    >
      {/* 標題與全部切換 + 收合按鈕 */}
      <div className="p-3.5 border-b border-slate-800 space-y-2">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-2 min-w-0">
            <Layers className="w-4 h-4 text-indigo-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="font-semibold text-slate-100 text-xs tracking-wide truncate">
                8 大正交層級 · {totalSubsectors} 次產業
              </h2>
              <p className="text-[10px] text-slate-400">HHI 市場集中度與卡脖子瓶頸</p>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={toggleExpandAll}
              title={allExpanded ? '收合所有次產業' : '展開所有次產業'}
              className="text-[10px] text-slate-300 hover:text-white px-1.5 py-1 rounded bg-slate-800 border border-slate-700 flex items-center gap-0.5"
            >
              <ChevronsUpDown className="w-3 h-3" />
              {allExpanded ? '收合' : '展開'}
            </button>
            <button
              type="button"
              onClick={onSelectAll}
              className="text-[10px] text-indigo-300 hover:text-indigo-200 font-medium px-2 py-1 rounded bg-indigo-950/60 border border-indigo-800/60"
            >
              {selectedLayers.length === layers.length ? '清空' : '全選'}
            </button>
            <button
              type="button"
              data-testid="layer-nav-toggle"
              onClick={handleToggleCollapse}
              title="收合側邊欄以釋放更多畫布空間"
              aria-label="收合層級側邊欄"
              className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-100 border border-slate-700 transition-colors"
            >
              <PanelLeftClose className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* 當前選中次產業 HHI 與卡脖子摘要卡片 */}
        {activeSubsector && (
          <div className="p-2.5 rounded-lg bg-cyan-950/50 border border-cyan-600/70 space-y-1.5 shadow-md">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1 text-[10px] text-cyan-300 font-semibold">
                  <Filter className="w-3 h-3 shrink-0" />
                  <span>次產業聚焦 ({activeSubsector.layer.code})</span>
                </div>
                <div className="text-xs font-bold text-slate-100 leading-snug mt-0.5">
                  {activeSubsector.subsector.name_zh}
                </div>
                <div className="text-[10px] text-slate-400 font-mono truncate">
                  {activeSubsector.subsector.name_en}
                </div>
              </div>
              <button
                type="button"
                onClick={() => onSelectSubsector(null)}
                className="p-1 rounded hover:bg-cyan-900/60 text-cyan-300"
                title="清除次產業篩選"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex items-center justify-between text-[10px] font-mono">
              <span
                className={`px-1.5 py-0.5 rounded border font-bold ${
                  getHHIBadgeStyle(activeSubsector.subsector.hhi_index).badgeClass
                }`}
              >
                HHI {Math.round(activeSubsector.subsector.hhi_index).toLocaleString()} ·{' '}
                {getHHIBadgeStyle(activeSubsector.subsector.hhi_index).shortLabel}
              </span>
              <span className="text-emerald-300">
                均營益率 {activeSubsector.subsector.avg_margin_pct.toFixed(1)}%
              </span>
            </div>
            {activeSubsector.subsector.chokepoints && activeSubsector.subsector.chokepoints.length > 0 && (
              <div className="pt-1 border-t border-cyan-900/70 space-y-1">
                {activeSubsector.subsector.chokepoints.map((cp, idx) => (
                  <div
                    key={idx}
                    className="text-[10px] text-slate-200 flex items-start gap-1 leading-relaxed"
                  >
                    <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0 mt-0.5" />
                    <span>{cp}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 層級與巢狀次產業手風琴列表 */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
        {layers.map((layer) => {
          const isSelected = selectedLayers.includes(layer.layer_id);
          const isExpanded = expandedLayers.includes(layer.layer_id);
          const color = LAYER_COLORS[layer.code] || '#94A3B8';
          const subsectors = layer.subsectors || [];

          return (
            <div
              key={layer.layer_id}
              className={`rounded-lg border transition-all ${
                isSelected
                  ? 'bg-slate-800/75 border-slate-700 shadow-sm'
                  : 'bg-slate-950/40 border-slate-800/60 opacity-60 hover:opacity-85'
              }`}
            >
              {/* 層級主卡片標頭 */}
              <div
                onClick={() => onToggleLayer(layer.layer_id)}
                className="p-2.5 cursor-pointer"
              >
                <div className="flex items-start justify-between gap-1.5 mb-1">
                  <div className="flex items-start gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full mt-1 shrink-0"
                      style={{ backgroundColor: color }}
                    />
                    <span
                      className="text-[11px] font-bold px-1.5 py-0.5 rounded shrink-0"
                      style={{
                        backgroundColor: `${color}22`,
                        color: color,
                      }}
                    >
                      {layer.code}
                    </span>
                    <div className="flex flex-col min-w-0">
                      <span className="text-xs font-semibold text-slate-100 leading-tight">
                        {layer.name_zh}
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono truncate">
                        {layer.name_en}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {layer.node_count !== undefined && (
                      <span className="text-[10px] font-mono text-slate-400 bg-slate-900/80 px-1.5 py-0.5 rounded border border-slate-700/70">
                        {layer.node_count}家
                      </span>
                    )}
                    {isSelected && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                  </div>
                </div>

                <div className="text-[10px] text-slate-400 line-clamp-2 leading-relaxed mb-1.5">
                  {layer.description}
                </div>

                {/* 卡脖子風險指標與展開次產業按鈕 */}
                <div className="flex items-center justify-between pt-1.5 border-t border-slate-700/60 text-[10px]">
                  <div className="flex items-center gap-1">
                    <span className="text-slate-500">瓶頸:</span>
                    {Array.from({ length: 5 }).map((_, i) => (
                      <span
                        key={i}
                        className={`w-1.5 h-1.5 rounded-full ${
                          i < layer.bottleneck_risk_level ? 'bg-rose-500' : 'bg-slate-700'
                        }`}
                      />
                    ))}
                    <span className="ml-0.5 text-rose-400 font-mono font-medium">
                      Lv.{layer.bottleneck_risk_level}
                    </span>
                  </div>

                  {subsectors.length > 0 && (
                    <button
                      type="button"
                      onClick={(e) => toggleExpandLayer(layer.layer_id, e)}
                      className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900/90 hover:bg-slate-700 text-sky-300 border border-slate-700/80 transition-colors font-medium"
                    >
                      <span>{subsectors.length} 次產業</span>
                      {isExpanded ? (
                        <ChevronDown className="w-3 h-3" />
                      ) : (
                        <ChevronRight className="w-3 h-3" />
                      )}
                    </button>
                  )}
                </div>
              </div>

              {/* 展開之次產業 HHI 集中度與瓶頸清單 */}
              {isExpanded && subsectors.length > 0 && (
                <div className="px-2 pb-2 pt-1 border-t border-slate-700/50 space-y-1.5 bg-slate-950/50 rounded-b-lg">
                  {subsectors.map((sub) => {
                    const isSubActive = selectedSubsectorId === sub.subsector_id;
                    const hhiStyle = getHHIBadgeStyle(sub.hhi_index);
                    const hhiPct = Math.min(Math.max((sub.hhi_index / 10000) * 100, 4), 100);
                    const cpText = (sub.chokepoints || []).join('；');

                    return (
                      <div
                        key={sub.subsector_id}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectSubsector(isSubActive ? null : sub);
                        }}
                        title={
                          cpText
                            ? `${sub.name_zh} (${sub.name_en})\nHHI: ${Math.round(sub.hhi_index)} (${hhiStyle.label})\n平均營業利益率: ${sub.avg_margin_pct}%\n核心瓶頸: ${cpText}`
                            : `${sub.name_zh} · HHI ${Math.round(sub.hhi_index)}`
                        }
                        className={`p-2 rounded-md border cursor-pointer transition-all space-y-1 ${
                          isSubActive
                            ? 'bg-cyan-950/60 border-cyan-500 ring-1 ring-cyan-400/40'
                            : 'bg-slate-900/80 border-slate-800 hover:border-slate-600 hover:bg-slate-800/80'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-1.5">
                          <div className="min-w-0">
                            <div className="text-[11px] font-semibold text-slate-200 leading-tight">
                              {sub.name_zh}
                            </div>
                            <div className="text-[9px] text-slate-500 font-mono truncate">
                              {sub.name_en}
                            </div>
                          </div>
                          <span className="text-[9px] font-mono text-slate-400 bg-slate-950 px-1 py-0.5 rounded border border-slate-800 shrink-0">
                            {sub.node_count ?? 0}家
                          </span>
                        </div>

                        {/* HHI 集中度徽章 + 進度條 + 營益率 */}
                        <div className="flex items-center justify-between gap-1.5 text-[9px] font-mono">
                          <span
                            className={`px-1.5 py-0.5 rounded border font-bold ${hhiStyle.badgeClass}`}
                          >
                            HHI {Math.round(sub.hhi_index).toLocaleString()}
                          </span>
                          <span className="text-slate-400">
                            均營益 <strong className="text-emerald-400">{sub.avg_margin_pct.toFixed(0)}%</strong>
                          </span>
                        </div>

                        <div className="w-full h-1 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${hhiStyle.barClass}`}
                            style={{ width: `${hhiPct}%` }}
                          />
                        </div>

                        {sub.chokepoints && sub.chokepoints.length > 0 && (
                          <div className="text-[9px] text-slate-400 line-clamp-1 flex items-center gap-1">
                            <AlertTriangle className="w-2.5 h-2.5 text-amber-400 shrink-0" />
                            <span className="truncate">{sub.chokepoints[0]}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 底部計量說明註腳記號 */}
      <div className="p-3 border-t border-slate-800 bg-slate-950/60 text-[10px] text-slate-400 flex items-start gap-2">
        <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
        <span>
          依據美國司法部/FTC 併購指引：HHI ≥ 2,500 為高度集中，HHI ≥ 5,000 為極度壟斷瓶頸。點擊任一次產業可聚焦圖譜節點。
        </span>
      </div>
    </aside>
  );
};
