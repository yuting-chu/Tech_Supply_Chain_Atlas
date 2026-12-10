import React, { useState, useEffect, useMemo, useRef } from 'react';
import { BEGINNER_STEPS, BeginnerStep } from '../../data/beginnerSteps';
import { AtlasNode } from '../../types/atlas';
import { formatNodeNames } from '../../utils/formatters';
import {
  ChevronLeft,
  ChevronRight,
  Play,
  Pause,
  X,
  Lightbulb,
  Compass,
  ArrowRight,
  Building2,
} from 'lucide-react';

interface BeginnerTourProps {
  currentStepIndex: number;
  onStepChange: (newStepIndex: number) => void;
  onClose: () => void;
  allNodes: AtlasNode[];
  onSelectNode: (node: AtlasNode) => void;
}

export const BeginnerTour: React.FC<BeginnerTourProps> = ({
  currentStepIndex,
  onStepChange,
  onClose,
  allNodes,
  onSelectNode,
}) => {
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const step: BeginnerStep = BEGINNER_STEPS[currentStepIndex];
  const isLastStep = currentStepIndex >= BEGINNER_STEPS.length - 1;

  const nodeMap = useMemo(
    () => new Map(allNodes.map((n) => [n.id, n])),
    [allNodes]
  );

  const onStepChangeRef = useRef(onStepChange);
  onStepChangeRef.current = onStepChange;

  // 自動播放計時器：每 8 秒前進一步，抵達最後一站後自然停止 (不因父層重繪重置倒數)
  useEffect(() => {
    if (!isPlaying) return;
    if (currentStepIndex >= BEGINNER_STEPS.length - 1) {
      setIsPlaying(false);
      return;
    }
    const timer = setTimeout(() => {
      const nextIdx = currentStepIndex + 1;
      onStepChangeRef.current(nextIdx);
      if (nextIdx >= BEGINNER_STEPS.length - 1) {
        setIsPlaying(false);
      }
    }, 8000);
    return () => clearTimeout(timer);
  }, [isPlaying, currentStepIndex]);

  const handleTogglePlay = () => {
    if (!isPlaying && isLastStep) {
      onStepChange(0);
      setIsPlaying(true);
    } else {
      setIsPlaying((prev) => !prev);
    }
  };

  const handlePrev = () => {
    setIsPlaying(false);
    onStepChange(Math.max(0, currentStepIndex - 1));
  };

  const handleNext = () => {
    setIsPlaying(false);
    onStepChange(Math.min(BEGINNER_STEPS.length - 1, currentStepIndex + 1));
  };

  return (
    <div
      data-testid="beginner-tour"
      className="shrink-0 w-full bg-slate-900/95 border-t border-indigo-700/60 shadow-2xl overflow-hidden z-10 flex flex-col max-h-[250px]"
    >
      {/* 頂部步進進度條 */}
      <div className="flex h-1.5 bg-slate-800 shrink-0">
        {BEGINNER_STEPS.map((s, idx) => (
          <div
            key={s.step}
            onClick={() => {
              setIsPlaying(false);
              onStepChange(idx);
            }}
            className={`flex-1 cursor-pointer transition-all ${
              idx === currentStepIndex
                ? 'bg-indigo-500 shadow-sm shadow-indigo-400'
                : idx < currentStepIndex
                ? 'bg-emerald-500/70'
                : 'bg-transparent hover:bg-slate-700'
            }`}
          />
        ))}
      </div>

      {/* 標題列與控制 (固定不捲動) */}
      <div className="px-3.5 pt-2.5 pb-2 border-b border-slate-800/80 flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-950 border border-indigo-800 text-indigo-300 text-[11px] font-bold font-mono shrink-0">
            <Compass className="w-3 h-3" />
            第 {step.step} / {BEGINNER_STEPS.length} 站 · L{step.layerId}
          </div>
          <h2 className="text-sm font-bold text-slate-100 truncate">{step.title}</h2>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleTogglePlay}
            className="flex items-center gap-1 px-2 py-1 text-[11px] rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-medium transition-all"
          >
            {isPlaying ? <Pause className="w-3 h-3 text-amber-400" /> : <Play className="w-3 h-3 text-emerald-400" />}
            {isPlaying ? '暫停' : isLastStep ? '重播導覽' : '自動播放'}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉初學者導覽"
            className="p-1 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 核心內容區 (僅中段在窄螢幕捲動) */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-2.5">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* 左欄：生活化通俗比喻 */}
          <div className="md:col-span-1 bg-gradient-to-br from-indigo-950/40 to-purple-950/20 border border-indigo-800/40 p-2.5 rounded-xl">
            <div className="flex items-center gap-1.5 text-amber-300 text-[11px] font-bold mb-1">
              <Lightbulb className="w-3.5 h-3.5 text-amber-400 animate-pulse" />
              生活化通俗比喻
            </div>
            <p className="text-[11px] text-slate-300 leading-relaxed font-normal">
              {step.analogy}
            </p>
          </div>

          {/* 中欄：產業製程解讀與為何關鍵 */}
          <div className="md:col-span-2 space-y-1.5">
            <p className="text-[11px] text-slate-300 leading-relaxed">
              {step.description}
            </p>
            <div className="text-[10px] text-slate-400 bg-slate-950/60 p-2 rounded-lg border border-slate-800/80">
              <strong className="text-emerald-400">💡 為什麼這個環節卡脖子：</strong>{' '}
              {step.whyItMatters}
            </div>
          </div>
        </div>
      </div>

      {/* 底部：代表性企業按鈕與導航前後鍵 (固定常駐可見) */}
      <div className="px-3.5 py-2 border-t border-slate-800/80 bg-slate-950/50 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
        {/* 聚光燈企業捷徑 */}
        <div className="flex items-center gap-1 flex-wrap min-w-0">
          <span className="text-slate-400 text-[10px] font-medium mr-0.5 flex items-center gap-1 shrink-0">
            <Building2 className="w-3 h-3 text-indigo-400" />
            代表企業:
          </span>
          {step.featuredNodeIds.map((nid) => {
            const node = nodeMap.get(nid);
            if (!node) return null;
            const names = formatNodeNames(node);
            return (
              <button
                key={nid}
                type="button"
                onClick={() => onSelectNode(node)}
                className="px-2 py-0.5 bg-slate-800/90 hover:bg-indigo-900/60 hover:border-indigo-700 border border-slate-700 rounded text-slate-200 text-[11px] font-medium transition-all flex items-center gap-1"
              >
                <span>{names.zhName}</span>
                {names.enShort && (
                  <span className="text-[10px] text-sky-400 font-mono">({names.enShort})</span>
                )}
                <ArrowRight className="w-2.5 h-2.5 text-slate-400" />
              </button>
            );
          })}
        </div>

        {/* 前進後退按鈕 */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handlePrev}
            disabled={currentStepIndex === 0}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:hover:bg-slate-800 text-slate-200 text-[11px] font-medium"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            上一站
          </button>
          <button
            type="button"
            onClick={handleNext}
            disabled={isLastStep}
            className="flex items-center gap-1 px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:hover:bg-indigo-600 text-white text-[11px] font-semibold shadow-md shadow-indigo-900/30"
          >
            下一站
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
