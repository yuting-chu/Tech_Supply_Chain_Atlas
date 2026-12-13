import React from 'react';
import { InvestorFilter } from '../../types/atlas';
import {
  TrendingUp,
  AlertTriangle,
  ShieldAlert,
  ShieldBan,
  Landmark,
  DollarSign,
  Check,
  Info,
  ScanSearch,
  Radar,
  CalendarClock,
} from 'lucide-react';

interface InvestorBarProps {
  selectedFilter: InvestorFilter;
  onSelectFilter: (filter: InvestorFilter) => void;
  onClose: () => void;
  matchingCount?: number;
  visibleTotalCount?: number;
  allMatchingCount?: number;
  totalCount?: number;
  onShowAllLayers?: () => void;
  onOpenPortfolioXRay?: () => void;
  onOpenValuationRadar?: () => void;
  latestFetchedDate?: string | null;
}

export const InvestorBar: React.FC<InvestorBarProps> = ({
  selectedFilter,
  onSelectFilter,
  onClose,
  matchingCount,
  visibleTotalCount,
  allMatchingCount,
  totalCount,
  onShowAllLayers,
  onOpenPortfolioXRay,
  onOpenValuationRadar,
  latestFetchedDate,
}) => {
  const isLayerSubset =
    visibleTotalCount !== undefined &&
    totalCount !== undefined &&
    visibleTotalCount < totalCount;

  return (
    <div
      data-testid="investor-bar"
      className="shrink-0 w-full bg-slate-900/95 border-b border-amber-600/50 px-3.5 py-2.5 select-none shadow-md z-10"
    >
      <div className="flex items-center justify-between gap-2.5 flex-wrap">
        {/* 左側標題 */}
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-amber-950/80 border border-amber-800 text-amber-400">
            <TrendingUp className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
              投資人護城河與曝險透視 · 定價權矩陣
              <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-950 text-amber-300 font-mono border border-amber-800">
                Investor Radar
              </span>
            </h3>
            <p className="text-[11px] text-slate-400">
              分離篩選高毛利定價權、客戶集中度、實體清單制裁、出口管制與美國 CHIPS 法案補貼受惠
            </p>
          </div>
        </div>

        {/* 投資維度按鈕組 (嚴格區分制裁、出口管制與補貼受惠) */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            data-testid="investor-chip-ALL"
            onClick={() => onSelectFilter('ALL')}
            className={`px-2.5 py-1 text-xs rounded-lg font-medium transition-all ${
              selectedFilter === 'ALL'
                ? 'bg-amber-600 text-white shadow-sm shadow-amber-900'
                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            全部節點
          </button>

          <button
            type="button"
            data-testid="investor-chip-HIGH_MARGIN"
            onClick={() => onSelectFilter('HIGH_MARGIN')}
            className={`flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg font-medium transition-all border ${
              selectedFilter === 'HIGH_MARGIN'
                ? 'bg-amber-600 text-white border-amber-500 shadow-sm shadow-amber-900'
                : 'bg-slate-800/80 border-slate-700 text-slate-300 hover:bg-slate-700'
            }`}
          >
            {selectedFilter === 'HIGH_MARGIN' && <Check className="w-3 h-3 text-white" />}
            毛利 ≥ 50%
          </button>

          <button
            type="button"
            data-testid="investor-chip-CUSTOMER_CONCENTRATION"
            onClick={() => onSelectFilter('CUSTOMER_CONCENTRATION')}
            className={`flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg font-medium transition-all border ${
              selectedFilter === 'CUSTOMER_CONCENTRATION'
                ? 'bg-orange-600 text-white border-orange-500 shadow-sm shadow-orange-900'
                : 'bg-slate-800/80 border-slate-700 text-slate-300 hover:bg-slate-700'
            }`}
          >
            {selectedFilter === 'CUSTOMER_CONCENTRATION' && <Check className="w-3 h-3 text-white" />}
            單一客戶 ≥ 20%
          </button>

          <button
            type="button"
            data-testid="investor-chip-ENTITY_LIST"
            onClick={() => onSelectFilter('ENTITY_LIST')}
            className={`flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg font-medium transition-all border ${
              selectedFilter === 'ENTITY_LIST'
                ? 'bg-rose-600 text-white border-rose-500 shadow-sm shadow-rose-900'
                : 'bg-slate-800/80 border-rose-900/70 text-rose-300 hover:bg-slate-700'
            }`}
          >
            {selectedFilter === 'ENTITY_LIST' ? (
              <Check className="w-3 h-3 text-white" />
            ) : (
              <ShieldBan className="w-3 h-3 text-rose-400" />
            )}
            實體清單 Entity List
          </button>

          <button
            type="button"
            data-testid="investor-chip-EXPORT_CONTROLLED"
            onClick={() => onSelectFilter('EXPORT_CONTROLLED')}
            className={`flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg font-medium transition-all border ${
              selectedFilter === 'EXPORT_CONTROLLED'
                ? 'bg-purple-600 text-white border-purple-500 shadow-sm shadow-purple-900'
                : 'bg-slate-800/80 border-purple-900/70 text-purple-300 hover:bg-slate-700'
            }`}
          >
            {selectedFilter === 'EXPORT_CONTROLLED' ? (
              <Check className="w-3 h-3 text-white" />
            ) : (
              <ShieldAlert className="w-3 h-3 text-purple-400" />
            )}
            出口管制 Export Controlled
          </button>

          <button
            type="button"
            data-testid="investor-chip-CHIPS_ACT_BENEFICIARY"
            onClick={() => onSelectFilter('CHIPS_ACT_BENEFICIARY')}
            className={`flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg font-medium transition-all border ${
              selectedFilter === 'CHIPS_ACT_BENEFICIARY'
                ? 'bg-sky-600 text-white border-sky-500 shadow-sm shadow-sky-900'
                : 'bg-slate-800/80 border-sky-900/70 text-sky-300 hover:bg-slate-700'
            }`}
          >
            {selectedFilter === 'CHIPS_ACT_BENEFICIARY' ? (
              <Check className="w-3 h-3 text-white" />
            ) : (
              <Landmark className="w-3 h-3 text-sky-400" />
            )}
            CHIPS 法案受惠
          </button>

          {onOpenValuationRadar && (
            <button
              type="button"
              data-testid="investor-open-valuation-radar-btn"
              onClick={onOpenValuationRadar}
              className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg font-semibold transition-all bg-emerald-950/80 hover:bg-emerald-900/90 text-emerald-200 border border-emerald-700/80"
              title="開啟估值與景氣雷達 (Valuation & Cycle Radar)"
            >
              <Radar className="w-3.5 h-3.5 text-emerald-400" />
              估值雷達
            </button>
          )}

          {onOpenPortfolioXRay && (
            <button
              type="button"
              data-testid="investor-open-portfolio-xray-btn"
              onClick={onOpenPortfolioXRay}
              className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg font-semibold transition-all bg-cyan-950/80 hover:bg-cyan-900/90 text-cyan-200 border border-cyan-700/80"
              title="開啟投資組合間接曝險 X 光掃描"
            >
              <ScanSearch className="w-3.5 h-3.5 text-cyan-400" />
              投組 X 光
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="text-xs text-slate-400 hover:text-slate-200 px-2 py-1 ml-1 rounded hover:bg-slate-800"
          >
            關閉
          </button>
        </div>
      </div>

      {/* 計量經濟學投資人引導說明 */}
      <div className="mt-2 pt-2 border-t border-slate-800 flex items-center justify-between gap-2 text-[11px] text-slate-300 flex-wrap">
        {selectedFilter === 'HIGH_MARGIN' && (
          <div className="flex items-center gap-1.5 text-amber-300 font-medium">
            <DollarSign className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>【定價權利潤池】有效毛利率 ≥ 50% 之核心企業（NVIDIA、ASML、ARM、台積電、Hoya、Ajinomoto 等），具備高訂價權與護城河。</span>
          </div>
        )}
        {selectedFilter === 'CUSTOMER_CONCENTRATION' && (
          <div className="flex items-center gap-1.5 text-orange-300 font-medium">
            <AlertTriangle className="w-3.5 h-3.5 text-orange-400 shrink-0" />
            <span>【長鞭效應脆弱點】單一客戶營收集中度 ≥ 20% 之企業，上游大客戶微調 CapEx 時營收面臨非線性波動風險。</span>
          </div>
        )}
        {selectedFilter === 'ENTITY_LIST' && (
          <div className="flex items-center gap-1.5 text-rose-300 font-medium">
            <ShieldBan className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span>【實體清單制裁 (BIS Entity List)】遭美國商務部列入實體清單之企業（如 SMIC、北方華創、華為/海思、長江存儲），面臨先進設備與技術斷供限制。</span>
          </div>
        )}
        {selectedFilter === 'EXPORT_CONTROLLED' && (
          <div className="flex items-center gap-1.5 text-purple-300 font-medium">
            <ShieldAlert className="w-3.5 h-3.5 text-purple-400 shrink-0" />
            <span>【先進技術出口管制 (Export Controlled)】受美荷日對中先進設備、AI 算力晶片或 EDA 出口管制規範之關鍵供應商（如 ASML、NVIDIA、AMAT、TEL、KLA）。</span>
          </div>
        )}
        {selectedFilter === 'CHIPS_ACT_BENEFICIARY' && (
          <div className="flex items-center gap-1.5 text-sky-300 font-medium">
            <Landmark className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span>【美國 CHIPS Act 補貼受惠】獲美國晶片法案直接補助於美國擴建晶圓/封裝/矽晶圓產能之企業（與制裁清單嚴格分離，屬政策資本開支受惠方）。</span>
          </div>
        )}
        {selectedFilter === 'ALL' && (
          <div className="flex items-center gap-1.5 text-slate-400">
            <Info className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            <span>
              全 {totalCount ?? '—'} 家企業單一真相財報庫已連線（4Q GAAP TTM + 3Y-4Y 年度面板 + 部門利潤率隔離）。點選任一條件高亮對應企業。
            </span>
          </div>
        )}

        <div className="flex items-center gap-1.5 shrink-0">
          {latestFetchedDate && (
            <span
              data-testid="investor-freshness-date"
              className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800/90 text-emerald-300 border border-emerald-800/70"
              title="最新即時財報與市場估值基準日期 (UTC)"
            >
              <CalendarClock className="w-3 h-3 text-emerald-400" />
              估值基準日: {latestFetchedDate}
            </span>
          )}
          {matchingCount !== undefined && visibleTotalCount !== undefined && (
            <>
              <span
                data-testid="investor-match-count"
                className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-950/70 text-amber-300 border border-amber-800/70"
              >
                可見符合 {matchingCount} / {visibleTotalCount} 家
                {isLayerSubset && allMatchingCount !== undefined
                  ? ` (全網 ${allMatchingCount}/${totalCount})`
                  : ''}
              </span>
              {isLayerSubset && onShowAllLayers && (
                <button
                  type="button"
                  onClick={onShowAllLayers}
                  className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700"
                >
                  顯示全 8 層
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
