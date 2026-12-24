import AutoPilot from './AutoPilot';

export default function StrategyHeading() {
  return (
    <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-2 px-1">
      <h3 className="text-[22px] font-medium tracking-[-0.02em] text-zinc-900 xl:dark:text-white">
        戦略をつくる
      </h3>
      <AutoPilot />
    </div>
  );
}
