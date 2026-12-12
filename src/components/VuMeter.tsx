import React from 'react';

interface VuMeterProps {
  label: string;
  level: number; // 0..1
  accent?: 'emerald' | 'amber';
  active: boolean;
}

const SEGMENTS = 20;

export const VuMeter: React.FC<VuMeterProps> = ({
  label,
  level,
  accent = 'emerald',
  active,
}) => {
  const clamped = active ? Math.max(0, Math.min(1, level)) : 0;
  const litCount = Math.round(clamped * SEGMENTS);

  return (
    <div className="flex items-center gap-3">
      <span className="text-[11px] font-medium text-[#8B96A6] w-16 shrink-0 whitespace-nowrap">
        {label}
      </span>

      <div
        className="flex-1 grid gap-[2px] p-1 bg-[#080B0F] border border-[#1B222D] rounded"
        style={{ gridTemplateColumns: `repeat(${SEGMENTS}, minmax(0, 1fr))` }}
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped * 100)}
      >
        {Array.from({ length: SEGMENTS }).map((_, index) => {
          const isLit = index < litCount;
          let colorClass = 'bg-[#151B24]';
          if (isLit) {
            if (index >= 17) {
              colorClass = 'bg-[#EF4444]';
            } else if (index >= 13) {
              colorClass = 'bg-[#F59E0B]';
            } else {
              colorClass =
                accent === 'amber' ? 'bg-[#F59E0B]' : 'bg-[#10B981]';
            }
          }

          return (
            <div
              key={index}
              className={`h-2 rounded-[1px] transition-colors duration-75 ${colorClass}`}
            />
          );
        })}
      </div>
    </div>
  );
};
