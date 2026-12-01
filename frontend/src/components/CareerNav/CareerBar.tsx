import React from 'react';
import { MajorCategory, MAJOR_CATEGORIES } from '../../data/careerData';
import { Briefcase, Check, Sparkles, GraduationCap } from 'lucide-react';

interface CareerBarProps {
  selectedMajor: MajorCategory | 'ALL';
  onSelectMajor: (major: MajorCategory | 'ALL') => void;
  onClose: () => void;
  matchingCount?: number;
}

export const CareerBar: React.FC<CareerBarProps> = ({
  selectedMajor,
  onSelectMajor,
  onClose,
  matchingCount,
}) => {
  const currentMajorInfo = selectedMajor !== 'ALL' ? MAJOR_CATEGORIES[selectedMajor] : null;

  return (
    <div className="absolute top-16 left-1/2 -translate-x-1/2 z-30 w-11/12 max-w-5xl bg-slate-900/95 border border-emerald-600/60 rounded-xl shadow-2xl backdrop-blur-md p-3 select-none">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        {/* 左側標題 */}
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-emerald-950/80 border border-emerald-800 text-emerald-400">
            <Briefcase className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
              半導體與科技業求職天梯 · 科系專長對照
              <span className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-950 text-emerald-300 font-mono border border-emerald-800">
                Career Navigator
              </span>
            </h3>
            <p className="text-[11px] text-slate-400">
              涵蓋理工、經濟、商管供應鏈、人文外語與法律智財，點選即可高亮核心戰場與代表職缺
            </p>
          </div>
        </div>

        {/* 科系按鈕組 */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={() => onSelectMajor('ALL')}
            className={`px-2.5 py-1 text-xs rounded-lg font-medium transition-all ${
              selectedMajor === 'ALL'
                ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-900 ring-1 ring-emerald-400/50'
                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            全部科系
          </button>

          {(Object.keys(MAJOR_CATEGORIES) as MajorCategory[]).map((key) => {
            const m = MAJOR_CATEGORIES[key];
            const isSelected = selectedMajor === key;
            const isBizHumanity = m.group === 'HUMANITIES_BIZ';

            return (
              <button
                key={key}
                onClick={() => onSelectMajor(key)}
                className={`flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg font-medium transition-all border ${
                  isSelected
                    ? 'bg-emerald-600 text-white border-emerald-500 shadow-sm shadow-emerald-900 ring-1 ring-emerald-400/50'
                    : isBizHumanity
                    ? 'bg-slate-800/90 border-emerald-900/60 text-emerald-300 hover:bg-slate-700'
                    : 'bg-slate-800/80 border-slate-700 text-slate-300 hover:bg-slate-700'
                }`}
                title={m.name_zh}
              >
                {isSelected && <Check className="w-3 h-3 text-white" />}
                {m.shortName}
              </button>
            );
          })}

          <button
            onClick={onClose}
            className="text-xs text-slate-400 hover:text-slate-200 px-2 py-1 ml-2 rounded hover:bg-slate-800"
          >
            關閉
          </button>
        </div>
      </div>

      {/* 當前科系說明引導條 */}
      {currentMajorInfo && (
        <div className="mt-2.5 pt-2 border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-300 flex-wrap gap-2">
          <div className="flex items-center gap-1.5 text-emerald-300 font-medium">
            <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>【{currentMajorInfo.name_zh}】</span>
            {matchingCount !== undefined && (
              <span className="text-emerald-300 font-bold bg-emerald-950/80 px-2 py-0.5 rounded border border-emerald-700/60 font-mono">
                全圖譜共 {matchingCount} 家企業開立職缺
              </span>
            )}
            <span className="text-slate-400 font-normal">
              —— {currentMajorInfo.description}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0 text-slate-400">
            <span>核心層級:</span>
            <span className="text-slate-200 font-mono bg-slate-800 px-1.5 py-0.5 rounded border border-slate-700">
              {currentMajorInfo.primaryLayers.map((l) => `L${l}`).join(', ')}
            </span>
          </div>
        </div>
      )}

      {selectedMajor === 'ALL' && (
        <div className="mt-2.5 pt-2 border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-300">
          <div className="flex items-center gap-1.5 text-slate-400">
            <GraduationCap className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>
              已涵蓋 8 大科系（包含經濟、企管、運籌供應鏈、外語傳播、法律智財與四大工程學系），點選上方科系按鈕即可在高維度供應鏈圖譜上高亮招募專屬企業！
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
