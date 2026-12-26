// /app/admin/autopilot/page.tsx
'use client';

import AutoPilot from '@/components/home/AutoPilot';

export default function AdminAutoPilotPage() {
  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">AutoPilot</h1>
      </header>

      <section className="rounded-xl border bg-white p-4 shadow-sm">
        <h2 className="text-base font-semibold">経営戦略・実行計画の一括作成</h2>
        <p className="mt-2 text-sm text-gray-600">
          会社情報や経営資料、業績目標をもとに、STAGE1～4のたたき台を一括作成します。作成後は、各STAGEで内容を確認・編集できます。
        </p>
        <div className="mt-4">
          <AutoPilot />
        </div>
      </section>
    </div>
  );
}
