'use client';

import { useEffect } from 'react';
import PyramidNavigator from '@/components/home/PyramidNavigator';
import ExecutionPanel from '@/components/home/ExecutionPanel';
import { ExportPdfButton } from '@/components/export/ExportPdfButton';
import { useUserStore } from '@/store/userStore';
import { motion } from 'framer-motion';

export default function Home() {
  const { user } = useUserStore();

  useEffect(() => {
    if (user?.id && user?.role) {
      // 必要なら自動遷移
      // router.push('/strategy');
    }
  }, [user?.id, user?.role]);

  const steps = [
    { step: 1, title: 'STAGE1｜会社の現状はどうか', subtitle: '企業価値分析', description: '現状の業績・資本効率・成長課題を整理し、どこを変えるべきかを明らかにします。', path: '/stage1' },
    { step: 2, title: 'STAGE2｜会社は何を目指すのか', subtitle: '全社戦略', description: '中計全体の方向性、重点テーマ、目指す成果を定めます。', path: '/stage2' },
    { step: 3, title: 'STAGE3｜各部門の役割は何か', subtitle: '事業・部門別戦略', description: '全社戦略を、各事業・部門が担う役割と重点テーマに展開します。', path: '/cascade' },
    { step: 4, title: 'STAGE4｜現場は何をするのか', subtitle: '実行計画策定', description: '戦略とKPIを、現場が実行できる具体的な行動計画に落とし込みます。', path: '/okr' },
    { step: 5, title: 'STAGE5｜どうやって前に進めるか', subtitle: '実行支援', description: '進捗・課題・変化を確認しながら、計画の実行を前に進めます。', path: '/execution' },
    { step: 6, title: 'STAGE6｜成果を確かめる', subtitle: '業績シミュレーション', description: '実行の結果が、売上・利益・企業価値にどうつながるかを確認します。', path: '/stage6' },
  ];

  return (
    <main className="min-h-screen bg-zinc-50 text-zinc-900">
      {/* ===== Hero ===== */}
      <section className="border-b border-zinc-200 bg-zinc-50 xl:dark:border-neutral-900 xl:dark:bg-neutral-950">
        <div className="container mx-auto px-6 py-8 sm:py-10">
          <div className="mx-auto max-w-3xl text-left [container-type:inline-size]">
            <motion.h1
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6 }}
              className="text-[clamp(1.25rem,5.4cqi,2.5rem)] font-bold leading-[1.38] tracking-[-0.03em] text-zinc-900 xl:dark:text-white"
            >
              <span className="inline-block">戦略を縦につなぎ、</span><span className="inline-block">組織を横につなぐ。</span>
              <span className="block">部分最適から全体最適へ。</span>
            </motion.h1>

            <motion.p
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.08 }}
              className="mt-5 text-[clamp(0.9375rem,3.25cqi,1.25rem)] leading-relaxed text-zinc-700 xl:dark:text-neutral-300"
            >
              <span className="inline-block">自社を深く理解したAIが、</span><span className="inline-block">経営の考えと勝ち筋を</span>
              <br />
              <span className="inline-block">現場の行動に変え、</span><span className="inline-block">会社全体の成果につなぎます。</span>
            </motion.p>

            <motion.p
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.16 }}
              className="mt-5 text-[clamp(0.8125rem,3.8cqi,1.0625rem)] font-semibold text-zinc-800 xl:dark:text-neutral-100"
            >
              <span className="inline-block">GROWTH <span className="text-[#2b55a2] xl:dark:text-blue-400">SHIFT</span></span>
              <span className="inline-block"><span className="text-zinc-500">｜</span>AI経営コンサルティング</span>
            </motion.p>
          </div>
        </div>
      </section>

      {/* ===== Overview Panels ===== */}
      <section className="home-overview container mx-auto px-6 pt-0 pb-8 sm:pt-0 lg:pt-0 lg:pb-10">
        <h2 className="sr-only">GROWTHトップ概要</h2>

        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.2 }}
          transition={{ duration: 0.6 }}
          className="motion-reduce:transition-none motion-reduce:transform-none"
        >
          <div className="home-overview-grid">
            {/* LEFT: STRATEGY */}
            <div className="flex h-full min-w-0 flex-col">
              <div className="mb-1.5 px-1">
                <h3 className="text-[22px] font-medium tracking-[-0.02em] text-zinc-900 xl:dark:text-white">
                  戦略をつくる
                </h3>
              </div>

              <div className="h-full rounded-2xl border border-zinc-200 bg-white xl:dark:bg-neutral-950">
                <div className="px-5 pt-3 pb-0">
                  <p className="text-[13px] leading-5 text-zinc-600 dark:text-neutral-400">
                    会社の現状を捉え、目指す方向を定め、各部門の役割と実行テーマまで一気通貫で設計します。
                  </p>
                </div>
                <div className="px-4 pt-1 pb-3">
                  <PyramidNavigator />
                </div>
              </div>
            </div>

            {/* RIGHT: EXECUTION */}
            <div className="flex h-full min-w-0 flex-col">
              <div className="mb-1.5 px-1">
                <h3 className="text-[22px] font-medium tracking-[-0.02em] text-zinc-900 xl:dark:text-white">
                  戦略を動かす
                </h3>
              </div>

              <div className="h-full rounded-2xl border border-zinc-200 bg-white xl:dark:bg-neutral-950">
                <div className="px-5 pt-3 pb-0">
                  <p className="text-[13px] leading-5 text-zinc-600 dark:text-neutral-400">
                    進捗と変化を捉えながら、戦略を現場の行動につなぎ、成果につなげていきます。
                  </p>
                </div>
                <div className="px-4 pt-1 pb-3">
                  <div className="lg:sticky lg:top-6">
                    <ExecutionPanel />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      </section>

    </main>
  );
}
