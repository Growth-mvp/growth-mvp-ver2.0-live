'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useUserStore } from '@/store/userStore';
import { fetchPersonalProfile, savePersonalProfile } from '@/lib/personalProfile/client';
import type { PersonalProfileInput } from '@/lib/personalProfile/profile';
import AbstractCoachAvatar from '@/components/AbstractCoachAvatar';
import PersonalProfileForm from './PersonalProfileForm';

const SKIP_PATH_PREFIXES = ['/login', '/auth', '/invite'];

const flagKey = (userId: string, companyId: string) => `growth.personalProfile.intro.v1:${userId}:${companyId}`;

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === 'done';
  } catch {
    return true;
  }
}

function writeFlag(key: string) {
  try {
    window.localStorage.setItem(key, 'done');
  } catch {}
}

export default function PersonalProfileIntro() {
  const pathname = usePathname() ?? '';
  const userId = useUserStore((s) => s.user?.id ?? null);
  const companyId = useUserStore((s) => s.companyId);
  const membershipVerified = useUserStore((s) => s.membershipVerified);

  const skipPath = SKIP_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  const eligible = !skipPath && membershipVerified && !!userId && !!companyId;
  if (!eligible || !userId || !companyId) return null;

  return <IntroDialog key={`${userId}:${companyId}`} userId={userId} companyId={companyId} />;
}

/* 利用者と企業の組み合わせごとに作り直す。切り替えると、表示中のフォームと取得済みの状態は破棄される。
 * 保存中に切り替わった場合も、保存は開始時の企業に対して行われ、表示は切り替え後の画面には残らない。 */
function IntroDialog({ userId, companyId }: { userId: string; companyId: string }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const key = flagKey(userId, companyId);
    if (readFlag(key)) return;

    let cancelled = false;
    fetchPersonalProfile(companyId)
      .then((profile) => {
        if (cancelled) return;
        if (profile) {
          writeFlag(key);
          return;
        }
        setOpen(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [userId, companyId]);

  if (!open) return null;

  const close = () => {
    writeFlag(flagKey(userId, companyId));
    setOpen(false);
  };

  const handleSave = async (input: PersonalProfileInput) => {
    await savePersonalProfile(companyId, input);
    close();
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/40 p-4" role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pp-intro-title"
        className="flex max-h-[92vh] w-[calc(100vw-2rem)] max-w-[720px] flex-col rounded-2xl bg-white p-5 shadow-xl sm:p-6"
      >
        <header className="flex shrink-0 items-center gap-4">
          <div className="shrink-0" aria-hidden="true">
            <AbstractCoachAvatar size={64} />
          </div>
          <div className="min-w-0">
            <p className="text-[12px] font-semibold text-accent">AI経営コンサルタント</p>
            <h2 id="pp-intro-title" className="mt-0.5 text-[20px] font-semibold leading-7 text-zinc-900">はじめまして。</h2>
            <p className="mt-1 text-[14px] leading-6 text-zinc-700">
              これから、あなたの専属の経営コンサルタントとして、仕事や挑戦を支援します。
              <br />
              あなたのお仕事について、少し教えていただけますか？
            </p>
          </div>
        </header>

        <details className="group mt-3 shrink-0 rounded-xl bg-zinc-50 px-3 py-2 text-[12px] leading-5 text-zinc-600">
          <summary className="cursor-pointer select-none font-medium text-zinc-700">保存する情報・利用目的・権限について</summary>
          <div className="mt-2 space-y-1">
            <p>保存する情報：経営上の立場、役職、主な仕事・役割、コンサルティングスタイル。</p>
            <p>利用目的：相談への回答と提案を、あなたの仕事に合わせるためにだけ使います。</p>
            <p>会社の権限は変わりません。個人的な相談内容は入力・保存しません。</p>
            <p>後からアカウント設定でいつでも変更・消去できます。</p>
          </div>
        </details>

        <div className="mt-4 flex min-h-0 flex-1 flex-col">
          <PersonalProfileForm
            initial={null}
            layout="modal"
            submitLabel="コンサルティングを始める"
            onSubmit={handleSave}
            onCancel={close}
            secondaryLabel="後で設定する"
          />
        </div>
      </div>
    </div>
  );
}
